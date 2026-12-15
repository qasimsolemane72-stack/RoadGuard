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
});
