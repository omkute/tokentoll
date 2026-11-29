# cost-aware-routing Specification

## Purpose
Defines cost-aware selection among eligible model deployments using consistent configured token rates, conservative request estimates, and deterministic tie-breaking without provider resilience.

## Requirements

### Requirement: Cost-aware selection after eligibility

Among eligible deployments, the gateway SHALL select the deployment with the lowest estimated request cost. Cost comparison SHALL use each deployment's configured input, output, and cache-read rates. Ineligible deployments SHALL NOT be selected, even when their rates are lower.

#### Scenario: Cheapest eligible deployment is selected

- **WHEN** two eligible deployments have different estimated request costs
- **THEN** the deployment with the lower estimated cost is selected

#### Scenario: Ineligible cheaper deployment is excluded

- **WHEN** the lowest-cost deployment is ineligible and a higher-cost deployment is eligible
- **THEN** the eligible higher-cost deployment is selected

#### Scenario: No eligible deployment

- **WHEN** no deployment is eligible for a known model
- **THEN** selection reports no deployment and no adapter is invoked

### Requirement: Conservative request-cost estimate

The gateway SHALL estimate input tokens as the sum of each message's UTF-8 byte length plus four tokens per message. It SHALL estimate output tokens as the supplied output limit, or 8192 when omitted. It SHALL estimate cache-read tokens as zero when no cache hit is known. The estimate SHALL be the same for every deployment for a given request.

#### Scenario: Supplied output limit is used

- **WHEN** a request supplies an output limit of 16
- **THEN** the cost estimate uses 16 output tokens

#### Scenario: Omitted output limit reserves the maximum

- **WHEN** a request omits the output limit
- **THEN** the cost estimate reserves 8192 output tokens

#### Scenario: Unknown cache-read tokens are zero

- **WHEN** no cache hit is known for a request
- **THEN** the cost estimate uses zero cache-read tokens

### Requirement: Deterministic cost tie-breaking

When eligible deployments have the same estimated cost, the gateway SHALL select the one with the earliest validated catalog position. Tie-breaking SHALL NOT use provider identity, request content beyond the estimate, randomness, wall-clock time, or object property order.

#### Scenario: Equal estimated cost uses catalog position

- **WHEN** two eligible deployments have identical estimated costs
- **THEN** the deployment appearing first in the validated catalog is selected

#### Scenario: Provider identity does not break ties

- **WHEN** two eligible deployments have identical estimated costs and different adapter or provider identifiers
- **THEN** catalog position decides and provider identity does not

### Requirement: Consistent catalog rates

A deployment catalog SHALL contain deployments whose token rates use the same currency and unit. A catalog with mixed currency or mixed unit SHALL fail construction before an HTTP listener is opened. Missing rates, negative rates, non-integer rates in the fixed unit, and provider-specific rate fields SHALL already be rejected by deployment validation.

#### Scenario: Mixed currency fails

- **WHEN** one deployment uses USD and another uses EUR in the same catalog
- **THEN** catalog construction fails

#### Scenario: Mixed unit fails

- **WHEN** deployments in one catalog use different unit values
- **THEN** catalog construction fails

### Requirement: Neutral unimplemented routing signals

In this slice, health and availability SHALL retain neutral defaults of healthy and available. Circuit state SHALL be real and SHALL be consulted during eligibility. An eligible deployment whose circuit is open SHALL be excluded by circuit-state eligibility. Cost-aware selection SHALL otherwise preserve configured rates and deterministic tie-breaking.

#### Scenario: Neutral default does not exclude

- **WHEN** an eligible deployment has no health or availability input
- **THEN** it remains eligible and selectable

#### Scenario: Circuit state excludes open deployments

- **WHEN** an eligible deployment has an open circuit
- **THEN** it is excluded from selection

### Requirement: Pure in-memory selection

Selection SHALL be a pure in-memory computation over the validated catalog and request requirements. It SHALL NOT invoke adapters or perform network, disk, or other I/O.

#### Scenario: No adapter invocation during selection

- **WHEN** selection runs for a known model
- **THEN** no adapter method is called and no I/O occurs

### Requirement: Capability-set parity

Cost-aware selection SHALL apply to both non-streaming and streaming requests. The required capability set SHALL be the only request-dependent difference: non-streaming requests require generation, and streaming requests also require streaming.

#### Scenario: Streaming uses the same selection policy

- **WHEN** a streaming request and a non-streaming request have the same eligible set and estimates
- **THEN** the same deployment is selected apart from capability requirements

### Requirement: Circuit-aware cost selection

Cost-aware selection SHALL skip deployments excluded by circuit state before comparing configured token rates. It SHALL NOT change cost estimation, rate comparison, or catalog-position tie-breaking.

#### Scenario: Open circuit is skipped before cost comparison

- **WHEN** the lowest-cost deployment has an open circuit
- **THEN** the next eligible deployment by cost is selected

#### Scenario: Cost comparison is unchanged

- **WHEN** circuit state does not exclude any deployment
- **THEN** selection matches the prior cost-aware behavior
