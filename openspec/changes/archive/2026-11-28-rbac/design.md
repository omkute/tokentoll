# Design

## Context

See `proposal.md` for motivation. `tenant-identity` established a frozen `{ tenantId, keyId }` context from `TENANT_KEYS`, and the chat route authenticates in `onRequest` before media-type checks, body parsing, model resolution, eligibility, and admission (see `src/http/chat-completions.ts`). The registry parser is strict, immutable for the process lifetime, and validates every field before `app.listen` (see `src/domain/tenant-identity.ts`).

Only one protected data-plane operation exists: `POST /v1/chat/completions`. There is no administrative API, persistence, team model, or key lifecycle yet. The authorization model must be useful now, storage-neutral for later, and impossible to bypass by supplying a tenant or role in the request.

## Goals / Non-Goals

**Goals:**

- Define a tenant-scoped role model with a closed permission catalog.
- Assign roles to virtual keys and evaluate permissions from trusted identity only.
- Fail closed with a uniform 403 before validation, routing, or admission.
- Keep role and permission details out of responses, errors, and logs.
- Leave a storage-neutral decision seam for future audit/telemetry and persistent lifecycle work.

**Non-Goals:**

- Teams, users, or human identity.
- Administrative CRUD, role management APIs, or persistent role storage.
- Key rotation, revocation, or creation workflows.
- Provider credential protection, quotas, budgets, rate limits, or telemetry delivery.
- Model-level or deployment-level authorization; this slice authorizes the chat operation only.

## Decisions

### Tenant-scoped roles, assigned to keys

Roles live inside each tenant record, and every key assigns one or more roles from its own tenant. Effective permissions are the union of the key's enabled roles. This was chosen over tenant-wide roles because a tenant can then issue least-privilege keys for different workloads without a team model. It was chosen over global roles because tenant-scoped definitions make cross-tenant role references a startup error and give SEC-003 a concrete, testable boundary even before other tenant-scoped data exists. The cost is duplicated role definitions across tenants; that is acceptable for static configuration and matches a future control plane where tenant administrators manage their own roles.

A key may hold multiple roles because additive union is simple and avoids a later breaking change from `role` to `roles`. There are no deny rules in this slice, so union has no precedence ambiguity. Disabled roles contribute nothing; if no enabled role grants the permission, authorization denies.

### Closed permission catalog in code

The catalog contains exactly `chat.completions.create` and is defined in code, not configuration. Roles may reference only catalog entries; unknown permissions, including `*`, fail startup. A wildcard was rejected because it would silently grant future operations and undermine least privilege. Adding an operation later requires adding its permission explicitly in the change that introduces the operation.

### Extend `TENANT_KEYS` rather than add a second policy variable

Roles and key assignments are part of the same registry document:

```json
{
  "tenants": [
    {
      "id": "acme",
      "name": "Acme",
      "enabled": true,
      "roles": [
        {
          "id": "chat-user",
          "enabled": true,
          "permissions": ["chat.completions.create"]
        }
      ],
      "keys": [
        {
          "id": "key-01",
          "hash": "<64 lowercase hex>",
          "enabled": true,
          "roles": ["chat-user"]
        }
      ]
    }
  ]
}
```

One document keeps authentication and authorization atomic: a key cannot reference a missing role, a role cannot reference an unknown permission, and tenant boundaries are validated in one pass. A separate `RBAC_POLICY` variable would require cross-document referential checks and two sources of truth. The tradeoff is a breaking registry shape change; it is documented and validated before startup. This implements the `Tenant and key registry`, `Registry integrity`, `Tenant-scoped role definitions`, and `Key role assignment` requirements.

### Registry validation is value-free and fail-closed

Role identifiers use the same `[a-z0-9-]{1,32}` shape as key identifiers and are unique within a tenant. Permissions must be non-empty, unique within a role, and present in the catalog. Every key must assign at least one role, with no duplicates, and every referenced role must exist in the same tenant. Disabled roles are valid and are skipped during evaluation. Validation reuses the existing value-free `invalidPaths` diagnostic convention and never prints role names, permissions, tenant names, or hashes.

Authentication still requires both the key and tenant to be enabled. A disabled role does not make authentication fail; it makes authorization deny. This distinction preserves the 401/403 precedence: a disabled key or tenant is an authentication failure, while a disabled role is an authorization failure.

### Authorization after authentication, before everything else

The chat route's `onRequest` hook becomes:

```text
parse bearer key -> authenticate -> 401 invalid_api_key
                 -> authorize permission -> 403 permission_denied
                 -> media-type check -> 415
handler: parse body -> 400
         resolve model -> 404
         evaluate eligibility -> 503
         admit -> 503
         invoke adapter
```

