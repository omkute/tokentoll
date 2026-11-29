---
status: proposed
---

# ADR-0015: Bounded asynchronous usage telemetry to an append-only JSONL file

Completed token accounting records leave the request path through one bounded,
failure-isolated pipeline to one in-repo sink:

- **Source and event.** Exactly one event is derived from each completed
  `TokenAccountingRecord` — never from a failure, partial, aborted, timed-out,
  disconnected, or shut-down request. The event carries the fixed envelope
  `{version: 1, type: "usage"}` plus only the record's trusted `tenantId`,
  `keyId`, optional `teamId`, `deploymentId`, `stream`, optional `usage`, and
  optional `cost`. Values are copied verbatim; usage and price are never
  recomputed, and an absent cost stays absent.
- **Enqueue point.** The request handler's single outer finalization block
  enqueues once per completed record alongside budget settlement. Enqueueing is
  O(1), performs no I/O, never awaits, and cannot throw, so responses, SSE
  frames, statuses, headers, and error classifications are unchanged.
- **Pipeline bounds.** One fixed-capacity FIFO (1024 events), batches of at most
  64 events, a 250 ms flush interval, and at most one in-flight write. A single
  unref'd flush timer is armed only while events are pending. Each serialized
  event is bounded at 8 KiB.
- **Delivery guarantee.** At-most-once. A full queue drops the newest event; a
  rejected batch is counted and discarded; nothing is retried or replayed.
- **Sink.** One optional append-only JSON Lines file opened through
  `node:fs/promises` in append mode with owner-only mode `0600`, before the
  HTTP listener opens. `USAGE_TELEMETRY_FILE` opts in; absence means no queue,
  timer, handle, or file. One batched append contains whole lines.
- **File cap.** A fixed 64 MiB bound. A batch that would exceed it is dropped
  whole and counted; the gateway never truncates, rotates, or deletes the file.
  An operator restart against a rotated or replaced file resumes from its
  current size.
- **Reconciliation.** A frozen in-process snapshot exposes only `enqueued`,
  `delivered`, `dropped`, `failed`, and `queued`. One fixed count-only
  diagnostic is emitted per failed batch and one count-only summary at close.
  No identifiers, amounts, paths, prompts, completions, or credentials are
  logged.
- **Shutdown.** On graceful shutdown the pipeline stops enqueueing, cancels the
  flush timer, drains the bounded remainder in at most 16 writes, closes the
  sink once, and marks late events dropped. Listener closure and exit status
  keep their existing behavior.

This is the smallest option that satisfies FR-013 and ARC-003 with ADR-0004:
it keeps telemetry off the request path, adds no external service or
dependency, and makes overload, failure, growth, and shutdown explicit and
testable.

## Considered Options

- Keep records in an in-process sink (rejected) because it delivers nowhere and
  leaves no operator-visible reconciliation source.
- Add an HTTP collector, Redis stream, or OTLP exporter (rejected) because it
  adds a network client and an availability dependency to the data plane and
  crosses the deferred transport decision.
- Use an unbounded queue, block on the sink, or retry with backoff (rejected)
  because each violates the non-blocking and bounded contracts or multiplies
  load against a failing disk.
- Drop the oldest event on overflow (rejected) because it reorders delivery and
  complicates batch accounting; drop-newest keeps order and discards the
  arrival the queue could not accept.
- Rotate or truncate at the cap (rejected) because naming, retention, and
  destructive behavior are out of scope; a hard stop is operator-visible and
  never destroys data.

## Consequences

- At-most-once delivery loses events on a full queue, sink failure, crash, or
  file cap. Loss is counted, not hidden; there is no replay or acknowledgement.
- A full file stops telemetry until an operator restarts with a rotated file;
  retention and rotation remain operational responsibilities.
- Tenant identifiers, deployment identifiers, and costs are persisted in one
  owner-only file. This is the only tenant-identifying artifact introduced by
  this slice, and it is never exposed on the wire or in logs.
- Multiple processes appending to one file are not coordinated; POSIX append
  keeps each batch contiguous, but no shared-file or multi-node claim is made.
- A sink that hangs during drain delays listener closure until the existing
  `SHUTDOWN_GRACE_MS` timeout, producing the existing non-zero shutdown result.
- Live counters are visible only in-process until a later approved observation
  capability exists.
- Timestamps, correlation IDs, a versioned consumer schema, outcome events for
  failed requests, and any transport beyond the local file remain future work.

Requirements: FR-009, FR-011, FR-012, FR-013, SEC-001, SEC-003, ARC-003,
NFR-001, NFR-003, NFR-005, TEST-001, TEST-002, PROC-001, PROC-002, PROC-003.
OpenSpec change: `async-usage-telemetry`.
