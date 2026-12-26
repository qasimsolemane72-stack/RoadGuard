# RoadGuard: Verified Resume Bullets & Technical Alignment

This reference provides verifiable resume bullet points aligned directly with the RoadGuard codebase, architecture, benchmarks, and research artifacts.

---

## 1. Track A: Software Engineering (SDE) Internships
*Target Roles: Full-Stack Engineer, Backend Systems, Cloud/Distributed Infrastructure*

- **Distributed Systems & Geo-Sharding**:
  > *Architected a 3-tier hierarchical municipal incident platform geo-sharding ingestion across locality, city, and state shards in Firestore; added Redis O(1) generation-versioned locality caching (`2,494.1 RPS`, p50 `37.37 ms` HIT vs `1,879.7 RPS`, p50 `54.28 ms` MISS — 31.2% lower p50, 0.00% errors) and verified 5/5 zero-loss regional failover & replay checks (`npm run demo:chaos`).*

- **Full-Stack, Live IoT & Real-Time Synchronization**:
  > *Engineered a municipal road-monitoring dashboard using React 19, Three.js WebGL, Leaflet, and Node.js Express with bidirectional Socket.IO WebSockets; built an IoT Hardware Hub with a live 6-DOF oscilloscope driven by real smartphone `DeviceMotionEvent` streams (`/mobile.html` via offline QR linker), ESP32/SAE J2735 OBU packets, and synthetic test triggers.*

- **Production Hardening, Containerization & CI/CD**:
  > *Production-hardened REST API with Helmet CSP, Redis Lua sliding-window rate limiting, optimistic locking (`ETag` / `409 Conflict`), OpenAPI 3.1 (`/api/docs`), `pino` JSON tracing, Prometheus `/metrics`, multi-stage Alpine Dockerfiles, and GitHub Actions CI on Node.js 22/24 LTS running 67 automated unit, Supertest integration, and Vitest smoke tests.*

---

## 2. Track B: Research Fellowships (ITS / Cyber-Physical Systems)
*Target Roles: Research Internships, European Fellowships (EPFL, ETH Zurich, Max Planck), ITS/CPS Labs*

- **V2I Traffic Simulation & Digital Twin**:
  > *Developed a closed-loop Vehicle-to-Infrastructure (V2I) digital twin using Eclipse SUMO and Python TraCI on a 1.2 km arterial road corridor; formulated dynamic speed advisory and predictive rerouting algorithms that reduced average travel times by 57.3% and eliminated emergency deceleration shockwaves by 100%.*

- **Computer-Vision Hazard Classification**:
  > *Constructed an automated road-damage inference pipeline deploying a FastAPI ONNX microservice trained on the RDD2022 dataset; achieved automated real-time localization and classification across potholes, alligator cracking, and longitudinal surface failures.*

- **Quantitative Systems Evaluation**:
  > *Authored a formal 1-page technical publication analyzing corridor throughput (+70.6% recovery) and queue dynamics under active infrastructure hazards; demonstrated that proactive edge broadcast prevents congestion collapse under high-density municipal traffic flows.*
