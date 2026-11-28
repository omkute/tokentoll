import { pathToFileURL } from "node:url";

import {
  generateVirtualKey,
  type GeneratedVirtualKey,
  type TenantVirtualKey,
} from "../domain/tenant-identity.js";

const ROLE_ID_PATTERN = /^[a-z0-9-]{1,32}$/;

export function parseKeyGenerateRoles(
  argv: readonly string[],
): readonly string[] {
  const roles: string[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index] ?? "";
    let role: string | undefined;

    if (arg === "--role") {
      role = argv[index + 1];
      index++;
    } else if (arg.startsWith("--role=")) {
      role = arg.slice("--role=".length);
    } else {
      throw new Error(
        "Usage: bun run key:generate -- --role <role-id> [--role <role-id>]",
      );
    }

    if (role === undefined || !ROLE_ID_PATTERN.test(role) || seen.has(role)) {
      throw new Error(
        "Usage: bun run key:generate -- --role <role-id> [--role <role-id>]",
      );
    }

    seen.add(role);
    roles.push(role);
  }

  if (roles.length === 0) {
    throw new Error(
      "Usage: bun run key:generate -- --role <role-id> [--role <role-id>]",
    );
  }

  return Object.freeze(roles);
}

export function buildGeneratedKeyRecord(
  generated: GeneratedVirtualKey,
  roles: readonly string[],
): TenantVirtualKey {
  return Object.freeze({
    id: generated.keyId,
    hash: generated.hash,
    enabled: true,
    roles: Object.freeze([...roles]),
  });
}

export function formatKeyGenerateOutput(
  generated: GeneratedVirtualKey,
  roles: readonly string[],
): string {
  const record = buildGeneratedKeyRecord(generated, roles);
  return [
    "Virtual key (shown once):",
    generated.key,
    "",
    JSON.stringify(record, null, 2),
    "",
    "Add the key entry to a tenant's `keys` array in TENANT_KEYS.",
    "",
  ].join("\n");
}

function main(): void {
  try {
    const roles = parseKeyGenerateRoles(process.argv.slice(2));
    const generated = generateVirtualKey();
    process.stdout.write(formatKeyGenerateOutput(generated, roles));
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : "Invalid arguments"}\n`,
    );
    process.exitCode = 1;
  }
}

const entrypoint = process.argv[1];
if (
  entrypoint !== undefined &&
  import.meta.url === pathToFileURL(entrypoint).href
) {
  main();
}
