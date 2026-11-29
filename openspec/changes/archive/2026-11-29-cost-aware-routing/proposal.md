# Proposal

## Why

M5 eligibility filtering is implemented, but selection still chooses the first eligible deployment in catalog order and ignores configured prices. FR-007 and ARC-002 require eligible deployments to be compared by their consistent token rates, with any non-cost preference made explicit and deterministic. This slice completes selection behavior without adding provider resilience or later milestones.

## What Changes

- **BREAKING** for catalog construction callers: deployment catalogs now fail closed when eligible cost comparison cannot be performed consistently, including mismatched currency or unit across deployments.
- Add cost-aware selection inside the existing deployment router: after eligibility filtering, compare eligible deployments by an estimated request cost derived from configured input, output, and cache-read token rates.
- Define a conservative request-cost estimate using available selection-time token estimates: input bytes plus framing, the supplied output limit or 8192 when omitted, and zero cache-read tokens when no cache hit is known.
- Replace catalog-order-first selection with lowest estimated cost, using the validated catalog position as the deterministic tie-break. Prices, provider identity, request content beyond the estimate, randomness, and time do not otherwise affect selection.
- Preserve all eligibility inputs: capability, context, enablement, adapter operation support, credential references, and the existing conservative context estimate. Health, availability, and circuit state remain neutral defaults because resilience is not implemented.
- Preserve tenant and key authorization at the HTTP boundary; selection does not trust or consume a client-supplied tenant identifier and does not change authentication or permission behavior.
- Add startup/catalog validation for malformed, missing, inconsistent, or unsupported price rates and invalid non-cost ordering inputs.
- Preserve streaming and non-streaming parity: both paths use the same eligibility and cost-aware selection with their respective capability requirements.
- Exclude retries, fallback, circuit breaking, health probes, budgets, quotas, token accounting, telemetry, Redis, guardrails, live providers, and performance optimization.

## Capabilities

### New Capabilities

- `cost-aware-routing`: cost comparison, conservative token estimates, deterministic tie-breaking, and no-eligible behavior for eligible deployment sets.

### Modified Capabilities

- `deployment-eligibility`: selection changes from first eligible in catalog order to lowest estimated cost after eligibility, with deterministic tie-breaking.
- `model-deployments`: clarify and strengthen consistent token-price validation, including malformed, missing, and cross-deployment inconsistent rates.
- `openai-chat-completions`: selection after eligibility uses cost-aware routing while preserving the existing endpoint, response, streaming, and error behavior.

## Impact

- Code: `src/domain/deployment-eligibility.ts`, `src/domain/deployment-catalog.ts`, related tests, and possibly `src/http/chat-completions.ts` only if router inputs change.
- API: no request or response shape changes; existing `deployment_unavailable` behavior remains.
- Dependencies: none; selection stays in-memory with no network or persistence.
- Requirements: FR-007, ARC-001, ARC-002, NFR-001, TEST-001, PROC-001. FR-008 and M7–M10 capabilities stay out of scope.