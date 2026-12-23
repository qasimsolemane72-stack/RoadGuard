# ADR 0004: 3D Visualization — Three.js WebGL over Web Mercator Tiles

- **Status:** Accepted
- **Date:** 2026-12

## Context
RoadGuard's Digital Twin needs to visualize real-world Kolkata road corridors, defective stretches, RSU radio fields, moving V2I vehicles, and live ESP32 OBU alerts in an interactive 3D holographic view.

## Decision
Build a custom **Three.js WebGL engine** (`src/components/HologramRoadTwin.jsx`) projecting ToS-compliant Web Mercator (`EPSG:3857`) Esri ArcGIS slippy tiles (`{z}/{y}/{x}`, zero API key required, no watermark) — **`World_Dark_Gray_Base`** (`Holo-Dark`), **`World_Imagery`** (`Satellite`), and **`World_Street_Map`** (`Roads`) — with an optional official Google Map Tiles API session gated behind `VITE_GOOGLE_MAPS_API_KEY`, paired with OSRM piecewise-linear road centerlines and Overpass road/building footprints (`overpass.private.coffee` / `overpass.kumi.systems` / `maps.mail.ru`). *(Note: CARTO public basemaps now serve `"API KEY REQUIRED"` watermark tiles without a key, so Esri was selected for zero-config live demos.)*

## Alternatives Considered
- **Deck.gl or CesiumJS:** Turnkey geospatial layers and 3D globes with built-in projection handling.

## Trade-Offs
- **Pros:** Complete control over custom holographic shaders, additive ribbon walls, wireframe buildings, RSU broadcast rings, and bundle footprint with minimal vendor lock-in.
- **Cons:** Requires maintaining exact 1:1 Web Mercator `lat/lng → (x, z)` projection math and Overpass mirror fallback caching manually.
