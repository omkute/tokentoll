# Tasks

## 1. Budget configuration

- [x] 1.1 Add the optional tenant `budget` object to tenant registry validation, accepting only a supported ISO currency and a safe non-negative integer `limitMicros`, and preserving it across registry rewrites; verify with registry tests for valid, absent, malformed, negative, fractional, unsafe, unknown-field, and preserved-across-mutation cases in `test/tenant-identity.test.ts` and `test/teams-identity.test.ts`.
- [x] 1.2 Reject startup when a budget currency differs from the single deployment catalog currency, before any listener opens, with a value-free diagnostic; verify with app and process-startup tests in `test/app.test.ts` and `test/server-startup.test.ts`.
- [x] 1.3 Document the tenant budget field, its currency constraint, restart semantics, and rollback requirement in `README.md`; verify the documented registry example loads and the documented rollback step is accurate.

## 2. Projection and ledger

- [x] 2.1 Add a pure projected-cost helper that prices estimated input at the greater of the input and cache-read rates, estimated output at the output rate, rounds up once with `BigInt`, and fails closed above the safe integer range; verify with `test/deployment-pricing.test.ts` cases for cache-read dominance, omitted output limit, zero rates, fractional micros, unsafe totals, and purity.
- [x] 2.2 Implement the in-memory reservation ledger seam with synchronous `reserve`, idempotent `settle`, and idempotent `release`, one entry per budgeted tenant created at startup, and exact `BigInt` aggregation; verify with a new `test/budget-enforcement.test.ts` covering exact fit, one-micro short, zero cost, zero limit, concurrent reservations at the admission bound, no lazy growth, and first-outcome-wins.
- [x] 2.3 Add settlement arithmetic for cost below, at, and above the reservation, present zero cost, unknown cost, and late settlement after release; verify with ledger tests that consumption and reserved amounts match each case without clamp or wrap.

## 3. Endpoint enforcement

- [x] 3.1 Reserve the projected cost after eligibility and credential resolution and before the closing/admission checks, releasing the reservation when either check denies; verify with endpoint tests that a denied request consumes no permit, invokes no adapter, and that a budget denial precedes `gateway_busy`.
- [x] 3.2 Finalize each reservation exactly once from the completed accounting record: settle from a present cost, consume the reservation when a completed record has no cost, and release when no record exists; verify with non-streaming tests for success, adapter error, invalid output, and unknown usage.
- [x] 3.3 Finalize streaming reservations at the terminal outcome so completion settles, a usage-less completed stream consumes, and abort, deadline, or shutdown releases; verify with streaming tests covering each path and asserting no frame or `[DONE]` changes.
- [x] 3.4 Confirm retries and fallbacks reuse one reservation and one admission permit; verify with retry/fallback tests that reservation counts and consumption do not multiply per attempt.
- [x] 3.5 Add the fixed `budget_exhausted` error mapping (429, type `insufficient_quota`, message `Tenant budget exhausted.`, `param: null`) and its precedence; verify with `test/proxy-errors.test.ts` and `test/chat-errors.test.ts` that the envelope is exact and contains no amount, currency, tenant, key, team, or deployment.

## 4. Isolation, parity, and lifecycle

- [x] 4.1 Prove budget scope derives only from the trusted tenant: verify with tests that body, header, query, path, key, and team identifiers cannot select another counter, that team-assigned keys consume the tenant budget, and that one tenant's exhaustion leaves another tenant unaffected.
- [x] 4.2 Prove response parity: verify with JSON and SSE tests that successful responses, frames, statuses, and headers are byte-identical with and without a budget, and that no budget state appears on the wire.
- [x] 4.3 Prove the hot path is in-memory and bounded: verify with tests that reservation and settlement perform no filesystem, network, timer, worker, queue, or handle operation, that the ledger never grows at request time, and that shutdown does not wait on it.
- [x] 4.4 Prove restart semantics: verify with a restart test that consumption resets to zero while the configured limit reloads unchanged.
- [x] 4.5 Update the README error table and endpoint behavior notes with the budget classification and precedence; verify the documented error matches the emitted envelope.

## 5. Architecture record

- [x] 5.1 Propose ADR-0014 for tenant-scoped in-memory budget reservation, conservative projection, settlement, and restart semantics, register it in `docs/adr/README.md`, and verify the ADR number is 0014 and that ADR-0011, ADR-0012, and ADR-0013 are untouched.

## 6. Integration verification

- [x] 6.1 Run `bun run check` and confirm every quality gate passes with the new tests.
- [x] 6.2 Run `openspec validate budget-enforcement --strict` and confirm exit 0.

## Workflow follow-up

- Update the roadmap implementation status after the change is archived.
- Sync the delta specs into the main specs and archive the change once review and verification are approved.
