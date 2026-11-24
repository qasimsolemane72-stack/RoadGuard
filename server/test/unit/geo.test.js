import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, reportsShardRef, reportsGroupRef, UNASSIGNED_SHARD } from '../../lib/geo.js';

describe('Geo-Sharding and Slugify Unit Tests', () => {
  it('should slugify standard locality strings correctly', () => {
    assert.equal(slugify('Ballygunge'), 'ballygunge');
    assert.equal(slugify('Salt Lake'), 'salt-lake');
    assert.equal(slugify('West Bengal'), 'west-bengal');
  });

  it('should sanitize special characters, uppercase, and leading/trailing dashes', () => {
    assert.equal(slugify('  Kolkata (North) #42!  '), 'kolkata-north-42');
    assert.equal(slugify('---Shibpur---Howrah---'), 'shibpur-howrah');
  });

  it('should fall back to UNASSIGNED_SHARD for null, empty, or whitespace-only values', () => {
    assert.equal(slugify(null), UNASSIGNED_SHARD);
    assert.equal(slugify(''), UNASSIGNED_SHARD);
    assert.equal(slugify('   '), UNASSIGNED_SHARD);
    assert.equal(slugify(undefined), UNASSIGNED_SHARD);
  });

  it('should construct correct hierarchical Firestore subcollection reference path', () => {
    // Mock Firestore object to capture the path construction
    const calls = [];
    const mockFirestore = {
      collection(name) {
        calls.push(`collection:${name}`);
        return {
          doc(id) {
            calls.push(`doc:${id}`);
            return {
              collection(subName) {
                calls.push(`collection:${subName}`);
                return {
                  doc(subId) {
                    calls.push(`doc:${subId}`);
                    return {
                      collection(subSubName) {
                        calls.push(`collection:${subSubName}`);
                        return {
                          doc(subSubId) {
                            calls.push(`doc:${subSubId}`);
                            return {
                              collection(finalCol) {
                                calls.push(`collection:${finalCol}`);
                                return { path: 'valid-shard' };
                              }
                            };
                          }
                        };
                      }
                    };
                  }
                };
              }
            };
          }
        };
      }
    };

    const ref = reportsShardRef(mockFirestore, {
      state: 'West Bengal',
      city: 'Kolkata',
      locality: 'Ballygunge',
    });

    assert.deepEqual(calls, [
      'collection:states',
      'doc:west-bengal',
      'collection:cities',
      'doc:kolkata',
      'collection:localities',
      'doc:ballygunge',
      'collection:reports',
    ]);
    assert.equal(ref.path, 'valid-shard');
  });

  it('should return collectionGroup reference', () => {
    const mockFirestore = {
      collectionGroup(name) {
        return { type: 'collectionGroup', target: name };
      }
    };
    const groupRef = reportsGroupRef(mockFirestore);
    assert.equal(groupRef.type, 'collectionGroup');
    assert.equal(groupRef.target, 'reports');
  });
});
