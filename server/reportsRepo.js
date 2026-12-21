import { firestore } from './firebase.js';
import { reportsShardRef, reportsGroupRef, slugify } from './lib/geo.js';
import { filterReports } from './lib/filterReports.js';
import { nextPrefixedId } from './lib/counters.js';
import { severityForDamage, severityFromDetectionScore, scoreForSeverity, nextStatus, randomMapCoord, STATUS_LABELS } from './domain.js';
import { addActivity, addNotification } from './db.js';
import { annotateServedBy, annotateAllServedBy } from './lib/servedBy.js';
import { distanceMeters } from './lib/haversine.js';
import { resolveLocality } from './lib/knownLocalities.js';
import { findNearbyHazard, registerHazard, removeHazard, getDedupeConfig } from './lib/geoDedupe.js';
import { invalidateLocalityCache } from './lib/localityCache.js';

const SEVERITY_RANK = { minor: 0, moderate: 1, critical: 2 };

export class ConflictError extends Error {
  constructor(message, { code = 'VERSION_CONFLICT', currentVersion, currentStatus, assignedCrewId = null } = {}) {
    super(message);
    this.name = 'ConflictError';
    this.status = 409;
    this.code = code;
    this.currentVersion = currentVersion;
    this.currentStatus = currentStatus;
    this.assignedCrewId = assignedCrewId;
  }
}

function normalizeReport(data) {
  if (!data) return null;
  return {
    ...data,
    version: data.version ?? 1,
    confidenceCount: data.confidenceCount ?? 1,
    assignedCrewId: data.assignedCrewId ?? null,
    claimedAt: data.claimedAt ?? null,
  };
}

// GET /api/reports?search=&severity=&status=
export async function listReports({ search = '', severity = 'all', status = 'all', locality, city, state } = {}) {
  let query = reportsGroupRef(firestore);
  if (locality) query = query.where('localitySlug', '==', slugify(locality));
  else if (city) query = query.where('citySlug', '==', slugify(city));
  else if (state) query = query.where('stateSlug', '==', slugify(state));

  const snap = await query.orderBy('created', 'desc').get();
  const docs = snap.docs.map((d) => normalizeReport(d.data()));
  return filterReports(annotateAllServedBy(docs), { search, severity, status });
}

async function findReportDoc(id) {
  const snap = await reportsGroupRef(firestore).where('id', '==', id).limit(1).get();
  return snap.empty ? null : snap.docs[0];
}

export async function getReportById(id) {
  const doc = await findReportDoc(id);
  return doc ? annotateServedBy(normalizeReport(doc.data())) : null;
}

/**
 * Finds an active hazard within (DEDUPE_RADIUS_METERS, DEDUPE_WINDOW_SEC).
 * Checks the Redis GEO/temporal index first, falling back to a shard scan
 * with exact Haversine distance if the index does not yet contain the doc.
 */
async function findTemporalDuplicate({ shardRef, locality, lat, lng, now }) {
  const { radiusMeters, windowMs } = getDedupeConfig();
  const cutoff = now - windowMs;

  const indexed = await findNearbyHazard({ locality, lat, lng, nowMs: now, radiusMeters, windowMs });
  if (indexed.reportId) {
    const docSnap = await shardRef.doc(indexed.reportId).get();
    if (docSnap.exists) {
      const data = normalizeReport(docSnap.data());
      const lastSeen = data.lastUpdated ?? data.updatedAt ?? data.created ?? 0;
      if (data.status !== 'resolved' && lastSeen >= cutoff) {
        return { docRef: docSnap.ref, store: indexed.store };
      }
    }
    // Prune resolved, deleted, or expired IDs so dead entries never mask active hazards
    await removeHazard({ locality, reportId: indexed.reportId });
  }

  // Shard scan fallback (covers cold Redis or pre-existing docs inside the 60s window)
  const snap = await shardRef.get();
  const match = snap.docs.find((d) => {
    const data = d.data();
    if (typeof data.lat !== 'number' || typeof data.lng !== 'number') return false;
    if (data.status === 'resolved') return false;
    const lastSeen = data.lastUpdated ?? data.updatedAt ?? data.created ?? 0;
    if (lastSeen < cutoff) return false;
    return distanceMeters(lat, lng, data.lat, data.lng) <= radiusMeters;
  });

  return match ? { docRef: match.ref, store: 'shard-fallback' } : { docRef: null, store: indexed.store };
}

