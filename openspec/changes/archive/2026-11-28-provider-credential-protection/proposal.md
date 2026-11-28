# Proposal

## Why

The gateway authenticates tenants with hashed virtual keys, but it still has no way to protect provider credentials. SEC-002 requires provider credentials to use authenticated encryption and forbids plaintext secrets in persistence or logs; FR-009 places provider credentials in M6, and the architecture expects deployments to carry credentials. The current deployment descriptor and adapter invocation have no credential seam, so adding live provider integrations now would be premature. This slice builds the smallest real protection path: encrypted credential storage, deployment-owned references, and invocation-time resolution proven by a deterministic adapter.

## What Changes

- Add an optional deployment-owned `credentialId` reference to the unified model deployment descriptor. Provider credentials are gateway/operator-owned control-plane secrets, not tenant-scoped data; tenants continue to authenticate with virtual keys.
- Add a separate encrypted provider-credential store configured by `PROVIDER_CREDENTIALS_FILE`. The store is a versioned JSON envelope with one AES-256-GCM record per credential, a fresh 96-bit random IV, a 128-bit authentication tag, and additional authenticated data binding the envelope version, credential ID, master-key ID, and algorithm. Plaintext credentials MUST NOT appear in the file, configuration, deployment descriptors, logs, errors, startup diagnostics, or HTTP responses.
- Add a bounded master-key ring through `PROVIDER_CREDENTIALS_MASTER_KEYS` (1–4 key IDs mapped to base64url 256-bit keys) and `PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID`. New encryptions use the active key; decryption uses each record's key ID. Rotation is add-new-key, restart, rewrap, remove-old-key, restart.
- Reuse the existing atomic file-write behavior through a narrow shared storage seam (temporary file with mode `0600`, flush, atomic rename, best-effort directory flush). The virtual-key lifecycle file format and behavior are unchanged.
- Resolve a referenced credential only immediately before adapter invocation. Pass a non-serializable, redacted credential handle in the provider invocation; do not cache plaintext, do not decrypt during startup, eligibility, routing, logging, or response serialization.
- Add offline operator commands `credential:encrypt`, `credential:rewrap`, and `credential:verify`. Plaintext is accepted only through standard input, never command-line arguments or environment values; writes are atomic with mode `0600`; output names only the credential ID and action.
- Validate at startup before opening the listener: the credential file exists, is readable and bounded, the envelope and key ring are valid, and every deployment credential reference resolves to a stored record. A runtime authentication or decryption failure fails closed with HTTP 503 `credential_unavailable` before adapter invocation and before admission.
- Bound the store to 1–256 credentials, 1–4096-byte secrets, a 1 MiB file, 1–4 master keys, and credential IDs matching `^[a-z0-9-]{1,64}$`. Reject duplicate IDs, duplicate `(keyId, iv)` pairs, unsupported versions or algorithms, and unknown fields.
- Add a deterministic `credential-probe` test adapter that consumes the resolved plaintext and proves the path is real. The production mock provider remains credential-free because it has no provider account.
- Add a task to draft a proposed ADR-0008 recording deployment-owned provider credentials, the separate encrypted store, the AES-256-GCM envelope, and lazy invocation-time resolution.

### Explicit exclusions

- Live provider integrations, provider-specific SDKs, network clients, and provider API calls.
- Routing, eligibility, retry, fallback, or circuit-breaking changes.
- Teams, human user accounts, tenant-scoped or bring-your-own provider credentials, and tenant credential CRUD.
- Budgets, quotas, token pricing, telemetry/audit delivery, and rate limiting.
- Virtual-key lifecycle changes beyond the shared atomic file-write seam; the key registry format and behavior stay unchanged.
- HTTP credential administration endpoints; credentials are provisioned offline in this slice.

## Capabilities

### New Capabilities

- `provider-credentials`: deployment-owned credential references, authenticated encrypted storage, master-key ring and rotation, bounded store validation, invocation-time resolution and redaction, fail-closed errors, and offline provisioning.

### Modified Capabilities

- `model-deployments`: add an optional `credentialId` reference and require referenced credentials to resolve at startup.
- `provider-neutral-contracts`: allow a resolved, redacted credential handle at the adapter boundary and forbid it from responses, errors, stream events, and logs.
- `runtime-configuration`: add the provider-credential file and master-key-ring variables with validation and value-free diagnostics.
- `service-lifecycle`: load and validate the credential store before opening the listener, fail startup non-zero, and keep credential I/O out of shutdown.
- `openai-chat-completions`: classify credential resolution failures as fixed HTTP 503 `credential_unavailable` before adapter invocation or SSE commitment.

## Impact

- Code: `src/config.ts`, `src/server.ts`, `src/app.ts`, `src/domain/model-deployment.ts`, `src/domain/provider-adapter.ts`, a new `src/domain/provider-credentials.ts`, a small shared storage helper, `src/http/chat-completions.ts`, `src/http/proxy-errors.ts`, new `src/cli/` credential commands, `package.json`, tests, and `README.md`.
- API: adds the fixed HTTP 503 `credential_unavailable` error code; no new HTTP endpoints.
- Configuration: adds `PROVIDER_CREDENTIALS_FILE`, `PROVIDER_CREDENTIALS_MASTER_KEYS`, and `PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID`; all are optional together.
- Dependencies: none. Uses Node.js built-in `node:crypto`, `node:fs/promises`, and `node:path`, so the same code runs under `bun test` and `node dist/server.js`.
- Documentation: `README.md`, a proposed ADR-0008 task, and the M6 roadmap row after archive.
- Requirements: FR-009, SEC-001, SEC-002, SEC-003, ARC-003, NFR-001, NFR-003, NFR-005, TEST-001, TEST-002, PROC-001, PROC-002.
