# ADR 0002: Inter-Node Communication — Express HTTP Mesh + Socket.IO

- **Status:** Accepted
- **Date:** 2026-12

## Context
The gateway routes regional traffic to dedicated locality, city, and state node processes while broadcasting live incident updates to web dashboards.

## Decision
Use an **Express HTTP/JSON mesh** between the gateway and regional nodes (propagating `X-Request-ID` correlation headers) paired with **Socket.IO** for browser real-time updates (with automatic HTTP polling fallback).

## Alternatives Considered
- **gRPC or Kafka / NATS:** Lower binary serialization overhead, stronger IDL contracts, and decoupled async event streams with native replay.

## Trade-Offs
- **Pros:** Fast iteration, trivial `curl`/OpenAPI debugging, zero broker infrastructure to operate in demo/Docker modes, and immediate browser WebSocket compatibility.
- **Cons:** Higher JSON serialization overhead and tighter synchronous coupling during gateway-to-node forwarding, mitigated by `1500ms` timeouts, automatic central failover (`X-Failover: true`), and an idempotent outbox replay log.
