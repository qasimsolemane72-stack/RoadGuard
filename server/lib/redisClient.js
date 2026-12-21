import Redis from 'ioredis';

/**
 * Shared Redis client with graceful degradation to in-memory mode when
 * REDIS_URL is not configured or Redis is temporarily unreachable.
 *
 * Production multi-replica deployments set REDIS_URL (e.g. via Railway Redis
 * or docker-compose redis:7-alpine) so rate limiting, locality read caching,
 * geohash deduplication, and idempotency keys remain consistent across nodes.
 */

let client = null;
let ready = false;
let warned = false;
let testOverride = undefined;
let lastError = null;

function logFallbackOnce(reason) {
  if (warned || process.env.NODE_ENV === 'test') return;
  warned = true;
  console.warn(`[Redis] ${reason} — operating in in-memory fallback mode.`);
}

export function getRedisClient() {
  if (testOverride !== undefined) return testOverride;

  const url = process.env.REDIS_URL;
  if (!url) {
    ready = false;
    return null;
  }

  if (!client) {
    client = new Redis(url, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      retryStrategy: (times) => (times > 5 ? 30000 : Math.min(times * 500, 5000)),
    });

    client.on('ready', () => {
      ready = true;
      lastError = null;
      if (process.env.NODE_ENV !== 'test') {
        console.log('[Redis] Connected and ready.');
      }
    });

    client.on('error', (err) => {
      ready = false;
      lastError = err.message;
      logFallbackOnce(`Unavailable (${err.message})`);
    });

    client.on('end', () => {
      ready = false;
    });

    client.connect().catch((err) => {
      ready = false;
      lastError = err.message;
      logFallbackOnce(`Initial connection failed (${err.message})`);
    });
  }

  return ready ? client : null;
}

export function isRedisReady() {
  if (testOverride !== undefined) return Boolean(testOverride);
  return ready && Boolean(client);
}

export function getRedisStatus() {
  const configured = Boolean(process.env.REDIS_URL) || testOverride !== undefined;
  const active = isRedisReady();
  return {
    configured,
    connected: active,
    mode: active ? 'redis' : 'memory-fallback',
    lastError: active ? null : lastError,
  };
}

export function setRedisClientForTests(fakeClient) {
  testOverride = fakeClient;
  ready = Boolean(fakeClient);
}

export async function closeRedis() {
  testOverride = undefined;
  ready = false;
  if (client) {
    const c = client;
    client = null;
    await c.quit().catch(() => c.disconnect());
  }
}
