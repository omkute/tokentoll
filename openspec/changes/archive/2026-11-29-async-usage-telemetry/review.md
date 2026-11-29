# Review: async-usage-telemetry

## Scope implemented

All 23 tasks in `tasks.md`. Completed accounting records now leave the request
path through one bounded, failure-isolated pipeline to an optional append-only
JSON Lines file.

- `src/domain/usage-telemetry.ts`: frozen `UsageTelemetryEvent` factory with the
  fixed `{version:1,type:"usage"}` envelope and only approved accounting
  fields; narrow `UsageTelemetrySink` (`write`, `close`); bounded FIFO (1024),
  batches of 64, 250 ms interval, one in-flight write, 8 KiB event bound,
  drop-newest, no retry, frozen counter snapshot, count-only diagnostics, and a
  16-write shutdown drain.
- `src/domain/usage-telemetry-file-sink.ts`: append-only JSONL sink through
  `node:fs/promises`, mode `0600` (enforced on open), one joined append per
  batch, 64 MiB cap counted from the file's size at open, whole-batch rejection
  at the cap, idempotent close, value-free open error.
- `src/config.ts`: optional `USAGE_TELEMETRY_FILE`, trimmed, rejecting empty and
  NUL-containing values and naming only the variable.
- `src/server.ts`: sink opened before the listener; unopenable path fails
  startup with `Invalid runtime configuration: USAGE_TELEMETRY_FILE`; the
  pipeline is closed if app construction or listen fails.
- `src/app.ts`: optional pipeline, `usageTelemetry` and read-only
  `usageTelemetrySnapshot` decorations, `onClose` drain before exit.
- `src/http/chat-completions.ts`: one enqueue from the outer finalization block
  for both completion paths, after the record is attached and alongside budget
  settlement; defensive try/catch.
- `README.md`: configuration, event fields, at-most-once delivery,
  drop/failure/file-cap behavior, diagnostics, enable/rollback.
- `docs/adr/0015-asynchronous-usage-telemetry.md` plus a Proposed-decisions
  link in `docs/adr/README.md`. ADR-0010/0011/0012/0013/0014 are neither created
  nor reused; the manager's uncommitted ADR-0014 change was preserved.

## Requirements review

- One event per completed record only; failure, partial, aborted, deadline,
  disconnect, shutdown, and unauthenticated requests produce none.
- Event values are copied verbatim, including a present zero cost; absent usage
  and cost stay absent.
- Enqueue is O(1), synchronous, has no I/O, does not await, and cannot throw
  into the request. Response bytes, SSE frames, statuses, and headers are
  unchanged with a hung sink, a full queue, and a failing sink.
- At-most-once: no retry or replay. Full queue drops the newest event; failed
  batches are counted and discarded; a batch over the sink cap is dropped whole
  and counted.
- Counters reconcile: `enqueued = delivered + dropped + failed + queued +
  in-flight`.
- Telemetry holds one queue, one unref'd flush timer, and one sink handle when
  enabled, and none when disabled.

## Security review

- Sink file is owner-only (`0o600`) and created before the listener.
- Only approved accounting fields are written. Prompts, completions, messages,
  headers, credentials, request bodies, and provider payloads are absent and
  asserted absent by tests.
- Diagnostics and snapshots expose counts only. No tenant, key, team,
  deployment, usage, or cost value appears in logs or snapshots.
- Tenant identity still derives only from the trusted `TenantContext`; header
  and query identifiers cannot change event attribution.
- Startup diagnostics name only `USAGE_TELEMETRY_FILE`, never the path.

## Concurrency and lifecycle review

- Single in-flight writer preserves enqueue order; the sink receives whole
  batches in order.
- The flush timer is armed only while work is pending, and is disarmed by a
  successful or failed flush, on empty queue, and on close.
- Close stops enqueueing, cancels the timer, drains at most 16 writes, closes
  the sink once, and counts late events as dropped. Close is idempotent.
- A custom scheduler or diagnostic that throws cannot escape into the request
  path.
- A hung sink delays shutdown only through the existing `SHUTDOWN_GRACE_MS`
  timeout; listener closure and exit-status behavior are unchanged.

## Performance review

