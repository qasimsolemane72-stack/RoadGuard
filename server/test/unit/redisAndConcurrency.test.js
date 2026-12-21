import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setRedisClientForTests, closeRedis } from '../../lib/redisClient.js';
import { consumeRateLimit, resetMemoryRateLimitsForTests } from '../../lib/rateLimiter.js';
import { getCachedReports, setCachedReports, invalidateLocalityCache, getCacheMetrics, resetLocalityCacheForTests } from '../../lib/localityCache.js';
import { findNearbyHazard, registerHazard, resetGeoDedupeForTests } from '../../lib/geoDedupe.js';
import { distanceMeters } from '../../lib/haversine.js';
import { recordFailoverEvent, getPendingEventsForLocality, markEventsReplayed, getReconciliationSummary, resetReconciliationLogForTests } from '../../lib/reconciliationLog.js';
import { acquireIdempotencyLock, releaseIdempotencyLock, resetIdempotencyForTests } from '../../lib/idempotency.js';
import { severityFromDetectionScore } from '../../domain.js';

/**
 * Lightweight fake Redis adapter supporting Lua sliding-window eval,
 * string GET/SET/INCR, and GEOADD/GEOSEARCH/ZADD/ZSCORE/ZREM so tests
 * exercise the exact Redis code paths without requiring a running daemon.
 */
function createFakeRedis() {
  const strings = new Map();
  const zsets = new Map();
  const geos = new Map();

  return {
    async eval(_script, _numKeys, key, nowRaw, windowRaw, limitRaw, member) {
      const now = Number(nowRaw);
      const win = Number(windowRaw);
      const limit = Number(limitRaw);
      const cutoff = now - win;
      const entries = (zsets.get(key) || []).filter((e) => e.score > cutoff);
      if (entries.length >= limit) {
        zsets.set(key, entries);
        const oldest = entries[0]?.score ?? now;
        return [0, 0, Math.max(0, oldest + win - now)];
      }
      entries.push({ score: now, member });
      entries.sort((a, b) => a.score - b.score);
      zsets.set(key, entries);
      return [1, Math.max(0, limit - entries.length), win];
    },
    async get(key) {
      return strings.has(key) ? strings.get(key) : null;
    },
    async set(key, value, ...args) {
      if (args.includes('NX') && strings.has(key)) return null;
      strings.set(key, String(value));
      return 'OK';
    },
    async del(key) {
      return strings.delete(key) ? 1 : 0;
    },
    async incr(key) {
      const next = Number(strings.get(key) || 0) + 1;
      strings.set(key, String(next));
      return next;
    },
    async geoadd(key, lng, lat, member) {
      if (!geos.has(key)) geos.set(key, new Map());
      geos.get(key).set(member, { lat: Number(lat), lng: Number(lng) });
      return 1;
    },
    async geosearch(key, _from, lng, lat, _byRadius, radiusMeters) {
      const bucket = geos.get(key);
      if (!bucket) return [];
      const matches = [];
      for (const [id, pt] of bucket.entries()) {
        const d = distanceMeters(Number(lat), Number(lng), pt.lat, pt.lng);
        if (d <= Number(radiusMeters)) matches.push({ id, d });
      }
      matches.sort((a, b) => a.d - b.d);
      return matches.map((m) => m.id);
    },
    async zadd(key, score, member) {
      if (!zsets.has(key)) zsets.set(key, []);
      const filtered = zsets.get(key).filter((e) => e.member !== member);
      filtered.push({ score: Number(score), member });
      zsets.set(key, filtered);
      return 1;
    },
    async zscore(key, member) {
      const entry = (zsets.get(key) || []).find((e) => e.member === member);
      return entry ? String(entry.score) : null;
    },
    async zrem(key, member) {
      if (zsets.has(key)) zsets.set(key, zsets.get(key).filter((e) => e.member !== member));
      if (geos.has(key)) geos.get(key).delete(member);
      return 1;
    },
    async expire() {
      return 1;
    },
  };
}

