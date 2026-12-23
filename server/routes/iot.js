import { Router } from 'express';
import { createOrMergeMobileDetection } from '../reportsRepo.js';

// In-memory IoT Device Registry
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

export default function iotRouter(io) {
  const router = Router();

  // 1. List registered IoT devices
  router.get('/devices', (_req, res) => {
    res.json({
      devices: IOT_DEVICES,
      totalConnected: IOT_DEVICES.filter((d) => d.status === 'online').length,
      protocol: 'ETSI-ITS-G5 / C-V2X + MQTT-SN Edge Broker',
      timestamp: Date.now(),
    });
  });

  // 2. Fetch live multi-sensor telemetry snapshot
  router.get('/telemetry/live', (_req, res) => {
    const jitter = (val, amt = 0.04) => Number((val + (Math.random() - 0.5) * amt).toFixed(2));
    const liveDevices = IOT_DEVICES.map((d) => ({
      ...d,
      lastHeartbeat: new Date().toISOString(),
      telemetry: {
        ...d.telemetry,
        accelX: jitter(d.telemetry.accelX || 0),
        accelY: jitter(d.telemetry.accelY || 0),
        accelZ: jitter(d.telemetry.accelZ || 1.0),
        speedKmh: jitter(d.telemetry.speedKmh || 45, 1.2),
      },
    }));

    res.json({
      devices: liveDevices,
      rsuLatencyMs: Number((3.1 + Math.random() * 0.4).toFixed(1)),
      v2xPacketsDeliveredTotal: 18450 + Math.floor(Math.random() * 100),
      timestamp: Date.now(),
    });
  });

  // 3. Raw hardware ingest (ESP32 / Arduino / Raspberry Pi)
  router.post('/ingest', async (req, res, next) => {
    try {
      const { deviceId, accel, gps, cv, canbus } = req.body || {};
      if (!deviceId) {
        return res.status(400).json({ error: 'Missing deviceId in IoT telemetry payload' });
      }

      // Check for impact shockwave (accelZ > 2.2g)
      const isBump = accel && Math.abs(accel.z || 0) > 2.2;
      let bumpReport = null;

      if (isBump && gps) {
        const detection = {
          class: cv?.class || 'pothole',
          confidence: cv?.confidence || 0.88,
          boundingBox: cv?.box || null,
          severityScore: Math.abs(accel.z) > 3.0 ? 'CRITICAL' : 'HIGH',
        };

        const result = await createOrMergeMobileDetection({
          deviceId,
          timestamp: new Date().toISOString(),
          location: {
            latitude: gps.lat || 22.5265,
            longitude: gps.lng || 88.3654,
            accuracy: gps.accuracy || 4.2,
            speed: gps.speed || 12.5,
          },
          detection,
          telemetry: {
            accelZPeak: accel.z,
            imuImpactConfirmed: true,
            suspensionDeflectionMm: canbus?.suspensionDeflection || 45,
          },
        });

        bumpReport = result.report;
        io.emit(result.merged ? 'report:updated' : 'report:created', result.report);
        if (result.notification) io.emit('notification:created', result.notification);
      }

      // Broadcast real-time telemetry over Socket.IO
      io.emit('iot:telemetry', {
        deviceId,
        accel: accel || { x: 0, y: 0, z: 1.0 },
        gps: gps || {},
        isBump,
        timestamp: Date.now(),
      });

      res.status(200).json({
        ok: true,
        ingested: true,
        isImpactDetected: isBump,
        reportId: bumpReport ? bumpReport.id : null,
      });
    } catch (err) {
      next(err);
    }
  });

  // 4. Interactive Simulator Endpoint: Trigger hardware sensor bump
  router.post('/simulate-bump', async (req, res, next) => {
    try {
      const { deviceId = 'OBU-ESP32-KOL-01', peakG = 2.85, defectType = 'Deep Pothole' } = req.body || {};

      const device = IOT_DEVICES.find((d) => d.id === deviceId) || IOT_DEVICES[0];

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
          severityScore: peakG > 2.5 ? 'CRITICAL' : 'HIGH',
        },
        telemetry: {
          accelZPeak: peakG,
          imuImpactConfirmed: true,
          suspensionDeflectionMm: 52,
        },
      });

      // Emit real-time bump to dashboard and 3D twin
      io.emit('iot:bump', {
        deviceId: device.id,
        deviceName: device.name,
        peakG,
        location: device.location,
        report: result.report,
        timestamp: Date.now(),
      });

      io.emit(result.merged ? 'report:updated' : 'report:created', result.report);
      if (result.activityEntry) io.emit('activity:created', result.activityEntry);
      if (result.notification) io.emit('notification:created', result.notification);

      res.json({
        ok: true,
        message: `Hardware shockwave (> ${peakG}g) registered by ${device.id}`,
        report: result.report,
        merged: result.merged,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
