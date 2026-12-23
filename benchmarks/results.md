# RoadGuard Benchmark & Chaos Verification Results

Measured directly against the RoadGuard Express Gateway on **December 24, 2026** (apples-to-apples HIT vs. MISS on the exact same endpoint and `2,835`-byte payload, warmed keep-alive pool).

## 1. Host Environment & Methodology

| Spec | Value |
| :--- | :--- |
| **OS / Arch** | `darwin 23.6.0 (x64)` |
| **CPU** | `Intel(R) Core(TM) i5-1038NG7 CPU @ 2.00GHz (8 cores)` |
| **RAM** | `16.0 GB` |
| **Runtime** | Node.js `v24.21.0` |
| **DB Read Latency Model** | `SIMULATED_DB_READ_DELAY_MS=20` (models a realistic 20 ms Firestore read hop) |
| **Benchmark Endpoint (HIT & MISS)** | `GET /api/reports?locality=park-street` (`2,835` bytes, 5 seeded records, 150-req warmup) |
| **MISS Flag** | `X-Bypass-Cache: 1` (forces DB read hop without altering URL or payload size) |
| **Runner** | `npm run benchmark` (`benchmarks/run_benchmark.js` — uses `k6 run benchmarks/loadtest.js` when `k6` is installed, or Node.js native concurrent runner otherwise) |

## 2. Apples-to-Apples Load Test Summary

| Workload | Payload | Requests | Concurrency | Error Rate | Throughput (RPS) | p50 (ms) | p95 (ms) | p99 (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `GET /api/reports?locality=park-street` (`X-Cache: HIT`) | 2,835 B | 1,000 | 100 | **0.00%** | **2,494.1** | **37.37** | **61.05** | 97.52 |
| `GET /api/reports?locality=park-street` (`X-Cache: MISS`, `X-Bypass-Cache: 1`) | 2,835 B | 1,000 | 100 | **0.00%** | **1,879.7** | **54.28** | **65.06** | 68.33 |
| `POST /api/reports` (`Idempotency-Key`) | 820 B | 250 | 50 | **0.00%** | **2,088.1** | **19.07** | **37.61** | 39.24 |

**Observed Cache Benefit (Identical Endpoint & Payload):**
- **p50 Latency:** `37.37 ms` (`HIT`) vs `54.28 ms` (`MISS`) — **31.2% faster**
- **p95 Latency:** `61.05 ms` (`HIT`) vs `65.06 ms` (`MISS`) — **6.2% faster**
- **Throughput:** `2,494.1 RPS` (`HIT`) vs `1,879.7 RPS` (`MISS`) — **+32.7% higher RPS**

> **Raw JSON Output:**
> ```json
> {
>   "host": {
>     "os": "darwin 23.6.0 (x64)",
>     "cpu": "Intel(R) Core(TM) i5-1038NG7 CPU @ 2.00GHz (8 cores)",
>     "ramGb": "16.0",
>     "node": "v24.21.0",
>     "simulatedDbReadDelayMs": 20,
>     "runner": "Node.js native fallback (k6 not installed on host; k6 script at benchmarks/loadtest.js)"
>   },
>   "results": [
>     { "name": "GET /api/reports?locality=park-street (Cache HIT, 100 concurrent)", "requests": 1000, "payloadBytes": 2835, "errors": 0, "errorRatePct": 0, "p50": 37.37, "p95": 61.05, "p99": 97.52, "rps": 2494.1, "elapsedSec": 0.4 },
>     { "name": "GET /api/reports?locality=park-street (Cache MISS via X-Bypass-Cache: 1, 100 concurrent)", "requests": 1000, "payloadBytes": 2835, "errors": 0, "errorRatePct": 0, "p50": 54.28, "p95": 65.06, "p99": 68.33, "rps": 1879.7, "elapsedSec": 0.53 },
>     { "name": "POST /api/reports (Idempotency-Key, 50 concurrent)", "requests": 250, "payloadBytes": 820, "errors": 0, "errorRatePct": 0, "p50": 19.07, "p95": 37.61, "p99": 39.24, "rps": 2088.1, "elapsedSec": 0.12 }
>   ]
> }
> ```

> **Reproduce with `k6` (60s ramped 50 → 200 VUs):**
> ```bash
> BASE_URL=http://localhost:5001 k6 run benchmarks/loadtest.js
> ```
> **Reproduce without `k6` installed:**
> ```bash
> npm run benchmark
> ```

## 3. One-Command Chaos Failover Summary (`npm run demo:chaos`)

Executed in `ephemeral-local-mesh` mode (`scripts/chaos_failover.js`):

```text
=== RoadGuard Chaos Failover Verification (ephemeral-local-mesh) ===
[PASS] Step 1: Baseline write to Ballygunge succeeded (201 Created, id=RG-1029)
[PASS] Step 2-3: 20/20 concurrent writes survived outage with X-Failover: true in 84.0 ms (0 dropped)
[PASS] Step 4: Node recovered and replayed 20/20 outbox events (0 remaining)
[PASS] Step 5: Ballygunge (20 records) reconciled 100% with all 20 central failover writes

=== CHAOS FAILOVER SUMMARY: ALL 5/5 CHECKS PASSED in 1.54s ===
```

*(When the Docker Compose decentralized stack is running, `npm run demo:chaos` automatically runs `docker compose stop node-ballygunge` / `docker compose start node-ballygunge`.)*
