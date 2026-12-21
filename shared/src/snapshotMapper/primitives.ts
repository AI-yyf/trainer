import type { ActiveWorkbenchView, CapabilityFlags, ComposerLanguage } from "../models";
import { asBoolean, asRawString, type BrowserTabLiveSummary } from "../snapshotMapperPrimitives";
import { isComposerLanguage } from "../types";

export function hasAnyPopulatedField<T extends object>(value: T, keys: readonly (keyof T)[]): boolean {
  return keys.some((key) => {
    const field = value[key];
    return Array.isArray(field) ? field.length > 0 : Boolean(field);
  });
}

export function mapCapabilities(
  raw: Record<string, unknown> | undefined,
  configured: boolean,
): CapabilityFlags {
  return {
    chat: asBoolean(raw?.chat) ?? configured,
    responses: asBoolean(raw?.responses) ?? false,
    vision: asBoolean(raw?.vision) ?? false,
    embeddings: asBoolean(raw?.embeddings) ?? false,
    tools: asBoolean(raw?.tools) ?? false,
    jsonSchema: asBoolean(raw?.jsonSchema ?? raw?.json_schema) ?? false,
    structuredOutput: asBoolean(raw?.structuredOutput ?? raw?.structured_output) ?? false,
    streaming: asBoolean(raw?.streaming) ?? configured,
    ...(typeof raw?.thinking === "boolean" ? { thinking: raw.thinking } : {}),
  };
}

export function formatTabDisplayLabel(tab: BrowserTabLiveSummary | null | undefined): string | undefined {
  if (!tab?.url) {
    return undefined;
  }
  const cleanTitle = tab.title?.trim();
  try {
    const parsed = new URL(tab.url);
    return cleanTitle ? `${cleanTitle} (${parsed.hostname})` : parsed.href;
  } catch {
    return cleanTitle || tab.url;
  }
}


export type UnknownRecord = Record<string, unknown>;

const COACH_SURFACE_NOISE_MARKERS = [
  "\uFFFD",
  "\u9227",
  "\u5053",
  "\u95B8",
  "\u9420",
  "\u5A11",
  "\u7F02",
  "\u6FDE",
  "\u745C",
  "\u7EF1",
  "\u9852",
  "\u9350",
] as const;

export function looksLikeCoachSurfaceNoise(value: string): boolean {
  if (!value) {
    return false;
  }
  if (/[\uE000-\uF8FF]/u.test(value)) {
    return true;
  }
  let markerHits = 0;
  for (const marker of COACH_SURFACE_NOISE_MARKERS) {
    if (value.includes(marker)) {
      markerHits += 1;
      if (markerHits >= 2) {
        return true;
      }
    }
  }
  return false;
}

export function coachSurfaceText(value: unknown): string | undefined {
  const text = asRawString(value);
  if (!text) return undefined;
  const normalized = text.trim().replace(/\s+/g, " ");
  return normalized && !looksLikeCoachSurfaceNoise(normalized) ? normalized : undefined;
}

export function formatTimestamp(value: string | undefined, emptyFallback = "Just now"): string {
  if (!value) {
    return emptyFallback;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function toComposerLanguage(value: string | undefined): ComposerLanguage | undefined {
  return isComposerLanguage(value) ? value : undefined;
}

export function normalizeConversationSourceView(
  value: string | undefined,
): ActiveWorkbenchView | undefined {
  return value === "coach" ||
    value === "plan" ||
    value === "resources" ||
    value === "training" ||
    value === "settings"
    ? value
    : undefined;
}

export function pickLiteral<T extends string>(
  value: string | undefined,
  allowed: ReadonlySet<T>,
): T | undefined {
  return value !== undefined && allowed.has(value as T) ? (value as T) : undefined;
}

export function pickLiteralOr<T extends string>(
  value: string | undefined,
  allowed: ReadonlySet<T>,
  fallback: T,
): T {
  return pickLiteral(value, allowed) ?? fallback;
}
