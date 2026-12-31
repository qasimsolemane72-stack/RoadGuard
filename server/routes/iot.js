import os from 'node:os';
import { Router } from 'express';
import { createOrMergeMobileDetection } from '../reportsRepo.js';
import { iotStreamLimiter, mobileIngestLimiter } from '../middleware/validation.js';

const MAX_DYNAMIC_DEVICES = 20;

// In-memory baseline IoT Hardware Registry
const IOT_DEVICES = [
  {
    id: 'OBU-ESP32-KOL-01',
    name: 'Municipal Fleet Van #4 (ESP32-S3 + MPU6050 + NEO-M8N)',
    type: 'OBU',
    status: 'online',
    firmware: 'v2.4.1-edge',
    batteryPct: 98,
    lastHeartbeat: new Date().toISOString(),
    sensors: ['3-Axis IMU (MPU6050)', 'Multi-GNSS (NEO-M8N)', 'CAN-Bus OBD-II'],
    telemetry: {
      accelX: 0.04,
      accelY: -0.02,
      accelZ: 1.01,
      gyroZ: 0.12,
      speedKmh: 48.5,
      satellitesLocked: 11,
      hdop: 0.85,
      suspensionCompressionMm: 12.4,
    },
    location: { lat: 22.5265, lng: 88.3654, locality: 'Ballygunge', city: 'Kolkata' },
  },
  {
    id: 'OBU-JETSON-KOL-02',
    name: 'Inspection Vehicle #12 (NVIDIA Jetson Orin Nano + Sony IMX477)',
    type: 'OBU_CV',
    status: 'online',
    firmware: 'v3.1.0-rdd2022',
    batteryPct: 100,
    lastHeartbeat: new Date().toISOString(),
    sensors: ['4K Dashcam (IMX477)', 'Jetson AI Accelerator (TensorRT)', 'High-G Accelerometer'],
    telemetry: {
      accelX: -0.01,
      accelY: 0.03,
      accelZ: 0.99,
      gyroZ: -0.05,
      speedKmh: 52.0,
      satellitesLocked: 14,
      hdop: 0.72,
      fpsInference: 38.4,
      lastCvClass: 'D00_LONGITUDINAL_CRACK',
      cvConfidence: 0.92,
    },
    location: { lat: 22.5800, lng: 88.4200, locality: 'Salt Lake', city: 'Kolkata' },
  },
  {
    id: 'RSU-DSRC-WB-04',
    name: 'Roadside Unit #4 (Cohda Wireless 5.9 GHz DSRC / C-V2X + LiDAR Scanner)',
    type: 'RSU',
    status: 'online',
    firmware: 'v4.0.2-etsi-cits',
    batteryPct: 100,
    lastHeartbeat: new Date().toISOString(),
    sensors: ['5.9 GHz C-V2X Transceiver', 'SICK LiDAR Pavement Profiler', 'Weather Wetness Sensor'],
    telemetry: {
      activeBroadcastsPerSec: 10,
      connectedVehiclesInRange: 8,
      pavementTempCelsius: 32.4,
      internationalRoughnessIndex: 3.8,
      channelLoadPct: 14.2,
      v2iPacketLatencyMs: 3.2,
    },
    location: { lat: 22.5358, lng: 88.3982, locality: 'Park Circus', city: 'Kolkata' },
  },
  {
    id: 'MOB-WEB-4F2A',
    name: 'Citizen Phone Ingestion (Web Sensor API + W3C DeviceMotion)',
    type: 'MOBILE',
    status: 'standby',
    firmware: 'PWA-v1.4',
    batteryPct: 84,
    lastHeartbeat: new Date().toISOString(),
    sensors: ['Smartphone Accelerometer', 'HTML5 Geolocation'],
    telemetry: {
      accelX: 0.02,
      accelY: 0.01,
      accelZ: 1.02,
      speedKmh: 35.0,
      satellitesLocked: 8,
      hdop: 1.4,
    },
    location: { lat: 22.5850, lng: 88.3200, locality: 'Shibpur', city: 'Howrah' },
  },
];

