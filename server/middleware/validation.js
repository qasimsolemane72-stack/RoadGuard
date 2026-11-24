import rateLimit from 'express-rate-limit';

/**
 * Strict schema validation and rate limiting for RoadGuard endpoints.
 */

// Rate Limiter for public report submissions (anti-spam / abuse prevention)
export const reportSubmitLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'test' ? 10000 : 60,
  message: { error: 'Too many reports submitted from this IP, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

// Rate Limiter for mobile telemetry ingestion
export const mobileIngestLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: process.env.NODE_ENV === 'test' ? 10000 : 120,
  message: { error: 'Rate limit exceeded for telemetry ingestion.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
});

// Rate Limiter for auth login attempts
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'test' ? 10000 : 15,
  message: { error: 'Too many login attempts, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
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
