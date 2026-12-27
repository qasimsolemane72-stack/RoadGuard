import { Router } from 'express';
import { performance } from 'node:perf_hooks';
import { requireAuth } from '../middleware/auth.js';
import { upload } from '../upload.js';
import {
  listReports,
  getReportById,
  createReport,
  advanceReportStatus,
  claimReport,
  deleteReport,
  createOrMergeMobileDetection,
  ConflictError,
} from '../reportsRepo.js';
import { filterReports } from '../lib/filterReports.js';
import { localityNodeFor, cityNodeFor, stateNodeFor } from '../nodeRegistry.js';
import {
  reportSubmitLimiter,
  mobileIngestLimiter,
  validateReportPayload,
  validateMobileDetectionPayload,
  validateClaimPayload,
} from '../middleware/validation.js';
import { detectRoadDefect } from '../lib/cvInference.js';
import {
  cacheScopeForQuery,
  getCachedReports,
  setCachedReports,
  invalidateLocalityCache,
} from '../lib/localityCache.js';
import {
  getIdempotentResponse,
  saveIdempotentResponse,
  acquireIdempotencyLock,
  releaseIdempotencyLock,
} from '../lib/idempotency.js';
import { recordFailoverEvent } from '../lib/reconciliationLog.js';
import { failoverEventsTotal, optimisticLockConflictsTotal } from '../lib/metrics.js';
import { recordIoTDeviceActivity } from './iot.js';

/**
 * Gateway router for /api/reports with:
 *   1. Hot locality read caching (O(1) generation-versioned Redis/memory TTL)
 *   2. Distributed sliding-window rate limiting
 *   3. Spatial-temporal pothole deduplication (15m / 60s window)
 *   4. Idempotency-Key replay + atomic in-flight lock protection
 *   5. Optimistic locking (version / If-Match / ETag) preventing double-dispatch
 *   6. Automatic regional-node failover to Firestore central fallback + outbox log
 */

const NODE_TIMEOUT_MS = Number(process.env.NODE_FORWARD_TIMEOUT_MS || 1500);

async function forwardJson(url, path, options = {}, requestId) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), NODE_TIMEOUT_MS);
  const headers = {
    ...(options.headers || {}),
    ...(requestId ? { 'X-Request-ID': requestId } : {}),
  };
  try {
    const res = await fetch(`${url}${path}`, { ...options, headers, signal: controller.signal });
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  } finally {
    clearTimeout(timeout);
  }
}

