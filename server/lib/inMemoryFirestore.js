/**
 * High-fidelity in-memory Firestore implementation for offline development,
 * clean clone runs, and automated testing without requiring Google Cloud credentials.
 */

class MockDocSnapshot {
  constructor(ref, data) {
    this.ref = ref;
    this.id = ref.id;
    this._data = data ? JSON.parse(JSON.stringify(data)) : null;
    this.exists = Boolean(this._data);
  }

  data() {
    return this._data ? JSON.parse(JSON.stringify(this._data)) : undefined;
  }
}

class MockQuerySnapshot {
  constructor(docs) {
    this.docs = docs;
    this.empty = docs.length === 0;
    this.size = docs.length;
  }

  forEach(cb) {
    this.docs.forEach(cb);
  }
}

class MockQuery {
  constructor(store, getDocsFn) {
    this.store = store;
    this.getDocsFn = getDocsFn;
    this._filters = [];
    this._orderBys = [];
    this._limit = null;
  }

  where(field, op, value) {
    const q = new MockQuery(this.store, this.getDocsFn);
    q._filters = [...this._filters, { field, op, value }];
    q._orderBys = [...this._orderBys];
    q._limit = this._limit;
    return q;
  }

  orderBy(field, dir = 'asc') {
    const q = new MockQuery(this.store, this.getDocsFn);
    q._filters = [...this._filters];
    q._orderBys = [...this._orderBys, { field, dir: dir.toLowerCase() }];
    q._limit = this._limit;
    return q;
  }

  limit(n) {
    const q = new MockQuery(this.store, this.getDocsFn);
    q._filters = [...this._filters];
    q._orderBys = [...this._orderBys];
    q._limit = n;
    return q;
  }

  async get() {
    const readDelayMs = Number(process.env.SIMULATED_DB_READ_DELAY_MS || 0);
    if (readDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, readDelayMs));
    }
    let docs = this.getDocsFn();

    // Apply where filters
    for (const { field, op, value } of this._filters) {
      docs = docs.filter((d) => {
        const val = d.data()[field];
        if (op === '==') return val === value;
        if (op === '!=') return val !== value;
        if (op === '>') return val > value;
        if (op === '>=') return val >= value;
        if (op === '<') return val < value;
        if (op === '<=') return val <= value;
        if (op === 'array-contains') return Array.isArray(val) && val.includes(value);
        return true;
      });
    }

    // Apply orderBys
    for (const { field, dir } of this._orderBys) {
      docs.sort((a, b) => {
        const va = a.data()[field];
        const vb = b.data()[field];
        if (va === vb) return 0;
        if (va === undefined || va === null) return 1;
        if (vb === undefined || vb === null) return -1;
        if (dir === 'desc') return va < vb ? 1 : -1;
        return va > vb ? 1 : -1;
      });
    }

    // Apply limit
    if (this._limit !== null && this._limit >= 0) {
      docs = docs.slice(0, this._limit);
    }

    return new MockQuerySnapshot(docs);
  }
}

class MockDocRef {
  constructor(store, docPath) {
    this.store = store;
    this.path = docPath;
    const parts = docPath.split('/');
    this.id = parts[parts.length - 1];
  }

  collection(subName) {
    return new MockCollectionRef(this.store, `${this.path}/${subName}`);
  }

  async get() {
    const data = this.store.getDoc(this.path);
    return new MockDocSnapshot(this, data);
  }

  async set(data, options = {}) {
    this.store.setDoc(this.path, data, options);
  }

  async update(updates) {
    this.store.updateDoc(this.path, updates);
  }

  async delete() {
    this.store.deleteDoc(this.path);
  }
}

class MockCollectionRef extends MockQuery {
  constructor(store, colPath) {
    super(store, () => store.getDocsInCollection(colPath));
    this.colPath = colPath;
    const parts = colPath.split('/');
    this.id = parts[parts.length - 1];
  }

  doc(id) {
    return new MockDocRef(this.store, `${this.colPath}/${id}`);
  }

  async add(data) {
    const id = `doc_${Math.random().toString(36).substring(2, 10)}`;
    const docRef = this.doc(id);
    await docRef.set(data);
    return docRef;
  }
}

export class InMemoryFirestoreStore {
  constructor() {
    this._data = new Map(); // path -> document object
  }

  getDoc(path) {
    return this._data.get(path) || null;
  }

  setDoc(path, data, { merge = false } = {}) {
    if (merge && this._data.has(path)) {
      const existing = this._data.get(path);
      this._data.set(path, { ...existing, ...data });
    } else {
      this._data.set(path, JSON.parse(JSON.stringify(data)));
    }
  }

  updateDoc(path, updates) {
    if (!this._data.has(path)) {
      throw new Error(`NOT_FOUND: No document to update: ${path}`);
    }
    const existing = this._data.get(path);
    this._data.set(path, { ...existing, ...updates });
  }

  deleteDoc(path) {
    this._data.delete(path);
  }

  getDocsInCollection(colPath) {
    const results = [];
    const prefix = `${colPath}/`;
    for (const [p, val] of this._data.entries()) {
      if (p.startsWith(prefix)) {
        const remainder = p.slice(prefix.length);
        if (!remainder.includes('/')) {
          results.push(new MockDocSnapshot(new MockDocRef(this, p), val));
        }
      }
    }
    return results;
  }

  getDocsInGroup(groupName) {
    const results = [];
    for (const [p, val] of this._data.entries()) {
      const parts = p.split('/');
      // If parent segment matches groupName (e.g. .../reports/<docId>)
      if (parts.length >= 2 && parts[parts.length - 2] === groupName) {
        results.push(new MockDocSnapshot(new MockDocRef(this, p), val));
      }
    }
    return results;
  }
}

export class InMemoryFirestore {
  constructor() {
    this.store = new InMemoryFirestoreStore();
    this._txQueue = Promise.resolve();
  }

  collection(name) {
    return new MockCollectionRef(this.store, name);
  }

  collectionGroup(name) {
    return new MockQuery(this.store, () => this.store.getDocsInGroup(name));
  }

  batch() {
    const ops = [];
    return {
      set: (docRef, data, options) => {
        ops.push(() => docRef.set(data, options));
        return this;
      },
      update: (docRef, data) => {
        ops.push(() => docRef.update(data));
        return this;
      },
      delete: (docRef) => {
        ops.push(() => docRef.delete());
        return this;
      },
      commit: async () => {
        for (const op of ops) await op();
      },
    };
  }

  /**
   * Serialized atomic transaction matching Firestore's optimistic-concurrency
   * semantics: concurrent callers execute one at a time, and buffered writes
   * only commit if `updateFn` resolves without throwing.
   */
  runTransaction(updateFn) {
    const execute = async () => {
      const staged = [];
      const tx = {
        get: async (docRef) => docRef.get(),
        set: (docRef, data, options) => {
          staged.push(() => docRef.set(data, options));
        },
        update: (docRef, data) => {
          staged.push(() => docRef.update(data));
        },
        delete: (docRef) => {
          staged.push(() => docRef.delete());
        },
      };
      const result = await updateFn(tx);
      for (const op of staged) await op();
      return result;
    };

    const next = this._txQueue.then(execute, execute);
    this._txQueue = next.then(() => undefined, () => undefined);
    return next;
  }
}
