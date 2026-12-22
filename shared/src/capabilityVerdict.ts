import { resolveCapability } from "./capabilityResolution";
import type { ProviderCapabilityTruth } from "./providerTest";

export interface TrainerCapabilityVerdict {
  chat: boolean;
  streaming: boolean;
  verifiedTools: boolean;
  imageInput: boolean;
  formalPlan: boolean;
  resourceWrite: boolean;
  reason: string;
}

interface TrainerCapabilityVerdictInput {
  /** Informational only — features must not be gated on sidecar health. */
  connectionState?: string;
  providerConfigured?: boolean;
  apiKeyConfigured?: boolean;
  sendBlocked?: boolean;
  lastTestOk?: boolean;
  capabilityTruth?: Partial<ProviderCapabilityTruth>;
  toolsOverride?: boolean;
  visionOverride?: boolean;
  model?: string;
  catalogTools?: boolean;
  catalogVision?: boolean;
  imageProtocolSupported?: boolean;
  authority?: {
    authorityScope?: string;
    resourceWriteAllowed?: boolean;
    resourceWriteEvidence?: {
      operation?: string;
      scope?: string;
      allowed?: boolean;
    };
  };
  workspaceManaged?: boolean;
  workspaceReadOnly?: boolean;
}

/**
 * Single conservative capability contract shared by all workbench surfaces.
 * Declared provider flags never promote a capability to usable without a live observation.
 * Sidecar connection state is deliberately NOT part of the verdict: the host
 * lazy-starts the sidecar per request, so an offline pill must not lock the UI.
 */
export function deriveTrainerCapabilityVerdict(
  input: TrainerCapabilityVerdictInput,
): TrainerCapabilityVerdict {
  const configured = input.providerConfigured === true;
  const credentials = input.apiKeyConfigured === true;
  const lastTestOk = input.lastTestOk === true;
  // Chat is sendable as soon as configuration and credentials exist. The
  // first real send is the live confirmation; a prior test is diagnostic, not
  // a gate. Tool/streaming/vision/formal-plan capabilities stay probe-gated
  // because they need an observed capability, not just a configured transport.
  const transportReady = configured && credentials && input.sendBlocked !== true;
  const chat = transportReady;
  const streaming =
    transportReady && lastTestOk && input.capabilityTruth?.streamingReady === true;
  const verifiedTools =
    transportReady &&
    resolveCapability({
      model: input.model,
      capability: "tools",
      override: input.toolsOverride,
      observedState: lastTestOk && input.capabilityTruth?.toolsReady === true ? "verified" : undefined,
      catalogCapability: input.catalogTools,
    }).enabled;
  const imageInput =
    transportReady &&
    resolveCapability({
      model: input.model,
      capability: "vision",
      override: input.visionOverride,
      observedState: lastTestOk && input.capabilityTruth?.visionReady === true ? "verified" : undefined,
      catalogCapability: input.catalogVision,
      attachmentsSupported: input.imageProtocolSupported === true,
    }).enabled;
  const authorityEvidence = input.authority?.resourceWriteEvidence;
  const resourceWrite =
    input.authority?.authorityScope === "trainer_sandbox" &&
    input.authority.resourceWriteAllowed === true &&
    authorityEvidence?.operation === "write" &&
    authorityEvidence.scope === "trainer_sandbox" &&
    authorityEvidence.allowed === true;
  const workspaceWritable = resourceWrite;
  const formalPlan = transportReady && verifiedTools && workspaceWritable;

  return {
    chat,
    streaming,
    verifiedTools,
    imageInput,
    formalPlan,
    resourceWrite,
    reason: !configured
      ? "provider_not_configured"
      : !credentials
        ? "provider_api_key_missing"
        : input.sendBlocked
          ? "provider_send_blocked"
          : !lastTestOk
            ? "provider_not_tested"
            : !verifiedTools
              ? "tools_not_verified"
              : !workspaceWritable
                ? "workspace_not_admitted"
                : "ready",
  };
}
