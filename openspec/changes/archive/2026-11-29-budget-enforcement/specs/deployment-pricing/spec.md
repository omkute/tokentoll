# Spec Delta

## ADDED Requirements

### Requirement: Conservative projected cost for budget reservation

The gateway SHALL compute a projected cost for a selected deployment from the existing request token estimate. Estimated input SHALL be priced at the greater of the input and cache-read rates, estimated output at the output rate, and the exact total SHALL round up once to whole micros. The projection SHALL NOT replace, alter, or delay post-completion pricing.

#### Scenario: Projection bounds a higher cache-read rate

- **WHEN** the cache-read rate exceeds the input rate and estimated input tokens are priced
- **THEN** the projection uses the cache-read rate for all estimated input tokens and is at least the actual cost for any valid usage within the estimate

#### Scenario: Omitted output limit reserves the maximum

- **WHEN** a request omits its output limit
- **THEN** the projection uses 8192 output tokens

#### Scenario: Zero rates project zero

- **WHEN** every applicable rate is zero
- **THEN** the projected cost is zero micros

#### Scenario: Fractional micro rounds up

- **WHEN** the exact projected cost lies between two whole micros
- **THEN** the projection is the next higher whole micro

#### Scenario: Unrepresentable projection fails closed

- **WHEN** the exact projected cost exceeds the safe integer range
- **THEN** no projection is produced and the request is denied rather than under-reserved

#### Scenario: Post-completion pricing is unchanged

- **WHEN** a generation completes and is priced
- **THEN** its cost still uses actual validated usage and the existing pricing formula, not the projection

#### Scenario: Projection is pure and state-free

- **WHEN** a projection is computed
- **THEN** no filesystem, network, timer, worker, queue, telemetry, or retained state is used
