# Design

## Context

See `proposal.md` for motivation and scope. Today `src/domain/tenant-identity.ts` parses `TENANT_KEYS` once at startup into an immutable `TenantRegistry` whose `authenticate` and `authorize` closures capture a static `Map<keyId, ResolvedKey>` and `Map<tenantId, Map<roleId, TenantRole>>`. Because there is no persistent store or mutation seam, creating, rotating, or revoking a key requires editing `TENANT_KEYS` and restarting the gateway.

Two runtime and architectural constraints govern this slice:
1. **Production Node.js vs. Bun test runner**: `package.json` runs the production server with `node dist/server.js` (Node.js 22+) and runs tests with `bun run build && bun test` (Bun 1.3.14). Any persistence choice must run identically under both runtimes without adding unapproved external services or native addons.
2. **Separation of operational planes (ARC-003, ADR-0001)**: Data-plane authentication and authorization on `POST /v1/chat/completions` must remain in-memory $O(1)$ lookups with zero filesystem or database I/O on the hot path, while control-plane mutations immediately update the serving snapshot after durable persistence succeeds.

## Goals / Non-Goals

**Goals:**

- Persist tenant/role/key registry state across restarts using a zero-dependency mechanism that works in both `node dist/server.js` and `bun test`.
- Bootstrap durable storage cleanly from `TENANT_KEYS` on first start while keeping pure in-memory `TENANT_KEYS` mode working for existing tests and ephemeral deployments.
- Expose tenant-isolated HTTP endpoints to create, rotate, and revoke virtual keys (`POST /v1/keys`, `POST /v1/keys/:keyId/rotate`, `POST /v1/keys/:keyId/revoke`), protected by bearer authentication and the `keys.manage` RBAC permission.
- Show a plaintext virtual key once on creation and rotation while storing only its lowercase SHA-256 hex digest.
- Swap the in-memory lookup snapshot atomically after each durable write so creation, rotation, and revocation take effect immediately on the next request.
- Bound control-plane body sizes, per-tenant key counts, per-key role assignments, and concurrent writes, and drain active writes cleanly on shutdown.

**Non-Goals:**

- Teams, human user accounts, or external identity providers.
- Tenant or role CRUD endpoints, or key list/read endpoints.
- Provider credential storage or authenticated encryption (deferred to `provider-credential-protection`).
- Token accounting, budgets, quotas, asynchronous telemetry/audit emission (M7), or Redis rate limiting/caching (M8).
- Multi-instance distributed storage coordination (deferred until a multi-node database or Redis slice is approved).

## Decisions

### 1. Persistence and runtime choice: Atomic file-backed JSON registry (`node:fs/promises`) with in-memory snapshot swap

**Options considered:**
- **Option A (Recommended): Atomic file-backed JSON store (`TENANT_KEYS_FILE`) using Node built-in `node:fs/promises` + immutable in-memory snapshot swap.** The on-disk format is the exact validated `TENANT_KEYS` JSON document (`{ "tenants": [...] }`) containing only SHA-256 hex digests and never plaintext secrets. On startup, if `TENANT_KEYS_FILE` exists, the service reads and validates it; if `TENANT_KEYS_FILE` is set but does not exist (`ENOENT`), the service validates `TENANT_KEYS` and writes it atomically to `TENANT_KEYS_FILE` with mode `0o600` before `app.listen`; if `TENANT_KEYS_FILE` is omitted, the service runs in memory from `TENANT_KEYS` and rejects `POST /v1/keys*` requests with HTTP 503 `key_lifecycle_unavailable` before any mutation so ephemeral keys are never silently created and lost on restart. Every durable mutation builds and validates the next immutable registry snapshot, writes the serialized JSON to a sibling temporary file (`<file>.<random>.tmp`) with mode `0o600` (and explicitly sets `chmod(0o600)` so process `umask` cannot leave wider permissions), flushes the file (`FileHandle.sync()`), atomically renames (`fs.rename`) over `TENANT_KEYS_FILE`, best-effort flushes the parent directory descriptor (`fs.open(dir, "r")` -> `dirHandle.sync()`) where supported by the platform/filesystem (ignoring `EINVAL`/`ENOTSUP`/`EISDIR`/`EPERM` on platforms that disallow directory `fsync`), and only then replaces the active in-memory snapshot pointer.
- **Option B: Built-in SQLite (`node:sqlite` or `bun:sqlite`).** Rejected because `bun:sqlite` fails in production (`node dist/server.js` throws `ERR_UNKNOWN_BUILTIN_MODULE: bun:sqlite`), and `node:sqlite` fails under the test runner (`bun test` in Bun 1.3.14 throws `No such built-in module: node:sqlite`). Bridging them would require dual runtime storage adapters where `bun test` never exercises the production Node SQLite driver during unit/HTTP tests.
- **Option C: External SQLite or PostgreSQL package (`better-sqlite3`, `pg`).** Rejected because `PROC-002` and M6 scope avoid unapproved external dependencies, native C++ addon build chains across Node and Bun, or external database infrastructure for a single-process gateway.

