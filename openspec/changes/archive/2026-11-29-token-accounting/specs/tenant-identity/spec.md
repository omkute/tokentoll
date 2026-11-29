# Spec Delta

## ADDED Requirements

### Requirement: Trusted accounting scope

Token accounting scope SHALL be derived only from the trusted tenant context established by virtual-key authentication and the selected deployment established by routing. Client-supplied tenant, key, team, or deployment identifiers SHALL NOT establish or alter token accounting scope.

#### Scenario: Accounting uses authenticated tenant

- **WHEN** a request authenticates with a key belonging to tenant `acme`
- **THEN** token accounting attributes usage to `acme` regardless of request body content

#### Scenario: Client-supplied scope is ignored

- **WHEN** a request includes a tenant, key, team, or deployment identifier
- **THEN** that identifier does not establish token accounting scope