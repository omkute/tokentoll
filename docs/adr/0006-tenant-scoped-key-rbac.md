---
status: proposed
---

# ADR-0006: Authorize keys with tenant-scoped roles and a closed permission catalog

## Context

`tenant-identity` (ADR-0005) establishes a trusted `{ tenantId, keyId }` context from opaque bearer virtual keys, but every authenticated key in a tenant currently has identical authority. FR-009 requires role-based access control (RBAC), SEC-001 requires safe error and logging hygiene, and SEC-003 requires strict tenant isolation at every policy boundary. Only `POST /v1/chat/completions` exists as a protected operation today, and the repository still uses config-backed startup storage (`TENANT_KEYS`) with no persistence, team model, or administrative control plane. The authorization model must enforce least-privilege per key now, remain storage-neutral for future control-plane work, and prevent cross-tenant role references or client-supplied privilege elevation.

## Decision

Each tenant in `TENANT_KEYS` defines one or more tenant-scoped roles (`id`, `enabled`, `permissions`), and every virtual key record assigns one or more role identifiers from its own tenant (`roles`). Role identifiers match `^[a-z0-9-]{1,32}$` and are unique within a tenant. Permissions are validated against a closed, code-defined permission catalog that contains only `chat.completions.create` in this slice; wildcards and unknown permissions fail startup before any HTTP listener opens.

Effective permissions for a key are the union of its enabled assigned roles within the authenticated tenant. Authorization runs in the route `onRequest` hook immediately after bearer authentication (`401 invalid_api_key`) and before media-type checks, body parsing, model resolution, deployment eligibility, and admission. Any denial returns one fixed HTTP 403 envelope (`type: "permission_error"`, `code: "permission_denied"`, `param: null`, `message: "Permission denied."`), consumes no admission permit, and invokes no adapter. Authorization produces a frozen internal decision record (`{ allowed, reason }`) for future audit and telemetry consumers without logging or serializing role, permission, tenant, key, or credential data.

## Considered Options

- **Tenant-wide roles**: rejected because every key in a tenant would share identical permissions, preventing least-privilege keys for distinct workloads within a tenant.
- **Global role definitions**: rejected because tenant-scoped roles make cross-tenant role references a startup error and enforce SEC-003 directly at the registry and evaluation boundary.
- **Separate `RBAC_POLICY` environment variable**: rejected because keeping roles and key assignments inside `TENANT_KEYS` validates tenant boundaries and role referential integrity atomically in one pass.
- **Wildcard (`*`) permission**: rejected because it would silently grant future control-plane or data-plane operations without explicit role review.

## Consequences

- `TENANT_KEYS` is a breaking configuration change: existing registries must define tenant `roles` and key `roles` before startup succeeds, and rolling back to a pre-RBAC binary requires restoring the previous registry shape while relinquishing least-privilege enforcement.
- Role definitions are repeated per tenant in static configuration and require a process restart to change until persistent control-plane storage is introduced.
- Teams, persistent role and key storage, key creation/rotation/revocation lifecycle, administrative CRUD APIs, and provider-credential encryption remain separate, deferred M6 decisions and are not approved by this ADR.
- This ADR does not authorize application changes by itself. The `rbac` OpenSpec change carries the implementation and verification.
