# Proposal

## Why

M5 eligibility and cost-aware selection are implemented, but provider failures are still handled as one-shot calls: there are no bounded retries, fallback, circuit state, or normalized retryability policy. FR-008 requires resilience behavior, and the ADR register still defers retry/fallback idempotency and circuit thresholds. This slice completes that behavior with deterministic mock providers only.

## What Changes

- Add a provider-resilience capability for bounded retry, fallback, circuit breaking, timeout/cancellation propagation, idempotency policy, and operator configuration.
- Classify retryability through normalized provider errors only: category plus retryable flag, never provider details.
- Add bounded retry attempts with no artificial delay, a global per-request attempt budget, and no retry after output is committed.
- Define fallback after retry exhaustion by re-running eligibility and cost-aware selection over remaining eligible deployments, without invoking a second adapter after committed output.
- Add in-process, per-deployment circuit breakers with closed/open/half-open transitions, rolling failure window, reset timeout, half-open probe limits, and fail-closed behavior when every deployment is open.
- Replace cost-aware routing's neutral circuit default with real circuit state while keeping health and availability neutral and preserving eligibility and cost selection.
- Propagate the request deadline to every attempt, stop retry/fallback on client abort, and clean up timers, iterators, and permits.
- Add operator bounds for attempt counts and circuit thresholds through environment configuration.
- Exclude budgets/quotas/token accounting, telemetry/audit delivery, Redis/rate limiting/cache, guardrails, live provider SDKs, routing scoring changes beyond circuit eligibility, and performance optimization.

## Capabilities

### New Capabilities

- `provider-resilience`: retryability classification, bounded retries, fallback, circuit breaking, idempotency, timeout/cancellation, resource lifecycle, and operator bounds.

### Modified Capabilities

- `provider-neutral-contracts`: clarify retryability classification and provider-neutral error handling.
- `model-deployments`: clarify that circuit state is runtime state keyed by deployment identity, not a descriptor field.
- `deployment-eligibility`: add circuit-state eligibility and fallback selection exclusion.
- `cost-aware-routing`: replace the neutral circuit default with real circuit state.
- `openai-chat-completions`: add retry, fallback, circuit, timeout, cancellation, and no-duplicate-output behavior.
- `service-lifecycle`: add circuit timer cleanup and cancellation of outstanding resilience work during shutdown.

## Impact

- Code: `src/domain/provider-contracts.ts`, `src/domain/deployment-eligibility.ts`, `src/domain/deployment-catalog.ts`, `src/domain/model-deployment.ts`, `src/http/chat-completions.ts`, `src/http/sse.ts`, `src/app.ts`, tests, and configuration.
- API: no request/response shape changes; existing `deployment_unavailable`, `upstream_*`, and `gateway_busy` outcomes remain, with bounded retry/fallback before them.
- Dependencies: none; all state remains in-process with deterministic mock providers.
- Requirements: FR-007, FR-008, NFR-001, NFR-002, NFR-003, NFR-004, NFR-005, ARC-001, ARC-002, TEST-001, TEST-002, PROC-001.
- ADR: add a task to propose ADR-0011 for retry/fallback idempotency and circuit thresholds; do not create it now.