# Proposal

## Why

M7 token accounting and pricing now attribute validated usage and a configured cost to the trusted tenant, key, team, and selected deployment, but the gateway still accepts every request regardless of financial exposure. FR-012 requires approved budget boundaries with deterministic allow/deny behavior and reconciliation tests. This slice adds the smallest real enforcement boundary: a finite tenant budget, a conservative pre-invocation reservation, and settlement from the existing accounting cost, without telemetry delivery, persistence, Redis, or response-shape changes.

## What Changes

- Add a `budget-enforcement` capability for a finite tenant-scoped budget, an in-memory reservation ledger, conservative pre-invocation reservation, post-completion settlement/refund, and a deterministic exhaustion error.
- Add one optional `budget` object to each tenant record in the existing `TENANT_KEYS`/`TENANT_KEYS_FILE` registry: `{ currency, limitMicros }`. The budget is a single finite process-lifetime limit, not a periodic quota. A tenant without a budget remains unlimited in this slice.
- Derive budget scope only from the trusted `TenantContext.tenantId`. `keyId`, `teamId`, request bodies, headers, query strings, and other client-supplied values never establish or alter budget scope.
- Reserve before admission and adapter invocation using a conservative projection from the existing request token estimate and the initially selected deployment's validated rates. The projection prices estimated input at the greater of the input and cache-read rates, estimated output at the output rate, and rounds up once to whole micros with `BigInt`.
- Settle exactly once after a completed generation using `request.tokenAccounting.cost.totalMicros`. Refund the unused reservation; if the actual cost exceeds the reservation, record the overage without clamping, wrapping, or approximating. A record without a cost (unknown usage or pricing failure) consumes the full reservation; a present zero cost refunds it.
- Release the full reservation when no completed accounting record exists: pre-adapter failure, adapter error, timeout, client abort, or shutdown. Finalization is idempotent and the first outcome wins.
- Deny exhausted requests with HTTP 429, type `insufficient_quota`, code `budget_exhausted`, `param: null`, and one fixed safe message. The denial consumes no admission permit, invokes no adapter, and emits no SSE frame. Precedence is 401, 403, 400/404/413/415, 503 `deployment_unavailable`/`credential_unavailable`, 429 `budget_exhausted`, then 503 `gateway_busy`.
- Keep counters in memory only. Consumption resets on restart while the budget limit reloads from the registry. The ledger is a narrow `tryReserve`/`settle`/`release` seam with an in-memory implementation so later M8 work can replace the implementation without changing enforcement semantics.
- Validate budget currency against the single catalog currency at startup and fail before an HTTP listener opens on a mismatch or malformed budget. Diagnostics stay value-free.
- Preserve all successful response fields, SSE frames, status codes, headers, and error-envelope shape. Add no telemetry, audit delivery, persistence of counters, Redis, rate limiting, cache, guardrails, live providers, budget CRUD, or performance optimization.
- Add a task to propose ADR-0014 recording tenant-scoped in-memory budget reservation, conservative projection, settlement, and restart semantics. ADR-0011 remains reserved; ADR-0012 and ADR-0013 are not created or reused.

## Capabilities

### New Capabilities

- `budget-enforcement`: tenant-scoped finite budget configuration, trusted budget scope, conservative pre-invocation reservation, settlement/refund, concurrency safety, exhaustion classification, in-memory ledger bounds, and restart behavior.

### Modified Capabilities

- `tenant-identity`: add the optional tenant `budget` object, its validation, and a trusted budget scope derived only from the tenant context.
- `teams`: state that team membership does not establish, select, or alter budget scope.
- `openai-chat-completions`: add budget exhaustion classification and precedence, and settle the reservation from the completed accounting record without changing successful responses.
- `runtime-configuration`: validate budget configuration and catalog-currency consistency at startup without adding an environment variable.
- `service-lifecycle`: state that the budget ledger adds no timers, handles, queues, or shutdown drain work and that consumption resets on restart.
- `token-accounting`: state that the accounting record's optional cost is the sole actual-cost source for settlement and that a missing cost means unknown, not zero.
- `deployment-pricing`: add a conservative projected cost for reservation that uses the same validated rates and request estimate without changing post-completion pricing.

## Impact

- Code: `src/domain/tenant-identity.ts`, a new budget ledger module, `src/domain/deployment-pricing.ts` for the projection helper, `src/http/chat-completions.ts`, `src/http/proxy-errors.ts`, `src/config.ts`/`src/app.ts`/`src/server.ts` wiring, and focused tests under `test/`.
- API: no successful response, SSE frame, status, or header changes. Adds one error classification: 429 `insufficient_quota` / `budget_exhausted`. No budget read or administration endpoint.
- Configuration: one optional `budget` field per tenant in `TENANT_KEYS`/`TENANT_KEYS_FILE`; no new environment variable. Existing registries without budgets load unchanged. Rolling back to a pre-budget binary requires removing `budget` fields because the previous validator rejects unknown tenant fields.
- Dependencies: none; Node.js built-ins only.
- Requirements: FR-012, FR-011, FR-009, SEC-001, SEC-003, ARC-003, NFR-001, NFR-002, NFR-003, NFR-005, TEST-001, TEST-002, PROC-001, PROC-002, PROC-003. Telemetry/audit delivery, counter persistence, Redis/rate limiting/cache, pricing/routing/resilience behavior changes, teams or key CRUD, guardrails, live providers, and performance optimization remain excluded.
