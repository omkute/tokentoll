# Tasks

## 1. Role and permission domain

- [x] 1.1 Add the closed permission catalog (`chat.completions.create` only), role and authorization-decision types, and the evaluator that unions enabled assigned roles; verify unit tests cover granted, missing-permission, disabled-role, mixed enabled/disabled roles, multiple roles, and the stable internal denial reasons and denial-reason precedence against the `Tenant-scoped role definitions`, `Key role assignment`, and `Permission evaluation` requirements.
- [x] 1.2 Extend the strict `TENANT_KEYS` parser with tenant `roles` and key `roles`; verify unit tests cover valid roles, missing/empty roles, malformed role identifiers, duplicate role identifiers, duplicate permissions, unknown permissions including `*`, missing/empty/duplicate/unknown role assignments, cross-tenant references, non-boolean role enablement, unknown fields, and value-free diagnostics against the `Tenant and key registry`, `Registry integrity`, and `Key role assignment` requirements.
- [x] 1.3 Update the shared tenant fixtures and every existing chat, streaming, startup, and process test registry to supply a role granting `chat.completions.create`; verify the existing suites pass without weakening assertions and health remains public.
- [x] 1.4 Update `key:generate` to take one or more role identifiers (for example a required `--role` argument) and emit them in the generated key record; add a test that the emitted record passes the strict registry parser and keep the documented onboarding flow valid.

## 2. HTTP authorization boundary

- [x] 2.1 Add the `permission_denied` proxy error with HTTP 403, type `permission_error`, fixed safe message, and `param: null`; verify the exact envelope and existing error-map tests remain green against the `Uniform authorization failure` requirement.
- [x] 2.2 Add authorization in the chat route `onRequest` after authentication and before media-type checks, body parsing, model resolution, eligibility, and admission; verify HTTP tests cover allowed keys, denied keys, 401-over-403 precedence, 403 over 400/404/413/415/503, no adapter invocation, no admission permit use, streaming denial, and health exemption against the `Authorization precedence` and `Uniform authorization failure` requirements.
- [x] 2.3 Add secrecy and audit-input assertions proving 403 responses and captured diagnostics contain no role, permission, tenant, key, credential, or request sentinel, while the internal decision record still exposes a stable reason; verify the tests fail if a sentinel is echoed or a denial reason is serialized against the `Sensitive authorization data` requirement.
- [x] 2.4 Add a two-tenant allow/deny matrix with colliding role identifiers and different permissions, plus client-supplied `tenant`/`role` fields and a cross-tenant role reference; verify each key receives only its own tenant's permissions, assert 400 for authorized keys, 403 for denied keys, and no elevation, and confirm startup rejects the cross-tenant reference against the `Tenant-isolated role resolution` and `Key role assignment` requirements.

## 3. Documentation and decision record

- [x] 3.1 Update `README.md` with the extended `TENANT_KEYS` shape, tenant-scoped roles, role identifier rules, key assignments, the role-aware `key:generate` invocation, the permission catalog, the 403 envelope, migration steps, and rollback constraints; verify every documented command and example runs as written against the `Tenant-scoped role definitions` and `Sensitive authorization data` requirements.
- [x] 3.2 Add a proposed ADR-0006 for tenant-scoped roles assigned to keys on config-backed storage, link it from `docs/adr/README.md` under Proposed decisions, remove "RBAC roles, authorization decisions" from the Deferred list while leaving persistence, key lifecycle, and provider-credential protection deferred, and verify the ADR separates this decision from teams, persistence, key lifecycle, and provider-credential protection.

## 4. Integration verification

- [x] 4.1 Run `bun run check` and `openspec validate rbac --strict`; report exact results for formatting, linting, type checking, tests, build, and validation, including test counts.
- [x] 4.2 Review the implementation for authentication-before-authorization ordering, tenant-scoped role resolution, fail-closed denial, 403 secrecy, startup validation, rollback behavior, and shutdown impact; record findings and follow-ups in `review.md`.

## Workflow follow-up

- Archive the change after implementation, review, and verification are approved.
- Update the M6 row and evidence link in `docs/roadmap.md` after archive; record that teams, persistent key lifecycle, and provider-credential protection remain planned.
- Start `virtual-key-lifecycle` only after this slice is archived.
