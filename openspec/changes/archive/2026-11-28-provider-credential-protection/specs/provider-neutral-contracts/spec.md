# Spec Delta

## ADDED Requirements

### Requirement: Resolved credential at adapter boundary

A provider invocation MAY carry at most one resolved credential handle supplied by the gateway. The handle SHALL expose plaintext only through an explicit reveal operation, SHALL render as a redacted marker in string, JSON, and inspection output, and MUST NOT appear in normalized responses, errors, stream events, or logs. Adapters MUST NOT retain it beyond the invocation.

#### Scenario: Handle is passed to the adapter

- **WHEN** a deployment references a credential and the adapter is invoked
- **THEN** the invocation carries the resolved credential handle and no plaintext appears in the deployment descriptor

#### Scenario: Handle is inspected

- **WHEN** the handle is stringified, JSON-serialized, or inspected
- **THEN** it renders as a redacted marker and reveals no plaintext

#### Scenario: Failure excludes the credential

- **WHEN** an adapter fails with a normalized error after receiving a credential handle
- **THEN** the neutral error contains no credential, key, IV, tag, or authorization data

#### Scenario: Invocation has no credential

- **WHEN** the selected deployment omits `credentialId`
- **THEN** the invocation carries no credential handle
