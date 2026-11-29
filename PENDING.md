# Pending Items (Phase 2 — Infrastructure & Heavy Ops)

The following items from the TokenToll specification are intentionally deferred to Phase 2 so Phase 1 stays a fast, self-contained bare-minimum gateway + Bifrost UI:

- [ ] **PostgreSQL Storage Adapter (`pg`)**: Implement `GatewayStore` backed by PostgreSQL with versioned SQL migrations (Phase 1 uses `bun:sqlite` behind the same repository interfaces).
- [ ] **Redis Distributed Cache & Rate Limiter (`ioredis`)**: Swap the in-memory LRU TTL cache and sliding-window rate limiter with Redis-backed implementations for multi-instance deployments (and optional semantic vector caching).
- [ ] **Docker & Docker Compose Stack**: Add multi-stage `Dockerfile`s for API + Console and `docker-compose.yml` orchestrating Gateway, Console, PostgreSQL, Redis, Prometheus, OpenTelemetry Collector, and Grafana.
- [ ] **OpenTelemetry OTLP Exporter**: Wire `@opentelemetry/sdk-node` + OTLP HTTP/gRPC trace & metric export in addition to Phase 1's `traceparent` propagation and `/metrics` Prometheus endpoint.
- [ ] **Grafana Dashboards**: Pre-provisioned Grafana dashboard JSON for throughput, p95/p99 latency, token burn, cache hit rate, circuit breaker states, and error rates.
- [ ] **SSO / OIDC & Additional Providers**: Enterprise OIDC/SAML login and additional adapters (Anthropic, AWS Bedrock, Azure OpenAI).
