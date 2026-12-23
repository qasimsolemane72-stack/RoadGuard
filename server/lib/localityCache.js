import { createHash } from 'node:crypto';
import { getRedisClient } from './redisClient.js';
import { slugify } from './geo.js';
import { redisCacheHitsTotal, redisCacheMissesTotal } from './metrics.js';

/**
 * Hot Locality Read Cache using O(1) versioned generation keys.
 *
 * Instead of running slow KEYS/SCAN operations on invalidation, every write
 * simply increments `rg:cache:gen:<localitySlug>` and `rg:cache:gen:global`.
 * Old entries naturally expire at TTL (default 30s).
 */

const memoryEntries = new Map(); // key -> { value, expiresAt }
const memoryGenerations = new Map(); // scope -> number
const metrics = { hits: 0, misses: 0, invalidations: 0 };

function defaultTtlSec() {
  return Math.max(1, Number(process.env.LOCALITY_CACHE_TTL_SEC || 30));
}

function hashFilters(filters = {}) {
  const normalized = {
    search: String(filters.search || '').trim().toLowerCase(),
    severity: String(filters.severity || 'all').toLowerCase(),
    status: String(filters.status || 'all').toLowerCase(),
  };
  return createHash('sha1').update(JSON.stringify(normalized)).digest('hex').slice(0, 12);
}

function normalizeScope({ locality, city, state } = {}) {
  if (locality) return `loc:${slugify(locality)}`;
  if (city) return `city:${slugify(city)}`;
  if (state) return `state:${slugify(state)}`;
  return 'global';
}

async function getGeneration(scope, redis) {
  if (redis) {
    try {
      const val = await redis.get(`rg:cache:gen:${scope}`);
      return Number(val || 0);
    } catch {
      // Fallback to memory generation
    }
  }
  return memoryGenerations.get(scope) || 0;
}

export function cacheScopeForQuery(query) {
  return normalizeScope(query);
}

export async function getCachedReports({ scope, filters }) {
  const redis = getRedisClient();
  const gen = await getGeneration(scope, redis);
  const key = `rg:cache:reports:${scope}:v${gen}:${hashFilters(filters)}`;

  if (redis) {
    try {
      const raw = await redis.get(key);
      if (raw !== null && raw !== undefined) {
        metrics.hits += 1;
        redisCacheHitsTotal.inc({ store: 'redis', scope });
        return { hit: true, store: 'redis', payload: JSON.parse(raw), key };
      }
      metrics.misses += 1;
      redisCacheMissesTotal.inc({ store: 'redis', scope });
      return { hit: false, store: 'redis', payload: null, key };
    } catch {
      // Fall through to memory cache
    }
  }

  const entry = memoryEntries.get(key);
  if (entry && entry.expiresAt > Date.now()) {
    metrics.hits += 1;
    redisCacheHitsTotal.inc({ store: 'memory', scope });
    return { hit: true, store: 'memory', payload: JSON.parse(entry.value), key };
  }
  if (entry) memoryEntries.delete(key);
  metrics.misses += 1;
  redisCacheMissesTotal.inc({ store: 'memory', scope });
  return { hit: false, store: 'memory', payload: null, key };
}

export async function setCachedReports({ key, payload, ttlSec = defaultTtlSec() }) {
  const serialized = JSON.stringify(payload);
  const redis = getRedisClient();

  if (redis) {
    try {
      await redis.set(key, serialized, 'EX', ttlSec);
      return { store: 'redis', ttlSec };
    } catch {
      // Fall through to memory cache
    }
  }

  if (memoryEntries.size > 500) {
    const now = Date.now();
    for (const [k, v] of memoryEntries.entries()) {
      if (v.expiresAt <= now) memoryEntries.delete(k);
    }
  }
  memoryEntries.set(key, { value: serialized, expiresAt: Date.now() + ttlSec * 1000 });
  return { store: 'memory', ttlSec };
}

export async function invalidateLocalityCache({ locality, city, state } = {}) {
  const scopes = new Set(['global']);
  if (locality) scopes.add(`loc:${slugify(locality)}`);
  if (city) scopes.add(`city:${slugify(city)}`);
  if (state) scopes.add(`state:${slugify(state)}`);

  const redis = getRedisClient();
  metrics.invalidations += 1;

  for (const scope of scopes) {
    if (redis) {
      try {
        await redis.incr(`rg:cache:gen:${scope}`);
        continue;
      } catch {
        // Fallback to memory bump
      }
    }
    memoryGenerations.set(scope, (memoryGenerations.get(scope) || 0) + 1);
  }
}

export function getCacheMetrics() {
  const total = metrics.hits + metrics.misses;
  return {
    hits: metrics.hits,
    misses: metrics.misses,
    invalidations: metrics.invalidations,
    hitRatePct: total === 0 ? 0 : Number(((metrics.hits / total) * 100).toFixed(1)),
    ttlSec: defaultTtlSec(),
    store: getRedisClient() ? 'redis' : 'memory-fallback',
  };
}

export function resetLocalityCacheForTests() {
  memoryEntries.clear();
  memoryGenerations.clear();
  metrics.hits = 0;
  metrics.misses = 0;
  metrics.invalidations = 0;
}
