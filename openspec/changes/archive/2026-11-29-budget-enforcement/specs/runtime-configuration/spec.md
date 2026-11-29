# Spec Delta

## ADDED Requirements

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
