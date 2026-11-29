# Spec Delta

## ADDED Requirements

### Requirement: Accounting lifecycle neutrality

Token accounting in this slice SHALL introduce no timers, workers, handles, queues, or shutdown drain work. Accounting records SHALL be request-scoped in-memory values released with their request. Graceful shutdown SHALL NOT wait on token accounting.

#### Scenario: No new handles

- **WHEN** the process serves token-accounted requests
- **THEN** no timer, worker, socket, or queue is created for accounting

#### Scenario: Shutdown does not drain accounting

- **WHEN** SIGINT or SIGTERM is received
- **THEN** shutdown does not wait on token accounting and exits within the configured grace period