import rawSpecTable from "./modelSpecs.json";

export type ModelSpecFamily =
  | "openai"
  | "anthropic"
  | "gemini"
  | "deepseek"
  | "qwen"
  | "minimax"
  | "glm"
  | "kimi"
  | "hunyuan"
  | "doubao"
  | "xai"
  | "llama"
  | "mistral";

export type ModelSpecConfidence = "official" | "inferred";

export type ModelThinkingWire =
  | "openai_reasoning_effort"
  | "anthropic_budget"
  | "gemini_budget"
  | "gemini_level"
  | "qwen_enable_thinking"
  | "glm_thinking_type"
  | "doubao_thinking_type"
  | "always_on"
  | "none";

export interface ModelSamplingPreset {
  temperature?: number;
  topP?: number;
  topK?: number;
}

export interface ModelThinkingSpec {
  wire: ModelThinkingWire;
  supported: boolean;
  canDisable: boolean;
  efforts?: readonly string[];
  defaultEffort?: string;
  offValue?: string;
  budgetMin?: number;
  budgetMax?: number;
  budgetReserve?: number;
  streamOnly?: boolean;
}

export interface ModelSpec {
  id: string;
  family: ModelSpecFamily;
  pattern: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  vision: boolean;
  tools: boolean;
  protocolHint?: string;
  outputTokenParam?: "max_tokens" | "max_completion_tokens";
  temperatureRange?: readonly [number, number];
  exclusiveTemperatureTopP?: boolean;
  sampling?: {
    thinking?: ModelSamplingPreset;
    nonThinking?: ModelSamplingPreset;
  };
  forbiddenParams?: readonly string[];
  forbiddenWhenThinking?: readonly string[];
  stripParams?: readonly string[];
  thinking: ModelThinkingSpec;
  confidence: ModelSpecConfidence;
  source: string;
}

export interface ModelSpecTable {
  schemaVersion: number;
  unknownDefaults: {
    contextWindowTokens: number;
    maxOutputTokens: number;
  };
  specs: readonly ModelSpec[];
}

export interface NormalizedModelId {
  raw: string;
  normalizedId: string;
  thinkingVariant: boolean;
}

export interface OfficialCapabilityVerdict {
  vision: boolean;
  tools: boolean;
  thinking: boolean;
  confidence: ModelSpecConfidence | "unknown";
  specId?: string;
  family?: ModelSpecFamily;
}

const SPEC_TABLE = rawSpecTable as unknown as ModelSpecTable;
const COMPILED_SPECS: ReadonlyArray<{ spec: ModelSpec; regex: RegExp }> = SPEC_TABLE.specs.map(
  (spec) => ({
    spec,
    regex: new RegExp(spec.pattern, "i"),
  }),
);

export const MODEL_SPEC_TABLE: ModelSpecTable = SPEC_TABLE;
export const UNKNOWN_MODEL_CONTEXT_WINDOW_TOKENS = SPEC_TABLE.unknownDefaults.contextWindowTokens;
export const UNKNOWN_MODEL_MAX_OUTPUT_TOKENS = SPEC_TABLE.unknownDefaults.maxOutputTokens;

const VENDOR_PREFIX_RE =
  /^(?:(?:us|eu|ap|apac|global|ca|us-gov)\.)?(?:anthropic|meta|mistral|deepseek|google|openai|xai|amazon|cohere)\./i;
const BEDROCK_VERSION_SUFFIX_RE = /-v\d+:\d+$/i;
const KNOWN_TAG_SUFFIX_RE = /:(?:free|beta|extended|online|nitro|floor|thinking|exacto|fast|latest)$/i;

export function normalizeModelId(raw: string | undefined | null): NormalizedModelId {
  const original = String(raw ?? "").trim();
  let value = original.toLowerCase();
  if (!value) {
    return { raw: original, normalizedId: "", thinkingVariant: false };
  }
  value = value.split("?", 1)[0].split("#", 1)[0].trim();
  const slashIndex = value.lastIndexOf("/");
  if (slashIndex >= 0) {
    value = value.slice(slashIndex + 1);
  }
  value = value.replace(VENDOR_PREFIX_RE, "");
  value = value.replace(/@/g, "-");
  let thinkingVariant = false;
  while (true) {
    const tagMatch = KNOWN_TAG_SUFFIX_RE.exec(value);
    if (tagMatch) {
      if (tagMatch[0] === ":thinking") {
        thinkingVariant = true;
      }
      value = value.slice(0, -tagMatch[0].length);
      continue;
    }
    if (BEDROCK_VERSION_SUFFIX_RE.test(value)) {
      value = value.replace(BEDROCK_VERSION_SUFFIX_RE, "");
      continue;
    }
    break;
  }
  return { raw: original, normalizedId: value.trim(), thinkingVariant };
}

