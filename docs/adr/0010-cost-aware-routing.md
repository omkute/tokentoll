---
status: proposed
---

# ADR-0010: Cost comparison model and deterministic tie-break

Cost-aware routing compares eligible deployments by an estimated request cost
using their configured input, output, and cache-read token rates in
`micros_per_million_tokens`. The estimate uses input tokens equal to the sum of
each message's UTF-8 byte length plus four tokens per message, output tokens
equal to the supplied output limit or 8192 when omitted, and zero cache-read
tokens. All deployments in a catalog must share one currency and unit, validated
at catalog construction. When estimated costs are equal, the earliest validated
catalog position wins; provider identity, request content beyond the estimate,
randomness, and wall-clock time never decide.

## Considered Options

- Compare configured rates directly with floating-point currency values
  (rejected) because the shared unit already cancels and integer arithmetic
  avoids rounding.
- Add a separate non-cost preference field (rejected) because catalog order is
  already explicit operator configuration and keeps this slice minimal.
- Convert currencies at routing time (rejected) because no conversion model is
  supported and mixed currencies fail closed.

## Consequences

- Catalogs with mixed currency or unit fail startup before an HTTP listener
  opens.
- Health, availability, and circuit state remain neutral defaults; provider
  resilience stays a separate change.
- Exact tokenization, budgets, quotas, accounting, telemetry, and retries remain
  out of scope.

Requirements: FR-007, ARC-002. OpenSpec change: `cost-aware-routing`.