# token-accounting Specification

## Purpose
Attributes normalized provider token usage to the trusted tenant, key, and selected deployment context for a completed generation, exposing the result as an in-memory request-scoped value without persistence, telemetry delivery, pricing, or budgets.

## Requirements

### Requirement: Token accounting record

For every completed generation, the gateway SHALL create one frozen in-memory token accounting record attributed to the trusted tenant ID, key ID, optional team ID, and selected deployment ID. The record SHALL contain the normalized usage when one was validated, and SHALL contain no usage counts when usage was unknown. It SHALL NOT be serialized into any response or header.

#### Scenario: Non-streaming completion creates a record

- **WHEN** a non-streaming generation completes successfully with validated normalized usage
- **THEN** one frozen token accounting record is created with the trusted tenant ID, key ID, optional team ID, selected deployment ID, `stream: false`, and that usage

#### Scenario: Streaming completion creates a record

- **WHEN** a streaming generation completes successfully
- **THEN** one frozen token accounting record is created with the trusted tenant ID, key ID, optional team ID, selected deployment ID, `stream: true`, and the validated usage if a usage event was emitted

#### Scenario: Unknown usage is not fabricated

- **WHEN** a stream completes successfully without a usage event
- **THEN** the accounting record contains no token counts rather than zero or estimated counts

#### Scenario: Record is not exposed

- **WHEN** any generation succeeds or fails
- **THEN** the response and headers contain no token accounting record

### Requirement: Trusted accounting scope

Token accounting scope SHALL be derived only from the trusted tenant context established by authentication and the selected deployment established by routing. Client-supplied tenant, key, team, or deployment identifiers SHALL NOT establish or alter accounting scope.

#### Scenario: Client-supplied tenant is ignored

- **WHEN** a request body or header contains a tenant, key, team, or deployment identifier
- **THEN** accounting scope remains derived from the authenticated key and selected deployment

#### Scenario: Spoofed scope does not change attribution

- **WHEN** a client supplies another tenant's or deployment's identifier
- **THEN** the accounting record still attributes usage to the authenticated tenant and selected deployment

### Requirement: Usage source and validation

Token accounting SHALL use normalized provider usage from generation responses and stream events only. Input, output, and cache-read token counts SHALL be safe non-negative integers, and cache-read tokens SHALL NOT exceed input tokens. Missing, malformed, or inconsistent usage SHALL NOT create an accounting record and SHALL follow the existing invalid provider response path.

#### Scenario: Malformed non-streaming usage

- **WHEN** a non-streaming response has missing, negative, fractional, unsafe, or cache-inconsistent usage
- **THEN** no accounting record is created and the response is `invalid_provider_response`

#### Scenario: Malformed streaming usage

- **WHEN** a streaming usage event has missing, negative, fractional, unsafe, or cache-inconsistent usage
- **THEN** no accounting record is created and the stream ends with `invalid_provider_response`

#### Scenario: Valid usage is attributed

- **WHEN** normalized provider usage passes validation
- **THEN** accounting uses exactly those input, output, and cache-read counts

### Requirement: Partial and terminated streams

Incomplete, aborted, timed-out, errored, client-disconnected, or shut-down streams SHALL NOT create a token accounting record. A stream that completes successfully without a usage event SHALL create one record with unknown usage. No token count SHALL be inferred or fabricated for any incomplete stream.

#### Scenario: Client abort before completion

- **WHEN** a stream is cancelled before completion
- **THEN** no token accounting record is created and no counts are fabricated

#### Scenario: Deadline expiry

- **WHEN** the request deadline expires during streaming
- **THEN** no token accounting record is created

#### Scenario: Shutdown termination

- **WHEN** graceful shutdown aborts an active stream
- **THEN** no token accounting record is created

#### Scenario: Adapter error mid-stream

- **WHEN** an adapter fails after committing output
- **THEN** no token accounting record is created

### Requirement: In-memory and bounded accounting

Token accounting record creation SHALL be in-memory and request-scoped. It SHALL NOT perform synchronous or asynchronous disk or network writes, telemetry delivery, persistence, or queueing, and SHALL introduce no timers, workers, handles, unbounded collections, or dependencies. A separate telemetry pipeline MAY read a completed record and enqueue a copy of it without changing accounting.

