import { createApp, type CreateAppOptions } from "../src/app.js";
import {
  hashVirtualKeySecret,
  loadTenantRegistry,
  PERMISSION_CHAT_COMPLETIONS_CREATE,
  type TenantRegistry,
} from "../src/domain/tenant-identity.js";

export const TEST_TENANT_ID = "test-tenant";
export const TEST_ROLE_ID = "chat-user";
export const TEST_KEY_ID = "test-key";
export const TEST_SECRET = "A".repeat(43);
export const TEST_VIRTUAL_KEY = `tt_${TEST_KEY_ID}_${TEST_SECRET}`;
export const TEST_KEY_HASH = hashVirtualKeySecret(TEST_SECRET);
export const TEST_AUTHORIZATION = `Bearer ${TEST_VIRTUAL_KEY}`;
export const TEST_TENANT_KEYS = JSON.stringify({
  tenants: [
    {
      id: TEST_TENANT_ID,
      name: "Test Tenant",
      enabled: true,
      roles: [
        {
          id: TEST_ROLE_ID,
          enabled: true,
          permissions: [PERMISSION_CHAT_COMPLETIONS_CREATE],
        },
      ],
      keys: [
        {
          id: TEST_KEY_ID,
          hash: TEST_KEY_HASH,
          enabled: true,
          roles: [TEST_ROLE_ID],
        },
      ],
    },
  ],
});

export function createTestTenantRegistry(): TenantRegistry {
  return loadTenantRegistry(TEST_TENANT_KEYS);
}

export function authHeaders(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  return { authorization: TEST_AUTHORIZATION, ...extra };
}

export function createTestApp(
  options: Omit<CreateAppOptions, "tenantRegistry"> = {},
) {
  return createApp({
    ...options,
    tenantRegistry: createTestTenantRegistry(),
  });
}
