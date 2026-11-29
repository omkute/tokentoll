# TokenToll — Enterprise AI Gateway

High-performance, Bifrost-aligned enterprise AI gateway built with **Bun**, **TypeScript**, **Fastify**, **bun:sqlite**, and a **Next.js 16 + React 19** control plane UI.

## Features (Phase 1)

- **Multi-Provider OpenAI-Compatible Proxy** (`POST /v1/chat/completions`, `GET /v1/models`) supporting **OpenAI**, **Google Gemini**, **Local Ollama**, and a **Mock** adapter for testing/benchmarking.
- **Enterprise RBAC & Email Onboarding**: Admin & Org Employee roles, SMTP + Dev Outbox invite links, SHA-256 `sk-bf-*` virtual keys, and AES-256-GCM encrypted provider keys.
- **Role & Employee Token Budgets**: Atomic SQLite token reservation/reconciliation, role-based model allowlists, and self-service token increase requests.
- **Reliability & Performance**: Bounded concurrency gate, request timeouts, pre-stream exponential retries, per-provider circuit breakers, ordered failover, sliding-window rate limiting, and LRU TTL response caching.
- **Observability & Load Testing**: Live WebSocket request logs, Prometheus `/metrics`, W3C `traceparent` trace IDs, and reproducible `bun run bench` load-test runner targeting 5,000 RPS against mock providers.

See [PENDING.md](./PENDING.md) for Phase 2 infrastructure items (PostgreSQL, Redis, Docker Compose, OTel OTLP, Grafana).
