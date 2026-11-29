import {
  createHash,
  randomBytes as secureRandomBytes,
  timingSafeEqual,
} from "node:crypto";
import * as fs from "node:fs/promises";

import { writeJsonFileAtomic } from "./json-file-storage.js";
import { isSupportedCurrency } from "./model-deployment.js";
import { DomainValidationError } from "./validation.js";

export const TENANT_KEYS_VARIABLE = "TENANT_KEYS";
export const TENANT_KEYS_FILE_VARIABLE = "TENANT_KEYS_FILE";
export const PERMISSION_CHAT_COMPLETIONS_CREATE =
  "chat.completions.create" as const;
export const PERMISSION_KEYS_MANAGE = "keys.manage" as const;
export const PERMISSION_TEAMS_MANAGE = "teams.manage" as const;
export const PERMISSION_CATALOG = Object.freeze([
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  PERMISSION_KEYS_MANAGE,
  PERMISSION_TEAMS_MANAGE,
] as const);
export const MAX_KEYS_PER_TENANT = 256;
export const MAX_ROLES_PER_KEY = 16;
export const MAX_TEAMS_PER_TENANT = 64;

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
const TENANT_KEYS = new Set([
  "id",
  "name",
  "enabled",
  "roles",
  "keys",
  "teams",
  "budget",
]);
const ROLE_KEYS = new Set(["id", "enabled", "permissions"]);
const BUDGET_KEYS = new Set(["currency", "limitMicros"]);
const KEY_KEYS = new Set(["id", "hash", "enabled", "roles", "teamId"]);
const TEAM_KEYS = new Set(["id", "name", "enabled"]);
const KEY_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const ROLE_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const TEAM_ID_PATTERN = /^[a-z0-9-]{1,32}$/;
const KEY_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const KEY_HASH_PATTERN = /^[0-9a-f]{64}$/;
const AUTHORIZATION_PATTERN = /^Bearer ([A-Za-z0-9_-]+)$/i;
const DUMMY_HASH = "0".repeat(64);
const KNOWN_PERMISSIONS = new Set<string>(PERMISSION_CATALOG);

export interface TenantTeam {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
}

export interface TenantVirtualKey {
  readonly id: string;
  readonly hash: string;
  readonly enabled: boolean;
  readonly roles: readonly string[];
  readonly teamId?: string;
}

export interface TenantBudget {
  readonly currency: string;
  readonly limitMicros: number;
}

export interface TenantRecord {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly roles: readonly TenantRole[];
  readonly keys: readonly TenantVirtualKey[];
  readonly teams?: readonly TenantTeam[];
  readonly budget?: TenantBudget;
}

export interface TenantContext {
  readonly tenantId: string;
  readonly keyId: string;
  readonly teamId?: string;
}

export type KeyLifecycleErrorCode =
  | "invalid_request"
  | "key_not_found"
  | "key_conflict"
  | "key_revoked"
  | "key_limit_exceeded"
  | "key_lifecycle_unavailable"
  | "team_not_found"
  | "team_conflict"
  | "team_not_empty"
  | "team_limit_exceeded"
  | "team_lifecycle_unavailable"
  | "gateway_busy"
  | "internal_error";

export class KeyLifecycleError extends Error {
  readonly code: KeyLifecycleErrorCode;

  constructor(code: KeyLifecycleErrorCode) {
    super(`Key lifecycle error: ${code}`);
    this.name = "KeyLifecycleError";
    this.code = code;
  }
}

export interface CreateVirtualKeyInput {
  readonly tenantId: string;
  readonly roles: readonly string[];
  readonly id?: string;
  readonly teamId?: string | null;
}

export interface CreatedVirtualKey {
  readonly id: string;
  readonly key: string;
  readonly enabled: true;
  readonly roles: readonly string[];
}

export interface RotateVirtualKeyInput {
  readonly tenantId: string;
  readonly keyId: string;
}

export interface RotatedVirtualKey {
  readonly id: string;
  readonly key: string;
  readonly enabled: true;
  readonly roles: readonly string[];
}

export interface RevokeVirtualKeyInput {
  readonly tenantId: string;
  readonly keyId: string;
}

