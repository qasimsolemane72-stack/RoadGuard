import { randomUUID } from 'node:crypto';
import { logger } from '../lib/logger.js';
import { httpRequestDuration } from '../lib/metrics.js';

/**
 * Generates or propagates `X-Request-ID`, binds a request-scoped pino child
 * logger (`req.log`), records Prometheus `http_request_duration_seconds`, and
 * emits a structured JSON completion line on response finish.
 */
export function requestContext(req, res, next) {
  const incoming = req.headers['x-request-id'];
  const requestId = typeof incoming === 'string' && incoming.trim()
    ? incoming.trim().slice(0, 128)
    : randomUUID();

  req.id = requestId;
  req.log = logger.child({ requestId });
  res.setHeader('X-Request-ID', requestId);

  const startNs = process.hrtime.bigint();

  res.on('finish', () => {
    const durationSec = Number(process.hrtime.bigint() - startNs) / 1e9;
    const route = req.route?.path
      ? `${req.baseUrl || ''}${req.route.path}`
      : req.path || 'unknown';

    if (route !== '/metrics') {
      httpRequestDuration.observe(
        { method: req.method, route, status_code: String(res.statusCode) },
        durationSec
      );
    }

    req.log.info(
      {
        method: req.method,
        path: req.originalUrl || req.url,
        route,
        status: res.statusCode,
        durationMs: Number((durationSec * 1000).toFixed(2)),
        failover: res.getHeader('X-Failover') === 'true',
      },
      'request completed'
    );
  });

  next();
}
