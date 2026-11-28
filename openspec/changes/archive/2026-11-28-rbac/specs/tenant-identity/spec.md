# Spec Delta

## MODIFIED Requirements

### Requirement: Tenant and key registry

The service SHALL load one tenant registry from startup configuration. The registry MUST contain at least one tenant. Every tenant MUST have a stable identifier, a non-blank display name, an explicit boolean `enabled` fact, one or more role definitions, and one or more key records. Every key record MUST have a stable key identifier, a SHA-256 hex digest, an explicit boolean `enabled` fact, and one or more roles from its own tenant.

#### Scenario: Valid registry is accepted

- **WHEN** startup configuration contains a tenant with a non-blank identifier and name, `enabled: true`, a role with a valid permission, and a key with a valid digest and role
- **THEN** the registry is accepted and the tenant's keys are available for authentication and authorization

#### Scenario: Empty registry is rejected

- **WHEN** the registry contains no tenants, a tenant contains no keys, or JSON is absent
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Tenant roles are required

- **WHEN** a tenant defines no roles
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Requiring explicit enablement

- **WHEN** a tenant, role, or key record omits `enabled` or supplies a non-boolean value
- **THEN** registry validation rejects the configuration

#### Scenario: Key roles are required

- **WHEN** a key omits its role assignment or supplies an empty list
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Registry integrity

Tenant identifiers SHALL be unique, key identifiers SHALL be unique across all tenants, key digests SHALL be unique, and role identifiers SHALL be unique within each tenant. Unknown fields, blank identifiers, non-string names, malformed hashes, duplicate values, unknown permissions, unknown role references, and cross-tenant role references MUST be rejected. Validation MUST complete before any listener opens.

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

- **WHEN** a role contains a permission outside the fixed permission catalog, including a wildcard
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unknown role reference

- **WHEN** a key assigns a role identifier that its tenant does not define
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Cross-tenant role reference

- **WHEN** a key assigns a role identifier defined only by another tenant
- **THEN** startup fails before an HTTP listener is opened
