# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
