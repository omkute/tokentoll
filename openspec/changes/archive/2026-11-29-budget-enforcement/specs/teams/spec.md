# Spec Delta

## ADDED Requirements

### Requirement: Team membership does not establish budget scope

Team membership SHALL NOT establish, select, or alter budget scope. A key assigned to a team SHALL consume the budget of its own tenant. No team-level counter, limit, or override SHALL exist in this slice.

#### Scenario: Team-assigned key uses the tenant budget

- **WHEN** a key carrying a `teamId` makes a request
- **THEN** the request consumes its tenant's budget and no team-specific counter is consulted or created

#### Scenario: Team context cannot redirect consumption

- **WHEN** a data-plane request carries a team identifier in its body, headers, query, or path
- **THEN** the request is rejected before reservation and no supplied identifier selects another budget counter

#### Scenario: Two teams in one tenant share the tenant budget

- **WHEN** keys from two teams of the same tenant make requests
- **THEN** both consume the same tenant counter
