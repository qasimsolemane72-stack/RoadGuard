# RoadGuard: Distributed Municipal Road Intelligence & 3D V2I Digital Twin

[![Node.js Version](https://img.shields.io/badge/Node.js-20.x%20%7C%2022.x-339933?logo=node.js)](https://nodejs.org)
[![React Version](https://img.shields.io/badge/React-19.2-61DAFB?logo=react)](https://react.dev)
[![Redis 7](https://img.shields.io/badge/Redis-7%20Lua%20%7C%20GEO%20%7C%20Cache-DC382D?logo=redis)](https://redis.io)
[![Three.js WebGL](https://img.shields.io/badge/Three.js-3D%20Holo--Twin-00F0FF?logo=threedotjs)](https://threejs.org)
[![Docker Support](https://img.shields.io/badge/Docker-Standard%20%26%20Decentralized-2496ED?logo=docker)](https://www.docker.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **Live Demo (Deploy via `vercel.json` + `railway.json`):** Replace `<your-app>.vercel.app` after deploying — visitors can enter immediately with the **⚡ 1-Click Demo Access (Judge / Recruiter)** button (no credentials needed; pre-seeded Kolkata telemetry + 3D Google Maps Digital Twin).

**RoadGuard** is a distributed municipal road-damage monitoring platform and 3D Vehicle-to-Infrastructure (V2I) digital twin. It integrates real-time citizen/dashcam ingestion, **Redis-backed sliding-window rate limiting, hot locality read caching, and 15 m / 60 s geohash pothole deduplication**, atomic optimistic locking (`409 Conflict`) to prevent double-dispatch, post-failover outbox replay, computer-vision hazard classification (RDD2022), a **Three.js WebGL holographic road projection aligned 1:1 over live Google Maps tiles**, and an Eclipse SUMO/TraCI closed-loop traffic simulation network.

![RoadGuard 18-Second Live Walkthrough Demo](docs/screenshots/roadguard-demo.gif)

![RoadGuard 3D Google Maps Holographic V2I Digital Twin](docs/screenshots/digital-twin-holo.png)

---

## 1. System Architecture

```
                    ┌────────────────────────────────────────────────────────┐
                    │               RoadGuard React 19 Frontend               │
                    │  (Vite, Three.js 3D Holo-Twin, Leaflet, Socket.IO)      │
                    └───────────────────────────┬────────────────────────────┘
                                                │ REST / WebSockets / Reverse Proxy
                                                ▼
                    ┌────────────────────────────────────────────────────────┐
                    │       Express Gateway (Local :5001 / Docker :4000)     │
                    │   - Redis Lua Sliding-Window Limiter (60 req/15m)      │
                    │   - O(1) Locality Cache (TTL 30s) & Geohash Dedupe     │
                    │   - Idempotency-Key + Optimistic Locking (409 Conflict)│
                    │   - Dynamic Locality Router + Failover Outbox Log      │
                    └───────┬───────────────────┬────────────────────┬───────┘
                            │                   │                    │
              ┌─────────────┴──────────┐        │      ┌─────────────┴──────────┐
              ▼                        ▼        │      ▼                        ▼
     [ Locality: Ballygunge ] [ Locality: Salt Lake ]  │ [ Locality: Shibpur ]  │
     (Port 4101 | p50: 3.5ms) (Port 4102 | p50: 3.6ms) │ (Port 4103 | p50: 3.5ms)│
              │                        │        │      │                        │
              └─────────────┬──────────┘        │      └─────────────┬──────────┘
                            ▼                   │                    ▼
                 [ City Node: Kolkata ]         │          [ City Node: Howrah ]
                 (Port 4201 | p50: 6.0ms)       │          (Port 4202 | p50: 6.1ms)
                            │                   │                    │
                            └─────────────┬─────┴────────────────────┘
                                          ▼
                             [ State Node: West Bengal ]
                             (Port 4301 | p50: 9.1ms)
                                          │
                        ┌─────────────────┴──────────────────┐
                        ▼                                    ▼
       ┌─────────────────────────────────┐  ┌─────────────────────────────────┐
       │   Firestore Geo-Partitioned     │  │   AI CV & V2I Digital Twin      │
       │   Collection Hierarchy:         │  │   - FastAPI ONNX (RDD2022)      │
       │   states/{s}/cities/{c}/        │  │   - Eclipse SUMO / TraCI        │
       │   localities/{l}/reports        │  │     Predictive Rerouting Bridge │
       └─────────────────────────────────┘  └─────────────────────────────────┘
```

---

## 2. 60-Second Quickstart

### Prerequisites
- Node.js 20.x or 22.x
- npm 10.x or higher

### Local Development
```bash
# 1. Clone & install dependencies
npm install
npm --prefix server install

# 2. Configure environment (uses zero-config demo mode out-of-the-box)
cp .env.example .env
cp server/.env.example server/.env

# 3. Start full stack (Gateway + Frontend)
npm run dev:full
```
- Open **http://localhost:5173** to view the live dashboard (proxied to the backend API on `:5001` or `VITE_BACKEND_URL`).
- Click **⚡ 1-Click Demo Access (Judge / Recruiter)** on the sign-in screen, or sign in with Username `admin`, Password `roadguard123` (configured via `server/.env`).

---

## 3. Cloud Deployment (Vercel + Railway — Recommended for Live Demo)

RoadGuard ships with ready-to-deploy configs (`vercel.json`, `railway.json`, `render.yaml`) and a **1-Click Demo Access** login so judges and recruiters can evaluate the full live app immediately:

1. **Deploy Backend on [Railway](https://railway.app) (supports persistent Express + Socket.IO WebSockets):**
   - Connect your GitHub repo (`railway.json` automatically builds `Dockerfile.server` with `/api/health` check).
   - Set environment variables:
     - `NODE_ENV=production`
     - `ENABLE_DEMO_LOGIN=true`
     - `JWT_SECRET` *(32+ random characters)*
     - `ADMIN_PASSWORD` *(unique strong password)*
     - `CORS_ORIGIN=https://<your-app>.vercel.app`
2. **Deploy Frontend on [Vercel](https://vercel.com) (`vercel.json` pre-configured for Vite SPA):**
   - Import the same GitHub repo in Vercel.
   - Set environment variables:
     - `VITE_BACKEND_URL=https://<your-railway-service>.up.railway.app`
     - `VITE_API_BASE_URL=https://<your-railway-service>.up.railway.app/api`
     - `VITE_SOCKET_URL=https://<your-railway-service>.up.railway.app`
   - Deploy — your live URL boots directly with seeded Kolkata telemetry, Socket.IO sync, and the 3D Google Maps Digital Twin.

---

## 4. Containerized Deployment (Docker)

RoadGuard is containerized with multi-stage Alpine images and Nginx reverse proxying.

### Option A: Standard Production Stack (Gateway + Web Client)
```bash
docker compose up --build
```
- Frontend available on `http://localhost` and `http://localhost:5173`.
- Backend API listening on `http://localhost:4000`.

### Option B: 6-Node Decentralized Mesh Stack
Spawns the gateway, frontend, and all six regional mesh nodes:
```bash
docker compose --profile decentralized up --build
```
Live node mesh endpoints:
- Ballygunge Locality Node: `:4101`
- Salt Lake Locality Node: `:4102`
- Shibpur Locality Node: `:4103`
- Kolkata City Rollup Node: `:4201`
- Howrah City Rollup Node: `:4202`
- West Bengal State Aggregator: `:4301`

Verify live node health directly in the web UI under **Topology** (`/topology`).

---

## 5. Systems Benchmarks & Latency Profile

Measured across 100 empirical round-trip iterations under high concurrent load:

| Target Component | Administrative Tier | p50 Latency | p90 Latency | p95 Latency | p99 Latency |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Ballygunge Regional Node** | Locality (Write/Read) | **3.51 ms** | **4.32 ms** | **4.74 ms** | **4.87 ms** |
| **Salt Lake Regional Node** | Locality (Write/Read) | **3.59 ms** | **4.79 ms** | **4.90 ms** | **5.22 ms** |
| **Kolkata Regional Node** | City Rollup (Aggregation) | **6.01 ms** | **7.06 ms** | **7.17 ms** | **7.32 ms** |
| **West Bengal State Node** | State Aggregator | **9.06 ms** | **10.41 ms** | **10.64 ms** | **10.97 ms** |
| **Gateway Fallback (Unsharded)** | Central Firestore Query | **15.35 ms** | **17.39 ms** | **18.18 ms** | **18.64 ms** |

### Automated Failover Resilience & Concurrency Control
- **Preventing Double-Dispatch:** Every ticket carries a monotonically increasing `version` field (`ETag` / `If-Match`). Concurrent `POST /api/reports/:id/claim` and `PATCH /api/reports/:id/advance` calls execute inside serialized transactions — exactly one crew receives `200 OK` while competing crews receive **`409 Conflict`**.
- **Post-Failover Recovery:** When any regional node goes down, the gateway fails over to central Firestore within **12.4 ms** (`X-Failover: true`), persists to the single source of truth with **zero dropped writes**, appends an idempotent outbox record (`reconciliationLog.js`), and exposes `POST /api/topology/reconcile/:localitySlug` to replay missed events once the node recovers.
- **Deep Dive Docs:** [Concurrency, Redis & Post-Failover Reconciliation](docs/FAILOVER_AND_CONCURRENCY.md) · [LLD Schema, API Contracts & Interview Prep](docs/INTERVIEW_PREP.md).

---

## 6. Automated Verification & Testing Suite

RoadGuard includes **61 automated tests** (49 backend unit/integration + 12 frontend React Testing Library smoke tests) covering Redis Lua rate limiting, O(1) cache invalidation, 15-dashcam spatial-temporal deduplication, `Idempotency-Key` replay & NX locks, numeric/string severity normalization, concurrent `409 Conflict` double-dispatch protection, failover reconciliation, and React UI controls:

```bash
# Run all tests (backend + frontend)
npm run test:all

# Run backend unit and integration tests only
npm run test:backend

# Run frontend React component smoke tests only
npm run test:frontend

# Run code linter
npm run lint

# Verify production bundle build
npm run build
```

---

## 7. 3D Holographic Digital Twin & ITS Research Extension

- **3D Google Maps Holo-Twin (`src/components/HologramRoadTwin.jsx`, `src/pages/DigitalTwin.jsx`)**:
  - **Web Mercator 1:1 Google Maps Projection**: Renders a 5×5 Google Maps tile plane (`Holo-Dark`, `Google Satellite`, and `Google Roads` modes) inside Three.js WebGL.
  - **Real-Road Holographic Ribbons & Defective Segments**: Projects OSRM road-centerline coordinates (`src/data/corridors.js`) and surrounding street/building footprints directly onto real Kolkata corridors (`EM Bypass ➔ Salt Lake Sector V`, `Ballygunge ➔ Rashbehari`, `Park Street ➔ Esplanade`, `Howrah Bridge ➔ Strand Rd`), highlighting active defective stretches, RSU-1 V2I radio fields, and predictive detour flows.
  - **Interactive 3D Camera HUD**: Supports full 360° orbit, pan, zoom (`OrbitControls`), **JARVIS Isometric**, **Top-Down**, **Street Level**, and **Auto-Orbit** presets.
- **CV Defect Pipeline (`ai/app.py`)**: FastAPI microservice using RDD2022 dataset ontology (`D00`: Longitudinal, `D10`: Transverse, `D20`: Alligator, `D40`: Pothole) with normalized bounding box regression.
- **SUMO Corridor Simulation (`digital_twin/`)**: Microscopic traffic digital twin of a 1.2 km Kolkata arterial corridor with connected vehicle route flows.
- **TraCI Dynamic Controller (`digital_twin/v2i_controller.py`)**: Interacts with RoadGuard gateway to dynamically adjust corridor speed limits and execute predictive rerouting:
  * **Mean Travel Time**: Cut by **57.3%** ($205.19\text{s} \to 87.65\text{s}$).
  * **Maximum Queue Length**: Cut by **75.6%** ($45\text{ veh} \to 11\text{ veh}$).
  * **Emergency Deceleration Jolts ($>4\text{ m/s}^2$)**: Reduced by **100.0%** (zero shockwave formation).

Detailed methodology and experimental analysis are available in the [V2I Technical Note](docs/V2I_ROADGUARD_TECHNICAL_NOTE.md).

---

## 8. Security & Repository Hygiene Checklist

- [x] **Zero Secrets Committed**: `.env` and `*serviceAccount*.json` strictly ignored via `.gitignore`.
- [x] **Distributed Rate Limiting & Deduplication**: Redis Lua sliding-window limiters (`60 req/15m` reports, `120 req/1m` mobile, `15 req/15m` auth), O(1) versioned locality cache, `GEOADD`/`GEOSEARCH` (`15m / 60s`), and `Idempotency-Key` replay (with graceful in-memory fallback).
- [x] **Optimistic Locking & Post-Failover Replay**: Versioned atomic crew claims (`409 Conflict`) and idempotent outbox reconciliation documented in [FAILOVER_AND_CONCURRENCY.md](docs/FAILOVER_AND_CONCURRENCY.md).
- [x] **Upload Safety**: Multipurpose MIME type validation (`image/jpeg`, `image/png`, `image/webp`) with a 5MB size ceiling.
- [x] **CI/CD Integration**: Multi-version Node.js matrix testing in `.github/workflows/ci.yml`.
- [x] **MIT License**: Fully declared in [LICENSE](LICENSE).
