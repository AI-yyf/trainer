import {
  clampEffortForSpec,
  resolveModelSpec,
  sanitizeRequestDefaultsForModel,
  type ModelSpecConfidence,
  type ModelSpecFamily,
} from "./modelSpecs";
import { inferProviderModelAdaptation } from "./providerModelAdaptation";
import {
  normalizeProviderThinkingConfig,
  type ProviderThinkingConfig,
} from "./providerThinking";

export interface OfficialModelProfileSummary {
  matched: boolean;
  model: string;
  specId?: string;
  family?: ModelSpecFamily;
  confidence: ModelSpecConfidence | "unknown";
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  thinkingWire?: string;
  thinkingSupported: boolean;
  defaultEffort?: string;
  vision: boolean;
  tools: boolean;
  protocolHint?: string;
}

export function describeOfficialModelProfile(
  rawModel: string | undefined | null,
): OfficialModelProfileSummary {
  const model = String(rawModel ?? "").trim();
  const spec = resolveModelSpec(model);
  if (!spec) {
    return {
      matched: false,
      model,
      confidence: "unknown",
      thinkingSupported: false,
      vision: false,
      tools: false,
    };
  }
  return {
    matched: true,
    model,
    specId: spec.id,
    family: spec.family,
    confidence: spec.confidence,
    contextWindowTokens: spec.contextWindowTokens,
    maxOutputTokens: spec.maxOutputTokens,
    thinkingWire: spec.thinking.wire,
    thinkingSupported: spec.thinking.supported,
    defaultEffort: spec.thinking.defaultEffort,
    vision: spec.vision,
    tools: spec.tools,
    protocolHint: spec.protocolHint,
  };
}

export function buildModelAdaptationDraftPatch<
  T extends {
    chat: boolean;
    streaming: boolean;
    tools: boolean;
    vision: boolean;
    toolsOverride?: boolean;
    visionOverride?: boolean;
    jsonSchema: boolean;
    structuredOutput: boolean;
  },
>(params: {
  modelName: string;
  currentDraftModel: string;
  protocol?: string;
  baseUrl?: string;
  providerName?: string;
  currentCapabilities: T;
  currentRequestDefaults?: Record<string, unknown>;
  currentThinkingConfig?: ProviderThinkingConfig;
}): {
  model: string;
  capabilities?: T;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: ProviderThinkingConfig;
} {
  const nextAdaptation = inferProviderModelAdaptation({
    model: params.modelName,
    protocol: params.protocol,
    baseUrl: params.baseUrl,
    providerName: params.providerName,
  });
  const modelChanged =
    params.modelName.trim().toLowerCase() !== params.currentDraftModel.toLowerCase();
  const sanitizedDefaults =
    modelChanged && params.currentRequestDefaults
      ? sanitizeRequestDefaultsForModel(params.currentRequestDefaults, params.modelName)
      : undefined;
  const spec = resolveModelSpec(params.modelName);
  let nextThinkingConfig: ProviderThinkingConfig | undefined;
  if (modelChanged && params.currentThinkingConfig?.reasoningEffort && spec) {
    const clamped = clampEffortForSpec(spec, params.currentThinkingConfig.reasoningEffort);
    if (clamped !== params.currentThinkingConfig.reasoningEffort) {
      nextThinkingConfig = {
        ...params.currentThinkingConfig,
        reasoningEffort: clamped as ProviderThinkingConfig["reasoningEffort"],
      };
    }
  }
  if (nextAdaptation.confidence === "unknown") {
    if (
      modelChanged &&
      (params.currentCapabilities.toolsOverride !== undefined ||
        params.currentCapabilities.visionOverride !== undefined)
    ) {
      return {
        model: params.modelName,
        capabilities: {
          ...params.currentCapabilities,
          toolsOverride: undefined,
          visionOverride: undefined,
        },
        ...(sanitizedDefaults ? { requestDefaults: sanitizedDefaults } : {}),
        ...(nextThinkingConfig ? { thinkingConfig: nextThinkingConfig } : {}),
      };
    }
    return {
      model: params.modelName,
      ...(sanitizedDefaults ? { requestDefaults: sanitizedDefaults } : {}),
      ...(nextThinkingConfig ? { thinkingConfig: nextThinkingConfig } : {}),
    };
  }
  return {
    model: params.modelName,
    capabilities: {
      ...params.currentCapabilities,
      chat: true,
      streaming: true,
      tools: nextAdaptation.supportsTools,
      vision: nextAdaptation.supportsVision,
      ...(modelChanged
        ? { toolsOverride: undefined, visionOverride: undefined }
        : {}),
      jsonSchema: nextAdaptation.supportsTools ? params.currentCapabilities.jsonSchema : false,
      structuredOutput: nextAdaptation.supportsTools
        ? params.currentCapabilities.structuredOutput
        : false,
    },
    ...(sanitizedDefaults ? { requestDefaults: sanitizedDefaults } : {}),
    ...(nextThinkingConfig ? { thinkingConfig: nextThinkingConfig } : {}),
  };
}

