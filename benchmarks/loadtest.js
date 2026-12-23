import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

/**
 * Reproducible k6 Load Test for RoadGuard Gateway.
 *
 * Apples-to-apples Cache HIT vs Cache MISS benchmark:
 * Both read scenarios hit the EXACT SAME endpoint & payload:
 *   GET /api/reports?locality=park-street
 * The MISS run passes `X-Bypass-Cache: 1` so payload sizes are 100% identical.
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
const LOCALITY = __ENV.BENCH_LOCALITY || 'park-street';
const READ_URL = `${BASE_URL}/api/reports?locality=${encodeURIComponent(LOCALITY)}`;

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
  // Seed one record in the benchmark locality and warm the cache once
  http.post(
    `${BASE_URL}/api/reports`,
    JSON.stringify({
      location: 'Park Street Benchmark Anchor',
      damage: 'Deep Pothole',
      locality: LOCALITY,
      city: 'Kolkata',
      state: 'West Bengal',
    }),
    { headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `k6-setup-${Date.now()}` } }
  );
  http.get(READ_URL);
  return { runId: Date.now() };
}

export default function (data) {
  const iter = `${data.runId}-${__VU}-${__ITER}`;

  // 1. Hot locality read (expects X-Cache: HIT, exact same URL & payload as MISS)
  const hitRes = http.get(READ_URL, {
    tags: { name: 'GET /api/reports?locality=... (cache hit)' },
  });
  cacheHitLatency.add(hitRes.timings.duration);
  const hitOk = check(hitRes, {
    'read hit status 200': (r) => r.status === 200,
    'read hit header HIT': (r) => r.headers['X-Cache'] === 'HIT',
  });
  errorRate.add(!hitOk);

  // 2. Identical endpoint & payload with cache bypassed (forces DB read hop -> MISS)
  const missRes = http.get(READ_URL, {
    headers: { 'X-Bypass-Cache': '1' },
    tags: { name: 'GET /api/reports?locality=... (cache miss)' },
  });
  cacheMissLatency.add(missRes.timings.duration);
  const missOk = check(missRes, {
    'read miss status 200': (r) => r.status === 200,
    'read miss header MISS': (r) => r.headers['X-Cache'] === 'MISS',
  });
  errorRate.add(!missOk);

  // 3. Idempotent write path (10% of VU iterations, separate locality so HIT cache stays warm)
  if (__ITER % 10 === 0) {
    const writeRes = http.post(
      `${BASE_URL}/api/reports`,
      JSON.stringify({
        location: `Bench Corridor ${__VU}`,
        damage: 'Large Crack',
        locality: 'esplanade',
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