const dynamicDevices = new Map();

function isFiniteInRange(val, min, max) {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

function sanitizeAccel(accel) {
  if (!accel || typeof accel !== 'object') return { x: 0, y: 0, z: 1.0 };
  const x = Number(accel.x ?? 0);
  const y = Number(accel.y ?? 0);
  const z = Number(accel.z ?? 1.0);
  if (![x, y, z].every((n) => isFiniteInRange(n, -30, 30))) return null;
  return {
    x: Number(x.toFixed(3)),
    y: Number(y.toFixed(3)),
    z: Number(z.toFixed(3)),
  };
}

/**
 * Update heartbeat and latest sensor state for baseline or newly connected mobile/OBU devices.
 */
export function recordIoTDeviceActivity({ deviceId, source = 'iot', accel, gps, locality, city } = {}) {
  if (!deviceId || typeof deviceId !== 'string') return null;
  const id = deviceId.trim().slice(0, 64);
  if (!id) return null;

  const nowIso = new Date().toISOString();
  const existingStatic = IOT_DEVICES.find((d) => d.id === id);
  const target = existingStatic || dynamicDevices.get(id);

  if (target) {
    target.status = 'online';
    target.lastHeartbeat = nowIso;
    if (accel) {
      target.telemetry = {
        ...target.telemetry,
        accelX: accel.x,
        accelY: accel.y,
        accelZ: accel.z,
      };
    }
    if (gps && isFiniteInRange(gps.lat, -90, 90) && isFiniteInRange(gps.lng, -180, 180)) {
      target.location = {
        ...target.location,
        lat: Number(gps.lat.toFixed(5)),
        lng: Number(gps.lng.toFixed(5)),
        ...(locality ? { locality } : {}),
        ...(city ? { city } : {}),
      };
    }
    return target;
  }

  if (dynamicDevices.size >= MAX_DYNAMIC_DEVICES) {
    const oldestKey = dynamicDevices.keys().next().value;
    if (oldestKey) dynamicDevices.delete(oldestKey);
  }

  const isMobile = source === 'mobile' || id.startsWith('MOB-');
  const created = {
    id,
    name: isMobile
      ? `Connected Smartphone (${id})`
      : `Connected Field Unit (${id})`,
    type: isMobile ? 'MOBILE' : 'OBU',
    status: 'online',
    firmware: isMobile ? 'WebMotion-Live' : 'OBU-Live',
    batteryPct: null,
    lastHeartbeat: nowIso,
    sensors: isMobile
      ? ['Smartphone Accelerometer', 'HTML5 Geolocation']
      : ['3-Axis IMU', 'GNSS'],
    telemetry: {
      accelX: accel?.x ?? 0,
      accelY: accel?.y ?? 0,
      accelZ: accel?.z ?? 1.0,
      speedKmh: 0,
    },
    location: {
      lat: gps && isFiniteInRange(gps.lat, -90, 90) ? Number(gps.lat.toFixed(5)) : 22.5265,
      lng: gps && isFiniteInRange(gps.lng, -180, 180) ? Number(gps.lng.toFixed(5)) : 88.3654,
      locality: locality || (isMobile ? 'Live Mobile Feed' : 'Connected Field'),
      city: city || 'Kolkata',
    },
  };
  dynamicDevices.set(id, created);
  return created;
}

export function listIoTDevices() {
  return [...IOT_DEVICES, ...dynamicDevices.values()];
}

function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      const isV4 = net.family === 'IPv4' || net.family === 4;
      if (isV4 && !net.internal) return net.address;
    }
  }
  return null;
}

