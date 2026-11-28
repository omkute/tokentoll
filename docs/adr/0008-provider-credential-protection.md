---
status: accepted
---

# ADR-0008: Protect provider credentials with deployment-owned encrypted storage

## Context

Provider credentials (SEC-002, FR-009) authorize the gateway to upstream providers.
The gateway already authenticates tenants with hashed virtual keys, but deployments
had no credential seam and no encrypted storage. Adding live provider integrations
before protecting credentials would expose provider secrets in configuration or
persistence. This slice adds the smallest real protection path: deployment-owned
references, a separate authenticated-encrypted store, a bounded master-key ring,
and lazy invocation-time resolution.

## Decision

Provider credentials are gateway/operator-owned control-plane secrets referenced by
deployments, not tenant data:

- **Ownership:** a `ModelDeployment` may carry an optional `credentialId` matching
  `^[a-z0-9-]{1,64}$`. The descriptor contains no secret. Tenant records,
  chat requests, and administrative bodies cannot supply or reference a
  credential.
- **Storage:** credentials live in a separate `PROVIDER_CREDENTIALS_FILE` JSON
  envelope, independent of `TENANT_KEYS_FILE`. The envelope has `version: 1` and
  one record per credential with `id`, `algorithm`, `keyId`, `iv`, `ciphertext`,
  and `tag`.
- **Encryption:** each record uses AES-256-GCM with a fresh 96-bit random IV and
  a 128-bit tag. Additional authenticated data binds the envelope version,
  credential ID, master-key ID, and algorithm.
- **Key ring:** `PROVIDER_CREDENTIALS_MASTER_KEYS` holds 1–4 key IDs mapped to
  base64url 256-bit keys and `PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID` selects
  the encryption key. Decryption uses the record's `keyId`. Rotation is
  add-new-key, restart, rewrap, remove-old-key, restart.
- **Resolution:** the store loads ciphertext and key material at startup without
  decrypting. A referenced credential is decrypted only immediately before
  adapter invocation and is passed as a non-serializable, redacted handle whose
  plaintext is reachable only through `reveal()`.
- **Provisioning:** credentials are provisioned, rewrapped, and verified by
  offline commands (`credential:encrypt`, `credential:rewrap`, `credential:verify`).
  Plaintext is read from standard input only; writes are atomic with mode `0600`.
- **Bounds:** 1–256 credentials, 1–4096-byte secrets, a 1 MiB file, 1–4 master
  keys, 64-character IDs, and duplicate ID or `(keyId, iv)` rejection.

## Considered Options

- **Tenant-scoped or bring-your-own credentials:** rejected for this slice
  because it would require tenant-scoped catalogs, credential CRUD, and a new
  data boundary; SEC-002 is satisfied by deployment-owned credentials.
- **Plaintext environment value:** rejected because it violates SEC-002 directly.
- **Eager decryption at startup:** rejected because it keeps plaintext resident
  for the process lifetime.
- **HTTP credential administration:** rejected to keep provider secrets off the
  network surface.

## Consequences

- The production mock provider remains credential-free because it has no provider
  account; a deterministic test-only `credential-probe` adapter proves the path.
- A wrong-but-well-formed master key is detected at first request, not startup;
  `credential:verify` provides an offline preflight.
- Live provider integrations, BYOK, HTTP credential CRUD, routing changes,
  teams, budgets/quotas, telemetry/audit, and rate limiting remain separate,
  deferred decisions and are not approved by this ADR.
- This ADR does not authorize application changes by itself. The
  `provider-credential-protection` OpenSpec change carries the implementation and
  verification.