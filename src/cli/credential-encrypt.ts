import { pathToFileURL } from "node:url";

import { RuntimeConfigError } from "../config.js";
import {
  ProviderCredentialConfigError,
  encryptProviderCredential,
  MAX_PROVIDER_CREDENTIALS,
  MAX_PROVIDER_CREDENTIAL_SECRET_BYTES,
  PROVIDER_CREDENTIAL_ENVELOPE_VERSION,
  parseProviderCredentialDocument,
  serializeProviderCredentialDocument,
  validateProviderCredentialSecret,
  type ProviderCredentialRecord,
} from "../domain/provider-credentials.js";
import { writeJsonFileAtomic } from "../domain/json-file-storage.js";
import {
  CredentialCommandError,
  loadCredentialConfigFromEnv,
  parseCredentialIdArgs,
  readCredentialDocument,
  readStdinSecret,
} from "./credential-common.js";

export async function runCredentialEncrypt(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> {
  const credentialId = parseCredentialIdArgs(argv);
  const config = loadCredentialConfigFromEnv(env);
  const secret = await readStdinSecret(MAX_PROVIDER_CREDENTIAL_SECRET_BYTES);

  try {
    validateProviderCredentialSecret(secret);
  } catch {
    throw new CredentialCommandError("Invalid credential secret");
  }

  const existing = await readCredentialDocument(
    config.file,
    config.masterKeyRing,
    true,
  );

  const records: ProviderCredentialRecord[] = [
    ...(existing?.credentials ?? []),
  ];

  const existingIndex = records.findIndex(
    (record) => record.id === credentialId,
  );
  const isNew = existingIndex === -1;
  if (isNew && records.length >= MAX_PROVIDER_CREDENTIALS) {
    throw new CredentialCommandError("Credential store is full");
  }

  const newRecord = encryptProviderCredential({
    credentialId,
    keyId: config.masterKeyRing.activeKeyId,
    key: config.masterKeyRing.keys.get(
      config.masterKeyRing.activeKeyId,
    ) as Buffer,
    secret,
  });

  if (existingIndex === -1) {
    records.push(newRecord);
  } else {
    records[existingIndex] = newRecord;
  }

  const document = {
    version: PROVIDER_CREDENTIAL_ENVELOPE_VERSION,
    credentials: records,
  };

  parseProviderCredentialDocument(document, config.masterKeyRing, {
    allowEmpty: true,
  });

  try {
    await writeJsonFileAtomic(
      config.file,
      serializeProviderCredentialDocument(document),
    );
  } catch {
    throw new CredentialCommandError("Credential file could not be written");
  }

  return credentialId;
}

function main(): void {
  void (async () => {
    try {
      const credentialId = await runCredentialEncrypt(process.argv.slice(2));
      process.stdout.write(`${credentialId}\n`);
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
