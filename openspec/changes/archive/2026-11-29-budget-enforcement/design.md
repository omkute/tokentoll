# Design

## Context

See `proposal.md` for motivation and `specs/` for the required behavior. The relevant current state:

- The tenant registry (`TENANT_KEYS` or `TENANT_KEYS_FILE`) already validates tenants, roles, teams, and virtual keys, and is the only trusted source of tenant configuration. It is loaded before the HTTP listener opens and is rewritten atomically by key and team administration.
- `TenantContext` is frozen at authentication and carries `tenantId`, `keyId`, and optional `teamId`. Nothing client-supplied contributes to it.
- The router selects an initial deployment from the shared request estimate (`estimateRequestTokens`) after model resolution and before admission. Estimated cache-read tokens are always zero, and an omitted output limit is estimated at 8192 tokens.
- Admission is a synchronous check against 64 active invocations, taken immediately before the first adapter call. Retries and fallbacks share that one permit.
- Completed generations create one accounting record with an optional `cost` computed from actual validated usage and the selected deployment's rates. Partial streams, aborts, timeouts, and shutdown create no record.
- Pricing is pure integer micros with one ceiling rounding step, and the error table is a fixed map in `src/http/proxy-errors.ts`.

## Goals / Non-Goals

**Goals:**

- One tenant-scoped budget with deterministic reserve, settle, and release semantics.
- A reservation taken only after all existing pre-admission checks pass and before any adapter invocation.
- Settlement from the accounting record alone, with explicit unknown-cost and overage behavior.
- A small ledger seam that M8 can back with Redis without changing endpoint semantics.
- O(1), allocation-light, I/O-free hot-path operations.

**Non-Goals:**

- Key-, team-, or deployment-level budgets; periodic or resettable quotas.
- Budget administration endpoints, reporting, telemetry, or audit delivery.
- Durable counters, cross-process coordination, or distributed locking.
- Changes to pricing, routing, eligibility, retry, fallback, streaming, or response shapes.
- Performance tuning or benchmarks.

## Decisions

### Budget scope is the tenant only

The budget is one finite limit per tenant, derived only from `TenantContext.tenantId`.

- **Alternatives:** per-key budgets (requires key-level configuration and aggregation), per-team budgets (requires team-level configuration and raises ambiguous key/team precedence), global budget (breaks tenant isolation), or per-request limits (already covered by output limits).
- **Rationale:** FR-012 asks for approved budget boundaries and reconciliation, not a billing hierarchy. The tenant is the existing trust and persistence boundary, the registry already owns tenant records, and a single counter avoids a second scope-selection rule that could be spoofed.
- **Trade-off:** teams cannot have independent budgets. A key in a team consumes the tenant budget. This is stated in the `teams` delta and can be extended later without changing current semantics.

### Budget configuration lives in the tenant registry

Each tenant record gains one optional `budget: { currency, limitMicros }` object. Absence means unlimited in this slice.

- **Alternatives:** a new environment variable (cannot express per-tenant values cleanly and adds parsing surface), a separate budgets file (a second configuration source and lifecycle), or control-plane endpoints (budget CRUD is explicitly out of scope).
- **Rationale:** the registry is already validated, atomically rewritten, and loaded before the listener opens. Budgets survive key/team mutations because those mutations copy tenant records.
- **Trade-off:** changing a budget requires editing the registry and restarting. Currency must match the single catalog currency, validated at startup, because mixing currencies would make one integer limit meaningless.

### The ledger is an in-memory reservation ledger behind a narrow seam

The ledger holds one entry per tenant with a configured budget, created at startup. Each entry tracks `limitMicros`, `consumedMicros`, and `reservedMicros` as `BigInt`. The seam is:

- `reserve(tenantId, projectedMicros) -> reservation | undefined`
- `settle(reservation, actualMicros | undefined)`
- `release(reservation)`