export interface RevokedVirtualKey {
  readonly id: string;
  readonly enabled: false;
  readonly roles: readonly string[];
}

export interface CreateTeamInput {
  readonly tenantId: string;
  readonly name: string;
  readonly id?: string;
}

export interface CreatedTeam {
  readonly id: string;
  readonly name: string;
  readonly enabled: true;
}

export interface UpdateTeamInput {
  readonly tenantId: string;
  readonly teamId: string;
  readonly name: string;
}

export interface UpdatedTeam {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
}

export interface DeleteTeamInput {
  readonly tenantId: string;
  readonly teamId: string;
}

export interface AssignKeyTeamInput {
  readonly tenantId: string;
  readonly keyId: string;
  readonly teamId: string | null;
}

export interface CreateTenantRegistryOptions {
  readonly persist?: (tenants: readonly TenantRecord[]) => Promise<void>;
  readonly randomBytes?: (size: number) => Buffer;
}

export interface TenantRegistry {
  readonly tenants: readonly TenantRecord[];
  readonly durable: boolean;
  authenticate(authorization: string | undefined): TenantContext | undefined;
  authorize(
    context: TenantContext,
    permission: Permission,
  ): AuthorizationDecision;
  createKey(input: CreateVirtualKeyInput): Promise<CreatedVirtualKey>;
  rotateKey(input: RotateVirtualKeyInput): Promise<RotatedVirtualKey>;
  revokeKey(input: RevokeVirtualKeyInput): Promise<RevokedVirtualKey>;
  createTeam(input: CreateTeamInput): Promise<CreatedTeam>;
  updateTeam(input: UpdateTeamInput): Promise<UpdatedTeam>;
  deleteTeam(input: DeleteTeamInput): Promise<void>;
  assignKeyTeam(input: AssignKeyTeamInput): Promise<{
    readonly id: string;
    readonly teamId: string | null;
  }>;
  close(): Promise<void>;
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
  readonly teamId?: string;
}

export type TenantRegistrySourceVariable =
  typeof TENANT_KEYS_VARIABLE | typeof TENANT_KEYS_FILE_VARIABLE;

export class TenantRegistryConfigError extends Error {
  readonly invalidPaths: readonly string[];
  readonly variable: TenantRegistrySourceVariable;

