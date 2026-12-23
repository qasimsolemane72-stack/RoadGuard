#!/usr/bin/env node
/**
 * Simulated ESP32-S3 + MPU6050 IMU + NEO-6M/M8N GNSS On-Board Unit (OBU).
 * Emits SAE J2735-style compact hazard metadata packets to POST /api/telemetry/obu
 * along the real Kolkata Sector V / EM Bypass road coordinates so alerts appear
 * live on the 3D Holographic Digital Twin.
 *
 * Usage:
 *   npm run obu:simulator
 *   API_BASE=http://localhost:5001/api OBU_COUNT=6 node scripts/simulate_obu.js
 */

import { createHmac, randomUUID } from 'node:crypto';

const API_BASE = (process.env.API_BASE || 'http://localhost:5001/api').replace(/\/$/, '');
const OBU_COUNT = Number(process.env.OBU_COUNT || 6);
const INTERVAL_MS = Number(process.env.OBU_INTERVAL_MS || 1200);
const SECRET = process.env.OBU_SIGNING_SECRET || '';

// Real Sector V / EM Bypass corridor waypoints aligned 1:1 with the 3D Holo-Twin
const WAYPOINTS = [
  { lat: 22.573102, lng: 88.427194, label: 'EM Bypass Northbound' },
  { lat: 22.574953, lng: 88.428161, label: 'Chingrighata Connector' },
  { lat: 22.575925, lng: 88.431324, label: 'Sector V Ring Road (Active Defect)' },
  { lat: 22.575405, lng: 88.432466, label: 'Sector V East Turn' },
  { lat: 22.576126, lng: 88.434541, label: 'Technopolis Approach' },
];

function signPacket(pkt) {
  if (!SECRET) return `sim-${randomUUID().slice(0, 8)}`;
  const canonical = `${pkt.vehicleId}:${pkt.lat}:${pkt.lng}:${pkt.zAxisPeakG}:${pkt.classification}:${pkt.timestamp}`;
  return `sha256=${createHmac('sha256', SECRET).update(canonical).digest('hex')}`;
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  console.log(`RoadGuard ESP32/SAE-J2735 OBU Simulator -> ${API_BASE}/telemetry/obu (${OBU_COUNT} packets)`);

  for (let i = 0; i < OBU_COUNT; i++) {
    const wp = WAYPOINTS[i % WAYPOINTS.length];
    const isSpeedBreaker = i % 3 === 2;
    const timestamp = new Date().toISOString();
    const packet = {
      vehicleId: `OBU-ESP32-KOL-${String((i % 3) + 1).padStart(2, '0')}`,
      lat: Number((wp.lat + (Math.random() - 0.5) * 0.00004).toFixed(6)),
      lng: Number((wp.lng + (Math.random() - 0.5) * 0.00004).toFixed(6)),
      zAxisPeakG: isSpeedBreaker ? Number((1.1 + Math.random() * 0.5).toFixed(2)) : Number((2.2 + Math.random() * 1.1).toFixed(2)),
      classification: isSpeedBreaker ? 'speed_breaker' : 'pothole',
      timestamp,
    };
    packet.signature = signPacket(packet);

    const res = await fetch(`${API_BASE}/telemetry/obu`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `obu-sim-${packet.vehicleId}-${Date.now()}-${i}`,
      },
      body: JSON.stringify(packet),
    });
    const body = await res.json().catch(() => ({}));
    console.log(
      `[${i + 1}/${OBU_COUNT}] ${packet.vehicleId} ${packet.classification} (${packet.zAxisPeakG}g @ ${wp.label}) -> HTTP ${res.status} (${body.status || 'ok'}${body.report?.confidenceCount ? ` x${body.report.confidenceCount}` : ''})`
    );
    if (i < OBU_COUNT - 1) await sleep(INTERVAL_MS);
  }
}

main().catch((err) => {
  console.error('OBU simulator failed:', err.message);
  process.exit(1);
});
