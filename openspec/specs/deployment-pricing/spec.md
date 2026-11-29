# deployment-pricing Specification

## Purpose
Computes a deterministic configured-currency cost for completed, attributed token usage using only validated deployment prices, bounded integer arithmetic, and explicit rounding, without budgets, delivery, or persistence.

## Requirements

### Requirement: Configured cost for completed usage

The gateway SHALL compute at most one cost for a completed generation from its validated normalized usage and the selected deployment's validated token prices. It SHALL compute no cost for unknown or unvalidated usage and SHALL NOT substitute zero, an estimate, or a default rate for missing usage.

#### Scenario: Non-streaming usage is priced

- **WHEN** a non-streaming generation completes with validated usage and a selected deployment with configured prices
- **THEN** one cost is computed from that usage and those prices

#### Scenario: Streaming usage is priced

- **WHEN** a streaming generation completes with a validated usage event and a selected deployment with configured prices
- **THEN** one cost is computed from that usage and those prices

#### Scenario: Unknown usage has no cost

- **WHEN** a stream completes successfully without a usage event
- **THEN** no cost is computed and no zero or estimated amount is recorded

#### Scenario: Repeated computation is identical

- **WHEN** the same usage and prices are priced more than once
- **THEN** every result is identical and depends on no provider identity, wall-clock time, or randomness

### Requirement: Rate source and cache-read billing

The cost SHALL use only the selected deployment's `input`, `output`, and `cacheRead` rates in `micros_per_million_tokens`. Non-cached input tokens SHALL be charged at the input rate, cache-read tokens at the cache-read rate, and output tokens at the output rate. Cached input MUST NOT also be charged at the input rate.

#### Scenario: All three categories contribute

- **WHEN** usage contains non-cached input, cache-read input, and output tokens with non-zero rates
- **THEN** each category contributes its own rate to the cost

#### Scenario: Cache-read tokens are not double charged

- **WHEN** usage has input 1000, cache-read 400, and output 100
- **THEN** the input rate applies to 600 tokens, the cache-read rate to 400 tokens, and the output rate to 100 tokens

#### Scenario: All input is cache-read

- **WHEN** cache-read tokens equal input tokens
- **THEN** no tokens are charged at the input rate and all input tokens are charged at the cache-read rate

#### Scenario: No cache-read tokens

- **WHEN** cache-read tokens are zero
- **THEN** all input tokens are charged at the input rate

### Requirement: Ceiling rounding to whole micros

The gateway SHALL round the exact cost up to the next whole micro and SHALL round once on the total rather than per category. A computed cost of zero SHALL remain zero. The rounding rule SHALL NOT understate the exact cost.

#### Scenario: Exact whole micro is unchanged

- **WHEN** the exact cost is a whole number of micros
- **THEN** the reported total equals that exact number

#### Scenario: Fractional micro rounds up

- **WHEN** the exact cost lies between two whole micros
- **THEN** the reported total is the next higher whole micro

#### Scenario: Sub-micro cost rounds up

- **WHEN** the exact cost is greater than zero and less than one micro
- **THEN** the reported total is one micro

#### Scenario: Zero cost stays zero

- **WHEN** every contributing rate or token count is zero
- **THEN** the reported total is zero micros and a cost value is still present

### Requirement: Integer-safe computation and bounds

Cost arithmetic SHALL use exact integer values and SHALL produce no cost when the total exceeds `Number.MAX_SAFE_INTEGER`. The gateway SHALL NOT clamp, wrap, truncate, or approximate an unrepresentable total. Token counts and rates SHALL already be safe non-negative integers.

#### Scenario: Safe maximum total is produced

- **WHEN** the exact total equals `Number.MAX_SAFE_INTEGER` micros
- **THEN** that total is produced as a safe integer

#### Scenario: Total above the safe maximum has no cost

- **WHEN** the exact total is greater than `Number.MAX_SAFE_INTEGER` micros
- **THEN** no cost is produced and no clamped or wrapped value is recorded

#### Scenario: Large products keep precision

- **WHEN** a token count and rate produce an intermediate product above the safe integer range but a representable total
- **THEN** the total is computed exactly rather than from a lossy floating-point product

