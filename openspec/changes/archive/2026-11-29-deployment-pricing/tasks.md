## Tasks

### 1. Domain pricing calculation

- [x] 1.1 Add `src/domain/deployment-pricing.ts` with a frozen `TokenCost` value (`currency`, `unit: "micros"`, `totalMicros`) and a pure `calculateTokenCost(prices, usage)`; verify with exact fixtures where non-cached input, cache-read input, and output each contribute, covering the **Configured cost for completed usage** and **Rate source and cache-read billing** requirements.
- [x] 1.2 Implement one ceiling rounding step on the total and return a present zero for zero rates or zero tokens; verify exact-whole, fractional, sub-micro, and zero boundaries from the **Ceiling rounding to whole micros** requirement.
- [x] 1.3 Implement exact integer products and a `Number.MAX_SAFE_INTEGER` result bound; verify the safe maximum is produced, a total above it produces no cost, and a large intermediate product keeps precision, covering the **Integer-safe computation and bounds** requirement.
- [x] 1.4 Make pricing fail closed on unsupported currency or unit, negative, fractional, or unsafe rates, and malformed or cache-inconsistent usage; verify no cost is produced and no zero or estimate is substituted, covering the **Currency and unit consistency** requirement.

### 2. Accounting record and endpoint wiring

- [x] 2.1 Extend `TokenAccountingRecord` and `createTokenAccountingRecord` with one optional frozen `cost` value; verify the record and nested cost are immutable, absent cost stays absent, and a computed zero remains present, covering the **Optional computed cost on accounting records** requirement.
- [x] 2.2 In the non-streaming chat path, compute the cost from the winning deployment's prices and validated response usage before creating the record; verify the record carries the cost and the response is unchanged, covering the **Priced accounting attribution** requirement.
- [x] 2.3 In the streaming chat path, compute the cost only when a validated usage event exists; verify a completed stream without usage records no cost and a stream with usage records the same cost as the equivalent non-streaming fixture.
- [x] 2.4 Add tests proving retry and fallback winners are priced and the initial selection is not priced after fallback, covering the **Pricing follows the completed selection** requirement.
- [x] 2.5 Add tests proving cost scope derives from the trusted tenant context and selected deployment, and that client-supplied tenant, deployment, currency, or rate values cannot alter the cost.

### 3. Plane separation and response parity

- [x] 3.1 Add tests proving pricing performs no filesystem, network, timer, worker, queue, telemetry, or global-collection operation and introduces no new dependency, covering the **In-memory, bounded, I/O-free pricing** requirement.
- [x] 3.2 Add tests proving non-streaming response bytes, streaming SSE frames and order, status codes, headers, and error envelopes are unchanged and contain no cost or currency, covering the **Pricing response parity** requirement and the **Cost stays off the wire** scenario.
- [x] 3.3 Verify the production Node 22 build and Bun test run use the same pricing behavior, including `BigInt` arithmetic, with no runtime-specific branch.

### 4. Verification and rollback

- [x] 4.1 Run `bun run check` and record the exact command, exit status, and test counts; investigate any formatting, lint, type, build, or test failure before proceeding.
- [x] 4.2 Run `openspec validate deployment-pricing --strict` and record the exact command and exit status.
- [x] 4.3 Confirm rollback is a code revert with no persisted state, schema, configuration, or API contract change, and record that no migration step is required.

### 5. Architecture decision

- [x] 5.1 Add a task to draft proposed ADR-0013 recording configured-price post-completion cost, cache-read billing, ceiling rounding, safe-integer bounds, and the exclusion of budgets and delivery; do not create or reuse ADR-0011 or ADR-0012, and link ADR-0013 under proposed decisions only after approval.
