import {
  createModelDeployment,
  type ModelDeployment,
} from "./model-deployment.js";
import type { ProviderAdapter } from "./provider-adapter.js";
import { DomainValidationError } from "./validation.js";

export interface CredentialReferenceResolver {
  has(credentialId: string): boolean;
}

export interface DeploymentCatalog {
  readonly deployments: readonly ModelDeployment[];
  readonly adapters: ReadonlyMap<string, ProviderAdapter>;
}

const CATALOG_KEYS = new Set(["deployments", "adapters", "credentials"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createDeploymentCatalog(input: unknown): DeploymentCatalog {
  if (!isRecord(input)) {
    throw new DomainValidationError(["catalog"]);
  }

  const invalidPaths: string[] = [];
  for (const key of Object.keys(input)) {
    if (!CATALOG_KEYS.has(key)) invalidPaths.push(key);
  }
  if (!Array.isArray(input.deployments) || input.deployments.length === 0) {
    invalidPaths.push("deployments");
  }
  if (!(input.adapters instanceof Map)) {
    invalidPaths.push("adapters");
  }
  if (
    input.credentials !== undefined &&
    (typeof input.credentials !== "object" ||
      input.credentials === null ||
      typeof (input.credentials as CredentialReferenceResolver).has !==
        "function")
  ) {
    invalidPaths.push("credentials");
  }
  if (invalidPaths.length > 0) {
    throw new DomainValidationError(invalidPaths);
  }

  const deployments: ModelDeployment[] = [];
  const deploymentIds = new Set<string>();
  (input.deployments as readonly unknown[]).forEach((candidate, index) => {
    let deployment: ModelDeployment;
    try {
      deployment = createModelDeployment(candidate);
    } catch (error) {
      if (error instanceof DomainValidationError) {
        throw new DomainValidationError(
          error.invalidPaths.map((path) => `deployments[${index}].${path}`),
        );
      }
      throw error;
    }
    if (deploymentIds.has(deployment.deploymentId)) {
      throw new DomainValidationError([`deployments[${index}].deploymentId`]);
    }
    deploymentIds.add(deployment.deploymentId);
    deployments.push(deployment);
  });

  // Currency and unit consistency must be checked before adapter resolution
  // diagnostics so mixed-rate catalogs fail with their rate path first.
  if (deployments.length > 0) {
    const reference = (deployments[0] as ModelDeployment).prices;
    const inconsistentPaths: string[] = [];
    deployments.forEach((deployment, index) => {
      if (deployment.prices.currency !== reference.currency) {
        inconsistentPaths.push(`deployments[${index}].prices.currency`);
      }
      if (deployment.prices.unit !== reference.unit) {
        inconsistentPaths.push(`deployments[${index}].prices.unit`);
      }
    });
    if (inconsistentPaths.length > 0) {
      throw new DomainValidationError(inconsistentPaths);
    }
  }

  const adapters = input.adapters as ReadonlyMap<string, ProviderAdapter>;
  deployments.forEach((deployment, index) => {
    if (adapters.get(deployment.adapterId) === undefined) {
      throw new DomainValidationError([`deployments[${index}].adapterId`]);
    }
  });

  const credentials = input.credentials as
    CredentialReferenceResolver | undefined;
  deployments.forEach((deployment, index) => {
    if (
      deployment.credentialId !== undefined &&
      (credentials === undefined || !credentials.has(deployment.credentialId))
    ) {
      throw new DomainValidationError([`deployments[${index}].credentialId`]);
    }
  });

  return Object.freeze({
    deployments: Object.freeze(deployments),
    adapters: new Map(adapters),
  });
}
