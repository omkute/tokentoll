# tenant-identity Specification

## MODIFIED Requirements

### Requirement: Tenant and key registry

The service SHALL load one tenant registry at startup from `TENANT_KEYS_FILE` when configured and present, or from `TENANT_KEYS` otherwise. The registry MUST contain at least one tenant. Every tenant MUST have a stable identifier, a non-blank display name, an explicit boolean `enabled` fact, one or more role definitions, and between 1 and 256 key records. Every key record MUST have a stable key identifier, a SHA-256 hex digest, an explicit boolean `enabled` fact, and between 1 and 16 roles from its own tenant.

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

- **WHEN** a tenant, role, or key record omits `enabled` or supplies a non-boolean value
- **THEN** registry validation rejects the configuration

#### Scenario: Key roles are required

- **WHEN** a key omits its role assignment, supplies an empty list, or assigns more than 16 roles
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Bearer virtual-key authentication

Every protected endpoint SHALL authenticate the request from an `Authorization: Bearer tt_<keyId>_<secret>` header against the current in-memory registry snapshot. Authentication SHALL succeed only when the key identifier resolves to exactly one key record in the current snapshot, both the key and its tenant are enabled, and the digest of the supplied secret matches the current stored digest in constant time. Key creation, rotation, and revocation committed to the registry SHALL take effect on the very next authentication check without a process restart.

#### Scenario: Valid key is accepted

- **WHEN** a request supplies a well-formed key whose identifier resolves, whose key and tenant are enabled, and whose secret digest matches
- **THEN** authentication succeeds and the request proceeds to authorization and boundary validation

#### Scenario: Disabled key is rejected

- **WHEN** the resolved key record or its tenant has `enabled: false`, including immediately after key revocation
- **THEN** authentication fails and the request does not proceed

#### Scenario: Secret mismatch is rejected

- **WHEN** the key identifier resolves but the supplied secret digest does not match the current stored digest, including immediately after key rotation
- **THEN** authentication fails and the request does not proceed
