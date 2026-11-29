# Design

## Context

Token accounting already creates one frozen request-scoped `TokenAccountingRecord` from validated normalized usage and the trusted tenant/deployment context. Deployment descriptors already carry validated `TokenPrices`, and catalog construction already rejects mixed currency or unit. This slice adds the smallest real pricing step: a pure calculation that turns validated usage plus the selected deployment's rates into an integer cost, attached to the existing accounting record. See `proposal.md`.

## Goals / Non-Goals

**Goals:**

- Compute one deterministic configured-currency cost for completed, attributed usage.
- Use only the selected deployment's validated `TokenPrices`.
- Use exact integer arithmetic, an explicit rounding rule, and bounded results.
- Keep unknown usage, malformed usage, and pricing failure distinct from a computed zero.
- Preserve every response, SSE frame, status, and header.
- Keep pricing O(1), in-memory, dependency-free, and off any delivery path.

**Non-Goals:**

- Budgets, quotas, enforcement, or allow/deny decisions.
- Token-accounting changes beyond one optional cost field.
- Telemetry, audit delivery, persistence, Redis, rate limiting, caching, guardrails, live providers, routing/resilience changes, and performance optimization.
- Provider-specific pricing, external rate tables, currency conversion, or network lookups.
- Per-category cost breakdowns or reporting surfaces.

## Decisions

### Extend the accounting record with one optional frozen cost

`TokenAccountingRecord` gains `readonly cost?: TokenCost`, where `TokenCost` contains `currency`, `unit: "micros"`, and `totalMicros`. The record factory freezes the nested cost. The token-accounting spec's closed shape is extended by an explicit delta requirement.

Options considered:

- **Separate frozen `TokenCostRecord` linked by identity or reference** (rejected): it preserves token-accounting's current purpose but duplicates tenant, key, and deployment identity, adds a second request property, and creates a link-consistency obligation with no offsetting benefit. Cost cannot exist independently of the usage it prices.
- **Compute cost on demand from the record and catalog** (rejected): it requires the deployment to stay reachable after the request and makes the record an incomplete accounting artifact.
- **Extend the record** (recommended): one atomic frozen artifact per completed generation, no second decorator, no drift between usage and cost, and a small explicit spec delta.

### Use the deployment descriptor's validated prices only

Rates come from `TokenPrices` (`currency`, `unit: "micros_per_million_tokens"`, `input`, `output`, `cacheRead`). No provider-specific rate fields, environment overrides, external tables, or network calls. No currency conversion. Catalog validation already requires a supported three-letter currency, the exact unit, non-negative safe integer rates, and one currency/unit across the catalog. Pricing re-checks at its own boundary because a hand-built descriptor can bypass catalog construction; any failure produces no cost.

### Charge non-cached input, cache-read input, and output separately

The exact cost in micros is:

```
exactMicros =
  ((inputTokens - cacheReadTokens) * inputRate +
   cacheReadTokens * cacheReadRate +
   outputTokens * outputRate) / 1_000_000
```

Options considered:

- **Charge all input at the input rate and cache-read additionally at the cache-read rate** (rejected): normalized input includes cached input, so this double charges cached tokens. It only makes sense if cache-read were additive, which the neutral contract does not allow.
- **Add a new neutral "uncached input" field** (rejected): redundant contract surface; the subtraction is exact because validation already enforces `cacheReadTokens <= inputTokens`.
- **Charge non-cached input at the input rate and cache-read at the cache-read rate** (recommended): matches the meaning of the existing fields and avoids double billing.

Routing estimates are unchanged. The cost-aware estimate uses `cacheReadTokens = 0`, so it never double charges, and it remains a pre-request comparison signal. Post-completion pricing is a separate calculation over actual usage.

### Round up once to whole micros

`totalMicros = ceil(exactMicros)`, rounded once on the total.

Options considered:

