# RoadGuard Benchmark & Chaos Verification Results

Measured directly against the RoadGuard Express Gateway on **December 24, 2026**.

## 1. Host Environment

| Spec | Value |
| :--- | :--- |
| **OS / Arch** | `darwin 23.6.0 (x64)` |
| **CPU** | `Intel(R) Core(TM) i5-1038NG7 CPU @ 2.00GHz (8 cores)` |
| **RAM** | `16.0 GB` |
| **Runtime** | Node.js `v24.21.0` (native, in-memory Firestore & Redis fallback) |
| **Runner** | `npm run benchmark` (`benchmarks/run_benchmark.js` — runs `k6 run benchmarks/loadtest.js` when `k6` is installed, or Node.js native concurrent HTTP runner otherwise) |

## 2. Load Test Summary (50 → 200 Concurrent Workers)

| Workload | Requests | Concurrency | Error Rate | Throughput (RPS) | p50 (ms) | p95 (ms) | p99 (ms) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `GET /api/reports` (`X-Cache: HIT`) | 2,000 | 200 | **0.00%** | **3,541.5** | 31.67 | 131.15 | 454.15 |
| `GET /api/reports?search=...` (`X-Cache: MISS`) | 600 | 100 | **0.00%** | **3,137.7** | 26.20 | 43.86 | 45.00 |
| `POST /api/reports` (`Idempotency-Key`) | 250 | 50 | **0.00%** | **1,757.8** | 21.35 | 43.95 | 49.39 |

> **Reproduce with `k6` (60s ramped 50 → 200 VUs):**
> ```bash
> BASE_URL=http://localhost:5001 k6 run benchmarks/loadtest.js
> ```
> **Reproduce without `k6` installed:**
> ```bash
> npm run benchmark
> ```

> **Interpretation Note:** In local single-process in-memory mode, both `HIT` and `MISS` paths avoid network round-trips, which is why their p50 latencies are within ~5 ms; at 200 concurrent workers the `HIT` burst hits event-loop/JSON serialization contention on the single Node thread (explaining the higher p99 tail at 200 vs 100 workers). With external Firestore + Redis (`docker-compose.yml`), Redis cache hits eliminate remote Firestore network round-trips.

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

*(When the Docker Compose decentralized stack is running, `npm run demo:chaos` automatically targets `docker compose stop node-ballygunge` / `docker compose start node-ballygunge`.)*
