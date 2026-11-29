# Spec Delta

## ADDED Requirements

### Requirement: Asynchronous telemetry enqueue at completion

The chat completions endpoint SHALL enqueue at most one telemetry event after a completed generation creates an accounting record, for both non-streaming and streaming paths. Enqueueing SHALL be synchronous and non-blocking, SHALL occur only for completed records, and SHALL NOT change responses, SSE frames, status codes, headers, error envelopes, or budget behavior.

#### Scenario: Non-streaming success enqueues once

- **WHEN** a non-streaming generation completes successfully
- **THEN** exactly one event for that completed record is enqueued and the JSON response is unchanged

#### Scenario: Streaming success enqueues once

- **WHEN** a streaming generation completes and creates a record
- **THEN** exactly one event is enqueued, including a record with unknown usage, and the SSE frames and order are unchanged

#### Scenario: Failed or aborted request enqueues nothing

- **WHEN** a request fails, a stream aborts, times out, disconnects, or is shut down
- **THEN** no event is enqueued and the existing error behavior is unchanged

#### Scenario: Telemetry failure cannot change the response

- **WHEN** the telemetry queue is full or the sink fails during a successful request
- **THEN** the client still receives the same status, body, frames, and headers with no new error classification

#### Scenario: No telemetry appears on the wire

- **WHEN** a response or SSE frame is produced for a telemetry-enabled request
- **THEN** it contains no telemetry event, counter, or sink detail

## MODIFIED Requirements

### Requirement: Sensitive data and lifecycle preservation

The proxy SHALL NOT log request/response content, headers, credentials, submitted values, or raw exceptions. It SHALL preserve health and graceful shutdown behavior and SHALL introduce no network clients or workers. Its only queue and background timer SHALL be the bounded usage telemetry pipeline, which is not per-response and performs no request-path I/O. A non-streaming response SHALL use no timer. A streaming response SHALL use at most one deadline timer per active stream and SHALL clear it on success, adapter failure, invalid output, client abort, deadline, and shutdown. The immediate default mock SHALL drain during shutdown; real upstream network deadlines remain future work.

#### Scenario: Sensitive paths remain quiet

- **WHEN** requests exercise success, validation failure, provider failure, unexpected exception, overflow, and streaming with sensitive sentinels in content and headers
- **THEN** captured logs contain none of the sensitive sentinels or raw exception data

#### Scenario: Production startup and shutdown include the proxy

- **WHEN** the built Node.js process serves a default completion and receives SIGINT or SIGTERM
- **THEN** health and completion behavior are correct, the listener closes within the configured grace period, and the process exits successfully

#### Scenario: Streaming cleanup releases timers

- **WHEN** a stream ends by completion, adapter error, client abort, deadline, or shutdown
- **THEN** its deadline timer is cleared and no work continues after the response is closed

#### Scenario: Telemetry adds no per-response timer or worker

- **WHEN** telemetry is enabled and requests complete
- **THEN** no per-response timer, worker, or network client is created and the only telemetry timer is the single unref'd flush timer
