# Proposal

## Why

`tenant-identity` now answers *who* is calling, but not *what* that key may do. Every authenticated key can invoke `POST /v1/chat/completions`, so a leaked or over-scoped key has the same authority as any other key in its tenant. FR-009 requires RBAC, and SEC-003 requires tenant isolation at every policy boundary. This slice adds the smallest real authorization boundary: tenant-scoped roles, a fixed permission catalog, key-level role assignment, and a fail-closed 403 decision that runs before request validation, routing, or admission.

RBAC is thin while the only protected operation is chat, but it is not hollow: it creates the authorization contract that `virtual-key-lifecycle` and every future control-plane operation must reuse. Doing key lifecycle first would force a temporary admin authorization mechanism and then replace it. RBAC first is recommended; the tradeoff is that role changes remain restart-based until key lifecycle introduces persistence.

## What Changes

- Add tenant-scoped role definitions to the `TENANT_KEYS` registry. Each role has a stable identifier, an explicit `enabled` fact, and one or more permissions from a fixed catalog.
- Add key-level role assignment. Every key record declares one or more roles from its own tenant; effective permissions are the union of enabled assigned roles. Cross-tenant role references, unknown roles, missing assignments, empty role lists, and unknown permissions fail startup.
- Define the permission catalog for this slice as exactly `chat.completions.create`. Health remains unauthenticated and unprotected. No wildcard or implicit administrative permission is introduced.
- **BREAKING** for configuration: existing `TENANT_KEYS` documents without tenant `roles` and key `roles` fail startup until updated.
- **BREAKING** for clients: an authenticated key whose enabled roles do not grant `chat.completions.create` now receives HTTP 403 `permission_denied` with a fixed safe envelope and no adapter invocation or admission permit.
- Enforce authorization after bearer authentication and before media-type checks, body parsing, model resolution, eligibility, and admission. Authentication failure remains 401 `invalid_api_key`; authorization failure is 403 `permission_denied` and takes precedence over 400, 404, 413, 415, 503, and admission saturation.
- Keep authorization inputs and outcomes free of request content, credentials, role details, permission names, and tenant identifiers in responses and logs. Produce a bounded internal decision reason for future audit and telemetry without emitting it in this slice.
- Update existing test fixtures, the key generator's emitted record, README configuration documentation, and add a proposed ADR for tenant-scoped, key-assigned roles on config-backed storage.
- Exclude teams, persistent role or key storage, administrative CRUD APIs, key rotation/revocation, provider credential encryption, tenant quotas, budgets, rate limiting, and telemetry delivery. Teams and the persistent control plane remain later M6 work.

## Capabilities

### New Capabilities

- `rbac`: tenant-scoped role definitions, fixed permission catalog, key-level role evaluation, fail-closed 403 outcome, authorization precedence, and non-sensitive decision inputs.

### Modified Capabilities

- `tenant-identity`: the tenant registry also contains tenant-scoped roles, and every key assigns one or more roles from its own tenant; registry integrity validates role references and permissions before startup.
- `openai-chat-completions`: the chat endpoint requires an authorized key, classifies 403 `permission_denied`, and places authorization after 401 authentication and before all request processing.

## Impact

- Code: `src/domain/tenant-identity.ts` or a new authorization module under `src/domain/`, `src/http/proxy-errors.ts`, `src/http/chat-completions.ts`, `src/app.ts`, `src/cli/generate-key.ts`, test fixtures, and existing chat/startup tests.
- API: same endpoint and success shapes; a valid key without chat permission now receives 403 `permission_denied`. The 401 envelope is unchanged.
- Configuration: `TENANT_KEYS` gains tenant `roles` and key `roles`; existing registries must be migrated before deployment. No new environment variable is introduced.
- Dependencies: none. No database, network service, or new package is introduced.
- Documentation: `README.md`, `docs/roadmap.md` after archive, and a proposed ADR-0006.
- Requirements: FR-009, SEC-001, SEC-003, NFR-001, TEST-001, PROC-001, PROC-002. Teams, persistence, key lifecycle, and provider-credential protection remain deferred to later M6 changes.
