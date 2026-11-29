# teams Specification

## Purpose
Defines tenant-scoped teams, team membership derived from virtual keys, team administration endpoints, trusted team identity, bounds, persistence, and isolation behavior that complete the M6 teams capability.

## Requirements

### Requirement: Tenant-scoped team records

Each tenant MAY define zero or more teams. A team MUST have a stable identifier matching `^[a-z0-9-]{1,32}$` unique within its tenant, a non-blank display name of at most 128 characters, and an explicit boolean `enabled` fact. Malformed or duplicate team identifiers, blank or over-long names, non-boolean enablement, and unknown fields MUST be rejected before any listener opens or before any team mutation commits.

#### Scenario: Valid team is accepted

- **WHEN** a tenant defines a team with a unique identifier, a non-blank name of at most 128 characters, and `enabled: true`
- **THEN** startup or mutation accepts the team and it is available for membership assignment

#### Scenario: Malformed team identifier is rejected

- **WHEN** a team identifier does not match `^[a-z0-9-]{1,32}$`
- **THEN** startup or mutation rejects the team before committing

#### Scenario: Duplicate team identifier is rejected

- **WHEN** two teams in the same tenant share an identifier
- **THEN** startup or mutation rejects the configuration before committing

#### Scenario: Blank or over-long team name is rejected

- **WHEN** a team name is blank or longer than 128 characters
- **THEN** startup or mutation rejects the team before committing

#### Scenario: Unknown field is rejected

- **WHEN** a team record contains a field outside the defined set
- **THEN** startup or mutation rejects the record before committing

### Requirement: Team membership is derived from the virtual key

A virtual key MAY reference at most one team in its own tenant through an optional `teamId`. Membership SHALL be derived from the key record. Data-plane requests SHALL NOT establish team scope; control-plane `teamId` values SHALL be administrative references validated against the caller's tenant. See scenarios for details.

#### Scenario: Key assigned to a team

- **WHEN** a key record carries a `teamId` that matches a team in its own tenant
- **THEN** the key is a member of that team for administrative and identity purposes

#### Scenario: Key without a team

- **WHEN** a key record omits `teamId` or sets it to null
- **THEN** the key is unassigned and does not belong to any team

#### Scenario: Cross-tenant team reference is rejected

- **WHEN** a key's `teamId` references a team defined only in another tenant
- **THEN** startup or mutation rejects the record before committing

#### Scenario: Unknown team reference is rejected

- **WHEN** a key's `teamId` references a team that does not exist in its tenant
- **THEN** startup or mutation rejects the record before committing

### Requirement: Trusted team identity

An authenticated request SHALL receive an optional `teamId` in its frozen tenant context derived only from its virtual-key record. Data-plane requests MUST NOT accept a client-supplied team identifier. Control-plane endpoints may use administrative references validated against the caller's tenant without changing trusted context. Team context MUST be available downstream and MUST NOT appear in responses or logs.

#### Scenario: Team context derives from the key

- **WHEN** a request authenticates with a key carrying `teamId` `team-a`
- **THEN** downstream handling receives `teamId: "team-a"` regardless of request body content

#### Scenario: Unassigned key has no team context

- **WHEN** a request authenticates with a key that has no `teamId`
- **THEN** downstream handling receives no team identifier

#### Scenario: Client-supplied team is rejected on the data plane

- **WHEN** a data-plane request (such as chat completions) includes a team identifier in the body, path, or headers
- **THEN** the request is rejected and no supplied identifier establishes team scope

#### Scenario: Control-plane team identifiers are administrative references

- **WHEN** an authorized key calls `POST /v1/teams`, `POST /v1/keys`, or `POST /v1/keys/:keyId/team` with a team identifier
- **THEN** the identifier is validated against the caller's tenant as an administrative reference and does not establish the request's trusted team context
#### Scenario: Team context is not exposed

- **WHEN** an authenticated request succeeds or fails
- **THEN** the response and logs contain no team context or key digest

### Requirement: Team administration authorization

The service SHALL expose team administration endpoints protected by bearer authentication and the `teams.manage` permission within the authenticated tenant, using the same 401-before-403 precedence as other control-plane routes. Without durable `TENANT_KEYS_FILE` backing, authorized requests SHALL return HTTP 503 `team_lifecycle_unavailable` (`server_error`, `param: null`) before mutation.

#### Scenario: Unauthenticated team request returns 401

