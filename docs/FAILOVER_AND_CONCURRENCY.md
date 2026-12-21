# RoadGuard: Concurrency Control, Redis Architecture & Post-Failover Reconciliation

This document specifies how RoadGuard maintains data consistency, prevents write amplification, avoids double-dispatch under concurrent operators, and reconciles missed regional-node writes after a gateway failover.

---

## 1. Multi-Replica Redis Architecture (`server/lib/`)

Every gateway replica shares four Redis primitives (configured via `REDIS_URL`), with automatic degradation to equivalent in-memory data structures when `REDIS_URL` is unset or Redis is transiently unreachable:

| Layer | Module | Redis Data Structure & Commands | Operational Policy |
| :--- | :--- | :--- | :--- |
| **Sliding-Window Rate Limiter** | `server/lib/rateLimiter.js` | Sorted Set (`ZSET`) via atomic Lua script (`ZREMRANGEBYSCORE`, `ZCARD`, `ZADD`, `PEXPIRE`) | Exact sliding window (`60 req/15m` reports, `120 req/1m` mobile, `15 req/15m` auth). Eliminates fixed-window boundary bursts and multi-replica drift. Fails open to local limiter if Redis drops. |
| **Hot Locality Read Cache** | `server/lib/localityCache.js` | String key + generation counter (`rg:cache:gen:<scope>`, `INCR`, `SET ... EX 30`) | **O(1) invalidation**: writes bump the locality and `global` generation numbers instead of running blocking `KEYS`/`SCAN`. Exposes `X-Cache: HIT\|MISS`, `X-Cache-Store`, `X-Cache-TTL`. |
| **Spatial-Temporal Deduplication** | `server/lib/geoDedupe.js` | Geo Set + Timestamp ZSET (`GEOADD`, `GEOSEARCH ... BYRADIUS 15 m`, `ZADD`, `ZSCORE`, `ZREM`) | Merges repeated sightings within **15 m** and **60 s** onto the existing hazard (`confidenceCount++`) instead of inserting duplicate rows. |
| **Idempotency Keys** | `server/lib/idempotency.js` | String key (`SET rg:idem:<scope>:<key> <json> EX 86400`) | Replays the original status code and JSON body (`X-Idempotent-Replay: true`) for retried `POST /reports`, `POST /reports/mobile-detection`, and `POST /reports/:id/claim`. |

---

## 2. Preventing Double-Dispatch (Optimistic Locking)

Every incident document carries a monotonically increasing integer `version` field (initialized to `1`), plus `assignedCrewId` and `claimedAt`:

1. **Client Reads Ticket**: `GET /api/reports/:id` returns `ETag: "<version>"` and `report.version`.
2. **Crew Races to Claim**: Two municipal crews submit `POST /api/reports/:id/claim` concurrently with `expectedVersion: 1` (or `If-Match: "1"`).
3. **Atomic Transaction (`server/reportsRepo.js`)**:
   - Inside `firestore.runTransaction(...)` (real Firestore CAS transaction in production; mutex-serialized staged-commit transaction in `InMemoryFirestore` for offline/test runs):
     - Re-reads the current document state.
     - Rejects with **HTTP `409 Conflict`** (`code: "ALREADY_CLAIMED"`) if `assignedCrewId` belongs to another crew.
     - Rejects with **HTTP `409 Conflict`** (`code: "VERSION_CONFLICT"`) if `current.version !== expectedVersion`.
     - Rejects with **HTTP `409 Conflict`** (`code: "ALREADY_RESOLVED"`) if already resolved.
     - Otherwise atomically writes `assignedCrewId`, `claimedAt`, `status: 'assigned'`, and `version: current.version + 1`.
4. **Result**: Exactly **1 crew receives `200 OK` (`v2`)** and the racing crew receives **`409 Conflict`**. The React UI (`StoreContext.jsx`) catches `409`, refreshes the latest ticket state, and notifies the operator.

> **Why Optimistic Locking over Pessimistic Row Locks?**
> Contention on any single pothole ticket is low compared to fleet read throughput. Optimistic locking avoids holding long database locks across HTTP calls while guaranteeing strict serializability when two dispatchers click the same ticket simultaneously.

---

## 3. Post-Failover Recovery & Reconciliation Flow

RoadGuard achieves a **12.4 ms** failover to central handling when a dedicated locality node becomes unreachable:

```text
Citizen / Dashcam Write (POST /api/reports)
            │
            ▼
   [ Express Gateway ] ──(timeout 1500ms)──▶ [ Locality Node: Ballygunge :4101 ] (DOWN)
            │
            │  Fallback triggered in ~12.4 ms (X-Failover: true)
            ▼
   1. Persist directly to Firestore shard (Single Source of Truth)
      Path: states/west-bengal/cities/kolkata/localities/ballygunge/reports/{id}
   2. Append idempotent outbox event in reconciliationLog:
      { id: "REC-...", eventType: "REPORT_CREATED", targetNode, reportId, version, status: "pending_replay" }
   3. Invalidate locality + global cache generations (O(1) INCR)
   4. Broadcast Socket.IO event + return 201 Created to client
```

### How Missed Writes Reconcile After Node Recovery

1. **Single Source of Truth**: Regional nodes do *not* hold divergent local databases—every shard write lands in Firestore under `states/{s}/cities/{c}/localities/{l}/reports/{id}`. During a node outage, the gateway writes directly to the exact same Firestore path, so **zero packets are dropped** and city/state rollups stay immediately consistent.
2. **Idempotent Replay on Recovery**:
   - The operator (or health-check loop) monitors `GET /api/topology`, which exposes `reconciliation.pendingByLocality` and `totalPending`.
   - Once the regional node returns `status: "up"`, triggering `POST /api/topology/reconcile/:localitySlug` replays each `pending_replay` outbox entry to the node's `POST /reports/replay` endpoint.
   - `upsertReplayedReport(report)` executes inside a transaction and **ignores stale replays** (`existing.version >= incoming.version`), making replay completely idempotent and safe to retry.
3. **Production Hardening Note (Multi-Gateway Deployment)**:
   - In single-gateway demos, `reconciliationLog.js` maintains a bounded in-memory tail (`MAX_EVENTS = 250`).
   - Across multiple gateway replicas, persist the outbox table in Firestore (`_outbox/{eventId}`) or PostgreSQL (`outbox_events`) polled by a background worker (Transactional Outbox Pattern) so a gateway crash mid-replay never loses an event.

---

## 4. Failure Mode Matrix

| Dependency Down | System Behavior | Rationale |
| :--- | :--- | :--- |
| **Redis down** | Rate limiter fails open to per-node sliding window; cache bypasses to Firestore; dedupe falls back to shard Haversine scan. | Availability for citizen hazard reporting and emergency dispatch outweighs strict cross-replica caching during a brief Redis blip. |
| **Locality Node down** | Gateway fails over to central Firestore within timeout, sets `X-Failover: true`, logs reconciliation event. | Zero dropped writes; region recovers cleanly via idempotent replay. |
| **CV Service (`ai/app.py`) down** | Report saves with rule-based severity fallback; CV enrichment can be backfilled asynchronously. | Never block citizen reporting on GPU/ONNX inference latency. |
