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
});
