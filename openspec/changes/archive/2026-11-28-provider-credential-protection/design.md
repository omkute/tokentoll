# Design

## Context

See `proposal.md` for motivation and scope. The current gateway authenticates tenants through an in-memory `TenantRegistry` snapshot of hashed virtual keys, selects a `ModelDeployment` from a global catalog, and invokes a `ProviderAdapter` with a neutral request, the deployment, and an optional cancellation signal. Deployments have no credential field, the adapter invocation has no credential channel, and the only production adapter is a deterministic mock with no provider account.

Three constraints shape this slice:

1. **Runtime parity:** production runs `node dist/server.js` (Node.js 22+) and tests run under Bun. The design must use Node built-ins only, with no native addon or external service.
2. **Plane separation (ARC-003, ADR-0001):** chat requests must not perform disk I/O. Credential ciphertext and master keys are loaded once at startup; only bounded in-memory decryption may occur on the request path.
3. **Secret hygiene (SEC-001, SEC-002):** plaintext credentials must not appear in configuration, persistence, logs, errors, startup diagnostics, or HTTP responses, and stored credentials must use authenticated encryption.

## Goals / Non-Goals

**Goals:**

- Represent provider credentials as deployment-owned control-plane references, not tenant data.
- Store credentials in a separate, versioned, authenticated-encrypted file with a bounded master-key ring.
- Resolve a credential only for the selected adapter invocation and pass a redacted handle.
- Fail startup and runtime closed without leaking credential material.
- Provide an offline provisioning, verification, and master-key-rewrap workflow.
- Prove the path with a deterministic test adapter that consumes the resolved plaintext.

**Non-Goals:**

- Live provider integrations, provider SDKs, network clients, or provider API calls.
- Tenant-scoped or bring-your-own provider credentials.
- HTTP credential CRUD, key listing, or a credential administration API.
- Routing, eligibility, retry, fallback, or circuit-breaking changes.
- Teams, budgets, quotas, telemetry/audit delivery, or rate limiting.
- Changing the virtual-key registry format or lifecycle behavior beyond extracting the shared atomic-file write seam.

## Decisions

### 1. Credential ownership: gateway/deployment-owned, not tenant-scoped

**Options considered:**

- **Option A (Recommended): Deployment-owned credentials.** A deployment carries an opaque `credentialId`; the credential belongs to the operator's provider account and authorizes the gateway, not the tenant.
- **Option B: Tenant-scoped or bring-your-own credentials.** Each tenant stores its own provider secret, and routing selects a tenant-specific credential.
- **Option C: Global plaintext environment value.** A provider key is supplied directly through deployment configuration or an environment variable.

**Rationale:** Option A matches the architecture, where the control plane manages deployments and credentials and tenants authenticate with virtual keys. It satisfies SEC-002 without inventing tenant secret ownership, per-tenant provider accounts, cross-tenant credential isolation, or billing pass-through. A credential can be shared by several deployments of the same provider account without duplicating ciphertext. Option B is a larger BYOK product decision that would require tenant-scoped catalogs, credential CRUD, and SEC-003 enforcement at a new data boundary; it is not required by SEC-002. Option C violates SEC-002 directly. This implements `Deployment-owned credential scope` and `Deployment credential reference`.

### 2. Storage: separate encrypted credentials file plus a shared atomic-write seam

**Options considered:**

- **Option A (Recommended): A separate `PROVIDER_CREDENTIALS_FILE` JSON envelope.** Credentials have their own file, version, bounds, and operator workflow, independent of tenant key storage.
- **Option B: Reuse `TENANT_KEYS_FILE` with a top-level `providerCredentials` array.** One file holds both tenant keys and provider credentials.
- **Option C: Ciphertext JSON in an environment variable.** Operators paste an encrypted document into `PROVIDER_CREDENTIALS`.
- **Option D: External database, KMS, or secret manager.** Store ciphertext or keys in an unapproved external service.

