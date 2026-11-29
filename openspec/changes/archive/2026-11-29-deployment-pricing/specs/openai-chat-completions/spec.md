# Spec Delta

## ADDED Requirements

### Requirement: Priced accounting attribution

For every completed chat completion with validated usage, the endpoint SHALL attach one computed cost to the existing in-memory token accounting record using the selected deployment's configured prices. Unknown usage, malformed usage, or failed pricing SHALL leave the record without a cost. The endpoint SHALL NOT add a cost to any response field, SSE frame, status code, or header.

#### Scenario: Non-streaming attribution is priced

- **WHEN** an authenticated and authorized non-streaming request completes successfully with validated usage
- **THEN** its accounting record contains one cost computed from the selected deployment's prices and that usage

#### Scenario: Streaming attribution is priced

- **WHEN** an authenticated and authorized streaming request completes successfully with a validated usage event
- **THEN** its accounting record contains one cost computed from the selected deployment's prices and that usage

#### Scenario: Streaming without usage is not priced

- **WHEN** a streaming request completes successfully without a usage event
- **THEN** its accounting record contains no cost and no zero amount

#### Scenario: Pricing failure preserves usage

- **WHEN** validated usage exists but pricing fails closed
- **THEN** the accounting record still contains the usage and contains no cost

#### Scenario: Cost stays off the wire

- **WHEN** any request is priced or fails pricing
- **THEN** no response field, SSE frame, status code, or header contains the cost or currency
