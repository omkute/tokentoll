# Spec Delta

## ADDED Requirements

### Requirement: Provider credential configuration contract

The service SHALL accept optional `PROVIDER_CREDENTIALS_FILE`, `PROVIDER_CREDENTIALS_MASTER_KEYS`, and `PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID`. All three MUST be absent or all three present. The master-key value MUST be a JSON object of 1–4 key IDs mapped to base64url 256-bit keys; the active ID MUST be a member. The file path MUST be non-empty after trimming and contain no NUL byte.

#### Scenario: Credential variables are absent

- **WHEN** the process starts without any provider-credential variable
- **THEN** the provider credential store is disabled and startup continues

#### Scenario: Valid credential variables are provided

- **WHEN** the process starts with a non-empty file path, a valid one-to-four-key ring, and an active key ID present in that ring
- **THEN** the resulting configuration contains those values and startup validates the credential file before opening a listener

#### Scenario: Partial credential configuration

- **WHEN** only one or two of the three variables are present
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Invalid master-key ring

- **WHEN** the master-key value is not a JSON object, has zero or more than four keys, contains a malformed key ID, or contains a value that does not decode to exactly 32 bytes
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Active key is not in the ring

- **WHEN** the active master-key ID is absent from the configured key ring
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Invalid credential file path

- **WHEN** the credential file path is empty, whitespace-only, or contains a NUL byte
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Credential file is missing

- **WHEN** the credential file path does not exist or cannot be read
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Provider credential configuration diagnostics

Provider credential configuration failures SHALL identify only the invalid variable name and a value-free field path. Diagnostics MUST NOT include file paths, master keys, credential IDs, ciphertext, IVs, tags, plaintext, or file contents.

#### Scenario: Credential variable is rejected

- **WHEN** a provider-credential variable is malformed
- **THEN** the diagnostic names the variable and does not print its value

#### Scenario: Credential file is rejected

- **WHEN** the credential file fails validation or reading
- **THEN** the diagnostic names the file variable and a value-free field path without printing the path, contents, keys, or secrets

#### Scenario: Startup diagnostics remain quiet

- **WHEN** startup fails because of provider credential configuration
- **THEN** no plaintext, ciphertext, master key, IV, tag, or credential ID appears in the process output