export async function createReport({
  location,
  damage,
  description = '',
  photoUrl = null,
  state,
  city,
  locality,
  lat,
  lng,
  sourceDeviceId,
  severity: severityOverride,
  cvDetection = null,
}) {
  const hasCoords = typeof lat === 'number' && !Number.isNaN(lat) && typeof lng === 'number' && !Number.isNaN(lng);
  const resolved = hasCoords && !locality ? resolveLocality(lat, lng) : { state, city, locality };
  const finalState = state || resolved.state || null;
  const finalCity = city || resolved.city || null;
  const finalLocality = locality || resolved.locality || null;

  const shardRef = reportsShardRef(firestore, { state: finalState, city: finalCity, locality: finalLocality });
  const severity = severityOverride || severityForDamage(damage);
  const score = scoreForSeverity(severity);
  const now = Date.now();

  // Spatial-temporal deduplication when GPS coordinates are attached
  if (hasCoords) {
    const { docRef: dupRef } = await findTemporalDuplicate({
      shardRef,
      locality: finalLocality,
      lat,
      lng,
      now,
    });

    if (dupRef) {
      const mergedReport = await firestore.runTransaction(async (tx) => {
        const snap = await tx.get(dupRef);
        if (!snap.exists) return null;
        const existing = normalizeReport(snap.data());
        const updates = {
          confidenceCount: existing.confidenceCount + 1,
          lastUpdated: now,
          updatedAt: now,
          version: existing.version + 1,
          lastSeenDeviceId: sourceDeviceId || existing.lastSeenDeviceId || null,
        };
        if (SEVERITY_RANK[severity] > SEVERITY_RANK[existing.severity]) {
          updates.severity = severity;
          updates.score = Math.max(existing.score, score);
        }
        tx.update(dupRef, updates);
        return annotateServedBy({ ...existing, ...updates });
      });

      if (mergedReport) {
        await registerHazard({ locality: finalLocality, reportId: mergedReport.id, lat, lng, nowMs: now });
        await invalidateLocalityCache({ locality: finalLocality, city: finalCity, state: finalState });
        return { merged: true, deduplicated: true, report: mergedReport };
      }
    }
  }

  const id = await nextPrefixedId('nextIdNum', 'RG', 1029);
  const { x, y } = randomMapCoord();

  const report = {
    id,
    location: location.trim(),
    damage: damage.trim(),
    severity,
    score,
    status: 'open',
    version: 1,
    confidenceCount: 1,
    assignedCrewId: null,
    claimedAt: null,
    updatedAt: now,
    lastUpdated: now,
    x, y,
    created: now,
    description: description.trim(),
    photoUrl,
    cvDetection,
    state: finalState,
    city: finalCity,
    locality: finalLocality,
    stateSlug: slugify(finalState),
    citySlug: slugify(finalCity),
    localitySlug: slugify(finalLocality),
    lat: hasCoords ? lat : null,
    lng: hasCoords ? lng : null,
    sourceDeviceId: sourceDeviceId || null,
  };

  await shardRef.doc(id).set(report);
  if (hasCoords) {
    await registerHazard({ locality: finalLocality, reportId: id, lat, lng, nowMs: now });
  }
  await invalidateLocalityCache({ locality: finalLocality, city: finalCity, state: finalState });

  const annotatedReport = annotateServedBy(report);

  const activityEntry = await addActivity({
    tone: severity === 'critical' ? 'red' : severity === 'moderate' ? 'blue' : 'green',
    icon: severity === 'critical' ? '!' : '⌁',
    text: `New ${severity} issue detected at **${report.location}**`,
    time: now,
  });

  let notification = null;
  if (severity === 'critical') {
    notification = await addNotification({
      tone: 'critical-alert',
      icon: '!',
      title: 'Critical issue detected',
      body: `${report.location} · AI confidence ${score}%`,
      time: now,
      read: false,
    });
  }

  return { merged: false, deduplicated: false, report: annotatedReport, activityEntry, notification };
}

/**
 * Atomic optimistic-locking status transition. Prevents two operators from
 * blindly overwriting each other's ticket state under concurrent writes.
 */
