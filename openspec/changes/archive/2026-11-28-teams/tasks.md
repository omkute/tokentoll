# Tasks

## 1. Team domain and registry validation

- [x] 1.1 Add team types, `TenantTeam` interface, optional `teams` on `TenantRecord`, and optional `teamId` on `TenantVirtualKey`; verify TypeScript compiles and existing registry tests still pass.
- [x] 1.2 Extend `createTenantRegistry` to validate optional `teams` (id pattern, unique within tenant, non-blank name up to 128 chars, boolean enabled, unknown fields) and optional `teamId` (must reference a team in the same tenant); verify unit tests cover valid teams, duplicate IDs, malformed IDs, blank/long names, unknown fields, unknown/cross-tenant team references, and optional defaults against the `Tenant-scoped team records` and `Registry integrity` requirements.
- [x] 1.3 Extend trusted context and authentication to carry optional `teamId` derived from the key record; verify unit tests cover team context presence and absence and that client-supplied team identifiers cannot set it against the `Trusted team identity` requirement.

## 2. RBAC permission catalog

- [x] 2.1 Add `PERMISSION_TEAMS_MANAGE` (`teams.manage`) to `PERMISSION_CATALOG` and update role validation; verify role tests accept and reject the new permission and startup diagnostics stay value-free against the `Tenant-scoped role definitions` requirement.
- [x] 2.2 Update shared test registries and fixtures to include team permissions where needed; verify existing suites pass without weakening assertions.

## 3. Virtual-key lifecycle team support

- [x] 3.1 Extend `CreateVirtualKeyInput` and `parseCreateKeyRequest` with optional `teamId`, validating it against the caller's tenant; verify unit/HTTP tests cover assignment, unknown team rejection, and unchanged rotation/revocation team preservation against the `Team identity on virtual-key creation` and `Team membership survives key lifecycle` requirements.
- [x] 3.2 Preserve `teamId` through rotation and revocation in `TenantRegistry`; verify tests show rotated and revoked keys retain `teamId`.

## 4. Team administration HTTP endpoints

- [x] 4.1 Create `src/http/teams.ts` with `GET/POST/PATCH/DELETE /v1/teams` and `POST /v1/keys/:keyId/team`, enforcing authentication, `teams.manage`, durable storage, body limits, and media types; verify HTTP tests cover success, 401, 403, 503, 400, 404, 409, and 413/415 against the `Team administration endpoints`, `Team administration authorization`, and `Cross-tenant team isolation` requirements.
- [x] 4.2 Add proxy error codes `team_conflict`, `team_not_found`, `team_not_empty`, `team_limit_exceeded`, and `team_lifecycle_unavailable` with fixed safe envelopes; verify exact envelopes and error-map tests.
- [x] 4.3 Register team routes in `src/app.ts` and handle registry close on shutdown; verify integration tests show mutations persist and survive restart.

## 5. Bounds and validation

- [x] 5.1 Enforce at most 64 teams per tenant on create and team mutation; verify tests reject the 65th team with 409 `team_limit_exceeded` against the `Bounds and team count` requirement.
- [x] 5.2 Enforce team name length and id pattern at HTTP boundary; verify tests reject invalid values with 400 before mutation.

## 6. Isolation and lifecycle tests

- [x] 6.1 Add cross-tenant team isolation tests: colliding team IDs, cross-tenant access, cross-tenant key assignment, and client-supplied team identifiers; verify each returns the specified denial and no state changes.
- [x] 6.2 Add trusted identity tests proving `teamId` derives from the key and is absent from responses/logs.
- [x] 6.3 Add key lifecycle interaction tests: create with team, rotate preserves team, revoke preserves team, delete blocked on members, unassign then delete.
- [x] 6.4 Add shutdown tests showing team mutations drain or reject during SIGTERM without partial files.

## 7. Documentation and decision record

- [x] 7.1 Update `README.md` with the team registry shape, endpoints, bounds, migration, and rollback steps; verify documented commands run as written.
- [x] 7.2 Add a task to draft proposed ADR-0009 recording tenant-scoped teams, key-derived membership, and `teams.manage`, and link it in `docs/adr/README.md` under proposed decisions; verify the ADR separates teams from routing, budgets, and provider credentials.

## 8. Integration verification

- [x] 8.1 Run `bun run check` and `openspec validate teams --strict`; report exact results including test counts.
- [x] 8.2 Review implementation for tenant isolation, team identity derivation, persistence atomicity, shutdown, secrecy, and bounds; record findings in `review.md`.