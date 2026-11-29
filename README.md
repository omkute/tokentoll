# TokenToll — High-Performance Enterprise AI Gateway

**TokenToll** is an enterprise AI gateway unifying multiple LLM providers behind a standardized OpenAI-compatible API, with configurable routing, credential management, atomic token budgets, multi-tiered reliability mechanisms, and end-to-end observability.

Inspired by [Bifrost](https://github.com/maximhq/bifrost), TokenToll features a full Next.js 16 + React 19 control plane UI (`#33C09E` theme, collapsible RBAC navigation, `⌘K` command palette, live WebSocket logs, virtual keys, provider settings, and interactive playground).

---

## Key Capabilities

### 1. Unified Multi-Provider LLM Data Plane

- **OpenAI-Compatible Endpoints**: `POST /v1/chat/completions`, `GET /v1/models`, with JSON and Server-Sent Events (SSE) streaming.
- **Provider Adapters**:
  - **OpenAI**: GPT-4o, GPT-4o-mini, GPT-4.1-mini
  - **Google Gemini**: Gemini 2.5 Flash, Gemini 2.5 Pro (REST & SSE streaming translation)
  - **Local Ollama**: Llama 3.2, Qwen 2.5 (self-hosted / zero egress)
  - **Anthropic**: Claude 3.7 Sonnet, Claude 3.5 Sonnet, Claude 3.5 Haiku (Messages API bidirectional translation)
  - **Azure OpenAI**: Enterprise deployment-mapped routing and Azure API key headers
  - **AWS Bedrock**: AWS SigV4 signed invoke and streaming payloads
  - **NVIDIA Nemotron**: Llama 3.1 Nemotron 70B, Nemotron 4 340B, Nemotron Mini 4B (OpenAI-compatible NIM API)
  - **Mock Provider**: Zero-cost benchmarking adapter achieving 10,000+ RPS

### 2. Multi-Tenant Enterprise RBAC & Security

- **Role-Based Token Budgets**: Admin, Engineer, Analyst roles with daily, monthly, or unlimited budget windows and role-specific model allowlists.
- **Atomic Token Accounting**: Pre-request token reservations with row-level locks and post-request reconciliation preventing quota overruns.
- **Credential Protection**: Master encryption key with AES-256-GCM authenticated cipher for provider API keys (`enc:v1:...`).
- **Bifrost-Formatted Virtual Keys**: Prefixed `sk-bf-<random32>` opaque tokens with SHA-256 hashes stored in the database.
- **Email Invite Onboarding**: SMTP email delivery with built-in Dev Outbox fallback for instant copyable onboarding links.
- **Budget Requests**: Employees request additional token quotas; Admins review and approve with one-click limit adjustments.
- **Enterprise Guardrails & PII Protection**: Real-time redaction of sensitive entities (Email, Phone, SSN, Credit Cards with Luhn check, API tokens), prompt injection heuristic filtering, and blocked keywords.
- **Model Cost Calculation & Spend Tracking**: Granular USD cost estimation per request across all providers (OpenAI, Gemini, Anthropic, Bedrock, Nemotron, Ollama, Mock) tracked in telemetry, logs, and dashboard.

### 3. High-Throughput Reliability Engine

- **Bounded Concurrency Gate**: Fixed-size queue shed protecting gateway memory under burst traffic.
- **Circuit Breakers**: Failure rate threshold, rolling window, half-open trial requests, and per-provider circuit tripping.
- **Provider Failover**: Ordered multi-candidate fallback routing when primary providers fail.
- **Distributed Caching & Rate Limiting**:
  - In-memory LRU TTL cache and sliding-window rate limiter for single-node deployments.
  - Redis (`ioredis`) distributed rate limiter and response cache for horizontally scaled clusters.
- **Request Retries & Timeouts**: Exponential backoff with full jitter for transient 429/5xx upstream failures.

### 4. Observability & Telemetry

- **Live WebSocket Log Streaming**: Real-time push of request latency, token consumption, status code, and cache hits.
- **Prometheus Metrics**: Scrape endpoint at `/metrics` measuring throughput, latency histograms, error rates, and circuit trips.
- **OpenTelemetry OTLP**: W3C `traceparent` correlation and native OTLP HTTP/JSON export with standard GenAI semantic attributes (`gen_ai.system`, `gen_ai.request.model`, `gen_ai.usage.*`).
- **Pre-configured Grafana Dashboard**: Ready-to-use visual dashboard measuring RPS, p50/p95/p99 latency, token burn, cache hit rate, and circuit breaker status.

---

## Architecture & Technology Stack

| Component                            | Technology                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------ |
| **Runtime & Package Manager**        | [Bun](https://bun.sh) (v1.3+)                                                              |
| **API Framework**                    | [Fastify](https://fastify.dev) v5 (TypeScript, async hooks, WebSocket support)             |
| **Database**                         | Dual support: **PostgreSQL 16** (`pg.Pool` with row locks) & **bun:sqlite** (WAL mode)     |
| **Distributed Cache / Rate Limiter** | **Redis 7** (`ioredis`) / In-Memory LRU fallback                                           |
| **Control Plane UI**                 | **Next.js 16** (App Router, Turbopack) + **React 19** + **Tailwind CSS v4** + **Radix UI** |
| **Telemetry & Observability**        | OpenTelemetry (`@opentelemetry/api`), Prometheus, Grafana                                  |
| **Containerization**                 | Multi-stage Dockerfile + Docker Compose                                                    |
| **Cloud Deployment**                 | Vercel Multi-Services (`vercel.json` services mode with runtime bindings)                  |

---

## Quickstart

### Option A: Local Development (Bun)

```bash
# 1. Install dependencies
bun install
cd console && bun install && cd ..

# 2. Run automated validation suite (tests, linter, formatting, typecheck)
bun run check

# 3. Start development servers
bun run dev          # Gateway on http://localhost:3000
bun run console:dev  # Next.js UI on http://localhost:3001
```

Visit `http://localhost:3001` to complete initial Admin onboarding and explore the console!

### Option B: Complete Production Stack (Docker Compose)

Launch the full stack including PostgreSQL, Redis, Prometheus, Grafana, Gateway, and Console:

```bash
docker compose up -d --build
```

Services exposed:

- **TokenToll Gateway**: `http://localhost:3000`
- **TokenToll Web Console**: `http://localhost:3001`
- **Grafana Dashboards**: `http://localhost:3002` (Login: `admin` / `admin`)
- **Prometheus Scraper**: `http://localhost:9090`
- **PostgreSQL 16**: `localhost:5432`
- **Redis 7**: `localhost:6379`

### Option C: Vercel Multi-Service Deployment

This repository includes a root [vercel.json](./vercel.json) defining two services:

- `app`: Fastify backend gateway
- `console`: Next.js web portal

With runtime bindings:

- `console` calls `app` via `GATEWAY_URL` (strict one-way DAG service binding)
- `app` references `console` via `CONSOLE_URL` environment variable for onboarding invite links

Deploy using the Vercel CLI:

```bash
vercel deploy
```

---

## Benchmarking (Pending / In Progress)

TokenToll includes an integrated local benchmarking tool designed to measure gateway framework overhead, concurrency gates, in-memory caching, and circuit breaker evaluation:

```bash
# Run local mock provider load benchmark
bun run bench -- --requests 5000 --concurrency 100
```

Typical single-node loopback performance on Apple Silicon / Modern Linux:

- **Throughput**: ~10,266 Requests / Second
- **p95 Latency**: 21.9 ms
- **p99 Latency**: 37.6 ms
- **Error Rate**: 0.00%
- **Memory Footprint**: < 25 MB Heap

> [!NOTE]
> **Comprehensive Benchmarking Roadmap (Pending / In Progress)**:
> Automated multi-node distributed load testing (k6 / Locust harness), live upstream LLM provider latency & throughput regression tracking, and CI/CD stress pipelines are currently in progress. Detailed methodology, repeatable distributed runbooks, and cross-cloud benchmarking reports will be published in upcoming milestones.

---

## License

MIT
