import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

/**
 * Reproducible k6 Load Test for RoadGuard Gateway.
 *
 * Exercises 50 -> 200 concurrent virtual users over 60 seconds across:
 *   1. Hot locality read cache hits (`GET /api/reports`)
 *   2. Uncached / filtered read misses (`GET /api/reports?search=...`)
 *   3. Write path with unique `Idempotency-Key` headers (`POST /api/reports`)
 *
 * Run:
 *   BASE_URL=http://localhost:5001 k6 run benchmarks/loadtest.js
 *   (or `npm run benchmark`, which runs k6 when installed or the Node fallback runner)
 */

const cacheHitLatency = new Trend('cache_hit_duration_ms', true);
const cacheMissLatency = new Trend('cache_miss_duration_ms', true);
const writeLatency = new Trend('write_duration_ms', true);
const errorRate = new Rate('roadguard_errors');

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:5001';

export const options = {
  stages: [
    { duration: '15s', target: 50 },
    { duration: '30s', target: 200 },
    { duration: '15s', target: 50 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.02'],
    cache_hit_duration_ms: ['p(95)<50'],
    cache_miss_duration_ms: ['p(95)<150'],
    write_duration_ms: ['p(95)<250'],
  },
};

export function setup() {
  // Warm the default global reports cache once before load starts
  http.get(`${BASE_URL}/api/reports`);
  return { runId: Date.now() };
}

export default function (data) {
  const iter = `${data.runId}-${__VU}-${__ITER}`;

  // 1. Hot read (expects X-Cache: HIT)
  const hitRes = http.get(`${BASE_URL}/api/reports`, {
    tags: { name: 'GET /api/reports (cache hit)' },
  });
  cacheHitLatency.add(hitRes.timings.duration);
  const hitOk = check(hitRes, { 'read hit status 200': (r) => r.status === 200 });
  errorRate.add(!hitOk);

  // 2. Cold / unique read (forces X-Cache: MISS)
  const missRes = http.get(`${BASE_URL}/api/reports?search=miss-${iter}`, {
    tags: { name: 'GET /api/reports (cache miss)' },
  });
  cacheMissLatency.add(missRes.timings.duration);
  const missOk = check(missRes, { 'read miss status 200': (r) => r.status === 200 });
  errorRate.add(!missOk);

  // 3. Idempotent write path (10% of VU iterations to keep realistic read:write ratio)
  if (__ITER % 10 === 0) {
    const writeRes = http.post(
      `${BASE_URL}/api/reports`,
      JSON.stringify({
        location: `Bench Corridor ${__VU}`,
        damage: 'Large Crack',
        locality: 'Park Street',
        city: 'Kolkata',
        state: 'West Bengal',
      }),
      {
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': `k6-${iter}`,
        },
        tags: { name: 'POST /api/reports (idempotent)' },
      }
    );
    writeLatency.add(writeRes.timings.duration);
    const writeOk = check(writeRes, { 'write status 200/201/429': (r) => r.status === 201 || r.status === 200 || r.status === 429 });
    errorRate.add(!writeOk);
  }

  sleep(0.2);
}