**Rationale:** Option A keeps tenant identity data and provider infrastructure secrets in separate data boundaries, works even when `TENANT_KEYS_FILE` is omitted (in-memory tenant mode), and lets the credential file have its own version and bounds. Option B couples two lifecycles, forces durable tenant storage before credentials can be used, and mixes tenant and deployment control-plane data. Option C makes rotation and bounded validation awkward and risks accidental environment dumps. Option D adds unapproved infrastructure and dependencies. To avoid duplicating the already-tested atomic write logic, a narrow `readJsonFileBounded` / `writeJsonFileAtomic` helper is extracted from the tenant registry implementation and reused; the `TENANT_KEYS_FILE` format, permissions, and behavior stay unchanged. This implements `Authenticated encryption envelope`, `Bounded credential store`, and `Provider credential startup and shutdown`.

### 3. Encryption: per-record AES-256-GCM with AAD and a bounded master-key ring

**File envelope:**

```json
{
  "version": 1,
  "credentials": [
    {
      "id": "cred-primary",
      "algorithm": "aes-256-gcm",
      "keyId": "mk-2026-11",
      "iv": "<base64url 12 bytes>",
      "ciphertext": "<base64url 1..4096 bytes>",
      "tag": "<base64url 16 bytes>"
    }
  ]
}
```

- **AEAD:** AES-256-GCM with a fresh 96-bit random IV per encryption and a 128-bit tag. The AAD is the UTF-8 string `provider-credential:v1:<credentialId>:<keyId>:aes-256-gcm`, binding the envelope version, record identity, key identity, and algorithm. Swapping ciphertext between records or changing metadata fails authentication.
- **Master-key ring:** `PROVIDER_CREDENTIALS_MASTER_KEYS` is a JSON object of 1–4 key IDs mapped to base64url 256-bit keys. `PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID` selects the encryption key. Decryption uses the record's `keyId`; a record whose key is absent from the ring fails startup.
- **Nonce handling:** IVs are generated with `node:crypto` `randomBytes(12)`. Duplicate `(keyId, iv)` pairs are rejected at startup because GCM nonce reuse under one key is catastrophic. No IV is ever derived from a credential ID, counter, or timestamp.
- **Rotation:** add the new key to the ring and make it active; restart so the ring is loaded; run the offline rewrap command to decrypt with each record's key and re-encrypt under the active key with fresh IVs; remove the old key; restart. If the old key is removed before rewrap, startup fails closed on records that still reference it.

**Options considered:** AES-256-CBC with a separate HMAC (rejected: two-key misuse risk and more code), ChaCha20-Poly1305 (rejected: AES-GCM is available in Node and sufficient), whole-file encryption with one nonce (rejected: any update re-encrypts everything and makes per-credential rotation harder), and KMS envelope encryption (deferred: external service not approved for M6). This implements `Authenticated encryption envelope` and `Versioned envelope and master-key ring`.

### 4. Reference and resolution: lazy at adapter invocation with a redacted handle

- `ModelDeployment` gains an optional `credentialId` matching `^[a-z0-9-]{1,64}$`. The descriptor still contains no secret field. Catalog construction validates that every reference exists in the loaded credential store.
- `ProviderCredentialStore` loads ciphertext records and the key ring at startup and exposes `resolve(credentialId): ResolvedProviderCredential`. `resolve` is synchronous AES-GCM decryption, bounded by the 4,096-byte ciphertext limit. It is called in the chat route after deployment selection and before admission, so a failure consumes no admission permit. For streaming, it is called before the first SSE frame is committed.
- `ProviderInvocation` gains an optional `credential?: ResolvedProviderCredential`. The handle stores the plaintext in a private `#secret` field, exposes it only through `reveal()`, and implements `toJSON()`, `toString()`, and the Node inspection symbol to return `[REDACTED]`. It is frozen. Adapters must not retain it beyond the invocation.
- No plaintext cache: each invocation decrypts its own credential. This avoids long-lived plaintext, keeps master-key rotation effective after restart, and bounds memory to one transient secret per in-flight invocation.
- Resolution failure is mapped to the fixed HTTP 503 `credential_unavailable` envelope; the adapter is not invoked and no retry or fallback occurs.

