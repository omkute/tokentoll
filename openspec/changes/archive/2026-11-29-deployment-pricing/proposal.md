# Proposal

## Why

M7 token accounting now attributes validated provider usage to the trusted tenant, key, and selected deployment, but it records no cost. FR-011 requires accounting for input, output, and cache tokens using configured prices, and the M7 acceptance criterion requires price fixtures to pass. The deployment descriptor already carries validated `TokenPrices`, so the smallest real pricing slice is to compute an integer cost for completed, attributed usage without budgets, telemetry delivery, persistence, or response changes.

## What Changes

- Add a `deployment-pricing` capability that computes a configured cost for a completed generation from its validated normalized usage and the selected deployment's validated `TokenPrices`.
- Use only the deployment descriptor's `currency`, `unit: "micros_per_million_tokens"`, `input`, `output`, and `cacheRead` fields. No provider-specific pricing fields, rate tables, currency conversion, or network lookups.
- Charge non-cached input at the input rate, cache-read input at the cache-read rate, and output at the output rate, so cached input is not charged twice.
- Compute in exact integer arithmetic with a bounded intermediate, round up once to whole micros, and produce no cost when the result cannot be represented as a safe integer. Never clamp, wrap, or approximate.
- Extend the frozen `TokenAccountingRecord` with one optional frozen `cost` value containing `currency`, `unit: "micros"`, and `totalMicros`. The token-accounting spec's closed record shape is extended by an explicit spec delta.
- Create a cost only when the record has validated usage. Unknown usage, malformed usage, missing prices, inconsistent prices, or an unrepresentable total produce no cost; zero is never substituted for unknown and no estimate is used.
- Reuse catalog currency/unit consistency validation and re-check the descriptor at the pricing boundary. Pricing fails closed on any inconsistent descriptor that reaches it.
- Keep pricing pure, in-memory, O(1), and synchronous: no disk or network write, telemetry delivery, persistence, queue, timer, worker, handle, unbounded collection, or new dependency. Node 22 production and Bun test parity.
- Preserve OpenAI-compatible response fields, SSE frames, status codes, headers, and existing usage values.
- Add a task to propose ADR-0013 recording configured-price post-completion cost, cache-read billing, ceiling rounding, and safe-integer bounds. ADR-0011 remains reserved for resilience; ADR-0012 is not reused.
- Exclude budgets, quotas, enforcement, token-accounting changes beyond the optional cost field, telemetry/audit delivery, Redis/rate limiting/cache, guardrails, live providers, routing/resilience changes, and performance optimization.

## Capabilities

### New Capabilities

- `deployment-pricing`: configured post-completion cost calculation from validated token usage and the selected deployment's prices, including formula, rounding, bounds, and failure behavior.

### Modified Capabilities

- `token-accounting`: allow exactly one optional frozen computed-cost value on an accounting record, present only when validated usage produced a cost.
- `model-deployments`: state that validated deployment prices are the sole pricing source and that pricing performs no provider-specific or network lookup.
- `deployment-eligibility`: state that pricing uses the deployment that produced the completed generation and does not re-run eligibility or selection.
- `openai-chat-completions`: attach the computed cost to the existing accounting record for non-streaming and streaming completions without changing the response.

## Impact

- Code: a new `src/domain/deployment-pricing.ts`; `src/domain/token-accounting.ts`; the non-streaming and streaming accounting call sites in `src/http/chat-completions.ts`; focused tests.
- API: no request or response shape, SSE frame, status code, or header changes. Cost is in-memory and never serialized.
- Dependencies: none; language built-ins only.
- Requirements: FR-011, FR-007, FR-009, ARC-002, ARC-003, NFR-001, NFR-002, NFR-003, NFR-005, SEC-001, SEC-003, TEST-001, TEST-002, PROC-001, PROC-002. Budgets, quotas, telemetry delivery, Redis, guardrails, live providers, and performance optimization remain excluded.
