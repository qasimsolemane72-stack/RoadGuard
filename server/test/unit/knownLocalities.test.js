import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveLocality, KNOWN_LOCALITIES } from '../../lib/knownLocalities.js';

describe('Locality Resolution and Routing Unit Tests', () => {
  it('should expose the primary regional anchor registry', () => {
    assert.ok(Array.isArray(KNOWN_LOCALITIES));
    assert.equal(KNOWN_LOCALITIES.length, 4);
    const localities = KNOWN_LOCALITIES.map((k) => k.locality);
    assert.ok(localities.includes('Ballygunge'));
    assert.ok(localities.includes('Salt Lake'));
    assert.ok(localities.includes('Shibpur'));
    assert.ok(localities.includes('Dwarka'));
  });

  it('should resolve exact or proximate Ballygunge coordinates', () => {
    // Exact Ballygunge coordinates: 22.5265, 88.3654
    const res = resolveLocality(22.5270, 88.3660);
    assert.deepEqual(res, {
      state: 'West Bengal',
      city: 'Kolkata',
      locality: 'Ballygunge',
    });
  });

  it('should resolve Salt Lake coordinates', () => {
    // Salt Lake: 22.5800, 88.4200
    const res = resolveLocality(22.5810, 88.4210);
    assert.deepEqual(res, {
      state: 'West Bengal',
      city: 'Kolkata',
      locality: 'Salt Lake',
    });
  });

  it('should resolve Shibpur / Howrah coordinates', () => {
    // Shibpur: 22.5850, 88.3200
    const res = resolveLocality(22.5840, 88.3210);
    assert.deepEqual(res, {
      state: 'West Bengal',
      city: 'Howrah',
      locality: 'Shibpur',
    });
  });

  it('should return null fields for distant points exceeding MAX_ANCHOR_DISTANCE_METERS', () => {
    // Mumbai coordinates (hundreds of km away from all anchors)
    const res = resolveLocality(19.0760, 72.8777);
    assert.deepEqual(res, { state: null, city: null, locality: null });
  });

  it('should return null fields for invalid, missing, or NaN coordinates', () => {
    assert.deepEqual(resolveLocality(null, null), { state: null, city: null, locality: null });
    assert.deepEqual(resolveLocality(undefined, 88.36), { state: null, city: null, locality: null });
    assert.deepEqual(resolveLocality(NaN, NaN), { state: null, city: null, locality: null });
    assert.deepEqual(resolveLocality('22.5', '88.3'), { state: null, city: null, locality: null });
  });
});