export function applyOfficialProfileOnModelSwitch<
  T extends {
    model: string;
    protocol?: string;
    requestDefaults?: Record<string, unknown>;
    thinkingConfig?: ProviderThinkingConfig;
    capabilities: {
      toolsOverride?: boolean;
      visionOverride?: boolean;
    };
  },
>(base: T, nextModel: string): T {
  const modelChanged = nextModel.trim().toLowerCase() !== base.model.trim().toLowerCase();
  if (!modelChanged) {
    return base;
  }
  const spec = resolveModelSpec(nextModel);
  const nextDefaults = base.requestDefaults
    ? sanitizeRequestDefaultsForModel(base.requestDefaults, nextModel)
    : undefined;
  let nextThinking = normalizeProviderThinkingConfig(base.thinkingConfig, base.protocol);
  if (nextThinking?.reasoningEffort && spec) {
    const clamped = clampEffortForSpec(spec, nextThinking.reasoningEffort);
    if (clamped !== nextThinking.reasoningEffort) {
      nextThinking = {
        ...nextThinking,
        reasoningEffort: clamped as ProviderThinkingConfig["reasoningEffort"],
      };
    }
  }
  return {
    ...base,
    model: nextModel,
    ...(nextDefaults ? { requestDefaults: nextDefaults } : {}),
    thinkingConfig: nextThinking,
    capabilities: {
      ...base.capabilities,
      toolsOverride: undefined,
      visionOverride: undefined,
    },
  };
}

export function restoreOfficialDefaults<
  T extends {
    chat: boolean;
    streaming: boolean;
    tools: boolean;
    vision: boolean;
    toolsOverride?: boolean;
    visionOverride?: boolean;
    jsonSchema: boolean;
    structuredOutput: boolean;
  },
>(params: {
  model: string;
  capabilities: T;
  requestDefaults?: Record<string, unknown>;
}): {
  capabilities: T;
  requestDefaults: Record<string, unknown>;
  thinkingConfig?: ProviderThinkingConfig;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
} {
  const spec = resolveModelSpec(params.model);
  const sanitized = sanitizeRequestDefaultsForModel(params.requestDefaults ?? {}, params.model);
  delete sanitized.temperature;
  delete sanitized.top_p;
  delete sanitized.top_k;
  delete sanitized.reasoning_effort;
  const thinkingConfig: ProviderThinkingConfig | undefined =
    spec && spec.thinking.supported && spec.thinking.defaultEffort
      ? {
          mode: "auto",
          reasoningEffort: spec.thinking.defaultEffort as ProviderThinkingConfig["reasoningEffort"],
        }
      : { mode: "auto" };
  return {
    capabilities: {
      ...params.capabilities,
      tools: spec ? spec.tools : params.capabilities.tools,
      vision: spec ? spec.vision : params.capabilities.vision,
      toolsOverride: undefined,
      visionOverride: undefined,
    },
    requestDefaults: sanitized,
    thinkingConfig,
    contextWindowTokens: spec?.contextWindowTokens,
    maxOutputTokens: spec?.maxOutputTokens,
  };
}
