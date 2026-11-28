# provider-credentials Specification

## Purpose
Protects gateway-owned provider credentials at rest with authenticated encryption and resolves them only for the provider adapter invocation that needs them.

## Requirements

### Requirement: Deployment-owned credential scope

Provider credentials SHALL be gateway- and deployment-owned control-plane secrets. They MUST NOT be tenant-scoped, client-supplied, or referenced by tenant identity. A model deployment MAY reference at most one credential by opaque `credentialId`; the referenced secret authorizes the gateway to the provider, not the tenant.

#### Scenario: Deployment references a stored credential

- **WHEN** a deployment declares a `credentialId` that matches a stored credential record
- **THEN** startup accepts the deployment and the credential becomes available for invocation-time resolution

#### Scenario: Tenant or client supplies a credential

- **WHEN** a chat request, administrative body, or tenant record supplies a plaintext provider credential or a credential identifier, or a deployment descriptor supplies a plaintext credential
- **THEN** the service rejects the value as invalid and does not store, resolve, or forward it

#### Scenario: Deployment has no credential reference

- **WHEN** a deployment omits `credentialId`, as the deterministic mock deployment does
- **THEN** startup accepts the deployment and its adapter invocation carries no resolved credential

### Requirement: Authenticated encryption envelope

Each stored credential SHALL be encrypted with AES-256-GCM using a fresh 96-bit random IV, a 128-bit authentication tag, and additional authenticated data binding the envelope version, credential ID, master-key ID, and algorithm. The file SHALL contain only the envelope version and, per record, `id`, `algorithm`, `keyId`, `iv`, `ciphertext`, and `tag`. Plaintext MUST NOT be stored.

#### Scenario: Ciphertext round-trips

- **WHEN** a valid record is decrypted with its matching master key and the expected authenticated data
- **THEN** the original plaintext is returned only to the adapter invocation

#### Scenario: Ciphertext or tag is tampered with

- **WHEN** any byte of the ciphertext, authentication tag, or IV is altered
- **THEN** authentication fails, resolution returns no plaintext, and the request fails closed

#### Scenario: Record metadata is swapped

- **WHEN** a record's credential ID, master-key ID, algorithm, or envelope version is changed without re-encryption
- **THEN** authenticated-data verification fails and resolution returns no plaintext

#### Scenario: Plaintext is absent at rest

- **WHEN** the credential file is inspected
- **THEN** it contains no plaintext secret and no field other than the envelope version and the encrypted record fields

### Requirement: Versioned envelope and master-key ring

The credential file SHALL declare envelope `version: 1`. Startup SHALL require a master-key ring of 1–4 key IDs mapped to base64url 256-bit keys and an active key ID present in the ring. Every record's `keyId` MUST exist in the ring. New encryptions SHALL use the active key; decryption SHALL use the record's key ID.

#### Scenario: Unsupported envelope version

- **WHEN** the credential file declares a version other than `1`
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Record references an absent master key

- **WHEN** a record's `keyId` is not present in the configured master-key ring
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Active key encrypts new credentials

- **WHEN** a credential is provisioned or rewrapped
- **THEN** the resulting record uses the configured active master-key ID

#### Scenario: Rotation retains the old key for decryption

- **WHEN** the ring contains both an old and a new key and the new key is active
- **THEN** existing records encrypted with the old key still decrypt while new encryptions use the new key

#### Scenario: Master key has the wrong length

- **WHEN** a configured master key does not decode to exactly 32 bytes
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Bounded credential store

The store SHALL contain 1–256 unique credentials. Credential IDs SHALL match `^[a-z0-9-]{1,64}$`. Each secret SHALL be 1–4096 UTF-8 bytes with no NUL, CR, or LF and no surrounding whitespace; each stored ciphertext SHALL decode to 1–4096 bytes. The file SHALL be at most 1 MiB. Duplicate `(keyId, iv)` pairs and unknown fields MUST be rejected.

#### Scenario: Store is within bounds

- **WHEN** the file contains one credential with a 4,096-byte secret, or 256 distinct credentials, and no other violation
- **THEN** startup accepts the store

#### Scenario: Store exceeds a bound

- **WHEN** the file contains zero or more than 256 credentials, a ciphertext outside 1–4,096 bytes, or more than 1 MiB of JSON
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Duplicate credential identifier

