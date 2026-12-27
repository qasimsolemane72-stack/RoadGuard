/**
 * Real-road snapping, segment stitching, and Dijkstra detour routing
 * directly over OpenStreetMap Overpass highway geometries.
 */

const DRIVABLE_HIGHWAYS = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
  'motorway_link',
  'trunk_link',
  'primary_link',
  'secondary_link',
  'tertiary_link',
]);

const MAJOR_HIGHWAYS = new Set([
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
]);

const EARTH_M_PER_DEG_LAT = 111320;

function cosAt(lat) {
  return Math.max(0.15, Math.cos((lat * Math.PI) / 180));
}

function toLocalMeters(pt, refLat, refLng) {
  const cos = cosAt(refLat);
  return {
    x: (pt.lng - refLng) * EARTH_M_PER_DEG_LAT * cos,
    y: (pt.lat - refLat) * EARTH_M_PER_DEG_LAT,
  };
}

export function distMeters(a, b) {
  const m1 = toLocalMeters(a, a.lat, a.lng);
  const m2 = toLocalMeters(b, a.lat, a.lng);
  return Math.hypot(m2.x - m1.x, m2.y - m1.y);
}

export function polylineLengthMeters(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distMeters(points[i - 1], points[i]);
  }
  return total;
}

function nodeKey(pt) {
  return `${pt.lat.toFixed(5)},${pt.lng.toFixed(5)}`;
}

function edgeKey(k1, k2) {
  return k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
}

export function projectPointOntoPolyline(target, points) {
  if (!points || points.length < 2) {
    const fallback = points?.[0] || target;
    return { t: 0.5, closestPoint: fallback, distMeters: distMeters(target, fallback) };
  }

  const cumDist = [0];
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distMeters(points[i - 1], points[i]);
    cumDist.push(total);
  }
  if (total < 1e-3) {
    return { t: 0.5, closestPoint: points[0], distMeters: distMeters(target, points[0]) };
  }

  let bestDist = Infinity;
  let bestAlong = 0;
  let bestPt = points[0];

  const p = toLocalMeters(target, target.lat, target.lng);
  for (let i = 1; i < points.length; i++) {
    const a = toLocalMeters(points[i - 1], target.lat, target.lng);
    const b = toLocalMeters(points[i], target.lat, target.lng);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const alpha = lenSq < 1e-6 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
    const cx = a.x + dx * alpha;
    const cy = a.y + dy * alpha;
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d < bestDist) {
      bestDist = d;
      bestAlong = cumDist[i - 1] + Math.sqrt(lenSq) * alpha;
      bestPt = {
        lat: points[i - 1].lat + (points[i].lat - points[i - 1].lat) * alpha,
        lng: points[i - 1].lng + (points[i].lng - points[i - 1].lng) * alpha,
      };
    }
  }

  return { t: bestAlong / total, closestPoint: bestPt, distMeters: bestDist };
}

function unitDir(a, b) {
  const m = toLocalMeters(b, a.lat, a.lng);
  const len = Math.hypot(m.x, m.y);
  return len < 1e-4 ? null : { x: m.x / len, y: m.y / len };
}

function stitchConnectedRoad(seedRoad, allWays, maxLengthMeters = 900) {
  const used = new Set([seedRoad.id]);
  let path = seedRoad.points.map((p) => ({ lat: p.lat, lng: p.lng }));

  const extend = (fromEnd) => {
    for (let step = 0; step < 5; step++) {
      if (polylineLengthMeters(path) >= maxLengthMeters) break;
      const tip = fromEnd ? path[path.length - 1] : path[0];
      const prev = fromEnd ? path[path.length - 2] : path[1];
      const curDir = prev && tip ? unitDir(prev, tip) : null;

      let bestCandidate = null;
      let bestScore = -Infinity;

      for (const way of allWays) {
        if (used.has(way.id) || way.points.length < 2) continue;
        const wFirst = way.points[0];
        const wLast = way.points[way.points.length - 1];
        const dFirst = distMeters(tip, wFirst);
        const dLast = distMeters(tip, wLast);

        let orient = null;
        if (dFirst < 10) orient = way.points;
        else if (dLast < 10) orient = [...way.points].reverse();
        else continue;

        const nextDir = unitDir(orient[0], orient[1]);
        const alignment = curDir && nextDir ? curDir.x * nextDir.x + curDir.y * nextDir.y : 0.2;
        if (alignment < 0.2) continue;

        const score = alignment + (way.highway === seedRoad.highway ? 0.4 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = { way, orient };
        }
      }

      if (!bestCandidate) break;
      used.add(bestCandidate.way.id);
      const tail = bestCandidate.orient.slice(1).map((p) => ({ lat: p.lat, lng: p.lng }));
      if (fromEnd) {
        path = [...path, ...tail];
      } else {
        path = [...[...tail].reverse(), ...path];
      }
    }
  };

  extend(true);
  extend(false);
  return path;
}

