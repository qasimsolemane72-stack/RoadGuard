import { Router } from 'express';
import { NODE_REGISTRY, localityNodeFor } from '../nodeRegistry.js';
import { requireAuth } from '../middleware/auth.js';
import { getRedisStatus } from '../lib/redisClient.js';
import { getCacheMetrics } from '../lib/localityCache.js';
import { getDedupeConfig } from '../lib/geoDedupe.js';
import {
  getReconciliationSummary,
  getPendingEventsForLocality,
  markEventsReplayed,
} from '../lib/reconciliationLog.js';

const router = Router();

const TIER_LEVEL = { localities: 'locality', cities: 'city', states: 'state' };

async function pingNode(url, requestId) {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${url}/health`, {
      signal: controller.signal,
      headers: requestId ? { 'X-Request-ID': requestId } : {},
    });
    clearTimeout(timeout);
    if (!res.ok) return { url, status: 'down' };
    const data = await res.json();
    return { url, status: 'up', requestCount: data.requestCount ?? 0 };
  } catch {
    return { url, status: 'down' };
  }
}

// GET /api/topology — live node health + Redis, cache, dedupe, and failover reconciliation status
router.get('/', async (req, res) => {
  const tiers = ['localities', 'cities', 'states'];
  const result = {};

  for (const tier of tiers) {
    const entries = Object.entries(NODE_REGISTRY[tier]);
    result[tier] = await Promise.all(
      entries.map(async ([slug, url]) => ({ slug, level: TIER_LEVEL[tier], ...(await pingNode(url, req.id)) }))
    );
  }

  const dedupe = getDedupeConfig();
  result.infrastructure = {
    redis: getRedisStatus(),
    cache: getCacheMetrics(),
    dedupe: {
      radiusMeters: dedupe.radiusMeters,
      windowSec: Math.round(dedupe.windowMs / 1000),
    },
  };
  result.reconciliation = getReconciliationSummary();

  res.json(result);
});

// POST /api/topology/reconcile/:localitySlug — replays pending failover writes once node recovers
router.post('/reconcile/:localitySlug', requireAuth, async (req, res) => {
  const { localitySlug } = req.params;
  const targetNode = localityNodeFor(localitySlug);
  if (!targetNode) {
    return res.status(404).json({ error: `No dedicated locality node registered for "${localitySlug}".` });
  }

  const pending = getPendingEventsForLocality(localitySlug);
  if (pending.length === 0) {
    return res.json({ localitySlug, replayed: 0, remaining: 0, targetNode });
  }

  const replayedIds = [];
  const failures = [];

  for (const evt of pending) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2000);
      const resp = await fetch(`${targetNode}/reports/replay`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(req.id ? { 'X-Request-ID': req.id } : {}),
        },
        body: JSON.stringify({ eventId: evt.id, report: evt.payload }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (resp.ok) replayedIds.push(evt.id);
      else failures.push({ eventId: evt.id, status: resp.status });
    } catch (err) {
      failures.push({ eventId: evt.id, error: err.message });
      break;
    }
  }

  const replayedCount = markEventsReplayed(replayedIds);
  res.json({
    localitySlug,
    targetNode,
    replayed: replayedCount,
    remaining: pending.length - replayedCount,
    failures,
  });
});

export default router;
