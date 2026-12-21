import { getRedisClient } from './redisClient.js';

/**
 * Idempotency-Key store with atomic in-flight lock protection for mutating
 * endpoints (POST /reports, POST /reports/mobile-detection, POST /reports/:id/claim).
 *
 * Prevents both:
 *   1. Duplicate processing on retried network requests (replays stored response)
 *   2. Concurrent duplicate race when two identical keys arrive simultaneously
 *      (second caller receives 409 Conflict via atomic NX lock)
 */
const memoryStore = new Map(); // key -> { status, body, expiresAt }
const memoryLocks = new Map(); // lockKey -> expiresAt
const DEFAULT_TTL_SEC = Number(process.env.IDEMPOTENCY_TTL_SEC || 24 * 60 * 60);

function fullKey(scope, idempotencyKey) {
  return `rg:idem:${scope}:${String(idempotencyKey).trim()}`;
}

function lockKey(scope, idempotencyKey) {
  return `rg:idem:lock:${scope}:${String(idempotencyKey).trim()}`;
}

export async function acquireIdempotencyLock(scope, idempotencyKey, lockTtlSec = 30) {
  if (!idempotencyKey) return { acquired: true, store: 'none' };
  const key = lockKey(scope, idempotencyKey);
  const redis = getRedisClient();

  if (redis) {
    try {
      const ok = await redis.set(key, '1', 'EX', lockTtlSec, 'NX');
      return { acquired: ok === 'OK', store: 'redis' };
    } catch {
      // Fall through to memory lock
    }
  }

  const now = Date.now();
  const existing = memoryLocks.get(key);
  if (existing && existing > now) {
    return { acquired: false, store: 'memory' };
  }
  memoryLocks.set(key, now + lockTtlSec * 1000);
  return { acquired: true, store: 'memory' };
}

export async function releaseIdempotencyLock(scope, idempotencyKey) {
  if (!idempotencyKey) return;
  const key = lockKey(scope, idempotencyKey);
  const redis = getRedisClient();

  if (redis && typeof redis.del === 'function') {
    try {
      await redis.del(key);
    } catch {
      // Ignore release error; TTL will expire lock automatically
    }
  }
  memoryLocks.delete(key);
}

export async function getIdempotentResponse(scope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const key = fullKey(scope, idempotencyKey);
  const redis = getRedisClient();

  if (redis) {
    try {
      const raw = await redis.get(key);
      if (raw) return { ...JSON.parse(raw), store: 'redis' };
      return null;
    } catch {
      // Fall through to memory
    }
  }

  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  return { status: entry.status, body: entry.body, store: 'memory' };
}

export async function saveIdempotentResponse(scope, idempotencyKey, status, body, ttlSec = DEFAULT_TTL_SEC) {
  if (!idempotencyKey) return;
  const key = fullKey(scope, idempotencyKey);
  const payload = { status, body };
  const redis = getRedisClient();

  if (redis) {
    try {
      await redis.set(key, JSON.stringify(payload), 'EX', ttlSec);
      return;
    } catch {
      // Fall through to memory
    }
  }

  if (memoryStore.size > 2000) {
    const now = Date.now();
    for (const [k, v] of memoryStore.entries()) {
      if (v.expiresAt <= now) memoryStore.delete(k);
    }
  }
  memoryStore.set(key, { status, body, expiresAt: Date.now() + ttlSec * 1000 });
}

export function resetIdempotencyForTests() {
  memoryStore.clear();
  memoryLocks.clear();
}
