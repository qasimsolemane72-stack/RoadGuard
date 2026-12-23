import client from 'prom-client';

/**
 * Prometheus metrics registry exposed at GET /metrics.
 *
 * Tracks the exact core systems metrics:
 *   - http_request_duration_seconds (Histogram)
 *   - redis_cache_hits_total (Counter)
 *   - redis_cache_misses_total (Counter)
 *   - optimistic_lock_conflicts_total (Counter)
 *   - failover_events_total (Counter)
 *   - obu_telemetry_events_total (Counter)
 */

export const registry = new client.Registry();
registry.setDefaultLabels({ service: process.env.SERVICE_NAME || 'roadguard-gateway' });

client.collectDefaultMetrics({ register: registry });

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency distribution in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const redisCacheHitsTotal = new client.Counter({
  name: 'redis_cache_hits_total',
  help: 'Total hot locality read cache hits',
  labelNames: ['store', 'scope'],
  registers: [registry],
});

export const redisCacheMissesTotal = new client.Counter({
  name: 'redis_cache_misses_total',
  help: 'Total hot locality read cache misses',
  labelNames: ['store', 'scope'],
  registers: [registry],
});

export const optimisticLockConflictsTotal = new client.Counter({
  name: 'optimistic_lock_conflicts_total',
  help: 'Total HTTP 409 Conflict responses preventing double-dispatch or stale overwrites',
  labelNames: ['code', 'endpoint'],
  registers: [registry],
});

export const failoverEventsTotal = new client.Counter({
  name: 'failover_events_total',
  help: 'Total regional-node failover events routed to central Firestore fallback',
  labelNames: ['target_node', 'operation', 'reason'],
  registers: [registry],
});

export const obuTelemetryEventsTotal = new client.Counter({
  name: 'obu_telemetry_events_total',
  help: 'Total ESP32/SAE J2735-style OBU telemetry packets ingested',
  labelNames: ['classification', 'promoted'],
  registers: [registry],
});

export async function renderMetrics() {
  return registry.metrics();
}

export function metricsContentType() {
  return registry.contentType;
}
