# Mobile Detection & Live IoT Waveform Ingestion

RoadGuard connects a real smartphone (no native app required) or an ESP32/OBU field unit directly to the **IoT Hardware Hub** oscilloscope, Redis geohash deduplication pipeline, and live Kolkata incident map.

## Endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `GET /api/iot/mobile-info` | Returns `publicMobileUrl` (from `PUBLIC_BACKEND_URL`) and auto-detected `lanMobileUrl` so the QR linker avoids unreachable `127.0.0.1` URLs. |
| `GET /api/iot/devices` | Lists baseline hardware (`OBU-ESP32-KOL-01`, `OBU-JETSON-KOL-02`, `RSU-DSRC-WB-04`, `MOB-WEB-4F2A`) plus any dynamically connected smartphones/OBUs (up to 20 active dynamic devices). |
| `GET /api/iot/telemetry/live` | Returns live telemetry snapshots and RSU latency counters. |
| `POST /api/iot/ingest` | Streams continuous accelerometer samples (`streamOnly: true`, rate-limited at `360 req/min`) to the Socket.IO oscilloscope (`iot:telemetry`) without spamming duplicate reports. |
| `POST /api/iot/simulate-bump` | Fires a synthetic hardware shockwave (`0.5g–15g`) through the same dedupe + Socket.IO pipeline (`iot:bump`) for desktop demos. |
| `POST /api/reports/mobile-detection` | Persists/deduplicates a bump detection (`15 m / 60 s` geohash window) and broadcasts both `report:created`/`report:updated` and `iot:telemetry`/`iot:bump` so the oscilloscope spikes live. |

Example `POST /api/reports/mobile-detection` payload:

```json
{
  "deviceId": "MOB-WEB-4F2A",
  "timestamp": "2026-12-26T10:14:22.105Z",
  "location": { "latitude": 22.5265, "longitude": 88.3654, "accuracy": 8.2, "heading": 182.4, "speed": 3.1 },
  "detection": { "class": "pothole", "confidence": 0.92, "boundingBox": null, "severityScore": "CRITICAL" },
  "telemetry": { "accelZPeak": 2.85, "imuImpactConfirmed": true }
}
```

## Connecting a Real Phone (`server/public/mobile.html`)

The capture page is served by the Express gateway at `/mobile.html` (and proxied by Vite in dev and Nginx in Docker). Inside the dashboard, open **IoT Hardware Hub** → **Link Real Smartphone (Live Graph Peak)** to view the offline QR code and editable capture URL.

1. Tap **Enable Motion & Location** (iOS displays a motion-permission prompt).
2. Keep **Stream live waveform to dashboard** enabled to stream peak-preserving accelerometer samples (`~4 Hz`, `4s` abort timeout) to the fixed-`30 Hz` **`10-second` rolling oscilloscope** (with **Peak Hold** line and `WS: LIVE` status) without creating duplicate tickets.
3. Enable **Auto-detect & report bumps** to log geo-tagged reports automatically when shaking above the threshold slider (default `2.2g`), or tap **Report Bump Now (manual)** / **Send Test Peak (2.9g)** — every bump fans out to a priority-scored report, a pulsing **`LIVE!`** flag on the **Live Map**, a cross-app action banner, and a temporary **real-road 3D V2I Holo-Twin** with **Dijkstra street-grid detour routing**.
4. For indoor demos where GPS cannot lock, keep **Use demo coords indoors (Kolkata)** enabled (events are explicitly labeled `(demo)`).

### HTTPS Requirement

iOS and modern Android browsers block `DeviceMotionEvent` and precise `Geolocation` outside a secure context (`HTTPS` or `localhost`), and a phone can never reach `127.0.0.1` / `localhost` on your computer.

- **Local demo with a real phone:** Expose the gateway port over HTTPS using a tunnel (`cloudflared tunnel --url http://127.0.0.1:5001 --edge-ip-version 4 --protocol http2` or `ngrok http 5001`), set `PUBLIC_BACKEND_URL=https://<tunnel-url>` (or paste `https://<tunnel-url>/mobile.html` into the **Mobile capture URL** box inside **IoT Hardware Hub**), and scan the regenerated QR code. Note: Cloudflare Quick Tunnels are temporary and expire after idle/sleep.
- **Cloud deployment (recommended):** Deploy the backend to Railway (permanent HTTPS) and set `VITE_BACKEND_URL` / `PUBLIC_BACKEND_URL` — the QR code works permanently on any phone with no tunnel needed.
