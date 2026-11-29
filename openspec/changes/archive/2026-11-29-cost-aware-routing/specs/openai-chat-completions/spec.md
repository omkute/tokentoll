# Spec Delta

## MODIFIED Requirements

### Requirement: Deployment eligibility at the endpoint

After request validation and model alias resolution, the endpoint SHALL evaluate the deployment catalog for eligibility and then cost-aware selection before admission, and invoke only the selected eligible deployment's adapter. When no deployment is eligible, the endpoint SHALL return 503 `deployment_unavailable` with the fixed safe envelope, consume no admission permit, and invoke no adapter.

#### Scenario: Ineligible targets are never invoked

- **WHEN** every catalog deployment for `mock-chat` is disabled, lacks a required capability, or is too small for the context estimate
- **THEN** the request returns 503 with code `deployment_unavailable` and no adapter is invoked

#### Scenario: Streaming requires streaming eligibility

- **WHEN** the only eligible deployment declares `generation` but not `streaming` and the request sets `stream: true`
- **THEN** the request returns 503 with code `deployment_unavailable` and no SSE response is started

#### Scenario: Eligibility precedes admission

- **WHEN** eligibility fails while the application is at its admission limit
- **THEN** the response remains `deployment_unavailable` and no admission permit is consumed

#### Scenario: Unknown model is not an eligibility failure

- **WHEN** a request names an unknown model alias while the catalog is non-empty
- **THEN** the response remains 404 `model_not_found` rather than `deployment_unavailable`

#### Scenario: Cost-aware selection is applied

- **WHEN** multiple deployments are eligible for `mock-chat`
- **THEN** the endpoint invokes the eligible deployment with the lowest estimated cost, using the deterministic tie-break when costs are equal