function findShortestDetour(ways, startKey, endKey, blockedEdges) {
  const adj = new Map();
  const coords = new Map();

  const ensureNode = (k, pt) => {
    if (!adj.has(k)) adj.set(k, []);
    if (!coords.has(k)) coords.set(k, pt);
  };

  for (const way of ways) {
    const pts = way.points;
    for (let i = 1; i < pts.length; i++) {
      const k1 = nodeKey(pts[i - 1]);
      const k2 = nodeKey(pts[i]);
      if (k1 === k2) continue;
      if (blockedEdges.has(edgeKey(k1, k2))) continue;
      const w = distMeters(pts[i - 1], pts[i]);
      ensureNode(k1, pts[i - 1]);
      ensureNode(k2, pts[i]);
      adj.get(k1).push({ to: k2, w });
      adj.get(k2).push({ to: k1, w });
    }
  }

  if (!adj.has(startKey) || !adj.has(endKey)) return null;

  const dist = new Map([[startKey, 0]]);
  const prev = new Map();
  const visited = new Set();
  // Lightweight binary-heap-free priority queue (city tile graphs have ~300–1200 nodes, <3ms)
  const queue = [{ key: startKey, d: 0 }];

  while (queue.length > 0) {
    let minIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].d < queue[minIdx].d) minIdx = i;
    }
    const current = queue.splice(minIdx, 1)[0];
    if (visited.has(current.key)) continue;
    visited.add(current.key);
    if (current.key === endKey) break;

    for (const edge of adj.get(current.key) || []) {
      if (visited.has(edge.to)) continue;
      const nd = current.d + edge.w;
      if (nd < (dist.get(edge.to) ?? Infinity)) {
        dist.set(edge.to, nd);
        prev.set(edge.to, current.key);
        queue.push({ key: edge.to, d: nd });
      }
    }
  }

  if (!prev.has(endKey)) return null;
  const route = [];
  let cur = endKey;
  while (cur) {
    route.push(coords.get(cur));
    if (cur === startKey) break;
    cur = prev.get(cur);
  }
  route.reverse();
  return route.length >= 2 ? route : null;
}

function pickCurbSideRsu(points, hazardT) {
  const idx = Math.max(0, Math.min(points.length - 1, Math.floor(hazardT * (points.length - 1))));
  const pt = points[idx];
  const neighbor = points[Math.min(points.length - 1, idx + 1)] || points[Math.max(0, idx - 1)];
  const dir = neighbor && neighbor !== pt ? unitDir(pt, neighbor) : { x: 1, y: 0 };
  const perpX = dir ? -dir.y : 0;
  const perpY = dir ? dir.x : 1;
  const offsetM = 16;
  const cos = cosAt(pt.lat);
  return {
    lat: pt.lat + (perpY * offsetM) / EARTH_M_PER_DEG_LAT,
    lng: pt.lng + (perpX * offsetM) / (EARTH_M_PER_DEG_LAT * cos),
  };
}

/**
 * Snaps a live phone coordinate onto the nearest real OSM road, stitches
 * connected segments into an arterial corridor, projects the hazard onto the
 * road, and computes a real street-grid detour via Dijkstra's algorithm.
 */
