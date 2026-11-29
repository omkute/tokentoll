# Design

## Context

See `proposal.md` for motivation. Current state that shapes the approach:

- `src/domain/token-accounting.ts` defines a frozen `TokenAccountingRecord` with `tenantId`, `keyId`, optional `teamId`, `deploymentId`, `stream`, optional `usage`, and optional `cost`. Records exist only for completed generations; terminated streams and failures create none.
- `src/http/chat-completions.ts` assigns the record at two sites: the non-streaming success branch before `reply.send`, and the streaming completion callback before `streamChatCompletion` returns. The request handler's outer `finally` runs once per admitted request and already finalizes the budget reservation from `request.tokenAccounting`.
- No telemetry exists. `createApp` uses `logger: false`, so diagnostics today are limited to fixed `console.error` messages. The app owns an `onClose` hook that disposes the circuit registry; the chat plugin owns a `preClose` hook that aborts active streams.
- `src/config.ts` validates every startup variable before `createApp`, and `src/server.ts` opens listeners only after configuration and registry initialization succeed. `src/domain/json-file-storage.ts` shows the existing bounded file-read and atomic-write conventions.
- Runtime is Node.js 22 in production and Bun for tests; providers are mock adapters; no external services or dependencies are available in this milestone.

Constraints: FR-013 and ARC-003 with ADR-0004 require delivery off the request path; NFR-001, NFR-003, and NFR-005 require explicit bounds and bounded shutdown; SEC-001 and SEC-003 forbid sensitive payloads in logs and cross-tenant state; PERF-001 and PERF-002 remain unverified, so this slice makes no throughput claim.

Two accepted requirements conflict with any queue- or file-based delivery and are therefore modified in the deltas rather than silently contradicted: `token-accounting` *In-memory and bounded accounting* (record creation stays I/O-free while a separate pipeline may read a completed record) and `openai-chat-completions` *Sensitive data and lifecycle preservation* (the only added queue and background timer belong to the bounded telemetry pipeline and are not per-response).

## Goals / Non-Goals

**Goals:**

- Move completed accounting records off the request path through one small, bounded, failure-isolated pipeline.
- Ship one real, inspectable in-repo sink without an external service, schema framework, or dependency.
- Make overload, sink failure, file growth, and shutdown deterministic and testable.
- Keep every request-path behavior byte-identical to the current implementation.

**Non-Goals:**

- Exactly-once delivery, acknowledgements, replay, or durable offsets.
- Rotation, compression, retention windows, or log shipping.
- Multi-node coordination, a shared telemetry service, or an HTTP reporting endpoint.
- Audit outcome events for failed or terminated requests.
- Timestamps, request correlation IDs, or a consumer-facing schema version beyond a fixed event envelope.
- Changes to pricing, budgets, routing, resilience, accounting, or responses.

## Decisions

### Derive events only from completed accounting records

One event is created from each frozen `TokenAccountingRecord` and no event is created from any other source. The event copies `tenantId`, `keyId`, optional `teamId`, `deploymentId`, `stream`, optional `usage`, and optional `cost`, and adds the fixed envelope `{ version: 1, type: "usage" }`.

- **Alternatives:** synthesize failure/outcome events from the request lifecycle (rejected: `token-accounting` deliberately has no record for failed, partial, aborted, or terminated requests; adding outcome state here would duplicate accounting semantics and silently expand M7); emit events from adapter responses (rejected: no trusted tenant scope and no single completion point).
- **Rationale:** the accounting record is the only validated, trusted, already-attributed artifact. Deriving events from it guarantees telemetry and budget settlement describe the same generation.
- **Trade-off:** telemetry cannot answer "how many requests failed". That is an audit concern outside this slice and is stated as a non-goal, not an implicit guarantee.

This implements *Event derivation from accounting records* and *Telemetry event source and settlement isolation*.

### Choose an optional append-only JSON Lines file sink

The slice ships one sink: a JSON Lines file opened in append mode with owner-only permissions, one object per line, written through `node:fs/promises`. Enabling is opt-in through `USAGE_TELEMETRY_FILE`; absence leaves telemetry off.

- **In-memory sink:** simplest and fully deterministic, but it delivers nowhere: there is no operator artifact, no reconciliation source, and M7 would end with an in-process buffer that is discarded. Rejected as the shipped sink, though the narrow sink seam keeps a recording sink trivial in tests.
- **Append-only JSONL file:** real persistence and a real reconciliation input; built-in only; inspectable with standard tools; no service to operate. Costs one file handle, an operator-owned file, and an explicit growth bound. Chosen.
- **External transport (HTTP collector, Redis stream, OTLP):** rejected by scope and by the deferred transport decision; it adds an availability dependency to the data plane's shutdown and a network client.
- **Rationale:** the file is the smallest sink that actually retains events while remaining local, dependency-free, and deterministic enough to test. It does not choose a production telemetry platform; it is a minimal append-only artifact that a later transport can replace behind the same seam.