**Options considered:** eager decryption at startup (rejected: plaintext resident for the process lifetime and exposed to startup paths), adapters reading the store directly (rejected: couples adapters to gateway storage and makes provider translation non-neutral), resolving in the router or eligibility filter (rejected: may decrypt credentials for deployments that are not selected, and eligibility is not an invocation boundary), and caching plaintext (rejected: larger exposure and rotation lag). This implements `Just-in-time credential resolution`, `Fail-closed credential resolution`, `Resolved credential at adapter boundary`, and `Provider credential failure classification`.

### 5. Startup validation and fail-closed behavior

- `loadRuntimeConfig` validates variable presence coupling, the file path, the key-ring JSON shape, key-ID syntax, and 32-byte key length. It never prints values.
- `initializeProviderCredentialStore` reads the file with a size bound, validates the envelope version, algorithm, record fields, ID and IV uniqueness, ciphertext lengths, and key-ring coverage. It does not decrypt credentials at startup; it only holds ciphertext and key material.
- Catalog construction rejects a deployment whose `credentialId` has no stored record. This runs before `app.listen`, so a missing reference is a startup failure.
- A wrong-but-well-formed master key is not detected until the first resolution. This is the deliberate cost of keeping plaintext out of startup. The offline `credential:verify` command decrypts every record and reports only success or a value-free failure, giving operators a preflight without changing the runtime invariant.
- Startup failures use a `ProviderCredentialConfigError` that names only the variable and a value-free field path. `main` logs the message and exits non-zero.

**Options considered:** decrypting every record at startup to verify tags (rejected: transient plaintext in startup and a weaker "resolve only at invocation" invariant), no startup validation (rejected: missing references and malformed envelopes would surface per request), and auto-creating an empty credential file (rejected: silently masks missing credentials). This implements `Provider credential configuration contract`, `Provider credential configuration diagnostics`, and `Fail-closed credential resolution`.

### 6. Bounds, resources, and shutdown

- Store bounds: 1–256 credentials, 1–4,096-byte secrets, 1 MiB file, 1–4 master keys, 64-character credential IDs, 12-byte IV, 16-byte tag, duplicate ID and `(keyId, iv)` rejection.
- Startup reads the file once and closes the handle. The server holds no credential file handle, timer, socket, worker, or queue for credentials, and never writes the credential file.
- Shutdown needs no credential drain; the existing listener close and stream abort paths are unchanged. The offline CLI writes through a sibling temporary file with mode `0600`, flushes, renames atomically, best-effort flushes the parent directory, and removes the temporary file on failure.
- Decryption work is bounded by the 4,096-byte secret limit and runs once per admitted invocation. It is not cached and does not allocate unbounded buffers.

This implements `Bounded credential store`, `Offline credential provisioning and rewrap`, and `Provider credential startup and shutdown`.

### 7. Test proof: a deterministic credential-probe adapter

A test-only `credential-probe` adapter implements `ProviderAdapter`, records each invocation, asserts that `invocation.credential?.reveal()` equals a known sentinel, and returns a fixed normalized response or stream. Integration tests build `createApp` with a real encrypted credential file, a real `ProviderCredentialStore`, a deployment carrying `credentialId`, and this adapter. They prove that the credential is decrypted from the file, reaches the adapter, is absent when the deployment has no reference, and fails closed on tampering or a missing key without invoking the adapter or consuming a permit.

**Options considered:** extending the production mock provider with a credential-assertion mode (rejected: test-only behavior in production surface), and treating the credential handle as a type-only field (rejected: a hollow seam that would not prove decryption, resolution, or redaction). The production mock remains credential-free because it has no provider account. This implements `Just-in-time credential resolution` and `Credentialed deployment succeeds`.

### 8. Shared persistence seam