  constructor(
    invalidPaths: readonly string[] = [],
    variable: TenantRegistrySourceVariable = TENANT_KEYS_VARIABLE,
  ) {
    const detail =
      invalidPaths.length === 0 ? "" : ` (${invalidPaths.join(", ")})`;
    super(`Invalid runtime configuration: ${variable}${detail}`);
    this.name = "TenantRegistryConfigError";
    this.variable = variable;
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

  return Object.freeze({
    tenantId: key.tenantId,
    keyId: key.keyId,
    ...(key.teamId !== undefined ? { teamId: key.teamId } : {}),
  });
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

interface RegistrySnapshot {
  readonly tenants: readonly TenantRecord[];
  readonly resolvedKeys: ReadonlyMap<string, ResolvedKey>;
  readonly rolesByTenant: ReadonlyMap<string, ReadonlyMap<string, TenantRole>>;
  readonly keyHashes: ReadonlySet<string>;
}

const MAX_GENERATION_RETRIES = 4;

function buildRegistrySnapshot(input: unknown): RegistrySnapshot {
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
    if (
      !Array.isArray(candidate.keys) ||
      candidate.keys.length === 0 ||
      candidate.keys.length > MAX_KEYS_PER_TENANT
    ) {
      tenantInvalidPaths.push(`${tenantPath}.keys`);
    }
    if (candidate.teams !== undefined) {
      if (
        !Array.isArray(candidate.teams) ||
        candidate.teams.length > MAX_TEAMS_PER_TENANT
      ) {
        tenantInvalidPaths.push(`${tenantPath}.teams`);
      }
    }
    if (tenantInvalidPaths.length > 0) {
      throw new DomainValidationError(tenantInvalidPaths);
    }

    // An optional budget is a single finite limit: a supported ISO currency
    // and a safe non-negative integer amount in micros, and no other fields.
    // Diagnostics carry the field path only, never the amount or tenant id.
    let budget: TenantBudget | undefined;
    if (candidate.budget !== undefined) {
      const budgetCandidate = candidate.budget;
      const budgetInvalidPaths: string[] = [];
      if (!isRecord(budgetCandidate)) {
        budgetInvalidPaths.push(`${tenantPath}.budget`);
      } else {
        rejectUnknownKeys(
          budgetCandidate,
          BUDGET_KEYS,
          `${tenantPath}.budget`,
          budgetInvalidPaths,
        );
        if (!isSupportedCurrency(budgetCandidate.currency)) {
          budgetInvalidPaths.push(`${tenantPath}.budget.currency`);
        }
        const limitMicros = budgetCandidate.limitMicros;
        if (
          typeof limitMicros !== "number" ||
          !Number.isSafeInteger(limitMicros) ||
          limitMicros < 0
        ) {
          budgetInvalidPaths.push(`${tenantPath}.budget.limitMicros`);
        }
      }
      if (budgetInvalidPaths.length > 0) {
        throw new DomainValidationError(budgetInvalidPaths);
      }
      const validBudget = budgetCandidate as Record<string, unknown>;
      budget = Object.freeze({
        currency: validBudget.currency as string,
        limitMicros: validBudget.limitMicros as number,
      });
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

    const teamIds = new Set<string>();
    const teams: TenantTeam[] = [];
    if (Array.isArray(candidate.teams)) {
      (candidate.teams as readonly unknown[]).forEach(
        (teamCandidate, teamIndex) => {
          const teamPath = `${tenantPath}.teams[${teamIndex}]`;
          if (!isRecord(teamCandidate)) {
            throw new DomainValidationError([teamPath]);
          }

          const teamInvalidPaths: string[] = [];
          rejectUnknownKeys(
            teamCandidate,
            TEAM_KEYS,
            teamPath,
            teamInvalidPaths,
          );
          if (
            typeof teamCandidate.id !== "string" ||
            !TEAM_ID_PATTERN.test(teamCandidate.id)
          ) {
            teamInvalidPaths.push(`${teamPath}.id`);
          }
          if (!isNonBlankString(teamCandidate.name)) {
            teamInvalidPaths.push(`${teamPath}.name`);
          } else if ((teamCandidate.name as string).length > 128) {
            teamInvalidPaths.push(`${teamPath}.name`);
          }
          if (typeof teamCandidate.enabled !== "boolean") {
            teamInvalidPaths.push(`${teamPath}.enabled`);
          }
          if (teamInvalidPaths.length > 0) {
            throw new DomainValidationError(teamInvalidPaths);
          }

          const teamIdValue = teamCandidate.id as string;
          if (teamIds.has(teamIdValue)) {
            throw new DomainValidationError([`${teamPath}.id`]);
          }
          teamIds.add(teamIdValue);

          teams.push(
            Object.freeze({
              id: teamIdValue,
              name: teamCandidate.name as string,
              enabled: teamCandidate.enabled as boolean,
            }),
          );
        },
      );
    }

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
        keyCandidate.roles.length === 0 ||
        keyCandidate.roles.length > MAX_ROLES_PER_KEY
      ) {
        keyInvalidPaths.push(`${keyPath}.roles`);
      }
      if (Object.hasOwn(keyCandidate, "teamId")) {
        const teamIdCandidate = keyCandidate.teamId;
        if (
          teamIdCandidate !== null &&
          (typeof teamIdCandidate !== "string" ||
            !TEAM_ID_PATTERN.test(teamIdCandidate))
        ) {
          keyInvalidPaths.push(`${keyPath}.teamId`);
        }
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

      let teamId: string | undefined;
      if (Object.hasOwn(keyCandidate, "teamId")) {
        const candidateTeamId = keyCandidate.teamId;
        if (candidateTeamId !== null) {
          if (
            typeof candidateTeamId !== "string" ||
            !teamIds.has(candidateTeamId)
          ) {
            throw new DomainValidationError([`${keyPath}.teamId`]);
          }
          teamId = candidateTeamId;
        }
      }

      const key = Object.freeze({
        id: keyId,
        hash,
        enabled: keyCandidate.enabled as boolean,
        roles: Object.freeze(assignedRoles),
        ...(teamId !== undefined ? { teamId } : {}),
      });
      keys.push(key);
      resolvedKeys.set(keyId, {
        tenantId,
        keyId,
        hash,
        enabled: key.enabled,
        tenantEnabled: candidate.enabled as boolean,
        roleIds: key.roles,
        ...(key.teamId !== undefined ? { teamId: key.teamId } : {}),
      });
    });

    tenants.push(
      Object.freeze({
        id: tenantId,
        name: candidate.name as string,
        enabled: candidate.enabled as boolean,
        roles: Object.freeze(roles),
        keys: Object.freeze(keys),
        teams: Object.freeze(teams),
        ...(budget !== undefined ? { budget } : {}),
      }),
    );
  });

  return Object.freeze({
    tenants: Object.freeze(tenants),
    resolvedKeys,
    rolesByTenant,
    keyHashes,
  });
}

