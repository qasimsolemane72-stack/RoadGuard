# ADR 0004: 3D Visualization — Three.js WebGL over Web Mercator Tiles

- **Status:** Accepted
- **Date:** 2026-12

## Context
RoadGuard's Digital Twin needs to visualize real-world Kolkata road corridors, defective stretches, RSU radio fields, moving V2I vehicles, and live ESP32 OBU alerts in an interactive 3D holographic view.

## Decision
Build a custom **Three.js WebGL engine** (`src/components/HologramRoadTwin.jsx`) projecting Web Mercator tiles (`mt0..mt3.google.com/vt/lyrs=m|y`), OSRM piecewise-linear road centerlines, and Overpass road/building footprints (`overpass.private.coffee` / `overpass.kumi.systems` / `maps.mail.ru`).

## Alternatives Considered
- **Deck.gl or CesiumJS:** Turnkey geospatial layers and 3D globes with built-in projection handling.

## Trade-Offs
- **Pros:** Complete control over custom holographic shaders, additive ribbon walls, wireframe buildings, RSU broadcast rings, and bundle footprint with minimal vendor lock-in.
- **Cons:** Requires maintaining exact 1:1 Web Mercator `lat/lng → (x, z)` projection math and Overpass mirror fallback caching manually.
