# Spec Delta

## MODIFIED Requirements

### Requirement: Deterministic eligible selection

The gateway SHALL evaluate capability, context, enablement, adapter operation, credential, and other eligibility facts before cost comparison. Among eligible deployments, selection SHALL use cost-aware routing based on configured token rates and deterministic tie-breaking. Eligibility SHALL NOT be bypassed because another deployment has a lower cost, and selection SHALL NOT depend on provider identity, request content beyond the documented estimate, randomness, or wall-clock time.

#### Scenario: Eligibility precedes cost comparison

- **WHEN** a lower-cost deployment is ineligible and a higher-cost deployment is eligible
- **THEN** the higher-cost eligible deployment may be selected and the ineligible deployment is not

#### Scenario: Equal estimated cost uses catalog position

- **WHEN** two eligible deployments have the same estimated cost
- **THEN** the deployment with the earliest validated catalog position is selected

#### Scenario: Catalog order decides

- **WHEN** more than one eligible deployment has the same estimated cost
- **THEN** the earliest eligible deployment in catalog order is selected

#### Scenario: Ineligible entries are skipped

- **WHEN** the first catalog entry is ineligible but a later entry is eligible
- **THEN** the later eligible entry is selected

#### Scenario: No eligible deployment

- **WHEN** the catalog contains no eligible deployment for a known model
- **THEN** selection reports no eligible deployment and no adapter is invoked