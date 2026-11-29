# Spec Delta

## MODIFIED Requirements

### Requirement: Tenant and key registry

The service SHALL load one tenant registry at startup from `TENANT_KEYS_FILE` when configured and present, or from `TENANT_KEYS` otherwise. The registry MUST contain at least one tenant. Every tenant MUST have a stable identifier, a non-blank display name, an explicit boolean `enabled` fact, one or more role definitions, an optional `teams` array (defaulting to empty), an optional `budget` object, and between 1 and 256 key records. A present `budget` MUST contain a supported ISO currency and a safe non-negative integer `limitMicros`, and MUST contain no other fields. Every key record MUST have a stable key identifier, a SHA-256 hex digest, an explicit boolean `enabled` fact, between 1 and 16 roles from its own tenant, and an optional `teamId` referencing a team in the same tenant.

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

#### Scenario: Valid tenant budget is accepted

- **WHEN** a tenant defines `budget` with a supported currency and a safe non-negative integer `limitMicros`
- **THEN** the registry accepts the tenant with that budget

#### Scenario: Invalid tenant budget is rejected

- **WHEN** a tenant `budget` is not an object, has an unsupported currency, has a negative, fractional, or unsafe `limitMicros`, or has an unknown field
- **THEN** registry validation rejects the configuration with the invalid field path and without the amount or tenant identifier

#### Scenario: Budget is preserved across registry mutations

- **WHEN** a key or team mutation rewrites the registry
- **THEN** every tenant budget is preserved unchanged