function generateUniqueSecret(
  existingHashes: ReadonlySet<string>,
  randomBytes: (size: number) => Buffer,
): { readonly secret: string; readonly hash: string } {
  for (let attempt = 0; attempt < MAX_GENERATION_RETRIES; attempt++) {
    const secret = randomBytes(32).toString("base64url");
    if (!isCanonicalSecret(secret)) continue;
    const hash = hashVirtualKeySecret(secret);
    if (!existingHashes.has(hash)) {
      return { secret, hash };
    }
  }
  throw new KeyLifecycleError("key_conflict");
}

function generateUniqueKeyId(
  existingKeys: ReadonlyMap<string, ResolvedKey>,
  randomBytes: (size: number) => Buffer,
): string {
  for (let attempt = 0; attempt < MAX_GENERATION_RETRIES; attempt++) {
    const candidate = `key-${randomBytes(8).toString("hex")}`;
    if (KEY_ID_PATTERN.test(candidate) && !existingKeys.has(candidate)) {
      return candidate;
    }
  }
  throw new KeyLifecycleError("key_conflict");
}

export function createTenantRegistry(
  input: unknown,
  options: CreateTenantRegistryOptions = {},
): TenantRegistry {
  let currentSnapshot = buildRegistrySnapshot(input);
  const persist = options.persist;
  const randomBytes = options.randomBytes ?? secureRandomBytes;
  let closing = false;
  let mutationChain: Promise<void> = Promise.resolve();

  function runSerialized<T>(
    operation: () => Promise<T>,
    unavailableCode: KeyLifecycleErrorCode = "key_lifecycle_unavailable",
  ): Promise<T> {
    if (persist === undefined) {
      return Promise.reject(new KeyLifecycleError(unavailableCode));
    }
    if (closing) {
      return Promise.reject(new KeyLifecycleError("gateway_busy"));
    }

    const resultPromise = mutationChain.then(async () => {
      if (closing) {
        throw new KeyLifecycleError("gateway_busy");
      }
      return operation();
    });

    mutationChain = resultPromise.then(
      () => undefined,
      () => undefined,
    );

    return resultPromise;
  }

  async function commitSnapshot(
    nextTenants: readonly TenantRecord[],
  ): Promise<void> {
    if (persist === undefined) {
      throw new KeyLifecycleError("key_lifecycle_unavailable");
    }
    let nextSnapshot: RegistrySnapshot;
    try {
      nextSnapshot = buildRegistrySnapshot({ tenants: nextTenants });
    } catch {
      throw new KeyLifecycleError("internal_error");
    }
    try {
      await persist(nextSnapshot.tenants);
    } catch {
      throw new KeyLifecycleError("internal_error");
    }
    currentSnapshot = nextSnapshot;
  }

  return Object.freeze({
    get tenants() {
      return currentSnapshot.tenants;
    },
    durable: persist !== undefined,
    authenticate: (authorization: string | undefined) =>
      authenticate(currentSnapshot.resolvedKeys, authorization),
    authorize: (context: TenantContext, permission: Permission) =>
      authorize(
        currentSnapshot.resolvedKeys,
        currentSnapshot.rolesByTenant,
        context,
        permission,
      ),
    createKey: (createInput: CreateVirtualKeyInput) =>
      runSerialized(async () => {
        if (
          !isNonBlankString(createInput.tenantId) ||
          !Array.isArray(createInput.roles) ||
          createInput.roles.length === 0 ||
          createInput.roles.length > MAX_ROLES_PER_KEY
        ) {
          throw new KeyLifecycleError("invalid_request");
        }
        if (
          createInput.id !== undefined &&
          (typeof createInput.id !== "string" ||
            !KEY_ID_PATTERN.test(createInput.id))
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        const tenantRoles = currentSnapshot.rolesByTenant.get(
          createInput.tenantId,
        );
        const tenantRecord = currentSnapshot.tenants.find(
          (tenant) => tenant.id === createInput.tenantId,
        );
        if (
          tenantRoles === undefined ||
          tenantRecord === undefined ||
          !tenantRecord.enabled
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        let teamId: string | undefined;
        if (createInput.teamId !== undefined && createInput.teamId !== null) {
          if (
            typeof createInput.teamId !== "string" ||
            !TEAM_ID_PATTERN.test(createInput.teamId) ||
            !(tenantRecord.teams ?? []).some(
              (team) => team.id === createInput.teamId,
            )
          ) {
            throw new KeyLifecycleError("invalid_request");
          }
          teamId = createInput.teamId;
        }

        const assignedRoles: string[] = [];
        const seenRoles = new Set<string>();
        for (const roleId of createInput.roles) {
          if (
            typeof roleId !== "string" ||
            !ROLE_ID_PATTERN.test(roleId) ||
            !tenantRoles.has(roleId) ||
            seenRoles.has(roleId)
          ) {
            throw new KeyLifecycleError("invalid_request");
          }
          seenRoles.add(roleId);
          assignedRoles.push(roleId);
        }

        if (
          createInput.id !== undefined &&
          currentSnapshot.resolvedKeys.has(createInput.id)
        ) {
          throw new KeyLifecycleError("key_conflict");
        }
        if (tenantRecord.keys.length >= MAX_KEYS_PER_TENANT) {
          throw new KeyLifecycleError("key_limit_exceeded");
        }

        const keyId =
          createInput.id ??
          generateUniqueKeyId(currentSnapshot.resolvedKeys, randomBytes);
        const { secret, hash } = generateUniqueSecret(
          currentSnapshot.keyHashes,
          randomBytes,
        );
        const frozenRoles = Object.freeze(assignedRoles);
        const newKeyRecord: TenantVirtualKey = Object.freeze({
          id: keyId,
          hash,
          enabled: true,
          roles: frozenRoles,
          ...(teamId !== undefined ? { teamId } : {}),
        });

        const nextTenants = currentSnapshot.tenants.map((tenant) =>
          tenant.id === createInput.tenantId
            ? Object.freeze({
                ...tenant,
                keys: Object.freeze([...tenant.keys, newKeyRecord]),
              })
            : tenant,
        );

        await commitSnapshot(nextTenants);

        return Object.freeze({
          id: keyId,
          key: `tt_${keyId}_${secret}`,
          enabled: true as const,
          roles: frozenRoles,
        });
      }),
    rotateKey: (rotateInput: RotateVirtualKeyInput) =>
      runSerialized(async () => {
        if (
          !isNonBlankString(rotateInput.tenantId) ||
          typeof rotateInput.keyId !== "string" ||
          !KEY_ID_PATTERN.test(rotateInput.keyId)
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        const resolved = currentSnapshot.resolvedKeys.get(rotateInput.keyId);
        if (
          resolved === undefined ||
          resolved.tenantId !== rotateInput.tenantId
        ) {
          throw new KeyLifecycleError("key_not_found");
        }
        if (!resolved.enabled) {
          throw new KeyLifecycleError("key_revoked");
        }

        const { secret, hash } = generateUniqueSecret(
          currentSnapshot.keyHashes,
          randomBytes,
        );

        const nextTenants = currentSnapshot.tenants.map((tenant) =>
          tenant.id === rotateInput.tenantId
            ? Object.freeze({
                ...tenant,
                keys: Object.freeze(
                  tenant.keys.map((key) =>
                    key.id === rotateInput.keyId
                      ? Object.freeze({
                          id: key.id,
                          hash,
                          enabled: true,
                          roles: key.roles,
                          ...(key.teamId !== undefined
                            ? { teamId: key.teamId }
                            : {}),
                        })
                      : key,
                  ),
                ),
              })
            : tenant,
        );

        await commitSnapshot(nextTenants);

        return Object.freeze({
          id: rotateInput.keyId,
          key: `tt_${rotateInput.keyId}_${secret}`,
          enabled: true as const,
          roles: resolved.roleIds,
        });
      }),
    revokeKey: (revokeInput: RevokeVirtualKeyInput) =>
      runSerialized(async () => {
        if (
          !isNonBlankString(revokeInput.tenantId) ||
          typeof revokeInput.keyId !== "string" ||
          !KEY_ID_PATTERN.test(revokeInput.keyId)
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        const resolved = currentSnapshot.resolvedKeys.get(revokeInput.keyId);
        if (
          resolved === undefined ||
          resolved.tenantId !== revokeInput.tenantId
        ) {
          throw new KeyLifecycleError("key_not_found");
        }

        if (resolved.enabled) {
          const nextTenants = currentSnapshot.tenants.map((tenant) =>
            tenant.id === revokeInput.tenantId
              ? Object.freeze({
                  ...tenant,
                  keys: Object.freeze(
                    tenant.keys.map((key) =>
                      key.id === revokeInput.keyId
                        ? Object.freeze({
                            id: key.id,
                            hash: key.hash,
                            enabled: false,
                            roles: key.roles,
                            ...(key.teamId !== undefined
                              ? { teamId: key.teamId }
                              : {}),
                          })
                        : key,
                    ),
                  ),
                })
              : tenant,
          );

          await commitSnapshot(nextTenants);
        }

        return Object.freeze({
          id: revokeInput.keyId,
          enabled: false as const,
          roles: resolved.roleIds,
        });
      }),
    createTeam: (createInput: CreateTeamInput) =>
      runSerialized(async () => {
        if (!isNonBlankString(createInput.tenantId)) {
          throw new KeyLifecycleError("invalid_request");
        }
        if (typeof createInput.name !== "string") {
          throw new KeyLifecycleError("invalid_request");
        }
        if (
          typeof createInput.name !== "string" ||
          createInput.name.trim().length === 0 ||
          createInput.name.length > 128
        ) {
          throw new KeyLifecycleError("invalid_request");
        }
        if (
          createInput.id !== undefined &&
          (typeof createInput.id !== "string" ||
            !TEAM_ID_PATTERN.test(createInput.id))
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        const tenantRecord = currentSnapshot.tenants.find(
          (tenant) => tenant.id === createInput.tenantId,
        );
        if (tenantRecord === undefined || !tenantRecord.enabled) {
          throw new KeyLifecycleError("invalid_request");
        }

        const teamId =
          createInput.id ?? `team-${randomBytes(8).toString("hex")}`;
        if ((tenantRecord.teams ?? []).some((team) => team.id === teamId)) {
          throw new KeyLifecycleError("team_conflict");
        }
        if ((tenantRecord.teams ?? []).length >= MAX_TEAMS_PER_TENANT) {
          throw new KeyLifecycleError("team_limit_exceeded");
        }

        const newTeam: TenantTeam = Object.freeze({
          id: teamId,
          name: createInput.name,
          enabled: true,
        });

        const nextTenants = currentSnapshot.tenants.map((tenant) =>
          tenant.id === createInput.tenantId
            ? Object.freeze({
                ...tenant,
                teams: Object.freeze([...(tenant.teams ?? []), newTeam]),
              })
            : tenant,
        );

        await commitSnapshot(nextTenants);

        return Object.freeze({
          id: teamId,
          name: createInput.name,
          enabled: true as const,
        });
      }, "team_lifecycle_unavailable"),
    updateTeam: (updateInput: UpdateTeamInput) =>
      runSerialized(async () => {
        if (
          !isNonBlankString(updateInput.tenantId) ||
          typeof updateInput.teamId !== "string" ||
          !TEAM_ID_PATTERN.test(updateInput.teamId)
        ) {
          throw new KeyLifecycleError("invalid_request");
        }
        if (typeof updateInput.name !== "string") {
          throw new KeyLifecycleError("invalid_request");
        }
        if (
          typeof updateInput.name !== "string" ||
          updateInput.name.trim().length === 0 ||
          updateInput.name.length > 128
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        const tenantRecord = currentSnapshot.tenants.find(
          (tenant) => tenant.id === updateInput.tenantId,
        );
        if (tenantRecord === undefined || !tenantRecord.enabled) {
          throw new KeyLifecycleError("invalid_request");
        }
        const existingTeam = (tenantRecord.teams ?? []).find(
          (team) => team.id === updateInput.teamId,
        );
        if (existingTeam === undefined) {
          throw new KeyLifecycleError("team_not_found");
        }

        const nextTenants = currentSnapshot.tenants.map((tenant) =>
          tenant.id === updateInput.tenantId
            ? Object.freeze({
                ...tenant,
                teams: Object.freeze(
                  (tenant.teams ?? []).map((team) =>
                    team.id === updateInput.teamId
                      ? Object.freeze({
                          id: team.id,
                          name: updateInput.name,
                          enabled: team.enabled,
                        })
                      : team,
                  ),
                ),
              })
            : tenant,
        );

        await commitSnapshot(nextTenants);

        return Object.freeze({
          id: updateInput.teamId,
          name: updateInput.name,
          enabled: existingTeam.enabled,
        });
      }, "team_lifecycle_unavailable"),
    deleteTeam: (deleteInput: DeleteTeamInput) =>
      runSerialized(async () => {
        if (
          !isNonBlankString(deleteInput.tenantId) ||
          typeof deleteInput.teamId !== "string" ||
          !TEAM_ID_PATTERN.test(deleteInput.teamId)
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        const tenantRecord = currentSnapshot.tenants.find(
          (tenant) => tenant.id === deleteInput.tenantId,
        );
        if (tenantRecord === undefined || !tenantRecord.enabled) {
          throw new KeyLifecycleError("invalid_request");
        }
        const existingTeam = (tenantRecord.teams ?? []).find(
          (team) => team.id === deleteInput.teamId,
        );
        if (existingTeam === undefined) {
          throw new KeyLifecycleError("team_not_found");
        }

        const hasMembers = tenantRecord.keys.some(
          (key) => key.teamId === deleteInput.teamId,
        );
        if (hasMembers) {
          throw new KeyLifecycleError("team_not_empty");
        }

        const nextTenants = currentSnapshot.tenants.map((tenant) =>
          tenant.id === deleteInput.tenantId
            ? Object.freeze({
                ...tenant,
                teams: Object.freeze(
                  (tenant.teams ?? []).filter(
                    (team) => team.id !== deleteInput.teamId,
                  ),
                ),
              })
            : tenant,
        );

        await commitSnapshot(nextTenants);
      }, "team_lifecycle_unavailable"),
    assignKeyTeam: (assignInput: AssignKeyTeamInput) =>
      runSerialized(async () => {
        if (
          !isNonBlankString(assignInput.tenantId) ||
          typeof assignInput.keyId !== "string" ||
          !KEY_ID_PATTERN.test(assignInput.keyId)
        ) {
          throw new KeyLifecycleError("invalid_request");
        }

        const resolved = currentSnapshot.resolvedKeys.get(assignInput.keyId);
        if (
          resolved === undefined ||
          resolved.tenantId !== assignInput.tenantId
        ) {
          throw new KeyLifecycleError("key_not_found");
        }

        const tenantRecord = currentSnapshot.tenants.find(
          (tenant) => tenant.id === assignInput.tenantId,
        );
        if (tenantRecord === undefined || !tenantRecord.enabled) {
          throw new KeyLifecycleError("invalid_request");
        }

        let newTeamId: string | null = null;
        if (assignInput.teamId !== null) {
          if (
            typeof assignInput.teamId !== "string" ||
            !TEAM_ID_PATTERN.test(assignInput.teamId) ||
            !(tenantRecord.teams ?? []).some(
              (team) => team.id === assignInput.teamId,
            )
          ) {
            throw new KeyLifecycleError("team_not_found");
          }
          newTeamId = assignInput.teamId;
        }

        const nextTenants = currentSnapshot.tenants.map((tenant) =>
          tenant.id === assignInput.tenantId
            ? Object.freeze({
                ...tenant,
                keys: Object.freeze(
                  tenant.keys.map((key) =>
                    key.id === assignInput.keyId
                      ? Object.freeze({
                          id: key.id,
                          hash: key.hash,
                          enabled: key.enabled,
                          roles: key.roles,
                          ...(newTeamId !== null ? { teamId: newTeamId } : {}),
                        })
                      : key,
                  ),
                ),
              })
            : tenant,
        );

        await commitSnapshot(nextTenants);

        return Object.freeze({
          id: assignInput.keyId,
          teamId: newTeamId,
        });
      }, "team_lifecycle_unavailable"),
    close: async () => {
      closing = true;
      await mutationChain;
    },
  });
}

export async function writeTenantRegistryFile(
  filePath: string,
  tenants: readonly TenantRecord[],
  randomBytes: (size: number) => Buffer = secureRandomBytes,
): Promise<void> {
  await writeJsonFileAtomic(
    filePath,
    `${JSON.stringify({ tenants }, null, 2)}\n`,
    randomBytes,
  );
}

function parseAndCreateTenantRegistry(
  raw: string | undefined,
  variable: TenantRegistrySourceVariable,
  options: CreateTenantRegistryOptions = {},
): TenantRegistry {
  if (raw === undefined || raw.trim().length === 0) {
    throw new TenantRegistryConfigError([], variable);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new TenantRegistryConfigError(["json"], variable);
  }

  try {
    return createTenantRegistry(parsed, options);
  } catch (error) {
    if (error instanceof DomainValidationError) {
      throw new TenantRegistryConfigError(error.invalidPaths, variable);
    }
    throw error;
  }
}

export function loadTenantRegistry(
  raw: string | undefined,
  options: CreateTenantRegistryOptions = {},
): TenantRegistry {
  return parseAndCreateTenantRegistry(raw, TENANT_KEYS_VARIABLE, options);
}

export interface InitializeTenantRegistryOptions {
  readonly tenantKeys?: string | undefined;
  readonly tenantKeysFile?: string | undefined;
  readonly randomBytes?: (size: number) => Buffer;
  readonly persist?: (tenants: readonly TenantRecord[]) => Promise<void>;
}

export async function initializeTenantRegistry(
  options: InitializeTenantRegistryOptions,
): Promise<TenantRegistry> {
  const { tenantKeys, tenantKeysFile, randomBytes } = options;

  if (tenantKeysFile === undefined) {
    return loadTenantRegistry(tenantKeys, {
      ...(randomBytes !== undefined ? { randomBytes } : {}),
      ...(options.persist !== undefined ? { persist: options.persist } : {}),
    });
  }

  const trimmedFilePath = tenantKeysFile.trim();
  if (trimmedFilePath.length === 0 || trimmedFilePath.includes("\0")) {
    throw new TenantRegistryConfigError([], TENANT_KEYS_FILE_VARIABLE);
  }

  const persist =
    options.persist ??
    ((tenants: readonly TenantRecord[]) =>
      writeTenantRegistryFile(trimmedFilePath, tenants, randomBytes));

  let existingRaw: string | undefined;
  try {
    existingRaw = await fs.readFile(trimmedFilePath, "utf8");
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? error.code
        : undefined;
    if (code !== "ENOENT") {
      throw new TenantRegistryConfigError([], TENANT_KEYS_FILE_VARIABLE);
    }
  }

  if (existingRaw !== undefined) {
    return parseAndCreateTenantRegistry(
      existingRaw,
      TENANT_KEYS_FILE_VARIABLE,
      {
        persist,
        ...(randomBytes !== undefined ? { randomBytes } : {}),
      },
    );
  }

  const registry = parseAndCreateTenantRegistry(
    tenantKeys,
    TENANT_KEYS_VARIABLE,
    {
      persist,
      ...(randomBytes !== undefined ? { randomBytes } : {}),
    },
  );

  try {
    await writeTenantRegistryFile(
      trimmedFilePath,
      registry.tenants,
      randomBytes,
    );
  } catch {
    throw new TenantRegistryConfigError([], TENANT_KEYS_FILE_VARIABLE);
  }

  return registry;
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
