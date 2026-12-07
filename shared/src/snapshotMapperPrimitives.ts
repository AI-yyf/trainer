export interface BrowserTabLiveSummary {
  url: string;
  title: string;
  selection?: string;
  content?: string;
  anchor?: string;
}

export interface RedactedWorkspaceProviderSummary {
  configured?: boolean;
  name?: string;
  model?: string;
  protocol?: string;
  api_key_configured?: boolean;
  apiKeyConfigured?: boolean;
  capabilities?: Record<string, unknown>;
}

export interface MapSidecarSnapshotOptions {
  workspaceId: string;
  workspaceName: string;
  paired: boolean;
  needsPairing?: boolean;
  activeTab?: BrowserTabLiveSummary | null;
  workspaceProvider?: RedactedWorkspaceProviderSummary | null;
  normalizeText?: (value: unknown) => string | undefined;
  previewMode?: boolean;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function asRecordArray(value: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== undefined);
}

export function firstPresentRecordValue(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): unknown {
  if (!record) {
    return undefined;
  }
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      return record[key];
    }
  }
  return undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function asRawString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function hasOwn(value: unknown, key: PropertyKey): boolean {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);
}

export function asRawStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

export function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function toSnakeKey(camel: string): string {
  return camel.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

export function pickRawStr(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: string,
  snake = toSnakeKey(camel),
): string | undefined {
  return asRawString(record?.[snake]) ?? asRawString(record?.[camel]) ?? fallback;
}

export function pickRawStrArr(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: string[],
  snake = toSnakeKey(camel),
): string[] | undefined {
  return asRawStringArray(record?.[snake] ?? record?.[camel]) ?? fallback;
}

export function pickRawStrings<K extends string>(
  record: Record<string, unknown> | undefined,
  keys: readonly K[],
  fallback?: Partial<Record<K, string>>,
): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  for (const key of keys) {
    result[key] = pickRawStr(record, key, fallback?.[key]);
  }
  return result;
}

export function pickRawStringArrays<K extends string>(
  record: Record<string, unknown> | undefined,
  keys: readonly K[],
  fallback?: Partial<Record<K, string[]>>,
): Partial<Record<K, string[]>> {
  const result: Partial<Record<K, string[]>> = {};
  for (const key of keys) {
    result[key] = pickRawStrArr(record, key, fallback?.[key]);
  }
  return result;
}

export function pickStr(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: string,
  snake = toSnakeKey(camel),
): string | undefined {
  return asString(record?.[snake]) ?? asString(record?.[camel]) ?? fallback;
}

export function pickBool(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: boolean,
  snake = toSnakeKey(camel),
): boolean | undefined {
  return asBoolean(record?.[snake]) ?? asBoolean(record?.[camel]) ?? fallback;
}

export function pickNum(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: number,
  snake = toSnakeKey(camel),
): number | undefined {
  return asNumber(record?.[snake]) ?? asNumber(record?.[camel]) ?? fallback;
}

export function pickEnum<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback?: T,
): T | undefined {
  return value !== undefined && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

export function definedProps<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}
