import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CORRIDORS } from '../data/corridors';
import { snapRoadGraphAtPoint } from '../utils/roadGraph';

function latLngToWorldPixel(lat, lng, zoom) {
  const scale = 256 * Math.pow(2, zoom);
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const x = ((lng + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return { x, y };
}

function latLngToTile(lat, lng, zoom) {
  const n = Math.pow(2, zoom);
  const x = Math.floor(((lng + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return { x, y };
}

function tileToLatLng(tx, ty, zoom) {
  const n = Math.pow(2, zoom);
  const lng = (tx / n) * 360 - 180;
  const latRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n)));
  const lat = (latRad * 180) / Math.PI;
  return { lat, lng };
}

/**
 * Exact piecewise-linear path sampler (never overshoots 90-degree street turns!)
 * so vehicles and defective road segments remain 100% locked onto real Google Maps roads.
 */
class RoadPolyline {
  constructor(vectors) {
    this.points = vectors;
    this.cumDist = [0];
    let total = 0;
    for (let i = 1; i < vectors.length; i++) {
      total += vectors[i].distanceTo(vectors[i - 1]);
      this.cumDist.push(total);
    }
    this.totalLength = Math.max(total, 0.0001);
  }

  getPointAt(t) {
    const clamped = Math.max(0, Math.min(1, t));
    const target = clamped * this.totalLength;
    for (let i = 1; i < this.cumDist.length; i++) {
      if (target <= this.cumDist[i] || i === this.cumDist.length - 1) {
        const segLen = Math.max(this.cumDist[i] - this.cumDist[i - 1], 0.00001);
        const alpha = (target - this.cumDist[i - 1]) / segLen;
        return new THREE.Vector3().lerpVectors(this.points[i - 1], this.points[i], alpha);
      }
    }
    return this.points[0].clone();
  }

  getTangentAt(t) {
    const clamped = Math.max(0, Math.min(1, t));
    const target = clamped * this.totalLength;
    for (let i = 1; i < this.cumDist.length; i++) {
      if (target <= this.cumDist[i] || i === this.cumDist.length - 1) {
        return new THREE.Vector3().subVectors(this.points[i], this.points[i - 1]).normalize();
      }
    }
    return new THREE.Vector3(1, 0, 0);
  }

  slice(tStart, tEnd, steps = 28) {
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const t = tStart + (tEnd - tStart) * (i / steps);
      pts.push(this.getPointAt(t));
    }
    return pts;
  }
}

/**
 * Builds a flat 3D holographic ribbon + optional glowing side rails directly along real road points.
 */
function buildRoadRibbonGeometry(points, width, yOffset) {
  if (points.length < 2) return null;
  const positions = [];
  const indices = [];

  for (let i = 0; i < points.length; i++) {
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(points.length - 1, i + 1)];
    const dir = new THREE.Vector3().subVectors(next, prev);
    dir.y = 0;
    if (dir.lengthSq() < 1e-8) dir.set(1, 0, 0);
    dir.normalize();
    const perp = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(width / 2);

    const p = points[i];
    positions.push(p.x + perp.x, yOffset, p.z + perp.z);
    positions.push(p.x - perp.x, yOffset, p.z - perp.z);

    if (i < points.length - 1) {
      const base = i * 2;
      indices.push(base, base + 1, base + 2);
      indices.push(base + 1, base + 3, base + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds glowing vertical holographic lane walls along both edges of a real road.
 */
function buildHolographicWallsGeometry(points, width, baseY, wallHeight) {
  if (points.length < 2) return null;
  const positions = [];
  const indices = [];
  let vertOffset = 0;

  for (const side of [-1, 1]) {
    for (let i = 0; i < points.length; i++) {
      const prev = points[Math.max(0, i - 1)];
      const next = points[Math.min(points.length - 1, i + 1)];
      const dir = new THREE.Vector3().subVectors(next, prev);
      dir.y = 0;
      if (dir.lengthSq() < 1e-8) dir.set(1, 0, 0);
      dir.normalize();
      const perp = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar((width / 2) * side);
      const p = points[i];
      positions.push(p.x + perp.x, baseY, p.z + perp.z);
      positions.push(p.x + perp.x, baseY + wallHeight, p.z + perp.z);

      if (i < points.length - 1) {
        const b = vertOffset + i * 2;
        indices.push(b, b + 1, b + 2);
        indices.push(b + 1, b + 3, b + 2);
      }
    }
    vertOffset += points.length * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  return geo;
}

let googleSessionCache = { key: '', mapType: '', session: '', expiry: 0 };

async function getOfficialGoogleTileSession(apiKey, mapStyle) {
  const mapType = mapStyle === 'hybrid' ? 'satellite' : 'roadmap';
  const now = Date.now();
  if (
    googleSessionCache.key === apiKey &&
    googleSessionCache.mapType === mapType &&
    googleSessionCache.session &&
    googleSessionCache.expiry > now + 60_000
  ) {
    return googleSessionCache.session;
  }
  const resp = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mapType,
      language: 'en-US',
      region: 'IN',
      ...(mapStyle === 'hybrid' ? { layerTypes: ['layerRoadmap'] } : {}),
    }),
  });
  if (!resp.ok) throw new Error('Official Google Map Tiles session failed');
  const data = await resp.json();
  googleSessionCache = {
    key: apiKey,
    mapType,
    session: data.session,
    expiry: Number(data.expiry || 0) * 1000,
  };
  return data.session;
}

function getCompliantTileUrl({ tx, ty, zoom, mapStyle, googleSession, googleApiKey }) {
  if (googleSession && googleApiKey) {
    return `https://tile.googleapis.com/v1/2dtiles/${zoom}/${tx}/${ty}?session=${encodeURIComponent(googleSession)}&key=${encodeURIComponent(googleApiKey)}`;
  }
  // Esri ArcGIS Web Mercator tiles use {z}/{y}/{x} order, zero API key, CORS *, and ToS-safe with attribution.
  // (CartoDB now serves "API KEY REQUIRED" watermark tiles without a key, so Esri Dark Gray Canvas is default.)
  if (mapStyle === 'hybrid') {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${ty}/${tx}`;
  }
  if (mapStyle === 'roadmap') {
    return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${zoom}/${ty}/${tx}`;
  }
  return `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${zoom}/${ty}/${tx}`;
}

async function buildBaseMapTexture(center, zoom, mapStyle) {
  const gridRadius = 2; // 5x5 tiles = 1280x1280px
  const tileSize = 256;
  const gridCount = gridRadius * 2 + 1;
  const canvas = document.createElement('canvas');
  canvas.width = gridCount * tileSize;
  canvas.height = gridCount * tileSize;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#030d18';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const googleApiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  let googleSession = '';
  if (googleApiKey) {
    try {
      googleSession = await getOfficialGoogleTileSession(googleApiKey, mapStyle);
    } catch {
      googleSession = '';
    }
  }

  const providerLabel = googleSession
    ? 'GOOGLE TILES API'
    : mapStyle === 'hybrid'
      ? 'ESRI SATELLITE'
      : mapStyle === 'roadmap'
        ? 'ESRI STREETS'
        : 'ESRI DARK CANVAS';
  const attribution = googleSession
    ? '© Google · © OpenStreetMap contributors'
    : '© Esri · © OpenStreetMap contributors';

  const centerTile = latLngToTile(center.lat, center.lng, zoom);

  const tilePromises = [];
  for (let dy = -gridRadius; dy <= gridRadius; dy++) {
    for (let dx = -gridRadius; dx <= gridRadius; dx++) {
      const tx = centerTile.x + dx;
      const ty = centerTile.y + dy;
      const px = (dx + gridRadius) * tileSize;
      const py = (dy + gridRadius) * tileSize;
      const url = getCompliantTileUrl({ tx, ty, zoom, mapStyle, googleSession, googleApiKey });

      tilePromises.push(
        new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            ctx.save();
            if (googleSession && mapStyle === 'hologram') {
              ctx.filter = 'invert(92%) hue-rotate(175deg) brightness(0.88) contrast(1.38) saturate(1.55)';
            } else if (mapStyle === 'hybrid') {
              ctx.filter = 'brightness(0.82) contrast(1.12) saturate(0.95)';
            } else if (mapStyle === 'hologram') {
              ctx.filter = 'brightness(0.76) contrast(1.38) hue-rotate(185deg) saturate(1.4)';
            }
            ctx.drawImage(img, px, py, tileSize, tileSize);
            ctx.restore();

            if (mapStyle === 'hologram') {
              ctx.fillStyle = 'rgba(0, 210, 255, 0.05)';
              ctx.fillRect(px, py, tileSize, tileSize);
            }
            resolve(true);
          };
          img.onerror = () => {
            ctx.strokeStyle = 'rgba(0, 240, 255, 0.14)';
            ctx.strokeRect(px, py, tileSize, tileSize);
            resolve(false);
          };
          img.src = url;
        })
      );
    }
  }

  await Promise.all(tilePromises);

  // Subtle holographic coordinate grid over the base map
  ctx.strokeStyle = mapStyle === 'hologram' ? 'rgba(0, 240, 255, 0.09)' : 'rgba(0, 240, 255, 0.05)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= canvas.width; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, canvas.height);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(canvas.width, i);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;

  const topLeftLatLng = tileToLatLng(centerTile.x - gridRadius, centerTile.y - gridRadius, zoom);
  const bottomRightLatLng = tileToLatLng(centerTile.x + gridRadius + 1, centerTile.y + gridRadius + 1, zoom);
  const topLeftPx = latLngToWorldPixel(topLeftLatLng.lat, topLeftLatLng.lng, zoom);
  const bottomRightPx = latLngToWorldPixel(bottomRightLatLng.lat, bottomRightLatLng.lng, zoom);

  return {
    texture,
    providerLabel,
    attribution,
    bounds: {
      north: topLeftLatLng.lat,
      west: topLeftLatLng.lng,
      south: bottomRightLatLng.lat,
      east: bottomRightLatLng.lng,
      minX: topLeftPx.x,
      minY: topLeftPx.y,
      widthPx: bottomRightPx.x - topLeftPx.x,
      heightPx: bottomRightPx.y - topLeftPx.y,
    },
  };
}

