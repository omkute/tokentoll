# Spec Delta

## MODIFIED Requirements

### Requirement: Normalized generation response and usage

The gateway SHALL represent a completed generation with neutral text content, a finish reason, and usage counts. Input, output, and cache-read token counts MUST be safe non-negative integers, cache-read token counts MUST NOT exceed input token counts, and MUST NOT contain provider-specific usage objects.

#### Scenario: Successful response normalization

- **WHEN** an adapter completes a generation successfully
- **THEN** it returns neutral content, a neutral finish reason, and validated normalized usage counts

#### Scenario: Invalid normalized usage

- **WHEN** a response contains a negative, fractional, unsafe, missing required, or cache-inconsistent token count
- **THEN** contract validation rejects the response