- Enqueue copies a small frozen object into a fixed ring buffer and performs no
  I/O, no await, and no allocation proportional to queue size. No per-response
  timer, worker, or network client is added; the only telemetry timer is the
  single shared unref'd flush timer.
- No throughput or latency claim is made; PERF-001/PERF-002 remain unverified.

## Test evidence added

- `test/usage-telemetry.test.ts`: event shape/freeze/absent fields, threshold
  and interval flush, 64-event batch bound, order across batches, capacity
  boundary drop-newest, oversized event, failure counting and continuation,
  capacity-error counting, counter transitions, count-only diagnostics,
  shutdown drain/idempotent close/late drops, 16-write bound, dependency and
  built-in-only import scan.
- `test/usage-telemetry-file-sink.test.ts`: one line per event, one joined
  append, `0600` creation and enforcement, cap rejection with no partial line,
  no truncation/rotation/deletion, restart after rotation/replacement, single
  close, value-free open error, field allowlist.
- `test/usage-telemetry-http.test.ts`: one event per non-streaming and
  streaming record, absent usage/cost for a completed stream without usage, no
  event for adapter failure/invalid output/deadline/client disconnect/shutdown/
  unauthenticated requests, hung-sink JSON and SSE parity, full-queue and
  failing-sink parity, trusted attribution, unchanged budget settlement,
  secrecy, one flush timer per app, disabled app without timer/pipeline.
- `test/server-usage-telemetry.test.ts`: unopenable/empty path fail before the
  listener with a value-free diagnostic, sink opened before a failed listen and
  closed afterwards, no file when disabled, and a built `node dist/server.js`
  process under telemetry writing one line per completion plus one close
  summary.
- `test/app.test.ts`: snapshot decorations and `onClose` drain/late drop.
- `test/config.test.ts`: absent, trimmed, empty, and NUL telemetry configuration.

## Findings and notes

1. Spec scenario `Enqueue has no I/O` says no filesystem, network, or timer
   operation occurs on the request path. The implementation arms the single
   shared, unref'd flush timer synchronously in `enqueue`, matching
   `design.md` ("only appends to the bounded FIFO and arms the timer"). It adds
   no per-response timer and performs no file or network I/O. Recorded here as
   an interpretation rather than a silent relaxation.
2. Byte-parity assertions normalize the random `chatcmpl-` id and `created`
   timestamp, which differ between any two responses; status, headers, frame
   order, and all other bytes are compared exactly.
3. "No surviving handle" after a failed start is evidenced structurally (the
   failed-start path awaits pipeline/sink close) and behaviorally (the startup
   file exists empty and is immediately reusable). Node does not expose an open
   `FileHandle` through `process.getActiveResourcesInfo()` in this runtime, so
   no direct descriptor assertion is possible.
4. The repository concurrently contains an unrelated in-progress
   `admin-console` change (new `console/`, `src/http/admin.ts`, extra
   devDependencies, test count). Verification commands include those files
   because they are in the working tree; transient failures from that change
   are outside this slice and reported separately below.
5. A filesystem error during `appendFile` could leave a partial line even though
   the cap check prevents cap-driven partial batches. At-most-once delivery and
   the cap guarantee are unaffected; no truncation or retry is attempted.

## Verification commands

- `bun run check` — exit 0. `prettier --check .`, `eslint .`, and
  `tsc --noEmit -p tsconfig.json` all passed, then `bun run build` and
  `bun test` reported **935 pass / 0 fail / 6,615 expect() calls across 49
  files**. Baseline before this change was 866 pass / 0 fail / 6,265 expect()
  calls across 42 files; the increase includes this slice's 55 tests and
  concurrently developed `admin-console` tests in the same working tree.
- `openspec validate async-usage-telemetry --strict` — exit 0, output
  `Change 'async-usage-telemetry' is valid`.
- Focused telemetry suite (`bun test` on the four new files plus
  `test/app.test.ts` and `test/config.test.ts`) — exit 0, **125 pass / 0 fail /
  437 expect() calls across 6 files**.

The repository also held an unrelated in-progress `admin-console` change while
these commands ran; two intermediate `bun run check` attempts failed only on
that change's `src/http/admin.ts` lint error and were superseded by the passing
run above. No files outside this change were modified intentionally.
