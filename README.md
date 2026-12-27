# RoadGuard: Distributed Municipal Road Intelligence & 3D V2I Digital Twin

[![CI](https://github.com/qasimsolemane72-stack/RoadGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/qasimsolemane72-stack/RoadGuard/actions/workflows/ci.yml)
[![Node.js LTS](https://img.shields.io/badge/Node.js-22.x%20%7C%2024.x%20LTS-339933?logo=node.js)](https://nodejs.org)
[![React Version](https://img.shields.io/badge/React-19.2-61DAFB?logo=react)](https://react.dev)
[![Redis 7](https://img.shields.io/badge/Redis-7%20Lua%20%7C%20GEO%20%7C%20Cache-DC382D?logo=redis)](https://redis.io)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1%20Swagger-85EA2D?logo=openapiinitiative)](docs/openapi.yaml)
[![Three.js WebGL](https://img.shields.io/badge/Three.js-3D%20Holo--Twin-00F0FF?logo=threedotjs)](https://threejs.org)
[![Docker Support](https://img.shields.io/badge/Docker-Standard%20%26%20Decentralized-2496ED?logo=docker)](https://www.docker.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **CI Pipeline:** Automated `oxlint`, `npm audit --audit-level=high`, backend coverage (`node --test --experimental-test-coverage`), Vitest smoke tests, and Vite production build run on **Node.js 22.x & 24.x LTS** via [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

**RoadGuard** is a distributed municipal road-damage monitoring platform and 3D Vehicle-to-Infrastructure (V2I) digital twin. It integrates real-time citizen/dashcam ingestion, **ESP32/SAE J2735 OBU telemetry** (`POST /api/telemetry/obu`), **Redis-backed sliding-window rate limiting, hot locality read caching, and 15 m / 60 s geohash pothole deduplication**, atomic optimistic locking (`409 Conflict`) to prevent double-dispatch, post-failover outbox replay, **OpenAPI 3.1 / Swagger UI (`/api/docs`)**, **`pino` JSON tracing (`X-Request-ID`)**, **Prometheus `/metrics`**, RDD2022 computer-vision hazard classification, a **Three.js WebGL holographic road projection aligned 1:1 over ToS-compliant Web Mercator map tiles (Esri ArcGIS)**, and an Eclipse SUMO/TraCI closed-loop traffic simulation network.

![RoadGuard 18-Second Live Walkthrough Demo](docs/screenshots/roadguard-demo.gif)

- **3D Digital Twin Snapshot:** [Esri Satellite Holographic View](docs/screenshots/digital-twin-holo.png)

---

## 1. System Architecture

*(All reproducible load-test latencies and throughput metrics are maintained exclusively in Section 6 & [`benchmarks/results.md`](benchmarks/results.md) as the single source of truth.)*

```
                    ┌────────────────────────────────────────────────────────┐
                    │               RoadGuard React 19 Frontend               │
                    │  (Vite, Three.js 3D Holo-Twin, Leaflet, Socket.IO)      │
                    └───────────────────────────┬────────────────────────────┘
                                                │ REST / WebSockets / Reverse Proxy
                                                ▼
                    ┌────────────────────────────────────────────────────────┐
                    │       Express Gateway (Local :5001 / Docker :4000)     │
                    │   - Helmet CSP + Strict CORS + UUID X-Request-ID (pino)│
                    │   - Redis Lua Sliding-Window Limiter (60 req/15m)      │
                    │   - O(1) Locality Cache (TTL 30s) & Geohash Dedupe     │
                    │   - Idempotency-Key NX Lock + Optimistic Lock (409)    │
                    │   - OpenAPI 3.1 (/api/docs) & Prometheus (/metrics)    │
                    │   - Dynamic Locality Router + Failover Outbox Log      │
                    └───────┬───────────────────┬────────────────────┬───────┘
                            │                   │                    │
              ┌─────────────┴──────────┐        │      ┌─────────────┴──────────┐
              ▼                        ▼        │      ▼                        ▼
     [ Locality: Ballygunge ] [ Locality: Salt Lake ]  │ [ Locality: Shibpur ]  │
     (Port 4101 · Read/Write) (Port 4102 · Read/Write) │ (Port 4103 · R/W)      │
              │                        │        │      │                        │
              └─────────────┬──────────┘        │      └─────────────┬──────────┘
                            ▼                   │                    ▼
                 [ City Node: Kolkata ]         │          [ City Node: Howrah ]
                 (Port 4201 · Rollup)           │          (Port 4202 · Rollup)
                            │                   │                    │
                            └─────────────┬─────┴────────────────────┘
                                          ▼
                             [ State Node: West Bengal ]
                             (Port 4301 · Aggregator)
                                          │
                        ┌─────────────────┴──────────────────┐
                        ▼                                    ▼
       ┌─────────────────────────────────┐  ┌─────────────────────────────────┐
       │   Firestore Geo-Partitioned     │  │   AI CV, Hardware OBU & SUMO    │
       │   states/{s}/cities/{c}/        │  │   - FastAPI ONNX (RDD2022)      │
       │   localities/{l}/reports        │  │   - ESP32/SAE J2735 OBU Ingest  │
       │   (In-Memory TX fallback)       │  │   - Eclipse SUMO / TraCI Twin   │
       └─────────────────────────────────┘  └─────────────────────────────────┘
```

---

## 2. Design Decisions, Trade-Offs & Failure Boundaries

### Core Architectural Trade-Offs (ADRs)

| Decision | Chosen Solution | Alternative | Rationale & Trade-Off |
| :--- | :--- | :--- | :--- |
| **[Primary Database](docs/ADR/0001-primary-database.md)** | Firestore geo-partitioned collections | PostgreSQL + PostGIS | Maps naturally to State/City/Locality sharding with real-time listeners; trade-off is weaker ad-hoc spatial joins than PostGIS (relational schema documented in [ARCHITECTURE_AND_LLD.md](docs/ARCHITECTURE_AND_LLD.md)). |
| **[Inter-Node Comms](docs/ADR/0002-inter-node-comms.md)** | Express HTTP mesh + Socket.IO | gRPC or Kafka / NATS | HTTP/JSON speeds up development, tracing (`X-Request-ID`), and debugging; trade-off is higher serialization overhead and tighter coupling than an async event bus. |
| **[Dispatch Locking](docs/ADR/0003-dispatch-locking.md)** | Optimistic Locking (`ETag` / `409 Conflict`) | Pessimistic Locking / Redlock | Crew claims have low-to-moderate contention; optimistic locking avoids distributed lock leases and deadlocks while preventing double-dispatch. |
| **[3D Visualization](docs/ADR/0004-3d-visualization.md)** | Three.js WebGL over Web Mercator | Deck.gl or CesiumJS | Provides full custom holographic shader control with minimal vendor lock-in; trade-off is maintaining 1:1 coordinate projection math and Overpass mirror caching manually. |

### Consistency & Failure Boundaries
- **Post-Failover Stale Read Window:** If a locality node restarts before `POST /api/topology/reconcile/:localitySlug` finishes replaying missed outbox events, reads served directly by that node are briefly stale until replay completes.
- **Redis Outage Fallback:** If Redis goes down, rate limiting degrades gracefully to per-instance in-memory sliding windows — preserving availability, but shifting enforcement from globally strict to per-replica.
- **Spatial Deduplication Edge Case:** The `15 m / 60 s` geohash window prevents dashcam report storms, but two distinct potholes within 15 meters reported inside the same minute will be coalesced into one incident.

---

## 3. 60-Second Quickstart

### Prerequisites
- Node.js **22.x or 24.x (LTS)**
- npm 10.x or higher

### Local Development
```bash
# 1. Install dependencies
npm install
npm --prefix server install

# 2. Configure environment (uses zero-config demo mode out-of-the-box)
cp .env.example .env
cp server/.env.example server/.env

# 3. Start full stack (Gateway :5001 + Frontend :5173)
npm run dev:full
```
- Dashboard: **http://localhost:5173** (click **⚡ 1-Click Demo Access (Judge / Recruiter)**, or sign in with `admin` / `roadguard123`).
- Mobile Sensor Capture (phone accelerometer + GPS): **http://localhost:5173/mobile.html** (for a physical phone, expose `:5001` via HTTPS such as `cloudflared tunnel --url http://127.0.0.1:5001 --edge-ip-version 4 --protocol http2` or deploy to Railway, and set `PUBLIC_BACKEND_URL` so the QR code auto-populates; see [server/MOBILE_INGESTION.md](server/MOBILE_INGESTION.md)).
- Swagger UI (OpenAPI 3.1): **http://localhost:5001/api/docs**
- Prometheus Metrics: **http://localhost:5001/metrics**
- Simulate ESP32 / SAE J2735 OBU Packets: `npm run obu:simulator`

---

## 4. Cloud & Container Deployment

### Split Cloud Hosting (`vercel.json` + `railway.json` / `render.yaml`)
1. **Backend on [Railway](https://railway.app)** (builds `Dockerfile.server`, persistent Express + Socket.IO + optional Redis add-on):
   - Set `NODE_ENV=production`, `ENABLE_DEMO_LOGIN=true`, `JWT_SECRET` (32+ chars), `ADMIN_PASSWORD` (unique strong secret), `CORS_ORIGIN` (comma-separated frontend origins), and optional `REDIS_URL`.
2. **Frontend on [Vercel](https://vercel.com)** (`vercel.json` configured for Vite SPA):
   - Set `VITE_BACKEND_URL`, `VITE_API_BASE_URL` (`.../api`), and `VITE_SOCKET_URL` to your Railway backend URL.
   - Optionally set `VITE_GOOGLE_MAPS_API_KEY` to enable the official Google Map Tiles API session endpoint (otherwise defaults to ToS-compliant Esri ArcGIS tiles).

### Docker Compose (Standard & 6-Node Decentralized Mesh + Redis 7)
```bash
# Standard stack (Redis 7 + Gateway :4000 + Nginx Frontend :5173 / :80)
docker compose up --build

# Full 6-node decentralized mesh + Redis 7
docker compose --profile decentralized up --build
```
Verify live node health, Redis state, cache hit rate, and failover outbox under **Node Topology**.

---

## 5. Security, RBAC & Demo Sandboxing

| Role | Access Scope | Auth Enforcement |
| :--- | :--- | :--- |
| **Citizen** | Submit geo-tagged hazard reports (`POST /api/reports`), upload photos, view public feeds (`GET /api/reports`, `/api/stats`, `/api/topology`). | Public read/submit protected by distributed sliding-window rate limits (`60 req/15m`), MIME/5MB upload filtering, and `Idempotency-Key` replay protection. |
| **Repair Crew** | Claim open tickets atomically (`POST /api/reports/:id/claim`), advance repair status (`PATCH /api/reports/:id/advance`), update fleet status. | Bearer JWT required (`requireAuth`, 12h expiration) + `ETag` / `If-Match` optimistic locking (`409 Conflict` against double-dispatch). |
| **Municipal Admin** | All crew operations plus report deletion (`DELETE /api/reports/:id`), workflow progression, settings updates, and post-failover reconciliation replay (`POST /api/topology/reconcile/:localitySlug`). | Bearer JWT required (`expiresIn: '12h'`; stateless token expiry — clients re-authenticate on `401`). Production startup rejects default `ADMIN_PASSWORD` or short `JWT_SECRET`. |

- **HTTP Hardening:** `helmet` (security headers + CSP tuned for `/api/docs`) and strict comma-separated `CORS_ORIGIN` allowlists exposing observability headers (`X-Request-ID`, `X-Cache`, `X-Failover`, `ETag`, `RateLimit-Remaining`, `Retry-After`).
- **ToS-Compliant Map Tiles & Demo Safety:** The 3D Holo-Twin uses standard Web Mercator (`EPSG:3857`) **Esri ArcGIS** slippy tiles (`{z}/{y}/{x}`, zero API key, zero watermark) with visible corner attribution (`© Esri · © OpenStreetMap contributors`):
  - **Holo-Dark:** Esri World Dark Gray Canvas (`server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`)
  - **Satellite:** Esri World Imagery (`server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`)
  - **Roads:** Esri World Street Map (`server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}`)
  - **Optional Google Map Tiles API:** Set `VITE_GOOGLE_MAPS_API_KEY` to enable the official session endpoint via `tile.googleapis.com` (otherwise Esri ArcGIS tiles render out-of-the-box).
  - Road/building vector overlays come from OSM Overpass mirrors (`overpass.private.coffee` → `overpass.kumi.systems` → `maps.mail.ru`, cached in `sessionStorage`) and OSRM street centerlines. For public demos without Google Cloud credentials, the backend runs an isolated `InMemoryFirestore` sandbox resettable via `npm --prefix server run seed:reset`; set `ENABLE_DEMO_LOGIN=false` to disable demo access.

---

## 6. Automated Verification, Benchmarks & Chaos Proof

RoadGuard includes **72 automated tests** (54 backend unit/integration + 18 frontend Vitest smoke tests), reproducible load benchmarking, and an automated 5-step chaos failover verifier:

```bash
npm run test:all                        # Run backend + frontend test suites
npm --prefix server run test:coverage   # Run backend coverage report
npm run lint                            # oxlint static analysis
npm run build                           # Vite production bundle check
npm run benchmark                       # k6 (benchmarks/loadtest.js) or native 100-VU runner
npm run demo:chaos                      # 5-step regional outage -> X-Failover -> replay proof
```

- **Apples-to-Apples Load Results** (`GET /api/reports?locality=park-street`, identical `2,835`-byte payload, `100` concurrent workers, `1,000` reqs/phase, `SIMULATED_DB_READ_DELAY_MS=20`, warmed keep-alive pool, **0.00% errors**):
  - `X-Cache: HIT`: **2,494.1 RPS** — p50 **`37.37 ms`**, p95 **`61.05 ms`**, p99 `97.52 ms`
  - `X-Cache: MISS` (`X-Bypass-Cache: 1`, benchmark mode only): **1,879.7 RPS** — p50 **`54.28 ms`**, p95 **`65.06 ms`**, p99 `68.33 ms`
  - `POST /api/reports` (`Idempotency-Key`, 50 concurrent, 250 reqs): **2,088.1 RPS** — p50 **`19.07 ms`**, p95 **`37.61 ms`**, p99 `39.24 ms`
  - Cache speedup: **31.2% lower p50**, **6.2% lower p95**, **+32.7% higher RPS**.
  - Full host specs & raw output: [benchmarks/results.md](benchmarks/results.md).
- **Chaos Failover Proof (`npm run demo:chaos`):** `5/5` checks passed in `1.54s` — 20/20 concurrent writes survived Ballygunge outage with `X-Failover: true` (`0` dropped) and reconciled 20/20 on recovery.
- **Observability:** Structured JSON logs via `pino` with end-to-end UUID `X-Request-ID` forwarding, OpenAPI 3.1 Swagger UI at `/api/docs` ([docs/openapi.yaml](docs/openapi.yaml)), and Prometheus exposition at `/metrics` (`http_request_duration_seconds`, `redis_cache_hits_total`, `redis_cache_misses_total`, `optimistic_lock_conflicts_total`, `failover_events_total`, `obu_telemetry_events_total`).
- **Deep Dive Docs:** [Concurrency, Redis & Post-Failover Reconciliation](docs/FAILOVER_AND_CONCURRENCY.md) · [Architecture, LLD & API Contracts](docs/ARCHITECTURE_AND_LLD.md) · [Demo Walkthrough Script](docs/DEMO_WALKTHROUGH_SCRIPT.md).

---

## 7. Hardware OBU, 3D Holographic Digital Twin & ITS Research

- **IoT Hardware Hub & Live Smartphone Waveform (`src/pages/IoTHub.jsx`, `server/routes/iot.js`, `server/public/mobile.html`):** Fixed-`30 Hz` **`10-second` rolling-window 6-DOF oscilloscope** (with **Peak Hold** line, `WS: LIVE` status badge, and `4s` abort-safe streaming) driven by **all 3 sources** over Socket.IO (`iot:telemetry` / `iot:bump`): (1) **real smartphone** `DeviceMotionEvent` streaming (`~4 Hz`, `streamOnly: true` to avoid ticket spam) via an offline-generated **QR code linker** backed by `GET /api/iot/mobile-info` (`localStorage` persistence, `NOT SCANNABLE` localhost guard, and stale Quick Tunnel auto-refresh), (2) **ESP32-S3 / SAE J2735 OBU** packets, and (3) **3 interactive synthetic trigger buttons** (`2.85g`, `3.60g`, `2.10g`). Every phone bump fans out across the app: priority-scored report, pulsing **`LIVE!`** flag on the **Live Map**, cross-app action banner (**View on Live Map** / **Open Live 3D Twin**), and a **temporary 3D V2I Holo-Twin** (`src/utils/mobileTwin.js`, `src/utils/roadGraph.js`) that snaps onto the real surrounding OSM road path and computes a real **Dijkstra street-grid detour** around the impact hazard (explicitly badged `REAL GPS` vs `DEMO COORDS`, replaced on the next phone input). See [MOBILE_INGESTION.md](server/MOBILE_INGESTION.md).
- **ESP32-S3 / SAE J2735 OBU Telemetry (`POST /api/telemetry/obu`, `scripts/simulate_obu.js`):** Ingests `{ vehicleId, lat, lng, zAxisPeakG, classification: "pothole" | "speed_breaker", timestamp, signature }` packets with optional HMAC-SHA256 verification (`OBU_SIGNING_SECRET`). High-severity pothole packets (`>= 1.5g`) flow through Redis geohash deduplication and render live over Socket.IO (`obu:telemetry`) on the 3D Holo-Twin. See [IOT_HARDWARE_INTEGRATION_SPEC.md](docs/IOT_HARDWARE_INTEGRATION_SPEC.md).
- **3D Web Mercator Holo-Twin (`src/components/HologramRoadTwin.jsx`, `src/pages/DigitalTwin.jsx`):** 5×5 Web Mercator tile projection (**Esri World Dark Gray Canvas**, **Esri World Imagery**, **Esri World Street Map**, plus optional official Google Map Tiles API via `VITE_GOOGLE_MAPS_API_KEY`), corner attribution, OSRM real-road ribbons across 4 Kolkata corridors, extruded OSM building wireframes (`rg_osm_v2` `sessionStorage` cache retaining road names & up to 260 ways for live Dijkstra routing), full GPU geometry/material/texture disposal on corridor swaps, RSU-1 radio rings, live OBU beacons, and interactive `OrbitControls` camera presets.
- **CV Defect Pipeline (`ai/app.py`):** FastAPI ONNX microservice trained on RDD2022 (`D00`, `D10`, `D20`, `D40`).
- **SUMO/TraCI Digital Twin (`digital_twin/v2i_controller.py`):** Dynamic speed advisory and predictive rerouting across a 1.2 km Kolkata corridor — cutting mean travel time by **57.3%** (`205.19s → 87.65s`), max queue length by **75.6%** (`45 → 11 veh`), and emergency deceleration jolts (`>4 m/s²`) by **100.0%**. See [V2I Technical Note](docs/V2I_ROADGUARD_TECHNICAL_NOTE.md).

---

## 8. License

MIT — see [LICENSE](LICENSE).
