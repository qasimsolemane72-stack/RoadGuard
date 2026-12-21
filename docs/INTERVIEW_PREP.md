# RoadGuard: Eternal (Zomato & Blinkit) Interview Prep Guide

Focused non-DSA prep aligned with the upgraded RoadGuard codebase: relational schema modeling, REST & WebSocket API contracts, real-time trade-offs, a crisp 2-minute pitch, and 3 concrete ownership stories grounded in real engineering decisions from this repository.

---

## 1. Product-Flavored LLD: Relational Schema (PostgreSQL + PostGIS)

If asked to migrate RoadGuard from Firestore geo-shards to PostgreSQL for strict relational queries, joins, and ACID dispatch:

```sql
-- 1. Administrative shards / regions
CREATE TABLE localities (
  id            BIGSERIAL PRIMARY KEY,
  state_slug    TEXT NOT NULL,
  city_slug     TEXT NOT NULL,
  locality_slug TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  node_url      TEXT,
  UNIQUE (state_slug, city_slug, locality_slug)
);

-- 2. Municipal repair crews (fleet units)
CREATE TABLE crews (
  id            TEXT PRIMARY KEY,               -- e.g. 'F-01', 'IU-03'
  name          TEXT NOT NULL,
  locality_id   BIGINT REFERENCES localities(id),
  status        TEXT NOT NULL CHECK (status IN ('available', 'en_route', 'busy', 'maintenance')),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Road hazard reports / tickets (optimistic locking via version)
CREATE TABLE hazards (
  id               TEXT PRIMARY KEY,            -- e.g. 'RG-1029'
  locality_id      BIGINT NOT NULL REFERENCES localities(id),
  damage_type      TEXT NOT NULL,
  severity         TEXT NOT NULL CHECK (severity IN ('minor', 'moderate', 'critical')),
  ai_score         SMALLINT NOT NULL CHECK (ai_score BETWEEN 1 AND 100),
  status           TEXT NOT NULL CHECK (status IN ('open', 'assigned', 'repair', 'resolved')),
  version          INT NOT NULL DEFAULT 1,
  confidence_count INT NOT NULL DEFAULT 1,
  assigned_crew_id TEXT REFERENCES crews(id),
  claimed_at       TIMESTAMPTZ,
  lat              DOUBLE PRECISION,
  lng              DOUBLE PRECISION,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Composite index for the hottest dashboard query:
-- "Open critical hazards in Salt Lake sorted by newest"
CREATE INDEX idx_hazards_locality_status_created
  ON hazards (locality_id, status, severity, created_at DESC);

-- Partial index for active geo-deduplication window (ignores resolved tickets)
CREATE INDEX idx_hazards_active_last_seen
  ON hazards (locality_id, last_seen_at DESC)
  WHERE status <> 'resolved';

-- 4. Append-only dispatch audit log (prevents double-dispatch forensics)
CREATE TABLE dispatches (
  id            BIGSERIAL PRIMARY KEY,
  hazard_id     TEXT NOT NULL REFERENCES hazards(id),
  crew_id       TEXT NOT NULL REFERENCES crews(id),
  action        TEXT NOT NULL CHECK (action IN ('claimed', 'released', 'advanced', 'resolved')),
  prev_version  INT NOT NULL,
  new_version   INT NOT NULL,
  actor_id      TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_dispatches_hazard_created ON dispatches (hazard_id, created_at DESC);

-- 5. Idempotency & transactional outbox tables
CREATE TABLE idempotency_keys (
  scope         TEXT NOT NULL,
  idem_key      TEXT NOT NULL,
  status_code   SMALLINT NOT NULL,
  response_body JSONB NOT NULL,
  expires_at    TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (scope, idem_key)
);

CREATE TABLE outbox_events (
  id            TEXT PRIMARY KEY,
  target_node   TEXT NOT NULL,
  locality_slug TEXT NOT NULL,
  event_type    TEXT NOT NULL,
  payload       JSONB NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending_replay', 'replayed', 'dead_letter')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  replayed_at   TIMESTAMPTZ
);

CREATE INDEX idx_outbox_pending ON outbox_events (locality_slug, status, created_at)
  WHERE status = 'pending_replay';
```

