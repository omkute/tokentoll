# tenant-identity Specification

## Purpose

Defines the tenant and virtual-key registry, opaque bearer-key authentication, and trusted tenant context that establish the tenant boundary for every authenticated request.

## Requirements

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

### Requirement: Hash-only key storage

The registry SHALL contain only SHA-256 digests of virtual-key secrets. Plaintext virtual keys MUST NOT appear in startup configuration, stored records, diagnostics, errors, or logs. Registry diagnostics SHALL identify invalid fields without reproducing registry values.

#### Scenario: Configuration is rejected

- **WHEN** registry validation fails for any reason
- **THEN** the diagnostic names the invalid field or record position without printing the digest, tenant name, or raw configuration

#### Scenario: Authentication is observed

- **WHEN** a request carries a valid or invalid bearer key
- **THEN** no plaintext key or authorization header value appears in logs or error responses

### Requirement: Virtual key representation

A virtual key SHALL use the form `tt_<keyId>_<secret>`: lowercase prefix `tt_`, a key identifier, and a 256-bit random secret encoded as base64url. The key identifier MUST contain 1–32 lowercase letters, digits, or hyphens. The stored digest SHALL be the lowercase SHA-256 hex digest of the secret alone.

#### Scenario: Generated key is well formed

- **WHEN** the key-generation helper produces a virtual key
- **THEN** it matches the required prefix, identifier, and secret encoding, and its registry digest verifies the secret

#### Scenario: Malformed key is rejected

- **WHEN** a key omits the prefix, has an empty or invalid identifier, or has an empty secret
- **THEN** authentication fails without a registry lookup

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

### Requirement: Uniform authentication failure

Every authentication failure SHALL return HTTP 401 with type `invalid_request_error`, code `invalid_api_key`, param null, and one fixed safe message. Missing headers, non-bearer schemes, malformed keys, unknown key identifiers, disabled records, and mismatched secrets MUST be indistinguishable. A rejected request SHALL consume no admission permit and invoke no adapter.

#### Scenario: Credential failures are indistinguishable

- **WHEN** requests omit the header, use a non-bearer scheme, supply a malformed key, or supply any invalid credential
- **THEN** each response is the same 401 envelope and no adapter is invoked

#### Scenario: Authentication precedes admission

- **WHEN** authentication fails while all admission permits are held
- **THEN** the response remains 401 `invalid_api_key` and no admission permit is consumed

#### Scenario: Authentication precedes request validation

- **WHEN** a request has an invalid body or unsupported media type and no valid key
- **THEN** the response is 401 `invalid_api_key` rather than a body or media-type error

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

### Requirement: Trusted accounting scope

Token accounting scope SHALL be derived only from the trusted tenant context established by virtual-key authentication and the selected deployment established by routing. Client-supplied tenant, key, team, or deployment identifiers SHALL NOT establish or alter token accounting scope.

#### Scenario: Accounting uses authenticated tenant

- **WHEN** a request authenticates with a key belonging to tenant `acme`
- **THEN** token accounting attributes usage to `acme` regardless of request body content

#### Scenario: Client-supplied scope is ignored

- **WHEN** a request includes a tenant, key, team, or deployment identifier
- **THEN** that identifier does not establish token accounting scope
