---
status: proposed
---

# ADR-0012: Request-scoped in-memory token accounting seam

Token accounting attributes normalized provider usage to the trusted tenant, key,
optional team, and selected deployment context through a frozen, request-scoped
`TokenAccountingRecord` attached as `request.tokenAccounting`. Records are
created only on successful completion of a non-streaming or streaming
generation, using normalized provider usage. A completed stream without a usage
event produces one record with unknown usage. Malformed, missing, or
inconsistent usage follows the existing `invalid_provider_response` path and
creates no record. Terminated, aborted, timed-out, errored, disconnected, or
shut-down streams create no record.

Accounting is in-memory and request-scoped: no synchronous or asynchronous disk
or network write, telemetry delivery, persistence, queue, timer, worker, handle,
unbounded collection, or new dependency. Scope derives only from the trusted
`TenantContext` and selected deployment; client-supplied identifiers never
establish or alter it. `createUsage` rejects cache-read tokens greater than
input tokens in addition to existing safe non-negative integer validation;
`mapChatUsage` retains its wire-safe total check.

## Considered Options

- Return the record from the handler (rejected) because streaming completion
  occurs after handler dispatch and would require changing response contracts.
- Store records in a module-global collection (rejected) because it creates
  unbounded state and cross-request leakage.
- Add an accounting callback to `CreateAppOptions` now (deferred) because
  telemetry delivery is out of scope; the request property remains available to
  hooks.

## Consequences

- Records are invisible without hooks; future telemetry slices can consume
  `request.tokenAccounting`.
- No accounting for failed, partial, or terminated requests; audit outcome
  handling remains later M7 work.
- Rejecting cache-inconsistent usage in `createUsage` affects both non-streaming
  and streaming validation, which is the desired consistency.

Requirements: FR-009, FR-011, FR-013, NFR-001, NFR-002, NFR-003, NFR-005,
SEC-001, SEC-003, ARC-003, TEST-001, TEST-002, PROC-001, PROC-002.
OpenSpec change: `token-accounting`. ADR-0011 remains reserved for resilience
idempotency and circuit thresholds.