# Spec Delta

## ADDED Requirements

### Requirement: Deployment credential reference

A model deployment MAY declare at most one optional `credentialId` matching `^[a-z0-9-]{1,64}$`. The reference SHALL identify a gateway-owned credential, never a tenant, client, or plaintext secret. A deployment whose `credentialId` is unknown at startup MUST be rejected; a deployment without one SHALL remain valid.

#### Scenario: Valid credential reference

- **WHEN** a deployment declares a `credentialId` that matches a stored credential record
- **THEN** descriptor validation accepts the deployment

#### Scenario: Unknown credential reference

- **WHEN** a deployment declares a `credentialId` that has no matching stored credential
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Plaintext credential field is supplied

- **WHEN** a deployment descriptor contains a plaintext credential, API key, token, or any field other than the unified descriptor fields
- **THEN** descriptor validation rejects the deployment

#### Scenario: Deployment without a credential reference

- **WHEN** a deployment omits `credentialId`
- **THEN** descriptor validation accepts it and the deployment remains eligible for adapters that need no provider credential