export function resolveModelSpec(rawModel: string | undefined | null): ModelSpec | undefined {
  const { normalizedId } = normalizeModelId(rawModel);
  if (!normalizedId) {
    return undefined;
  }
  for (const entry of COMPILED_SPECS) {
    if (entry.regex.test(normalizedId)) {
      return entry.spec;
    }
  }
  return undefined;
}

export function clampEffortForSpec(
  spec: ModelSpec | undefined,
  effort: string | undefined | null,
): string | undefined {
  const normalizedEffort = String(effort ?? "").trim().toLowerCase();
  if (!spec || !normalizedEffort) {
    return undefined;
  }
  const thinking = spec.thinking;
  const efforts = thinking.efforts;
  if (!efforts || efforts.length === 0) {
    return undefined;
  }
  if (efforts.includes(normalizedEffort)) {
    return normalizedEffort;
  }
  if (normalizedEffort === "none" || normalizedEffort === "off") {
    if (!thinking.canDisable) {
      return thinking.defaultEffort ?? efforts[0];
    }
    if (thinking.offValue && efforts.includes(thinking.offValue)) {
      return thinking.offValue;
    }
    return undefined;
  }
  if (normalizedEffort === "xhigh") {
    if (efforts.includes("high")) {
      return "high";
    }
    return efforts[efforts.length - 1];
  }
  if (normalizedEffort === "minimal") {
    if (efforts.includes("low")) {
      return "low";
    }
    return efforts[0];
  }
  if (normalizedEffort === "max" || normalizedEffort === "ultra") {
    return efforts[efforts.length - 1];
  }
  return thinking.defaultEffort && efforts.includes(thinking.defaultEffort)
    ? thinking.defaultEffort
    : efforts[0];
}

function clampNumericRange(value: unknown, range: readonly [number, number]): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.min(range[1], Math.max(range[0], value));
}

export function sanitizeRequestDefaultsForModel(
  defaults: Record<string, unknown> | undefined,
  rawModel: string | undefined | null,
  options?: { thinkingEnabled?: boolean },
): Record<string, unknown> {
  if (!defaults || typeof defaults !== "object") {
    return {};
  }
  const next: Record<string, unknown> = { ...defaults };
  const spec = resolveModelSpec(rawModel);
  if (!spec) {
    return next;
  }
  const toDelete = new Set<string>([
    ...(spec.forbiddenParams ?? []),
    ...(spec.stripParams ?? []),
  ]);
  const thinkingActive =
    options?.thinkingEnabled === true ||
    spec.thinking.wire === "always_on" ||
    (next.thinking !== undefined &&
      typeof next.thinking === "object" &&
      next.thinking !== null &&
      (next.thinking as Record<string, unknown>).type === "enabled");
  if (thinkingActive) {
    for (const key of spec.forbiddenWhenThinking ?? []) {
      toDelete.add(key);
    }
  }
  for (const key of toDelete) {
    delete next[key];
  }
  if (spec.exclusiveTemperatureTopP && "temperature" in next && "top_p" in next) {
    delete next.top_p;
  }
  if (spec.temperatureRange && "temperature" in next) {
    const clamped = clampNumericRange(next.temperature, spec.temperatureRange);
    if (clamped === undefined) {
      delete next.temperature;
    } else {
      next.temperature = clamped;
    }
  }
  if ("reasoning_effort" in next) {
    const clampedEffort = clampEffortForSpec(spec, String(next.reasoning_effort ?? ""));
    if (clampedEffort) {
      next.reasoning_effort = clampedEffort;
    } else {
      delete next.reasoning_effort;
    }
  }
  for (const key of ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const) {
    const value = next[key];
    if (typeof value === "number" && Number.isFinite(value) && value > spec.maxOutputTokens) {
      next[key] = spec.maxOutputTokens;
    }
  }
  return next;
}

export function officialCapability(rawModel: string | undefined | null): OfficialCapabilityVerdict {
  const spec = resolveModelSpec(rawModel);
  if (!spec) {
    return {
      vision: false,
      tools: false,
      thinking: false,
      confidence: "unknown",
    };
  }
  return {
    vision: spec.vision,
    tools: spec.tools,
    thinking: spec.thinking.supported,
    confidence: spec.confidence,
    specId: spec.id,
    family: spec.family,
  };
}
