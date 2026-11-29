# Spec Delta

## ADDED Requirements

### Requirement: Deployment attribution target

Token accounting SHALL attribute normalized usage to the stable deployment identifier of the selected model deployment. The deployment identity used for accounting SHALL be the same identity used for eligibility, routing, resilience, and credential resolution.

#### Scenario: Selected deployment is attributed

- **WHEN** a request selects a deployment with deployment ID `dep-1`
- **THEN** the token accounting record attributes usage to `dep-1`

#### Scenario: Failed selection is not attributed

- **WHEN** no deployment is selected
- **THEN** no token accounting record is created