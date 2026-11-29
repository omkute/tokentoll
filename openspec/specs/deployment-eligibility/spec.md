# deployment-eligibility Specification

## Purpose

Defines how candidate model deployments are cataloged, evaluated against a request's explicit requirements, and selected before any provider adapter work begins.

## Requirements

### Requirement: Deployment catalog integrity

The gateway SHALL hold an ordered catalog of one or more model deployments. Every catalog deployment SHALL have a unique deployment identifier, and every deployment `adapterId` SHALL resolve to a registered adapter. An empty catalog, a duplicate deployment identifier, or an unresolved adapter identifier SHALL fail startup before an HTTP listener is opened.

#### Scenario: Valid catalog is accepted

- **WHEN** the catalog contains deployments with distinct identifiers and every adapter identifier resolves
- **THEN** catalog construction succeeds and preserves the supplied deployment order

#### Scenario: Duplicate deployment identifier

- **WHEN** two catalog entries share the same deployment identifier
- **THEN** catalog construction fails and the process does not open an HTTP listener

#### Scenario: Adapter identifier is unresolved

- **WHEN** a catalog deployment names an adapter identifier with no registered adapter
- **THEN** catalog construction fails and the process does not open an HTTP listener

### Requirement: Explicit enablement eligibility

A deployment SHALL be eligible only when its explicit `enabled` fact is `true`. Disabled deployments MUST remain describable in the catalog but MUST NOT be selected or invoked.

#### Scenario: Disabled deployment is skipped

- **WHEN** a request would otherwise match a disabled deployment
- **THEN** that deployment is ineligible and is not invoked

#### Scenario: All matches are disabled

- **WHEN** every deployment matching the requested model is disabled
- **THEN** no deployment is eligible and no adapter is invoked

### Requirement: Capability eligibility

A deployment SHALL be eligible only when it declares every capability the request requires and the registered adapter exposes the corresponding operation. A non-streaming request SHALL require `generation`; a streaming request SHALL also require `streaming`.

#### Scenario: Streaming deployment is required

- **WHEN** a streaming request is evaluated against a deployment that lacks the declared `streaming` capability
- **THEN** that deployment is ineligible

#### Scenario: Adapter operation is missing

- **WHEN** a deployment declares `streaming` but its registered adapter exposes no streaming operation
- **THEN** that deployment is ineligible for a streaming request

#### Scenario: Generation capability is required

- **WHEN** a deployment lacks the declared `generation` capability
- **THEN** it is ineligible for every chat completion request

### Requirement: Context-window eligibility

A deployment SHALL be eligible only when its declared context window is at least the request's conservative context estimate. The estimate SHALL be the sum of each message's UTF-8 byte length, four tokens per message for framing, and the supplied output limit, or 8192 tokens when no output limit is supplied.

#### Scenario: Estimate fits exactly

- **WHEN** the context estimate equals the deployment's declared context window
- **THEN** the deployment is eligible for that request

#### Scenario: Estimate exceeds the window

- **WHEN** the context estimate exceeds the deployment's declared context window by any amount
- **THEN** the deployment is ineligible

#### Scenario: Omitted output limit reserves the maximum

- **WHEN** a request omits the output limit
- **THEN** the estimate reserves 8192 output tokens before comparing against the context window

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

### Requirement: No eligible deployment outcome

When a request names a known model alias and no deployment is eligible, the gateway SHALL fail with the `deployment_unavailable` code before admission, consume no admission permit, and invoke no adapter. The outcome MUST NOT reveal deployment identifiers, adapter identifiers, contexts, or prices.

#### Scenario: Known model has no eligible target

- **WHEN** a valid request names `mock-chat` and every matching deployment is ineligible
- **THEN** the request fails with `deployment_unavailable` and no adapter is invoked

#### Scenario: Ineligible request is not admitted

- **WHEN** eligibility fails while all 64 admission permits are held
- **THEN** the request still reports `deployment_unavailable` rather than `gateway_busy`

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
