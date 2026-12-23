# ADR 0003: Dispatch Locking — Optimistic Locking (`ETag` / `409 Conflict`)

- **Status:** Accepted
- **Date:** 2026-12

## Context
Multiple municipal repair crews and dispatch operators can view the same open pothole ticket simultaneously and race to claim or advance it.

## Decision
Use **optimistic concurrency control** via a monotonically increasing document `version` field (`ETag` / `If-Match` / `expectedVersion`) enforced inside `firestore.runTransaction(...)` (returning HTTP `409 Conflict` with `ALREADY_CLAIMED` or `VERSION_CONFLICT` to the losing caller).

## Alternatives Considered
- **Pessimistic Locking / Redlock:** Distributed lock leases acquired before reading/editing tickets.

## Trade-Offs
- **Pros:** Zero distributed lock leases, no deadlock risk, minimal overhead for low-to-moderate per-ticket contention, and clean HTTP semantics (`ETag`/`If-Match`/`409`).
- **Cons:** Under extreme contention on a single hot ticket, losers must refresh and retry (`StoreContext.jsx` automatically refreshes on `409`).
