# Spec Delta

## MODIFIED Requirements

### Requirement: Neutral unimplemented routing signals

In this slice, health and availability SHALL retain neutral defaults of healthy and available. Circuit state SHALL be real and SHALL be consulted during eligibility. An eligible deployment whose circuit is open SHALL be excluded by circuit-state eligibility. Cost-aware selection SHALL otherwise preserve configured rates and deterministic tie-breaking.

#### Scenario: Neutral default does not exclude

- **WHEN** an eligible deployment has no health or availability input
- **THEN** it remains eligible and selectable

#### Scenario: Circuit state excludes open deployments

- **WHEN** an eligible deployment has an open circuit
- **THEN** it is excluded from selection

## ADDED Requirements

### Requirement: Circuit-aware cost selection

Cost-aware selection SHALL skip deployments excluded by circuit state before comparing configured token rates. It SHALL NOT change cost estimation, rate comparison, or catalog-position tie-breaking.

#### Scenario: Open circuit is skipped before cost comparison

- **WHEN** the lowest-cost deployment has an open circuit
- **THEN** the next eligible deployment by cost is selected

#### Scenario: Cost comparison is unchanged

- **WHEN** circuit state does not exclude any deployment
- **THEN** selection matches the prior cost-aware behavior