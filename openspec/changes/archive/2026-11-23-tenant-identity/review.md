# Review findings: tenant-identity

Reviewed the `tenant-identity` implementation against FR-009, SEC-001, SEC-002, SEC-003, TEST-001, the change proposal/design, and the three delta specs. An independent review was also run. All P2 findings from that review were fixed and retested; no P0 or P1 defect was confirmed.

## Result

No blocking defect remains in credential logging, hash handling, constant-time comparison, tenant-context propagation, authentication ordering, startup failure handling, or shutdown behavior. The implementation is ready for archive review after the recorded verification.

## Resolved findings

### [P2, fixed] Tenant context was attached but not consumed

The context was set on the request but no handler read it, so deleting the assignment would have left the suite green. The request decoration now happens once in `createApp`, the chat handler rejects a missing context as `internal_error`, and an HTTP test installs a `preHandler` observer that proves two different keys reach downstream handling as their own frozen tenant contexts.

### [P2, fixed] Registry diagnostics discarded the invalid field path

`TenantRegistryConfigError` now carries frozen, value-free `invalidPaths` and includes them in the fixed diagnostic, while still omitting registry values, names, digests, and secrets. The underlying field/position requirement is specified, the design records the behavior, and startup tests assert malformed JSON and invalid-record paths without leaking contents. Runtime-variable validation precedence is now explicit in the delta spec and design.

### [P2, fixed] No positive multi-tenant mapping test

Added domain and HTTP tests with two tenants and distinct keys. Each key authenticates to its own tenant and key identifier, so a keyed-map inversion or wrong-tenant assignment now fails.

### [P2, fixed] Malformed registry JSON was not proven to fail before listening

Added a production-subprocess startup test with `TENANT_KEYS: "{"`. It asserts exit status 1, the fixed `TENANT_KEYS (json)` diagnostic, and no listener.

### [P2, fixed] Secret format accepted non-canonical base64url

Virtual-key parsing now requires the canonical 43-character base64url encoding of exactly 32 bytes, in addition to the 256-bit generator. A non-canonical trailing character is rejected, and the parser test covers it.

## Remaining follow-ups

### [P3] Cross-tenant data-access evidence waits for tenant-scoped resources

SEC-003 calls for cross-tenant read/write tests. This slice has no tenant-scoped resources beyond the registry, so tests prove trusted context derivation, distinct tenant mapping, and rejection of client-supplied tenant fields. Full cross-tenant data-access tests belong in the next M6 slice that introduces tenant-scoped state.

### [P3] Static registry changes require a restart

`TENANT_KEYS` is immutable for the process lifetime. This is documented and is the accepted first-slice trade-off; `virtual-key-lifecycle` replaces it with a persistent store and rotation/revocation semantics.

### [P3] SHA-256 assumes generated high-entropy secrets

The implementation hashes a 256-bit random secret and compares in constant time. Human-chosen or low-entropy keys would require a slow password hash and a versioned digest format; ADR-0005 records the assumption.

### [P3] Registry size is bounded only by startup-environment limits

The registry is parsed once at startup and never traversed on the request hot path. A very large environment value could increase startup memory; a persistent key store with explicit query bounds is the planned solution if the registry grows.

## Security and lifecycle checks

- **Credential logging:** `fastify({ logger: false })` remains; no authorization header, plaintext key, digest, or tenant context is logged. Process and log-capture tests assert no sensitive sentinel appears in responses or captured diagnostics.
- **Hash storage:** Only 64-character lowercase SHA-256 digests are accepted. Registry validation rejects duplicates, malformed hashes, missing enablement, and unknown fields. Plaintext keys are generated once and never stored.
- **Comparison:** Verification uses `crypto.timingSafeEqual` on fixed-length digest buffers. Unknown key ids still hash the supplied secret before failing.
- **Ordering:** Authentication runs in route `onRequest` before media-type checks, body parsing, model resolution, eligibility, and admission. Tests prove 401 precedence over 400, 404, 413, and 415, and prove no adapter invocation or admission permit is consumed.
- **Failure envelope:** All credential failures return HTTP 401, `invalid_request_error`, `invalid_api_key`, `param: null`, and one fixed message.
- **Startup:** `startServer` loads and validates `TENANT_KEYS` before `createApp` and `app.listen`; missing, malformed, and structurally invalid registries exit before the listener opens and print only value-free paths.
- **Shutdown:** The slice adds no timers, sockets, queues, pools, or workers. The existing `preClose` stream-abort path and listener shutdown behavior are unchanged.

## Verification

- `bun run check`: exit 0 — Prettier check, ESLint, TypeScript typecheck, production build, and 462 tests across 27 files passed (0 failures, 1,551 assertions).
- `openspec validate tenant-identity --strict`: exit 0 — change is valid.
- `openspec validate --specs`: exit 0 — 9 specs passed; the three pre-existing long-requirement warnings in `openai-chat-completions` remain.
- Focused suites: tenant registry/authentication, HTTP authentication, startup/process, streaming, and shutdown tests passed.
