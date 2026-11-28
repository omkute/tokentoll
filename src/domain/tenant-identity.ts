import {
  createHash,
  randomBytes as secureRandomBytes,
  timingSafeEqual,
} from "node:crypto";

import { DomainValidationError } from "./validation.js";

export const TENANT_KEYS_VARIABLE = "TENANT_KEYS";
export const PERMISSION_CHAT_COMPLETIONS_CREATE =
  "chat.completions.create" as const;
export const PERMISSION_CATALOG = Object.freeze([
  PERMISSION_CHAT_COMPLETIONS_CREATE,
] as const);

export type Permission = (typeof PERMISSION_CATALOG)[number];
export type AuthorizationReason =
  | "allowed"
  | "permission_not_granted"
  | "role_disabled"
  | "role_not_found"
  | "tenant_mismatch";

export interface AuthorizationDecision {
  readonly allowed: boolean;
  readonly reason: AuthorizationReason;
}

export interface TenantRole {
  readonly id: string;
  readonly enabled: boolean;
  readonly permissions: readonly Permission[];
}

const TENANT_DOCUMENT_KEYS = new Set(["tenants"]);
const TENANT_KEYS = new Set(["id", "name", "enabled", "roles", "keys"]);
const ROLE_KEYS = new Set(["id", "enabled", "permissions"]);
const KEY_KEYS = new Set(["id", "hash", "enabled", "roles"]);
const KEY_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const ROLE_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const KEY_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const KEY_HASH_PATTERN = /^[0-9a-f]{64}$/;
const AUTHORIZATION_PATTERN = /^Bearer ([A-Za-z0-9_-]+)$/i;
const DUMMY_HASH = "0".repeat(64);
const KNOWN_PERMISSIONS = new Set<string>(PERMISSION_CATALOG);

export interface TenantVirtualKey {
  readonly id: string;
  readonly hash: string;
  readonly enabled: boolean;
  readonly roles: readonly string[];
}

export interface TenantRecord {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly roles: readonly TenantRole[];
  readonly keys: readonly TenantVirtualKey[];
}

export interface TenantContext {
  readonly tenantId: string;
  readonly keyId: string;
}

export interface TenantRegistry {
  readonly tenants: readonly TenantRecord[];
  authenticate(authorization: string | undefined): TenantContext | undefined;
  authorize(
    context: TenantContext,
    permission: Permission,
  ): AuthorizationDecision;
}

export interface GeneratedVirtualKey {
  readonly key: string;
  readonly keyId: string;
  readonly hash: string;
}

interface ResolvedKey {
  readonly tenantId: string;
  readonly keyId: string;
  readonly hash: string;
  readonly enabled: boolean;
  readonly tenantEnabled: boolean;
  readonly roleIds: readonly string[];
}

export class TenantRegistryConfigError extends Error {
  readonly invalidPaths: readonly string[];

  constructor(invalidPaths: readonly string[] = []) {
    const detail =
      invalidPaths.length === 0 ? "" : ` (${invalidPaths.join(", ")})`;
    super(`Invalid runtime configuration: ${TENANT_KEYS_VARIABLE}${detail}`);
    this.name = "TenantRegistryConfigError";
    this.invalidPaths = Object.freeze([...invalidPaths]);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  invalidPaths: string[],
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalidPaths.push(`${path}.${key}`);
  }
}

