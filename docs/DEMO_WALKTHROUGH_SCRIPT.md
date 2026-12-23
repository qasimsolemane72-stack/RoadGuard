# RoadGuard: 2-Minute Narrated Walkthrough Script

Use this shot list when recording the 2-minute Loom or YouTube walkthrough linked directly below the 18-second GIF in `README.md`.

| Timestamp | Scene | On-Screen Actions | Narration Beats |
| :--- | :--- | :--- | :--- |
| **0:00 – 0:30** | **Live 3D Holo-Twin** | Click **⚡ 1-Click Demo Access**, open **Digital Twin (V2I)**, orbit the Three.js Kolkata Sector V map, switch to **Google Satellite**, and trigger `npm run obu:simulator` or submit a new hazard report to show live Socket.IO propagation. | Explain the problem, show real Google Maps tiles + 363 real OSM roads, and highlight live hazard ingestion propagating over Socket.IO with zero page refresh. |
| **0:30 – 1:00** | **Concurrency Proof** | Open two browser tabs side by side on **Road Damage Reports**, select different crews (`F-01` and `PB-14`), click **Claim** simultaneously on the same open ticket, and show DevTools Network tab (`200 OK` vs `409 Conflict`). | Walk through `version`, `ETag`/`If-Match`, atomic `runTransaction`, and how optimistic locking prevents double-dispatch without distributed lock deadlocks. |
| **1:00 – 1:30** | **Failover & Replay** | Run `npm run demo:chaos` (or stop `node-ballygunge`), submit a report showing `X-Failover: true`, restart the node, trigger `POST /api/topology/reconcile/ballygunge`, and show **Node Topology** reconciling pending events to `0`. | Emphasize zero dropped writes, Firestore single source of truth, `X-Request-ID` propagation, and idempotent replay ignoring stale versions. |
| **1:30 – 2:00** | **SUMO Impact & Observability** | Briefly flash `/api/docs` (OpenAPI 3.1), `/metrics` (Prometheus), and `digital_twin/` SUMO/TraCI rerouting corridor results (`57.3%` lower travel time, `100%` reduction in emergency deceleration jolts). | Close with measured engineering proof: `k6` load test summary, Prometheus metrics, structured `pino` JSON tracing, and CI audit status. |