- **WHEN** a request to create, rename, delete, or reassign a team omits a valid bearer virtual key
- **THEN** the service returns HTTP 401 `invalid_api_key` before inspecting media type, body, or target

#### Scenario: Unauthorized team request returns 403

- **WHEN** a request to administer a team authenticates with a key whose enabled roles do not grant `teams.manage`
- **THEN** the service returns HTTP 403 `permission_denied` before media-type checks, body parsing, or team lookup

#### Scenario: Team request without durable storage returns 503

- **WHEN** `TENANT_KEYS_FILE` is omitted and an authenticated key authorized for `teams.manage` calls a team endpoint
- **THEN** the service returns HTTP 503 `team_lifecycle_unavailable` and performs no mutation

### Requirement: Team collection endpoints

The service SHALL expose `GET /v1/teams`, `POST /v1/teams`, `PATCH /v1/teams/:teamId`, and `DELETE /v1/teams/:teamId` with the request and response shapes and deletion precondition defined in their scenarios. Malformed identifiers or unknown teams SHALL return HTTP 400 or 404 as specified.

#### Scenario: Creating a team succeeds

- **WHEN** an authorized key posts `{"name":"Platform"}` to `POST /v1/teams`
- **THEN** the response is HTTP 201 with `id`, `name: "Platform"`, and `enabled: true`, and the team persists

#### Scenario: Creating a team with explicit id succeeds

- **WHEN** an authorized key posts `{"id":"team-platform","name":"Platform"}` and the id is unused
- **THEN** the response is HTTP 201 with `id: "team-platform"`

#### Scenario: Duplicate team id returns 409

- **WHEN** an authorized key posts an `id` that already exists in its tenant
- **THEN** the response is HTTP 409 `team_conflict` and no team is created

#### Scenario: Renaming a team succeeds

- **WHEN** an authorized key patches `{"name":"Core Platform"}` to an existing team
- **THEN** the response is HTTP 200 with the updated name and the change persists

#### Scenario: Deleting an empty team succeeds

- **WHEN** an authorized key deletes a team with no assigned keys
- **THEN** the response is HTTP 204 and the team is removed

#### Scenario: Deleting a non-empty team returns 409

- **WHEN** an authorized key deletes a team that still has assigned keys
- **THEN** the response is HTTP 409 `team_not_empty` and the team remains

### Requirement: Team membership assignment endpoint

The service SHALL expose `POST /v1/keys/:keyId/team` accepting `{ teamId: string | null }`, assigning or unassigning the key's team, and returning HTTP 200 `{ id, teamId }`. Unknown keys or teams SHALL return HTTP 404 as specified.

#### Scenario: Assigning a key to a team succeeds

- **WHEN** an authorized key posts `{"teamId":"team-platform"}` to `POST /v1/keys/:keyId/team` for a key in its tenant
- **THEN** the response is HTTP 200 with `{ id, teamId: "team-platform" }` and the key's membership persists

#### Scenario: Unassigning a key succeeds

- **WHEN** an authorized key posts `{"teamId":null}` for a key in its tenant
- **THEN** the response is HTTP 200 with `{ id, teamId: null }` and the key becomes unassigned

#### Scenario: Assigning to an unknown team returns 404

- **WHEN** an authorized key assigns a key to a team id that does not exist in its tenant
- **THEN** the response is HTTP 404 `team_not_found` and no change persists

### Requirement: Cross-tenant team isolation

Every team operation SHALL derive tenant scope exclusively from the authenticated caller's tenant context. A team identifier that does not exist or belongs to another tenant SHALL return the identical HTTP 404 envelope `team_not_found` (`param: "teamId"`), preventing cross-tenant enumeration. A key targeted for team assignment that does not exist or belongs to another tenant SHALL return HTTP 404 `key_not_found`.

#### Scenario: Cross-tenant team access is indistinguishable

- **WHEN** an authorized key in tenant `alpha` targets a team belonging to tenant `beta` or a non-existent team
- **THEN** both requests return HTTP 404 `team_not_found` and tenant `beta`'s team remains unchanged

#### Scenario: Cross-tenant key assignment is denied

- **WHEN** an authorized key in tenant `alpha` assigns a key belonging to tenant `beta`
- **THEN** the request returns HTTP 404 `key_not_found` and no membership changes

### Requirement: Team identity on virtual-key creation

