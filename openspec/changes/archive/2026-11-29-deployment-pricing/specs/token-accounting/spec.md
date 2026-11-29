# Spec Delta

## ADDED Requirements

### Requirement: Optional computed cost on accounting records

A token accounting record SHALL contain at most one optional frozen `cost` value. The value SHALL contain the configured `currency`, `unit: "micros"`, and a safe non-negative integer `totalMicros`. It SHALL be present only when validated usage produced a cost. Its absence SHALL mean no cost was computed, not that the cost was zero.

#### Scenario: Validated usage carries a cost

- **WHEN** an accounting record is created from validated usage and a successful pricing calculation
- **THEN** the record contains one frozen cost value with the configured currency, `unit: "micros"`, and the computed total

#### Scenario: Unknown usage carries no cost

- **WHEN** an accounting record is created without usage
- **THEN** the record contains no cost value and no zero amount

#### Scenario: Pricing failure carries no cost

- **WHEN** validated usage exists but pricing fails closed because the descriptor is inconsistent or the total is unrepresentable
- **THEN** the record contains no cost value and the usage remains recorded

#### Scenario: Computed zero is present

- **WHEN** validated usage is priced at zero rates
- **THEN** the record contains a cost value whose total is zero micros

#### Scenario: Cost is immutable and not exposed

- **WHEN** an accounting record with a cost is created and the response is sent
- **THEN** the cost is frozen and neither the response nor any header contains it