- **WHEN** two records use the same `id`
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Invalid secret at provisioning

- **WHEN** an operator supplies an empty secret, a secret over 4,096 UTF-8 bytes, or a secret containing NUL, CR, LF, or surrounding whitespace
- **THEN** the provisioning command rejects it and leaves the credential file unchanged

#### Scenario: Nonce is reused with the same key

- **WHEN** two records share the same `keyId` and `iv`
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unknown field is present

- **WHEN** the envelope or a record contains a field outside the defined set
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Just-in-time credential resolution

Startup SHALL load and validate ciphertext and key material without producing a resolved credential. The gateway SHALL decrypt a referenced credential only immediately before invoking the selected adapter. The resolved credential SHALL be a non-serializable handle that exposes plaintext only through an explicit reveal operation and renders as `[REDACTED]` in string, JSON, and inspection output.

#### Scenario: Startup produces no resolved credential

- **WHEN** the service starts with a valid credential file
- **THEN** no plaintext credential is produced during startup, catalog validation, or eligibility evaluation

#### Scenario: Invocation receives the resolved credential

- **WHEN** a selected deployment references a credential and the adapter is invoked
- **THEN** the invocation carries a handle whose revealed plaintext equals the provisioned secret

#### Scenario: Handle is serialized or logged

- **WHEN** the resolved credential handle is stringified, JSON-serialized, or inspected
- **THEN** it renders as `[REDACTED]` and contains no plaintext

#### Scenario: No reference means no handle

- **WHEN** the selected deployment omits `credentialId`
- **THEN** the adapter invocation carries no resolved credential

### Requirement: Fail-closed credential resolution

If a referenced credential is missing, cannot be authenticated, or cannot be decrypted, the request SHALL fail with HTTP 503 `credential_unavailable` before adapter invocation and before admission. The response SHALL use the fixed safe envelope and MUST NOT include plaintext, ciphertext, key material, IV, tag, file path, credential ID, or exception detail.

#### Scenario: Runtime authentication fails

- **WHEN** a stored record is tampered with after startup and a deployment references it
- **THEN** the request returns 503 `credential_unavailable`, the adapter is not invoked, and no admission permit is consumed

#### Scenario: Deployment references an unknown credential at startup

- **WHEN** a deployment declares a `credentialId` with no matching stored record
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Streaming request fails before commitment

- **WHEN** a streaming request selects a deployment whose credential cannot be resolved
- **THEN** the endpoint returns 503 `credential_unavailable` before any SSE frame is written and the adapter is not invoked

#### Scenario: Error contains no credential material

- **WHEN** resolution fails with a unique sentinel in the plaintext, ciphertext, key, IV, tag, or file path
- **THEN** the HTTP response and logs contain none of that sentinel or the underlying exception detail

### Requirement: Offline credential provisioning and rewrap

Credentials SHALL be provisioned only as ciphertext by an offline operator command that reads plaintext from standard input, never from arguments or environment values, and writes atomically with mode `0600`. The command SHALL print only the credential ID. A rewrap command SHALL re-encrypt every record with the active key, and a verification command SHALL authenticate every record, without printing plaintext.

#### Scenario: Provisioning writes ciphertext

- **WHEN** an operator pipes a valid secret to the provisioning command with a credential ID
- **THEN** the file contains an encrypted record for that ID, has mode `0600`, and contains no plaintext

#### Scenario: Provisioning rejects invalid input

- **WHEN** the secret is invalid or the credential ID is malformed or already at the 256-record bound
- **THEN** the command exits non-zero without modifying the existing file

#### Scenario: Rewrap moves records to the active key

- **WHEN** the rewrap command runs with a ring containing an old key and a new active key
- **THEN** every record is re-encrypted under the active key ID with a fresh IV and still decrypts to its original secret

#### Scenario: Verification authenticates every record

- **WHEN** the verification command runs with a ring that contains every record's key
- **THEN** it reports success without printing plaintext, or reports a value-free failure when any record cannot be authenticated

#### Scenario: Failed write preserves the prior file

- **WHEN** an atomic write fails before rename
- **THEN** the prior credential file remains unchanged and no temporary file is left behind

#### Scenario: Command output is value-free

- **WHEN** provisioning, rewrap, or verification runs
- **THEN** its output names only credential IDs, counts, or actions and contains no plaintext, ciphertext, master key, IV, or tag
