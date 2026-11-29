# Spec Delta

## ADDED Requirements

### Requirement: Telemetry cost copy without repricing

A cost carried into a usage telemetry event SHALL be copied verbatim from the completed accounting record. The gateway SHALL NOT recompute, reprice, clamp, or default a cost for telemetry, and an absent cost SHALL remain absent rather than becoming zero. Telemetry delivery SHALL NOT alter post-completion pricing.

#### Scenario: Present cost is copied

- **WHEN** a completed record carries a cost of 600 micros in the configured currency
- **THEN** the telemetry event carries exactly that currency, unit, and total with no recalculation

#### Scenario: Absent cost stays absent

- **WHEN** a completed record has no cost
- **THEN** the telemetry event has no cost field and no zero amount

#### Scenario: Computed zero is preserved

- **WHEN** a completed record carries a cost whose total is zero micros
- **THEN** the telemetry event carries that present zero cost

#### Scenario: Pricing is not delayed or repeated

- **WHEN** a completed generation is priced and a telemetry event is enqueued
- **THEN** pricing runs once with the existing formula and is not repeated for delivery