const OVERPASS_MIRRORS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

/**
 * Fetches real surrounding roads AND real building footprints across fast Overpass
 * mirrors (cached in sessionStorage per bounding box so mode switches are instant).
 */
async function fetchRealMapFeatures(bounds, signal) {
  const padLat = (bounds.north - bounds.south) * 0.15;
  const padLng = (bounds.east - bounds.west) * 0.15;
  const s = bounds.south + padLat;
  const w = bounds.west + padLng;
  const n = bounds.north - padLat;
  const e = bounds.east - padLng;

  const cacheKey = `rg_osm_v2_${s.toFixed(4)}_${w.toFixed(4)}_${n.toFixed(4)}_${e.toFixed(4)}`;
  try {
    const cached = sessionStorage.getItem(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch {
    // Ignore storage unavailability
  }

  const query = `[out:json][timeout:9];(way["highway"~"motorway|trunk|primary|secondary|tertiary|residential"](${s},${w},${n},${e});way["building"](${s},${w},${n},${e}););out geom;`;
  let data = null;

  for (const mirror of OVERPASS_MIRRORS) {
    if (signal?.aborted) throw new Error('Aborted');
    const localAbort = new AbortController();
    const timer = setTimeout(() => localAbort.abort(), 9500);
    const onParentAbort = () => localAbort.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });
    try {
      const resp = await fetch(mirror, {
        method: 'POST',
        body: `data=${encodeURIComponent(query)}`,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: localAbort.signal,
      });
      if (resp.ok) {
        data = await resp.json();
        if (Array.isArray(data?.elements) && data.elements.length > 0) break;
      }
    } catch {
      // Try next mirror
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }

  if (!data) throw new Error('All Overpass mirrors unavailable');

  const roads = [];
  const buildings = [];
  for (const el of data.elements || []) {
    if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    const pts = el.geometry.map((g) => ({ lat: g.lat, lng: g.lon }));
    if (el.tags?.highway) {
      roads.push({ id: el.id, highway: el.tags.highway, name: el.tags.name || null, points: pts });
    } else if (el.tags?.building && pts.length >= 3) {
      const levels = Number(el.tags['building:levels']) || ((el.id % 4) + 1);
      buildings.push({ id: el.id, levels, points: pts });
    }
  }
  const result = { roads, buildings };
  try {
    sessionStorage.setItem(cacheKey, JSON.stringify({
      roads: roads.slice(0, 260),
      buildings: buildings.slice(0, 180),
    }));
  } catch {
    // Ignore quota errors
  }
  return result;
}

export default function HologramRoadTwin({
  corridorKey = 'em_bypass',
  customCorridor = null,
  mode = 'v2i_aware',
  hasHazard = true,
  mapStyle = 'hologram',
  cameraPreset = 'isometric',
  autoRotate = false,
  reports = [],
  obuEvents = [],
}) {
  const containerRef = useRef(null);
  const controlsRef = useRef(null);
  const cameraRef = useRef(null);
  const modeRef = useRef(mode);
  const hasHazardRef = useRef(hasHazard);
  const autoRotateRef = useRef(autoRotate);
  const reportsRef = useRef(reports);
  const obuGroupRef = useRef(null);
  const boundsRef = useRef(null);

  const [hudTelemetry, setHudTelemetry] = useState({
    pitch: 42,
    yaw: 28,
    alt: 145,
    roadWays: 0,
    buildings: 0,
    mapStatus: 'SYNCING MAP TILES...',
    attribution: '© Esri · © OpenStreetMap contributors',
  });

  useEffect(() => {
    modeRef.current = mode;
    hasHazardRef.current = hasHazard;
    autoRotateRef.current = autoRotate;
    reportsRef.current = reports;
  }, [mode, hasHazard, autoRotate, reports]);

  const corridor = customCorridor || CORRIDORS[corridorKey] || CORRIDORS.em_bypass;
  const corridorZoom = corridor.zoom;
  const corridorRef = useRef(corridor);
  useEffect(() => {
    corridorRef.current = corridor;
  }, [corridor]);
  const corridorId = corridor.id;
  const centerLat = corridor.center.lat;
  const centerLng = corridor.center.lng;
  const capturedAt = corridor.capturedAt || 0;

  useEffect(() => {
    const cam = cameraRef.current;
    const ctrl = controlsRef.current;
    if (!cam || !ctrl) return;

    if (cameraPreset === 'top') {
      cam.position.set(0, 56, 0.01);
      ctrl.target.set(0, 0, 0);
    } else if (cameraPreset === 'street') {
      cam.position.set(-14, 7.5, 18);
      ctrl.target.set(2, 0.5, -2);
    } else {
      cam.position.set(-20, 23, 25);
      ctrl.target.set(0, 0.2, 0);
    }
    ctrl.update();
  }, [cameraPreset, corridorId, capturedAt]);

  useEffect(() => {
    const container = containerRef.current;
    const activeCorridor = corridorRef.current;
    if (!container || !activeCorridor) return;

    const PLANE_SIZE = 60;
    const width = container.clientWidth || 940;
    const height = container.clientHeight || 480;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#020812');
    scene.fog = new THREE.FogExp2('#020812', 0.0075);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 400);
    camera.position.set(-20, 23, 25);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.minDistance = 10;
    controls.maxDistance = 85;
    controls.target.set(0, 0.2, 0);
    controlsRef.current = controls;

    scene.add(new THREE.AmbientLight('#38bdf8', 1.1));
    const dirLight = new THREE.DirectionalLight('#00f0ff', 1.3);
    dirLight.position.set(18, 40, 20);
    scene.add(dirLight);

    // Outer holotable grid & cyan bounding frame
    const outerGrid = new THREE.GridHelper(90, 45, '#00f0ff', '#0a2540');
    outerGrid.position.y = -0.12;
    outerGrid.material.opacity = 0.22;
    outerGrid.material.transparent = true;
    scene.add(outerGrid);

    const frameGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(PLANE_SIZE + 0.3, 0.2, PLANE_SIZE + 0.3));
    const frameMesh = new THREE.LineSegments(
      frameGeo,
      new THREE.LineBasicMaterial({ color: '#00f0ff', transparent: true, opacity: 0.65 })
    );
    frameMesh.position.y = -0.05;
    scene.add(frameMesh);

    const mapGeo = new THREE.PlaneGeometry(PLANE_SIZE, PLANE_SIZE);
    mapGeo.rotateX(-Math.PI / 2);
    const mapMat = new THREE.MeshBasicMaterial({ color: '#081b2e' });
    scene.add(new THREE.Mesh(mapGeo, mapMat));

    const dynamicGroup = new THREE.Group();
    scene.add(dynamicGroup);

    const obuGroup = new THREE.Group();
    scene.add(obuGroup);
    obuGroupRef.current = obuGroup;

    const abortController = new AbortController();
    let animId = null;
    let disposed = false;

    const sim = {
      vehicles: [],
      spawnTimer: 0,
      mainPath: null,
      detourPath: null,
      defectRange: activeCorridor.defectRange || [0.42, 0.68],
      rsuWaves: [],
      hazardGroup: null,
      defectMat: null,
      defectWallMat: null,
      detourMat: null,
    };

    function latLngToScene(lat, lng, bounds) {
      const px = latLngToWorldPixel(lat, lng, activeCorridor.zoom);
      const u = (px.x - bounds.minX) / bounds.widthPx;
      const v = (px.y - bounds.minY) / bounds.heightPx;
      return new THREE.Vector3((u - 0.5) * PLANE_SIZE, 0, (v - 0.5) * PLANE_SIZE);
    }

    function addRealRoadProjection(points, bounds, { width: roadWidth, yOffset, wallHeight, color, opacity, additive = true }) {
      const vectors = points.map((p) => latLngToScene(p.lat, p.lng, bounds));
      const ribbonGeo = buildRoadRibbonGeometry(vectors, roadWidth, yOffset);
      if (!ribbonGeo) return null;

      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      });
      dynamicGroup.add(new THREE.Mesh(ribbonGeo, mat));

      // Centerline / holographic rails flush on the real road
      const linePts = vectors.map((v) => new THREE.Vector3(v.x, yOffset + 0.02, v.z));
      dynamicGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(linePts),
          new THREE.LineBasicMaterial({ color, transparent: true, opacity: Math.min(1, opacity + 0.25) })
        )
      );

      if (wallHeight > 0) {
        const wallsGeo = buildHolographicWallsGeometry(vectors, roadWidth, yOffset, wallHeight);
        if (wallsGeo) {
          const wallMat = new THREE.MeshBasicMaterial({
            color,
            transparent: true,
            opacity: 0.24,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          });
          dynamicGroup.add(new THREE.Mesh(wallsGeo, wallMat));
        }
      }

      return { polyline: new RoadPolyline(vectors), mat };
    }

    function addRealBuildingFootprint(points, bounds, levels) {
      const vectors = points.map((p) => latLngToScene(p.lat, p.lng, bounds));
      if (vectors.length < 3) return;
      const shape = new THREE.Shape();
      shape.moveTo(vectors[0].x, -vectors[0].z);
      for (let i = 1; i < vectors.length; i++) {
        shape.lineTo(vectors[i].x, -vectors[i].z);
      }
      const heightVal = Math.min(3.4, 0.55 + levels * 0.48);
      const extrudeGeo = new THREE.ExtrudeGeometry(shape, { depth: heightVal, bevelEnabled: false });
      extrudeGeo.rotateX(-Math.PI / 2);

      const fillMat = new THREE.MeshBasicMaterial({
        color: '#00a8ff',
        transparent: true,
        opacity: 0.09,
        depthWrite: false,
      });
      dynamicGroup.add(new THREE.Mesh(extrudeGeo, fillMat));

      const edgeGeo = new THREE.EdgesGeometry(extrudeGeo);
      const edgeMat = new THREE.LineBasicMaterial({
        color: '#00f0ff',
        transparent: true,
        opacity: 0.34,
      });
      dynamicGroup.add(new THREE.LineSegments(edgeGeo, edgeMat));
    }

    function spawnVehicle(isRerouted) {
      const color = isRerouted ? '#38bdf8' : '#00ff9d';
      const group = new THREE.Group();

      const bodyGeo = new THREE.BoxGeometry(0.72, 0.22, 0.36);
      const bodyMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.94 });
      group.add(new THREE.Mesh(bodyGeo, bodyMat));

      const wireGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.78, 0.26, 0.42));
      group.add(
        new THREE.LineSegments(
          wireGeo,
          new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7 })
        )
      );

      const haloGeo = new THREE.RingGeometry(0.22, 0.28, 16);
      haloGeo.rotateX(-Math.PI / 2);
      const halo = new THREE.Mesh(
        haloGeo,
        new THREE.MeshBasicMaterial({ color: '#00f0ff', side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
      );
      halo.position.y = 0.28;
      group.add(halo);

      dynamicGroup.add(group);
      sim.vehicles.push({
        mesh: group,
        bodyMat,
        halo,
        t: 0,
        rerouted: isRerouted,
        speed: isRerouted ? 0.0032 : 0.0028,
      });
    }

    function buildCorridorOverlay({ mainRoad, detourRoad, defectRange, rsu, isTemp }, bounds) {
      const range = defectRange || [0.42, 0.68];
      sim.defectRange = range;

      // 1. Primary Real Road Holographic Projection
      const mainRes = addRealRoadProjection(mainRoad, bounds, {
        width: 0.95,
        yOffset: 0.05,
        wallHeight: 0.34,
        color: isTemp ? '#ff9f1c' : '#00f0ff',
        opacity: 0.44,
      });
      if (mainRes) sim.mainPath = mainRes.polyline;

      // 2. Alternate Detour Street Holographic Projection (only rendered when a real/configured path exists)
      if (Array.isArray(detourRoad) && detourRoad.length >= 2) {
        const detourRes = addRealRoadProjection(detourRoad, bounds, {
          width: 0.72,
          yOffset: 0.06,
          wallHeight: 0.26,
          color: '#38bdf8',
          opacity: 0.34,
        });
        if (detourRes) {
          sim.detourPath = detourRes.polyline;
          sim.detourMat = detourRes.mat;
        }
      }

      // 3. Defective Road Segment Overlay directly ON the road
      if (sim.mainPath) {
        const [dStart, dEnd] = range;
        const defectPts = sim.mainPath.slice(dStart, dEnd, 24);
        const defectRibbon = buildRoadRibbonGeometry(defectPts, 1.05, 0.08);
        if (defectRibbon) {
          sim.defectMat = new THREE.MeshBasicMaterial({
            color: '#ff2e4c',
            transparent: true,
            opacity: 0.65,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          });
          const defectWalls = buildHolographicWallsGeometry(defectPts, 1.05, 0.08, 0.58);
          const defectWallMat = new THREE.MeshBasicMaterial({
            color: '#ff3b5c',
            transparent: true,
            opacity: 0.35,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          });
          sim.defectWallMat = defectWallMat;

          const defectGroup = new THREE.Group();
          defectGroup.add(new THREE.Mesh(defectRibbon, sim.defectMat));
          if (defectWalls) defectGroup.add(new THREE.Mesh(defectWalls, defectWallMat));

          const hazPos = sim.mainPath.getPointAt((dStart + dEnd) / 2);
          const hazRingGeo = new THREE.RingGeometry(0.85, 1.12, 32);
          hazRingGeo.rotateX(-Math.PI / 2);
          const hazRing = new THREE.Mesh(
            hazRingGeo,
            new THREE.MeshBasicMaterial({ color: '#ff3b5c', transparent: true, opacity: 0.8, side: THREE.DoubleSide })
          );
          hazRing.position.set(hazPos.x, 0.1, hazPos.z);
          defectGroup.add(hazRing);

          const hazDiamond = new THREE.Mesh(
            new THREE.OctahedronGeometry(0.45, 0),
            new THREE.MeshBasicMaterial({ color: '#ff3b5c', wireframe: true })
          );
          hazDiamond.position.set(hazPos.x, 1.15, hazPos.z);
          defectGroup.add(hazDiamond);

          dynamicGroup.add(defectGroup);
          sim.hazardGroup = { group: defectGroup, ring: hazRing, diamond: hazDiamond };
        }
      }

      // 4. V2I Roadside Unit (RSU) Antenna positioned along the real road edge
      if (rsu) {
        const rsuPos = latLngToScene(rsu.lat, rsu.lng, bounds);
        const tower = new THREE.Mesh(
          new THREE.CylinderGeometry(0.08, 0.2, 2.4, 8),
          new THREE.MeshBasicMaterial({ color: '#00f0ff', wireframe: true })
        );
        tower.position.set(rsuPos.x, 1.2, rsuPos.z);
        dynamicGroup.add(tower);

        for (let w = 0; w < 3; w++) {
          const waveGeo = new THREE.RingGeometry(0.6, 0.78, 40);
          waveGeo.rotateX(-Math.PI / 2);
          const wave = new THREE.Mesh(
            waveGeo,
            new THREE.MeshBasicMaterial({ color: '#00f0ff', transparent: true, opacity: 0.65, side: THREE.DoubleSide })
          );
          wave.position.set(rsuPos.x, 2.1, rsuPos.z);
          dynamicGroup.add(wave);
          sim.rsuWaves.push({ mesh: wave, phase: w * 0.33 });
        }
      }

      // Seed initial holographic vehicles directly on the road spline
      if (sim.mainPath) {
        for (let i = 0; i < 6; i++) {
          const useDetour = Boolean(sim.detourPath) && i % 2 === 1 && modeRef.current === 'v2i_aware';
          spawnVehicle(useDetour);
          sim.vehicles[i].t = i * 0.15;
        }
      }
    }

    async function initHologram() {
      setHudTelemetry((prev) => ({ ...prev, mapStatus: 'LOADING WEB MERCATOR TILES...' }));
      const { texture, bounds, providerLabel, attribution } = await buildBaseMapTexture(activeCorridor.center, activeCorridor.zoom, mapStyle);
      if (disposed) return;

      mapMat.map = texture;
      mapMat.color.set('#ffffff');
      mapMat.needsUpdate = true;
      boundsRef.current = bounds;
      setHudTelemetry((prev) => ({ ...prev, attribution }));

      // Plot existing RoadGuard GPS incident reports located inside this map view
      reportsRef.current.forEach((rep) => {
        const lat = Number(rep.lat ?? rep.latitude);
        const lng = Number(rep.lng ?? rep.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        if (lat < bounds.south || lat > bounds.north || lng < bounds.west || lng > bounds.east) return;
        const pos = latLngToScene(lat, lng, bounds);
        const pinColor = rep.severity === 'critical' ? '#ff3b5c' : '#fbbf24';

        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(0.04, 0.04, 1.6, 8),
          new THREE.MeshBasicMaterial({ color: pinColor, transparent: true, opacity: 0.85 })
        );
        stem.position.set(pos.x, 0.8, pos.z);
        dynamicGroup.add(stem);

        const head = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.28, 0),
          new THREE.MeshBasicMaterial({ color: pinColor, wireframe: true })
        );
        head.position.set(pos.x, 1.75, pos.z);
        dynamicGroup.add(head);
      });

      if (activeCorridor.isTemporary) {
        // Temporary Live Phone Twin: snap directly to REAL OSM roads + Dijkstra detour before rendering corridor
        setHudTelemetry((prev) => ({ ...prev, mapStatus: `${providerLabel} // SNAPPING TO REAL ROADS...` }));
        try {
          const { roads, buildings } = await fetchRealMapFeatures(bounds, abortController.signal);
          if (disposed) return;

          const snapped = snapRoadGraphAtPoint(activeCorridor.center, roads);
          if (snapped && snapped.mainRoad.length >= 2) {
            buildCorridorOverlay({
              mainRoad: snapped.mainRoad,
              detourRoad: snapped.detourRoad,
              defectRange: snapped.defectRange,
              rsu: snapped.rsu,
              isTemp: true,
            }, bounds);
          } else {
            buildCorridorOverlay({
              mainRoad: activeCorridor.mainRoad,
              detourRoad: activeCorridor.detourRoad,
              defectRange: activeCorridor.defectRange,
              rsu: activeCorridor.rsu,
              isTemp: true,
            }, bounds);
          }

          roads.slice(0, 160).forEach((road) => {
            const isMajor = ['motorway', 'trunk', 'primary', 'secondary'].includes(road.highway);
            addRealRoadProjection(road.points, bounds, {
              width: isMajor ? 0.42 : 0.24,
              yOffset: 0.025,
              wallHeight: 0,
              color: isMajor ? '#0ea5e9' : '#0369a1',
              opacity: isMajor ? 0.26 : 0.16,
            });
          });

          buildings.slice(0, 180).forEach((b) => {
            addRealBuildingFootprint(b.points, bounds, b.levels);
          });

          const roadTag = snapped?.roadName ? ` · ${snapped.roadName}` : '';
          const routeTag = snapped?.detourSource === 'osm-graph-dijkstra'
            ? 'REAL ROAD + DETOUR'
            : snapped
              ? 'REAL ROAD LOCKED'
              : 'FALLBACK CORRIDOR';

          setHudTelemetry((prev) => ({
            ...prev,
            roadWays: roads.length,
            buildings: buildings.length,
            mapStatus: `${providerLabel} + ${roads.length} ROADS // ${routeTag}${roadTag}`,
          }));
        } catch {
          if (!disposed) {
            buildCorridorOverlay({
              mainRoad: activeCorridor.mainRoad,
              detourRoad: activeCorridor.detourRoad,
              defectRange: activeCorridor.defectRange,
              rsu: activeCorridor.rsu,
              isTemp: true,
            }, bounds);
            setHudTelemetry((prev) => ({ ...prev, mapStatus: `${providerLabel} // FALLBACK (OVERPASS OFFLINE)` }));
          }
        }
        return;
      }

      // Curated real-road Kolkata corridor: render immediately, then enrich with surrounding OSM mesh
      buildCorridorOverlay({
        mainRoad: activeCorridor.mainRoad,
        detourRoad: activeCorridor.detourRoad,
        defectRange: activeCorridor.defectRange,
        rsu: activeCorridor.rsu,
        isTemp: false,
      }, bounds);
      setHudTelemetry((prev) => ({ ...prev, mapStatus: `${providerLabel} // REAL ROAD LOCKED` }));

      try {
        const { roads, buildings } = await fetchRealMapFeatures(bounds, abortController.signal);
        if (disposed) return;

        roads.slice(0, 140).forEach((road) => {
          const isMajor = ['motorway', 'trunk', 'primary', 'secondary'].includes(road.highway);
          addRealRoadProjection(road.points, bounds, {
            width: isMajor ? 0.42 : 0.24,
            yOffset: 0.025,
            wallHeight: 0,
            color: isMajor ? '#0ea5e9' : '#0369a1',
            opacity: isMajor ? 0.26 : 0.16,
          });
        });

        buildings.slice(0, 180).forEach((b) => {
          addRealBuildingFootprint(b.points, bounds, b.levels);
        });

        setHudTelemetry((prev) => ({
          ...prev,
          roadWays: roads.length,
          buildings: buildings.length,
          mapStatus: `${providerLabel} + ${roads.length} REAL ROADS`,
        }));
      } catch {
        if (!disposed) {
          setHudTelemetry((prev) => ({ ...prev, mapStatus: `${providerLabel} // CORRIDOR LOCKED` }));
        }
      }
    }

    initHologram();

    let frame = 0;
    const clock = new THREE.Clock();

    function animate() {
      if (disposed) return;
      animId = requestAnimationFrame(animate);
      const elapsed = clock.getElapsedTime();
      frame++;

      controls.autoRotate = autoRotateRef.current;
      controls.autoRotateSpeed = 1.0;
      controls.update();

      // RSU V2I broadcast rings
      sim.rsuWaves.forEach((w) => {
        const visible = modeRef.current === 'v2i_aware';
        w.mesh.visible = visible;
        if (visible) {
          const p = (elapsed * 0.45 + w.phase) % 1;
          const s = 1 + p * 7.5;
          w.mesh.scale.set(s, s, 1);
          w.mesh.material.opacity = (1 - p) * 0.65;
        }
      });

      // Real-road defective stretch pulse
      if (sim.hazardGroup) {
        const hazActive = hasHazardRef.current;
        sim.hazardGroup.group.visible = hazActive;
        if (hazActive) {
          const pulse = 0.48 + 0.28 * Math.sin(elapsed * 4.5);
          if (sim.defectMat) sim.defectMat.opacity = pulse;
          if (sim.defectWallMat) sim.defectWallMat.opacity = pulse * 0.55;
          sim.hazardGroup.diamond.rotation.y = elapsed * 2.2;
          sim.hazardGroup.diamond.position.y = 1.1 + Math.sin(elapsed * 4) * 0.16;
          const hs = 1 + ((elapsed * 1.3) % 1.1);
          sim.hazardGroup.ring.scale.set(hs, hs, 1);
          sim.hazardGroup.ring.material.opacity = Math.max(0.1, 1 - (hs - 1) / 1.1);
        }
      }

      if (sim.detourMat) {
        sim.detourMat.opacity = modeRef.current === 'v2i_aware' ? 0.36 : 0.14;
      }

      // Move 3D vehicles strictly along real road centerlines
      if (sim.mainPath) {
        sim.spawnTimer++;
        if (sim.spawnTimer > 65) {
          sim.spawnTimer = 0;
          const willReroute = Boolean(sim.detourPath) && modeRef.current === 'v2i_aware' && hasHazardRef.current && Math.random() < 0.65;
          spawnVehicle(willReroute);
        }

        const [dStart, dEnd] = sim.defectRange;
        for (let i = sim.vehicles.length - 1; i >= 0; i--) {
          const v = sim.vehicles[i];
          const path = v.rerouted && sim.detourPath ? sim.detourPath : sim.mainPath;

          if (!v.rerouted && hasHazardRef.current && v.t > dStart - 0.08 && v.t < dEnd) {
            if (modeRef.current === 'baseline') {
              v.speed = 0.0007;
              v.bodyMat.color.set('#ff3b5c');
            } else {
              v.speed = 0.0018;
              v.bodyMat.color.set('#fbbf24');
            }
          } else {
            v.speed = v.rerouted ? 0.0033 : 0.0028;
            v.bodyMat.color.set(v.rerouted ? '#38bdf8' : '#00ff9d');
          }

          v.halo.visible = modeRef.current === 'v2i_aware';
          v.t += v.speed;

          if (v.t >= 1) {
            dynamicGroup.remove(v.mesh);
            sim.vehicles.splice(i, 1);
            continue;
          }

          const pos = path.getPointAt(v.t);
          const tangent = path.getTangentAt(v.t);
          v.mesh.position.set(pos.x, 0.2, pos.z);
          v.mesh.lookAt(pos.x + tangent.x, 0.2, pos.z + tangent.z);
          v.mesh.rotateY(Math.PI / 2);
        }
      }

      if (frame % 15 === 0) {
        const dist = camera.position.distanceTo(controls.target);
        const pitch = Math.round((Math.asin(camera.position.y / Math.max(dist, 1)) * 180) / Math.PI);
        const yaw = Math.round(((Math.atan2(camera.position.x, camera.position.z) * 180) / Math.PI + 360) % 360);
        setHudTelemetry((prev) => ({
          ...prev,
          pitch,
          yaw,
          alt: Math.round(camera.position.y * 12),
        }));
      }

      renderer.render(scene, camera);
    }

    animate();

    const handleResize = () => {
      if (!container || disposed) return;
      const w = container.clientWidth || 940;
      const h = container.clientHeight || 480;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      disposed = true;
      abortController.abort();
      window.removeEventListener('resize', handleResize);
      if (animId) cancelAnimationFrame(animId);
      obuGroupRef.current = null;
      boundsRef.current = null;
      // Dispose GPU geometries, materials, and canvas map texture cleanly across temporary twin rebuilds
      scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => {
            if (m.map) m.map.dispose();
            m.dispose();
          });
        }
      });
      controls.dispose();
      renderer.dispose();
    };
  }, [corridorId, centerLat, centerLng, capturedAt, mapStyle]);

  // Render live ESP32/SAE-J2735 OBU telemetry beacons onto the active 3D map without tearing down WebGL
  useEffect(() => {
    const group = obuGroupRef.current;
    const bounds = boundsRef.current;
    if (!group || !bounds) return;

    while (group.children.length > 0) {
      group.remove(group.children[0]);
    }

    const PLANE_SIZE = 60;
    obuEvents.forEach((pkt) => {
      if (typeof pkt?.lat !== 'number' || typeof pkt?.lng !== 'number') return;
      if (pkt.lat < bounds.south || pkt.lat > bounds.north || pkt.lng < bounds.west || pkt.lng > bounds.east) return;

      const px = latLngToWorldPixel(pkt.lat, pkt.lng, corridorZoom);
      const u = (px.x - bounds.minX) / bounds.widthPx;
      const v = (px.y - bounds.minY) / bounds.heightPx;
      const x = (u - 0.5) * PLANE_SIZE;
      const z = (v - 0.5) * PLANE_SIZE;

      const isPothole = pkt.classification === 'pothole' && pkt.promoted;
      const color = isPothole ? '#ff9f1c' : '#22d3ee';

      const ringGeo = new THREE.RingGeometry(0.45, 0.72, 24);
      ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: 0.9 })
      );
      ring.position.set(x, 0.16, z);
      group.add(ring);

      const pulseStem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.05, 0.05, isPothole ? 2.1 : 1.1, 8),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 })
      );
      pulseStem.position.set(x, isPothole ? 1.05 : 0.55, z);
      group.add(pulseStem);

      const nodeOrb = new THREE.Mesh(
        new THREE.OctahedronGeometry(isPothole ? 0.34 : 0.22, 0),
        new THREE.MeshBasicMaterial({ color, wireframe: false })
      );
      nodeOrb.position.set(x, isPothole ? 2.2 : 1.2, z);
      group.add(nodeOrb);
    });
  }, [obuEvents, corridorZoom]);

  return (
    <div style={{ position: 'relative', width: '100%', height: 480, borderRadius: 12, overflow: 'hidden', border: '1px solid rgba(0, 240, 255, 0.35)', background: '#020812' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />

      {/* Iron Man / JARVIS Holographic Corner HUD Overlay */}
      <div style={{ pointerEvents: 'none', position: 'absolute', inset: 0, padding: 14, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', fontFamily: 'monospace' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div style={{ background: 'rgba(2, 16, 30, 0.76)', border: '1px solid rgba(0, 240, 255, 0.35)', borderRadius: 6, padding: '6px 10px', backdropFilter: 'blur(6px)' }}>
            <div style={{ fontSize: 10, color: corridor.isTemporary ? '#ff9f1c' : '#00f0ff', letterSpacing: 1.5, fontWeight: 700 }}>
              {corridor.isTemporary ? 'STARK-V2I // LIVE PHONE TEMP TWIN' : 'STARK-V2I // REAL-ROAD HOLO-TWIN'}
            </div>
            <div style={{ fontSize: 11, color: '#bae6fd', marginTop: 2 }}>
              {corridor.code} · {Math.abs(corridor.center.lat).toFixed(4)}°{corridor.center.lat >= 0 ? 'N' : 'S'}, {Math.abs(corridor.center.lng).toFixed(4)}°{corridor.center.lng >= 0 ? 'E' : 'W'}
            </div>
          </div>

          <div style={{ background: 'rgba(2, 16, 30, 0.76)', border: '1px solid rgba(0, 240, 255, 0.35)', borderRadius: 6, padding: '6px 10px', textAlign: 'right', backdropFilter: 'blur(6px)' }}>
            <div style={{ fontSize: 10, color: '#38bdf8', letterSpacing: 1 }}>
              {hudTelemetry.mapStatus}
            </div>
            <div style={{ fontSize: 11, color: '#7dd3fc', marginTop: 2 }}>
              PITCH {hudTelemetry.pitch}° · YAW {hudTelemetry.yaw}° · ALT {hudTelemetry.alt}m
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 10 }}>
          <div style={{ fontSize: 10, color: 'rgba(0, 240, 255, 0.78)', background: 'rgba(2, 16, 30, 0.72)', padding: '4px 8px', borderRadius: 4, border: '1px solid rgba(0, 240, 255, 0.2)' }}>
            DRAG: ORBIT 360° · SCROLL: ZOOM · RIGHT-DRAG: PAN
          </div>
          <div style={{ fontSize: 10, color: '#94a3b8', background: 'rgba(2, 16, 30, 0.76)', padding: '4px 8px', borderRadius: 4, border: '1px solid rgba(148, 163, 184, 0.25)' }}>
            {hudTelemetry.attribution}
          </div>
          <div style={{ fontSize: 10, color: mode === 'v2i_aware' ? '#00ff9d' : '#fbbf24', background: 'rgba(2, 16, 30, 0.76)', padding: '4px 8px', borderRadius: 4, border: '1px solid rgba(0, 240, 255, 0.25)' }}>
            {mode === 'v2i_aware' ? '● V2I HOLOGRAPHIC LINK: LOCKED' : '○ V2I OVERRIDE: BASELINE'}
          </div>
        </div>
      </div>
    </div>
  );
}
