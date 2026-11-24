import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { distanceMeters } from '../../lib/haversine.js';

describe('Geospatial Haversine Unit Tests', () => {
  it('should return 0 meters for identical coordinates', () => {
    const lat = 22.5726;
    const lng = 88.3639;
    const dist = distanceMeters(lat, lng, lat, lng);
    assert.equal(Math.round(dist), 0);
  });

  it('should accurately calculate distance between Ballygunge and Salt Lake', () => {
    // Ballygunge: 22.5265, 88.3654
    // Salt Lake: 22.5800, 88.4200
    // Expected distance is ~8.1 km
    const dist = distanceMeters(22.5265, 88.3654, 22.5800, 88.4200);
    assert.ok(dist > 7800 && dist < 8500, `Expected ~8100m, got ${dist}`);
  });

  it('should accurately calculate distance between Kolkata and Howrah (Shibpur)', () => {
    // Ballygunge to Shibpur: 22.5850, 88.3200
    const dist = distanceMeters(22.5265, 88.3654, 22.5850, 88.3200);
    assert.ok(dist > 7500 && dist < 8500, `Expected ~8000m, got ${dist}`);
  });

  it('should handle equatorial and prime meridian coordinates', () => {
    // Equator 1 degree of longitude is ~111.32 km
    const dist = distanceMeters(0, 0, 0, 1);
    assert.ok(dist > 111000 && dist < 112000, `Expected ~111.3km, got ${dist}`);
  });

  it('should handle North and South polar coordinates', () => {
    // Pole to Equator is ~10,000 km (quarter of earth circumference)
    const dist = distanceMeters(90, 0, 0, 0);
    assert.ok(dist > 10000000 && dist < 10020000, `Expected ~10007km, got ${dist}`);
  });

  it('should handle negative latitude/longitude and antipodal points', () => {
    const dist = distanceMeters(-33.8688, 151.2093, 51.5074, -0.1278); // Sydney to London
    assert.ok(dist > 16900000 && dist < 17100000, `Expected ~17000km, got ${dist}`);
  });
});
