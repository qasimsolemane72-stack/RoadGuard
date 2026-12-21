import { nanoid } from 'nanoid';
import { slugify } from './geo.js';

/**
 * Post-Failover Outbox & Reconciliation Log.
 *
 * When a dedicated regional locality node is unreachable during a write, the
 * gateway fails over to Firestore (single source of truth) and appends an
 * idempotent outbox record here. Once the regional node recovers, calling
 * POST /api/topology/reconcile/:localitySlug replays missed events to the
 * node's POST /reports/replay endpoint and marks them replayed.
 *
 * Keeps a bounded in-memory tail for fast topology inspection alongside
 * Firestore durability (every write is already persisted to the primary shard).
 */

const MAX_EVENTS = 250;
const events = [];

export function recordFailoverEvent({
  eventType,
  targetNode,
  locality,
  reportId,
  version = 1,
  failoverLatencyMs = 0,
  reason = 'node_unreachable',
  payload = null,
}) {
  const entry = {
    id: `REC-${nanoid(8)}`,
    eventType,
    targetNode,
    locality: locality || null,
    localitySlug: slugify(locality),
    reportId,
    version,
    failoverLatencyMs: Number(failoverLatencyMs.toFixed(2)),
    reason,
    payload,
    status: 'pending_replay',
    createdAt: Date.now(),
    replayedAt: null,
  };

  events.unshift(entry);
  if (events.length > MAX_EVENTS) events.pop();
  return entry;
}

export function getPendingEventsForLocality(localitySlug) {
  const slug = slugify(localitySlug);
  return events.filter((e) => e.localitySlug === slug && e.status === 'pending_replay');
}

export function markEventsReplayed(eventIds) {
  const idSet = new Set(eventIds);
  const now = Date.now();
  let count = 0;
  for (const e of events) {
    if (idSet.has(e.id) && e.status === 'pending_replay') {
      e.status = 'replayed';
      e.replayedAt = now;
      count += 1;
    }
  }
  return count;
}

export function getReconciliationSummary() {
  const pendingByLocality = {};
  let totalPending = 0;
  let totalReplayed = 0;

  for (const e of events) {
    if (e.status === 'pending_replay') {
      totalPending += 1;
      pendingByLocality[e.localitySlug] = (pendingByLocality[e.localitySlug] || 0) + 1;
    } else if (e.status === 'replayed') {
      totalReplayed += 1;
    }
  }

  return {
    totalPending,
    totalReplayed,
    pendingByLocality,
    recentEvents: events.slice(0, 15).map(({ payload: _omit, ...rest }) => rest),
  };
}

export function resetReconciliationLogForTests() {
  events.length = 0;
}
