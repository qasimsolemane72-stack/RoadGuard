import { Router } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mobileIngestLimiter, validateObuTelemetryPayload } from '../middleware/validation.js';
import { createOrMergeMobileDetection } from '../reportsRepo.js';
import {
  getIdempotentResponse,
  saveIdempotentResponse,
  acquireIdempotencyLock,
  releaseIdempotencyLock,
} from '../lib/idempotency.js';
import { obuTelemetryEventsTotal, optimisticLockConflictsTotal } from '../lib/metrics.js';
import { recordIoTDeviceActivity } from './iot.js';

/**
 * Hardware OBU Telemetry Ingestion (ESP32-S3 + MPU6050 IMU + NEO-6M/M8N GNSS).
 * Accepts SAE J2735-style compact hazard metadata packets:
 *   { vehicleId, lat, lng, zAxisPeakG, classification, timestamp, signature }
 *
 * Signature enforcement:
 *   When OBU_SIGNING_SECRET is configured, validates HMAC-SHA256 over
 *   `${vehicleId}:${lat}:${lng}:${zAxisPeakG}:${classification}:${timestamp}`.
 *   In demo/dev mode without OBU_SIGNING_SECRET, accepts signed/simulated packets
 *   and annotates `signatureVerified: false`.
 */

const HIGH_SEVERITY_G = Number(process.env.OBU_POTHOLE_MIN_G || 1.5);

function verifyObuSignature({ vehicleId, lat, lng, zAxisPeakG, classification, timestamp, signature }) {
  const secret = process.env.OBU_SIGNING_SECRET;
  if (!secret) return { enforced: false, valid: true };
  if (!signature || typeof signature !== 'string') return { enforced: true, valid: false };

  const canonical = `${vehicleId}:${lat}:${lng}:${zAxisPeakG}:${classification}:${timestamp || ''}`;
  const expected = createHmac('sha256', secret).update(canonical).digest('hex');
  const provided = signature.replace(/^sha256=/i, '');
  if (expected.length !== provided.length) return { enforced: true, valid: false };
  const valid = timingSafeEqual(Buffer.from(expected, 'utf8'), Buffer.from(provided, 'utf8'));
  return { enforced: true, valid };
}

export default function telemetryRouter(io) {
  const router = Router();

  // POST /api/telemetry/obu
  router.post('/obu', mobileIngestLimiter, validateObuTelemetryPayload, async (req, res, next) => {
    const idempotencyKey = req.headers['idempotency-key'];
    const scope = 'obu_telemetry';
    let lockAcquired = false;

    try {
      if (idempotencyKey) {
        const replay = await getIdempotentResponse(scope, idempotencyKey);
        if (replay) {
          res.setHeader('X-Idempotent-Replay', 'true');
          return res.status(replay.status).json(replay.body);
        }
        const lock = await acquireIdempotencyLock(scope, idempotencyKey);
        if (!lock.acquired) {
          optimisticLockConflictsTotal.inc({ code: 'IDEMPOTENCY_CONFLICT', endpoint: 'POST /api/telemetry/obu' });
          return res.status(409).json({
            error: 'OBU telemetry packet with this Idempotency-Key is already in progress.',
            code: 'IDEMPOTENCY_CONFLICT',
          });
        }
        lockAcquired = true;
      }

      const { vehicleId, lat, lng, zAxisPeakG, classification, timestamp, signature } = req.body;
      const sigCheck = verifyObuSignature({ vehicleId, lat, lng, zAxisPeakG, classification, timestamp, signature });
      if (!sigCheck.valid) {
        return res.status(401).json({ error: 'Invalid OBU packet HMAC signature.', code: 'INVALID_SIGNATURE' });
      }

      const ts = timestamp || new Date().toISOString();
      const packet = {
        vehicleId: vehicleId.trim(),
        lat: Number(lat),
        lng: Number(lng),
        zAxisPeakG: Number(zAxisPeakG),
        classification,
        timestamp: ts,
        signatureVerified: sigCheck.enforced ? sigCheck.valid : false,
        requestId: req.id || null,
      };

      const shouldPromote = classification === 'pothole' && packet.zAxisPeakG >= HIGH_SEVERITY_G;

      // Always broadcast live OBU telemetry packet so both the 3D Holo-Twin and IoT oscilloscope react immediately
      io.emit('obu:telemetry', { ...packet, promoted: shouldPromote });
      recordIoTDeviceActivity({
        deviceId: packet.vehicleId,
        source: 'obu',
        accel: { x: 0.05, y: 0.02, z: Number(packet.zAxisPeakG.toFixed(2)) },
        gps: { lat: packet.lat, lng: packet.lng },
      });
      io.emit('iot:telemetry', {
        deviceId: packet.vehicleId,
        source: 'obu',
        accel: { x: 0.05, y: 0.02, z: Number(packet.zAxisPeakG.toFixed(2)) },
        peakG: packet.zAxisPeakG,
        gps: { lat: packet.lat, lng: packet.lng },
        isBump: shouldPromote,
        timestamp: Date.now(),
      });

      if (!shouldPromote) {
        obuTelemetryEventsTotal.inc({ classification, promoted: 'false' });
        const body = {
          status: 'recorded',
          promoted: false,
          classification,
          telemetry: packet,
        };
        if (idempotencyKey) await saveIdempotentResponse(scope, idempotencyKey, 202, body);
        return res.status(202).json(body);
      }

      // High-severity pothole packet -> reuse Redis geohash dedupe + Firestore shard + Socket.IO pipeline
      const severityScore = packet.zAxisPeakG >= 2.2 ? 'HIGH' : 'MEDIUM';
      const confidence = Math.min(0.99, Number((0.72 + Math.min(packet.zAxisPeakG, 4) * 0.065).toFixed(2)));

      const result = await createOrMergeMobileDetection({
        deviceId: packet.vehicleId,
        timestamp: ts,
        location: { latitude: packet.lat, longitude: packet.lng, accuracy: 3 },
        detection: { class: 'Deep Pothole', confidence, severityScore },
        telemetry: { accelZPeak: packet.zAxisPeakG, imuImpactConfirmed: true, protocol: 'SAE-J2735-OBU' },
      });

      if (result.merged) {
        io.emit('report:updated', result.report);
      } else {
        io.emit('report:created', result.report);
        if (result.activityEntry) io.emit('activity:created', result.activityEntry);
        if (result.notification) io.emit('notification:created', result.notification);
      }
      io.emit('iot:bump', {
        deviceId: packet.vehicleId,
        deviceName: `OBU (${packet.vehicleId})`,
        source: 'obu',
        peakG: packet.zAxisPeakG,
        location: { lat: packet.lat, lng: packet.lng },
        report: result.report,
        timestamp: Date.now(),
      });

      obuTelemetryEventsTotal.inc({ classification, promoted: 'true' });

      const statusCode = result.merged ? 200 : 201;
      const body = {
        status: result.merged ? 'merged' : 'created',
        promoted: true,
        deduplicated: Boolean(result.merged),
        dedupeStore: result.dedupeStore,
        reportId: result.report.id,
        report: result.report,
        telemetry: packet,
      };
      res.setHeader('ETag', `"${result.report?.version ?? 1}"`);

      if (idempotencyKey) await saveIdempotentResponse(scope, idempotencyKey, statusCode, body);
      res.status(statusCode).json(body);
    } catch (err) {
      next(err);
    } finally {
      if (lockAcquired) await releaseIdempotencyLock(scope, idempotencyKey);
    }
  });

  return router;
}
