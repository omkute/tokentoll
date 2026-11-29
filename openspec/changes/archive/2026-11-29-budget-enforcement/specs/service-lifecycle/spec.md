# Spec Delta

## ADDED Requirements

### Requirement: Budget ledger lifecycle neutrality

The budget ledger SHALL introduce no timers, workers, sockets, handles, queues, background drain, or persistence. Ledger state SHALL be process-lifetime memory initialized at startup from the tenant registry. Graceful shutdown SHALL NOT wait on the budget ledger, and consumption SHALL reset to zero on restart.

#### Scenario: No new handles

- **WHEN** the process serves reserved requests
- **THEN** no timer, worker, socket, handle, or queue is created for budget enforcement

#### Scenario: Shutdown does not drain budgets

- **WHEN** SIGINT or SIGTERM is received
- **THEN** shutdown does not wait on the budget ledger and exits within the configured grace period

#### Scenario: Restart resets consumption

- **WHEN** the process restarts with the same registry
- **THEN** every tenant counter starts at zero while the configured limits reload unchanged