Reservation is a synchronous check-and-mutate: `consumed + reserved + projected <= limit`. The returned reservation carries a private status so `settle` and `release` are idempotent and the first terminal outcome wins.

- **Alternatives:** checking consumption only after the response (permits unbounded overspend under concurrency), reserving at admission (no selected deployment or price yet), or reserving per attempt (retry and fallback amplify exposure).
- **Rationale:** a pre-invocation reservation is the only point where the gateway can both know a conservative price and prevent concurrent overspend. One reservation per request matches the existing one-permit-per-request model.
- **Trade-off:** reserved capacity is unavailable to other requests until settlement. The window is bounded by the 64-invocation cap because reservation and admission happen in the same synchronous segment.

### Enforcement point is after eligibility and credential resolution, before admission

The order becomes: authenticate → authorize → validate → resolve model → select initial deployment → resolve its credential → reserve → admission/closing check → invoke adapter. If admission or the closing check fails, the reservation is released before the response.

- **Alternatives:** reserve before eligibility (wastes reservations on requests that cannot run), reserve after admission (a denied request would hold a permit and could displace a valid one), or reserve inside the retry loop (double counting).
- **Rationale:** this preserves every existing precedence rule and makes `budget_exhausted` win over `gateway_busy`, while `deployment_unavailable` and `credential_unavailable` still win over the budget because no price or deployment exists to reserve against.
- **Trade-off:** a request that passes budget checks but then loses admission briefly holds a reservation; the release is synchronous, so the hold cannot outlive the response.

### Projection is conservative and separate from pricing

Projected micros use the existing request estimate and the initially selected deployment's rates:

```
numerator = inputTokens * max(inputRate, cacheReadRate) + outputTokens * outputRate
projected = ceil(numerator / 1_000_000)
```

`cacheReadTokens` is zero in the estimate, so pricing all estimated input at the higher of the two input-side rates bounds any actual cache mix. The projection uses `BigInt`, rounds up once, and returns no value if the result exceeds `Number.MAX_SAFE_INTEGER`. A request with no projection is denied rather than admitted with an under-estimate.

- **Alternatives:** use the input rate only (under-reserves when the cache-read rate is higher), use a flat worst-case cost (over-reserves and blocks small requests), or use actual usage (unknowable before invocation).
- **Rationale:** the estimate is already the single source of truth for routing and context bounds, and the max-rate rule makes the reservation an upper bound without a second tokenizer.
- **Trade-off:** cache-heavy requests over-reserve until settlement, and output is reserved at the requested limit even when the model stops early.

### Settlement uses actual cost, refunds the difference, and records overage

On completion, the endpoint settles once from `request.tokenAccounting.cost`:

- cost present → `consumed += cost.totalMicros`, `reserved -= projected` (refund the difference).
- cost absent but a completed record exists → `consumed += projected` (unknown cost consumes the full reservation).
- no completed record → `reserved -= projected` (full release).

If the actual cost exceeds the projection, consumption increases by the full actual cost without clamping to the limit or the reservation. Later requests are denied until restart. A present zero cost refunds the full reservation.

- **Alternatives:** cap actual at the reservation (silently under-bills), re-price at settlement (duplicates pricing and can drift), treat missing cost as zero (free requests on pricing failure), or reject overages (would fabricate a failure after a successful response).
- **Rationale:** the accounting record is the single priced artifact and already distinguishes unknown from zero. Allowing overage keeps accounting truthful; the reservation is a bound, not a cap.
- **Trade-off:** one request can push a tenant past its limit. This is bounded by one request's actual cost and is visible only through the next denial, not through the wire.

### Exhaustion is a deterministic 429 with a fixed envelope

Add `budget_exhausted` to the fixed error map as HTTP 429, type `insufficient_quota`, message `Tenant budget exhausted.`, `param: null`. It joins the existing precedence chain: 401 → 403 → boundary 400/404/413/415 → 503 `deployment_unavailable`/`credential_unavailable` → 429 `budget_exhausted` → 503 `gateway_busy`.