export default function iotRouter(io) {
  const router = Router();

  // 0. Provide reachable phone capture URLs (PUBLIC_BACKEND_URL HTTPS or local LAN IPv4)
  router.get('/mobile-info', (_req, res) => {
    const port = Number(process.env.PORT || 4000);
    const railwayUrl = process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : '';
    const rawPublic = (process.env.PUBLIC_BACKEND_URL || railwayUrl).trim().replace(/\/$/, '');
    const publicMobileUrl = rawPublic ? `${rawPublic}/mobile.html` : null;
    const lanIp = detectLanIp();
    const lanMobileUrl = lanIp ? `http://${lanIp}:${port}/mobile.html` : null;
    res.json({
      publicMobileUrl,
      lanMobileUrl,
      port,
      isPublicConfigured: Boolean(publicMobileUrl),
    });
  });

  // 1. List registered + dynamically connected IoT devices
  router.get('/devices', (_req, res) => {
    const devices = listIoTDevices();
    res.json({
      devices,
      totalConnected: devices.filter((d) => d.status === 'online').length,
      protocol: 'ETSI-ITS-G5 / C-V2X + MQTT-SN Edge Broker',
      timestamp: Date.now(),
    });
  });

  // 2. Fetch live multi-sensor telemetry snapshot
  router.get('/telemetry/live', (_req, res) => {
    const jitter = (val, amt = 0.04) => Number((val + (Math.random() - 0.5) * amt).toFixed(2));
    const liveDevices = listIoTDevices().map((d) => {
      const isLiveDynamic = dynamicDevices.has(d.id);
      return {
        ...d,
        telemetry: isLiveDynamic
          ? d.telemetry
          : {
              ...d.telemetry,
              accelX: jitter(d.telemetry.accelX || 0),
              accelY: jitter(d.telemetry.accelY || 0),
              accelZ: jitter(d.telemetry.accelZ || 1.0),
              speedKmh: jitter(d.telemetry.speedKmh || 45, 1.2),
            },
      };
    });

    res.json({
      devices: liveDevices,
      rsuLatencyMs: Number((3.1 + Math.random() * 0.4).toFixed(1)),
      v2xPacketsDeliveredTotal: 18450 + Math.floor(Math.random() * 100),
      timestamp: Date.now(),
    });
  });

  // 3. Raw hardware & live smartphone accelerometer waveform ingest
  router.post('/ingest', iotStreamLimiter, async (req, res, next) => {
    try {
      const { deviceId, accel, gps, cv, canbus, source = 'iot', streamOnly = false, magnitude } = req.body || {};
      if (!deviceId || typeof deviceId !== 'string' || !deviceId.trim() || deviceId.trim().length > 64) {
        return res.status(400).json({ error: 'deviceId is required and must be a string up to 64 characters' });
      }

      const cleanAccel = sanitizeAccel(accel);
      if (!cleanAccel) {
        return res.status(400).json({ error: 'accel values (x, y, z) must be finite numbers between -30 and 30' });
      }

      const cleanGps = gps && typeof gps === 'object'
        ? {
            lat: Number(gps.lat),
            lng: Number(gps.lng),
            accuracy: gps.accuracy !== undefined ? Number(gps.accuracy) : undefined,
            speed: gps.speed !== undefined ? Number(gps.speed) : undefined,
          }
        : null;

      const computedMag = isFiniteInRange(Number(magnitude), 0, 40)
        ? Number(Number(magnitude).toFixed(2))
        : Number(Math.hypot(cleanAccel.x, cleanAccel.y, cleanAccel.z).toFixed(2));
      const peakG = Number(Math.max(Math.abs(cleanAccel.z), computedMag).toFixed(2));
      const isBump = !streamOnly && peakG > 2.2;
      let bumpReport = null;

      recordIoTDeviceActivity({
        deviceId: deviceId.trim(),
        source,
        accel: cleanAccel,
        gps: cleanGps,
      });

      if (isBump && cleanGps && isFiniteInRange(cleanGps.lat, -90, 90) && isFiniteInRange(cleanGps.lng, -180, 180)) {
        const detection = {
          class: cv?.class || 'pothole',
          confidence: cv?.confidence || 0.88,
          boundingBox: cv?.box || null,
          severityScore: peakG > 3.0 ? 'CRITICAL' : 'HIGH',
        };

        const result = await createOrMergeMobileDetection({
          deviceId: deviceId.trim(),
          timestamp: new Date().toISOString(),
          location: {
            latitude: cleanGps.lat,
            longitude: cleanGps.lng,
            accuracy: Number.isFinite(cleanGps.accuracy) && cleanGps.accuracy >= 0 ? cleanGps.accuracy : 4.2,
            speed: Number.isFinite(cleanGps.speed) ? cleanGps.speed : 12.5,
          },
          detection,
          telemetry: {
            accelZPeak: peakG,
            imuImpactConfirmed: true,
            suspensionDeflectionMm: canbus?.suspensionDeflection || 45,
          },
        });

        bumpReport = result.report;
        io.emit(result.merged ? 'report:updated' : 'report:created', result.report);
        if (result.activityEntry) io.emit('activity:created', result.activityEntry);
        if (result.notification) io.emit('notification:created', result.notification);
        io.emit('iot:bump', {
          deviceId: deviceId.trim(),
          deviceName: deviceId.trim(),
          source,
          peakG,
          location: cleanGps,
          report: result.report,
          timestamp: Date.now(),
        });
      }

      // Broadcast real-time telemetry over Socket.IO for live oscilloscope waveform
      io.emit('iot:telemetry', {
        deviceId: deviceId.trim(),
        source,
        accel: cleanAccel,
        peakG,
        gps: cleanGps || {},
        isBump,
        timestamp: Date.now(),
      });

      res.status(200).json({
        ok: true,
        ingested: true,
        isImpactDetected: isBump,
        peakG,
        reportId: bumpReport ? bumpReport.id : null,
      });
    } catch (err) {
      next(err);
    }
  });

  // 4. Interactive Simulator Endpoint: Trigger synthetic hardware shockwave
  router.post('/simulate-bump', mobileIngestLimiter, async (req, res, next) => {
    try {
      const { deviceId = 'OBU-ESP32-KOL-01', peakG = 2.85, defectType = 'Deep Pothole' } = req.body || {};
      const numericPeak = Number(peakG);
      if (!isFiniteInRange(numericPeak, 0.5, 15)) {
        return res.status(400).json({ error: 'peakG must be a finite number between 0.5 and 15' });
      }
      if (typeof defectType !== 'string' || !defectType.trim() || defectType.length > 100) {
        return res.status(400).json({ error: 'defectType must be a non-empty string up to 100 characters' });
      }

      const device = listIoTDevices().find((d) => d.id === deviceId) || IOT_DEVICES[0];
      recordIoTDeviceActivity({
        deviceId: device.id,
        source: 'simulator',
        accel: { x: 0.12, y: -0.08, z: Number(numericPeak.toFixed(2)) },
      });

      const result = await createOrMergeMobileDetection({
        deviceId: device.id,
        timestamp: new Date().toISOString(),
        location: {
          latitude: device.location.lat,
          longitude: device.location.lng,
          accuracy: 3.5,
          speed: 48.0,
        },
        detection: {
          class: defectType.toLowerCase().includes('crack') ? 'crack' : 'pothole',
          confidence: 0.94,
          severityScore: numericPeak > 2.5 ? 'CRITICAL' : 'HIGH',
        },
        telemetry: {
          accelZPeak: numericPeak,
          imuImpactConfirmed: true,
          suspensionDeflectionMm: 52,
        },
      });

      // Emit real-time bump to oscilloscope, dashboard, and 3D twin
      io.emit('iot:bump', {
        deviceId: device.id,
        deviceName: device.name,
        source: 'simulator',
        peakG: numericPeak,
        location: device.location,
        report: result.report,
        timestamp: Date.now(),
      });

      io.emit(result.merged ? 'report:updated' : 'report:created', result.report);
      if (result.activityEntry) io.emit('activity:created', result.activityEntry);
      if (result.notification) io.emit('notification:created', result.notification);

      res.json({
        ok: true,
        message: `Hardware shockwave (> ${numericPeak}g) registered by ${device.id}`,
        report: result.report,
        merged: result.merged,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
