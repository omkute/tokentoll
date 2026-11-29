import fastify, { type FastifyInstance } from "fastify";
import { createDeploymentCatalog } from "./domain/deployment-catalog.js";
import { createDeploymentRouter } from "./domain/deployment-eligibility.js";
import type { ModelDeployment } from "./domain/model-deployment.js";
import type { ProviderAdapter } from "./domain/provider-adapter.js";
import type { ProviderCredentialStore } from "./domain/provider-credentials.js";
import type { TenantRegistry } from "./domain/tenant-identity.js";
import type { TokenAccountingRecord } from "./domain/token-accounting.js";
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
}

export interface CreateAppOptions {
  readonly tenantRegistry: TenantRegistry;
  readonly adapter?: ProviderAdapter;
  readonly deployments?: readonly ModelDeployment[];
  readonly adapters?: ReadonlyMap<string, ProviderAdapter>;
  readonly credentialStore?: ProviderCredentialStore;
  readonly requestTimeoutMs?: number;
  readonly resilience?: ResilienceConfig;
  readonly circuitRegistry?: CircuitRegistry;
}

export function createApp(options: CreateAppOptions): FastifyInstance {
  const app = fastify({ logger: false });
  app.decorateRequest("tenantContext", null);
  app.decorateRequest("authorizationDecision", null);
  app.decorateRequest("tokenAccounting", null);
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
  const router = createDeploymentRouter(
    createDeploymentCatalog({
      deployments: options.deployments ?? [mock.deployment],
      adapters,
      ...(options.credentialStore !== undefined
        ? { credentials: options.credentialStore }
        : {}),
    }),
    circuitRegistry,
  );

  app.get("/health", () => ({ status: "ok" as const }));
  registerChatCompletions(
    app,
    router,
    options.tenantRegistry,
    options.credentialStore,
    options.requestTimeoutMs,
    circuitRegistry,
    resilience,
  );
  registerKeys(app, options.tenantRegistry);
  registerTeams(app, options.tenantRegistry);

  app.addHook("onClose", async () => {
    circuitRegistry.dispose();
  });

  return app;
}
