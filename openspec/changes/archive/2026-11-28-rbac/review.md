# Review findings: rbac

Reviewed the `rbac` implementation against FR-009, SEC-001, SEC-003, NFR-001, TEST-001, PROC-001, PROC-002, the change proposal/design, and the three delta specs (`rbac`, `tenant-identity`, `openai-chat-completions`).

## Result

No blocking defect remains in authentication-before-authorization ordering, tenant-scoped role resolution, fail-closed denial, 403 secrecy, startup validation, rollback behavior, or shutdown impact. The implementation is ready for archive review after the recorded verification.

## Security and lifecycle checks

- **Authentication-before-authorization ordering:** In `src/http/chat-completions.ts`, route `onRequest` runs `tenantRegistry.authenticate(...)` first (`401 invalid_api_key`), then runs `tenantRegistry.authorize(tenantContext, PERMISSION_CHAT_COMPLETIONS_CREATE)` (`403 permission_denied`), and only then performs media-type validation (`415`), JSON body parsing (`400`/`413`), model resolution (`404`), deployment eligibility (`503 deployment_unavailable`), and admission (`503 gateway_busy`). Disabled tenants or keys fail authentication (`401`); disabled roles pass authentication and fail authorization (`403`).
- **Tenant-scoped role resolution:** `createTenantRegistry` indexes role maps per tenant (`rolesByTenant`) and validates that every key assigns only roles defined in its own tenant. `authorize(context, permission)` resolves the key and its tenant role map strictly from the authenticated `TenantContext`, rejecting unknown or mismatched tenant/key pairs with `tenant_mismatch`. Colliding role identifiers across tenants are isolated to their respective tenant maps, and client-supplied `tenant`, `role`, or `roles` payload fields never influence authorization (`403` for denied keys before body parsing; `400 invalid_request` for authorized keys).
- **Fail-closed denial:** `evaluatePermission` allows an operation only when at least one enabled assigned role contains the target permission from the closed catalog (`chat.completions.create`). Disabled roles contribute no permissions. Every denial returns a frozen `{ allowed: false, reason }` decision with deterministic precedence (`allowed` > `role_disabled` > `role_not_found` > `permission_not_granted`, plus `tenant_mismatch` for context invariant mismatches) and throws `new ProxyError("permission_denied")` before any adapter call or admission permit acquisition.
- **403 secrecy and audit inputs:** All authorization denials produce the fixed HTTP 403 envelope (`type: "permission_error"`, `code: "permission_denied"`, `param: null`, `message: "Permission denied."`). `request.authorizationDecision` holds the frozen `{ allowed, reason }` record in-process for future FR-013 audit/telemetry consumers, while HTTP responses and captured stdout/stderr contain no role identifiers, permission names, tenant identifiers, key identifiers, credentials, request content, or internal denial reasons.
- **Startup validation:** `createTenantRegistry` and `loadTenantRegistry` require non-empty tenant `roles`, valid `[a-z0-9-]{1,32}` role identifiers unique per tenant, explicit boolean `enabled` flags, non-empty unique permissions from `PERMISSION_CATALOG` (rejecting unknown permissions and `*`), and non-empty unique key `roles` referencing same-tenant roles. Any failure throws `TenantRegistryConfigError` with value-free `invalidPaths` before `app.listen`.
- **Rollback behavior:** The extended `TENANT_KEYS` shape (`roles` on tenants and keys) is breaking. Rolling back to a pre-RBAC binary requires restoring the prior registry shape because the pre-RBAC strict parser rejects unknown `roles` fields, and rolling back removes least-privilege authorization enforcement. This constraint is documented in `README.md`, `design.md`, and `ADR-0006`.
- **Shutdown impact:** Authorization is synchronous, in-memory map lookup and adds no timers, sockets, streams, pools, or background workers. The `preClose` stream-abort loop and `SHUTDOWN_GRACE_MS` lifecycle are unaffected.

## Remaining follow-ups

### [P3] Teams, persistent role/key storage, and key lifecycle remain later M6 work

This slice implements key-assigned, tenant-scoped roles on static startup configuration (`TENANT_KEYS`). Role or key assignment changes require a process restart. Team-level grouping under FR-009, persistent role/key storage, key creation/rotation/revocation APIs (`virtual-key-lifecycle`), and provider-credential protection remain deferred to subsequent M6 slices as recorded in ADR-0006.

### [P3] Audit and telemetry emission of `authorizationDecision` waits for M7

`request.authorizationDecision` captures the bounded `{ allowed, reason }` decision without logging or serializing it. Async audit/telemetry delivery under FR-013 and ADR-0004 will consume this seam in M7.

### [P3] Additional permissions wait for control-plane and additional data-plane operations

`PERMISSION_CATALOG` is intentionally closed to `chat.completions.create`. Future slices introducing key-lifecycle or administrative endpoints must explicitly add their permissions to the catalog.

## Verification

- `bun run check`: exit 0
  - `prettier --check .`: exit 0 (All matched files use Prettier code style)
  - `eslint .`: exit 0
  - `tsc --noEmit -p tsconfig.json`: exit 0
  - `tsc -p tsconfig.build.json`: exit 0
  - `bun test`: exit 0 — 512 pass, 0 fail, 1,757 `expect()` calls across 27 files
- `openspec validate rbac --strict`: exit 0 (`Change 'rbac' is valid`)