`POST /v1/keys` SHALL accept an optional `teamId` in addition to `roles` and `id`. When provided, `teamId` MUST reference a team in the caller's tenant; the created key SHALL carry that `teamId`. When omitted, the created key SHALL be unassigned.

#### Scenario: Creating a key with a team assigns membership

- **WHEN** an authorized key posts `{"roles":["chat-user"],"teamId":"team-platform"}`
- **THEN** the response is HTTP 201 and the persisted key carries `teamId: "team-platform"`

#### Scenario: Creating a key without a team leaves it unassigned

- **WHEN** an authorized key posts `{"roles":["chat-user"]}`
- **THEN** the response is HTTP 201 and the persisted key has no `teamId`

#### Scenario: Creating a key with an unknown team returns 400

- **WHEN** an authorized key posts a `teamId` that does not exist in its tenant
- **THEN** the response is HTTP 400 `invalid_request` and no key is created

### Requirement: Team membership survives key lifecycle

Key rotation and revocation SHALL preserve the key's `teamId`. Team deletion SHALL be blocked while any key references the team. Unassigning or reassigning a key SHALL update only that key's `teamId`.

#### Scenario: Rotation preserves team

- **WHEN** an authorized key rotates a key that carries `teamId`
- **THEN** the rotated key retains the same `teamId` and the new secret authenticates

#### Scenario: Revocation preserves team

- **WHEN** an authorized key revokes a key that carries `teamId`
- **THEN** the revoked key record retains `teamId` and remains a tombstone

### Requirement: Bounds and team count

The service SHALL enforce at most 64 teams per tenant. Exceeding this bound on create SHALL return HTTP 409 `team_limit_exceeded`. Control-plane team endpoints SHALL enforce a 4,096-byte body limit and require UTF-8 `application/json`.

#### Scenario: Per-tenant team limit of 64 is enforced

- **WHEN** a tenant already has 64 teams and an authorized key creates another
- **THEN** the response is HTTP 409 `team_limit_exceeded` and no team is created

#### Scenario: Oversized team request is rejected

- **WHEN** an authorized key sends a team request body larger than 4,096 bytes
- **THEN** the service returns HTTP 413 `request_too_large` without mutating the registry

### Requirement: Persistence and hot-path separation for teams

With `TENANT_KEYS_FILE` configured, each team mutation SHALL write the updated registry through the existing atomic file mechanism, flush, rename, and swap the in-memory snapshot only after durable write completion. Authentication and authorization SHALL read only the in-memory snapshot with no disk I/O. On persistence failure, the in-memory snapshot MUST remain unchanged and the endpoint MUST return HTTP 500 `internal_error`.

#### Scenario: Team mutations survive restart

- **WHEN** a team is created, renamed, deleted, or a key's team is reassigned with `TENANT_KEYS_FILE` configured and the process restarts
- **THEN** the restarted process enforces the updated team and membership state

#### Scenario: Team persistence failure rolls back

- **WHEN** writing or renaming the registry file fails during a team mutation
- **THEN** the endpoint returns HTTP 500 `internal_error` and the in-memory registry retains its pre-mutation state

### Requirement: Team secrecy

Team administration responses, errors, and logs SHALL NOT contain digests, caller credentials, file paths, tenant identifiers, or cross-tenant records. Plaintext secrets SHALL appear only in virtual-key create and rotate responses. Team names and identifiers MAY appear in successful team responses.

#### Scenario: Team denial stays safe

- **WHEN** a team operation is denied or fails
- **THEN** the response contains only the fixed error fields and no credential, digest, path, or cross-tenant value

### Requirement: Team membership does not establish budget scope

Team membership SHALL NOT establish, select, or alter budget scope. A key assigned to a team SHALL consume the budget of its own tenant. No team-level counter, limit, or override SHALL exist in this slice.

#### Scenario: Team-assigned key uses the tenant budget

- **WHEN** a key carrying a `teamId` makes a request
- **THEN** the request consumes its tenant's budget and no team-specific counter is consulted or created

#### Scenario: Team context cannot redirect consumption

- **WHEN** a data-plane request carries a team identifier in its body, headers, query, or path
- **THEN** the request is rejected before reservation and no supplied identifier selects another budget counter

#### Scenario: Two teams in one tenant share the tenant budget

- **WHEN** keys from two teams of the same tenant make requests
- **THEN** both consume the same tenant counter