#### Scenario: Invalid numeric input has no cost

- **WHEN** a rate or token count is negative, fractional, or unsafe
- **THEN** no cost is produced

### Requirement: Currency and unit consistency

The cost SHALL use the deployment's single configured currency and the rate unit `micros_per_million_tokens`. The result SHALL report `unit: "micros"` and the same currency. Pricing SHALL fail closed with no cost when the descriptor currency or unit is missing, unsupported, or inconsistent. No currency conversion SHALL occur.

#### Scenario: Consistent descriptor produces a cost

- **WHEN** a descriptor declares a supported currency and the `micros_per_million_tokens` unit
- **THEN** the cost reports the same currency and `unit: "micros"`

#### Scenario: Unsupported currency has no cost

- **WHEN** a descriptor that reaches pricing declares an unsupported or empty currency
- **THEN** no cost is produced

#### Scenario: Unsupported unit has no cost

- **WHEN** a descriptor that reaches pricing declares a unit other than `micros_per_million_tokens`
- **THEN** no cost is produced

#### Scenario: Mixed-currency catalog never reaches pricing

- **WHEN** a catalog mixes currencies or units
- **THEN** catalog construction fails before an HTTP listener is opened

### Requirement: In-memory, bounded, I/O-free pricing

Pricing SHALL be a pure, synchronous, O(1) in-memory computation. It SHALL perform no disk or network write, telemetry delivery, persistence, or queueing, and SHALL introduce no timers, workers, handles, unbounded collections, or dependencies.

#### Scenario: No I/O during pricing

- **WHEN** a generation is priced
- **THEN** no filesystem, network, timer, or telemetry operation occurs

#### Scenario: No retained pricing state

- **WHEN** a request completes, aborts, or fails
- **THEN** no pricing state remains beyond the request lifecycle

#### Scenario: No new dependency

- **WHEN** pricing is built and tested
- **THEN** only existing language and runtime built-ins are used

### Requirement: Pricing response parity

Pricing SHALL NOT change OpenAI-compatible request handling, response fields, SSE frames, status codes, headers, or error envelopes. A computed cost SHALL NOT appear in any response or header.

#### Scenario: Non-streaming response is unchanged

- **WHEN** a successful non-streaming request is priced
- **THEN** its JSON response shape and values are identical to the unpriced behavior

#### Scenario: Streaming frames are unchanged

- **WHEN** a successful streaming request is priced
- **THEN** its SSE frames and their order are identical to the unpriced behavior

#### Scenario: Error responses are unchanged

- **WHEN** a request fails before or after pricing
- **THEN** its status, error envelope, and headers are unchanged

### Requirement: Conservative projected cost for budget reservation

The gateway SHALL compute a projected cost for a selected deployment from the existing request token estimate. Estimated input SHALL be priced at the greater of the input and cache-read rates, estimated output at the output rate, and the exact total SHALL round up once to whole micros. The projection SHALL NOT replace, alter, or delay post-completion pricing.

#### Scenario: Projection bounds a higher cache-read rate

- **WHEN** the cache-read rate exceeds the input rate and estimated input tokens are priced
- **THEN** the projection uses the cache-read rate for all estimated input tokens and is at least the actual cost for any valid usage within the estimate

#### Scenario: Omitted output limit reserves the maximum

- **WHEN** a request omits its output limit
- **THEN** the projection uses 8192 output tokens

#### Scenario: Zero rates project zero

- **WHEN** every applicable rate is zero
- **THEN** the projected cost is zero micros

#### Scenario: Fractional micro rounds up

- **WHEN** the exact projected cost lies between two whole micros
- **THEN** the projection is the next higher whole micro

#### Scenario: Unrepresentable projection fails closed

- **WHEN** the exact projected cost exceeds the safe integer range
- **THEN** no projection is produced and the request is denied rather than under-reserved

#### Scenario: Post-completion pricing is unchanged

- **WHEN** a generation completes and is priced
- **THEN** its cost still uses actual validated usage and the existing pricing formula, not the projection

#### Scenario: Projection is pure and state-free

- **WHEN** a projection is computed
- **THEN** no filesystem, network, timer, worker, queue, telemetry, or retained state is used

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
