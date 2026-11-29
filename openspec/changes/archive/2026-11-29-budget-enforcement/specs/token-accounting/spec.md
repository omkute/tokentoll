# Spec Delta

## ADDED Requirements

### Requirement: Accounting cost as the settlement source

The accounting record's optional `cost.totalMicros` SHALL be the sole actual-cost source for budget settlement. Its absence SHALL mean the actual cost is unknown, not zero. Settlement SHALL read the cost once at completion and SHALL NOT recompute, estimate, or infer a cost from usage, prices, or the reservation.

#### Scenario: Present cost settles exactly

- **WHEN** a completed accounting record carries a cost of 600 micros
- **THEN** budget settlement consumes 600 micros and no other value

#### Scenario: Absent cost is unknown

- **WHEN** a completed accounting record has no cost
- **THEN** settlement treats the cost as unknown and consumes the full reservation

#### Scenario: Settlement does not reprice

- **WHEN** settlement runs for a completed generation
- **THEN** it does not read deployment prices or recompute cost from usage