Authorization before body parsing means an unauthorized caller cannot consume parsing, model resolution, eligibility, or admission work, and cannot use error differences to probe models or body limits. The cost is that a denied request with a malformed body receives 403 rather than 400. This ordering implements `Authorization precedence` and `Uniform authorization failure`.

The registry exposes an `authorize(context, permission)` seam that resolves roles only through the authenticated context's tenant. A request body or header cannot supply a tenant or role. The existing request parser still rejects unknown root fields, including `tenant` and `role`, with 400 for authorized keys; a denied key receives 403 before that parsing.

### Uniform 403 with a new permission error type

Authorization failures return:

```json
{
  "error": {
    "message": "Permission denied.",
    "type": "permission_error",
    "param": null,
    "code": "permission_denied"
  }
}
```

`permission_error` was chosen over reusing `invalid_request_error` because the credential is valid and the request shape may be valid; the caller lacks authority. The message, type, code, and null param are fixed. Missing permission, disabled roles, and any internal role resolution failure are indistinguishable to the client. Authentication failure remains the existing 401 `invalid_api_key` envelope.

### Bounded internal decision record, no logging

Authorization returns a frozen internal result such as `{ allowed, reason }`, where `reason` is a stable code (`allowed`, `permission_not_granted`, `role_disabled`, `role_not_found`, `tenant_mismatch`). The hook maps any denial to the same 403. The record contains no request content or credentials and is not logged or serialized in this slice; future audit/telemetry work can consume it under FR-013. Domain and HTTP tests can inspect the result to prove denial causes while the response stays uniform. This supports the `Sensitive authorization data` requirement and avoids inventing a telemetry transport before M7.

Denial-reason precedence is deterministic: `allowed` comes first whenever any enabled assigned role grants the permission; otherwise `role_disabled` applies if a disabled assigned role carries the permission; otherwise `permission_not_granted`. `role_not_found` and `tenant_mismatch` are defensive invariant failures that startup validation prevents.

### Roles on keys, not tenants, and teams deferred

A tenant-wide role would make every key in a tenant equally privileged and would not support per-workload keys. Teams would add a grouping layer with no current data-plane operation or persistence. Key-level roles are the smallest useful model. Teams remain an explicit FR-009 gap for a later M6 slice; this change does not claim to satisfy that clause.

### RBAC before key lifecycle

RBAC is thin while chat is the only protected operation, but it is not hollow: it establishes the authorization contract that key lifecycle and all future control-plane operations must use. Doing `virtual-key-lifecycle` first would require a temporary admin authorization mechanism and then replace it. The recommended order is RBAC, then key lifecycle, then provider-credential protection. The tradeoff is that roles remain restart-based and operators cannot create or rotate keys until the lifecycle slice lands.

## Risks / Trade-offs

- **Static configuration requires a restart for role changes** -> Accepted for this slice; the registry seam and later lifecycle change replace it. Revocation remains a controlled restart.
- **Registry shape is breaking** -> Every existing `TENANT_KEYS` document must add tenant roles and key role assignments before deployment. Startup fails closed if it does not.
- **Rollback is not shape-compatible** -> The previous `tenant-identity` parser rejects the new `roles` fields. Rolling back requires restoring the old registry shape or keeping the RBAC version. A rollback that removes RBAC also removes least-privilege enforcement, so it is a security regression and must be treated as such.
- **Only one protected operation** -> The allow/deny matrix is small and chat permission is likely granted to most keys. Operational value grows when control-plane operations and key lifecycle arrive; the authorization contract and tests are the durable output now.
- **Duplicated tenant roles** -> Operators repeat role definitions per tenant. This is intentional tenant isolation; a future control plane can provide templates without weakening the boundary.
- **403 reveals a valid credential** -> A denied key learns that authentication succeeded. This is standard authorization behavior and is preferable to a misleading 401; the response still reveals nothing about roles or permissions.
- **No persistent audit sink** -> The decision record is internal only. FR-013 audit events remain future work; this slice must not pretend they are delivered.
- **Future multiple operations** -> The closed catalog forces each new operation to declare its permission. That is intentional but adds a small per-change cost.

## Migration Plan

1. Add a `roles` array to each tenant and a `roles` array to each key in `TENANT_KEYS`.
2. Assign at least one role granting `chat.completions.create` to every key that must continue serving chat; assign a role without that permission to keys that must be denied.
3. Deploy the new version; startup validation rejects incomplete registries before the listener opens.
4. Update clients only if they depend on the previous error behavior; the success shape and 401 envelope are unchanged.
5. Roll back only by restoring the previous registry shape or keeping the RBAC version. Rolling back to the pre-RBAC parser with the new shape fails startup; rolling back to a version without enforcement re-permits denied keys.

## Open Questions

None for this slice. Teams, persistent role storage, administrative role management, key lifecycle, and provider-credential encryption are deliberately deferred to later M6 changes.
