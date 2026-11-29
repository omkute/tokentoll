# usage-telemetry Specification

## Purpose
Defines how completed token accounting records leave the request path through a bounded asynchronous pipeline to an append-only local sink, including event shape, ordering, overload and failure behavior, reconciliation counters, file bounds, and shutdown drain.

## Requirements

### Requirement: Event derivation from accounting records

The gateway SHALL derive at most one usage telemetry event from each completed token accounting record. An event SHALL contain only a fixed version and usage event type plus the record's tenant ID, key ID, optional team ID, deployment ID, `stream` flag, optional normalized usage, and optional cost. No event SHALL be derived from any other source or fabricated when no record exists.

#### Scenario: Non-streaming record yields one event

- **WHEN** a non-streaming generation completes and creates an accounting record
- **THEN** exactly one telemetry event is created from that record with the same tenant, key, optional team, deployment, `stream: false`, usage, and cost values

#### Scenario: Streaming record yields one event

- **WHEN** a streaming generation completes and creates an accounting record
- **THEN** exactly one telemetry event is created from that record with `stream: true` and the recorded usage and cost values

#### Scenario: Unknown usage stays absent

- **WHEN** a completed stream creates a record without usage
- **THEN** the event contains no usage counts and no cost rather than zero or estimated values

#### Scenario: No record yields no event

- **WHEN** a request creates no accounting record because it failed, was partial, aborted, timed out, disconnected, or was shut down
- **THEN** no telemetry event is created for it

### Requirement: Append-only sink delivery

When telemetry is enabled, the gateway SHALL deliver events to one append-only local file sink as JSON Lines, one JSON object per line, preserving enqueue order. When telemetry is disabled, the gateway SHALL deliver no event and create no sink file. The sink SHALL be opened before the HTTP listener opens and SHALL be closed during shutdown.

#### Scenario: Enabled sink appends events

- **WHEN** telemetry is enabled and an event is delivered
- **THEN** the sink file gains one JSON object line for that event

#### Scenario: Disabled telemetry writes nothing

- **WHEN** telemetry is not configured and requests complete
- **THEN** no sink file is created, no event is retained, and no telemetry timer or handle exists

#### Scenario: Sink file is owner-only

- **WHEN** the sink file is created
- **THEN** its permissions do not grant access to other users

### Requirement: Non-blocking event enqueue

Completion SHALL enqueue an event without awaiting delivery. The request path SHALL perform no sink write, no filesystem wait, and no unbounded work, and an enqueue SHALL never throw into or alter a response.

#### Scenario: Slow sink does not delay completion

- **WHEN** a generation completes while the sink write is slow or pending
- **THEN** the response is sent without waiting for that write

#### Scenario: Sink failure does not change the response

- **WHEN** the sink rejects or fails a write during a request
- **THEN** the request's status, body, SSE frames, and headers are unchanged

#### Scenario: Enqueue has no I/O

- **WHEN** a completed record is enqueued
- **THEN** no filesystem, network, or timer operation occurs on the request path

### Requirement: Bounded queue and batching

The pipeline SHALL use a fixed-capacity queue and a fixed maximum batch size. It SHALL flush on reaching the batch threshold or after a fixed interval, whichever occurs first, and SHALL keep at most one sink write in flight. A flush timer SHALL be unref'd and scheduled only while events are pending.

#### Scenario: Batch size is never exceeded

- **WHEN** many events are pending
- **THEN** every sink write contains no more than the fixed maximum batch size of events

#### Scenario: Threshold flush

- **WHEN** pending events reach the batch threshold
- **THEN** a batch is written without waiting for the interval

#### Scenario: Interval flush

- **WHEN** fewer than a batch of events are pending and the interval elapses
- **THEN** the pending events are written as one batch

#### Scenario: Order is preserved

- **WHEN** events are enqueued in sequence and delivered across multiple batches
- **THEN** the sink receives them in enqueue order with no reordering

#### Scenario: Idle pipeline holds no timer

- **WHEN** the queue is empty
- **THEN** no flush timer remains scheduled

### Requirement: Overload and sink failure policy

The pipeline SHALL never block or grow without bound. When the queue is full, the newest event SHALL be dropped and counted. When a sink write fails, that batch SHALL be lost and counted as failed, and later events SHALL still be attempted. The pipeline SHALL NOT retry a dropped event or a failed batch.

