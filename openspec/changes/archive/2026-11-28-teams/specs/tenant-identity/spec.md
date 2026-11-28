# Spec Delta

## MODIFIED Requirements

### Requirement: Tenant and key registry

The service SHALL load one tenant registry at startup from `TENANT_KEYS_FILE` when configured and present, or from `TENANT_KEYS` otherwise. The registry MUST contain at least one tenant. Every tenant MUST have a stable identifier, a non-blank display name, an explicit boolean `enabled` fact, one or more role definitions, an optional `teams` array (defaulting to empty), and between 1 and 256 key records. Every key record MUST have a stable key identifier, a SHA-256 hex digest, an explicit boolean `enabled` fact, between 1 and 16 roles from its own tenant, and an optional `teamId` referencing a team in the same tenant.

#### Scenario: Valid registry is accepted

- **WHEN** startup configuration contains a tenant with a non-blank identifier and name, `enabled: true`, a role with a valid permission, and a key with a valid digest and role
- **THEN** the registry is accepted and the tenant's keys are available for authentication and authorization

#### Scenario: Empty registry is rejected

- **WHEN** the registry contains no tenants, a tenant contains no keys, or JSON is absent
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Tenant exceeding 256 keys is rejected

- **WHEN** a tenant contains more than 256 key records
- **THEN** registry validation rejects the configuration before an HTTP listener is opened

#### Scenario: Tenant roles are required

- **WHEN** a tenant defines no roles
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Requiring explicit enablement

- **WHEN** a tenant, role, team, or key record omits `enabled` or supplies a non-boolean value
- **THEN** registry validation rejects the configuration

#### Scenario: Key roles are required

- **WHEN** a key omits its role assignment, supplies an empty list, or assigns more than 16 roles
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Optional teams default to empty

- **WHEN** a tenant omits the `teams` field
- **THEN** the tenant loads with an empty team list

#### Scenario: Optional teamId is accepted

- **WHEN** a key carries a `teamId` referencing a team in its own tenant
- **THEN** the registry accepts the key with that membership

### Requirement: Registry integrity

Tenant identifiers SHALL be unique, key identifiers SHALL be unique across all tenants, key digests SHALL be unique, and role identifiers SHALL be unique within each tenant. Team identifiers SHALL be unique within each tenant. Unknown fields, blank identifiers, non-string names, malformed hashes, duplicate values, unknown permissions, unknown role references, cross-tenant role references, unknown team references, and cross-tenant team references MUST be rejected. Validation MUST complete before any listener opens.

#### Scenario: Duplicate tenant identifier

- **WHEN** two tenant records share the same identifier
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate key identifier

- **WHEN** two key records, in the same or different tenants, share the same key identifier
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate digest

- **WHEN** two key records contain the same digest
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Malformed hash

- **WHEN** a key digest is not exactly 64 lowercase hexadecimal characters
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate role identifier

- **WHEN** two roles in the same tenant share an identifier
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unknown permission

- **WHEN** a role contains a permission outside the fixed catalog, including a wildcard
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unknown role reference

- **WHEN** a key assigns a role identifier that its tenant does not define
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Cross-tenant role reference

- **WHEN** a key assigns a role identifier defined only by another tenant
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate team identifier

- **WHEN** two teams in the same tenant share an identifier
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unknown team reference

- **WHEN** a key carries a `teamId` that does not match any team in its tenant
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Cross-tenant team reference

- **WHEN** a key carries a `teamId` referencing a team defined only in another tenant
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Trusted tenant context

An authenticated request SHALL receive a frozen tenant context derived only from its key record. The context SHALL identify the tenant and key, and MAY include an optional `teamId` derived from the key record. On data-plane requests, the context MUST NOT accept or trust a tenant or team identifier supplied by the client. Authorized control-plane team and key endpoints MAY accept team identifiers as administrative references validated against the caller's tenant, but those values do not establish the request's trusted tenant or team context. Tenant context MUST be available to downstream request handling and MUST NOT appear in responses or logs.

#### Scenario: Context derives from the key

- **WHEN** a request authenticates with a key belonging to tenant `acme`
- **THEN** downstream handling receives a tenant context for `acme` regardless of request body content

#### Scenario: Client-supplied tenant is rejected

- **WHEN** a request includes a tenant identifier, including an extra `tenant` field in the body
- **THEN** the request is rejected and no supplied identifier establishes tenant scope

#### Scenario: Context is not exposed

- **WHEN** an authenticated request succeeds or fails
- **THEN** the response and logs contain no tenant context or key digest

#### Scenario: Team context derives from the key

- **WHEN** a request authenticates with a key carrying `teamId` `team-a`
- **THEN** downstream handling receives `teamId: "team-a"` regardless of request body content

#### Scenario: Control-plane team identifiers do not establish context

- **WHEN** an authorized control-plane request supplies a team identifier for team or key administration
- **THEN** that identifier is validated against the caller's tenant and the request's trusted tenant and team context remain derived only from the authenticated key