# Proposal

## Why

M7 accounting, pricing, and budgets now produce one frozen in-memory `TokenAccountingRecord` per completed generation, but those records are released with the request and never reach a consumer. FR-013 requires usage telemetry to be emitted asynchronously, and ARC-003 with ADR-0004 forbid synchronous telemetry persistence on the request path. This final M7 slice moves completed accounting records off the request path through a bounded, failure-isolated pipeline and one in-repo sink, without blocking requests, adding an external service, or adding a dependency.

## What Changes

- Add a `usage-telemetry` capability for asynchronous, bounded, at-most-once delivery of usage events derived from completed token accounting records.
- Derive exactly one event per completed accounting record from the record's approved fields only: trusted tenant ID, key ID, optional team ID, selected deployment ID, `stream`, optional normalized usage, and optional cost. Copy the record's values verbatim; never recompute usage or price.
- Emit no event for any request that creates no accounting record: failed, partial, aborted, timed-out, disconnected, or shut-down streams, and all pre-completion failures. No failure, outcome, or audit event type is introduced, because `token-accounting` deliberately records no such outcomes.
- Define a narrow `UsageTelemetrySink` with one batched `write` and one `close`. Ship one in-repo implementation: an optional append-only JSON Lines file written through `node:fs/promises`, one JSON object per line, opened in append mode with owner-only permissions before the HTTP listener opens.
- Enqueue synchronously and allocation-light on completion: a fixed-capacity FIFO queue (1024 events), batches of at most 64 events, flushing on batch threshold or a 250 ms interval, whichever comes first, with the interval timer unref'd and scheduled only while work is pending.
- Apply explicit overload and failure policy: a full queue drops the newest event, a failed sink write loses that batch, and neither path retries, blocks, throws into the request, or changes the response. Delivery is at-most-once by design.
- Expose bounded process-local reconciliation counters — enqueued, delivered, dropped, failed, and current queue depth — through a read-only in-process snapshot. Logs stay free of tenant, key, team, deployment, cost, usage, prompt, completion, and credential data.
- Bound the sink file at a fixed maximum size. Once reached, the gateway stops appending, counts the affected events as dropped, and requires an operator restart with a rotated file; retention and rotation policy remain operational concerns.
- Drain on shutdown within the existing grace period: stop accepting new events, cancel the flush timer, write the remaining bounded queue, close the sink, and leave no background work. Request-path semantics and shutdown exit behavior are unchanged.
- Add optional `USAGE_TELEMETRY_FILE` runtime configuration. Absence disables telemetry completely: no queue, timer, handle, or file. Invalid or unopenable paths fail startup before an HTTP listener opens with a value-free diagnostic.
- Add a task to propose ADR-0015 recording the bounded asynchronous pipeline, at-most-once delivery, drop-newest overload policy, and append-only JSONL sink. ADR-0011 remains reserved; ADR-0010, ADR-0012, ADR-0013, and ADR-0014 are not created or reused.
- Exclude Redis, rate limiting, caching, guardrails, live providers, changes to budgets, pricing, routing, resilience, or response shapes, HTTP telemetry endpoints, any storage schema beyond one JSON object per line, exact tokenization, benchmarks, and performance optimization.

## Capabilities

### New Capabilities

- `usage-telemetry`: asynchronous bounded delivery of completed usage accounting events to a sink, including event shape, batching and ordering, overload and sink-failure behavior, reconciliation counters, file bounds, and shutdown drain.

### Modified Capabilities

- `token-accounting`: state that a completed accounting record is the sole telemetry event source and that telemetry never alters recording, attribution, cost, or budget settlement.
- `deployment-pricing`: state that a computed cost is copied verbatim into the telemetry event and never recomputed or defaulted.
- `openai-chat-completions`: state that both completion paths enqueue at most one event without changing responses, errors, frames, or status.
- `service-lifecycle`: state that asynchronous telemetry adds bounded queue, timer, sink, and shutdown drain work that completes within the existing grace period.
- `runtime-configuration`: add the optional `USAGE_TELEMETRY_FILE` contract, startup validation, and value-free diagnostics.

## Impact

- Code: a new telemetry pipeline module and JSONL sink, `src/http/chat-completions.ts` completion hooks, `src/app.ts` decoration and close wiring, `src/config.ts` parsing, `src/server.ts` startup wiring, and focused tests under `test/`.
- Docs: the telemetry configuration, event shape, failure behavior, and rollback in `README.md`.
- API: no request, response, SSE frame, status, header, or error-classification changes. No telemetry read endpoint.
- Configuration: one optional `USAGE_TELEMETRY_FILE`; absent means disabled. One append-only file when enabled, with no rotation performed by the gateway.
- Dependencies: none; Node.js built-ins only (`node:fs/promises`).
- Requirements: FR-009, FR-011, FR-012, FR-013, SEC-001, SEC-003, ARC-003, NFR-001, NFR-003, NFR-005, TEST-001, TEST-002, PROC-001, PROC-002, PROC-003. Redis/rate limiting/cache, guardrails, live providers, budget, pricing, routing, and resilience behavior changes, HTTP telemetry endpoints, additional storage schema, exact tokenization, benchmarks, and performance optimization remain excluded.