- **Alternatives:** 402 Payment Required (not in the current taxonomy and poorly supported by OpenAI clients), 403 (conflates authorization with billing), 503 (implies a transient outage and invites retries), or reusing `insufficient_quota` as both type and code (loses the distinction from provider quota failures).
- **Rationale:** 429 matches quota semantics and the existing rate-limit family, while the distinct code keeps local budget exhaustion separate from `upstream_rate_limited`. The message is fixed and contains no amount, currency, tenant, key, team, or deployment.
- **Trade-off:** clients must inspect `code`, not just the status, to distinguish budget exhaustion from upstream rate limiting. The response remains retryable in the sense that a later budget change or restart can admit it.

### Arithmetic and bounds

- Limits, rates, estimates, and costs are safe non-negative integers; all aggregation uses `BigInt` and comparisons are exact.
- A projection above `Number.MAX_SAFE_INTEGER` fails closed as `budget_exhausted`; no clamp or wrap.
- The ledger has at most one entry per tenant and never grows at request time.
- Reservation objects are request-scoped and released with the request; no timers, queues, workers, sockets, or handles are created.
- Finalization is idempotent, so a late settlement after release is a no-op.

### Restart and M8 compatibility

Consumption is process-lifetime memory and resets on restart; limits reload from the registry. The seam is intentionally storage-agnostic. An M8 Redis implementation would replace `reserve` with an atomic compare-and-set or Lua script and persist `consumed`/`reserved`, while `settle` and `release` keep the same semantics. Redis is not introduced now.

## Risks / Trade-offs

- **Restart forgives consumption** → documented operator behavior; limits still reload, and M8 can persist counters behind the same seam.
- **Reservation over-estimates cache-heavy traffic** → conservative by design; settlement refunds unused capacity immediately after completion.
- **One request can exceed the limit** → overage is recorded truthfully; the next request is denied. The exposure is bounded by one request's actual cost.
- **A crash between reserve and settle loses in-memory consumption** → accepted for M7; no durable billing claim is made.
- **Budget denial could mask admission saturation** → precedence is fixed and tested; `budget_exhausted` is intentional when the budget is the blocking condition.
- **Budget field breaks older binaries on rollback** → the previous validator rejects unknown tenant fields, so rollback requires removing `budget` fields first.

## Migration Plan

1. Add the optional `budget` field to tenant validation and the registry snapshot; existing registries load unchanged.
2. Add the projection helper and the in-memory ledger, then wire reservation and finalization into the endpoint after credential resolution.
3. Add the error mapping and startup currency check.
4. Deploy with no budgets configured; behavior is identical to today.
5. Add budgets tenant by tenant in the registry and restart. Monitor denials through the existing logs and the fixed error code.
6. Roll back by removing every `budget` field from the registry before running a pre-budget binary, then restart.

Operator workflow: budgets are edited in the registry file (or `TENANT_KEYS`), validated at startup, and require a restart. Consumption resets on every restart. There is no read or write endpoint in this slice.

## Verification approach

Focused tests cover:

- exact-fit allow, one-micro-short denial, zero-cost allow, zero-limit behavior;
- concurrent reservations at the 64-request bound, with no overspend and no lazy ledger growth;
- settlement below, at, and above the reservation; zero cost; unknown cost; idempotent settle/release; late settlement;
- release on adapter failure, timeout, client abort, and shutdown; streaming completion and abort;
- retry and fallback sharing one reservation;
- tenant isolation, team/key spoofing, and cross-tenant non-interference;
- registry validation, currency mismatch, restart reset, and unchanged behavior without budgets;
- fixed error envelope, precedence over `gateway_busy`, no adapter call, no permit consumption, and no financial or tenant detail in responses or logs;
- successful JSON and SSE parity, and no hot-path filesystem, network, timer, worker, queue, or handle use.

## Open Questions

- Should a later milestone make budgets periodic or scoped to keys/teams? This is deferrable and does not change the current specs or task breakdown.
