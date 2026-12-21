import { getRedisClient } from './redisClient.js';
import { distanceMeters } from './haversine.js';
import { slugify } from './geo.js';

/**
 * Spatial-Temporal Pothole Deduplication Index.
 *
 * Redis mode:
 *   - `GEOADD rg:geo:hazards:<localitySlug> lng lat reportId`
 *   - `GEOSEARCH rg:geo:hazards:<localitySlug> FROMLONLAT lng lat BYRADIUS <r> m ASC COUNT 5`
 *   - `ZADD rg:geo:ts:<localitySlug> timestampMs reportId`
 *
 * Memory fallback mode:
 *   - Bounded per-locality Map storing { reportId, lat, lng, lastSeenMs }
 *   - Exact Haversine radius check within DEDUPE_WINDOW_SEC (default 60s)
 *
 * When 15 dashcams hit the same pothole inside 15m and 60s, the caller
 * increments `confidenceCount` on the existing ticket instead of inserting
 * 15 duplicate database records.
 */

const memoryGeo = new Map(); // localitySlug -> Map(reportId -> { reportId, lat, lng, lastSeenMs })

export function getDedupeConfig() {
  return {
    radiusMeters: Number(process.env.DEDUPE_RADIUS_METERS || 15),
    windowMs: Number(process.env.DEDUPE_WINDOW_SEC || 60) * 1000,
  };
}

function geoKey(locality) {
  return `rg:geo:hazards:${slugify(locality)}`;
}

function tsKey(locality) {
  return `rg:geo:ts:${slugify(locality)}`;
}

export async function findNearbyHazard({ locality, lat, lng, nowMs = Date.now(), radiusMeters, windowMs }) {
  const cfg = getDedupeConfig();
  const radius = radiusMeters ?? cfg.radiusMeters;
  const windowDuration = windowMs ?? cfg.windowMs;
  const cutoff = nowMs - windowDuration;
  const redis = getRedisClient();

  if (redis) {
    try {
      const candidates = await redis.geosearch(
        geoKey(locality),
        'FROMLONLAT',
        lng,
        lat,
        'BYRADIUS',
        radius,
        'm',
        'ASC',
        'COUNT',
        10
      );
      if (Array.isArray(candidates) && candidates.length > 0) {
        for (const reportId of candidates) {
          const score = await redis.zscore(tsKey(locality), reportId);
          const lastSeen = score !== null ? Number(score) : 0;
          if (lastSeen >= cutoff && lastSeen <= nowMs + windowDuration) {
            return { reportId, store: 'redis', lastSeenMs: lastSeen };
          }
          // Prune expired spatial-temporal entries lazily
          await redis.zrem(tsKey(locality), reportId);
          await redis.zrem(geoKey(locality), reportId);
        }
      }
      return { reportId: null, store: 'redis', lastSeenMs: null };
    } catch {
      // Fall through to memory index
    }
  }

  const slug = slugify(locality);
  const bucket = memoryGeo.get(slug);
  if (!bucket) return { reportId: null, store: 'memory', lastSeenMs: null };

  let best = null;
  let bestDist = Infinity;
  for (const [id, entry] of bucket.entries()) {
    if (entry.lastSeenMs < cutoff) {
      bucket.delete(id);
      continue;
    }
    const dist = distanceMeters(lat, lng, entry.lat, entry.lng);
    if (dist <= radius && dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }

  return best
    ? { reportId: best.reportId, store: 'memory', lastSeenMs: best.lastSeenMs, distanceMeters: bestDist }
    : { reportId: null, store: 'memory', lastSeenMs: null };
}

export async function registerHazard({ locality, reportId, lat, lng, nowMs = Date.now() }) {
  const { windowMs } = getDedupeConfig();
  const ttlSec = Math.max(60, Math.ceil((windowMs * 2) / 1000));
  const redis = getRedisClient();

  if (redis) {
    try {
      await redis.geoadd(geoKey(locality), lng, lat, reportId);
      await redis.zadd(tsKey(locality), nowMs, reportId);
      await redis.expire(geoKey(locality), ttlSec);
      await redis.expire(tsKey(locality), ttlSec);
      return { store: 'redis' };
    } catch {
      // Fall through to memory index
    }
  }

  const slug = slugify(locality);
  if (!memoryGeo.has(slug)) memoryGeo.set(slug, new Map());
  memoryGeo.get(slug).set(reportId, { reportId, lat, lng, lastSeenMs: nowMs });
  return { store: 'memory' };
}

export async function removeHazard({ locality, reportId }) {
  const redis = getRedisClient();
  if (redis) {
    try {
      await redis.zrem(geoKey(locality), reportId);
      await redis.zrem(tsKey(locality), reportId);
    } catch {
      // Ignore Redis cleanup errors
    }
  }
  const bucket = memoryGeo.get(slugify(locality));
  if (bucket) bucket.delete(reportId);
}

export function resetGeoDedupeForTests() {
  memoryGeo.clear();
}
