# Tasks

## 1. Event and pipeline core

- [x] 1.1 Define `UsageTelemetryEvent` and its factory in a new `src/domain/usage-telemetry.ts` with the fixed `{ version: 1, type: "usage" }` envelope and only the approved accounting fields; verify a unit test asserts the exact key set, frozen values, absent optional fields staying absent, and no extra data (*Event derivation from accounting records*).
- [x] 1.2 Define the narrow `UsageTelemetrySink` seam with batched `write` and `close`, then add the bounded FIFO pipeline with injectable sink and scheduler; verify unit tests with a recording sink prove threshold flush at 64 events, interval flush at 250 ms, at most 64 events per write, and enqueue order across batches (*Bounded queue and batching*, *Append-only sink delivery*).
- [x] 1.3 Implement drop-newest at the 1024-event capacity, oversized-event rejection at 8 KiB, failed-batch loss without retry, and continued delivery after a failure; verify unit tests cover the capacity boundary, an oversized event, a rejected write, and a subsequent successful batch (*Overload and sink failure policy*, *Bounded event size*).
- [x] 1.4 Implement the frozen counter snapshot (`enqueued`, `delivered`, `dropped`, `failed`, `queued`) and one count-only diagnostic per failed batch; verify unit tests assert exact counter transitions and that the diagnostic contains no identifier, amount, or payload (*Reconciliation counters*, *Telemetry secrecy and field allowlist*).

## 2. JSON Lines file sink

- [x] 2.1 Implement the append-only sink with `node:fs/promises`, owner-only creation, one joined append per batch, tracked bytes, the 64 MiB file cap, and an idempotent `close`; verify focused tests for one line per event, restrictive permissions, whole-batch rejection at the cap with no partial line, and a single close (*Append-only sink delivery*, *Sink file size bound*).
- [x] 2.2 Verify serialized events use a stable one-line JSON shape with no prompt, completion, credential, authorization header, or request body content; verify with a field-allowlist test and by inspecting a written file (*Telemetry secrecy and field allowlist*).
- [x] 2.3 Verify a full file drops later batches without truncation, rotation, or deletion, and that a restart against a rotated file resumes appending from its current size (*Cap reached drops the batch atomically*, *Restart with a rotated file resumes delivery*).

## 3. Configuration and startup

- [x] 3.1 Parse and validate optional `USAGE_TELEMETRY_FILE` in `src/config.ts` by trimming, rejecting empty and NUL-containing values, and reporting only the variable name; verify configuration tests for absent, empty, NUL, and valid values (*Usage telemetry configuration validation*, *Environment configuration contract*).
- [x] 3.2 Open the sink during startup before the listener and fail startup with a value-free diagnostic when the path cannot be opened for append, closing any opened sink on a later startup failure; verify startup tests show no listener and no surviving handle on failure, no file when unset, and a sink handle when valid (*Sink opens before the listener*, *Telemetry file is absent*, *Unopenable telemetry file*).
- [x] 3.3 Wire the pipeline into `createApp` with a read-only snapshot decoration and an `onClose` drain that runs before the process exits; verify app tests observe the decoration and type checking passes (*Usage telemetry lifecycle and bounded drain*).
- [x] 3.4 Document `USAGE_TELEMETRY_FILE`, the JSONL event fields, at-most-once delivery, drop/failure and file-cap behavior, diagnostics, and rollback in `README.md`; verify the documented example produces one line per completed generation and the documented rollback leaves request behavior unchanged.

## 4. Request-path integration

- [x] 4.1 Enqueue exactly once from the request-finalization block for both non-streaming and streaming completions, after the record is attached; verify tests count one event per record and an event with absent usage and cost for a completed stream without a usage event (*Asynchronous telemetry enqueue at completion*, *Unknown usage stays absent*).
- [x] 4.2 Verify no event is enqueued for adapter failure, invalid output, deadline, client disconnect, aborted stream, shutdown, or a request that never created a record (*No record yields no event*, *Failed or aborted request enqueues nothing*).
- [x] 4.3 Verify non-blocking behavior with a sink whose `write` never settles: the request still completes with identical bytes, status, headers, and SSE frames, and no filesystem call occurs while enqueueing (*Non-blocking event enqueue*, *Enqueue has no I/O*).
- [x] 4.4 Verify a full queue and a failing sink leave successful JSON and SSE responses byte-identical and add no error classification (*Sink failure does not change the response*, *Telemetry failure cannot change the response*).
- [x] 4.5 Verify events attribute the trusted tenant, key, optional team, and selected deployment, and that client-supplied identifiers never alter them; verify budget settlement is unchanged when telemetry fails (*Trusted accounting scope* in `token-accounting`, *Budget settlement is unaffected*).

## 5. Bounds, secrecy, and lifecycle

- [x] 5.1 Verify the written file contains only the approved accounting fields, including tenant, key, optional team, deployment, usage, and cost, and no prompts, completions, credentials, authorization headers, or request bodies, while any diagnostics and counter snapshots expose counts only and no identifiers or amounts (*Telemetry secrecy and field allowlist*, *Snapshot exposes no sensitive values*).
- [x] 5.2 Verify shutdown writes the remaining bounded queue, clears the flush timer, closes the sink once, rejects late events as dropped, and leaves no background write; verify an enabled app holds at most one queue, one timer, and one handle while a disabled app holds none (*Shutdown drain and sink close*, *Usage telemetry lifecycle and bounded drain*).
- [x] 5.3 Verify the disabled configuration creates no file, timer, queue, or handle while requests complete normally, and that existing shutdown behavior and exit status are unchanged (*Disabled telemetry writes nothing*, *Disabled telemetry creates no handles*).
- [x] 5.4 Verify telemetry adds no network client, worker, or per-response timer, and that the only telemetry timer is the single unref'd flush timer cleared after the queue empties or the pipeline closes (*Telemetry adds no per-response timer or worker*, *Usage telemetry lifecycle and bounded drain*).
- [x] 5.5 Verify `package.json` gains no dependency and only Node.js built-ins are imported; run the built process under `node dist/server.js` with telemetry enabled and the same tests under Bun (*Append-only sink delivery*, TEST-002).

## 6. Architecture decision and integration

- [x] 6.1 Draft proposed ADR-0015 recording the bounded asynchronous pipeline, at-most-once delivery, drop-newest overload policy, append-only JSONL sink, file cap, and shutdown drain, and link it under proposed decisions in `docs/adr/README.md` only after approval; verify the ADR cites this change and that ADR-0011, ADR-0010, ADR-0012, ADR-0013, and ADR-0014 are neither created nor reused.
- [x] 6.2 Run `bun run check` and `openspec validate async-usage-telemetry --strict`; record the exact commands, exit status, and test counts in the change evidence.

## Workflow follow-up

- Review the implemented change for requirements, security, concurrency, resource lifecycle, and performance effects before archiving.
- Archive the change after review and verification, then update the M7 row and evidence link in `docs/roadmap.md#implementation-status`.
- Keep benchmarks, throughput claims, and performance optimization out of this slice; PERF-001 and PERF-002 remain unverified.
