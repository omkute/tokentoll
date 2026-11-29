# Spec Delta

## MODIFIED Requirements

### Requirement: Deterministic eligible selection

The gateway SHALL evaluate capability, context, enablement, adapter operation, credential, circuit state, and other eligibility facts before cost comparison. Among eligible deployments, selection SHALL use cost-aware routing based on configured token rates and deterministic tie-breaking. Eligibility SHALL NOT be bypassed because another deployment has a lower cost, and selection SHALL NOT depend on provider identity, request content beyond the documented estimate, randomness, or wall-clock time.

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

#### Scenario: Open circuit makes deployment ineligible

- **WHEN** a deployment's circuit is open
- **THEN** that deployment is ineligible and is not selected

## ADDED Requirements

### Requirement: Circuit-state eligibility

A deployment SHALL be eligible only when its circuit is closed or is half-open with an available probe slot. A deployment with an open circuit SHALL remain describable but SHALL NOT be selected or invoked.

#### Scenario: Closed circuit is eligible

- **WHEN** a deployment's circuit is closed
- **THEN** circuit state does not make it ineligible

#### Scenario: Half-open probe slot is eligible

- **WHEN** a deployment's circuit is half-open and a probe slot is available
- **THEN** it may be selected for one probe invocation

#### Scenario: Open circuit is ineligible

- **WHEN** a deployment's circuit is open
- **THEN** it is ineligible

### Requirement: Fallback excludes failed and open deployments

Fallback selection SHALL exclude deployments that have failed during the current request or have open circuits, then re-run eligibility and cost-aware selection over the remaining deployments.

#### Scenario: Failed deployment is excluded

- **WHEN** fallback occurs after a deployment fails
- **THEN** that deployment is not selected again

#### Scenario: Open circuit is excluded

- **WHEN** fallback occurs while a deployment's circuit is open
- **THEN** that deployment is not selected