function parseExpectedVersion(req) {
  const bodyVal = req.body?.expectedVersion;
  if (bodyVal !== undefined && bodyVal !== null && bodyVal !== '') {
    const n = Number(bodyVal);
    return Number.isInteger(n) && n >= 1 ? n : undefined;
  }
  const ifMatch = req.headers['if-match'];
  if (ifMatch) {
    const cleaned = String(ifMatch).replace(/^W\//i, '').replace(/"/g, '').trim();
    const n = Number(cleaned);
    return Number.isInteger(n) && n >= 1 ? n : undefined;
  }
  return undefined;
}

function handleConflict(res, err, endpoint = 'unknown') {
  if (err instanceof ConflictError || err?.status === 409) {
    const code = err.code || 'VERSION_CONFLICT';
    optimisticLockConflictsTotal.inc({ code, endpoint });
    return res.status(409).json({
      error: err.message,
      code,
      currentVersion: err.currentVersion,
      currentStatus: err.currentStatus,
      assignedCrewId: err.assignedCrewId ?? null,
    });
  }
  return null;
}

export default function reportsRouter(io) {
  const router = Router();

  // GET /api/reports?search=&severity=&status=&locality=&city=&state=&bypassCache=1
  router.get('/', async (req, res, next) => {
    try {
      const { search = '', severity = 'all', status = 'all', locality, city, state, bypassCache } = req.query;
      const allowCacheBypass =
        process.env.NODE_ENV !== 'production' || process.env.ALLOW_CACHE_BYPASS === 'true';
      const forceBypass =
        allowCacheBypass &&
        (req.headers['x-bypass-cache'] === '1' ||
          req.headers['x-bypass-cache'] === 'true' ||
          bypassCache === '1' ||
          bypassCache === 'true');
      const filters = { search, severity, status };
      const scope = cacheScopeForQuery({ locality, city, state });

      // 1. Check hot locality read cache first (unless caller forces bypass for MISS benchmarking)
      let cacheKey = null;
      if (!forceBypass) {
        const cached = await getCachedReports({ scope, filters });
        cacheKey = cached.key;
        if (cached.hit) {
          res.setHeader('X-Cache', 'HIT');
          res.setHeader('X-Cache-Store', cached.store);
          return res.json(cached.payload);
        }
      }

      const localityNode = locality && localityNodeFor(locality);
      const cityNode = !localityNode && city && cityNodeFor(city);
      const stateNode = !localityNode && !cityNode && state && stateNodeFor(state);
      const node = localityNode || cityNode || stateNode;

      let payload;
      let isFailover = false;
      if (node) {
        const t0 = performance.now();
        try {
          const { status: code, body } = await forwardJson(node, '/reports', {}, req.id);
          if (code >= 400) return res.status(code).json(body);
          payload = { reports: filterReports(body.reports || [], filters), servedBy: node };
        } catch (err) {
          const failoverMs = performance.now() - t0;
          const reason = err?.name === 'AbortError' ? 'node_timeout' : 'node_unreachable';
          failoverEventsTotal.inc({ target_node: node, operation: 'read', reason });
          req.log?.warn({ targetNode: node, reason, failoverMs: Number(failoverMs.toFixed(2)) }, 'regional read failover');
          isFailover = true;
          const reports = await listReports({ ...filters, locality, city, state });
          res.setHeader('X-Failover', 'true');
          payload = {
            reports,
            servedBy: 'gateway-central-fallback',
            failover: true,
            failoverLatencyMs: Number(failoverMs.toFixed(2)),
          };
        }
      } else {
        const reports = await listReports({ ...filters, locality, city, state });
        payload = { reports };
      }

      // Never cache degraded failover responses or forced bypass reads
      if (isFailover) {
        res.setHeader('X-Cache', 'BYPASS');
      } else if (forceBypass) {
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Bypass', 'true');
      } else {
        const saved = await setCachedReports({ key: cacheKey, payload });
        res.setHeader('X-Cache', 'MISS');
        res.setHeader('X-Cache-Store', saved.store);
        res.setHeader('X-Cache-TTL', String(saved.ttlSec));
      }

      res.json(payload);
    } catch (err) { next(err); }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const report = await getReportById(req.params.id);
      if (!report) return res.status(404).json({ error: 'Report not found' });
      res.setHeader('ETag', `"${report.version ?? 1}"`);
      res.json({ report });
    } catch (err) { next(err); }
  });

  // POST /api/reports
  router.post('/', reportSubmitLimiter, upload.single('photo'), validateReportPayload, async (req, res, next) => {
    const idempotencyKey = req.headers['idempotency-key'];
    let lockAcquired = false;
    try {
      if (idempotencyKey) {
        const replay = await getIdempotentResponse('create_report', idempotencyKey);
        if (replay) {
          res.setHeader('X-Idempotent-Replay', 'true');
          return res.status(replay.status).json(replay.body);
        }
        const lock = await acquireIdempotencyLock('create_report', idempotencyKey);
        if (!lock.acquired) {
          optimisticLockConflictsTotal.inc({ code: 'IDEMPOTENCY_CONFLICT', endpoint: 'POST /api/reports' });
          return res.status(409).json({ error: 'Request with this Idempotency-Key is already in progress.', code: 'IDEMPOTENCY_CONFLICT' });
        }
        lockAcquired = true;
      }

      const { location, damage, description = '', state, city, locality, lat, lng, sourceDeviceId, severity } = req.body || {};

      let cvDetection = null;
      if (req.file) {
        cvDetection = await detectRoadDefect({
          filePath: req.file.path,
          mimeType: req.file.mimetype,
        });
      }

      const payload = {
        location,
        damage,
        description,
        photoUrl: req.file ? `/uploads/${req.file.filename}` : null,
        state,
        city,
        locality,
        lat: lat !== undefined && lat !== '' ? Number(lat) : undefined,
        lng: lng !== undefined && lng !== '' ? Number(lng) : undefined,
        sourceDeviceId,
        severity: severity || (cvDetection ? (cvDetection.confidence > 0.85 ? 'critical' : 'moderate') : undefined),
        cvDetection,
      };

      const node = localityNodeFor(locality);
      let result;
      let servedBy = 'gateway (no dedicated node for this locality)';
      let failover = false;

      if (node) {
        const t0 = performance.now();
        try {
          const { status: code, body } = await forwardJson(node, '/reports', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          }, req.id);
          if (code >= 400) return res.status(code).json(body);
          result = body;
          servedBy = node;
          await invalidateLocalityCache({
            locality: result.report?.locality || locality,
            city: result.report?.city || city,
            state: result.report?.state || state,
          });
        } catch (err) {
          const failoverLatencyMs = performance.now() - t0;
          const reason = err?.name === 'AbortError' ? 'node_timeout' : 'node_unreachable';
          failoverEventsTotal.inc({ target_node: node, operation: 'write', reason });
          req.log?.warn({ targetNode: node, reason, failoverLatencyMs: Number(failoverLatencyMs.toFixed(2)) }, 'regional write failover');
          failover = true;
          result = await createReport(payload);
          servedBy = 'gateway-central-fallback';
          res.setHeader('X-Failover', 'true');
          recordFailoverEvent({
            eventType: result.merged ? 'REPORT_DEDUP_MERGED' : 'REPORT_CREATED',
            targetNode: node,
            locality: result.report.locality || locality,
            reportId: result.report.id,
            version: result.report.version,
            failoverLatencyMs,
            reason,
            payload: result.report,
          });
        }
      } else {
        result = await createReport(payload);
      }

      if (result.merged) {
        io.emit('report:updated', result.report);
      } else {
        io.emit('report:created', result.report);
        if (result.activityEntry) io.emit('activity:created', result.activityEntry);
        if (result.notification) io.emit('notification:created', result.notification);
      }

      const statusCode = result.merged ? 200 : 201;
      const responseBody = { ...result, servedBy, ...(failover ? { failover: true } : {}) };
      res.setHeader('ETag', `"${result.report?.version ?? 1}"`);

      if (idempotencyKey) {
        await saveIdempotentResponse('create_report', idempotencyKey, statusCode, responseBody);
      }

      res.status(statusCode).json(responseBody);
    } catch (err) {
      next(err);
    } finally {
      if (lockAcquired) await releaseIdempotencyLock('create_report', idempotencyKey);
    }
  });

  // POST /api/reports/mobile-detection — spatial-temporal dedupe + atomic idempotency
  router.post('/mobile-detection', mobileIngestLimiter, validateMobileDetectionPayload, async (req, res, next) => {
    const idempotencyKey = req.headers['idempotency-key'];
    let lockAcquired = false;
    try {
      if (idempotencyKey) {
        const replay = await getIdempotentResponse('mobile_detection', idempotencyKey);
        if (replay) {
          res.setHeader('X-Idempotent-Replay', 'true');
          return res.status(replay.status).json(replay.body);
        }
        const lock = await acquireIdempotencyLock('mobile_detection', idempotencyKey);
        if (!lock.acquired) {
          optimisticLockConflictsTotal.inc({ code: 'IDEMPOTENCY_CONFLICT', endpoint: 'POST /api/reports' });
          return res.status(409).json({ error: 'Request with this Idempotency-Key is already in progress.', code: 'IDEMPOTENCY_CONFLICT' });
        }
        lockAcquired = true;
      }

      const { deviceId, timestamp, location, detection, telemetry } = req.body || {};
      const result = await createOrMergeMobileDetection({ deviceId, timestamp, location, detection, telemetry });

      if (result.merged) {
        io.emit('report:updated', result.report);
      } else {
        io.emit('report:created', result.report);
        io.emit('activity:created', result.activityEntry);
        if (result.notification) io.emit('notification:created', result.notification);
      }

      // Mirror real smartphone bumps onto the live IoT oscilloscope & fleet list
      const peakG = Number(telemetry?.accelZPeak || 2.2);
      const cleanDeviceId = deviceId || 'MOB-WEB';
      recordIoTDeviceActivity({
        deviceId: cleanDeviceId,
        source: 'mobile',
        accel: { x: 0.08, y: -0.05, z: Number(peakG.toFixed(2)) },
        gps: { lat: location.latitude, lng: location.longitude },
        locality: result.report?.locality || undefined,
        city: result.report?.city || undefined,
      });
      io.emit('iot:telemetry', {
        deviceId: cleanDeviceId,
        source: 'mobile',
        accel: { x: 0.08, y: -0.05, z: Number(peakG.toFixed(2)) },
        peakG,
        gps: { lat: location.latitude, lng: location.longitude },
        isBump: true,
        timestamp: Date.now(),
      });
      io.emit('iot:bump', {
        deviceId: cleanDeviceId,
        deviceName: `Connected Smartphone (${cleanDeviceId})`,
        source: 'mobile',
        origin: telemetry?.source || 'mobile',
        demoCoordinates: Boolean(telemetry?.demoCoordinates),
        priority: result.report?.severity || 'critical',
        score: result.report?.score ?? null,
        peakG,
        location: { lat: location.latitude, lng: location.longitude },
        report: result.report,
        timestamp: Date.now(),
      });

      const statusCode = result.merged ? 200 : 201;
      const responseBody = {
        status: result.merged ? 'merged' : 'created',
        deduplicated: Boolean(result.merged),
        dedupeStore: result.dedupeStore,
        reportId: result.report.id,
        report: result.report,
      };
      res.setHeader('ETag', `"${result.report?.version ?? 1}"`);

      if (idempotencyKey) {
        await saveIdempotentResponse('mobile_detection', idempotencyKey, statusCode, responseBody);
      }

      res.status(statusCode).json(responseBody);
    } catch (err) {
      next(err);
    } finally {
      if (lockAcquired) await releaseIdempotencyLock('mobile_detection', idempotencyKey);
    }
  });

  // POST /api/reports/:id/claim — atomic repair crew claim (prevents double-dispatch)
  router.post('/:id/claim', requireAuth, validateClaimPayload, async (req, res, next) => {
    const idempotencyKey = req.headers['idempotency-key'];
    const scope = `claim_${req.params.id}`;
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
          return res.status(409).json({ error: 'Claim with this Idempotency-Key is already in progress.', code: 'IDEMPOTENCY_CONFLICT' });
        }
        lockAcquired = true;
      }

      const expectedVersion = parseExpectedVersion(req);
      const result = await claimReport(req.params.id, {
        crewId: req.body.crewId,
        expectedVersion,
      });
      if (!result) return res.status(404).json({ error: 'Report not found' });

      io.emit('report:updated', result.report);
      io.emit('activity:created', result.activityEntry);
      res.setHeader('ETag', `"${result.report.version}"`);

      if (idempotencyKey) {
        await saveIdempotentResponse(scope, idempotencyKey, 200, result);
      }
      res.json(result);
    } catch (err) {
      if (handleConflict(res, err, 'POST /api/reports/:id/claim')) return;
      next(err);
    } finally {
      if (lockAcquired) await releaseIdempotencyLock(scope, idempotencyKey);
    }
  });

  // PATCH /api/reports/:id/advance — atomic optimistic-locking state transition
  router.patch('/:id/advance', requireAuth, async (req, res, next) => {
    try {
      const expectedVersion = parseExpectedVersion(req);
      const result = await advanceReportStatus(req.params.id, {
        expectedVersion,
        crewId: req.body?.crewId,
      });
      if (!result) return res.status(404).json({ error: 'Report not found' });

      io.emit('report:updated', result.report);
      io.emit('activity:created', result.activityEntry);
      res.setHeader('ETag', `"${result.report.version}"`);
      res.json(result);
    } catch (err) {
      if (handleConflict(res, err, 'PATCH /api/reports/:id/advance')) return;
      next(err);
    }
  });

  // DELETE /api/reports/:id
  router.delete('/:id', requireAuth, async (req, res, next) => {
    try {
      const existed = await deleteReport(req.params.id);
      if (!existed) return res.status(404).json({ error: 'Report not found' });
      io.emit('report:deleted', { id: req.params.id });
      res.status(204).end();
    } catch (err) { next(err); }
  });

  return router;
}
