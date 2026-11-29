# Review: token-accounting

## Scope reviewed

Implementation of all 16 tracked tasks in `openspec/changes/token-accounting/tasks.md`, plus manager-requested cleanup and test-coverage additions.

## Findings

- No blocking findings.
- Accounting records are frozen, request-scoped, and contain only the approved fields.
- `createUsage` now rejects cache-read tokens greater than input tokens; `mapChatUsage` retains its wire-safe total check.
- Non-streaming and streaming success paths attach exactly one record after validation; terminated/invalid streams attach none.
- No new dependencies, timers, workers, queues, or global collections were introduced.
- Response bytes, SSE frames, status codes, and headers remain unchanged.
- Factory now uses a typed input interface and does not mutate or freeze its input.

## Coverage added

- Client abort and graceful shutdown no-record tests.
- No retained accounting state after repeated completions/aborts.
- Streaming frame and `[DONE]` order parity test.

## Verification

- `bun run check`: exit 0 (721 pass, 0 fail, 2643 expect() calls, 39 files).
- `openspec validate token-accounting --strict`: exit 0 ("Change 'token-accounting' is valid").
- Baseline comparison: 704 pass / 0 fail / 2580 expect() calls across 38 files before; 721 pass / 0 fail / 2643 expect() calls across 39 files after.