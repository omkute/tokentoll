# Review: provider-resilience

## Summary

Implementation completed across all 23 tasks. `bun run check` exits 0
(702 pass / 0 fail / 2567 expect() calls across 38 files). `openspec validate
provider-resilience --strict` exits 0.

## Findings

- Sensitive logging: no prompts, completions, credentials, authorization
  headers, or circuit internals are logged. Adapter diagnostics are mapped to
  safe ProxyError envelopes.
- Secret exposure: normalized errors carry only category, retryable flag, and a
  safe message. Circuit state is not exposed in responses or logs.
- Admission accounting: one permit covers the whole retry/fallback sequence.
  Credential failures and all-circuits-open occur before admission.
- Timer and listener lifecycle: circuit timers are unrefed, bounded by
  deployment count, and cleared on close. Streaming deadlines are cleared on every
  exit path.
- Startup failure paths: invalid resilience configuration fails before the HTTP
  listener opens.

## Manager review fix

Finding: committed streams that ended in an error frame were recorded as
successes because `streamChatCompletion` returned `void` and the route called
`breaker.recordSuccess()` unconditionally. Fixed by making
`streamChatCompletion` return a boolean completion status; the route records
failure when an error frame is written after commit, while preserving no retry
or fallback after commit. Added regression tests for committed stream failure
and circuit opening.

## Follow-ups

- Propose ADR-0011 for retry/fallback idempotency and circuit thresholds
  (task 6.2); not created in this change.
- Per-provider circuit grouping, health probes, retry backoff, and idempotency
  keys remain deferred.