import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { ResolvedProviderCredential } from "../src/domain/provider-credentials.js";
import { writeJsonFileAtomic } from "../src/domain/json-file-storage.js";

test("resolved credential handle redacts in JSON, string, and inspection", () => {
  const handle = new ResolvedProviderCredential("UNIQUE-PLAINTEXT-SENTINEL");
  expect(JSON.stringify(handle)).toBe('"[REDACTED]"');
  expect(String(handle)).toBe("[REDACTED]");
  expect(handle.toString()).toBe("[REDACTED]");
  expect(handle.reveal()).toBe("UNIQUE-PLAINTEXT-SENTINEL");
});

test("atomic credential file has mode 0600", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-mode-"));
  const file = path.join(dir, "credentials.json");
  await writeJsonFileAtomic(file, "{}\n");
  const stat = await fs.stat(file);
  expect(stat.mode & 0o777).toBe(0o600);
  await fs.rm(dir, { recursive: true, force: true });
});
