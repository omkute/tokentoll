# Proposal

## Why

The M3–M5 endpoint is fully unauthenticated and has no tenant boundary, so every caller is treated as the same anonymous operator. M6 starts by establishing trusted tenant identity from a credential: authenticate a virtual key, derive the tenant only from that key, and fail closed before request validation, routing, or admission. This is required by FR-009, SEC-001, and SEC-003, and it creates the identity context later RBAC, accounting, limits, and credential protection depend on.

## What Changes

- Add a `TENANT_KEYS` startup variable containing a strict JSON tenant/key registry. Each tenant has a stable identifier, a display name, an explicit `enabled` fact, and one or more virtual-key records.
- Store only virtual-key hashes: each key record contains a public key identifier and the SHA-256 hex digest of its secret. Plaintext keys never enter configuration, logs, or errors.
- Validate the registry before the HTTP listener opens: reject malformed JSON, unknown fields, empty or duplicate tenant identifiers, duplicate key identifiers across tenants, duplicate hashes, invalid hash encodings, and missing values. An empty registry fails startup.
- Add a key-generation helper that produces a plaintext virtual key once and prints a matching registry entry. It does not store or persist the plaintext key.
- **BREAKING** for chat clients: `POST /v1/chat/completions` SHALL require `Authorization: Bearer tt_<keyId>_<secret>`. A missing, malformed, unknown, disabled, or mismatched key returns HTTP 401 `invalid_api_key` with the fixed safe envelope. Health remains unauthenticated.
- Authenticate before body validation, media-type checks, model resolution, eligibility, and admission so a rejected key consumes no permit, invokes no adapter, and cannot be distinguished from another rejected key.
- Derive a frozen tenant context from the authenticated key record and make it available to the request path. Client-supplied tenant identifiers are neither accepted nor trusted; unknown request fields, including a `tenant` field, remain rejected.
- Update the existing chat tests and default composition to supply a test registry and a valid bearer key.
- Exclude teams, RBAC roles and authorization decisions, persistent storage, key rotation/revocation and administrative HTTP APIs, provider credential encryption, tenant-aware routing policy, quotas, budgets, and telemetry.

## Capabilities

### New Capabilities

- `tenant-identity`: startup tenant/key registry validation, opaque virtual-key authentication, trusted tenant context derivation, and the uniform 401 rejection outcome.

### Modified Capabilities

- `openai-chat-completions`: require bearer authentication on the chat endpoint and classify the 401 `invalid_api_key` outcome before all other request processing.
- `runtime-configuration`: add `TENANT_KEYS` to the validated startup configuration contract and require invalid registries to stop startup before the listener opens.

## Impact

- Code: `src/config.ts` or a new identity module under `src/domain/`, a new HTTP authentication hook under `src/http/`, `src/app.ts`, `src/server.ts`, `src/http/chat-completions.ts`, `src/http/proxy-errors.ts`, tests, `README.md`, and a `package.json` key-generation script.
- API: same endpoint and success shapes; chat requests now require a bearer virtual key and may return 401 `invalid_api_key`.
- Dependencies: none; hashing uses Node's `node:crypto`. No database, network service, or new package is introduced.
- Requirements: FR-009, SEC-001, SEC-002 (hash storage only), SEC-003, TEST-001, PROC-001, PROC-002. Persistence, RBAC, key lifecycle, and provider-credential decisions remain deferred to later M6 slices.