**Optimistic Lock SQL Equivalent (CAS Update):**
```sql
UPDATE hazards
SET assigned_crew_id = $1,
    status = 'assigned',
    claimed_at = NOW(),
    version = version + 1,
    updated_at = NOW()
WHERE id = $2
  AND version = $3
  AND status <> 'resolved'
  AND (assigned_crew_id IS NULL OR assigned_crew_id = $1)
RETURNING *;
-- 0 rows affected => return HTTP 409 Conflict with current row state
```

---

## 2. REST & WebSocket API Contracts

| Endpoint | Headers | Key Response Codes | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/reports?locality=Salt+Lake&severity=critical` | — | `200 OK` | Returns `X-Cache: HIT\|MISS`, `X-Cache-Store: redis\|memory`, `X-Cache-TTL: 30`, optional `X-Failover: true`. |
| `POST /api/reports` | `Idempotency-Key` | `201 Created`, `200 OK` (dedup merged), `400`, `429` | Rate-limited `60 req/15m` via Redis Lua sliding window. |
| `POST /api/reports/mobile-detection` | `Idempotency-Key` | `201 Created`, `200 OK` (`deduplicated: true`), `400`, `429` | Deduplicates within `15m / 60s`; bumps `confidenceCount`. |
| `POST /api/reports/:id/claim` | `Authorization: Bearer`, `If-Match: "1"`, `Idempotency-Key` | `200 OK` (`ETag: "2"`), `401`, `404`, **`409 Conflict`** | `code`: `ALREADY_CLAIMED`, `VERSION_CONFLICT`, or `ALREADY_RESOLVED`. |
| `PATCH /api/reports/:id/advance` | `Authorization: Bearer`, `If-Match: "2"` | `200 OK` (`ETag: "3"`), `401`, `404`, **`409 Conflict`** | Optimistic lock check before moving `open → assigned → repair → resolved`. |
| `GET /api/topology` | — | `200 OK` | Node health + `infrastructure.{redis,cache,dedupe}` + `reconciliation` outbox summary. |
| `POST /api/topology/reconcile/:localitySlug` | `Authorization: Bearer` | `200 OK`, `404` | Replays `pending_replay` events idempotently to recovered node. |

**WebSocket (`Socket.IO`) Events:**
- `system:online` `{ time }` — confirms live push connectivity.
- `report:created` `{ ...report }` — new hazard inserted.
- `report:updated` `{ ...report }` — status advanced, crew claimed, or deduplicated `confidenceCount` incremented.
- `report:deleted` `{ id }` — removes ticket across open dashboards.
- `activity:created` / `notification:created` — live alert feed updates.

---

## 3. Real-Time Transport Trade-Offs (Whiteboard Cheat Sheet)

| Approach | Direction | Overhead & Infra | Best For | Why / Why Not in RoadGuard |
| :--- | :--- | :--- | :--- | :--- |
| **Short Polling** | Client → Server | Highest (repeated HTTP headers + empty responses) | Low-frequency health checks (`Topology.jsx` every `4s` is fine) | Too wasteful for sub-second dashboard alerts & live incident bursts. |
| **Long Polling** | Server holds request | Medium (reconnect churn per event) | Legacy firewalls blocking WS upgrades | Socket.IO automatically falls back to polling before upgrading to WS. |
| **Server-Sent Events (SSE)** | Server → Client only | Low (standard HTTP/2, auto-reconnect built-in) | One-way feeds (live order status, notification stream) | Strong alternative for read-only dashboards; less ergonomic if clients push live telemetry over the same socket. |
| **WebSockets (`Socket.IO`)** | Full-duplex | Very low per message; requires sticky sessions or Redis pub/sub adapter at multi-node scale | Bidirectional live dispatch, fleet GPS, collaborative war rooms | Used in RoadGuard for instant multi-tab sync (`report:created`, `report:updated`, `fleet:updated`) with automatic polling fallback. |

---

## 4. Crisp 2-Minute Project Pitch (Stop After 2 Min!)

> **0:00–0:25 — Problem & Product:**
> "RoadGuard is a distributed municipal road-intelligence platform and 3D V2I digital twin. Citizens and vehicle dashcams stream pothole detections, the system scores and deduplicates hazards in real time, dispatches repair crews without double-assignment, and visualizes active road defects on a Three.js holographic projection aligned directly onto real Google Maps roads."
>
> **0:25–1:05 — Architecture (Left to Right):**
> "Requests hit a Node.js Express gateway backed by **Redis** for three jobs: an atomic Lua **sliding-window rate limiter**, **O(1) generation-versioned locality read caching**, and **15m / 60s `GEOADD`/`GEOSEARCH` pothole deduplication**. Writes route to dedicated regional locality nodes (Ballygunge, Salt Lake, Shibpur) over **Firestore geo-shards**, while CPU-heavy RDD2022 computer-vision inference stays isolated in a **Python FastAPI ONNX** service so Node's event loop never blocks. Live updates broadcast via **Socket.IO** to the React 19 dashboard and 3D Holo-Twin."
>
> **1:05–1:40 — Consistency & Resilience:**
> "Two failure modes I explicitly solved: first, **write amplification** — 15 dashcams hitting the same pothole within 60 seconds increment a single `confidenceCount` instead of inserting 15 duplicate tickets. Second, **double-dispatch and outages** — crew claims use atomic **optimistic locking** on a `version` field (returning `409 Conflict` to the loser), and if a locality node drops, the gateway fails over to central Firestore in ~12.4 ms and queues an **idempotent outbox replay** event."
>
> **1:40–2:00 — Hand Off the Wheel:**
> "It ships with 61 automated tests, Docker Compose with Redis, CI, and a 1-click live demo. Happy to dive deeper into the **Redis Lua limiter**, **concurrency/failover design**, or the **3D geospatial road alignment**—whichever is most useful."

---

## 5. Three Ownership & Debugging Stories (STAR Format)

### Story 1 — Fixing "Imaginary" Floating Roads After Discovering an Overpass API Ban
- **Situation:** The first 3D Digital Twin rendered roads floating above the map using guessed diagonal waypoints. When I tested live road fetching, `overpass-api.de` returned a permanent IP ban JSON error instead of road vectors.
- **Action:** Diagnosed why `fetchSurroundingRoads` failed silently, verified **OSRM** (`router.project-osrm.org`) and an unblocked Overpass mirror (`maps.mail.ru`), replaced `CatmullRomCurve3` (which overshot 90° street intersections) with a piecewise-linear `RoadPolyline` ribbon sampler, and flushed roads + real extruded building footprints directly onto Web Mercator Google Maps tiles.
- **Result:** 363 real Salt Lake Sector V roads and building footprints aligned 1:1 with Google Maps streets with zero console errors.

### Story 2 — Preventing Split-Origin 404s, CORS Failures, and Cold Demo Friction
- **Situation:** Splitting the stack across Vercel (frontend) and Railway (persistent Socket.IO backend) exposed three gaps: `client.js` hardcoded `/api`, `socket.js` connected to `window.location.origin`, and `server/index.js` blocked production startup with default passwords while recruiters had no clue how to log in.
- **Action:** Wired `VITE_BACKEND_URL`/`VITE_API_BASE_URL`/`VITE_SOCKET_URL`, updated `cors` to parse comma-separated origin lists, added `POST /api/auth/demo` gated behind `ENABLE_DEMO_LOGIN`, and added a **1-Click Demo Access** button alongside `vercel.json`/`railway.json` configs and automated API tests.
- **Result:** Recruiters click one button to enter the full live dashboard + 3D Digital Twin while production admin credentials remain strictly enforced.

### Story 3 — Designing Dual-Mode Infrastructure (Redis + Zero-Config Fallback)
- **Situation:** Production multi-replica gateways require Redis for consistent rate limiting, caching, and geohash dedupe—yet forcing evaluators to install Redis/Firebase locally breaks the 60-second quickstart.
- **Action:** Built thin dual-mode adapters (`redisClient.js`, `rateLimiter.js`, `localityCache.js`, `geoDedupe.js`) plus a mutex-serialized transactional `InMemoryFirestore`. Tests inject a fake Redis client to exercise the exact Lua `eval` and `GEOADD`/`GEOSEARCH` paths while offline clones fall back seamlessly with zero crashes.
- **Result:** Full production Redis architecture verified in Docker Compose and unit/integration tests (`59/59` passing) without sacrificing zero-config local execution.
