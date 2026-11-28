# Proposal

## Why

M6 has delivered tenant identity, RBAC, virtual-key lifecycle, and provider-credential protection, but tenant administrators still cannot group virtual keys into teams. FR-009 requires teams as part of tenant identity, and the architecture and glossary already anticipate tenant administrators managing teams within isolated boundaries. This slice completes the remaining M6 capability by adding tenant-scoped team grouping, team membership derived from the authenticated virtual key, and team administration, without pulling in budgets, quotas, routing, telemetry, or provider integrations.

## What Changes

- Add a new `teams` capability: tenant-scoped team records, team membership on virtual keys, team administration endpoints, trusted team identity derivation, bounds, and isolation tests.
- Extend the tenant registry document (persisted through the existing `TENANT_KEYS_FILE`) with an optional `teams` array on each tenant and an optional `teamId` on each virtual-key record. A key belongs to at most one team in its own tenant; membership is derived from the key record, never from client input.
- Extend the closed RBAC permission catalog with `teams.manage` (`["chat.completions.create", "keys.manage", "teams.manage"]`). Team administration endpoints require `teams.manage` within the authenticated tenant, using the same 401-before-403 precedence as other control-plane routes.
- Extend `POST /v1/keys` to accept an optional `teamId` assigning the new key to a team in the caller's tenant.
- Add tenant-scoped HTTP control-plane endpoints for teams: list, create, rename, delete, and assign/unassign a key's team. All require `teams.manage` and durable `TENANT_KEYS_FILE` backing (503 `team_lifecycle_unavailable` otherwise).
- Derive an optional `teamId` in the frozen tenant context from the authenticated key record; client-supplied team identifiers are rejected with 400 and cannot establish scope.
- Reuse the existing atomic JSON file write, serialized mutation queue, and graceful-shutdown drain for all team mutations.
- Add bounds: at most 64 teams per tenant, team identifiers matching `^[a-z0-9-]{1,32}$`, non-blank names up to 128 characters, and rejection of duplicate IDs, unknown fields, and cross-tenant references at startup and mutation time.
- Add a task to draft a proposed ADR-0009 recording tenant-scoped teams, membership derived from the virtual key, and the `teams.manage` permission.
- **BREAKING** for the registry document: registries that use teams must include valid `teams` arrays and optional `teamId` references; invalid or cross-tenant references fail startup before any listener opens. Existing registries without `teams` continue to load (teams default to empty).

## Capabilities

### New Capabilities

- `teams`: tenant-scoped team records, membership derived from virtual keys, team administration endpoints, trusted team identity, bounds, persistence, and isolation behavior.

### Modified Capabilities

- `tenant-identity`: add optional team records on tenants, optional `teamId` on key records, team-aware registry validation, and optional `teamId` in the trusted tenant context.
- `rbac`: add `teams.manage` to the closed permission catalog and authorize team administration endpoints with it.
- `virtual-key-lifecycle`: allow optional `teamId` assignment on key creation and preserve it through rotation and revocation.
- `service-lifecycle`: generalize graceful-shutdown mutation coverage to include team mutations sharing the registry mutation lock.

## Impact

- Code: `src/domain/tenant-identity.ts`, `src/http/keys.ts`, a new `src/http/teams.ts`, `src/http/proxy-errors.ts`, `src/app.ts`, tests under `test/`, `README.md`.
- API: adds `GET/POST /v1/teams`, `PATCH/DELETE /v1/teams/:teamId`, `POST /v1/keys/:keyId/team`; extends `POST /v1/keys` body with optional `teamId`; adds 503 `team_lifecycle_unavailable` and 409 `team_conflict`/`team_not_found`/`team_not_empty` envelopes.
- Configuration: no new environment variable; teams persist in the existing `TENANT_KEYS_FILE` (or in-memory `TENANT_KEYS`).
- Dependencies: none; reuses Node.js built-ins and existing atomic file storage.
- Documentation: `README.md`, a proposed ADR-0009 task, and the M6 roadmap row after archive.
- Requirements: FR-009, SEC-001, SEC-002, SEC-003, ARC-003, NFR-001, NFR-003, NFR-005, TEST-001, PROC-001, PROC-002. Provider credentials, budgets, quotas, routing, telemetry, and rate limiting remain excluded.