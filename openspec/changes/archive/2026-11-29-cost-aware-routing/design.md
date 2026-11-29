# Design

## Context

The current router in `src/domain/deployment-eligibility.ts` scans eligible deployments and returns the first eligible entry. Eligibility filtering, catalog validation, and HTTP wiring already exist from the archived `deployment-eligibility` change. This design changes only selection among eligible deployments and catalog validation needed to make that comparison valid. See `proposal.md` for motivation.

## Goals / Non-Goals

**Goals:**

- Make cost the primary basis for selecting among eligible deployments.
- Keep selection pure, deterministic, in-memory, and free of provider calls.
- Fail closed when rates cannot be compared consistently.
- Preserve eligibility precedence and existing HTTP behavior.

**Non-Goals:**

- Provider resilience, health probes, retries, fallback, or circuit behavior.
- Exact tokenization, budgets, quotas, accounting, telemetry, Redis, caching, guardrails, or live providers.
- Changing request or response shapes.

## Decisions

### Use configured micros as the cost signal

Cost comparison uses the existing `TokenPrices` fields directly: `currency`, `unit`, `input`, `output`, and `cacheRead`. For one request, the estimated cost is `inputRate * inputTokens + outputRate * outputTokens + cacheReadRate * cacheReadTokens`, compared in the common `micros_per_million_tokens` unit. The shared denominator cancels, so integer multiplication is sufficient and avoids floating-point rounding. A real currency conversion is not supported; all deployments in a catalog must share one currency and unit, validated at catalog construction.

### Estimate request tokens conservatively at selection time

The request does not carry exact token counts. Input tokens are estimated as the sum of UTF-8 byte lengths of message content plus four tokens per message for framing. Output tokens use `maxOutputTokens` when supplied, otherwise 8192, matching the endpoint's maximum content bound. Cache-read tokens are estimated as zero because no cache hit is known before execution. These estimates are request-derived and identical for every deployment, so they rank deployments without changing the comparison's determinism. They are deliberately conservative and do not claim actual token measurement; exact accounting remains M7 work.

### Keep health, availability, and circuit state neutral

Those resilience inputs are not implemented in this slice. The router does not accept them and applies a neutral default of available, healthy, and closed. No eligible deployment is excluded by them. This avoids inventing retry, timeout, fallback, or circuit behavior while preserving the future input shape conceptually.

### Use catalog order as the explicit non-cost preference

Non-cost preference is the deployment's validated position in the operator-configured catalog. After estimated cost is equal, the earliest catalog position wins. Provider identity, origin, adapter identifier, request content beyond the estimate, randomness, and wall-clock time never decide. Catalog order is treated as operator configuration and documentation, not as implicit object property or Map enumeration order. This is the smallest change consistent with the prior eligibility slice and avoids adding a new deployment field or configuration surface.

### Validate rate consistency at catalog construction

Descriptor validation already rejects missing, negative, fractional, unsafe, malformed, unsupported-currency, unsupported-unit, and provider-specific rates. Catalog construction additionally rejects mixed currency or mixed unit across deployments. These checks fail before an HTTP listener opens, producing path-based diagnostics without values. Selection therefore never sees incomparable rates.

### Keep selection behind the existing router boundary

`createDeploymentRouter` continues to expose `select(requirements)` returning `{ deployment, adapter } | undefined`. The HTTP handler continues to call it with capabilities and the context estimate. No HTTP, streaming, admission, or response behavior changes. The router remains pure and performs no adapter invocation or I/O.

## Risks / Trade-offs

- **Conservative output estimate can overstate cost for short outputs** → All deployments are compared with the same estimate, so ranking remains valid; exact accounting is deferred to M7.
- **Catalog order as preference can be mistaken for implicit insertion order** → Documented as operator configuration and enforced through an explicit validated index, not object or Map enumeration.
- **Mixed-currency catalogs that were previously accepted now fail startup** → Intended fail-closed behavior; operators must use one currency per catalog.
- **Neutral resilience defaults mean no protection is added** → Explicitly excluded; provider resilience remains a separate change.

## Migration Plan

1. Update catalog validation to reject mixed currency or unit.
2. Update router selection to compare estimated cost and tie-break by catalog position.
3. Update tests for cheapest selection, tie-breaking, malformed and inconsistent rates, and parity.
4. Rollback is a code revert; there is no persisted state or schema migration.

## Open Questions

None that change the specs, approach, or task breakdown. Exact tie-breaking beyond catalog position, currency conversion, and non-cost preference fields remain deferred to a future ADR if operator requirements change.