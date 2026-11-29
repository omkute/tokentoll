# Spec Delta

## ADDED Requirements

### Requirement: Resilience state is external to deployment descriptors

Model deployment descriptors SHALL NOT contain circuit state, retry state, health state, availability state, or provider resilience configuration. Runtime resilience state SHALL be keyed by deployment identity and owned by an application-instance registry.

#### Scenario: Descriptor excludes circuit state

- **WHEN** a deployment descriptor is validated
- **THEN** it contains no circuit, retry, health, or availability field

#### Scenario: Runtime state is keyed by deployment identity

- **WHEN** resilience state is created for a deployment
- **THEN** it is associated with that deployment's stable deployment identifier