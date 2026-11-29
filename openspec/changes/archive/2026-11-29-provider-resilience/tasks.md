# Tasks

## 1. Configuration and validation

- [x] 1.1 Add resilience environment configuration for attempt count, failure threshold, failure window, reset timeout, and half-open probe limit with documented defaults and bounds; verify `bun test test/config.test.ts` covers valid and invalid values.
- [x] 1.2 Fail process startup before opening an HTTP listener when resilience configuration is invalid; verify `bun test test/server-startup.test.ts`.

## 2. Circuit breaker registry

- [x] 2.1 Implement an in-process per-deployment circuit breaker state machine with injected time and bounded timers; verify unit tests cover closed, open, half-open, success, failure, and reset transitions.
- [x] 2.2 Create a per-application circuit registry keyed by deployment identifier and expose state to eligibility; verify open circuits make deployments ineligible.
- [x] 2.3 Clear circuit timers and cancel outstanding probes during shutdown; verify `bun test test/server-stream-shutdown.test.ts` and lifecycle tests.

## 3. Retry and fallback executor

- [x] 3.1 Implement a bounded retry executor for non-streaming invocations using the global attempt budget and normalized retryability; verify retryable failures retry and non-retryable failures do not.
- [x] 3.2 Implement fallback selection that excludes failed and open-circuit deployments and re-runs eligibility and cost-aware selection; verify fallback occurs only after retry exhaustion.
- [x] 3.3 Implement pre-commit retry and fallback for streaming invocations; verify partial streams are not retried.
- [x] 3.4 Enforce no retry or fallback after output is committed; verify committed non-streaming and streaming failures terminate without another invocation.
- [x] 3.5 Propagate deadline and cancellation to every attempt and stop retries/fallback on expiry or client abort; verify timeout and abort tests.

## 4. HTTP integration

- [x] 4.1 Wire the retry/fallback executor into chat completion handling while preserving one admission permit for the whole sequence; verify `bun test test/chat-concurrency.test.ts`.
- [x] 4.2 Preserve existing error mapping and `deployment_unavailable` when all deployments are ineligible or open; verify `bun test test/chat-errors.test.ts`.
- [x] 4.3 Preserve streaming commit boundary, single error frame, no DONE, and cleanup; verify `bun test test/chat-stream.test.ts`.
- [x] 4.4 Verify circuit state does not appear in responses or logs; verify sensitive-data tests.

## 5. Tests for required behaviors

- [x] 5.1 Add deterministic mock adapters simulating retryable, non-retryable, timeout, partial-stream, and circuit-transition failures; verify no live provider calls.
- [x] 5.2 Add tests proving no duplicate non-idempotent work after committed output; verify invocation counts and output.
- [x] 5.3 Add tests for bounded attempts and absence of retry storms under repeated failures; verify attempt counts and circuit openings.
- [x] 5.4 Add tests for partial-stream handling and cleanup of timers, iterators, and permits.
- [x] 5.5 Add streaming and non-streaming parity tests for retry, fallback, and circuit behavior.

## 6. Documentation and architectural decision

- [x] 6.1 Document resilience configuration, defaults, bounds, retry/fallback rules, circuit behavior, and exclusions in `README.md`; verify documented behavior matches specs.
- [x] 6.2 Add a task or follow-up to propose ADR-0011 for retry/fallback idempotency and circuit thresholds; do not create the ADR in this change.

## 7. Integration verification

- [x] 7.1 Run `bun run check` and `openspec validate provider-resilience --strict`; report exact formatting, lint, typecheck, test, build, and validation results.
- [x] 7.2 Review implementation for sensitive logging, secret exposure, admission accounting, timer and listener lifecycle, and startup failure paths; record findings and follow-ups.