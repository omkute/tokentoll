---
status: proposed
---

# ADR-0014: Tenant-scoped in-memory budget reservation with conservative projection

A tenant may declare one optional `budget` — a supported ISO currency and a
non-negative integer `limitMicros` — in the tenant registry. The gateway keeps
one in-process counter per budgeted tenant, fixed at startup from the validated
registry, and enforces it only on `/v1/chat/completions`:

- **Projection.** After authentication, authorization, boundary validation,
  model resolution, eligibility, and credential resolution — and before the
  closing and admission checks — the gateway prices the request estimate with
  the pure `calculateProjectedCost` helper: estimated input at the greater of
  the input and cache-read rates, estimated output at the output rate (8192
  tokens when the limit is omitted), rounded up once with `BigInt`. A
  projection that is unknown or above `Number.MAX_SAFE_INTEGER` fails closed as
  a denial.
- **Reservation.** `reserve` is a synchronous check-and-mutate that adds the
  projection to the tenant's reserved amount only if consumed plus reserved
  plus projection fits the limit; otherwise it returns `undefined` and the
  request is denied with the fixed 429 `insufficient_quota` /
  `budget_exhausted` envelope before any admission permit is taken and before
  any adapter call. One reservation covers the whole request: retries and
  fallbacks reuse it, and a denial loses the race to `deployment_unavailable`,
  `credential_unavailable`, and the boundary errors but beats `gateway_busy`.
- **Settlement.** The single accounting record of a completed generation
  finalizes the reservation exactly once: a present cost consumes itself and
  refunds the difference, a completed record without cost consumes the full
  reservation, and any other outcome — adapter failure, invalid output,
  deadline, disconnect, shutdown, or a closing/admission denial — releases it
  in full. Overage is recorded unclamped.
- **Isolation and lifecycle.** Scope derives only from the trusted
  `TenantContext.tenantId`; body, header, query, path, key, and team
  identifiers never select a counter, and a team key consumes its tenant's
  budget. Tenants without a budget receive an inert unlimited reservation, so
  their behavior is unchanged. Counters are process-local `BigInt` integers
  with no I/O, timer, worker, queue, or telemetry on the hot path and reset on
  restart; a budget whose currency differs from the single catalog currency
  fails startup before the listener opens.

This is the smallest enforcement boundary that satisfies FR-012's deterministic
allow/deny behavior without telemetry delivery, persistence, Redis, or any
response-shape change.

## Considered Options

- Persist counters or share them through Redis (rejected) because FR-012 asks
  for deterministic in-process behavior first; a durable or distributed ledger
  can replace the seam later without changing the endpoint contract.
- Budget per key, team, or model (rejected) because the tenant is already the
  trust, persistence, and catalog-currency boundary, and a second
  scope-selection rule would be spoofable and would multiply counters.
- Deny on unknown cost or clamp overage to the limit (rejected) because
  failing closed protects the boundary while clamping would hide real
  consumption and let later requests pass a limit that was already exceeded.
- Reserve per attempt or per fallback (rejected) because one request must hold
  at most one reservation, or retries would multiply the hold and deny
  concurrent load that actually fits.

## Consequences

- A projection is an upper bound, not a price: a cheap request can be denied
  when the ceiling alone does not fit, and a completed record without cost
  consumes the full reservation.
- Actual cost above the reservation is recorded unclamped, so the tenant is
  denied until restart even though the ledger never persists; restart resets
  consumption and reloads the same configured limit.
- The ledger is per app instance and process-local: multi-node deployments
  cannot share a budget until a storage-backed implementation of the same
  `reserve`/`settle`/`release` seam exists.
- Startup fails closed on a currency mismatch, so changing a budget requires
  removing the budget fields first during rollback.

Requirements: FR-012, FR-011, FR-009, SEC-001, SEC-003, ARC-003, NFR-001,
NFR-002, NFR-003, NFR-005, TEST-001, TEST-002, PROC-001, PROC-002, PROC-003.
OpenSpec change: `budget-enforcement`.