The only virtual-key lifecycle touch is extracting the existing atomic JSON read/write behavior into a small storage helper and calling it from both the tenant registry and the credential commands. The registry's JSON shape, permissions, mutation serialization, and shutdown behavior do not change. Duplicating the write logic was rejected because the two copies would drift on fsync, permission, and rename handling. Reusing `TENANT_KEYS_FILE` itself was rejected in Decision 2.

## Risks / Trade-offs

- **A wrong master key is detected at first request, not startup** → The `credential:verify` command provides an offline preflight; startup still validates key length, key-ID coverage, and envelope structure. This is the cost of keeping plaintext out of startup.
- **Credential metadata is visible in the file** → IDs, key IDs, IVs, and ciphertext lengths are not secret; plaintext is protected by AEAD, and the file is mode `0600`. Hiding metadata would require whole-file encryption and complicate rotation.
- **Offline provisioning requires a restart** → The server reads the file once to avoid hot-path disk I/O and file-watch races. Operators provision, verify, and restart. This is acceptable for M6 and matches the control-plane/data-plane split.
- **Single-process file store** → Multiple gateway replicas do not share credential updates. Multi-node persistence remains deferred; each replica must be provisioned with the same file and key ring.
- **Per-invocation AES-GCM cost** → The operation is bounded by 4,096 bytes and avoids network I/O. If a later benchmark shows material overhead, a bounded cache can be considered as a separate change with explicit exposure and rotation semantics.
- **Only a test adapter consumes credentials in this slice** → The production mock has no provider account, so the seam is real but not exercised by a live provider until an integration slice. The deterministic probe prevents the type from becoming hollow.
- **No HTTP credential CRUD** → Operators need filesystem or secret-manager access to the credential file and key ring. This avoids exposing provider secrets over HTTP and keeps the control-plane surface small.
- **Rollback to an older binary** → Older code ignores the new environment variables but may reject a deployment descriptor containing `credentialId`. Rollback requires removing that field and unsetting the credential variables; the encrypted file may remain on disk.
- **Key-ring size of four** → Enough for a rolling rotation; operators must finish rewrap before removing an old key or startup fails closed.

## Migration Plan

1. **Existing deployments:** no change. The default `mock-chat` deployment omits `credentialId`, so startup and chat behavior are unchanged.
2. **Adopting credentials:**
   - Generate one or more 32-byte master keys and encode them as base64url.
   - Set `PROVIDER_CREDENTIALS_MASTER_KEYS` to a JSON object of key IDs to keys, set `PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID`, and set `PROVIDER_CREDENTIALS_FILE`.
   - Pipe each provider secret to `bun run credential:encrypt --id <credential-id>`; the command writes the encrypted file with mode `0600`.
   - Run `bun run credential:verify` to confirm every record authenticates.
   - Add `credentialId` to the target deployment descriptor and restart.
3. **Credential value rotation:** rerun `credential:encrypt` with the same ID and the new secret, run `credential:verify`, and restart. The old ciphertext is replaced atomically.
4. **Master-key rotation:** add the new key to the ring and make it active; restart; run `bun run credential:rewrap`; remove the old key; restart. If rewrap has not completed, keep the old key in the ring so startup remains valid.
5. **Rollback:** remove `credentialId` from deployments, unset the three credential variables, and restart the previous binary. The encrypted file can be retained for a later retry; it contains no plaintext.
6. **Verification:** startup must fail for a missing file, malformed envelope, absent record key, unknown deployment reference, or over-bound store; a credentialed chat request through the test adapter must succeed; tampering must return 503 `credential_unavailable` without invoking the adapter.

## Open Questions

- Whether a future tenant-scoped or bring-your-own credential capability should reuse this envelope with a tenant scope in the AAD, rather than a separate format. Deferred until BYOK is approved.
- Whether a future control-plane API should replace offline provisioning. Deferred; this slice intentionally keeps credentials off HTTP.
- Whether a future secret manager or KMS should own master-key custody. Deferred; the environment key ring is the M6 mechanism and is replaceable behind the same store interface.