This implements *Append-only sink delivery*. ADR-0015 is proposed to record the transport decision, delivery guarantee, and overload policy.

### Use one bounded FIFO with threshold-or-interval flushing

Constants: queue capacity 1024 events, batch size 64 events, flush interval 250 ms, at most one in-flight write, maximum serialized event 8 KiB, maximum sink file 64 MiB. The flush timer is unref'd and armed only while the queue is non-empty; a successful or failed flush disarms it until more work arrives.

- **Threshold plus interval:** threshold alone makes sparse traffic wait indefinitely; interval alone writes one small syscall per interval and adds latency to low-rate traffic. Both together bound both delivery latency and syscall rate.
- **Single writer:** serializing writes preserves enqueue order and prevents overlapping appends from one process; a second write is never started while one is pending, and overflow is handled by the queue bound instead of concurrent writes.
- **Sizing rationale:** 1024 queued events is roughly 16 batches and a few hundred kilobytes at normal event sizes, far above a 250 ms burst at the 64-request admission cap, while remaining a fixed allocation bound. 64 events keeps one append small and bounded. 64 MiB caps operator-visible file growth without a rotation feature.
- **Alternatives:** unbounded queue (rejected by NFR-001/FR-013), waiting for sink capacity inside the request (rejected: blocks the request), per-event writes (needless syscalls and reordering risk).

This implements *Bounded queue and batching* and *Bounded event size*.

### Enqueue synchronously on the request path, after the record is final

A small helper builds the frozen event and calls `enqueue`, which only appends to the bounded FIFO and arms the timer. Both completion paths call it once through the handler's outer `finally`, alongside budget finalization, so every record is enqueued exactly once and no failure path enqueues anything.

- **Alternatives:** enqueue at the two record-assignment sites (rejected: two call sites can diverge, and a future accounting path could attach a record without telemetry); await delivery (rejected: FR-013 and ADR-0004); enqueue in an adapter (rejected: no trusted tenant scope).
- **Rationale:** the outer `finally` is the single point that observes every admitted request after its response and after any record was assigned. Enqueue is O(1), performs no I/O, and cannot throw, so response parity holds even when telemetry is broken.
- **Trade-off:** enqueue is coupled to the request-finalization block, so moving that block requires moving telemetry with it. A focused test asserting one event per completed record and none per failure keeps that coupling honest.

This implements *Non-blocking event enqueue* and *Asynchronous telemetry enqueue at completion*.

### Drop newest on overflow and never retry a failed batch

When the queue is full, the incoming event is dropped. When a write fails, that batch is counted failed and discarded. Nothing is retried or replayed.

- **Alternatives:** drop oldest (mutates queue order and discards events already closest to delivery), block or await (violates the non-blocking contract), retry with backoff (adds timers, duplicates, and a retry storm against a failing disk), spill to a second buffer (unbounded and hides the failure).
- **Rationale:** at-most-once delivery with explicit loss counters is honest, bounded, and simple. A failing sink cannot create more load than the flush cadence, and a full queue cannot slow a request.
- **Trade-off:** bursts above capacity and any sink failure lose data. The counters make that visible, which is the reconciliation contract for this milestone.

This implements *Overload and sink failure policy*.

### Expose numeric counters in-process and emit only aggregate failure diagnostics

The pipeline exposes a frozen `snapshot()` with `{ enqueued, delivered, dropped, failed, queued }`; no identifiers or amounts. `enqueued` counts every event presented to the pipeline, `delivered` counts events written successfully, `dropped` counts events discarded without an attempted write, `failed` counts events in a rejected batch, and `queued` is the current depth, so `enqueued = delivered + dropped + failed + queued + in-flight`. A failed batch emits one fixed, count-only diagnostic line, and shutdown emits one count-only summary line. No HTTP endpoint, periodic metrics timer, or per-event logging is added.

- **Alternatives:** an HTTP metrics endpoint (explicitly excluded and a new API surface), periodic logging (extra timer and unbounded log volume), no diagnostics (drops and failures become invisible in production).
- **Rationale:** failed batches occur at most once per flush cadence, so failure logging is bounded; the close summary gives an end-of-run reconciliation line; the snapshot is the seam a later probe can read.
- **Trade-off:** live counters are only visible to an embedding process or test until M8 adds an approved observation endpoint. Operators reconcile a running instance from the file and the failure lines.

This implements *Reconciliation counters* and *Telemetry secrecy and field allowlist*.

### Bound the file, not by rotating it