export function snapRoadGraphAtPoint(center, rawRoads) {
  if (!Array.isArray(rawRoads) || rawRoads.length === 0) return null;

  const drivable = rawRoads.filter(
    (r) => r && Array.isArray(r.points) && r.points.length >= 2 && DRIVABLE_HIGHWAYS.has(r.highway)
  );
  if (drivable.length === 0) return null;

  let bestSeed = null;
  let bestScore = Infinity;
  let bestDist = Infinity;

  for (const road of drivable) {
    const proj = projectPointOntoPolyline(center, road.points);
    const len = polylineLengthMeters(road.points);
    const isMajor = MAJOR_HIGHWAYS.has(road.highway);
    const score = proj.distMeters + (isMajor ? 0 : 18) + (len < 90 ? 35 : 0);
    if (score < bestScore) {
      bestScore = score;
      bestSeed = road;
      bestDist = proj.distMeters;
    }
  }

  if (!bestSeed) return null;

  const mainRoad = stitchConnectedRoad(bestSeed, drivable, 900);
  if (mainRoad.length < 2) return null;

  const mainLen = polylineLengthMeters(mainRoad);
  const impactProj = projectPointOntoPolyline(center, mainRoad);
  const tHazard = Math.max(0.18, Math.min(0.82, impactProj.t));
  const halfSpan = Math.min(0.16, Math.max(0.08, 45 / Math.max(mainLen, 100)));
  const dStart = Math.max(0.08, tHazard - halfSpan);
  const dEnd = Math.min(0.92, tHazard + halfSpan);

  // Collect exact OSM edges inside the hazard stretch so Dijkstra routes around it
  const blockedEdges = new Set();
  const cum = [0];
  for (let i = 1; i < mainRoad.length; i++) {
    cum.push(cum[i - 1] + distMeters(mainRoad[i - 1], mainRoad[i]));
  }
  const safeTotal = Math.max(cum[cum.length - 1], 1);
  let hazardMidIdx = Math.floor(mainRoad.length / 2);
  let minMidDelta = Infinity;
  for (let i = 0; i < mainRoad.length; i++) {
    const ti = cum[i] / safeTotal;
    if (Math.abs(ti - tHazard) < minMidDelta) {
      minMidDelta = Math.abs(ti - tHazard);
      hazardMidIdx = i;
    }
  }
  for (let i = 1; i < mainRoad.length; i++) {
    const tMid = (cum[i - 1] + cum[i]) / 2 / safeTotal;
    if ((tMid >= dStart && tMid <= dEnd) || i === hazardMidIdx || i === hazardMidIdx + 1) {
      blockedEdges.add(edgeKey(nodeKey(mainRoad[i - 1]), nodeKey(mainRoad[i])));
    }
  }

  // Try routing from just before hazard to just after hazard, falling back to full road ends
  const candidatePairs = [
    [0, mainRoad.length - 1],
  ];
  const beforeIdx = mainRoad.findIndex((_, i) => cum[i] / safeTotal >= Math.max(0.05, dStart - 0.18));
  const afterIdx = [...mainRoad.keys()].reverse().find((i) => cum[i] / safeTotal <= Math.min(0.95, dEnd + 0.18));
  if (beforeIdx >= 0 && afterIdx !== undefined && beforeIdx < afterIdx) {
    candidatePairs.unshift([beforeIdx, afterIdx]);
  }

  let detourRoad = null;
  for (const [sIdx, eIdx] of candidatePairs) {
    const sKey = nodeKey(mainRoad[sIdx]);
    const eKey = nodeKey(mainRoad[eIdx]);
    if (sKey === eKey) continue;
    const candidate = findShortestDetour(drivable, sKey, eKey, blockedEdges);
    if (candidate && candidate.length >= 2) {
      const candidateLen = polylineLengthMeters(candidate);
      if (candidateLen <= Math.max(mainLen * 3.5, 1600)) {
        detourRoad = candidate;
        break;
      }
    }
  }

  return {
    mainRoad,
    detourRoad,
    defectRange: [dStart, dEnd],
    hazard: impactProj.closestPoint,
    rsu: pickCurbSideRsu(mainRoad, Math.max(0.05, dStart - 0.08)),
    snappedDistMeters: Number(bestDist.toFixed(1)),
    detourSource: detourRoad ? 'osm-graph-dijkstra' : 'none',
    roadName: bestSeed.name || null,
  };
}
