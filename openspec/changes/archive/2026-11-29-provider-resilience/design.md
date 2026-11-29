# Design

## Context

Eligibility, cost-aware selection, admission control, streaming cleanup, and deadline propagation already exist. The resilience slice adds adapter retry, fallback, and circuit state without changing request/response shapes or introducing persistence, network clients, or later milestones. See `proposal.md` for motivation and the delta specs for required behavior.

## Goals / Non-Goals

**Goals:**

- Keep resilience decisions pure where possible, deterministic, and testable with mock adapters.
- Reuse the existing admission permit, deadline, and stream-cleanup machinery.
- Make circuit state observable to eligibility without storing it in descriptors.
- Bound every retry, timer, and failure window.

**Non-Goals:**

- Health probes, availability polling, or provider SDK integration.
- Exact tokenization, budgets, telemetry, Redis, caching, or guardrails.
- Multi-node circuit sharing or persisted circuit state.

## Decisions

### Retryability stays in normalized errors

Retry policy consumes only `NormalizedProviderError.category` and `retryable`. `invalid_request` is never retried. The gateway never inspects messages, status codes, headers, or provider payloads. This preserves the provider boundary and keeps retry tests provider-neutral. Alternatives considered: category-only retry rules (rejected because adapters need to distinguish transient `provider_error` from permanent ones) and provider-specific retry hints (rejected because they leak provider details).

### Bounded retries use a global attempt budget with no delay

Each request gets a configured attempt budget defaulting to 3, minimum 1, maximum 5. Attempts are sequential and immediate; no sleep, timer, or backoff is added. Retries happen only for retryable failures and only while no output is committed. The existing admission permit covers the whole sequence, so retries cannot create new capacity or queue. Alternatives considered: per-deployment retry counts (rejected because they multiply attempts under fallback) and fixed backoff delays (rejected because they add timers and nondeterminism to tests).

### Retries apply to streams only before commit

A streaming attempt may be retried or replaced by fallback only before the first SSE frame is committed. After commit, the stream terminates with one error frame and no retry. The commit point is the first successful frame write, not the first adapter event. This prevents duplicate client-visible output and duplicate non-idempotent work. Alternatives considered: retrying by replaying buffered frames (rejected because it can duplicate side effects and complicates backpressure).

### Idempotency is enforced by commit boundaries

The gateway cannot know whether a provider performed side effects, so it treats a request as non-idempotent once output is committed. Before commit, retries are safe because no client-visible result exists. Ambiguous outcomes, such as a timeout without confirmed cancellation, fail closed instead of retrying. Future idempotency keys remain deferred. Alternatives considered: always retry timeouts (rejected because an unconfirmed timeout can duplicate work) and never retry streams (rejected because pre-commit retry is safe and useful).

### Fallback re-runs selection over remaining deployments

After retry exhaustion for one deployment, fallback selects another eligible deployment by re-running eligibility and cost-aware selection while excluding failed and open-circuit deployments. Fallback never occurs for non-retryable failures or committed output. A global attempt budget caps total invocations across retries and fallback. Alternatives considered: always fall back on first failure (rejected because it skips useful retries) and unlimited fallback chains (rejected because they violate bounded work).

### Circuit breakers are per deployment and in process

Each deployment has its own circuit breaker keyed by deployment identity. State lives in an application-instance registry, not in descriptors, adapters, or network clients. Per-deployment scope prevents one bad deployment from opening circuits for healthy siblings; per-provider grouping is deferred. Alternatives considered: per-provider circuits (rejected for this slice because deployments are the routing unit and credentials differ) and persisted/shared state (rejected because Redis is excluded before M8).

### Circuit state machine uses a rolling failure window

A closed circuit opens after a configured number of failures within a rolling window. After a reset timeout, it becomes half-open and permits a bounded number of probes. A successful probe closes it; a failed probe reopens it with the reset timeout. Thresholds, window, reset timeout, and half-open probe limit are operator configured. Alternatives considered: consecutive-failure counters (rejected because they ignore time and can stay open after old failures) and exponential reset backoff (deferred to a future ADR if operator needs it).

### Timeouts and cancellation use one signal per attempt

The request deadline and client cancellation propagate to every attempt through the existing abort signal. Deadline expiry or client abort cancels the active attempt and stops retries and fallback. A non-streaming request uses no timer beyond the existing request deadline; streaming keeps one timer per active stream. Alternatives considered: separate retry timers (rejected because they add lifecycle complexity and can outlive the request).

### Resource lifecycle adds no new clients or queues

Circuit timers are stored per deployment, unrefed, and cleared during shutdown. No queues, workers, or network clients are introduced. Graceful shutdown cancels outstanding attempts before clearing timers, so no resilience work outlives the listener. Alternatives considered: background circuit maintenance (rejected because it violates the no-background-work rule).

### Health and availability remain neutral

Only circuit state becomes real in this slice. Health and availability keep neutral defaults because no health probe or availability polling is implemented. This limits the slice to FR-008 while preserving eligibility and cost selection. Alternatives considered: implementing health probes now (rejected because they require provider integration and are outside this milestone).

### Operator configuration is environment-based

Resilience bounds load from environment variables with safe defaults and finite bounds. Invalid configuration fails startup before an HTTP listener opens, matching existing startup validation. Defaults are chosen for deterministic tests and low latency. Alternatives considered: catalog-embedded thresholds (rejected because they mix runtime policy with deployment descriptors).

## Risks / Trade-offs

- [No delay between retries can amplify load during provider degradation] → Mitigated by the global attempt budget, per-deployment circuits, and existing admission bound.
- [Per-deployment circuits may leave a failing provider's other deployments callable] → Accepted for this slice; per-provider grouping is deferred.
- [Ambiguous timeout handling fails closed and may reduce availability] → Accepted to avoid duplicate non-idempotent work.
- [Circuit timers add shutdown work] → Mitigated by unrefed timers and explicit cleanup.
- [Health remains neutral, so only circuit state protects against failures] → Accepted; health probes are later work.

## Migration Plan

1. Add resilience configuration parsing and validation.
2. Add circuit registry and wire it into deployment eligibility.
3. Add retry/fallback executor between selection and adapter invocation.
4. Update streaming path to use the same executor with the commit boundary.
5. Update tests for retry, fallback, circuit, cancellation, and cleanup.
6. Rollback is a code revert; there is no persisted state or schema migration.

## Open Questions

None that change the specs, approach, or task breakdown. Per-provider circuit grouping, health probes, retry backoff, and idempotency keys remain deferred.