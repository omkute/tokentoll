## Tasks

### 1. Contract and domain accounting seam

- [x] 1.1 Add `src/domain/token-accounting.ts` defining a frozen `TokenAccountingRecord` with `tenantId`, `keyId`, optional `teamId`, `deploymentId`, `stream`, and optional `usage`, plus a factory that freezes its input; verify with a focused unit test that records are immutable and contain only the approved fields.
- [x] 1.2 Update `createUsage` in `src/domain/provider-contracts.ts` to reject `cacheReadTokens > inputTokens`; verify provider-contract tests cover cache-inconsistent usage and that existing malformed-usage tests still pass.
- [x] 1.3 Decorate Fastify requests with `tokenAccounting: TokenAccountingRecord | null` in `src/app.ts` and `src/http/chat-completions.ts`; verify type checking passes and no request defaults expose accounting in responses.

### 2. Non-streaming attribution

- [x] 2.1 In the non-streaming chat path, after adapter success and successful response usage validation, create one `TokenAccountingRecord` from `request.tenantContext`, the selected deployment, `stream: false`, and validated usage; attach it to `request.tokenAccounting`; verify tests capture the record through a request hook.
- [x] 2.2 Ensure malformed or inconsistent non-streaming usage follows `invalid_provider_response` and creates no record; verify with focused tests.
- [x] 2.3 Verify non-streaming response bytes, status, and headers are unchanged when accounting runs.

### 3. Streaming attribution

- [x] 3.1 Pass accounting context for the trusted tenant and selected deployment into the streaming path; after `streamChatCompletion` reports successful completion, create one record with `stream: true` and the validated usage if present; verify tests capture it through a request hook.
- [x] 3.2 Ensure a successfully completed stream without a usage event creates one record with unknown usage; verify no zero or estimated counts are stored.
- [x] 3.3 Ensure aborted, timed-out, errored, client-disconnected, and shut-down streams create no record; verify with focused tests.
- [x] 3.4 Ensure invalid streaming usage ends with `invalid_provider_response` and creates no record; verify with focused tests.

### 4. Scope, bounds, and lifecycle

- [x] 4.1 Add tests proving accounting scope derives from authentication and routing, and that client-supplied tenant, key, team, or deployment identifiers cannot alter it.
- [x] 4.2 Add tests proving no filesystem, network, timer, worker, queue, or unbounded collection is used by accounting.
- [x] 4.3 Add tests proving request completion releases accounting state and no global accounting collection remains.

### 5. Response parity and integration

- [x] 5.1 Add tests proving non-streaming and streaming response bytes, frames, status codes, and headers are unchanged by accounting.
- [x] 5.2 Run `bun run check` and `openspec validate token-accounting --strict`; record outcomes.

### 6. Architecture decision

- [x] 6.1 Add a task to draft proposed ADR-0012 recording the request-scoped in-memory token accounting seam, trusted-context attribution, no I/O or delivery in this slice, and exclusions; link it under proposed decisions in `docs/adr/README.md` only after approval. Do not create or reuse ADR-0011.