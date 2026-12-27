import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createTestApp } from '../testApp.js';
import { signToken } from '../../middleware/auth.js';

describe('API Gateway Integration Tests', () => {
  const app = createTestApp();
  const testAdmin = { id: 'admin-001', username: 'admin', name: 'RoadGuard Admin', role: 'admin' };
  const validToken = signToken(testAdmin);

  describe('GET /api/health', () => {
    it('should return 200 OK and current server timestamp', async () => {
      const res = await request(app).get('/api/health');
      assert.equal(res.status, 200);
      assert.equal(res.body.ok, true);
      assert.ok(typeof res.body.time === 'number');
    });
  });

  describe('GET /api/topology', () => {
    it('should return 200 with tier structure for localities, cities, and states', async () => {
      const res = await request(app).get('/api/topology');
      assert.equal(res.status, 200);
      assert.ok(res.body.localities, 'Should include localities tier');
      assert.ok(res.body.cities, 'Should include cities tier');
      assert.ok(res.body.states, 'Should include states tier');

      const ballygunge = res.body.localities.find((n) => n.slug === 'ballygunge');
      assert.ok(ballygunge, 'Ballygunge node should exist in topology');
      assert.equal(ballygunge.level, 'locality');
    });
  });

  describe('Authentication Rejection & Middleware Security', () => {
    it('should reject unauthenticated requests to protected workflow endpoint with 401', async () => {
      const res = await request(app).post('/api/workflow/advance');
      assert.equal(res.status, 401);
      assert.ok(res.body.error.includes('Authentication required'));
    });

    it('should reject unauthenticated requests to delete reports with 401', async () => {
      const res = await request(app).delete('/api/reports/REP-12345');
      assert.equal(res.status, 401);
      assert.ok(res.body.error.includes('Authentication required'));
    });

    it('should reject requests with malformed or tampered Bearer token with 401', async () => {
      const res = await request(app)
        .post('/api/workflow/advance')
        .set('Authorization', 'Bearer invalid-signature-token-12345');
      assert.equal(res.status, 401);
    });

    it('should validate and authenticate me route with a valid Bearer token', async () => {
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${validToken}`);
      assert.equal(res.status, 200);
      assert.equal(res.body.user.username, 'admin');
      assert.equal(res.body.user.role, 'admin');
    });
  });

  describe('Report Ingestion Validation (POST /api/reports)', () => {
    it('should reject submission with missing location with 400', async () => {
      const res = await request(app)
        .post('/api/reports')
        .send({ damage: 'Pothole' });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes('location is required'));
    });

    it('should reject submission with missing damage with 400', async () => {
      const res = await request(app)
        .post('/api/reports')
        .send({ location: 'Hazra Road' });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes('damage is required'));
    });

    it('should reject submission with invalid latitude range with 400', async () => {
      const res = await request(app)
        .post('/api/reports')
        .send({
          location: 'Hazra Road',
          damage: 'Pothole',
          lat: 120.5, // Invalid > 90
        });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes('latitude between -90 and 90'));
    });

    it('should reject submission with invalid severity value with 400', async () => {
      const res = await request(app)
        .post('/api/reports')
        .send({
          location: 'Hazra Road',
          damage: 'Pothole',
          severity: 'apocalyptic', // Invalid enum
        });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes('severity must be one of'));
    });
  });

  describe('Mobile Telemetry Validation (POST /api/reports/mobile-detection)', () => {
    it('should reject telemetry missing location object with 400', async () => {
      const res = await request(app)
        .post('/api/reports/mobile-detection')
        .send({ deviceId: 'phone-01' });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes('location object is required'));
    });

    it('should reject telemetry with out-of-range coordinates with 400', async () => {
      const res = await request(app)
        .post('/api/reports/mobile-detection')
        .send({
          deviceId: 'phone-01',
          location: { latitude: -95, longitude: 88.36 },
        });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes('latitude must be a number between -90 and 90'));
    });

    it('should reject telemetry with negative GPS accuracy with 400', async () => {
      const res = await request(app)
        .post('/api/reports/mobile-detection')
        .send({
          deviceId: 'phone-01',
          location: { latitude: 22.52, longitude: 88.36, accuracy: -10 },
        });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.includes('accuracy must be a non-negative number'));
    });
  });

  describe('1-Click Demo Access (GET /api/auth/config & POST /api/auth/demo)', () => {
    it('should issue a valid demo JWT token when demo login is enabled', async () => {
      const cfg = await request(app).get('/api/auth/config');
      assert.equal(cfg.status, 200);
      assert.equal(cfg.body.demoEnabled, true);

      const res = await request(app).post('/api/auth/demo');
      assert.equal(res.status, 200);
      assert.ok(res.body.token);
      assert.equal(res.body.user.username, 'demo-reviewer');

      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${res.body.token}`);
      assert.equal(meRes.status, 200);
      assert.equal(meRes.body.user.username, 'demo-reviewer');
    });

    it('should reject demo login with 403 when ENABLE_DEMO_LOGIN=false', async () => {
      const prev = process.env.ENABLE_DEMO_LOGIN;
      process.env.ENABLE_DEMO_LOGIN = 'false';
      try {
        const res = await request(app).post('/api/auth/demo');
        assert.equal(res.status, 403);
      } finally {
        if (prev === undefined) delete process.env.ENABLE_DEMO_LOGIN;
        else process.env.ENABLE_DEMO_LOGIN = prev;
      }
    });
  });

  describe('Redis Deduplication, Idempotency & Optimistic Locking', () => {
    it('deduplicates 15 dashcam hits on the same pothole within 60s into 1 record with confidenceCount 15', async () => {
      const baseTs = Date.now();
      const baseLoc = { latitude: 22.5801, longitude: 88.4201, accuracy: 4 };
      let reportId = null;
      let lastConfidence = 0;

      for (let i = 0; i < 15; i++) {
        const res = await request(app)
          .post('/api/reports/mobile-detection')
          .send({
            deviceId: `dashcam-${i + 1}`,
            timestamp: new Date(baseTs + i * 2000).toISOString(),
            location: baseLoc,
            detection: { class: 'pothole', confidence: 0.91, severityScore: 0.85 },
            telemetry: { accelZPeak: 2.4, imuImpactConfirmed: true },
          });

        if (i === 0) {
          assert.equal(res.status, 201);
          assert.equal(res.body.deduplicated, false);
          reportId = res.body.reportId;
        } else {
          assert.equal(res.status, 200);
          assert.equal(res.body.deduplicated, true);
          assert.equal(res.body.reportId, reportId);
        }
        lastConfidence = res.body.report.confidenceCount;
      }

      assert.equal(lastConfidence, 15);
      const fetched = await request(app).get(`/api/reports/${reportId}`);
      assert.equal(fetched.body.report.severity, 'critical');
    });

    it('replays Idempotency-Key responses without double-incrementing confidenceCount', async () => {
      const payload = {
        deviceId: 'dashcam-idem-1',
        timestamp: new Date().toISOString(),
        location: { latitude: 22.5265, longitude: 88.3654, accuracy: 3 },
        detection: { class: 'pothole', confidence: 0.88, severityScore: 0.7 },
      };

      const first = await request(app)
        .post('/api/reports/mobile-detection')
        .set('Idempotency-Key', 'idem-test-key-001')
        .send(payload);
      assert.equal(first.status, 201);
      assert.equal(first.body.report.confidenceCount, 1);

      const retry = await request(app)
        .post('/api/reports/mobile-detection')
        .set('Idempotency-Key', 'idem-test-key-001')
        .send(payload);
      assert.equal(retry.status, 201);
      assert.equal(retry.headers['x-idempotent-replay'], 'true');
      assert.equal(retry.body.reportId, first.body.reportId);
      assert.equal(retry.body.report.confidenceCount, 1);
    });

    it('prevents double-dispatch when two crews race to claim the same ticket', async () => {
      const created = await request(app)
        .post('/api/reports')
        .send({ location: 'Park Street Junction', damage: 'Deep Pothole', locality: 'Ballygunge', city: 'Kolkata', state: 'West Bengal' });
      assert.equal(created.status, 201);
      const id = created.body.report.id;
      const version = created.body.report.version;
      assert.equal(version, 1);

      const [crewA, crewB] = await Promise.all([
        request(app)
          .post(`/api/reports/${id}/claim`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ crewId: 'CREW-A', expectedVersion: version }),
        request(app)
          .post(`/api/reports/${id}/claim`)
          .set('Authorization', `Bearer ${validToken}`)
          .send({ crewId: 'CREW-B', expectedVersion: version }),
      ]);

      const statuses = [crewA.status, crewB.status].sort();
      assert.deepEqual(statuses, [200, 409]);

      const loser = crewA.status === 409 ? crewA : crewB;
      assert.equal(loser.body.code, 'ALREADY_CLAIMED');

      // Stale version on PATCH /advance also returns 409 Conflict
      const staleAdvance = await request(app)
        .patch(`/api/reports/${id}/advance`)
        .set('Authorization', `Bearer ${validToken}`)
        .set('If-Match', '"1"')
        .send({ expectedVersion: 1 });
      assert.equal(staleAdvance.status, 409);
      assert.equal(staleAdvance.body.code, 'VERSION_CONFLICT');
      assert.equal(staleAdvance.body.currentVersion, 2);
    });

    it('bypasses cache on degraded regional failover and serves MISS -> HIT -> MISS on healthy reads', async () => {
      // Salt Lake node (:4102) is offline during unit tests -> failover bypasses cache
      const fo = await request(app).get('/api/reports?locality=Salt+Lake');
      assert.equal(fo.status, 200);
      assert.equal(fo.headers['x-failover'], 'true');
      assert.equal(fo.headers['x-cache'], 'BYPASS');

      // Global / central query caches cleanly (MISS -> HIT) and invalidates on write
      const r1 = await request(app).get('/api/reports');
      assert.equal(r1.status, 200);
      assert.equal(r1.headers['x-cache'], 'MISS');

      const r2 = await request(app).get('/api/reports');
      assert.equal(r2.status, 200);
      assert.equal(r2.headers['x-cache'], 'HIT');

      const bypassed = await request(app).get('/api/reports').set('X-Bypass-Cache', '1');
      assert.equal(bypassed.status, 200);
      assert.equal(bypassed.headers['x-cache'], 'MISS');
      assert.equal(bypassed.headers['x-cache-bypass'], 'true');
      assert.deepEqual(bypassed.body, r2.body);

      // In production without ALLOW_CACHE_BYPASS=true, cache bypass is ignored to prevent cache-busting DoS
      const prevNodeEnv = process.env.NODE_ENV;
      const prevAllowBypass = process.env.ALLOW_CACHE_BYPASS;
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_CACHE_BYPASS;
      try {
        const prodHeaderBypass = await request(app).get('/api/reports').set('X-Bypass-Cache', '1');
        assert.equal(prodHeaderBypass.status, 200);
        assert.equal(prodHeaderBypass.headers['x-cache'], 'HIT');
        assert.equal(prodHeaderBypass.headers['x-cache-bypass'], undefined);

        const prodQueryBypass = await request(app).get('/api/reports?bypassCache=1');
        assert.equal(prodQueryBypass.status, 200);
        assert.equal(prodQueryBypass.headers['x-cache'], 'HIT');
        assert.equal(prodQueryBypass.headers['x-cache-bypass'], undefined);

        process.env.ALLOW_CACHE_BYPASS = 'true';
        const prodOptInBypass = await request(app).get('/api/reports').set('X-Bypass-Cache', '1');
        assert.equal(prodOptInBypass.status, 200);
        assert.equal(prodOptInBypass.headers['x-cache'], 'MISS');
        assert.equal(prodOptInBypass.headers['x-cache-bypass'], 'true');
      } finally {
        if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevNodeEnv;
        if (prevAllowBypass === undefined) delete process.env.ALLOW_CACHE_BYPASS;
        else process.env.ALLOW_CACHE_BYPASS = prevAllowBypass;
      }

      await request(app)
        .post('/api/reports')
        .send({ location: 'Gariahat Crossing', damage: 'Large Crack' });

      const r3 = await request(app).get('/api/reports');
      assert.equal(r3.status, 200);
      assert.equal(r3.headers['x-cache'], 'MISS');

      const topo = await request(app).get('/api/topology');
      assert.equal(topo.status, 200);
      assert.ok(topo.body.infrastructure?.redis);
      assert.ok(topo.body.infrastructure?.cache);
      assert.ok(topo.body.reconciliation);
    });
  });

  describe('Observability, OpenAPI 3.1 & ESP32 OBU Telemetry', () => {
    it('propagates X-Request-ID correlation headers across responses', async () => {
      const generated = await request(app).get('/api/health');
      assert.ok(generated.headers['x-request-id']);

      const custom = await request(app)
        .get('/api/health')
        .set('X-Request-ID', 'trace-abc-123');
      assert.equal(custom.headers['x-request-id'], 'trace-abc-123');
    });

    it('exposes Prometheus metrics at GET /metrics with all required counters', async () => {
      const res = await request(app).get('/metrics');
      assert.equal(res.status, 200);
      assert.ok(res.text.includes('http_request_duration_seconds'));
      assert.ok(res.text.includes('redis_cache_hits_total'));
      assert.ok(res.text.includes('redis_cache_misses_total'));
      assert.ok(res.text.includes('optimistic_lock_conflicts_total'));
      assert.ok(res.text.includes('failover_events_total'));
    });

    it('serves Swagger UI at GET /api/docs/', async () => {
      const res = await request(app).get('/api/docs/');
      assert.equal(res.status, 200);
      assert.ok(res.text.includes('swagger-ui'));
    });

    it('ingests ESP32/SAE-J2735 OBU telemetry packets and routes high-severity potholes through geohash dedupe', async () => {
      // Speed breaker -> recorded as 202, not promoted to pothole report
      const sb = await request(app)
        .post('/api/telemetry/obu')
        .send({
          vehicleId: 'OBU-ESP32-TEST-1',
          lat: 22.5759,
          lng: 88.4313,
          zAxisPeakG: 1.4,
          classification: 'speed_breaker',
          timestamp: new Date().toISOString(),
        });
      assert.equal(sb.status, 202);
      assert.equal(sb.body.promoted, false);

      // Two high-severity pothole packets at same coordinates -> 201 then 200 deduplicated
      const p1 = await request(app)
        .post('/api/telemetry/obu')
        .send({
          vehicleId: 'OBU-ESP32-TEST-1',
          lat: 22.575925,
          lng: 88.431324,
          zAxisPeakG: 2.8,
          classification: 'pothole',
          timestamp: new Date().toISOString(),
        });
      assert.equal(p1.status, 201);
      assert.equal(p1.body.promoted, true);
      assert.equal(p1.body.report.severity, 'critical');

      const p2 = await request(app)
        .post('/api/telemetry/obu')
        .send({
          vehicleId: 'OBU-ESP32-TEST-2',
          lat: 22.57593,
          lng: 88.43133,
          zAxisPeakG: 2.5,
          classification: 'pothole',
          timestamp: new Date().toISOString(),
        });
      assert.equal(p2.status, 200);
      assert.equal(p2.body.deduplicated, true);
      assert.equal(p2.body.reportId, p1.body.reportId);
      assert.equal(p2.body.report.confidenceCount, 2);

      // Invalid payload rejected with 400
      const bad = await request(app)
        .post('/api/telemetry/obu')
        .send({ vehicleId: 'OBU-1', lat: 22.5, lng: 88.4, zAxisPeakG: 2.0, classification: 'meteor' });
      assert.equal(bad.status, 400);
    });
  });

  describe('IoT Hardware Hub & Live Smartphone Waveform Wiring (/api/iot)', () => {
    it('lists baseline IoT devices, triggers simulated bumps, and registers live streaming phones', async () => {
      const mockIo = app.locals.mockIo;
      mockIo.emitted.length = 0;

      const listRes = await request(app).get('/api/iot/devices');
      assert.equal(listRes.status, 200);
      assert.ok(listRes.body.devices.length >= 4);
      assert.ok(listRes.body.devices.some((d) => d.id === 'OBU-ESP32-KOL-01'));
      assert.ok(listRes.body.devices.some((d) => d.id === 'MOB-WEB-4F2A'));

      const prevPublicUrl = process.env.PUBLIC_BACKEND_URL;
      process.env.PUBLIC_BACKEND_URL = 'https://demo.example.com/';
      try {
        const infoRes = await request(app).get('/api/iot/mobile-info');
        assert.equal(infoRes.status, 200);
        assert.equal(infoRes.body.publicMobileUrl, 'https://demo.example.com/mobile.html');
        assert.equal(infoRes.body.isPublicConfigured, true);
      } finally {
        if (prevPublicUrl === undefined) delete process.env.PUBLIC_BACKEND_URL;
        else process.env.PUBLIC_BACKEND_URL = prevPublicUrl;
      }

      const badBump = await request(app)
        .post('/api/iot/simulate-bump')
        .send({ deviceId: 'OBU-ESP32-KOL-01', peakG: 99 });
      assert.equal(badBump.status, 400);

      const bumpRes = await request(app)
        .post('/api/iot/simulate-bump')
        .send({ deviceId: 'OBU-ESP32-KOL-01', peakG: 2.85, defectType: 'Deep Pothole' });
      assert.equal(bumpRes.status, 200);
      assert.equal(bumpRes.body.ok, true);
      assert.ok(bumpRes.body.report?.id);
      assert.ok(mockIo.emitted.some((e) => e.event === 'iot:bump' && e.data.source === 'simulator' && e.data.peakG === 2.85));

      mockIo.emitted.length = 0;
      const streamRes = await request(app)
        .post('/api/iot/ingest')
        .send({
          deviceId: 'MOB-LIVE-TEST1',
          source: 'mobile',
          streamOnly: true,
          magnitude: 3.1,
          accel: { x: 0.4, y: -0.2, z: 3.0 },
        });
      assert.equal(streamRes.status, 200);
      assert.equal(streamRes.body.reportId, null);
      assert.equal(streamRes.body.isImpactDetected, false);
      assert.ok(mockIo.emitted.some((e) => e.event === 'iot:telemetry' && e.data.deviceId === 'MOB-LIVE-TEST1' && e.data.source === 'mobile'));

      const badIngest = await request(app)
        .post('/api/iot/ingest')
        .send({ deviceId: 'MOB-LIVE-TEST1', accel: { x: 0, y: 0, z: 999 } });
      assert.equal(badIngest.status, 400);

      const refreshedList = await request(app).get('/api/iot/devices');
      const livePhone = refreshedList.body.devices.find((d) => d.id === 'MOB-LIVE-TEST1');
      assert.ok(livePhone, 'Connected smartphone should appear dynamically in IoT device fleet');
      assert.equal(livePhone.status, 'online');

      // Mobile detection endpoint also broadcasts iot:telemetry + iot:bump for the oscilloscope
      mockIo.emitted.length = 0;
      const mobileBump = await request(app)
        .post('/api/reports/mobile-detection')
        .send({
          deviceId: 'MOB-LIVE-TEST1',
          timestamp: new Date().toISOString(),
          location: { latitude: 22.529, longitude: 88.367, accuracy: 6 },
          detection: { class: 'pothole', confidence: 0.9, severityScore: 'CRITICAL' },
          telemetry: { accelZPeak: 2.95, imuImpactConfirmed: true },
        });
      assert.ok([200, 201].includes(mobileBump.status));
      const bumpEvt = mockIo.emitted.find((e) => e.event === 'iot:bump' && e.data.source === 'mobile');
      assert.ok(bumpEvt, 'Mobile detection should emit iot:bump');
      assert.equal(bumpEvt.data.peakG, 2.95);
      assert.equal(bumpEvt.data.priority, 'critical');
      assert.equal(bumpEvt.data.demoCoordinates, false);
      assert.ok(mockIo.emitted.some((e) => e.event === 'iot:telemetry' && e.data.source === 'mobile'));
    });
  });
});
