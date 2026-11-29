# provider-resilience Specification

## Purpose
Defines bounded resilience behavior for provider invocations, including retryability classification, retries, fallback, circuit breaking, timeout and cancellation propagation, idempotency limits, resource lifecycle, and operator configuration without live providers.

## Requirements

### Requirement: Normalized retryability classification

The gateway SHALL determine retryability solely from a normalized provider error's category and retryable flag. An error categorized as invalid_request SHALL never be retried. Provider SDK types, messages, status codes, headers, or payloads SHALL NOT influence retryability.

#### Scenario: Retryable normalized error

- **WHEN** an adapter fails with a normalized error whose retryable flag is true and category is not invalid_request
- **THEN** the failure is eligible for retry within the request attempt budget

#### Scenario: Non-retryable normalized error

- **WHEN** an adapter fails with retryable false or category invalid_request
- **THEN** the failure is not retried and is not used for fallback

#### Scenario: Provider detail is ignored

- **WHEN** a normalized error carries a provider-specific message or status detail
- **THEN** that detail does not change retryability classification

### Requirement: Bounded retry attempts

A client request SHALL perform at most a configured number of adapter invocations, with a default of 3, minimum of 1, and maximum of 5. Retries SHALL occur only for retryable failures and only while no response output is committed. There SHALL be no artificial delay or backoff between retry attempts.

#### Scenario: Retry within budget

- **WHEN** a retryable failure occurs and the attempt budget is not exhausted
- **THEN** the gateway performs another invocation of an eligible deployment

#### Scenario: Budget exhausted

- **WHEN** the configured attempt count has been reached
- **THEN** no further invocation occurs for that request

#### Scenario: No retry after output

- **WHEN** response output has already been committed
- **THEN** no retry is attempted

### Requirement: No retry after committed output

Once any response byte or SSE frame has been committed to the client, a subsequent adapter failure SHALL terminate the request without retry or fallback.

#### Scenario: Committed non-streaming response

- **WHEN** a response has been serialized and sent
- **THEN** a later failure cannot cause another adapter invocation

#### Scenario: Committed stream frame

- **WHEN** at least one SSE frame has been written
- **THEN** no retry or fallback occurs

### Requirement: Fallback after retry exhaustion

After retryable failures exhaust the attempt budget for one deployment, the gateway MAY invoke another eligible deployment by re-running eligibility and cost-aware selection while excluding failed or open-circuit deployments. Fallback SHALL NOT occur for non-retryable failures or committed output.

#### Scenario: Fallback to another deployment

- **WHEN** all attempts for the selected deployment fail retryably and another eligible deployment remains
- **THEN** the gateway selects and invokes that deployment within the same attempt budget

#### Scenario: No fallback after non-retryable failure

- **WHEN** a deployment fails with a non-retryable error
- **THEN** fallback to another deployment does not occur

#### Scenario: No fallback after committed output

- **WHEN** output has been committed before failure
- **THEN** fallback does not occur

### Requirement: No duplicate non-idempotent work

The gateway SHALL NOT invoke a second adapter after a request has committed output. Retries SHALL occur only while no output is committed, and ambiguous attempt outcomes SHALL fail closed rather than retry.

#### Scenario: Ambiguous timeout

- **WHEN** an attempt times out without confirmed cancellation
- **THEN** the request fails closed and no retry is performed

#### Scenario: Duplicate output prevented

- **WHEN** a retry could repeat work already visible to the client
- **THEN** the retry is not performed

### Requirement: Partial stream prevents duplicate work

If a stream has committed at least one frame, a later failure SHALL terminate the stream with one error frame and SHALL NOT retry or fallback.

#### Scenario: Partial stream failure

- **WHEN** a committed stream later fails
- **THEN** one error frame is emitted, no retry or fallback occurs, and the stream closes without DONE

### Requirement: Per-deployment circuit breaker

Each model deployment SHALL have an in-process circuit breaker keyed by deployment identity. Circuit state SHALL be owned by a registry created per application instance and SHALL NOT be stored in the deployment descriptor or a network client.

#### Scenario: State is per deployment

- **WHEN** one deployment fails repeatedly
- **THEN** only its circuit changes state

#### Scenario: Registry is per application

- **WHEN** two application instances are created
- **THEN** their circuit states are independent

### Requirement: Circuit state transitions

A circuit SHALL be closed during normal operation, open after a configured number of failures within a rolling window, and half-open after a configured reset timeout. A successful probe in half-open SHALL close the circuit; a failed probe SHALL reopen it.

#### Scenario: Closed opens after threshold

- **WHEN** failures reach the configured threshold within the failure window
- **THEN** the circuit becomes open

#### Scenario: Open becomes half-open

- **WHEN** the reset timeout elapses
- **THEN** the circuit becomes half-open and permits a bounded probe

#### Scenario: Half-open closes on success

- **WHEN** a probe succeeds
- **THEN** the circuit becomes closed

#### Scenario: Half-open reopens on failure

- **WHEN** a probe fails
- **THEN** the circuit becomes open again

### Requirement: Fail closed when all circuits are open

When every eligible deployment has an open circuit, the request SHALL fail with deployment_unavailable, consume no admission permit, and invoke no adapter.

#### Scenario: All circuits open

- **WHEN** all eligible deployments are open
- **THEN** no adapter is invoked and the outcome is deployment_unavailable

#### Scenario: Circuit failure precedes admission

- **WHEN** all circuits are open while admission is saturated
- **THEN** the outcome remains deployment_unavailable and no permit is consumed

### Requirement: Deadline propagation and cancellation

The request deadline and client cancellation SHALL propagate to every retry and fallback attempt. A deadline expiry or client abort SHALL cancel the active attempt and stop further retries or fallback.

#### Scenario: Deadline stops retries

- **WHEN** the deadline expires during a retryable failure
- **THEN** the active attempt is aborted and no further attempt occurs

#### Scenario: Client abort stops fallback

- **WHEN** the client aborts during a retryable failure
- **THEN** fallback does not occur

### Requirement: Bounded resilience resources

Resilience behavior SHALL introduce no network clients, queues, or workers. Circuit timers SHALL be bounded by deployment count, unrefed, and cleared during shutdown. No resilience work SHALL outlive the HTTP listener.

#### Scenario: Shutdown clears timers

- **WHEN** the listener closes
- **THEN** circuit timers are cleared and no retry or fallback work continues

#### Scenario: No unbounded queue

- **WHEN** retries or fallback occur
- **THEN** no queue grows beyond the configured attempt budget

### Requirement: Operator-configured resilience bounds

The gateway SHALL load resilience bounds from environment configuration with safe defaults and finite bounds. Attempt count, failure threshold, failure window, reset timeout, and half-open probe limit SHALL each have documented minimum and maximum values. Invalid configuration SHALL fail startup before an HTTP listener opens.

#### Scenario: Valid configuration starts

- **WHEN** all resilience settings are within bounds
- **THEN** the process starts and serves requests

#### Scenario: Invalid bound fails startup

- **WHEN** a resilience setting is outside its documented bound
- **THEN** startup fails before an HTTP listener opens
