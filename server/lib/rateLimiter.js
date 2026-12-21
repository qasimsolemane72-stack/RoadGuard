import { randomBytes } from 'node:crypto';
import { getRedisClient } from './redisClient.js';

/**
 * Distributed Sliding-Window Log Rate Limiter.
 *
 * Uses an atomic Redis Lua script over a Sorted Set (ZSET):
 *   1. ZREMRANGEBYSCORE key -inf (now - windowMs)
 *   2. count = ZCARD key
 *   3. If count < max -> ZADD key now member && PEXPIRE key windowMs -> allow
 *   4. Else reject with exact oldest-entry Retry-After calculation
 *
 * Eliminates both:
 *   - Multi-replica inconsistency of process-local RAM limiters
 *   - Fixed-window boundary bursts (2x limit across window reset)
 *
 * Gracefully falls back to an equivalent in-memory sliding-window log if Redis
 * is not configured or temporarily unreachable.
 */
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local current = redis.call('ZCARD', key)

if current >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local resetMs = window
  if oldest and #oldest >= 2 then
    resetMs = math.max(0, (tonumber(oldest[2]) + window) - now)
  end
  return {0, 0, resetMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
local remaining = math.max(0, limit - (current + 1))
return {1, remaining, window}
`;

const memoryWindows = new Map();
let sweepCounter = 0;

function pruneMemory(now, maxWindowMs) {
  sweepCounter += 1;
  if (sweepCounter % 200 !== 0 && memoryWindows.size < 2000) return;
  for (const [k, entries] of memoryWindows.entries()) {
    const cutoff = now - maxWindowMs;
    const filtered = entries.filter((ts) => ts > cutoff);
    if (filtered.length === 0) memoryWindows.delete(k);
    else memoryWindows.set(k, filtered);
  }
}

function checkMemoryWindow(key, now, windowMs, max) {
  pruneMemory(now, windowMs);
  const cutoff = now - windowMs;
  const entries = (memoryWindows.get(key) || []).filter((ts) => ts > cutoff);

  if (entries.length >= max) {
    memoryWindows.set(key, entries);
    const oldest = entries[0] ?? now;
    return { allowed: false, remaining: 0, resetMs: Math.max(0, oldest + windowMs - now), store: 'memory' };
  }

  entries.push(now);
  memoryWindows.set(key, entries);
  return { allowed: true, remaining: Math.max(0, max - entries.length), resetMs: windowMs, store: 'memory' };
}

export async function consumeRateLimit({ name, clientKey, windowMs, max, now = Date.now() }) {
  const key = `rg:rl:${name}:${clientKey}`;
  const redis = getRedisClient();

  if (redis) {
    try {
      const member = `${now}-${randomBytes(4).toString('hex')}`;
      const res = await redis.eval(SLIDING_WINDOW_LUA, 1, key, now, windowMs, max, member);
      const [allowedFlag, remaining, resetMs] = res.map(Number);
      return {
        allowed: allowedFlag === 1,
        remaining: Math.max(0, remaining),
        resetMs: Math.max(0, resetMs),
        store: 'redis',
      };
    } catch {
      // Fail-open to local sliding-window limiter so transient Redis blips don't cause 500s
    }
  }

  return checkMemoryWindow(key, now, windowMs, max);
}

export function createSlidingWindowLimiter({
  name,
  windowMs,
  max,
  message = { error: 'Too many requests, please try again later.' },
  skip = () => false,
  keyGenerator = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
}) {
  return async function slidingWindowMiddleware(req, res, next) {
    try {
      if (skip(req)) return next();

      const clientKey = keyGenerator(req);
      const result = await consumeRateLimit({ name, clientKey, windowMs, max });
      const resetSec = Math.max(1, Math.ceil(result.resetMs / 1000));

      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader('RateLimit-Remaining', String(result.remaining));
      res.setHeader('RateLimit-Reset', String(resetSec));
      res.setHeader('X-RateLimit-Store', result.store);

      if (!result.allowed) {
        res.setHeader('Retry-After', String(resetSec));
        return res.status(429).json(message);
      }

      return next();
    } catch {
      return next();
    }
  };
}

export function resetMemoryRateLimitsForTests() {
  memoryWindows.clear();
  sweepCounter = 0;
}
