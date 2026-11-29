# Spec Delta

## ADDED Requirements

### Requirement: Configured prices are the sole pricing source

Post-completion cost SHALL use only the validated `prices` fields of the deployment that produced the completed generation. Pricing SHALL NOT read provider-specific rate fields, external rate tables, environment pricing overrides, or network services, and SHALL NOT convert currency. A descriptor with missing, unsupported, or inconsistent price fields SHALL produce no cost.

#### Scenario: Configured rates are used

- **WHEN** a deployment declares input, output, and cache-read rates with a currency and the `micros_per_million_tokens` unit
- **THEN** pricing uses exactly those declared rates

#### Scenario: No provider-specific or network pricing

- **WHEN** a deployment is priced
- **THEN** no provider-specific rate field, environment override, external table, or network lookup participates

#### Scenario: Inconsistent descriptor has no cost

- **WHEN** a descriptor that reaches pricing has a missing, unsupported, or inconsistent currency or unit
- **THEN** pricing produces no cost rather than a default or converted amount

#### Scenario: Pricing does not mutate prices

- **WHEN** a deployment is priced
- **THEN** its descriptor and price values remain unchanged and frozen
