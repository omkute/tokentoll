import { pathToFileURL } from "node:url";

import { RuntimeConfigError } from "../config.js";
import {
  ProviderCredentialConfigError,
  decryptProviderCredential,
} from "../domain/provider-credentials.js";
import {
  CredentialCommandError,
  loadCredentialConfigFromEnv,
  readCredentialDocument,
} from "./credential-common.js";

export async function runCredentialVerify(
  argv: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (argv.length > 0) {
    throw new Error("Usage: credential:verify");
  }
  const config = loadCredentialConfigFromEnv(env);
  const existing = await readCredentialDocument(
    config.file,
    config.masterKeyRing,
  );
  if (existing === undefined) {
    throw new CredentialCommandError("Credential file is missing");
  }

  for (const record of existing.credentials) {
    const key = config.masterKeyRing.keys.get(record.keyId);
    if (key === undefined) {
      throw new CredentialCommandError("Credential cannot be decrypted");
    }
    try {
      decryptProviderCredential(record, key);
    } catch {
      throw new CredentialCommandError("Credential cannot be decrypted");
    }
  }

  return existing.credentials.length;
}

function main(): void {
  void (async () => {
    try {
      const count = await runCredentialVerify(process.argv.slice(2));
      process.stdout.write(`verified ${count} credentials\n`);
    } catch (error) {
      const message =
        error instanceof CredentialCommandError ||
        error instanceof ProviderCredentialConfigError ||
        error instanceof RuntimeConfigError
          ? error.message
          : "Credential command failed";
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
    }
  })();
}

const entrypoint = process.argv[1];
if (
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(entrypoint).href
) {
  main();
}