export function hashVirtualKeySecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function verifyVirtualKeySecret(
  secret: string,
  expectedHash: string,
): boolean {
  const actual = Buffer.from(hashVirtualKeySecret(secret), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function isCanonicalSecret(secret: string): boolean {
  if (!KEY_SECRET_PATTERN.test(secret)) return false;
  const decoded = Buffer.from(secret, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === secret;
}

export function parseVirtualKey(
  value: string,
): { readonly keyId: string; readonly secret: string } | undefined {
  if (!value.startsWith("tt_")) return undefined;

  const rest = value.slice(3);
  const separator = rest.indexOf("_");
  if (separator <= 0) return undefined;

  const keyId = rest.slice(0, separator);
  const secret = rest.slice(separator + 1);
  if (!KEY_ID_PATTERN.test(keyId) || !isCanonicalSecret(secret)) {
    return undefined;
  }

  return { keyId, secret };
}

function parseAuthorization(
  authorization: string | undefined,
): string | undefined {
  if (authorization === undefined) return undefined;
  const match = AUTHORIZATION_PATTERN.exec(authorization);
  return match?.[1];
}

function authenticate(
  keys: ReadonlyMap<string, ResolvedKey>,
  authorization: string | undefined,
): TenantContext | undefined {
  const credential = parseAuthorization(authorization);
  const parsed =
    credential === undefined ? undefined : parseVirtualKey(credential);
  const key = parsed === undefined ? undefined : keys.get(parsed.keyId);

  // Hash even for an unknown key id so a failed lookup does not skip the
  // comparison work. The key id is public; this is defense in depth.
  const digest =
    parsed === undefined
      ? Buffer.from(DUMMY_HASH, "hex")
      : Buffer.from(hashVirtualKeySecret(parsed.secret), "hex");
  const expected = Buffer.from(key?.hash ?? DUMMY_HASH, "hex");
  const matches =
    digest.length === expected.length && timingSafeEqual(digest, expected);

  if (!matches || key === undefined || !key.enabled || !key.tenantEnabled) {
    return undefined;
  }

  return Object.freeze({ tenantId: key.tenantId, keyId: key.keyId });
}

const DECISION_ALLOWED: AuthorizationDecision = Object.freeze({
  allowed: true,
  reason: "allowed",
});
const DECISION_PERMISSION_NOT_GRANTED: AuthorizationDecision = Object.freeze({
  allowed: false,
  reason: "permission_not_granted",
});
const DECISION_ROLE_DISABLED: AuthorizationDecision = Object.freeze({
  allowed: false,
  reason: "role_disabled",
});
const DECISION_ROLE_NOT_FOUND: AuthorizationDecision = Object.freeze({
  allowed: false,
  reason: "role_not_found",
});
const DECISION_TENANT_MISMATCH: AuthorizationDecision = Object.freeze({
  allowed: false,
  reason: "tenant_mismatch",
});

export function evaluatePermission(
  roles: ReadonlyMap<string, TenantRole>,
  assignedRoleIds: readonly string[],
  permission: Permission,
): AuthorizationDecision {
  let sawDisabledGrant = false;
  let sawMissingRole = false;

  for (const roleId of assignedRoleIds) {
    const role = roles.get(roleId);
    if (role === undefined) {
      sawMissingRole = true;
      continue;
    }
    if (!role.permissions.includes(permission)) continue;
    if (role.enabled) return DECISION_ALLOWED;
    sawDisabledGrant = true;
  }

  if (sawDisabledGrant) return DECISION_ROLE_DISABLED;
  if (sawMissingRole) return DECISION_ROLE_NOT_FOUND;
  return DECISION_PERMISSION_NOT_GRANTED;
}

function authorize(
  keys: ReadonlyMap<string, ResolvedKey>,
  rolesByTenant: ReadonlyMap<string, ReadonlyMap<string, TenantRole>>,
  context: TenantContext,
  permission: Permission,
): AuthorizationDecision {
  const key = keys.get(context.keyId);
  const tenantRoles = rolesByTenant.get(context.tenantId);
  if (
    key === undefined ||
    tenantRoles === undefined ||
    key.tenantId !== context.tenantId
  ) {
    return DECISION_TENANT_MISMATCH;
  }

  return evaluatePermission(tenantRoles, key.roleIds, permission);
}

export function createTenantRegistry(input: unknown): TenantRegistry {
  if (!isRecord(input)) {
    throw new DomainValidationError(["registry"]);
  }

  const invalidPaths: string[] = [];
  rejectUnknownKeys(input, TENANT_DOCUMENT_KEYS, "registry", invalidPaths);
  if (!Array.isArray(input.tenants) || input.tenants.length === 0) {
    invalidPaths.push("registry.tenants");
  }
  if (invalidPaths.length > 0) {
    throw new DomainValidationError(invalidPaths);
  }

  const tenantIds = new Set<string>();
  const keyIds = new Set<string>();
  const keyHashes = new Set<string>();
  const tenants: TenantRecord[] = [];
  const resolvedKeys = new Map<string, ResolvedKey>();
  const rolesByTenant = new Map<string, ReadonlyMap<string, TenantRole>>();

  (input.tenants as readonly unknown[]).forEach((candidate, tenantIndex) => {
    const tenantPath = `registry.tenants[${tenantIndex}]`;
    if (!isRecord(candidate)) {
      throw new DomainValidationError([tenantPath]);
    }

    const tenantInvalidPaths: string[] = [];
    rejectUnknownKeys(candidate, TENANT_KEYS, tenantPath, tenantInvalidPaths);
    if (!isNonBlankString(candidate.id)) {
      tenantInvalidPaths.push(`${tenantPath}.id`);
    }
    if (!isNonBlankString(candidate.name)) {
      tenantInvalidPaths.push(`${tenantPath}.name`);
    }
    if (typeof candidate.enabled !== "boolean") {
      tenantInvalidPaths.push(`${tenantPath}.enabled`);
    }
    if (!Array.isArray(candidate.roles) || candidate.roles.length === 0) {
      tenantInvalidPaths.push(`${tenantPath}.roles`);
    }
    if (!Array.isArray(candidate.keys) || candidate.keys.length === 0) {
      tenantInvalidPaths.push(`${tenantPath}.keys`);
    }
    if (tenantInvalidPaths.length > 0) {
      throw new DomainValidationError(tenantInvalidPaths);
    }

    const tenantId = candidate.id as string;
    if (tenantIds.has(tenantId)) {
      throw new DomainValidationError([`${tenantPath}.id`]);
    }
    tenantIds.add(tenantId);

    const tenantRoles = new Map<string, TenantRole>();
    const roles: TenantRole[] = [];
    (candidate.roles as readonly unknown[]).forEach(
      (roleCandidate, roleIndex) => {
        const rolePath = `${tenantPath}.roles[${roleIndex}]`;
        if (!isRecord(roleCandidate)) {
          throw new DomainValidationError([rolePath]);
        }

        const roleInvalidPaths: string[] = [];
        rejectUnknownKeys(roleCandidate, ROLE_KEYS, rolePath, roleInvalidPaths);
        if (
          typeof roleCandidate.id !== "string" ||
          !ROLE_ID_PATTERN.test(roleCandidate.id)
        ) {
          roleInvalidPaths.push(`${rolePath}.id`);
        }
        if (typeof roleCandidate.enabled !== "boolean") {
          roleInvalidPaths.push(`${rolePath}.enabled`);
        }
        if (
          !Array.isArray(roleCandidate.permissions) ||
          roleCandidate.permissions.length === 0
        ) {
          roleInvalidPaths.push(`${rolePath}.permissions`);
        }
        if (roleInvalidPaths.length > 0) {
          throw new DomainValidationError(roleInvalidPaths);
        }

        const roleId = roleCandidate.id as string;
        if (tenantRoles.has(roleId)) {
          throw new DomainValidationError([`${rolePath}.id`]);
        }

        const permissions: Permission[] = [];
        const seenPermissions = new Set<string>();
        (roleCandidate.permissions as readonly unknown[]).forEach(
          (permissionCandidate, permissionIndex) => {
            const permissionPath = `${rolePath}.permissions[${permissionIndex}]`;
            if (
              typeof permissionCandidate !== "string" ||
              !KNOWN_PERMISSIONS.has(permissionCandidate) ||
              seenPermissions.has(permissionCandidate)
            ) {
              throw new DomainValidationError([permissionPath]);
            }
            seenPermissions.add(permissionCandidate);
            permissions.push(permissionCandidate as Permission);
          },
        );

        const role: TenantRole = Object.freeze({
          id: roleId,
          enabled: roleCandidate.enabled as boolean,
          permissions: Object.freeze(permissions),
        });
        tenantRoles.set(roleId, role);
        roles.push(role);
      },
    );
    rolesByTenant.set(tenantId, tenantRoles);

    const keys: TenantVirtualKey[] = [];
    (candidate.keys as readonly unknown[]).forEach((keyCandidate, keyIndex) => {
      const keyPath = `${tenantPath}.keys[${keyIndex}]`;
      if (!isRecord(keyCandidate)) {
        throw new DomainValidationError([keyPath]);
      }

      const keyInvalidPaths: string[] = [];
      rejectUnknownKeys(keyCandidate, KEY_KEYS, keyPath, keyInvalidPaths);
      if (
        typeof keyCandidate.id !== "string" ||
        !KEY_ID_PATTERN.test(keyCandidate.id)
      ) {
        keyInvalidPaths.push(`${keyPath}.id`);
      }
      if (
        typeof keyCandidate.hash !== "string" ||
        !KEY_HASH_PATTERN.test(keyCandidate.hash)
      ) {
        keyInvalidPaths.push(`${keyPath}.hash`);
      }
      if (typeof keyCandidate.enabled !== "boolean") {
        keyInvalidPaths.push(`${keyPath}.enabled`);
      }
      if (
        !Array.isArray(keyCandidate.roles) ||
        keyCandidate.roles.length === 0
      ) {
        keyInvalidPaths.push(`${keyPath}.roles`);
      }
      if (keyInvalidPaths.length > 0) {
        throw new DomainValidationError(keyInvalidPaths);
      }

      const keyId = keyCandidate.id as string;
      const hash = keyCandidate.hash as string;
      if (keyIds.has(keyId)) {
        throw new DomainValidationError([`${keyPath}.id`]);
      }
      if (keyHashes.has(hash)) {
        throw new DomainValidationError([`${keyPath}.hash`]);
      }
      keyIds.add(keyId);
      keyHashes.add(hash);

      const assignedRoles: string[] = [];
      const seenRoles = new Set<string>();
      (keyCandidate.roles as readonly unknown[]).forEach(
        (assignedRoleCandidate, assignedRoleIndex) => {
          const assignedRolePath = `${keyPath}.roles[${assignedRoleIndex}]`;
          if (
            typeof assignedRoleCandidate !== "string" ||
            !tenantRoles.has(assignedRoleCandidate) ||
            seenRoles.has(assignedRoleCandidate)
          ) {
            throw new DomainValidationError([assignedRolePath]);
          }
          seenRoles.add(assignedRoleCandidate);
          assignedRoles.push(assignedRoleCandidate);
        },
      );

      const key = Object.freeze({
        id: keyId,
        hash,
        enabled: keyCandidate.enabled as boolean,
        roles: Object.freeze(assignedRoles),
      });
      keys.push(key);
      resolvedKeys.set(keyId, {
        tenantId,
        keyId,
        hash,
        enabled: key.enabled,
        tenantEnabled: candidate.enabled as boolean,
        roleIds: key.roles,
      });
    });

    tenants.push(
      Object.freeze({
        id: tenantId,
        name: candidate.name as string,
        enabled: candidate.enabled as boolean,
        roles: Object.freeze(roles),
        keys: Object.freeze(keys),
      }),
    );
  });

  return Object.freeze({
    tenants: Object.freeze(tenants),
    authenticate: (authorization: string | undefined) =>
      authenticate(resolvedKeys, authorization),
    authorize: (context: TenantContext, permission: Permission) =>
      authorize(resolvedKeys, rolesByTenant, context, permission),
  });
}

export function loadTenantRegistry(raw: string | undefined): TenantRegistry {
  if (raw === undefined || raw.trim().length === 0) {
    throw new TenantRegistryConfigError();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TenantRegistryConfigError(["json"]);
  }

  try {
    return createTenantRegistry(parsed);
  } catch (error) {
    if (error instanceof DomainValidationError) {
      throw new TenantRegistryConfigError(error.invalidPaths);
    }
    throw error;
  }
}

export function generateVirtualKey(
  randomBytes: (size: number) => Buffer = secureRandomBytes,
): GeneratedVirtualKey {
  const keyId = `key-${randomBytes(8).toString("hex")}`;
  const secret = randomBytes(32).toString("base64url");
  return Object.freeze({
    key: `tt_${keyId}_${secret}`,
    keyId,
    hash: hashVirtualKeySecret(secret),
  });
}
