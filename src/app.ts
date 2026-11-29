import fastify, { type FastifyInstance } from "fastify";
import { createDeploymentCatalog } from "./domain/deployment-catalog.js";
import { createDeploymentRouter } from "./domain/deployment-eligibility.js";
import type { ModelDeployment } from "./domain/model-deployment.js";
import type { ProviderAdapter } from "./domain/provider-adapter.js";
import type { ProviderCredentialStore } from "./domain/provider-credentials.js";
import {
  TENANT_KEYS_VARIABLE,
  TenantRegistryConfigError,
  type TenantRecord,
  type TenantRegistry,
  type TenantRegistrySourceVariable,
} from "./domain/tenant-identity.js";
import type { TokenAccountingRecord } from "./domain/token-accounting.js";
import type {
  UsageTelemetryPipeline,
  UsageTelemetrySnapshot,
} from "./domain/usage-telemetry.js";
import {
  createCircuitRegistry,
  type CircuitRegistry,
} from "./domain/circuit-registry.js";
import { DEFAULT_RESILIENCE_CONFIG, type ResilienceConfig } from "./config.js";
import { registerChatCompletions } from "./http/chat-completions.js";
import { registerKeys } from "./http/keys.js";
import { registerTeams } from "./http/teams.js";
import { createMockChat } from "./mock-chat.js";

declare module "fastify" {
  interface FastifyRequest {
    tokenAccounting: TokenAccountingRecord | null;
  }
  interface FastifyInstance {
    /** Enabled usage telemetry pipeline, or null when telemetry is disabled. */
    usageTelemetry: UsageTelemetryPipeline | null;
    /** Read-only numeric reconciliation snapshot; zeros when disabled. */
    usageTelemetrySnapshot: () => UsageTelemetrySnapshot;
  }
}

const DISABLED_USAGE_TELEMETRY_SNAPSHOT: UsageTelemetrySnapshot = Object.freeze(
  {
    enqueued: 0,
    delivered: 0,
    dropped: 0,
    failed: 0,
    queued: 0,
  },
);

export interface CreateAppOptions {
  readonly tenantRegistry: TenantRegistry;
  readonly tenantRegistrySource?: TenantRegistrySourceVariable;
  readonly adapter?: ProviderAdapter;
  readonly deployments?: readonly ModelDeployment[];
  readonly adapters?: ReadonlyMap<string, ProviderAdapter>;
  readonly credentialStore?: ProviderCredentialStore;
  readonly requestTimeoutMs?: number;
  readonly resilience?: ResilienceConfig;
  readonly circuitRegistry?: CircuitRegistry;
  readonly usageTelemetry?: UsageTelemetryPipeline;
}

/**
 * A budget is a single integer limit, so its currency must equal the one
 * currency of the deployment catalog. Runs while the app is constructed —
 * before any HTTP listener opens — and reports only field paths, never the
 * currency value, the amount, or the tenant identifier.
 */
function assertBudgetCurrencyMatchesCatalog(
  tenants: readonly TenantRecord[],
  catalogCurrency: string,
  variable: TenantRegistrySourceVariable,
): void {
  const invalidPaths: string[] = [];
  tenants.forEach((tenant, index) => {
    if (
      tenant.budget !== undefined &&
      tenant.budget.currency !== catalogCurrency
    ) {
      invalidPaths.push(`registry.tenants[${index}].budget.currency`);
    }
  });
  if (invalidPaths.length > 0) {
    throw new TenantRegistryConfigError(invalidPaths, variable);
  }
}

export function createApp(options: CreateAppOptions): FastifyInstance {
  const app = fastify({ logger: false });
  app.decorateRequest("tenantContext", null);
  app.decorateRequest("authorizationDecision", null);
  app.decorateRequest("tokenAccounting", null);
  const usageTelemetry = options.usageTelemetry ?? null;
  app.decorate("usageTelemetry", usageTelemetry);
  app.decorate("usageTelemetrySnapshot", () =>
    usageTelemetry === null
      ? DISABLED_USAGE_TELEMETRY_SNAPSHOT
      : usageTelemetry.snapshot(),
  );
  const mock = createMockChat();
  const adapters = new Map<string, ProviderAdapter>([
    ["mock", options.adapter ?? mock.adapter],
  ]);
  for (const [adapterId, adapter] of options.adapters ?? []) {
    adapters.set(adapterId, adapter);
  }
  const resilience = options.resilience ?? DEFAULT_RESILIENCE_CONFIG;
  const circuitRegistry =
    options.circuitRegistry ?? createCircuitRegistry(resilience);
  const catalog = createDeploymentCatalog({
    deployments: options.deployments ?? [mock.deployment],
    adapters,
    ...(options.credentialStore !== undefined
      ? { credentials: options.credentialStore }
      : {}),
  });
  const catalogCurrency = catalog.deployments[0]?.prices.currency;
  if (catalogCurrency !== undefined) {
    assertBudgetCurrencyMatchesCatalog(
      options.tenantRegistry.tenants,
      catalogCurrency,
      options.tenantRegistrySource ?? TENANT_KEYS_VARIABLE,
    );
  }
  const router = createDeploymentRouter(catalog, circuitRegistry);

  app.get("/health", () => ({ status: "ok" as const }));
  registerChatCompletions(
    app,
    router,
    options.tenantRegistry,
    options.credentialStore,
    options.requestTimeoutMs,
    circuitRegistry,
    resilience,
    options.usageTelemetry,
  );
  registerKeys(app, options.tenantRegistry);
  registerTeams(app, options.tenantRegistry);

  app.addHook("onClose", async () => {
    await options.usageTelemetry?.close();
    circuitRegistry.dispose();
  });

  return app;
}
