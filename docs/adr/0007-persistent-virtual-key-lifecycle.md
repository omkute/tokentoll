---
status: accepted
---

# ADR-0007: Persist virtual-key lifecycle via atomic file snapshots and tenant-scoped RBAC

## Context

`tenant-identity` (ADR-0005) and `rbac` (ADR-0006) established opaque bearer virtual keys and tenant-scoped role evaluation from startup configuration (`TENANT_KEYS`), requiring a process restart to add, rotate, or revoke keys. FR-009, SEC-001, SEC-002, SEC-003, ARC-003, NFR-001, NFR-003, and NFR-005 require a durable virtual-key lifecycle with hash-only storage, strict tenant isolation, bounded control-plane state, and zero disk or database I/O on the latency-sensitive chat request path. The persistence mechanism must also execute identically under both the production Node.js runtime (`node dist/server.js`) and the Bun test runner (`bun test`) without adding unapproved external services or native addons (PROC-002).

## Decision

The gateway supports an optional durable JSON registry file via `TENANT_KEYS_FILE` using Node.js built-in `node:fs/promises`, paired with an atomic in-memory lookup snapshot swap inside `TenantRegistry`:

- **Startup loading and bootstrap**: when `TENANT_KEYS_FILE` exists, startup loads and validates it and ignores `TENANT_KEYS`; when `TENANT_KEYS_FILE` is configured but absent (`ENOENT`), startup validates `TENANT_KEYS` and atomically bootstraps `TENANT_KEYS_FILE` with mode `0600` before opening the HTTP listener; when `TENANT_KEYS_FILE` is omitted, startup runs in memory from `TENANT_KEYS` and rejects lifecycle mutations with HTTP 503 `key_lifecycle_unavailable` before mutation.
- **Control-plane endpoints and RBAC**: the closed permission catalog is extended to `["chat.completions.create", "keys.manage"]`. `POST /v1/keys`, `POST /v1/keys/:keyId/rotate`, and `POST /v1/keys/:keyId/revoke` authenticate bearer virtual keys (`401 invalid_api_key`) and authorize `keys.manage` (`403 permission_denied`) within the caller's tenant before media-type checks, body parsing (4,096-byte cap), or mutation. A `keys.manage` holder has tenant-admin role-assignment authority and may assign any role defined in its own tenant (1–16 roles per key, 256 total keys per tenant including revoked tombstones). Cross-tenant and unknown `:keyId` targets return the same uniform HTTP 404 `key_not_found` (`param: "keyId"`).
- **One-time secret disclosure and atomic persistence**: plaintext keys (`tt_<keyId>_<secret>`) are returned only once on 201 create and 200 rotate responses with `Cache-Control: no-store` and `Pragma: no-cache`; only lowercase SHA-256 hex digests are stored in memory and on disk. Mutations are serialized in process, write a sibling temporary file with mode `0600`, flush (`FileHandle.sync()`), atomically rename over `TENANT_KEYS_FILE`, best-effort flush the parent directory, and swap the active in-memory snapshot only after durable write completion. Graceful shutdown refuses new mutations (`503 gateway_busy`) and awaits any in-flight write within `SHUTDOWN_GRACE_MS`.

## Considered Options

- **Built-in SQLite (`node:sqlite` or `bun:sqlite`)**: rejected because `bun:sqlite` does not exist in production Node.js (`node dist/server.js`) and `node:sqlite` is unavailable under the repository's Bun test runner, which would force dual runtime drivers where tests do not exercise the production storage adapter.
- **External database or native addon (`better-sqlite3`, `pg`)**: rejected for M6 because PROC-002 avoids unapproved external dependencies, native C++ build toolchains, or external database infrastructure for a single-process gateway.
- **CLI-only file mutation or global `ADMIN_API_KEY`**: rejected because an out-of-process CLI cannot atomically update a running gateway's in-memory snapshot without polling lag or signal races, and a global admin token would bypass the tenant-scoped RBAC model established in ADR-0006.

## Consequences

- Revoked keys remain in the tenant's registry as `enabled: false` tombstones to prevent `keyId` and digest reuse and preserve audit state; tombstones count toward the 256-key-per-tenant bound until pruned offline during maintenance.
- `TENANT_KEYS_FILE` provides single-process durability; multi-node distributed storage coordination remains deferred to later infrastructure slices.
- Teams, human user accounts, tenant or role CRUD APIs, key listing/read endpoints, provider-credential encryption, token pricing, budgets/quotas, asynchronous telemetry/audit emission, and Redis rate limiting or caching remain separate, deferred decisions and are not approved by this ADR.
- This ADR does not authorize application changes by itself. The `virtual-key-lifecycle` OpenSpec change carries the implementation and verification.
