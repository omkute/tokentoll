# runtime-configuration Specification

## Purpose

Defines the environment-based startup settings that establish the service address and a finite shutdown grace period before any listener is opened.

## Requirements

### Requirement: Environment configuration contract
The service SHALL derive its startup configuration from `HOST`, `PORT`, `SHUTDOWN_GRACE_MS`, `REQUEST_TIMEOUT_MS`, optional `TENANT_KEYS_FILE`, optional `USAGE_TELEMETRY_FILE`, and `TENANT_KEYS`, using documented defaults when an optional variable is absent. At least one valid registry source (`TENANT_KEYS_FILE` pointing to an existing valid registry file, or `TENANT_KEYS` containing a valid JSON registry) MUST be provided at startup.

#### Scenario: Variables are absent
- **WHEN** the process starts without `HOST`, `PORT`, `SHUTDOWN_GRACE_MS`, `REQUEST_TIMEOUT_MS`, `TENANT_KEYS_FILE`, or `USAGE_TELEMETRY_FILE` and supplies a valid `TENANT_KEYS` registry
- **THEN** it uses `0.0.0.0`, `3000`, `10000` milliseconds, and `30000` milliseconds respectively, with no persistent registry file path and telemetry disabled

#### Scenario: Valid variables are provided
- **WHEN** the process starts with valid values for all supported variables, including `TENANT_KEYS_FILE` and `USAGE_TELEMETRY_FILE`
- **THEN** the resulting configuration contains those values without implicit coercion beyond parsing numeric strings and trimming `HOST`, `TENANT_KEYS_FILE`, and `USAGE_TELEMETRY_FILE`

#### Scenario: Tenant registry is absent
- **WHEN** neither an existing valid `TENANT_KEYS_FILE` nor a valid `TENANT_KEYS` JSON document is provided
- **THEN** startup fails before an HTTP listener is opened

### Requirement: Startup configuration validation
The service SHALL validate the complete startup configuration before opening an HTTP listener. `HOST` MUST be non-empty, `PORT` MUST be an integer from 1 through 65535, `SHUTDOWN_GRACE_MS` MUST be a positive integer no greater than 60000, `REQUEST_TIMEOUT_MS` MUST be an integer from 1 through 300000, `TENANT_KEYS_FILE` (when present) MUST be a non-empty string after whitespace trimming without NUL bytes, and the active tenant registry source (`TENANT_KEYS_FILE` or `TENANT_KEYS`) MUST satisfy the tenant and key registry contract.

#### Scenario: Invalid port
- **WHEN** `PORT` is non-numeric, fractional, zero, negative, or greater than 65535
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Invalid shutdown grace period
- **WHEN** `SHUTDOWN_GRACE_MS` is non-numeric, fractional, zero, negative, or greater than 60000
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Invalid request timeout
- **WHEN** `REQUEST_TIMEOUT_MS` is non-numeric, fractional, zero, negative, or greater than 300000
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Empty host
- **WHEN** `HOST` is present but empty or whitespace-only
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Empty or invalid tenant keys file path
- **WHEN** `TENANT_KEYS_FILE` is present but empty, whitespace-only, or contains a NUL byte
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Invalid tenant registry
- **WHEN** the active tenant registry source (`TENANT_KEYS_FILE` or `TENANT_KEYS`) contains an invalid, duplicate, or missing tenant, role, or key fact, or `TENANT_KEYS_FILE` cannot be read or bootstrapped
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Runtime variables fail first
- **WHEN** runtime variables (`HOST`, `PORT`, `SHUTDOWN_GRACE_MS`, `REQUEST_TIMEOUT_MS`, `TENANT_KEYS_FILE`) and the tenant registry are both invalid
- **THEN** startup reports the invalid runtime variables and opens no listener, and the tenant registry is validated on the next start after those variables are corrected

### Requirement: Safe configuration diagnostics
Configuration failure diagnostics SHALL identify each invalid variable without including the full environment, file paths, registry contents, hashes, tenant names, or unrelated variable values.

#### Scenario: Configuration is rejected
- **WHEN** one or more supported environment variables are invalid
- **THEN** the diagnostic identifies the invalid variable names and does not dump the process environment or configured file path

#### Scenario: Registry is rejected
- **WHEN** `TENANT_KEYS` or `TENANT_KEYS_FILE` fails registry validation or file persistence during startup
- **THEN** the diagnostic identifies the registry variable (`TENANT_KEYS` or `TENANT_KEYS_FILE`) and value-free field path without printing registry contents, secrets, or filesystem paths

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

### Requirement: Budget configuration validation at startup

The service SHALL validate every configured tenant budget before opening an HTTP listener. A budget MUST have a supported ISO currency and a safe non-negative integer `limitMicros`, and its currency MUST equal the single currency used by the deployment catalog. A violation SHALL fail startup with a value-free diagnostic naming only the configuration source and field path.

#### Scenario: Invalid budget fails startup

- **WHEN** a tenant budget has an unsupported currency, a negative, fractional, or unsafe limit, a non-object value, or an unknown field
- **THEN** startup fails before an HTTP listener is opened and the diagnostic omits the amount and tenant identifier

#### Scenario: Currency mismatch fails startup

- **WHEN** a tenant budget currency differs from the deployment catalog currency
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Budget-free registry still starts

- **WHEN** no tenant defines a budget
- **THEN** startup succeeds unchanged and no budget ledger entry is created

#### Scenario: No new environment variable

- **WHEN** the service loads runtime configuration
- **THEN** budgets come only from the tenant registry and no additional environment variable is required or read

### Requirement: Usage telemetry configuration validation

The service SHALL validate `USAGE_TELEMETRY_FILE` before opening an HTTP listener. When present, it MUST be a non-empty path after trimming without NUL bytes and MUST be openable for append with owner-only permissions; a violation SHALL fail startup with a value-free diagnostic naming only the variable. When absent, telemetry SHALL be disabled with no file, timer, or handle.

#### Scenario: Telemetry file is absent
- **WHEN** `USAGE_TELEMETRY_FILE` is not provided
- **THEN** telemetry is disabled, no file is created, and startup succeeds unchanged

#### Scenario: Empty or invalid telemetry path
- **WHEN** `USAGE_TELEMETRY_FILE` is empty, whitespace-only, or contains a NUL byte
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Unopenable telemetry file
- **WHEN** the configured telemetry path cannot be opened for append
- **THEN** startup fails before an HTTP listener is opened

#### Scenario: Telemetry diagnostics stay value-free
- **WHEN** telemetry configuration is rejected
- **THEN** the diagnostic names only `USAGE_TELEMETRY_FILE` and does not print the path, file contents, or any accounting value

#### Scenario: Sink opens before the listener
- **WHEN** telemetry is enabled with a valid path
- **THEN** the sink file is opened before the HTTP listener accepts requests
