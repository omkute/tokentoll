# model-deployments Specification

## Purpose

Defines one provider-neutral descriptor for every provider/model target so later eligibility and routing logic can reason over deployments consistently.

## Requirements

### Requirement: Unified model deployment descriptor

Every provider/model target SHALL use the same model-deployment contract with a stable deployment identifier, adapter identifier, provider model identifier, capability facts, context limit, configured token prices, and an explicit operator `enabled` fact. Provider origin, nationality, or market labels MUST NOT create different entity types.

#### Scenario: Deployment is described

- **WHEN** a provider/model target is registered as a model deployment
- **THEN** it is represented by the unified descriptor regardless of provider identity or model category
- **AND** its descriptor states whether the operator has enabled it

#### Scenario: Provider-specific deployment shape is supplied

- **WHEN** a deployment uses provider-specific fields or a provider-specific entity subtype
- **THEN** descriptor validation rejects it as a unified model deployment

#### Scenario: Enablement is explicit

- **WHEN** a deployment omits `enabled` or supplies a non-boolean value
- **THEN** descriptor validation rejects the deployment

#### Scenario: Disabled deployment remains describable

- **WHEN** a valid deployment supplies `enabled: false`
- **THEN** descriptor validation accepts it and marks it unavailable for selection

### Requirement: Stable deployment identity

A model deployment SHALL identify the deployment, the adapter that owns provider translation, and the provider-side model target with non-empty stable strings. These identifiers MUST be sufficient to distinguish multiple deployments of the same provider model.

#### Scenario: Multiple deployments share a model target

- **WHEN** two deployments reference the same adapter and provider-side model identifier
- **THEN** each deployment remains distinguishable by its own deployment identifier

#### Scenario: Deployment identity is incomplete

- **WHEN** any required deployment, adapter, or provider-model identifier is empty or whitespace-only
- **THEN** descriptor validation rejects the deployment

### Requirement: Deployment capability and context facts

A model deployment SHALL declare its supported neutral capabilities and a positive integer context-token limit. Capability facts MUST be explicit values consumed uniformly rather than inferred from provider names or labels.

#### Scenario: Capability facts are inspected

- **WHEN** a caller evaluates a deployment's supported operations and context limit
- **THEN** it reads explicit neutral capability facts from the unified descriptor

#### Scenario: Context limit is invalid

- **WHEN** a deployment declares a zero, negative, or fractional context-token limit
- **THEN** descriptor validation rejects the deployment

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

### Requirement: Resilience state is external to deployment descriptors

Model deployment descriptors SHALL NOT contain circuit state, retry state, health state, availability state, or provider resilience configuration. Runtime resilience state SHALL be keyed by deployment identity and owned by an application-instance registry.

#### Scenario: Descriptor excludes circuit state

- **WHEN** a deployment descriptor is validated
- **THEN** it contains no circuit, retry, health, or availability field

#### Scenario: Runtime state is keyed by deployment identity

- **WHEN** resilience state is created for a deployment
- **THEN** it is associated with that deployment's stable deployment identifier

### Requirement: Deployment attribution target

Token accounting SHALL attribute normalized usage to the stable deployment identifier of the selected model deployment. The deployment identity used for accounting SHALL be the same identity used for eligibility, routing, resilience, and credential resolution.

#### Scenario: Selected deployment is attributed

- **WHEN** a request selects a deployment with deployment ID `dep-1`
- **THEN** the token accounting record attributes usage to `dep-1`

#### Scenario: Failed selection is not attributed

- **WHEN** no deployment is selected
- **THEN** no token accounting record is created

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