#### Scenario: No I/O on accounting

- **WHEN** a generation completes
- **THEN** accounting record creation performs no filesystem, network, or timer operation

#### Scenario: No growth after request completion

- **WHEN** requests complete, abort, or fail
- **THEN** no accounting state remains beyond the request lifecycle

#### Scenario: Telemetry consumes a copy

- **WHEN** an enabled telemetry pipeline reads a completed record
- **THEN** it enqueues a copy, accounting performs no I/O, and the record is unchanged

### Requirement: Response parity

Token accounting SHALL NOT change OpenAI-compatible request handling, response fields, SSE frames, status codes, or headers. Existing usage fields SHALL remain unchanged.

#### Scenario: Non-streaming response unchanged

- **WHEN** accounting is enabled for a successful non-streaming request
- **THEN** the JSON response shape and values remain the same

#### Scenario: Streaming frames unchanged

- **WHEN** accounting is enabled for a successful streaming request
- **THEN** SSE frames and their order remain the same

### Requirement: Optional computed cost on accounting records

A token accounting record SHALL contain at most one optional frozen `cost` value. The value SHALL contain the configured `currency`, `unit: "micros"`, and a safe non-negative integer `totalMicros`. It SHALL be present only when validated usage produced a cost. Its absence SHALL mean no cost was computed, not that the cost was zero.

#### Scenario: Validated usage carries a cost

- **WHEN** an accounting record is created from validated usage and a successful pricing calculation
- **THEN** the record contains one frozen cost value with the configured currency, `unit: "micros"`, and the computed total

#### Scenario: Unknown usage carries no cost

- **WHEN** an accounting record is created without usage
- **THEN** the record contains no cost value and no zero amount

#### Scenario: Pricing failure carries no cost

- **WHEN** validated usage exists but pricing fails closed because the descriptor is inconsistent or the total is unrepresentable
- **THEN** the record contains no cost value and the usage remains recorded

#### Scenario: Computed zero is present

- **WHEN** validated usage is priced at zero rates
- **THEN** the record contains a cost value whose total is zero micros

#### Scenario: Cost is immutable and not exposed

- **WHEN** an accounting record with a cost is created and the response is sent
- **THEN** the cost is frozen and neither the response nor any header contains it

### Requirement: Accounting cost as the settlement source

The accounting record's optional `cost.totalMicros` SHALL be the sole actual-cost source for budget settlement. Its absence SHALL mean the actual cost is unknown, not zero. Settlement SHALL read the cost once at completion and SHALL NOT recompute, estimate, or infer a cost from usage, prices, or the reservation.

#### Scenario: Present cost settles exactly

- **WHEN** a completed accounting record carries a cost of 600 micros
- **THEN** budget settlement consumes 600 micros and no other value

#### Scenario: Absent cost is unknown

- **WHEN** a completed accounting record has no cost
- **THEN** settlement treats the cost as unknown and consumes the full reservation

#### Scenario: Settlement does not reprice

- **WHEN** settlement runs for a completed generation
- **THEN** it does not read deployment prices or recompute cost from usage

### Requirement: Telemetry event source and settlement isolation

A completed token accounting record SHALL be the sole source of usage telemetry events, and telemetry SHALL NOT change record creation, attribution, usage, cost, budget reservation, or budget settlement. Enqueuing telemetry SHALL NOT modify the record, its frozen values, or the outcome of a request.

#### Scenario: Record values are copied unchanged

- **WHEN** a completed record is turned into a telemetry event
- **THEN** the event carries the record's tenant, key, optional team, deployment, `stream`, usage, and cost values unchanged

#### Scenario: Accounting is unaffected by telemetry failure

- **WHEN** the telemetry sink fails or the queue is full
- **THEN** the accounting record and its values are still created exactly as before

#### Scenario: Budget settlement is unaffected

- **WHEN** a completed record settles or releases a budget reservation
- **THEN** settlement uses the record's cost exactly as before and does not depend on telemetry delivery

#### Scenario: No record means no event

- **WHEN** a request creates no accounting record
- **THEN** no telemetry event is created for that request
