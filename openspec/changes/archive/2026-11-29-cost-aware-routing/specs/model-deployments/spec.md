# Spec Delta

## MODIFIED Requirements

### Requirement: Consistent token-price fields

A model deployment SHALL declare non-negative input, output, and cache-read token rates using the same currency and unit fields for every deployment. The currency SHALL be a supported three-letter ISO 4217 code and the unit SHALL be `micros_per_million_tokens`. Missing, negative, fractional, unsafe, unsupported-currency, unsupported-unit, or provider-specific price fields MUST be rejected.

#### Scenario: Deployment prices are comparable

- **WHEN** two valid deployment descriptors are inspected
- **THEN** their input, output, and cache-read rates use the same contract and explicit currency and unit semantics

#### Scenario: Deployment price is invalid

- **WHEN** a required token rate is missing, negative, fractional in its fixed unit, unsafe, or represented by a provider-specific field
- **THEN** descriptor validation rejects the deployment

#### Scenario: Unsupported currency or unit is invalid

- **WHEN** a deployment uses an unsupported currency code or a unit other than `micros_per_million_tokens`
- **THEN** descriptor validation rejects the deployment