# Review: deployment-pricing

## Outcome

All 16 tracked tasks were implemented in one apply session. No task was
deferred, narrowed, or accepted with an exception. The change is ready for
verification and archive review.

## Implementation summary

- Added `src/domain/deployment-pricing.ts` with a frozen `TokenCost`
  (`currency`, `unit: "micros"`, `totalMicros`) and a pure
  `calculateTokenCost(prices, usage)`.
- Pricing charges non-cached input at the input rate, cache-read input at the
  cache-read rate, and output at the output rate. It uses `BigInt` products, a
  single ceiling division `(numerator + 999_999n) / 1_000_000n`, and returns no
  cost above `Number.MAX_SAFE_INTEGER`.
- Invalid rates, malformed or cache-inconsistent usage, and unsupported or
  inconsistent currency/unit descriptors fail closed with no cost. No zero,
  estimate, clamp, or request error is substituted.
- Extended `TokenAccountingRecord` and its factory with one optional frozen
  `cost`. The factory freezes the nested value and leaves the input mutable.
- Wired non-streaming pricing after response usage validation and before record
  creation, and streaming pricing inside the successful-completion usage
  callback. Both use the deployment that actually completed, including retry
  and fallback winners.
- Added `test/deployment-pricing.test.ts` covering exact three-category
  fixtures, cache-read non-double-charging, all-cache and no-cache cases,
  rounding boundaries, present zero versus absent cost, safe-maximum and
  overflow behavior, large-product precision, inconsistent descriptors,
  trusted scope, retry/fallback winners, streaming/non-streaming parity,
  no-I/O and no-retained-state behavior, response/SSE/error parity, and
  immutability.
- Created proposed
  `docs/adr/0013-configured-post-completion-pricing.md` and linked it under
  proposed decisions. ADR-0011 was not created or reused; ADR-0012 was not
  reused.

## Verification

| Command | Exit | Result |
| --- | --- | --- |
| `bun run check` | 0 | 773 pass / 0 fail / 3,792 `expect()` calls across 40 files |
| `openspec validate deployment-pricing --strict` | 0 | Change is valid |
| `bun run build` | 0 | `tsc -p tsconfig.build.json` succeeded |
| Node/Bun parity fixture | 0 | Same JSON for exact, rounding, safe-maximum, overflow, and large-product cases |

Baseline before this change was 721 pass / 0 fail / 2,643 `expect()` calls
across 39 files. This change adds 52 tests, 1,149 `expect()` calls, and one test
file.

The Node/Bun parity check ran the built `dist/domain/deployment-pricing.js`
under `node` v26.7.0 and the TypeScript module under Bun 1.3.14. Both produced
identical results, including `BigInt` safe-maximum, overflow, and large-product
cases. The production build target remains ES2022 with Node 22-compatible
built-ins, and the pricing source has no runtime-specific branch.

## Review findings

- **Requirements:** The implementation matches the approved proposal, design,
  and all five spec deltas. Cost is attached only to the in-memory accounting
  record and never to response fields, SSE frames, status codes, or headers.
- **Security and tenancy:** Cost scope comes only from the trusted
  `TenantContext` and the selected deployment descriptor. Client-supplied
  tenant, deployment, currency, or rate values cannot alter it; extra request
  fields are rejected before pricing.
- **Concurrency and lifecycle:** Pricing is synchronous, O(1), and allocates only
  one frozen value per priced record. It performs no I/O, starts no timer,
  worker, or queue, retains no state, and does not affect circuit state,
  eligibility, catalog order, or adapter invocation counts.
- **Resource bounds:** Products, the sum, and ceiling division use `BigInt`.
  Unrepresentable totals are omitted rather than clamped or wrapped.
- **Performance:** No measurable effect on the data plane beyond one small
  integer calculation per completed request. The 5,000 RPS and p95 gateway
  overhead targets remain unverified benchmark objectives.
- **Residual risk:** Ceiling rounding can overstate a request by less than one
  micro. This is deliberate and recorded in ADR-0013; future budgets must treat
  the value as conservative.

No blocking defects, requirement conflicts, or unapproved scope were found.

## Rollback

Rollback is a code revert. This change adds no persisted state, schema,
configuration, migration step, dependency, API contract, or infrastructure
change. The proposed ADR link and review record can be reverted with the code.

## Open questions and deviations

- None. The approved cache-read billing, ceiling rounding, record extension, and
  no-cost-on-overflow decisions were implemented as pinned. The only environment
  note is that Node 22 was not installed locally; parity used Node v26.7.0
  against the ES2022/Node 22-compatible production build.