**Rationale:** Option A requires zero new dependencies, executes the exact same `node:fs/promises` code path in both `bun test` and `node dist/server.js`, preserves human-inspectable JSON compatibility with `TENANT_KEYS`, prevents truncated or half-written files via temp-file `fsync` + POSIX atomic `rename` (with best-effort parent-directory `fsync` where the OS and filesystem support it, without overclaiming power-loss metadata durability on filesystems that reject directory `fsync`), and keeps data-plane authentication/authorization at zero I/O via in-memory `Map` lookup. This implements `Durable registry loading and bootstrap migration`, `Atomic persistence and hot-path separation`, `Environment configuration contract`, and `Startup configuration validation`.

### 2. Administrative surface and authorization model: Tenant-scoped HTTP API authorized by `keys.manage`

**Options considered:**
- **Option A (Recommended): In-process HTTP control-plane endpoints (`POST /v1/keys`, `POST /v1/keys/:keyId/rotate`, `POST /v1/keys/:keyId/revoke`) authenticated by bearer virtual keys and authorized by a new `keys.manage` permission in the closed RBAC catalog.** Retain `bun run key:generate` as the offline bootstrap CLI helper.
- **Option B: CLI-only key lifecycle mutating the file from a separate process.** Rejected because an external CLI process mutating a file cannot update a running `node dist/server.js` in-memory registry immediately without file-watching polling lag or `SIGHUP` races, violating immediate revocation/rotation enforcement.
- **Option C: Separate global admin token (`ADMIN_API_KEY`) outside RBAC.** Rejected because `rbac` (`ADR-0006`) specifically established tenant-scoped roles and a closed permission catalog so `virtual-key-lifecycle` would reuse it rather than invent a parallel admin authentication mechanism.

**Rationale:** Option A reuses the existing `authenticate` -> `authorize` pipeline (`401 invalid_api_key` before `403 permission_denied`) and enforces `SEC-003` naturally: a key with an enabled role granting `keys.manage` can manage keys only within its own `request.tenantContext.tenantId`. Because `PERMISSION_CATALOG` is closed (`["chat.completions.create", "keys.manage"]`), chat-only keys (`chat.completions.create`) are denied with 403 on `/v1/keys*`, and key-admin-only keys (`keys.manage`) are denied with 403 on `/v1/chat/completions`, proving least-privilege separation. Role-assignment authority on `POST /v1/keys` uses explicit **tenant-admin semantics**: a caller key holding `keys.manage` may assign any role defined in its own tenant, even if the caller key does not hold that role itself (for example, a dedicated `key-admin` key with only `keys.manage` can provision workload keys assigned `chat-user` with `chat.completions.create` without the admin key needing chat permission itself). When `TENANT_KEYS_FILE` is not configured, authenticated and authorized `POST /v1/keys*` calls fail closed with HTTP 503 `key_lifecycle_unavailable` before body parsing or mutation so operators never accidentally issue unpersisted keys. This implements `Key lifecycle authentication and authorization`, `Tenant-scoped role definitions`, and `Permission evaluation`.

### 3. Creation, rotation, and revocation semantics