The sink tracks bytes written since open and the file's size at open. A batch that would exceed the maximum is dropped whole and counted, with no truncation, rotation, or deletion. Normal events are serialized once and appended as one joined buffer, so a single append contains whole lines.

- **Alternatives:** truncate or delete old data (silent destruction and a surprise for consumers), rotate with rename and reopen (naming, retention, and race policy out of scope), unbounded growth (violates the bounding intent).
- **Rationale:** whole-batch rejection avoids partial lines; a hard cap prevents an unattended disk from filling; an operator restart with a fresh or rotated file resumes delivery.
- **Trade-off:** a full file stops telemetry until restart, and retention remains an operational responsibility. This is stated in the spec and migration plan.

This implements *Sink file size bound*.

### Drain the bounded remainder during shutdown

The `onClose` hook stops accepting events, cancels the flush timer, flushes at most the bounded queue in batches, closes the file handle, and marks the pipeline closed. Late enqueues are dropped and counted. Close is idempotent.

- **Alternatives:** fire-and-forget close (orphaned writes), unbounded drain (violates NFR-003), no drain (loses the tail of every run).
- **Rationale:** the queue is already capped, so the drain is a fixed maximum of 16 writes; the existing shutdown grace period still bounds `app.close()`, and a hung write falls through to the existing timeout failure path.
- **Trade-off:** a sink that hangs during drain delays listener closure until the grace timeout, producing the existing non-zero shutdown result rather than a new behavior.

This implements *Shutdown drain and sink close* and *Usage telemetry lifecycle and bounded drain*.

### Open the sink at startup and keep diagnostics value-free

`USAGE_TELEMETRY_FILE` is validated like the other optional variables, and the sink is opened before the listener. Failures throw a `RuntimeConfigError` naming only `USAGE_TELEMETRY_FILE`. The file is created with mode `0o600`. `src/server.ts` constructs the enabled pipeline so a bad path fails before listening; `createApp` accepts an optional pre-built pipeline for tests and always closes it from `onClose`, whether enabled or disabled.

- **Alternatives:** lazy open on first event (converts a startup error into per-request drops and hides a bad path), world-readable file (leaks tenant and cost data through the filesystem), logging the path (exposes infrastructure detail).
- **Rationale:** fail-fast matches the registry and credential patterns, and owner-only permissions keep the only tenant-identifying artifact out of other users' reach.
- **Trade-off:** a read-only filesystem or invalid path prevents startup even though the request path could run without telemetry. Explicit configuration makes that trade-off the operator's choice. Startup failures after the sink opens close it before rethrowing, so no handle survives a failed start.

This implements *Usage telemetry configuration validation*.

## Risks / Trade-offs

- **Unbounded file growth is replaced by a hard stop** → capped at 64 MiB; a full file drops and counts events until restart with a rotated file. Retention and rotation remain operational.
- **At-most-once loses events on crash or disk failure** → accepted and counted; no retry avoids duplicates and retry storms. Reconciliation compares the close summary and failure lines with file contents.
- **Multi-process appends are not coordinated** → each process holds its own append handle; POSIX append keeps each batch contiguous, but this slice makes no shared-file or multi-node claim.
- **Tenant identifiers and costs sit in a file** → owner-only mode, no logging of values, and no response exposure; SEC-001 and SEC-003 remain satisfied.
- **Enqueue adds a small O(1) copy and queue mutation per completion** → no I/O, no await, no timer creation per request; the timer is reused and unref'd. No performance target is claimed.
- **Drop-newest loses the events an operator most recently wanted** → keeps delivery order and the oldest events; the alternative drop-oldest would reorder and complicate batch accounting.
- **A hung sink delays shutdown** → existing grace timeout and non-zero exit path bound it; no new timer or unbounded wait is introduced.
- **Rollback leaves a file** → the previous binary ignores the unknown environment variable, the file is inert, and the code change reverts cleanly with no schema or persisted state dependency.

## Migration Plan

1. Add the event type, pipeline, and sink behind a disabled-by-default configuration.
2. Wire config parsing, startup open, app decoration, and close drain.
3. Enqueue from the request-finalization block; no response or error path changes.
4. Deploy with `USAGE_TELEMETRY_FILE` unset: behavior and handles are identical to today.
5. Enable by setting the variable and restarting; verify the file gains one line per completed generation and the shutdown summary counts reconcile.
6. Roll back by unsetting the variable or reverting the code; delete the telemetry file if it is no longer wanted. No migration of stored state is required.

## Open Questions

- Whether a later milestone adds timestamps, correlation IDs, or a versioned consumer schema; the envelope version leaves room without changing this slice.
- Which transport, retention, and delivery guarantee replace the local file once telemetry architecture is approved; the sink seam is the replacement point.
- Whether audit outcome events for failed or terminated requests should reuse this pipeline after a separate accounting decision.
