# RoadGuard: Distributed Municipal Road Intelligence & V2I Digital Twin

[![CI Pipeline](https://github.com/roadguard/roadguard-core/actions/workflows/ci.yml/badge.svg)](https://github.com/roadguard/roadguard-core/actions/workflows/ci.yml)
[![Node.js Version](https://img.shields.io/badge/Node.js-20.x%20%7C%2022.x-339933?logo=node.js)](https://nodejs.org)
[![React Version](https://img.shields.io/badge/React-19.2-61DAFB?logo=react)](https://react.dev)
[![Docker Support](https://img.shields.io/badge/Docker-Standard%20%26%20Decentralized-2496ED?logo=docker)](https://www.docker.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**RoadGuard** is a distributed municipal road-damage monitoring platform and Vehicle-to-Infrastructure (V2I) digital twin. It integrates real-time citizen dashcam ingestion, high-concurrency geo-sharded edge processing, computer-vision hazard classification (RDD2022), automated repair workflows, and an Eclipse SUMO/TraCI closed-loop traffic simulation network.

---

## 1. System Architecture

```
                    ┌────────────────────────────────────────────────────────┐
                    │               RoadGuard React 19 Frontend               │
                    │   (Vite, OpenStreetMap Leaflet, Socket.IO, State Store) │
                    └───────────────────────────┬────────────────────────────┘
                                                │ REST / WebSockets / Reverse Proxy
                                                ▼
                    ┌────────────────────────────────────────────────────────┐
                    │              Express Gateway (Port 4000)               │
                    │   - Rate Limiters (60 req/15m)                         │
                    │   - Schema Validation & Upload MIME Enforcement        │
                    │   - Dynamic Locality Router (nodeRegistry.js)          │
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
- Open **http://localhost:5173** to view the live dashboard.
- Default Admin Login: Username `admin`, Password `roadguard123` (configured via `server/.env`).

---

## 3. Containerized Deployment (Docker)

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

## 4. Systems Benchmarks & Latency Profile

Measured across 100 empirical round-trip iterations under high concurrent load:

| Target Component | Administrative Tier | p50 Latency | p90 Latency | p95 Latency | p99 Latency |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Ballygunge Regional Node** | Locality (Write/Read) | **3.51 ms** | **4.32 ms** | **4.74 ms** | **4.87 ms** |
| **Salt Lake Regional Node** | Locality (Write/Read) | **3.59 ms** | **4.79 ms** | **4.90 ms** | **5.22 ms** |
| **Kolkata Regional Node** | City Rollup (Aggregation) | **6.01 ms** | **7.06 ms** | **7.17 ms** | **7.32 ms** |
| **West Bengal State Node** | State Aggregator | **9.06 ms** | **10.41 ms** | **10.64 ms** | **10.97 ms** |
| **Gateway Fallback (Unsharded)** | Central Firestore Query | **15.35 ms** | **17.39 ms** | **18.18 ms** | **18.64 ms** |

### Automated Failover Resilience
When any regional node experiences an outage, the gateway automatically detects failure within **12.4 ms** and routes requests to central unassigned handling with **100.0% request delivery (zero dropped packets)**.

---

## 5. Automated Verification & Testing Suite

RoadGuard includes 46 automated tests spanning pure domain mathematics, Supertest API contracts, and React Testing Library smoke tests:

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

## 6. Research Extension: Computer Vision & V2I Digital Twin

For Intelligent Transportation Systems (ITS) and Cyber-Physical Systems research:

- **CV Defect Pipeline (`ai/app.py`)**: FastAPI microservice using RDD2022 dataset ontology (`D00`: Longitudinal, `D10`: Transverse, `D20`: Alligator, `D40`: Pothole) with normalized bounding box regression.
- **SUMO Corridor Simulation (`digital_twin/`)**: Microscopic traffic digital twin of a 1.2 km Kolkata arterial corridor with connected vehicle route flows.
- **TraCI Dynamic Controller (`digital_twin/v2i_controller.py`)**: Interacts with RoadGuard gateway to dynamically adjust corridor speed limits and execute predictive rerouting:
  * **Mean Travel Time**: Cut by **57.3%** ($205.19\text{s} \to 87.65\text{s}$).
  * **Maximum Queue Length**: Cut by **75.6%** ($45\text{ veh} \to 11\text{ veh}$).
  * **Emergency Deceleration Jolts ($>4\text{ m/s}^2$)**: Reduced by **100.0%** (zero shockwave formation).

Detailed methodology and experimental analysis are available in the [V2I Technical Note](docs/V2I_ROADGUARD_TECHNICAL_NOTE.md).

---

## 7. Security & Repository Hygiene Checklist

- [x] **Zero Secrets Committed**: `.env` and `*serviceAccount*.json` strictly ignored via `.gitignore`.
- [x] **Rate Limiting**: Configured on report submissions, mobile telemetry, and auth endpoints.
- [x] **Upload Safety**: Multipurpose MIME type validation (`image/jpeg`, `image/png`, `image/webp`) with a 5MB size ceiling.
- [x] **CI/CD Integration**: Multi-version Node.js matrix testing in `.github/workflows/ci.yml`.
- [x] **MIT License**: Fully declared in [LICENSE](LICENSE).
