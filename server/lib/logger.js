import pino from 'pino';

/**
 * Structured JSON logger powered by pino.
 * Emits single-line JSON logs carrying `requestId`, `service`, and tier
 * metadata for log aggregation and end-to-end failover tracing.
 */
const isTest = process.env.NODE_ENV === 'test';
const level = process.env.LOG_LEVEL || (isTest ? 'silent' : 'info');

export const logger = pino({
  level,
  base: {
    service: process.env.SERVICE_NAME || 'roadguard-gateway',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: ['req.headers.authorization', 'password', '*.password'],
    censor: '[REDACTED]',
  },
});