export async function advanceReportStatus(id, { expectedVersion, crewId } = {}) {
  const doc = await findReportDoc(id);
  if (!doc) return null;

  const now = Date.now();
  const txResult = await firestore.runTransaction(async (tx) => {
    const snap = await tx.get(doc.ref);
    if (!snap.exists) return null;

    const current = normalizeReport(snap.data());
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ConflictError(
        `Conflict: ticket #${id} is at version ${current.version}, expected ${expectedVersion}. Refresh and retry.`,
        {
          code: 'VERSION_CONFLICT',
          currentVersion: current.version,
          currentStatus: current.status,
          assignedCrewId: current.assignedCrewId,
        }
      );
    }

    const previousStatus = current.status;
    const newStatus = nextStatus(previousStatus);
    const updates = {
      status: newStatus,
      version: current.version + 1,
      updatedAt: now,
    };
    if (crewId && !current.assignedCrewId) {
      updates.assignedCrewId = crewId;
      updates.claimedAt = now;
    }

    tx.update(doc.ref, updates);
    return {
      updated: normalizeReport({ ...current, ...updates }),
      previousStatus,
    };
  });

  if (!txResult) return null;
  const { updated, previousStatus } = txResult;

  if (updated.status === 'resolved' && updated.locality) {
    await removeHazard({ locality: updated.locality, reportId: updated.id });
  }
  await invalidateLocalityCache({ locality: updated.locality, city: updated.city, state: updated.state });

  const resolvedNow = updated.status === 'resolved';
  const activityEntry = await addActivity(
    resolvedNow
      ? { tone: 'green', icon: '✓', text: `Issue resolved at **${updated.location}**`, time: now }
      : { tone: 'blue', icon: '⌁', text: `Report **#${updated.id}** moved to ${STATUS_LABELS[updated.status]} (v${updated.version})`, time: now }
  );

  return { report: annotateServedBy(updated), activityEntry, previousStatus };
}

/**
 * Atomic repair-crew ticket claim preventing double-dispatch.
 * Uses optimistic locking (version field) inside a serialized transaction so
 * when two municipal crews race to claim the same pothole ticket, exactly one
 * receives 200 OK and the other receives 409 Conflict.
 */
export async function claimReport(id, { crewId, expectedVersion } = {}) {
  const doc = await findReportDoc(id);
  if (!doc) return null;

  const trimmedCrew = String(crewId || '').trim();
  const now = Date.now();

  const updated = await firestore.runTransaction(async (tx) => {
    const snap = await tx.get(doc.ref);
    if (!snap.exists) return null;

    const current = normalizeReport(snap.data());
    if (current.status === 'resolved') {
      throw new ConflictError(`Ticket #${id} is already resolved.`, {
        code: 'ALREADY_RESOLVED',
        currentVersion: current.version,
        currentStatus: current.status,
        assignedCrewId: current.assignedCrewId,
      });
    }

    if (current.assignedCrewId && current.assignedCrewId !== trimmedCrew) {
      throw new ConflictError(
        `Double-dispatch prevented: ticket #${id} is already claimed by crew "${current.assignedCrewId}".`,
        {
          code: 'ALREADY_CLAIMED',
          currentVersion: current.version,
          currentStatus: current.status,
          assignedCrewId: current.assignedCrewId,
        }
      );
    }

    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ConflictError(
        `Conflict: ticket #${id} is at version ${current.version}, expected ${expectedVersion}.`,
        {
          code: 'VERSION_CONFLICT',
          currentVersion: current.version,
          currentStatus: current.status,
          assignedCrewId: current.assignedCrewId,
        }
      );
    }

    // Idempotent re-claim by the exact same crew
    if (current.assignedCrewId === trimmedCrew) {
      return current;
    }

    const updates = {
      assignedCrewId: trimmedCrew,
      claimedAt: now,
      status: current.status === 'open' ? 'assigned' : current.status,
      version: current.version + 1,
      updatedAt: now,
    };
    tx.update(doc.ref, updates);
    return normalizeReport({ ...current, ...updates });
  });

  if (!updated) return null;
  await invalidateLocalityCache({ locality: updated.locality, city: updated.city, state: updated.state });

  const activityEntry = await addActivity({
    tone: 'blue',
    icon: '⌁',
    text: `Crew **${trimmedCrew}** claimed ticket **#${updated.id}** at **${updated.location}** (v${updated.version})`,
    time: now,
  });

  return { report: annotateServedBy(updated), activityEntry };
}

export async function deleteReport(id) {
  const doc = await findReportDoc(id);
  if (!doc) return false;
  const data = doc.data();
  await doc.ref.delete();
  await removeHazard({ locality: data.locality, reportId: id });
  await invalidateLocalityCache({ locality: data.locality, city: data.city, state: data.state });
  return true;
}

/**
 * Idempotent replay handler used by regional nodes when reconciling missed
 * writes after a central failover event.
 */
export async function upsertReplayedReport(report) {
  if (!report?.id) {
    const err = new Error('Replay report payload must include id');
    err.status = 400;
    throw err;
  }
  const shardRef = reportsShardRef(firestore, {
    state: report.state,
    city: report.city,
    locality: report.locality,
  });
  const ref = shardRef.doc(report.id);

  const outcome = await firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) {
      const existing = normalizeReport(snap.data());
      if (existing.version >= (report.version ?? 1)) {
        return { replayed: false, skipped: true, report: existing };
      }
    }
    tx.set(ref, normalizeReport(report));
    return { replayed: true, skipped: false, report: normalizeReport(report) };
  });

  await invalidateLocalityCache({ locality: report.locality, city: report.city, state: report.state });
  return outcome;
}

