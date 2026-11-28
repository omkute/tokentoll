# Tasks

## 1. Tenant registry and authentication domain

- [x] 1.1 Implement the strict `TENANT_KEYS` registry parser with frozen tenant/key lookups and fixed validation errors; verify unit tests cover a valid registry, malformed JSON, unknown fields, empty tenants, a tenant without keys, missing/non-boolean `enabled`, blank identifiers, duplicate tenant ids, duplicate key ids across tenants, duplicate hashes, and malformed hashes against the `Tenant and key registry` and `Registry integrity` requirements.
- [x] 1.2 Implement virtual-key parsing, SHA-256 digesting, constant-time secret verification, disabled-record rejection, and the frozen tenant context; verify unit tests cover valid authentication, every failure class, malformed key forms, disabled keys and tenants, and the `Hash-only key storage` and `Virtual key representation` requirements.
- [x] 1.3 Implement the key-generation helper and `package.json` script that print a plaintext key once plus a registry entry; verify unit tests round-trip the generated key through the registry digest and check identifier/secret formatting.

## 2. HTTP authentication boundary

- [x] 2.1 Add the `invalid_api_key` proxy error with HTTP 401, type `invalid_request_error`, fixed safe message, and `param: null`; verify the exact envelope and existing error-map tests remain green.
- [x] 2.2 Add the chat route authentication hook before media-type and body processing, attach the tenant context to the request, and require a constructed registry in `createApp`; verify HTTP tests cover a valid key, missing/malformed/unknown/disabled/mismatched keys, 401 precedence over invalid bodies and media types, no adapter invocation, no admission permit use, streaming requests, and an unauthenticated health route against the `Bearer virtual-key authentication`, `Uniform authentication failure`, and `Trusted tenant context` requirements.
- [x] 2.3 Update every existing chat fixture and test to supply a valid test tenant and bearer key; verify the non-streaming, streaming, usage, error, concurrency, and shutdown suites pass without weakening assertions.
- [x] 2.4 Add secrecy and context assertions showing authorization headers, plaintext keys, key digests, and tenant context never appear in responses or captured diagnostics; verify the tests fail if a sentinel credential is echoed.

## 3. Startup configuration and documentation

- [x] 3.1 Compose tenant registry loading in `startServer` after runtime configuration and before `createApp`; verify startup tests prove a missing, malformed, or invalid registry fails before `app.listen`, while a valid registry starts and serves health.
- [x] 3.2 Update `README.md` with the `TENANT_KEYS` document shape, key-generation command, bearer authentication requirement, 401 envelope, restart-based key changes, and health exemption; verify every documented command runs as written.
- [x] 3.3 Add a proposed ADR for opaque bearer keys and SHA-256 hash-only storage, and link it from the ADR register; verify the ADR clearly separates the accepted decision from deferred persistence and RBAC work.

## 4. Integration verification

- [x] 4.1 Run `bun run check` and `openspec validate tenant-identity --strict`; report exact results for formatting, linting, type checking, tests, build, and validation.
- [x] 4.2 Review the implementation for credential logging, hash handling, timing-safe comparison, authentication-before-admission ordering, error precedence, startup failure paths, and shutdown impact; record findings and any follow-ups.

## Workflow follow-up

- Archive the change after implementation, review, and verification are approved.
- Update the M6 row and evidence link in `docs/roadmap.md` after archive.
- Start the `rbac` change only after this slice is archived.