- **Creation (`POST /v1/keys`)**: Accepts `{"roles": ["..."], "id"?: "..."}`. `roles` must be a non-empty array of 1–16 unique role identifiers defined in the caller's tenant (evaluated under tenant-admin semantics: any role defined in the caller's tenant may be assigned). `id` is optional; if omitted, the service generates `key-<16 lowercase hex>` (64 bits of randomness; retried up to 4 times on the negligible chance of an in-registry collision). If `id` is supplied, it must match `^[a-z0-9-]{1,32}$` and must not collide with any existing key identifier across all tenants (active or revoked); a collision returns HTTP 409 `key_conflict`. A 32-byte (256-bit) secret is generated with `crypto.randomBytes(32).toString("base64url")`. Only its lowercase SHA-256 hex digest is stored. The response is HTTP 201 `{ id, key: "tt_<id>_<secret>", enabled: true, roles }` with `Cache-Control: no-store` and `Pragma: no-cache` headers so intermediaries and clients do not cache the one-time secret. This implements `Tenant-scoped virtual key creation`, `One-time secret response caching prohibition`, and `Hash-only key storage`.
- **Rotation (`POST /v1/keys/:keyId/rotate`)**: Accepts no body or `{}`. Validates `:keyId` against `^[a-z0-9-]{1,32}$` (400 `invalid_request` if malformed). Looks up `:keyId` within the caller's tenant. If the key does not exist or belongs to another tenant, returns HTTP 404 `key_not_found` (`param: "keyId"`). If the key has `enabled: false`, returns HTTP 409 `key_revoked` (revoked keys are terminal and cannot be re-activated by rotation). Otherwise generates a fresh 256-bit secret, replaces `hash` in place while keeping `id`, `enabled: true`, and `roles`, persists, swaps the snapshot, and returns HTTP 200 `{ id, key: "tt_<id>_<newSecret>", enabled: true, roles }` with `Cache-Control: no-store` and `Pragma: no-cache` headers. The old secret fails with 401 on the very next request. Rotating a key in place was chosen over create-plus-delete so `keyId` continuity and role assignments are preserved for operators. This implements `Virtual key rotation`, `One-time secret response caching prohibition`, and `Bearer virtual-key authentication`.
- **Revocation (`POST /v1/keys/:keyId/revoke`)**: Accepts no body or `{}`. Validates `:keyId` format (400 if malformed) and tenant ownership (404 `key_not_found` if missing or cross-tenant). Sets `enabled: false` on the key record while retaining the record in the tenant's `keys` array, persists, swaps the snapshot, and returns HTTP 200 `{ id, enabled: false, roles }` (no `key` or `hash`). Retaining the disabled record rather than deleting it preserves the tombstone in durable storage, prevents `keyId` or digest reuse, and satisfies `Bearer virtual-key authentication` (`enabled: false` returns 401 `invalid_api_key`). Revoking an already-revoked key is idempotent and returns HTTP 200 `{ id, enabled: false, roles }` without an unnecessary disk write if already `enabled: false` (or after a no-op state check). Self-rotation and self-revocation are allowed so a bootstrap admin key can rotate itself or decommission itself after provisioning a replacement key. This implements `Virtual key revocation` and `Cross-tenant key isolation on lifecycle operations`.

### 4. Error taxonomy and uniform cross-tenant 404

`src/http/proxy-errors.ts` gains five control-plane error codes using the existing fixed error envelope `{"error":{"message":...,"type":...,"param":...,"code":...}}`:

| Code | HTTP | Type | Param | Message |
| --- | --- | --- | --- | --- |
| `key_not_found` | 404 | `invalid_request_error` | `"keyId"` | `"Key not found."` |
| `key_conflict` | 409 | `invalid_request_error` | `null` | `"Key already exists."` |
| `key_revoked` | 409 | `invalid_request_error` | `null` | `"Key is revoked."` |
| `key_limit_exceeded` | 409 | `invalid_request_error` | `null` | `"Tenant key limit exceeded."` |
| `key_lifecycle_unavailable` | 503 | `server_error` | `null` | `"Key lifecycle requires durable storage."` |

Returning the identical 404 `key_not_found` whether `:keyId` is unknown or belongs to another tenant ensures a compromised `keys.manage` key in tenant A cannot probe whether a key identifier exists in tenant B (`SEC-003`). Returning 503 `key_lifecycle_unavailable` when `TENANT_KEYS_FILE` is omitted prevents silent ephemeral key mutations that would be lost on restart. This implements `Key lifecycle authentication and authorization` and `Cross-tenant key isolation on lifecycle operations`.

