import { createSlidingWindowLimiter } from '../lib/rateLimiter.js';

/**
 * Strict schema validation and Redis-backed distributed sliding-window
 * rate limiting for RoadGuard endpoints (with automatic in-memory fallback).
 */

// Distributed Sliding-Window Rate Limiter for public report submissions (60 req / 15m)
export const reportSubmitLimiter = createSlidingWindowLimiter({
  name: 'reports_submit',
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: { error: 'Too many reports submitted from this IP, please try again later.' },
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers['x-test-rate-limit'] !== '1',
});

// Distributed Sliding-Window Rate Limiter for mobile telemetry ingestion (120 req / 1m)
export const mobileIngestLimiter = createSlidingWindowLimiter({
  name: 'mobile_ingest',
  windowMs: 1 * 60 * 1000,
  max: 120,
  message: { error: 'Rate limit exceeded for telemetry ingestion.' },
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers['x-test-rate-limit'] !== '1',
});

// Higher-rate limiter for continuous live accelerometer waveform streaming (~6 req/s cap)
export const iotStreamLimiter = createSlidingWindowLimiter({
  name: 'iot_stream',
  windowMs: 1 * 60 * 1000,
  max: 360,
  message: { error: 'Rate limit exceeded for live IoT waveform stream.' },
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers['x-test-rate-limit'] !== '1',
});

// Distributed Sliding-Window Rate Limiter for auth login attempts (15 req / 15m)
export const authLimiter = createSlidingWindowLimiter({
  name: 'auth_login',
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: { error: 'Too many login attempts, please try again later.' },
  skip: (req) => process.env.NODE_ENV === 'test' && req.headers['x-test-rate-limit'] !== '1',
});

/**
 * Validate citizen report creation body.
 */
export function validateReportPayload(req, res, next) {
  const { location, damage, description, lat, lng, severity } = req.body || {};

  if (!location || typeof location !== 'string' || !location.trim()) {
    return res.status(400).json({ error: 'location is required and must be a non-empty string' });
  }
  if (location.trim().length > 200) {
    return res.status(400).json({ error: 'location exceeds maximum length of 200 characters' });
  }

  if (!damage || typeof damage !== 'string' || !damage.trim()) {
    return res.status(400).json({ error: 'damage is required and must be a non-empty string' });
  }
  if (damage.trim().length > 100) {
    return res.status(400).json({ error: 'damage exceeds maximum length of 100 characters' });
  }

  if (description !== undefined && typeof description === 'string' && description.length > 2000) {
    return res.status(400).json({ error: 'description exceeds maximum length of 2000 characters' });
  }

  if (severity !== undefined && !['minor', 'moderate', 'critical', 'all'].includes(severity)) {
    return res.status(400).json({ error: 'severity must be one of: minor, moderate, critical' });
  }

  if (lat !== undefined && lat !== '') {
    const latNum = Number(lat);
    if (Number.isNaN(latNum) || latNum < -90 || latNum > 90) {
      return res.status(400).json({ error: 'lat must be a valid latitude between -90 and 90' });
    }
  }

  if (lng !== undefined && lng !== '') {
    const lngNum = Number(lng);
    if (Number.isNaN(lngNum) || lngNum < -180 || lngNum > 180) {
      return res.status(400).json({ error: 'lng must be a valid longitude between -180 and 180' });
    }
  }

  next();
}

/**
 * Validate edge / mobile telemetry payload.
 */
export function validateMobileDetectionPayload(req, res, next) {
  const { location } = req.body || {};

  if (!location || typeof location !== 'object') {
    return res.status(400).json({ error: 'location object is required' });
  }

  const { latitude, longitude, accuracy } = location;
  if (typeof latitude !== 'number' || Number.isNaN(latitude) || latitude < -90 || latitude > 90) {
    return res.status(400).json({ error: 'location.latitude must be a number between -90 and 90' });
  }

  if (typeof longitude !== 'number' || Number.isNaN(longitude) || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'location.longitude must be a number between -180 and 180' });
  }

  if (accuracy !== undefined && (typeof accuracy !== 'number' || accuracy < 0)) {
    return res.status(400).json({ error: 'location.accuracy must be a non-negative number' });
  }

  next();
}

/**
 * Validate repair crew claim body.
 */
export function validateClaimPayload(req, res, next) {
  const { crewId, expectedVersion } = req.body || {};
  if (!crewId || typeof crewId !== 'string' || !crewId.trim()) {
    return res.status(400).json({ error: 'crewId is required and must be a non-empty string' });
  }
  if (crewId.trim().length > 64) {
    return res.status(400).json({ error: 'crewId exceeds maximum length of 64 characters' });
  }
  if (expectedVersion !== undefined && (!Number.isInteger(Number(expectedVersion)) || Number(expectedVersion) < 1)) {
    return res.status(400).json({ error: 'expectedVersion must be a positive integer' });
  }
  next();
}

/**
 * Validate ESP32 / SAE J2735-style OBU telemetry payload.
 */
export function validateObuTelemetryPayload(req, res, next) {
  const { vehicleId, lat, lng, zAxisPeakG, classification } = req.body || {};

  if (!vehicleId || typeof vehicleId !== 'string' || !vehicleId.trim()) {
    return res.status(400).json({ error: 'vehicleId is required and must be a non-empty string' });
  }
  if (vehicleId.trim().length > 64) {
    return res.status(400).json({ error: 'vehicleId exceeds maximum length of 64 characters' });
  }
  if (typeof lat !== 'number' || Number.isNaN(lat) || lat < -90 || lat > 90) {
    return res.status(400).json({ error: 'lat must be a valid number between -90 and 90' });
  }
  if (typeof lng !== 'number' || Number.isNaN(lng) || lng < -180 || lng > 180) {
    return res.status(400).json({ error: 'lng must be a valid number between -180 and 180' });
  }
  if (typeof zAxisPeakG !== 'number' || Number.isNaN(zAxisPeakG) || zAxisPeakG < 0 || zAxisPeakG > 30) {
    return res.status(400).json({ error: 'zAxisPeakG must be a valid number between 0 and 30' });
  }
  if (!['pothole', 'speed_breaker'].includes(classification)) {
    return res.status(400).json({ error: 'classification must be one of: pothole, speed_breaker' });
  }
  next();
}
