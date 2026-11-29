# Spec Delta

## ADDED Requirements

### Requirement: Bounded retry and fallback at endpoint

The endpoint SHALL apply bounded retry and fallback around adapter invocation using the provider-resilience attempt budget. Retries SHALL occur only for retryable failures and only before output is committed. Fallback SHALL re-run eligibility and cost-aware selection over remaining deployments.

#### Scenario: Retryable failure is retried

- **WHEN** an adapter fails retryably before output is committed
- **THEN** the endpoint retries within the configured attempt budget

#### Scenario: No retry after committed output

- **WHEN** an adapter fails after output is committed
- **THEN** no retry or fallback occurs

#### Scenario: Fallback after exhaustion

- **WHEN** retries are exhausted for one deployment and another eligible deployment remains
- **THEN** the endpoint invokes that deployment

### Requirement: Circuit-aware endpoint selection

Endpoint selection SHALL treat open circuits as ineligible. When all deployments are ineligible due to open circuits, the endpoint SHALL return deployment_unavailable before admission and invoke no adapter.

#### Scenario: Open circuit is not invoked

- **WHEN** the selected deployment has an open circuit
- **THEN** it is not invoked and another eligible deployment may be selected

#### Scenario: All circuits open

- **WHEN** all deployments have open circuits
- **THEN** the outcome is deployment_unavailable and no adapter is invoked

### Requirement: Streaming retry and fallback commit boundary

For streaming requests, retry and fallback SHALL occur only before the first SSE frame is committed. After a frame is committed, failure SHALL emit one error frame and close without retry, fallback, or DONE.

#### Scenario: Pre-commit stream failure retries

- **WHEN** a streaming adapter fails retryably before its first frame
- **THEN** the endpoint may retry or fall back

#### Scenario: Post-commit stream failure terminates

- **WHEN** a streaming adapter fails after a frame is committed
- **THEN** one error frame is emitted and the stream closes without retry or DONE

### Requirement: Resilience respects admission permit

Retry and fallback attempts SHALL NOT consume additional admission permits. A request holds one permit for the full retry and fallback sequence.

#### Scenario: Retries do not consume permits

- **WHEN** a request retries or falls back
- **THEN** admission capacity remains unchanged beyond the original permit

### Requirement: Timeout and cancellation propagation

The endpoint SHALL propagate its request deadline and client cancellation to every resilience attempt. Deadline expiry or client abort SHALL cancel the active attempt and stop retries and fallback.

#### Scenario: Deadline stops resilience

- **WHEN** the deadline expires during a retryable failure
- **THEN** no further attempt or fallback occurs

#### Scenario: Client abort stops resilience

- **WHEN** the client aborts during a retryable failure
- **THEN** no further attempt or fallback occurs