import { getRedisClient } from './redisClient.js';

/**
 * Idempotency-Key store for mutating endpoints (POST /reports,
 * POST /reports/mobile-detection, POST /reports/:id/claim).
 *
 * Ensures network retries from dashcams or dispatch dashboards replay the
 * original HTTP status + JSON body instead of creating duplicate tickets or
 * double-incrementing confidence counters.
 */
const memoryStore = new Map(); // key -> { status, body, expiresAt }
const DEFAULT_TTL_SEC = Number(process.env.IDEMPOTENCY_TTL_SEC || 24 * 60 * 60);

function fullKey(scope, idempotencyKey) {
  return `rg:idem:${scope}:${String(idempotencyKey).trim()}`;
}

export async function getIdempotentResponse(scope, idempotencyKey) {
  if (!idempotencyKey) return null;
  const key = fullKey(scope, idempotencyKey);
  const redis = getRedisClient();

  if (redis) {
    try {
      const raw = await redis.get(key);
      if (raw) return { ...JSON.parse(raw), store: 'redis' };
      return null;
    } catch {
      // Fall through to memory
    }
  }

  const entry = memoryStore.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  return { status: entry.status, body: entry.body, store: 'memory' };
}

export async function saveIdempotentResponse(scope, idempotencyKey, status, body, ttlSec = DEFAULT_TTL_SEC) {
  if (!idempotencyKey) return;
  const key = fullKey(scope, idempotencyKey);
  const payload = { status, body };
  const redis = getRedisClient();

  if (redis) {
    try {
      await redis.set(key, JSON.stringify(payload), 'EX', ttlSec);
      return;
    } catch {
      // Fall through to memory
    }
  }

  if (memoryStore.size > 2000) {
    const now = Date.now();
    for (const [k, v] of memoryStore.entries()) {
      if (v.expiresAt <= now) memoryStore.delete(k);
    }
  }
  memoryStore.set(key, { status, body, expiresAt: Date.now() + ttlSec * 1000 });
}

export function resetIdempotencyForTests() {
  memoryStore.clear();
}