describe('Redis Layer & Failover Outbox Unit Tests', () => {
  beforeEach(() => {
    resetMemoryRateLimitsForTests();
    resetLocalityCacheForTests();
    resetGeoDedupeForTests();
    resetReconciliationLogForTests();
    resetIdempotencyForTests();
    setRedisClientForTests(null);
  });

  afterEach(async () => {
    await closeRedis();
  });

  it('enforces exact sliding-window rate limits in memory fallback mode', async () => {
    const t0 = 1_700_000_000_000;
    const opts = { name: 'test', clientKey: '10.0.0.1', windowMs: 10_000, max: 3 };

    const r1 = await consumeRateLimit({ ...opts, now: t0 });
    const r2 = await consumeRateLimit({ ...opts, now: t0 + 2_000 });
    const r3 = await consumeRateLimit({ ...opts, now: t0 + 5_000 });
    const r4 = await consumeRateLimit({ ...opts, now: t0 + 6_000 });
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, true);
    assert.equal(r3.remaining, 0);
    assert.equal(r4.allowed, false);
    assert.equal(r4.store, 'memory');
    assert.ok(r4.resetMs >= 3_900 && r4.resetMs <= 4_100);

    // After oldest entry (t0) slides out of the 10s window, 1 new slot opens
    const r5 = await consumeRateLimit({ ...opts, now: t0 + 10_500 });
    assert.equal(r5.allowed, true);
  });

  it('enforces distributed sliding-window rate limits via Redis Lua eval', async () => {
    setRedisClientForTests(createFakeRedis());
    const t0 = 1_700_000_000_000;
    const opts = { name: 'reports', clientKey: '203.0.113.9', windowMs: 15_000, max: 2 };

    assert.equal((await consumeRateLimit({ ...opts, now: t0 })).store, 'redis');
    assert.equal((await consumeRateLimit({ ...opts, now: t0 + 1000 })).allowed, true);
    const blocked = await consumeRateLimit({ ...opts, now: t0 + 2000 });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.store, 'redis');
  });

  it('caches hot locality reads and invalidates in O(1) via generation bump', async () => {
    setRedisClientForTests(createFakeRedis());
    const scope = 'loc:ballygunge';
    const filters = { search: '', severity: 'all', status: 'all' };

    const m1 = await getCachedReports({ scope, filters });
    assert.equal(m1.hit, false);
    assert.equal(m1.store, 'redis');
    await setCachedReports({ key: m1.key, payload: { reports: [{ id: 'RG-1' }] }, ttlSec: 30 });

    const h1 = await getCachedReports({ scope, filters });
    assert.equal(h1.hit, true);
    assert.equal(h1.payload.reports[0].id, 'RG-1');

    await invalidateLocalityCache({ locality: 'Ballygunge', city: 'Kolkata', state: 'West Bengal' });

    const m2 = await getCachedReports({ scope, filters });
    assert.equal(m2.hit, false);
    const stats = getCacheMetrics();
    assert.equal(stats.hits, 1);
    assert.equal(stats.misses, 2);
    assert.equal(stats.invalidations, 1);
  });

  it('deduplicates spatial-temporal hazards within 15m and 60s via Redis GEOADD/GEOSEARCH', async () => {
    setRedisClientForTests(createFakeRedis());
    const now = 1_700_000_000_000;

    await registerHazard({ locality: 'Salt Lake', reportId: 'RG-2001', lat: 22.58, lng: 88.42, nowMs: now });

    // 5 meters away, 20 seconds later -> HIT
    const hit = await findNearbyHazard({ locality: 'Salt Lake', lat: 22.58003, lng: 88.42003, nowMs: now + 20_000 });
    assert.equal(hit.reportId, 'RG-2001');
    assert.equal(hit.store, 'redis');

    // Same location, 90 seconds later -> EXPIRED (MISS)
    const expired = await findNearbyHazard({ locality: 'Salt Lake', lat: 22.58003, lng: 88.42003, nowMs: now + 90_000 });
    assert.equal(expired.reportId, null);
  });

  it('records and replays post-failover reconciliation events cleanly', () => {
    const evt = recordFailoverEvent({
      eventType: 'REPORT_CREATED',
      targetNode: 'http://localhost:4101',
      locality: 'Ballygunge',
      reportId: 'RG-3001',
      version: 1,
      failoverLatencyMs: 12.4,
      reason: 'node_unreachable',
      payload: { id: 'RG-3001', locality: 'Ballygunge', version: 1 },
    });

    assert.equal(getPendingEventsForLocality('ballygunge').length, 1);
    const before = getReconciliationSummary();
    assert.equal(before.totalPending, 1);
    assert.equal(before.pendingByLocality.ballygunge, 1);

    const replayed = markEventsReplayed([evt.id]);
    assert.equal(replayed, 1);
    const after = getReconciliationSummary();
    assert.equal(after.totalPending, 0);
    assert.equal(after.totalReplayed, 1);
  });

  it('prevents concurrent duplicate processing with atomic Idempotency-Key NX lock', async () => {
    setRedisClientForTests(createFakeRedis());
    const [lock1, lock2] = await Promise.all([
      acquireIdempotencyLock('create_report', 'same-key-99', 30),
      acquireIdempotencyLock('create_report', 'same-key-99', 30),
    ]);
    assert.deepEqual([lock1.acquired, lock2.acquired].sort(), [false, true]);

    await releaseIdempotencyLock('create_report', 'same-key-99');
    const lock3 = await acquireIdempotencyLock('create_report', 'same-key-99', 30);
    assert.equal(lock3.acquired, true);
  });

  it('normalizes string and numeric severityScore values accurately', () => {
    assert.equal(severityFromDetectionScore('HIGH'), 'critical');
    assert.equal(severityFromDetectionScore('MEDIUM'), 'moderate');
    assert.equal(severityFromDetectionScore('LOW'), 'minor');
    assert.equal(severityFromDetectionScore(0.91), 'critical');
    assert.equal(severityFromDetectionScore(0.55), 'moderate');
    assert.equal(severityFromDetectionScore(0.2), 'minor');
    assert.equal(severityFromDetectionScore(88), 'critical');
    assert.equal(severityFromDetectionScore(60), 'moderate');
  });
});
