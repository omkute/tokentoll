# Spec Delta

## MODIFIED Requirements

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