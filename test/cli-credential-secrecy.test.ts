import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const cliEncrypt = fileURLToPath(
  new URL("../src/cli/credential-encrypt.ts", import.meta.url),
);
const cliRewrap = fileURLToPath(
  new URL("../src/cli/credential-rewrap.ts", import.meta.url),
);
const cliVerify = fileURLToPath(
  new URL("../src/cli/credential-verify.ts", import.meta.url),
);

async function runCli(
  script: string,
  env: Record<string, string>,
  stdin = "",
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn("bun", [script], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdin.write(stdin);
  child.stdin.end();
  const code = await new Promise<number | null>((resolve) => {
    child.on("exit", (exitCode) => resolve(exitCode));
  });
  return { code, stdout, stderr };
}

test("CLI credential commands do not leak an unreadable file path", async () => {
  const key = (await import("node:crypto"))
    .randomBytes(32)
    .toString("base64url");
  const sentinel = "SENTINEL-PATH-XYZ-987";
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tokentoll-cli-"));
  const file = path.join(dir, `${sentinel}.json`);
  await fs.writeFile(file, "{}", { mode: 0o600 });
  await fs.chmod(file, 0o000);

  const env = {
    PROVIDER_CREDENTIALS_FILE: file,
    PROVIDER_CREDENTIALS_MASTER_KEYS: JSON.stringify({ mk: key }),
    PROVIDER_CREDENTIALS_ACTIVE_MASTER_KEY_ID: "mk",
  };

  try {
    for (const script of [cliEncrypt, cliRewrap, cliVerify]) {
      const result = await runCli(
        script,
        env,
        script === cliEncrypt ? "secret" : "",
      );
      expect(result.stdout).not.toContain(sentinel);
      expect(result.stderr).not.toContain(sentinel);
      expect(result.stdout).not.toContain(file);
      expect(result.stderr).not.toContain(file);
    }
  } finally {
    await fs.chmod(file, 0o600).catch(() => undefined);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