### 5. Bounded resources, serialized mutations, and graceful shutdown

- **Per-tenant key bound (`256`) and per-key role bound (`16`)**: Enforced both during startup registry validation (`createTenantRegistry`) and during `POST /v1/keys`. Because revoked keys remain as tombstones, the 256-key bound caps total memory and JSON file size per tenant (`NFR-001`, `NFR-005`). Exceeding 256 keys on `POST /v1/keys` returns 409 `key_limit_exceeded`.
- **Control-plane body limit (`4,096` bytes)**: Registered on `/v1/keys*` routes. For `POST /v1/keys`, `Content-Type` must be UTF-8 `application/json` (with optional `identity` encoding). For `rotate` and `revoke`, an empty body (with or without `Content-Type`) or an empty JSON object `{}` with `application/json` is accepted; any non-empty or non-`{}` body returns 400/415.
- **Serialized mutation queue and shutdown coordination**: All registry mutations (`createKey`, `rotateKey`, `revokeKey`) run through a single in-process promise chain (`mutationLock`) inside the `TenantRegistry` store. Each step reads the latest snapshot after acquiring the lock, preventing lost updates under concurrent calls. When Fastify `preClose` begins, the store sets `closing = true`, rejects any newly arriving mutation with HTTP 503 `gateway_busy`, and awaits the currently active persistence write so no temporary file or half-finished rename is interrupted by listener closure (`NFR-003`). This implements `Control-plane byte bounds, serialized mutations, and secrecy` and `Graceful signal shutdown`.

## Risks / Trade-offs

- **Revoked key tombstones count toward the 256-key per-tenant bound** → Retaining revoked records prevents `keyId` and digest reuse and keeps audit history intact, but a tenant that creates and revokes 256 keys will hit `key_limit_exceeded`. Mitigation: 256 keys per tenant is generous for M6; operators can rotate existing keys in place (which does not increase key count) or prune old tombstones offline during maintenance.
- **Single-process file persistence (`TENANT_KEYS_FILE`) is not shared across multiple gateway replicas** → Accepted for M6; multi-instance coordination is deferred until external persistence/Redis milestones (M8+).
- **Self-revocation can lock out a tenant's last `keys.manage` key** → Allowing self-revocation is necessary for clean bootstrap key decommissioning after creating a replacement key. Mitigation: operators can always recover by updating `TENANT_KEYS_FILE` (or `TENANT_KEYS`) and restarting the process.
- **Precedence when both `TENANT_KEYS_FILE` and `TENANT_KEYS` are set** → Once `TENANT_KEYS_FILE` exists on disk, startup loads `TENANT_KEYS_FILE` and ignores `TENANT_KEYS` so runtime creations, rotations, and revocations are not silently overwritten on restart by the initial bootstrap environment variable.

## Migration Plan

1. **In-memory compatible upgrade**: Existing deployments and tests that set only `TENANT_KEYS` require no configuration changes unless they want a key to call `/v1/keys*` (in which case a tenant role must include `"keys.manage"`).
2. **Enabling durable key lifecycle**:
   - Add a role granting `"keys.manage"` (for example `key-admin`) to the tenant's `roles` array in `TENANT_KEYS` and assign it to an initial bootstrap key.
   - Set `TENANT_KEYS_FILE` to a writable file path (for example `./data/tenant-keys.json`).
   - Start the service; startup validates `TENANT_KEYS`, atomically creates `TENANT_KEYS_FILE`, and opens the listener.
   - Use the bootstrap key to call `POST /v1/keys` or `POST /v1/keys/:keyId/rotate`, then optionally revoke the initial bootstrap key via `POST /v1/keys/:keyId/revoke`.
3. **Rollback**:
   - If rolling back to the `rbac` slice binary, unset `TENANT_KEYS_FILE`, remove `"keys.manage"` from role `permissions` in `TENANT_KEYS` (because the `rbac` parser rejects permissions outside `["chat.completions.create"]`), and provide active key hashes in `TENANT_KEYS`.
