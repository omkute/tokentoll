# Review findings: virtual-key-lifecycle

Reviewed the `virtual-key-lifecycle` implementation against FR-009, SEC-001, SEC-002, SEC-003, ARC-003, NFR-001, NFR-003, NFR-005, TEST-001, PROC-001, PROC-002, the change proposal/design, and the five delta specs (`virtual-key-lifecycle`, `tenant-identity`, `rbac`, `runtime-configuration`, `service-lifecycle`).

## Result

No blocking defect remains in authentication-before-authorization ordering, durable storage fail-closed enforcement, tenant-scoped key isolation, one-time secret disclosure and hash-only storage, atomic file persistence, hot-path separation, bounded resources, serialized mutations, or graceful shutdown drain. The implementation is ready for archive review after the recorded verification.

## Security, concurrency, lifecycle, and performance checks

- **Authentication-before-authorization and durable-backing ordering (`FR-009`, `SEC-001`, `SEC-003`):** In `src/http/keys.ts`, every `POST /v1/keys`, `POST /v1/keys/:keyId/rotate`, and `POST /v1/keys/:keyId/revoke` route runs `tenantRegistry.authenticate(...)` first (`401 invalid_api_key`), then runs `tenantRegistry.authorize(tenantContext, PERMISSION_KEYS_MANAGE)` (`403 permission_denied`), and then checks `tenantRegistry.durable` (`503 key_lifecycle_unavailable` when `TENANT_KEYS_FILE` is omitted) inside `onRequest` before media-type checks (`415`), 4,096-byte body parsing (`413`/`400`), or storage mutation.
- **Tenant-admin role assignment and strict tenant isolation (`FR-009`, `SEC-003`):** Tenant scope is derived exclusively from `request.tenantContext.tenantId`. A `keys.manage` caller has tenant-admin role-assignment authority and may assign 1–16 unique role identifiers defined in its own tenant (including roles the caller key does not hold itself), while unknown or cross-tenant role identifiers and client-supplied `tenant`, `tenantId`, `hash`, or `enabled` fields are rejected with `400 invalid_request`. On `rotate` and `revoke`, an unknown `:keyId` and a `:keyId` belonging to another tenant return the identical `404 key_not_found` envelope (`param: "keyId"`), preventing cross-tenant key enumeration or mutation.
- **One-time secret disclosure, caching prohibition, and hash-only persistence (`SEC-001`, `SEC-002`):** Plaintext virtual keys (`tt_<keyId>_<secret>`, 256-bit random secret encoded as 43-character canonical base64url) appear only once in `201` create and `200` rotate responses, which both set `Cache-Control: no-store` and `Pragma: no-cache`. `200` revoke responses return `{ id, enabled: false, roles }` with no `key` or `hash`. Only lowercase SHA-256 hex digests are stored in memory or written to `TENANT_KEYS_FILE`. Startup diagnostics, HTTP error envelopes, and process stdout/stderr never leak plaintext secrets, digests, file paths, or cross-tenant records.
- **Atomic file persistence and hot-path separation (`ARC-003`, `NFR-001`):** `writeTenantRegistryFile` writes the validated registry JSON to a sibling temporary file opened exclusively (`"wx"`) with mode `0600` and explicit `chmod(0o600)`, flushes file data (`FileHandle.sync()`), atomically renames over `TENANT_KEYS_FILE`, best-effort flushes the parent directory descriptor, and removes any temporary file if a step fails before rename. Only after durable persistence completes does `TenantRegistry` swap its immutable `currentSnapshot` pointer. Data-plane `authenticate` and `authorize` calls on `POST /v1/chat/completions` perform only in-memory `Map` lookups against `currentSnapshot` with zero filesystem I/O. If persistence fails, `currentSnapshot` remains unchanged and the endpoint returns `500 internal_error`.
- **Bounded resources, serialized mutations, and graceful shutdown (`NFR-001`, `NFR-003`, `NFR-005`):** Each tenant is bounded to 1–256 key records (including revoked tombstones; `409 key_limit_exceeded` when full), each key is bounded to 1–16 roles, and control-plane request bodies are bounded to 4,096 bytes (`413 request_too_large` on overflow). All registry mutations execute sequentially through a single per-instance promise chain (`mutationChain`) so concurrent requests cannot lose updates or violate uniqueness/count invariants. On Fastify `preClose` (triggered by `SIGINT`/`SIGTERM` or `app.close()`), `tenantRegistry.close()` sets `closing = true` to reject new mutations with `503 gateway_busy` and awaits the active persistence write so no temporary file or partial write is interrupted.

## Remaining follow-ups

### [P3] Revoked key tombstones count toward the 256-key per-tenant bound

Revoked keys are retained with `enabled: false` to prevent `keyId` and digest reuse and preserve audit history. Operators can rotate keys in place without increasing the key count or prune old tombstones offline during maintenance. Key deletion or key-listing endpoints remain out of scope for this slice.

### [P3] Single-process file persistence (`TENANT_KEYS_FILE`)

`TENANT_KEYS_FILE` provides durable persistence for a single gateway process. Multi-node distributed storage coordination, teams, tenant/role CRUD endpoints, provider-credential encryption (`provider-credential-protection`), token accounting/budgets/quotas, asynchronous telemetry/audit emission (M7), and Redis rate limiting/caching (M8) remain deferred to later roadmap slices as recorded in ADR-0007.

## Verification

- `bun run check`: exit 0
  - `prettier --check .`: exit 0 (All matched files use Prettier code style)
  - `eslint .`: exit 0
  - `tsc --noEmit -p tsconfig.json`: exit 0
  - `tsc -p tsconfig.build.json`: exit 0
  - `bun test`: exit 0 — 548 pass, 0 fail, 2,171 `expect()` calls across 28 files
- `openspec validate virtual-key-lifecycle --strict`: exit 0 (`Change 'virtual-key-lifecycle' is valid`)
- Completed tasks: 12/12 in 1 apply session
