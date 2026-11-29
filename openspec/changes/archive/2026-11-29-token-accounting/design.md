# Design

## Context

The gateway already normalizes provider usage in `NormalizedUsage`, validates non-streaming responses through `createGenerationResponse` and `mapChatUsage`, and validates streaming sequences through `createStreamSequenceValidator`. Trusted tenant context is established by authentication and the selected deployment is established by routing. This slice adds an in-memory accounting seam that consumes those existing values without changing the hot-path response behavior. See `proposal.md`.

## Goals / Non-Goals

**Goals:**

- Attribute validated normalized usage to trusted tenant, key, team, and deployment context.
- Create at most one accounting record per completed generation.
- Preserve all existing response, SSE, status, and error behavior.
- Keep accounting synchronous only as an O(1) in-memory operation with no I/O.
- Reuse existing validation and partial-usage semantics.

**Non-Goals:**

- Pricing, budgets, quotas, or billing.
- Telemetry or audit delivery, persistence, Redis, rate limiting, caching, guardrails, live providers, routing or resilience changes, and performance optimization.
- Timers, workers, queues, or background drain.

## Decisions

### Add a request-scoped accounting record type

A new domain module SHALL define a frozen `TokenAccountingRecord` containing `tenantId`, `keyId`, optional `teamId`, `deploymentId`, `stream`, and optional `usage`. The record is attached to the Fastify request as `request.tokenAccounting`, mirroring `request.tenantContext` and `request.authorizationDecision`. Future budget and telemetry slices can consume that seam without changing this slice.

Alternatives considered: returning the record from the handler (rejected because streaming completion occurs after handler dispatch and would require changing response contracts); storing records in a module-global array (rejected because it creates unbounded state and cross-request leakage); adding an accounting callback to `createApp` (deferred because delivery is out of scope, while the request property remains available to hooks).

### Derive scope only from trusted contexts

`tenantId`, `keyId`, and `teamId` come from `TenantContext`; `deploymentId` comes from the selected deployment. No request body, header, query, or client-supplied value participates. This reuses the existing authentication and routing boundaries and requires no new identity logic.

### Create records only on successful completion

Non-streaming records are created after adapter success and successful response usage validation, immediately before serialization. Streaming records are created only after `streamChatCompletion` reports successful completion. Malformed usage, missing usage on a requested stream, adapter failure, invalid output, abort, timeout, client disconnect, error, or shutdown produces no record. This avoids fabricating usage and keeps accounting tied to a completed generation.

### Unknown usage remains unknown

A stream that completes successfully without a usage event creates one record with `usage` undefined. The record is not treated as zero input, output, or cache-read tokens. This preserves partial-usage semantics and does not report partial content as a completed generation's measured usage.

### No partial records for terminated streams

Incomplete or terminated streams do not create a token accounting record. The slice accounts token usage, not request outcomes; audit and telemetry outcome handling remain later M7 work. This also avoids unbounded or ambiguous records during abort, deadline, and shutdown paths.

### Validate cache-read consistency in normalized usage

`createUsage` in `provider-neutral-contracts` SHALL reject `cacheReadTokens > inputTokens` in addition to existing safe non-negative integer checks. This moves an existing HTTP-only check into the neutral contract so all normalized usage, including stream events, is validated consistently. `mapChatUsage` retains its safe total check for wire serialization.

### Keep accounting O(1) and I/O-free

Record creation allocates one frozen object and attaches it to the request. It performs no filesystem, network, timer, worker, queue, or global collection operation. The request lifecycle owns cleanup. Shutdown needs no accounting drain because no telemetry delivery exists in this slice.

### Preserve response parity

Accounting runs after successful validation and before response serialization, but it does not alter the serialized body, frames, headers, or status. Tests can observe the record through request hooks without changing response bytes.

## Risks / Trade-offs

- **Records are invisible without hooks** → Tests and future telemetry must read `request.tokenAccounting`; this is intentional to avoid response changes.
- **No accounting for failed requests** → Usage on failed or partial streams is intentionally not recorded; later audit work may add outcome records.
- **Contract validation change is broader** → Rejecting cache-inconsistent usage in `createUsage` affects both non-streaming and streaming validation, which is the desired consistency.
- **Streaming record needs completion visibility** → The accounting record is attached only after successful stream completion; if completion reporting changes, this hook must move with it.

## Migration Plan

1. Add `TokenAccountingRecord` and a factory in a new `src/domain/token-accounting.ts`.
2. Decorate Fastify requests with `tokenAccounting`.
3. Update `createUsage` to reject cache-read tokens greater than input tokens.
4. Attach records in non-streaming and streaming success paths.
5. Add focused tests for attribution, trusted scope, malformed usage, partial streams, abort/deadline/shutdown, no I/O, and response parity.
6. Add a task to propose ADR-0012.
7. Rollback is a code revert; no persisted state, schema, or API contract changes.

## Open Questions

- Whether a future telemetry slice should add an explicit accounting sink interface in `CreateAppOptions`; this slice deliberately leaves delivery out of scope.