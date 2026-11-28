# Review: provider-credential-protection

## Scope reviewed

Implementation of all 14 tasks in `tasks.md`, including credential domain and
encryption, deployment references, runtime configuration, startup lifecycle,
offline CLI commands, documentation, deterministic probe adapter, and secrecy
tests.

## Commands run

- `bun run check` — exit 0
  - `bun run format:check` — exit 0
  - `bun run lint` — exit 0
  - `bun run typecheck` — exit 0
  - `bun run test` — exit 0 (646 pass / 0 fail / 2436 expect() calls across 34 files)
- `openspec validate provider-credential-protection --strict` — exit 0 (change is valid)

## Findings

### Requirements (FR-009, SEC-001, SEC-002, SEC-003, ARC-003, NFR-001, NFR-003, NFR-005)

- Deployment-owned `credentialId` reference is implemented and validated at catalog
  construction; plaintext credential fields are rejected by the deployment parser.
- AES-256-GCM envelope with fresh 96-bit IV, 128-bit tag, and AAD binding
  version/ID/key/algorithm is implemented; tamper and metadata-swap tests pass.
- Bounded store (1–256 credentials, 1–4096-byte secrets, 1 MiB file, 1–4 keys,
  64-character IDs, duplicate ID/nonce rejection) is implemented.
- Lazy resolution occurs after deployment selection and before admission; streaming
  resolves before the first SSE frame.
- Runtime failure maps to fixed HTTP 503 `credential_unavailable` without
  invoking the adapter or consuming a permit.
- Offline CLI commands read plaintext from stdin only, write atomically with mode
  `0600`, and emit value-free output.
- Startup validates the store before opening a listener and fails closed with a
  non-zero exit status.

### Security and secrecy

- `ResolvedProviderCredential` exposes plaintext only through `reveal()` and
  renders `[REDACTED]` in JSON, string, and inspection output.
- Errors, startup diagnostics, and CLI output contain only variable names and
  value-free field paths; no plaintext, ciphertext, key, IV, tag, credential ID,
  or file path is emitted. Raw filesystem errors from CLI reads and writes are
  converted to value-free messages.
- Credential file is written with mode `0600` and contains no plaintext at rest.
- Regression test `test/cli-credential-secrecy.test.ts` verifies that an
  unreadable credential file whose path contains a unique sentinel produces no
  sentinel or path in CLI stdout/stderr.

### Concurrency and resource lifecycle

- Credential I/O occurs only at startup and in offline commands; the request path
  performs bounded in-memory decryption once per invocation with no cache.
- No file handles, timers, sockets, or workers are retained for credentials
  during server operation; shutdown requires no credential drain.
- Admission and stream-registration ordering is unchanged; credential resolution
  happens before admission so failures consume no permit.

### Performance

- Per-invocation AES-GCM decryption is bounded by the 4,096-byte secret limit
  and adds no disk or network I/O to the request path. Benchmark objectives
  (5,000 RPS, p95 gateway overhead below 5 ms) remain unverified, as expected
  for this slice.

## Open questions / deviations

- None. Implementation follows the approved proposal, design, specs, and tasks.