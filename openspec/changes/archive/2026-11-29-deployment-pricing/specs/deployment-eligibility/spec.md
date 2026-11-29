# Spec Delta

## ADDED Requirements

### Requirement: Pricing follows the completed selection

Post-completion cost SHALL use the prices of the deployment that produced the completed generation and SHALL attribute the cost to that deployment's identifier. Pricing SHALL NOT re-run eligibility or selection, change eligibility state, or invoke an adapter.

#### Scenario: Selected deployment is priced

- **WHEN** a deployment is selected and its adapter completes the generation
- **THEN** cost uses that deployment's prices and deployment identifier

#### Scenario: Fallback winner is priced

- **WHEN** retry or fallback completes the generation on a deployment other than the initial selection
- **THEN** cost uses the fallback deployment's prices and identifier

#### Scenario: Initial selection is not priced after fallback

- **WHEN** fallback produces the completed generation
- **THEN** no cost is computed from the initially selected deployment's prices

#### Scenario: No selection produces no cost

- **WHEN** no deployment is selected or no generation completes
- **THEN** no cost is computed

#### Scenario: Pricing does not affect selection

- **WHEN** a generation is priced
- **THEN** eligibility, circuit state, catalog order, and adapter invocation counts are unchanged