- **Floor** (rejected): understates by up to one micro, which is unacceptable for budget-relevant cost.
- **Half-up** (rejected): can understate and introduces a non-obvious tie rule.
- **Per-category ceiling** (rejected): can overstate by up to three micros and makes the total depend on category partitioning.
- **Ceiling once on the total** (recommended): never understates, overstates by less than one micro, and is deterministic.
- **Exact rational or fractional micros** (rejected): complicates integer budgets and downstream representation for sub-micro precision that has no configured unit.

A computed zero stays zero. A present zero cost is different from an absent cost.

### Use exact integer arithmetic with a safe-integer result bound

Products of safe integers can exceed `Number.MAX_SAFE_INTEGER`, so the calculation uses `BigInt` for the products, sum, and ceiling division: `(numerator + 999_999n) / 1_000_000n`. If the resulting total exceeds `BigInt(Number.MAX_SAFE_INTEGER)`, pricing returns no cost. It never clamps, wraps, truncates, or approximates.

Options considered:

- **Number arithmetic with pre-checks** (rejected): more branches, easier to miss a product, and intermediate products are still inexact.
- **Reject at descriptor validation only** (rejected): token counts are runtime values, so a rate bound cannot prove the product is safe.
- **BigInt with a final safe-integer check** (recommended): exact products, one explicit result bound, and no new dependency. Magnitudes are tiny for BigInt (at most roughly `2.4e32` from safe-integer inputs), so the operation stays O(1).

### Treat unknown usage and pricing failure as no cost

No cost is produced when usage is absent, malformed, cache-inconsistent, when the descriptor is inconsistent, or when the total is unrepresentable. The usage is still recorded when it was validated. Zero is never substituted for unknown usage and no estimate or default rate is used. Pricing never throws into the success path, so it cannot turn a successful generation into an error response.

### Compute at record creation from the winning deployment

Non-streaming pricing runs after response usage validation and before record creation. Streaming pricing runs in the successful-completion usage callback. Both read the `deployment` variable that actually produced the completion, so retry and fallback winners are priced correctly. Pricing does not re-run eligibility or selection, does not change circuit state, and does not invoke adapters.

### Keep pricing pure, O(1), and response-neutral

`calculateTokenCost(prices, usage)` is a pure synchronous function with no I/O, timers, workers, queues, global collections, or dependencies. It allocates one frozen cost value per priced record. No pricing state survives the request. The handler attaches the cost to `request.tokenAccounting` only; response bytes, SSE frames, status codes, headers, and error envelopes are untouched.

## Risks / Trade-offs

- **Ceiling can overstate by less than one micro per request** → Chosen deliberately because understating budget-relevant cost is worse; future budgets must treat the value as conservative.
- **Cache-read billing depends on a semantic reading** → The neutral contract states input includes cached input, so subtracting cache-read is the only non-double-charging formula; this is flagged for approval.
- **Extending the accounting record couples pricing to accounting** → The field is optional, narrow, and computed by a separate module; the token-accounting delta is explicit.
- **Overflow silently yields no cost** → Catalog validation and realistic token counts make it rare; a future telemetry slice may count omissions, which is out of scope here.
- **The default mock uses zero rates** → Its cost is a present zero; formula and rounding tests must use non-zero fixtures to distinguish computed zero from absent cost.

## Migration Plan

1. Add `src/domain/deployment-pricing.ts` with `TokenCost` and a pure `calculateTokenCost`.
2. Extend `TokenAccountingRecord` and its factory with the optional frozen cost.
3. Wire non-streaming and streaming record creation to the winning deployment's prices.
4. Add focused tests for exact fixtures, cache-read treatment, rounding boundaries, zero versus unknown, safe-integer bounds, inconsistent rates, trusted scope, no I/O, and response parity.
5. Add a task to propose ADR-0013.
6. Rollback is a code revert; there is no persisted state, schema, configuration, or API contract change.

## Open Questions

- Confirm the cache-read billing rule: non-cached input at the input rate and cache-read input at the cache-read rate.
- Confirm ceiling rounding to whole micros rather than floor or half-up.
- Confirm extending `TokenAccountingRecord` rather than adding a separate linked record.
- Confirm that an unrepresentable total yields no cost rather than failing the request.
- Confirm that a per-category cost breakdown is deferred.
