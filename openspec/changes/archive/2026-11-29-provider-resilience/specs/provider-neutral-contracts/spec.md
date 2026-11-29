# Spec Delta

## MODIFIED Requirements

### Requirement: Normalized provider errors

Provider failures SHALL cross the adapter boundary as neutral errors containing a stable category, a retryability classification, and a safe message. Neutral errors MUST NOT expose provider SDK error objects, credentials, authorization data, prompts, completions, or raw provider payloads. The retryability classification SHALL be limited to the normalized category and retryable flag.

#### Scenario: Provider failure is normalized

- **WHEN** a provider adapter encounters a provider-side failure
- **THEN** the caller receives a neutral error category, retryability classification, and safe diagnostic message

#### Scenario: Sensitive provider failure data exists

- **WHEN** a provider failure includes credentials, authorization data, request content, response content, or a raw provider payload
- **THEN** none of that sensitive material appears in the neutral error contract

#### Scenario: Retryability is not provider-specific

- **WHEN** a normalized error is evaluated for retry
- **THEN** only its category and retryable flag are used

## ADDED Requirements

### Requirement: Provider-neutral retryability classification

The gateway SHALL classify retryability from normalized provider errors only. An error whose category is invalid_request SHALL never be retried. All other categories SHALL be retried only when retryable is true. Provider-specific status codes, headers, messages, or payloads SHALL NOT alter that classification.

#### Scenario: Invalid request is never retried

- **WHEN** an adapter fails with category invalid_request
- **THEN** the failure is not retried and is not eligible for fallback

#### Scenario: Retryable flag controls retry

- **WHEN** an adapter fails with a non-invalid category and retryable true
- **THEN** the failure is eligible for retry

#### Scenario: Non-retryable provider error

- **WHEN** an adapter fails with retryable false
- **THEN** the failure is not retried