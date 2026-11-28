# rbac Specification

## Purpose
Defines tenant-scoped roles, the fixed permission catalog, key-level role assignment, and the fail-closed authorization boundary that decides whether an authenticated key may invoke a gateway operation.

## Requirements

### Requirement: Tenant-scoped role definitions

Each tenant SHALL define one or more roles. A role MUST have a stable identifier matching `^[a-z0-9-]{1,32}$` and unique within its tenant, an explicit boolean `enabled` fact, and one or more unique permissions from the fixed catalog (`chat.completions.create`, `keys.manage`, and `teams.manage` in this slice). Malformed or duplicate role identifiers, unknown or duplicate permissions, empty permission lists, and unknown fields MUST be rejected before any listener opens.

#### Scenario: Valid role is accepted

- **WHEN** a tenant defines a role with a unique identifier, `enabled: true`, and one or more permissions from `chat.completions.create`, `keys.manage`, and `teams.manage`
- **THEN** startup accepts the role and it is available to keys in that tenant

#### Scenario: Malformed role identifier is rejected

- **WHEN** a role identifier does not match `^[a-z0-9-]{1,32}$`
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unknown permission is rejected

- **WHEN** a role contains a permission outside the fixed catalog, including a wildcard
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Empty permission list is rejected

- **WHEN** a role defines no permissions
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate permission is rejected

- **WHEN** a role lists the same permission more than once
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate role identifier is rejected

- **WHEN** two roles in the same tenant share an identifier
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Disabled role is accepted

- **WHEN** a role declares `enabled: false` with a valid permission
- **THEN** startup accepts the role and it grants no permissions

### Requirement: Key role assignment

Every key record SHALL assign one or more roles defined by the same tenant. Effective permissions SHALL be the union of the permissions of the key's enabled assigned roles. Missing, empty, duplicate, unknown, or cross-tenant role assignments MUST fail startup before any listener opens.

#### Scenario: Valid assignment is accepted

- **WHEN** a key assigns one or more roles that exist in its tenant
- **THEN** startup accepts the key with those roles

#### Scenario: Missing assignment is rejected

- **WHEN** a key omits its role assignment or supplies an empty list
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unknown role is rejected

- **WHEN** a key assigns a role identifier that its tenant does not define
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Cross-tenant role assignment is rejected

- **WHEN** a key assigns a role identifier defined only by another tenant
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate assignment is rejected

- **WHEN** a key lists the same role identifier more than once
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Permission evaluation

An authorization decision SHALL allow an operation only when at least one enabled role assigned to the key in the current registry snapshot contains the operation's permission (`chat.completions.create` for chat completions, `keys.manage` for virtual-key lifecycle endpoints, `teams.manage` for team administration endpoints). Disabled roles MUST contribute no permissions. A key with no enabled role granting the permission MUST be denied.

#### Scenario: Granted permission is allowed

- **WHEN** a key's enabled role contains `chat.completions.create` for a chat request, `keys.manage` for a key lifecycle request, or `teams.manage` for a team administration request
- **THEN** authorization allows the request to proceed

#### Scenario: Missing permission is denied

- **WHEN** a key's enabled roles do not contain the operation's required permission (`chat.completions.create`, `keys.manage`, or `teams.manage`)
- **THEN** authorization denies the request with HTTP 403 `permission_denied`

#### Scenario: Disabled role contributes nothing

- **WHEN** a key's only role containing the permission is disabled
- **THEN** authorization denies the request

#### Scenario: Another enabled role still grants

- **WHEN** one assigned role is disabled and another enabled role contains the permission
- **THEN** authorization allows the request

### Requirement: Uniform authorization failure

Every authorization denial SHALL return HTTP 403 with type `permission_error`, code `permission_denied`, param null, and one fixed safe message. Missing permission, disabled roles, and any other denial cause MUST be indistinguishable. A denied request SHALL consume no admission permit and invoke no adapter.

#### Scenario: Denial causes are indistinguishable

- **WHEN** requests authenticate with keys that are denied for different role reasons
- **THEN** each response is the same 403 `permission_denied` envelope and no adapter is invoked

#### Scenario: Authorization precedes admission

- **WHEN** authorization fails while all admission permits are held
- **THEN** the response remains 403 `permission_denied` and no admission permit is consumed

#### Scenario: Authorization precedes request validation

- **WHEN** a denied key sends an invalid body or unsupported media type
- **THEN** the response is 403 `permission_denied` rather than a body or media-type error

### Requirement: Authorization precedence

Bearer authentication SHALL run first. Authorization SHALL run after successful authentication and before media-type checks, body parsing, model resolution, eligibility, and admission. A denied key SHALL receive 403 rather than 400, 404, 413, 415, 503, or a model-resolution outcome.

#### Scenario: Invalid credential precedes authorization

- **WHEN** a request has an invalid bearer key and would otherwise be denied by role policy
- **THEN** the response is 401 `invalid_api_key` rather than 403

#### Scenario: Authorization precedes invalid body

- **WHEN** a denied key sends a malformed or unsupported request body
- **THEN** the response is 403 `permission_denied` rather than 400

#### Scenario: Authorization precedes model resolution

- **WHEN** a denied key names an unknown model
- **THEN** the response is 403 `permission_denied` rather than 404

#### Scenario: Authorization precedes body overflow

- **WHEN** a denied key sends a body over the configured limit
- **THEN** the response is 403 `permission_denied` rather than 413

#### Scenario: Authorization precedes media-type rejection

- **WHEN** a denied key sends an unsupported media type
- **THEN** the response is 403 `permission_denied` rather than 415

#### Scenario: Authorization precedes admission saturation

- **WHEN** a denied key sends a request while all admission permits are held
- **THEN** the response is 403 `permission_denied` rather than 503

### Requirement: Tenant-isolated role resolution

Roles SHALL be resolved only within the authenticated key's tenant. A role identifier from another tenant MUST NOT grant permission, even when identifiers collide. Client-supplied tenant or role values SHALL never be read by authorization and MUST NOT influence the authorization decision; an authorized request rejects them with 400, while a denied key receives the 403 precedence outcome.

#### Scenario: Colliding role identifiers stay tenant-scoped

- **WHEN** two tenants define the same role identifier with different permissions
- **THEN** each key receives only its own tenant's permissions

#### Scenario: Client-supplied scope cannot elevate

- **WHEN** an authenticated and authorized request supplies a tenant or role field
- **THEN** the request is rejected with 400 `invalid_request` and the key's trusted tenant and assigned roles remain authoritative

#### Scenario: Denied key supplying scope receives 403

- **WHEN** a denied key supplies a tenant or role field in the request
- **THEN** the request is rejected with 403 `permission_denied` before request body validation and no elevation occurs

### Requirement: Sensitive authorization data

Authorization responses, errors, and logs SHALL NOT contain role identifiers, permission names, tenant identifiers, key identifiers, request content, or credentials. Startup diagnostics SHALL identify invalid field paths without reproducing registry values.

#### Scenario: Denial response stays safe

- **WHEN** an authorization denial is returned
- **THEN** the response contains only the fixed error fields and no role, permission, tenant, key, or request value

#### Scenario: Authorization logging stays quiet

- **WHEN** allowed and denied requests are processed
- **THEN** captured logs contain no role, permission, tenant, key, credential, or request-content values

#### Scenario: Startup diagnostics stay value-free

- **WHEN** role or assignment validation fails
- **THEN** the diagnostic names the invalid field path without printing registry values
