# Proposal

## Why

M7 has not started. The gateway already normalizes provider usage and attributes it to OpenAI-compatible responses, but it has no token-accounting seam that attributes that normalized usage to the trusted tenant, key, and selected deployment context established by authentication and routing. FR-011 requires usage attribution to tenant, key, request, and deployment; FR-013 and ADR-0004 require request completion not to wait on telemetry persistence. This slice builds the smallest real accounting seam: an in-memory, request-scoped record created from normalized provider usage and trusted request context, with no pricing, budgets, telemetry delivery, persistence, or queue.

## What Changes

- Add a `token-accounting` capability for request-scoped token accounting records derived from normalized provider usage and trusted request context.
- Validate normalized usage in `provider-neutral-contracts` so cache-read tokens cannot exceed input tokens, in addition to existing safe non-negative integer validation.
- Attribute each completed non-streaming and streaming generation to the tenant ID, key ID, optional team ID, and selected deployment ID derived only from trusted contexts.
- Create accounting records only from normalized provider usage in generation responses or stream events; never from client-supplied identifiers, estimates, or fabricated counts.
- Treat missing, malformed, or inconsistent usage deterministically: no accounting record is created and the existing `invalid_provider_response` path applies.
- Reuse the existing stream sequence validator and partial-usage semantics. A completed stream without a usage event produces one record with unknown usage (no token counts). Incomplete, aborted, timed-out, errored, client-disconnected, or shut-down streams produce no token accounting record.
- Keep accounting in memory and request-scoped: no synchronous disk or network write, no telemetry delivery, no persistence, no queue, no new timer, worker, handle, dependency, or response shape/header change.
- Preserve existing OpenAI-compatible usage fields and all response/SSE framing.
- Add a task to propose ADR-0012 recording the request-scoped in-memory accounting seam and trusted-context attribution. ADR-0011 remains reserved for resilience idempotency/circuit thresholds.
- Exclude budgets/quotas, price calculation and billing, telemetry/audit delivery, Redis/rate limiting/cache, guardrails, live providers, routing/resilience changes, and performance optimization.

## Capabilities

### New Capabilities

- `token-accounting`: request-scoped token accounting records derived from normalized provider usage and trusted request context, including partial-usage and termination behavior.

### Modified Capabilities

- `provider-neutral-contracts`: require normalized usage validation to reject cache-read tokens greater than input tokens.
- `openai-chat-completions`: attribute completed generations to trusted tenant, key, and deployment context through an in-memory accounting record without changing responses.
- `tenant-identity`: state that token accounting scope derives only from the trusted tenant context and selected deployment, never from client-supplied identifiers.
- `model-deployments`: state that the selected deployment's stable identifier is the attribution target for token accounting.
- `service-lifecycle`: state that token accounting adds no timers, workers, handles, queues, or shutdown drain work in this slice.

## Impact

- Code: `src/domain/provider-contracts.ts`, a new `src/domain/token-accounting.ts`, `src/http/chat-completions.ts`, `src/http/sse.ts`, `src/app.ts` request decoration, and focused tests.
- API: no request or response shape or header changes; accounting records are in-memory and not serialized.
- Dependencies: none; Node built-ins only.
- Requirements: FR-009, FR-011, FR-013, NFR-001, NFR-002, NFR-003, NFR-005, SEC-001, SEC-003, ARC-003, TEST-001, TEST-002, PROC-001, PROC-002. Budgets, pricing, telemetry delivery, Redis, guardrails, and live providers remain excluded.