/**
 * Edge/mobile dashcam ingestion with spatial-temporal deduplication:
 *   - Redis GEOADD/GEOSEARCH (radius = DEDUPE_RADIUS_METERS, window = DEDUPE_WINDOW_SEC)
 *   - If 15 dashcams hit the same pothole within 60s, increments confidenceCount
 *     atomically inside a transaction instead of creating 15 duplicate tickets.
 */
export async function createOrMergeMobileDetection({ deviceId, timestamp, location = {}, detection = {}, telemetry = {} }) {
  const lat = Number(location.latitude);
  const lng = Number(location.longitude);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    const err = new Error('location.latitude and location.longitude are required numbers');
    err.status = 400;
    throw err;
  }

  const { state, city, locality } = resolveLocality(lat, lng);
  const severity = severityFromDetectionScore(detection.severityScore);
  const score = Math.max(1, Math.min(99, Math.round((detection.confidence ?? 0.75) * 100)));
  const damage = detection.class ? detection.class.charAt(0).toUpperCase() + detection.class.slice(1) : 'Road Anomaly';
  const now = timestamp ? (Date.parse(timestamp) || Date.now()) : Date.now();
  const shardRef = reportsShardRef(firestore, { state, city, locality });

  const { docRef: matchRef, store: dedupeStore } = await findTemporalDuplicate({
    shardRef,
    locality,
    lat,
    lng,
    now,
  });

  if (matchRef) {
    const mergedReport = await firestore.runTransaction(async (tx) => {
      const snap = await tx.get(matchRef);
      if (!snap.exists) return null;
      const existing = normalizeReport(snap.data());
      const updates = {
        confidenceCount: existing.confidenceCount + 1,
        lastUpdated: now,
        updatedAt: now,
        version: existing.version + 1,
        lastAccelZPeak: telemetry.accelZPeak ?? existing.lastAccelZPeak ?? null,
        lastSeenDeviceId: deviceId || existing.lastSeenDeviceId || null,
      };
      if (SEVERITY_RANK[severity] > SEVERITY_RANK[existing.severity]) {
        updates.severity = severity;
        updates.score = Math.max(existing.score, score);
      }
      tx.update(matchRef, updates);
      return annotateServedBy({ ...existing, ...updates });
    });

    if (mergedReport) {
      await registerHazard({ locality, reportId: mergedReport.id, lat, lng, nowMs: now });
      await invalidateLocalityCache({ locality, city, state });
      return { merged: true, deduplicated: true, dedupeStore, report: mergedReport };
    }
  }

  const id = await nextPrefixedId('nextIdNum', 'RG', 1029);
  const { x, y } = randomMapCoord();
  const resolvedLabel = locality ? `${locality}, ${city}` : `${lat.toFixed(4)}, ${lng.toFixed(4)} (unassigned)`;

  const report = {
    id,
    location: resolvedLabel,
    damage,
    severity,
    score,
    status: 'open',
    version: 1,
    assignedCrewId: null,
    claimedAt: null,
    updatedAt: now,
    x, y,
    created: now,
    description: `Auto-detected by ${deviceId || 'mobile unit'} — IMU impact confirmed: ${telemetry.imuImpactConfirmed ? 'yes' : 'no'}`,
    photoUrl: null,
    state: state || null,
    city: city || null,
    locality: locality || null,
    stateSlug: slugify(state),
    citySlug: slugify(city),
    localitySlug: slugify(locality),
    lat, lng,
    sourceDeviceId: deviceId || null,
    confidenceCount: 1,
    lastUpdated: now,
    lastAccelZPeak: telemetry.accelZPeak ?? null,
    aiConfidence: detection.confidence ?? null,
  };

  await shardRef.doc(id).set(report);
  await registerHazard({ locality, reportId: id, lat, lng, nowMs: now });
  await invalidateLocalityCache({ locality, city, state });

  const annotatedReport = annotateServedBy(report);

  const activityEntry = await addActivity({
    tone: severity === 'critical' ? 'red' : severity === 'moderate' ? 'blue' : 'green',
    icon: severity === 'critical' ? '!' : '⌁',
    text: `New ${severity} issue auto-detected at **${report.location}**`,
    time: now,
  });

  let notification = null;
  if (severity === 'critical') {
    notification = await addNotification({
      tone: 'critical-alert',
      icon: '!',
      title: 'Critical issue detected (mobile unit)',
      body: `${report.location} · AI confidence ${score}%`,
      time: now,
      read: false,
    });
  }

  return { merged: false, deduplicated: false, dedupeStore, report: annotatedReport, activityEntry, notification };
}
