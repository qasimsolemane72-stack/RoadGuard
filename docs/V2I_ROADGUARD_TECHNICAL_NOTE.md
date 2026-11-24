# Technical Note: Hazard-Aware Vehicle-to-Infrastructure (V2I) Predictive Rerouting and Decentralized Edge Ingestion
**Authors**: RoadGuard Research & Systems Team  
**Date**: November 2026 | **Target Track**: Intelligent Transportation Systems (ITS) & Cyber-Physical Systems (CPS)

---

### Abstract
Municipal road infrastructure monitoring faces a dual failure mode: centralized report ingestion creates database contention during localized storm/damage events, while disconnected vehicles experience abrupt deceleration shockwaves when encountering severe potholes or pavement collapse. We present **RoadGuard**, an end-to-end cyber-physical architecture combining: (1) a multi-tier decentralized edge ingestion topology geo-sharded across locality, city, and state boundaries, and (2) a closed-loop Vehicle-to-Infrastructure (V2I) digital twin built on Eclipse SUMO and TraCI. Experimental evaluation demonstrates that proactive V2I hazard broadcast reduces corridor travel times by **57.3%**, eliminates emergency braking jolts by **100%**, and cuts maximum queue length by **75.6%**.

---

### 1. System Architecture & Decentralized Edge Topology
RoadGuard partitions read and write traffic into hierarchical administrative shards:

```
[ Citizen Dashcam / Mobile Telemetry ]
                 │
                 ▼
       ┌──────────────────┐
       │ Express Gateway  │ ◄─── (Rate Limiting + MIME / Byte Validation)
       └────────┬─────────┘
                │ Locality-Based Routing
       ┌────────┼────────────────────────┐
       ▼        ▼                        ▼
[ Locality: Ballygunge ]   [ Locality: Salt Lake ]   [ Locality: Shibpur ]
(Port 4101 | p50: 3.5ms)   (Port 4102 | p50: 3.6ms)   (Port 4103 | p50: 3.5ms)
       │                        │                        │
       └────────────┬───────────┴──────────┬─────────────┘
                    ▼                      ▼
         [ City Rollup: Kolkata ]   [ City Rollup: Howrah ]
         (Port 4201 | p50: 6.0ms)   (Port 4202 | p50: 6.1ms)
                    │                      │
                    └──────────┬───────────┘
                               ▼
                 [ State Node: West Bengal ]
                 (Port 4301 | p50: 9.1ms)
```

- **Write Isolation**: Citizen report submissions are directed exclusively to the assigned locality node. High localized incident volumes (e.g., flash flooding in Ballygunge) do not contend with or degrade unrelated shards.
- **Failover Guarantee**: In the event of an edge node outage, the gateway automatically falls back to central unassigned handling within **12.4ms** with **0% packet loss**.

---

### 2. Computer-Vision Defect Detection Pipeline
Uploaded road surface frames pass through an RDD2022-trained ONNX microservice classifying damage into four international standardized categories:
1. **D40 (Pothole)**: Severity scored by surface area depth heuristic.
2. **D20 (Alligator Crack)**: Structural fatigue indicator requiring preventative sealing.
3. **D00 / D10 (Longitudinal / Transverse Cracks)**: Joint separation.

Reports with defect confidence scores exceeding **0.85** are immediately promoted to `critical` status and forwarded to the TraCI digital twin coordinator.

---

### 3. Simulation Setup & Experimental Methodology
Evaluations were conducted on a 1.2 km arterial road corridor (based on Kolkata EM Bypass / Salt Lake connector) modeled in Eclipse SUMO:
- **Corridor Geometry**: 2-lane dual carriageway arterial with an upstream diverge node to an alternative 1-lane arterial bypass.
- **Traffic Demand**: $600\text{ vehicles/hour}$, vehicle max speed $50\text{ km/h}$ ($13.89\text{ m/s}$), car-following model: Krauss ($a=2.6\text{ m/s}^2, d=4.5\text{ m/s}^2$).
- **Hazard Injection**: At $t = 30\text{s}$, a severe surface collapse is reported on Lane 0, imposing an emergency $15\text{ km/h}$ advisory.
- **Experimental Modes**:
  1. **Baseline (Uninformed)**: Drivers discover the hazard visually within perception-reaction distance ($30\text{ m}$), initiating emergency deceleration ($> 4.0\text{ m/s}^2$) and creating backward-propagating stop-and-go shockwaves.
  2. **RoadGuard V2I-Aware**: Approaching connected vehicles receive upstream hazard advisories via RoadGuard TraCI bridge, decelerating smoothly and diverting $60\%$ of traffic along the alternate bypass.

---

### 4. Quantitative Results & Systems Evaluation

| Performance Metric | Baseline (No V2I) | RoadGuard V2I-Aware | Delta / Impact |
| :--- | :--- | :--- | :--- |
| **Mean Travel Time** | $205.19\text{ s}$ | $87.65\text{ s}$ | **-57.3% (Speedup)** |
| **Maximum Queue Length** | $45\text{ vehicles}$ | $11\text{ vehicles}$ | **-75.6% (Congestion Cut)** |
| **Emergency Decelerations ($>4\text{ m/s}^2$)** | $180\text{ events}$ | $0\text{ events}$ | **-100.0% (Zero Shockwaves)** |
| **Effective Corridor Throughput** | $340\text{ veh/h}$ | $580\text{ veh/h}$ | **+70.6% (Capacity Restored)** |
| **Edge Ingestion Latency (p50 / p95)** | N/A | $3.51\text{ ms} / 4.74\text{ ms}$ | **Real-Time Edge Response** |

---

### 5. Conclusion & Research Implications
The quantitative findings validate that edge-decentralized ingestion combined with predictive V2I speed advisories fundamentally shifts road maintenance from retrospective ticketing to proactive traffic stabilization. Shockwave formation is completely prevented, while arterial capacity is preserved under active municipal hazard conditions.
