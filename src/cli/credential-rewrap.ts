import { pathToFileURL } from "node:url";

import {
  PROVIDER_CREDENTIAL_ENVELOPE_VERSION,
  ProviderCredentialConfigError,
  decryptProviderCredential,
  encryptProviderCredential,
  parseProviderCredentialDocument,
  serializeProviderCredentialDocument,
  type ProviderCredentialRecord,
} from "../domain/provider-credentials.js";
import { RuntimeConfigError } from "../config.js";
import { writeJsonFileAtomic } from "../domain/json-file-storage.js";
import {
  CredentialCommandError,
  loadCredentialConfigFromEnv,
  readCredentialDocument,
} from "./credential-common.js";

export async function runCredentialRewrap(
  argv: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (argv.length > 0) {
    throw new Error("Usage: credential:rewrap");
  }
  const config = loadCredentialConfigFromEnv(env);
  const existing = await readCredentialDocument(
    config.file,
    config.masterKeyRing,
  );
  if (existing === undefined) {
    throw new CredentialCommandError("Credential file is missing");
  }

  const activeKey = config.masterKeyRing.keys.get(
    config.masterKeyRing.activeKeyId,
  );
  if (activeKey === undefined) {
    throw new Error("Active master key is unavailable");
  }

  const records: ProviderCredentialRecord[] = [];
  for (const record of existing.credentials) {
    const key = config.masterKeyRing.keys.get(record.keyId);
    if (key === undefined) {
      throw new CredentialCommandError("Credential cannot be decrypted");
    }
    let secret: string;
    try {
      secret = decryptProviderCredential(record, key);
    } catch {
      throw new CredentialCommandError("Credential cannot be decrypted");
    }
    const newRecord = encryptProviderCredential({
      credentialId: record.id,
      keyId: config.masterKeyRing.activeKeyId,
      key: activeKey,
      secret,
    });
    records.push(newRecord);
  }

  const document = {
    version: PROVIDER_CREDENTIAL_ENVELOPE_VERSION,
    credentials: records,
  };

  parseProviderCredentialDocument(document, config.masterKeyRing, {
    allowEmpty: false,
  });

  try {
    await writeJsonFileAtomic(
      config.file,
      serializeProviderCredentialDocument(document),
    );
  } catch {
    throw new CredentialCommandError("Credential file could not be written");
  }

  return records.length;
}

function main(): void {
  void (async () => {
    try {
      const count = await runCredentialRewrap(process.argv.slice(2));
      process.stdout.write(`rewrapped ${count} credentials\n`);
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
