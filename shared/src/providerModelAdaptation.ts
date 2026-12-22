/**
 * Model-aware capability guidance backed by the canonical `modelSpecs.json`.
 *
 * Keeps observed capability evidence separate from model-spec suggestions;
 * capability auto-enable rules live in `capabilityResolution.ts`.
 */

import { resolveModelSpec, type ModelSpecFamily } from "./modelSpecs";

export type ProviderModelFamily = ModelSpecFamily | "unknown";

type ProviderModelAdaptationConfidence = "known" | "inferred" | "unknown";

interface ProviderModelAdaptation {
  family: ProviderModelFamily;
  confidence: ProviderModelAdaptationConfidence;
  supportsTools: boolean;
  supportsVision: boolean;
  supportsThinking: boolean;
  /** Suggested starting effort when the protocol carries reasoning_effort. */
  suggestedEffort?: "low" | "medium" | "high";
  reason: string;
}

interface ProviderModelAdaptationInput {
  model: string;
  protocol?: string;
  baseUrl?: string;
  providerName?: string;
}

function normalized(value: string | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

function has(value: string, ...needles: string[]): boolean {
  return needles.some((needle) => value.includes(needle));
}

function toSuggestedEffort(raw: string | undefined): "low" | "medium" | "high" | undefined {
  if (raw === "low" || raw === "medium" || raw === "high") {
    return raw;
  }
  if (raw === "xhigh") {
    return "high";
  }
  if (raw === "minimal") {
    return "low";
  }
  return undefined;
}

export function inferProviderModelFamily(input: ProviderModelAdaptationInput): ProviderModelFamily {
  const model = normalized(input.model);
  if (model) {
    const spec = resolveModelSpec(model);
    if (spec) {
      return spec.family;
    }
  }
  const provider = normalized(input.providerName);
  const baseUrl = normalized(input.baseUrl);
  const haystack = `${model} ${provider} ${baseUrl}`;
  if (has(haystack, "deepseek")) return "deepseek";
  if (has(haystack, "claude", "anthropic")) return "anthropic";
  if (has(haystack, "glm", "zhipu", "bigmodel")) return "glm";
  if (has(haystack, "minimax")) return "minimax";
  if (has(haystack, "qwen", "qianwen", "dashscope", "tongyi")) return "qwen";
  if (has(haystack, "gemini", "google", "gemma")) return "gemini";
  if (has(haystack, "kimi", "moonshot")) return "kimi";
  if (has(haystack, "hunyuan")) return "hunyuan";
  if (has(haystack, "doubao", "volcengine", "ark.")) return "doubao";
  if (has(haystack, "grok", "x.ai", "xai")) return "xai";
  if (has(haystack, "llama", "meta-llama")) return "llama";
  if (has(haystack, "mistral", "codestral", "pixtral", "magistral")) return "mistral";
  if (has(haystack, "gpt", "openai", "o1", "o3", "o4", "chatgpt", "codex")) return "openai";
  return "unknown";
}

export function inferProviderModelAdaptation(
  input: ProviderModelAdaptationInput,
): ProviderModelAdaptation {
  const model = normalized(input.model);
  if (!model) {
    return {
      family: "unknown",
      confidence: "unknown",
      supportsTools: false,
      supportsVision: false,
      supportsThinking: false,
      reason: "No model selected yet.",
    };
  }
  const spec = resolveModelSpec(model);
  if (!spec) {
    return {
      family: inferProviderModelFamily(input),
      confidence: "unknown",
      supportsTools: false,
      supportsVision: false,
      supportsThinking: false,
      reason: "Unknown model family; keep capabilities off until a real test observes them.",
    };
  }
  return {
    family: spec.family,
    confidence: "known",
    supportsTools: spec.tools,
    supportsVision: spec.vision,
    supportsThinking: spec.thinking.supported,
    suggestedEffort: toSuggestedEffort(spec.thinking.defaultEffort) ?? "medium",
    reason: spec.source || `${spec.family} family specification.`,
  };
}

const NON_CHAT_MODEL_MARKERS = [
  "embed",
  "embedding",
  "tts",
  "whisper",
  "audio",
  "speech",
  "rerank",
  "moderation",
  "dall-e",
  "image",
  "video",
  "ocr",
  "decision",
];

export function isNonChatModel(model: string): boolean {
  const lower = model.trim().toLowerCase();
  if (!lower) return false;
  if (
    /(?:chat|assistant|instruct|coder|router|reason|llm)/i.test(lower) &&
    !/(?:embed|embedding|tts|whisper|rerank|moderation|dall-e)/i.test(lower)
  ) {
    return false;
  }
  return NON_CHAT_MODEL_MARKERS.some((marker) => lower.includes(marker));
}

/** Prefer an actual chat model from a fetched /models list. */
export function recommendProviderModel(
  models: readonly string[],
  input: Omit<ProviderModelAdaptationInput, "model">,
): string | undefined {
  const candidates = models
    .map((value) => value.trim())
    .filter(Boolean)
    .filter((value) => !isNonChatModel(value));
  if (candidates.length === 0) {
    return undefined;
  }
  const desiredFamily = inferProviderModelFamily({ ...input, model: "" });
  const sameFamily = candidates.filter(
    (value) => inferProviderModelFamily({ ...input, model: value }) === desiredFamily,
  );
  const pool = sameFamily.length > 0 ? sameFamily : candidates;
  const preferred = pool.find((value) => {
    const lower = value.toLowerCase();
    return !has(lower, "preview", "beta", "experimental");
  });
  return preferred ?? pool[0];
}