#### Scenario: Full queue drops the newest event

- **WHEN** the queue is at capacity and another event is enqueued
- **THEN** the new event is dropped, the drop is counted, and the request is unaffected

#### Scenario: Failed batch is counted

- **WHEN** a sink write rejects
- **THEN** every event in that batch is counted as failed and none is retried

#### Scenario: Delivery continues after a failure

- **WHEN** a sink write fails and later events are enqueued
- **THEN** later batches are still attempted

#### Scenario: No duplicate delivery

- **WHEN** a batch is written
- **THEN** its events are not written again by a retry or replay

### Requirement: Reconciliation counters

The pipeline SHALL maintain bounded process-local counters for enqueued, delivered, dropped, and failed events and the current queue depth. A read-only snapshot SHALL expose only those numeric counters and SHALL NOT include tenant, key, team, deployment, cost, usage, prompt, completion, credential, or header values.

#### Scenario: Delivery counters advance

- **WHEN** events are enqueued and delivered
- **THEN** the enqueued and delivered counters reflect those events and queue depth returns to zero

#### Scenario: Drop and failure counters advance

- **WHEN** events are dropped for capacity and a batch fails
- **THEN** the dropped and failed counters reflect exactly those events

#### Scenario: Snapshot exposes no sensitive values

- **WHEN** an operator or test reads the counter snapshot
- **THEN** it contains only numeric counters and no tenant, key, deployment, cost, usage, or payload value

### Requirement: Bounded event size

Each serialized telemetry event SHALL be bounded by a fixed maximum size. An event that exceeds it SHALL be dropped and counted, and no partial or oversized line SHALL be written.

#### Scenario: Oversized event is dropped

- **WHEN** an event's serialized form exceeds the fixed maximum size
- **THEN** it is not written, it is counted as dropped, and the request is unaffected

#### Scenario: Normal event fits one line

- **WHEN** an event is within the maximum size
- **THEN** it is written as exactly one JSON object line

### Requirement: Sink file size bound

The sink file SHALL have a fixed maximum size. Once appending a batch would exceed that size, the gateway SHALL write no part of that batch, count its events as dropped, and perform no truncation, rotation, or deletion. An operator restart with a rotated file SHALL allow delivery to resume.

#### Scenario: Cap reached drops the batch atomically

- **WHEN** the sink file is at or near its maximum size and a batch is flushed
- **THEN** no partial line is written and the batch's events are counted as dropped

#### Scenario: Restart with a rotated file resumes delivery

- **WHEN** the process restarts after the previous file was rotated or replaced
- **THEN** new events append from the new file's current size

### Requirement: Shutdown drain and sink close

On graceful shutdown the pipeline SHALL stop accepting new events, cancel the flush timer, attempt to write the remaining bounded queue, close the sink, and leave no pending background work. The drain SHALL complete within the existing shutdown grace period and SHALL NOT change listener closure or exit status behavior.

#### Scenario: Queue drains before close

- **WHEN** shutdown begins with pending events
- **THEN** the pipeline writes the bounded remaining events before closing the sink

#### Scenario: Timer is cancelled

- **WHEN** shutdown closes the pipeline
- **THEN** no flush timer remains scheduled

#### Scenario: Close is idempotent

- **WHEN** the pipeline is closed more than once
- **THEN** the sink is closed once and later closes are no-ops

#### Scenario: Late events are dropped

- **WHEN** an event is enqueued after the pipeline has closed
- **THEN** it is dropped and counted, and no write is attempted

### Requirement: Telemetry secrecy and field allowlist

Telemetry events and their diagnostic output SHALL contain only approved accounting fields. They SHALL NOT contain prompts, completions, message content, credentials, authorization headers, request bodies, or arbitrary provider payloads, and logs SHALL NOT contain tenant, key, team, deployment, cost, or usage values.

#### Scenario: Event fields are limited

- **WHEN** an event is serialized
- **THEN** its keys are limited to the approved accounting and envelope fields

#### Scenario: Logs stay value-free

- **WHEN** telemetry drops, fails, drains, or closes
- **THEN** any emitted diagnostic contains counts only and no identifier, amount, or payload
