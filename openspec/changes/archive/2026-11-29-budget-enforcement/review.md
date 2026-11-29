# Review: budget-enforcement

Implementation review for the apply session that implemented all 19 tasks of
this change. Nothing was committed; all changes are working-tree only.

## Verification

| Command                                                   | Exit | Result                                             |
| --------------------------------------------------------- | ---- | -------------------------------------------------- |
| `bun run check` (format, lint, typecheck, build, test)    | 0    | 866 pass / 0 fail / 6,264 expects / 42 files       |
| `openspec validate budget-enforcement --strict`           | 0    | `Change 'budget-enforcement' is valid`             |

Baseline before this change: 773 pass / 0 fail / 3,792 expects / 40 files.
The suite grew by 93 tests and 2,472 assertions across two new test files
(`test/budget-enforcement.test.ts`, `test/budget-endpoint.test.ts`) plus
additions to nine existing files; no test was removed or weakened.

## What was built

- **Registry (1.1–1.3):** optional frozen `budget { currency, limitMicros }`
  on `TenantRecord`, validated value-free in `buildRegistrySnapshot` and
  preserved across team mutations; startup check
  `assertBudgetCurrencyMatchesCatalog` in `src/app.ts` (source variable
  threaded from `src/server.ts`); README "Tenant budgets" section.
- **Projection and ledger (2.1–2.3):** pure `calculateProjectedCost` in
  `src/domain/deployment-pricing.ts` (input priced at `max(input, cacheRead)`,
  output at the output rate, 8192-token default, one `BigInt` ceiling, fails
  closed above `Number.MAX_SAFE_INTEGER`); new `src/domain/budget-ledger.ts`
  with `reserve`/`settle`/`release`/`inspect`/`size`, one entry per budgeted
  tenant created at construction, `#private` reservation status so the first
  terminal outcome wins, exact `BigInt` counters with no clamp.
- **Endpoint (3.1–3.5):** `src/http/chat-completions.ts` reserves the initial
  selection's projection after credential resolution and before
  closing/admission, releases on either denial, and finalizes exactly once in
  the handler's `finally` from `request.tokenAccounting`; `budget_exhausted`
  added to the fixed `ERRORS` map as 429 / `insufficient_quota` /
  `Tenant budget exhausted.` / `param: null`.
- **Isolation, parity, lifecycle (4.1–4.5):** trusted-tenant scope tests,
  JSON and SSE byte-parity with and without a budget, no budget state on the
  wire, no-I/O hot path (global-patch and source-scan checks), no ledger
  growth at request time, shutdown not waiting on the ledger, restart reset,
  README error-table row and "Budget enforcement" endpoint notes with fixed
  precedence.
- **ADR (5.1):** `docs/adr/0014-tenant-budget-reservation.md` registered as
  **proposed** under "Proposed decisions"; ADR-0011 remains uncreated and
  ADR-0012/0013 are untouched.

## Findings

No blocking findings. Points worth recording:

1. **Unknown-cost settlement fixture.** A record with no cost can only occur
   when the settlement total exceeds `Number.MAX_SAFE_INTEGER` while the
   projection still fits. The test therefore pairs an output rate of
   `Number.MAX_SAFE_INTEGER` with usage of 2,000,000 output tokens and a
   limit of 100,000,000,000,000 micros; the projection stays representable
   (8192 tokens at that rate) and the reservation is consumed in full.
2. **Fallback ordering is router-defined.** The router selects the cheaper
   projected cost first and only excludes a deployment after its second
   failure (`attempt >= maxAttempts - 2`), so the fallback test makes the
   cheaper (zero input rate) deployment fail twice and asserts the observed
   sequence `["secondary", "secondary", "primary"]` with a single
   reservation settled at the fallback's actual cost.
3. **Virtual-key secrets must round-trip through base64url.**
   `isCanonicalSecret` rejects non-canonical 43-character secrets, so test
   secrets other than `A`/`E` repeats end in a character whose value is a
   multiple of four (`"B".repeat(42) + "A"`, etc.).
4. **Streaming-capable adapters are required wherever a `stream: true`
   payload is injected**, otherwise eligibility fails with
   `deployment_unavailable` before the budget check; the wire-leak test uses
   the streaming fixture adapter for both payload shapes.
5. **Envelope leak checks avoid digits in headers.** Response headers carry
   `content-length` and `date`, so leak assertions check the body for digits
   (the fixed envelope contains none) and check header strings only for
   named identifiers and currency/unit terms.

## Scope adherence

Excluded items were not touched: no telemetry/audit, Redis, persisted
counters, budget CRUD, pricing/routing/resilience behavior changes,
guardrails, live providers, performance work, or response-shape change. No
new dependencies; Bun for tasks/tests, Node built-ins only in production code.
`opencode.jsonc` and `review-findings.md` were not modified.

## Deviations

- Endpoint behavior tests were placed in a new `test/budget-endpoint.test.ts`
  rather than extending an existing chat test file, because they need a
  budgeted tenant registry and priced deployments that `createTestApp` does
  not provide. `test/proxy-errors.test.ts` and `test/chat-errors.test.ts`
  carry the named Task 3.5 checks as specified.
- The tasks file has no separate "unknown usage" non-streaming case name
  beyond the completed-record-without-cost path; that path is covered by the
  unknown-cost test (Task 3.2) and by the zero-cost and release cases.
