# ADR 0001: Primary Database — Firestore Geo-Partitioned Collections

- **Status:** Accepted
- **Date:** 2026-12

## Context
RoadGuard ingests high-write, geo-tagged citizen and dashcam road-damage reports across municipal administrative tiers (`state → city → locality`) and must push live updates to operator dashboards.

## Decision
Use **Firestore geo-partitioned subcollections** (`states/{stateSlug}/cities/{citySlug}/localities/{localitySlug}/reports/{reportId}`) with an in-memory transactional fallback (`server/lib/inMemoryFirestore.js`) for offline development and automated tests.

## Alternatives Considered
- **PostgreSQL + PostGIS:** Stronger ad-hoc spatial joins, complex reporting SQL, and native relational constraints, but requires provisioning/pooling a DB cluster and separate CDC/pub-sub tooling for live dashboard listeners.

## Trade-Offs
- **Pros:** Natural administrative sharding, horizontal write isolation per locality, native real-time listeners, and zero-config local fallback.
- **Cons:** Weaker ad-hoc spatial joins than PostGIS (`collectionGroup` queries lack native full-text `LIKE`), mitigated via Redis `GEOADD`/`GEOSEARCH` for active deduplication. A production PostgreSQL migration schema is documented in [ARCHITECTURE_AND_LLD.md](../ARCHITECTURE_AND_LLD.md).
