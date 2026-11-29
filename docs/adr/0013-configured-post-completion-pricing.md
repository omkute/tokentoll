---
status: proposed
---

# ADR-0013: Configured post-completion cost with ceiling rounding and safe-integer bounds

After a generation completes with validated normalized usage, the gateway
computes at most one cost from the selected deployment's validated `TokenPrices`
and attaches it to the request-scoped `TokenAccountingRecord`. Non-cached input
is charged at the input rate, cache-read input at the cache-read rate, and output
at the output rate, so cached input is not double charged:

```
exactMicros =
  ((inputTokens - cacheReadTokens) * inputRate +
   cacheReadTokens * cacheReadRate +
   outputTokens * outputRate) / 1_000_000
```

Products, the sum, and ceiling division use `BigInt`. The exact total is rounded
up once to whole micros with `(numerator + 999_999n) / 1_000_000n`; a computed
zero stays a present zero. If the total exceeds `Number.MAX_SAFE_INTEGER`, or if
usage or the descriptor is malformed or inconsistent, no cost is produced. The
gateway never clamps, wraps, approximates, substitutes zero, or fails the
request because of pricing. Only the deployment that actually completed the
generation is priced, including retry and fallback winners.

Pricing is pure, synchronous, O(1), in-memory, and response-neutral. It performs
no disk or network write, telemetry delivery, persistence, queueing, timer,
worker, or global collection, and introduces no dependency. Budgets, quotas,
enforcement, per-category breakdowns, and delivery remain out of scope.

## Considered Options

- Charge all input at the input rate and add cache-read at the cache-read rate
  (rejected) because normalized input already includes cached input, so that
  formula double charges cached tokens.
- Floor or round half-up to whole micros (rejected) because either can understate
  budget-relevant cost; per-category ceiling was rejected because it overstates
  by up to one micro per category and makes the total partition-dependent.
- Use `Number` arithmetic with pre-checks (rejected) because intermediate
  products of safe integers are inexact and easier to miss than a final `BigInt`
  bound.
- Fail the request or clamp on an unrepresentable total (rejected) because
  pricing must not turn a successful generation into an error or record a value
  it cannot represent.
- Add a separate linked cost record (rejected) because cost cannot exist
  independently of the usage it prices, and a second artifact creates a
  link-consistency obligation without benefit.

## Consequences

- Ceiling rounding may overstate a request by less than one micro; future
  budgets must treat the value as conservative.
- Cache-read billing depends on the neutral contract's meaning that input
  includes cached input.
- An unrepresentable total yields no cost rather than an error, so omission is
  silent until a future telemetry slice counts it.
- Rollback is a code revert; there is no persisted state, schema,
  configuration, or API contract change.

Requirements: FR-011, FR-007, FR-009, ARC-002, ARC-003, NFR-001, NFR-002,
NFR-003, NFR-005, SEC-001, SEC-003, TEST-001, TEST-002, PROC-001, PROC-002.
OpenSpec change: `deployment-pricing`.
