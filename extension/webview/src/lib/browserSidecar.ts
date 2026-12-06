import { normalizeCoachOrientationRecord } from "../../../../shared/src/coachOrientationGovernance";
import { evaluateProviderModelPolicy } from "../../../../shared/src/providerModelPolicy";
import {
  applyProviderModelCatalog,
  mergeProviderModelTokenLimits,
  normalizeProviderModelTokenLimits,
  resolveProviderModelTokenState,
} from "../../../../shared/src/providerModelTokenLimits";
import {
  defaultCapabilitiesForProtocol,
  normalizeProviderProtocol,
  providerProtocolFamily,
} from "../../../../shared/src/providerProtocols";
import { normalizeProviderRequestDefaults } from "../../../../shared/src/providerRequestDefaults";
import { providerErrorHint } from "../../../../shared/src/providerStatus";
import { PROVIDER_TEMPLATE_PRESETS } from "../../../../shared/src/providerTemplateCatalog";
import { normalizeProviderCapabilityTruth } from "../../../../shared/src/providerTest";
import {
  normalizeProviderThinkingConfig,
  updateProviderThinking,
} from "../../../../shared/src/providerThinking";
import { mapResearchBriefAsset, type ResearchBriefView } from "../../../../shared/src/researchBrief";
import {
  normalizeResourceSearchMode,
  resourceSearchModeRequest,
  type ResourceSearchMode,
} from "../../../../shared/src/resourceSearch";
import {
  normalizeCustomSkillTrigger,
} from "../../../../shared/src/skillCatalog";
import {
  asBoolean,
  asNumber,
  asRawString as asString,
  asRawStringArray as asStringArray,
  asRecord,
  hasOwn,
  looksLikeCoachSurfaceNoise,
  mapCanonicalSidecarSnapshotToBootstrapData,
  mapConversationMessage,
  mapImplementationGuide,
  mapPrincipleNote,
  mapProjectAdaptationGuide,
  mapProjectIdeas,
  mapResourceSearchResult as normalizePreviewResourceSearchResult,
  mapSandboxPreview,
  toComposerLanguage,
} from "../../../../shared/src/snapshotMapper";
import { isComposerLanguage } from "../../../../shared/src/types";
import {
  browserPreviewCoachCopy,
  buildGoalAwarePreviewPlanPatch,
  isCompletedBrowserPreviewResourceIndex,
  resolveBrowserPreviewGoal,
  runBrowserPreviewAction,
  type BrowserPreviewBootstrap,
  type BrowserPreviewPatch,
} from "./browserPreviewActions";
import { resolveCopy } from "./i18n/copy";
import { createNeutralBootstrapData } from "./neutralBootstrap";
import type {
  BootstrapData,
  BrowserUploadResourceInput,
  CapabilityFlags,
  CoachSessionSummary,
  CoachSettingsRequest,
  ComposerLanguage,
  ConversationMessage,
  HostMessage,
  LatestTokenUsage,
  ProviderConfigView,
  ProviderLastTestResult,
  ProviderProtocol,
  ResourceRecord,
  ResourceSearchState,
  SessionMessageRequest,
  StreamCompleteEvent,
  StreamErrorEvent,
  ThinkingConfigInput,
  TurnMemoryUpdate,
} from "./types";
import {
  getInjectedBootstrapState,
  getPersistedState,
  persistBrowserPreviewProviderConfig,
} from "./vscode";
export { mapSandboxPreview, runBrowserPreviewAction };

const DEV_SIDECAR_PORT = 34891;
const DEV_SIDECAR_PORT_MAX = 34911;
const DEV_SIDECAR_HEALTH_TIMEOUT_MS = 700;
const DEV_WORKSPACE_ID_PREFIX = "trainer-web-preview";
const DEV_WORKSPACE_NAME = "Trainer Preview";
const MAX_BROWSER_UPLOADS = 100;
const PREVIEW_PROVIDER_SECRETS_STORAGE_KEY = "trainer:webview:preview:provider-secrets";
const PREVIEW_DEFAULT_PROVIDER_NAME = "custom-openai-compatible";
const PREVIEW_WORKSPACE_ID_STORAGE_KEY = "trainer:webview:preview:workspace-id";
const PREVIEW_LIVE_SESSION_ID_STORAGE_KEY = "trainer:webview:preview:live-session-id";
const PREVIEW_PROVIDER_MODEL_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const PREVIEW_FIXTURE_MODEL_OPTIONS = [
  "preview-chat",
  "preview-reasoning",
  "preview-vision",
] as const;
type BrowserPreviewActiveStream = {
  controller: AbortController;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  sidecarBaseUrl?: string;
  streamId?: string;
};

const activeBrowserPreviewStreams = new Map<string, BrowserPreviewActiveStream>();
let resolvedDevSidecarPort: number | undefined;
let sidecarProbePromise: Promise<string> | undefined;
let transientPreviewWorkspaceId: string | undefined;

export function registerBrowserPreviewStream(
  messageId: string,
  controller: AbortController,
  remote?: { sidecarBaseUrl: string; streamId: string },
): void {
  activeBrowserPreviewStreams.set(messageId, {
    controller,
    sidecarBaseUrl: remote?.sidecarBaseUrl,
    streamId: remote?.streamId,
  });
}

export function attachBrowserPreviewStreamReader(
  messageId: string,
  reader: ReadableStreamDefaultReader<Uint8Array>,
): void {
  const active = activeBrowserPreviewStreams.get(messageId);
  if (active) {
    active.reader = reader;
  }
}

export function releaseBrowserPreviewStream(messageId: string): void {
  activeBrowserPreviewStreams.delete(messageId);
}

const previewSteerQueue: string[] = [];
const PREVIEW_STEER_WINDOW_MS = 6000;

/** The preview page opted into a scripted reply that can be steered (`?steer=1`). */
function browserPreviewSteerable(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("steer") === "1";
  } catch {
    return false;
  }
}

/** `?steerHoldMs=<n>`: once steered, the scripted reply keeps running for n ms,
 *  as a slow model's next step would, before it goes on. */
function browserPreviewSteerHoldMs(): number {
  try {
    const raw = Number(new URLSearchParams(window.location.search).get("steerHoldMs"));
    return Number.isFinite(raw) && raw > 0 ? Math.min(raw, 600_000) : 0;
  } catch {
    return 0;
  }
}

/** The transcript a steered scripted turn leaves behind: the interjection sits
 *  between the learner's request and the reply, exactly where the sidecar
 *  records a real one, so the local echo is confirmed like a real turn's. */
function steeredFixtureTranscript(
  patch: FixturePreviewStatePatch,
  request: SessionMessageRequest,
  steerText: string,
  replyBody: string,
): ConversationMessage[] {
  const conversation = (patch.conversation ?? []).map((message) => ({ ...message }));
  const replyIndex = conversation.map((message) => message.role).lastIndexOf("assistant");
  if (replyIndex < 1) {
    return conversation;
  }
  const requestMessage = conversation[replyIndex - 1];
  conversation[replyIndex] = { ...conversation[replyIndex], body: replyBody };
  conversation.splice(replyIndex, 0, {
    id: `${requestMessage.id}-steer`,
    role: "user",
    author: requestMessage.author,
    body: steerText,
    sourceView: request.activeView,
    timestamp: requestMessage.timestamp,
  });
  return conversation;
}

/** Hand a learner interjection to the scripted reply that is streaming. */
export function steerBrowserPreviewStream(text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned || !browserPreviewSteerable() || activeBrowserPreviewStreams.size === 0) {
    return false;
  }
  previewSteerQueue.push(cleaned);
  return true;
}

export function cancelBrowserPreviewStream(messageId?: string): boolean {
  const active = messageId
    ? activeBrowserPreviewStreams.get(messageId)
    : Array.from(activeBrowserPreviewStreams.values())[0];
  if (!active) {
    return false;
  }
  if (active.sidecarBaseUrl && active.streamId && typeof fetch === "function") {
    // Abort only stops this browser's reader. Ask the local Sidecar to stop the
    // provider turn as well so a cancelled stream does not keep consuming work.
    void fetch(`${active.sidecarBaseUrl}/stream/cancel`, {
      method: "POST",
      headers: asJsonHeaders(),
      body: JSON.stringify({ stream_id: active.streamId }),
      keepalive: true,
    }).catch(() => undefined);
  }
  active.controller.abort();
  void active.reader?.cancel().catch(() => undefined);
  return true;
}
const INTERNAL_COACH_META_MARKERS = [
  "current coaching focus:",
  "current focus:",
  "current focus to continue:",
  "review rhythm:",
  "memory scope is",
  "preferred teaching asset:",
  "reusable teaching asset:",
  "resume the live thread around",
  "evidence to anchor on:",
  "build on the verified result:",
  "keep the blocker in view:",
  "coach confidence:",
  "this follows the teaching lane from",
  "reuse the saved teaching asset",
  "\u5f53\u524d\u805a\u7126\uff1a",
  "\u5f53\u524d\u805a\u7126\u70b9\uff1a",
  "\u590d\u4e60\u8282\u594f\uff1a",
  "\u8bb0\u5fc6\u8303\u56f4\u662f",
] as const;
const INTERNAL_COACH_META_LABELS = new Set([
  "project implementation",
  "idea implementation guidance",
  "project idea mining",
  "existing project adaptation",
  "project adaptation",
  "principle explanation",
  "review and reflection coaching",
  "plan and review rhythm",
  "next step after review",
  "task execution coaching",
  "next task coaching",
  "general coaching",
]);
function normalizeCoachSurfaceCandidate(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizeCoachSurfaceText(value: unknown): string | undefined {
  const text = asString(value);
  if (!text) {
    return undefined;
  }
  const paragraphs = text
    .split(/\n\s*\n/g)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const keptParagraphs: string[] = [];
  for (const paragraph of paragraphs) {
    const keptLines: string[] = [];
    for (const rawLine of paragraph.split(/\n+/g)) {
      const normalizedLine = normalizeCoachSurfaceCandidate(rawLine);
      const line = stripLeadingCoachMetaPrefix(normalizedLine);
      if (!line) {
        continue;
      }
      if (line === normalizedLine && isInternalCoachMeta(line)) {
        continue;
      }
      const keptFragments = line
        .split(/(?<=[.!?\u3002\uff01\uff1f])\s+/g)
        .map((fragment) => stripLeadingCoachMetaPrefix(fragment))
        .filter((fragment) => fragment && !isInternalCoachMeta(fragment));
      if (keptFragments.length === 0) {
        continue;
      }
      keptLines.push(keptFragments.join(" ").replace(/\s+([,.;:!?])/g, "$1").trim());
    }
    if (keptLines.length > 0) {
      keptParagraphs.push(keptLines.join("\n"));
    }
  }
  const cleaned = keptParagraphs.join("\n\n").trim();
  if (!cleaned) {
    return undefined;
  }
  const normalized = stripLeadingCoachMetaPrefix(cleaned) || undefined;
  if (!normalized || looksLikeCoachSurfaceNoise(normalized)) {
    return undefined;
  }
  return normalized;
}

function isInternalCoachMeta(value: string): boolean {
  const normalized = normalizeCoachSurfaceCandidate(value);
  if (!normalized) {
    return false;
  }
  const lowered = normalized.toLowerCase().replace(/^[-:*_#>\s]+|[-:*_#>\s]+$/g, "");
  if (INTERNAL_COACH_META_LABELS.has(lowered)) {
    return true;
  }
  return INTERNAL_COACH_META_MARKERS.some((marker) => lowered.includes(marker.toLowerCase()));
}

function stripLeadingCoachMetaPrefix(value: string): string {
  const normalized = normalizeCoachSurfaceCandidate(value);
  const matched = INTERNAL_COACH_META_MARKERS.find((marker) =>
    normalized.toLowerCase().startsWith(marker.toLowerCase()),
  );
  if (!matched) {
    return normalized;
  }
  return normalized.slice(matched.length).trim();
}
type PreviewProviderActionResult = {
  sessionId: string;
  messages: HostMessage[];
};
type PreviewProviderModelCache = {
  availableModels: string[];
  resolvedModel?: string;
  modelTokenLimits?: ProviderConfigView["modelTokenLimits"];
  modelListStatus: ProviderConfigView["modelListStatus"];
  modelListDetail?: string;
  cacheFetchedAt?: string;
  cacheExpiresAt?: string;
  cacheSource?: ProviderConfigView["cacheSource"];
  modelErrorCategory?: string;
  modelStatusCode?: number;
  modelRetryable?: boolean;
};
type PreviewProviderSecretsStore = {
  apiKeysByProvider: Record<string, string>;
  modelCachesByProvider: Record<string, PreviewProviderModelCache>;
  lastTestsByProviderModel: Record<string, ProviderLastTestResult>;
};

// Browser preview is a development harness. Keep credentials out of
// long-term storage (legacy localStorage copies are actively deleted), but
// mirror them into sessionStorage: a reload must not throw away the key and
// its verification, or every reopen forces a 20s+ re-check. sessionStorage
// clears with the tab, so nothing persists on disk or across sessions.
const PREVIEW_PROVIDER_SECRETS_SESSION_KEY = "trainer:webview:preview:provider-secrets";
let previewProviderSecretsInMemory: PreviewProviderSecretsStore = {
  apiKeysByProvider: {},
  modelCachesByProvider: {},
  lastTestsByProviderModel: {},
};
const previewFixtureConversationsBySession = new Map<string, ConversationMessage[]>();
const previewFixtureGoalsBySession = new Map<string, string>();
type FixturePreviewStatePatch = Partial<Pick<
  BootstrapData,
  | "conversation"
  | "task"
  | "coachFocus"
  | "coachingState"
  | "coachTurn"
>>;
type FixturePreviewReply = {
  body: string;
  summary: string;
  nextStep: string;
};
type FixturePreviewNextTaskResult = {
  goal: string;
  task?: BootstrapData["task"];
  reply: FixturePreviewReply;
};
type PreviewProviderDraftInput = {
  name?: string;
  protocol?: string;
  baseUrl?: string;
  model?: string;
  contextWindowTokens?: number | null;
  maxOutputTokens?: number | null;
  modelTokenLimits?: ProviderConfigView["modelTokenLimits"];
  credentialMode?: ProviderConfigView["credentialMode"];
  ignoreSystemProxy?: boolean;
  allowedModels?: string[];
  deniedModels?: string[];
  catalogModels?: string[];
  embeddingModel?: string;
  catalogSource?: ProviderConfigView["catalogSource"];
  cacheTtlSeconds?: number | null;
  apiKey?: string;
  capabilities?: ProviderConfigView["capabilities"] | Record<string, unknown>;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: ThinkingConfigInput | ProviderConfigView["thinkingConfig"];
};

const PREVIEW_THINKING_EFFORT_BUDGETS = {
  low: 2048,
  medium: 8192,
  high: 24576,
  xhigh: 49152,
} as const;

function normalizePreviewThinkingConfig(
  value: unknown,
  protocol?: ProviderProtocol | string,
): ProviderConfigView["thinkingConfig"] {
  const base = normalizeProviderThinkingConfig(value, protocol);
  const raw = asRecord(value);
  const rawMode = raw?.mode;
  const rawEffort = raw?.reasoningEffort ?? raw?.reasoning_effort;
  const normalizedProtocol = normalizeProviderProtocol(protocol);
  if (rawMode === "enabled" && rawEffort === "xhigh") {
    if (
      normalizedProtocol === "anthropic_messages" ||
      normalizedProtocol === "gemini_generate_content"
    ) {
      const budget =
        typeof base?.budgetTokens === "number" && base.budgetTokens > 0
          ? base.budgetTokens
          : PREVIEW_THINKING_EFFORT_BUDGETS.xhigh;
      return { mode: "enabled", budgetTokens: budget };
    }
    return {
      ...(base ?? { mode: "enabled" }),
      mode: "enabled",
      reasoningEffort: "xhigh" as NonNullable<ProviderConfigView["thinkingConfig"]>["reasoningEffort"],
    };
  }
  return base;
}

function normalizePreviewLatestTokenUsage(value: unknown): LatestTokenUsage | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const promptTokens = asNumber(rec.promptTokens ?? rec.prompt_tokens);
  const completionTokens = asNumber(rec.completionTokens ?? rec.completion_tokens);
  const cachedTokens = asNumber(rec.cachedTokens ?? rec.cached_tokens) ?? 0;
  const totalTokens =
    asNumber(rec.totalTokens ?? rec.total_tokens) ??
    ((promptTokens ?? 0) + (completionTokens ?? 0));
  if (promptTokens === undefined && completionTokens === undefined && totalTokens <= 0) {
    return undefined;
  }
  return {
    promptTokens: Math.max(0, Math.floor(promptTokens ?? 0)),
    completionTokens: Math.max(0, Math.floor(completionTokens ?? 0)),
    cachedTokens: Math.max(0, Math.floor(cachedTokens)),
    totalTokens: Math.max(0, Math.floor(totalTokens)),
    ...(asString(rec.model) ? { model: asString(rec.model) } : {}),
    ...(asString(rec.updatedAt ?? rec.updated_at)
      ? { updatedAt: asString(rec.updatedAt ?? rec.updated_at) }
      : {}),
  };
}

function normalizePreviewTurnMemoryUpdates(value: unknown): TurnMemoryUpdate[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const items: TurnMemoryUpdate[] = [];
  for (const entry of value) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const id = asString(rec.id)?.trim() ?? "";
    const content = asString(rec.content)?.trim() ?? "";
    if (!id || !content) continue;
    items.push({
      id,
      kind: asString(rec.kind)?.trim() || "preference",
      content,
      action: rec.action === "updated" ? "updated" : "added",
    });
  }
  return items.length > 0 ? items : undefined;
}

const STANDALONE_DEFAULT_PORT = 8765;
const PREVIEW_SIDECAR_TOKEN_STORAGE_KEY = "trainer:webview:preview:sidecar-token";

function previewSidecarPortOverride(): number | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const raw = new URLSearchParams(window.location.search).get("sidecarPort")?.trim();
  if (!raw || !/^\d{1,5}$/.test(raw)) {
    return undefined;
  }
  const port = Number(raw);
  return Number.isInteger(port) &&
    (port === STANDALONE_DEFAULT_PORT || (port >= DEV_SIDECAR_PORT && port <= DEV_SIDECAR_PORT_MAX))
    ? port
    : undefined;
}

function previewSidecarToken(): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const fromWindow = (window as Window & { __TRAINER_SIDECAR_TOKEN__?: unknown }).__TRAINER_SIDECAR_TOKEN__;
  if (typeof fromWindow === "string" && fromWindow.trim()) {
    return fromWindow.trim();
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const fromQuery = params.get("sidecarToken")?.trim() || params.get("token")?.trim();
    if (fromQuery) {
      window.sessionStorage.setItem(PREVIEW_SIDECAR_TOKEN_STORAGE_KEY, fromQuery);
      return fromQuery;
    }
    const stored = window.sessionStorage.getItem(PREVIEW_SIDECAR_TOKEN_STORAGE_KEY)?.trim();
    if (stored) {
      return stored;
    }
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
  return undefined;
}

function baseUrl(): string {
  const port = resolvedDevSidecarPort ?? previewSidecarPortOverride() ?? DEV_SIDECAR_PORT;
  return `http://127.0.0.1:${port}`;
}

/** Resolve the extension-managed sidecar port before a live preview request. */
export async function ensureBrowserPreviewSidecar(): Promise<string> {
  if (typeof window === "undefined" || window.__TRAINER_BROWSER_PREVIEW__ !== true) {
    return baseUrl();
  }
  if (isBrowserPreviewFixture()) {
    return baseUrl();
  }
  if (resolvedDevSidecarPort !== undefined) {
    return baseUrl();
  }
  if (sidecarProbePromise) {
    return sidecarProbePromise;
  }

  const override = previewSidecarPortOverride();
  const candidates = override
    ? [override]
    : [
        ...Array.from({ length: DEV_SIDECAR_PORT_MAX - DEV_SIDECAR_PORT + 1 }, (_, index) => DEV_SIDECAR_PORT + index),
        STANDALONE_DEFAULT_PORT,
      ];
  sidecarProbePromise = (async () => {
    for (const port of candidates) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), DEV_SIDECAR_HEALTH_TIMEOUT_MS);
      try {
        const probeToken = previewSidecarToken();
        const response = await fetch(`http://127.0.0.1:${port}/health`, { method: "GET", headers: probeToken ? { "x-trainer-token": probeToken } : undefined, signal: controller.signal });
        if (response.ok) {
          resolvedDevSidecarPort = port;
          return `http://127.0.0.1:${port}`;
        }
      } catch {
        // Probe the next extension-managed port.
      } finally {
        clearTimeout(timeoutId);
      }
    }
    throw previewRequestError("session", "sidecar unavailable");
  })();
  try {
    return await sidecarProbePromise;
  } finally {
    sidecarProbePromise = undefined;
  }
}

function previewWorkspaceId(): string {
  if (typeof window === "undefined") {
    return DEV_WORKSPACE_ID_PREFIX;
  }
  try {
    const existing = window.sessionStorage.getItem(PREVIEW_WORKSPACE_ID_STORAGE_KEY)?.trim();
    if (existing) {
      return existing;
    }
    const nextId = `${DEV_WORKSPACE_ID_PREFIX}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(PREVIEW_WORKSPACE_ID_STORAGE_KEY, nextId);
    return nextId;
  } catch {
    // Session storage can be blocked in an embedded browser; retain a per-page workspace instead.
    transientPreviewWorkspaceId ??= `${DEV_WORKSPACE_ID_PREFIX}-${Math.random().toString(36).slice(2, 10)}`;
    return transientPreviewWorkspaceId;
  }
}

function readStoredLivePreviewSessionId(): string | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  try {
    return window.sessionStorage.getItem(PREVIEW_LIVE_SESSION_ID_STORAGE_KEY)?.trim() || undefined;
  } catch {
    // Preview storage can be unavailable in embedded or privacy-restricted browser contexts.
    return undefined;
  }
}

function storeLivePreviewSessionId(sessionId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.sessionStorage.setItem(PREVIEW_LIVE_SESSION_ID_STORAGE_KEY, sessionId);
  } catch {
    // A live request still works when the browser cannot persist the resume anchor.
  }
}

export function browserPreviewSidecarHeaders(
  baseHeaders?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { ...(baseHeaders ?? {}) };
  const token = previewSidecarToken();
  if (token && !Object.keys(headers).some((key) => key.toLowerCase() === "x-trainer-token")) {
    headers["x-trainer-token"] = token;
  }
  return headers;
}

function asJsonHeaders(): HeadersInit {
  return browserPreviewSidecarHeaders({ "content-type": "application/json" });
}

export function browserUploadLimit(): number {
  return MAX_BROWSER_UPLOADS;
}

function resolvePreviewLanguage(): ComposerLanguage {
  const persisted = getPersistedState();
  return isComposerLanguage(persisted?.composerLanguage)
    ? persisted.composerLanguage
    : "en-US";
}

function previewText(english: string, chinese: string): string {
  return resolvePreviewLanguage() === "zh-CN" ? chinese : english;
}

function requireAllowedPreviewProviderModel(
  model: string,
  policy: Pick<ProviderConfigView, "allowedModels" | "deniedModels">,
): void {
  const evaluation = evaluateProviderModelPolicy(model, policy);
  if (evaluation.reason === "denied") {
    throw new Error(
      previewText(
        "This model is blocked for this connection. Choose another model or check the connection settings.",
        "这个模型已被当前连接禁用。请选择其他模型，或检查连接设置。",
      ),
    );
  }
  if (evaluation.reason === "not_allowed") {
    throw new Error(
      previewText(
        "This model is not available for this connection. Choose one of its allowed models or check the connection settings.",
        "这个模型不在当前连接可用的模型范围内。请选择允许使用的模型，或检查连接设置。",
      ),
    );
  }
}

type PreviewRequestFailureScope =
  | "session"
  | "bootstrap"
  | "send"
  | "resource_search"
  | "settings"
  | "models"
  | "provider_test"
  | "upload";
type PreviewFailureCategory = NonNullable<StreamErrorEvent["category"]> | "malformed_response";

const SAFE_PREVIEW_PROVIDER_ERROR_CATEGORIES = new Set([
  "invalid_key_or_permission",
  "invalid_api_key",
  "authentication_failed",
  "rate_limit",
  "timeout",
  "network",
  "network_error",
  "malformed_response",
  "model_unsupported",
  "model_not_supported",
  "model_not_found",
  "workspace_trust",
  "sidecar_unavailable",
  "empty_response",
  "reasoning_leak",
  "reasoning_budget_exhausted",
  "truncated_or_empty",
  "context_length_exceeded",
  "provider_error",
]);

function normalizePreviewProviderErrorCategory(value: unknown): string | undefined {
  const category = typeof value === "string" ? value.trim().toLowerCase() : undefined;
  return category && SAFE_PREVIEW_PROVIDER_ERROR_CATEGORIES.has(category) ? category : undefined;
}

function classifyPreviewRequestFailure(
  detail: string,
  statusCode: number | undefined,
  scope: PreviewRequestFailureScope,
): PreviewFailureCategory {
  const normalized = detail.toLowerCase();
  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /invalid[_\s-]?api[_\s-]?key|incorrect api key|unauthorized|forbidden/.test(normalized)
  ) {
    return "invalid_key_or_permission";
  }
  if (statusCode === 429 || /rate limit|too many requests/.test(normalized)) {
    return "rate_limit";
  }
  if (
    /model[_\s-]?(?:unsupported|not found)|unsupported model|does not exist.*model/.test(normalized) ||
    ((scope === "models" || scope === "provider_test") && statusCode === 404)
  ) {
    return "model_unsupported";
  }
  if (/malformed response|unexpected token|invalid json/.test(normalized)) {
    return "malformed_response";
  }
  if (statusCode === 408 || statusCode === 504 || /timed out|timeout|deadline exceeded/.test(normalized)) {
    return "timeout";
  }
  if (/network|fetch failed|econn|connection refused|dns/.test(normalized)) {
    return "network";
  }
  return "provider_error";
}

function previewFailureMessage(category: string | undefined): string {
  const language = resolvePreviewLanguage();
  return (
    providerErrorHint({ modelErrorCategory: category }, language) ??
    providerErrorHint({ modelErrorCategory: "network" }, language) ??
    previewText("This step did not finish. Check the connection and try again.", "这一步没有完成。检查连接后再试一次。")
  );
}

function previewProviderSuccessMessage(kind: "models" | "test"): string {
  const copy = resolveCopy(resolvePreviewLanguage());
  return kind === "models" ? copy.modelReady : copy.providerConnected;
}

function previewProviderResultDetail(
  kind: "models" | "test",
  ok: boolean,
  category: string | undefined,
): string {
  return ok ? previewProviderSuccessMessage(kind) : previewFailureMessage(category ?? "provider_error");
}

function previewRequestError(
  scope: PreviewRequestFailureScope,
  detail: string,
  statusCode?: number,
): Error {
  return new Error(previewFailureMessage(classifyPreviewRequestFailure(detail, statusCode, scope)));
}

function previewErrorDetail(error: unknown): string {
  return error instanceof Error ? error.message : "";
}

async function fetchPreview(
  input: RequestInfo | URL,
  init: RequestInit,
  scope: PreviewRequestFailureScope,
): Promise<Response> {
  try {
    const resolvedSidecarUrl = await ensureBrowserPreviewSidecar();
    const requestUrl = new URL(input.toString());
    if (requestUrl.hostname === "127.0.0.1" && requestUrl.port) {
      requestUrl.port = new URL(resolvedSidecarUrl).port;
    }
    const token = previewSidecarToken();
    if (token) {
      const headers = new Headers(init.headers);
      if (!headers.has("x-trainer-token")) {
        headers.set("x-trainer-token", token);
      }
      return await fetch(requestUrl, { ...init, headers });
    }
    return await fetch(requestUrl, init);
  } catch (error) {
    throw previewRequestError(scope, previewErrorDetail(error));
  }
}

async function throwPreviewHttpFailure(
  response: Response,
  scope: PreviewRequestFailureScope,
): Promise<never> {
  let detail = "";
  try {
    detail = await response.text();
  } catch {
    // The response body is only used to choose a safe recovery message.
  }
  throw previewRequestError(scope, detail, response.status);
}

async function readPreviewJson<T>(
  response: Response,
  scope: PreviewRequestFailureScope,
): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw previewRequestError(scope, "malformed response", response.status);
  }
}

function normalizePreviewRequestDefaults(
  provider: {
    name?: string;
    baseUrl?: string;
    model?: string;
  },
  requestDefaults: unknown,
): Record<string, unknown> {
  return normalizeProviderRequestDefaults(provider, requestDefaults);
}

function normalizePreviewBaseUrl(value: string | undefined): string {
  return (value ?? "").trim().replace(/\/+$/, "");
}

function requirePreviewProviderProtocol(value: string | undefined): ProviderProtocol {
  const protocol = normalizeProviderProtocol(value);
  if (!protocol) {
    throw new Error(
      previewText(
        "Select a chat protocol first. Unknown gateways are not assumed OpenAI-compatible.",
        "请先选择聊天协议。未知网关不会被默认成 OpenAI 兼容。",
      ),
    );
  }
  return protocol;
}

function hasSamePreviewCredentialTransport(
  current: Pick<ProviderConfigView, "baseUrl" | "protocol"> | undefined,
  draft: Pick<ProviderConfigView, "baseUrl" | "protocol">,
): boolean {
  if (!current) {
    return false;
  }
  return (
    normalizePreviewBaseUrl(current.baseUrl) === normalizePreviewBaseUrl(draft.baseUrl) &&
    normalizeProviderProtocol(current.protocol) === normalizeProviderProtocol(draft.protocol)
  );
}

function previewProviderSecrets(): PreviewProviderSecretsStore {
  if (
    typeof window !== "undefined" &&
    Object.keys(previewProviderSecretsInMemory.apiKeysByProvider).length === 0 &&
    Object.keys(previewProviderSecretsInMemory.lastTestsByProviderModel).length === 0
  ) {
    try {
      const raw = window.sessionStorage.getItem(PREVIEW_PROVIDER_SECRETS_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as PreviewProviderSecretsStore;
        previewProviderSecretsInMemory = {
          apiKeysByProvider: parsed.apiKeysByProvider ?? {},
          modelCachesByProvider: parsed.modelCachesByProvider ?? {},
          lastTestsByProviderModel: parsed.lastTestsByProviderModel ?? {},
        };
      }
    } catch {
      // Corrupt or unavailable session storage — start from the empty store.
    }
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(PREVIEW_PROVIDER_SECRETS_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in hardened preview environments.
    }
  }

  return {
    apiKeysByProvider: { ...previewProviderSecretsInMemory.apiKeysByProvider },
    modelCachesByProvider: { ...previewProviderSecretsInMemory.modelCachesByProvider },
    lastTestsByProviderModel: { ...previewProviderSecretsInMemory.lastTestsByProviderModel },
  };
}

function savePreviewProviderSecrets(next: PreviewProviderSecretsStore): void {
  previewProviderSecretsInMemory = {
    apiKeysByProvider: { ...next.apiKeysByProvider },
    modelCachesByProvider: { ...next.modelCachesByProvider },
    lastTestsByProviderModel: { ...next.lastTestsByProviderModel },
  };
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.setItem(
        PREVIEW_PROVIDER_SECRETS_SESSION_KEY,
        JSON.stringify(previewProviderSecretsInMemory),
      );
    } catch {
      // Storage may be unavailable in hardened preview environments.
    }
    try {
      window.localStorage.removeItem(PREVIEW_PROVIDER_SECRETS_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in hardened preview environments.
    }
  }
}

function previewProviderKey(input: {
  profileId?: string;
  name?: string;
  baseUrl?: string;
  protocol?: string;
}): string {
  const profileId = input.profileId?.trim();
  if (profileId) {
    return `profile:${profileId}`;
  }
  const name = input.name?.trim().toLowerCase() || "provider";
  const baseUrl = normalizePreviewBaseUrl(input.baseUrl).toLowerCase() || "base";
  const protocol = normalizeProviderProtocol(input.protocol);
  return `provider:${protocol ?? "unverified"}:${name}:${baseUrl}`;
}

function previewProviderModelKey(input: {
  profileId?: string;
  name?: string;
  baseUrl?: string;
  protocol?: string;
  model?: string;
}): string {
  const model = input.model?.trim().toLowerCase() || "model";
  return `${previewProviderKey(input)}:model:${model}`;
}

function persistedPreviewProviderRecord(): Record<string, unknown> | undefined {
  const persisted = getPersistedState();
  return asRecord(persisted?.previewProviderConfig);
}

function bootstrapPreviewProviderRecord(): Record<string, unknown> | undefined {
  const bootstrap = getInjectedBootstrapState<BootstrapData>();
  return asRecord(asRecord(bootstrap)?.providerConfig);
}

function activePreviewProviderRecord(): Record<string, unknown> | undefined {
  return persistedPreviewProviderRecord() ?? bootstrapPreviewProviderRecord();
}

function browserPreviewMayUseProtocolCapabilityDefaults(): boolean {
  if (typeof window === "undefined") {
    return true;
  }
  // Fail-closed: VS Code webview (acquireVsCodeApi present, no preview flag)
  // must never invent protocol defaults from this module.
  if (
    typeof window.acquireVsCodeApi === "function" &&
    window.__TRAINER_BROWSER_PREVIEW__ !== true
  ) {
    return false;
  }
  return true;
}

const UNVERIFIED_PREVIEW_CAPABILITIES: CapabilityFlags = {
  chat: false,
  responses: false,
  vision: false,
  embeddings: false,
  tools: false,
  jsonSchema: false,
  streaming: false,
  structuredOutput: false,
  thinking: false,
};

function previewProtocolCapabilityDefaults(
  protocol: ProviderProtocol | undefined,
): CapabilityFlags {
  if (!browserPreviewMayUseProtocolCapabilityDefaults()) {
    return { ...UNVERIFIED_PREVIEW_CAPABILITIES };
  }
  return defaultCapabilitiesForProtocol(protocol);
}

function normalizeCapabilityFlags(
  value: unknown,
  protocol: ProviderProtocol | undefined,
): ProviderConfigView["capabilities"] {
  const record = asRecord(value);
  const fallback = previewProtocolCapabilityDefaults(protocol);
  return {
    chat: asBoolean(record?.chat) ?? fallback.chat,
    responses: asBoolean(record?.responses) ?? fallback.responses,
    vision: asBoolean(record?.vision) ?? fallback.vision,
    embeddings: asBoolean(record?.embeddings) ?? fallback.embeddings,
    tools: asBoolean(record?.tools) ?? fallback.tools,
    jsonSchema: asBoolean(record?.jsonSchema) ?? fallback.jsonSchema,
    structuredOutput: asBoolean(record?.structuredOutput) ?? fallback.structuredOutput,
    streaming: asBoolean(record?.streaming) ?? fallback.streaming,
  };
}

function normalizeProviderProfiles(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({ ...item }));
}

function toModelListStatus(
  value: string | undefined,
  fallback: ProviderConfigView["modelListStatus"] = "idle",
): ProviderConfigView["modelListStatus"] {
  if (value === "loading" || value === "ready" || value === "error") {
    return value;
  }
  return fallback;
}

function asProviderLastTestResult(value: unknown): ProviderLastTestResult | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const checkedAt =
    asString(record.checkedAt) ?? asString(record.checked_at) ?? new Date().toISOString();
  const providerName = asString(record.providerName) ?? asString(record.provider_name) ?? "";
  const baseUrl = asString(record.baseUrl) ?? asString(record.base_url) ?? "";
  const model = asString(record.model) ?? "";
  const protocolText = asString(record.protocol);
  const protocol = protocolText ? normalizeProviderProtocol(protocolText) : undefined;
  if (!providerName || !baseUrl || !model) {
    return undefined;
  }
  const capabilityTruth = normalizeProviderCapabilityTruth(record);
  return {
    ok: asBoolean(record.ok) ?? false,
    status:
      asString(record.status) ?? (asBoolean(record.ok) ? "connected" : "failed"),
    detail: asString(record.detail) ?? "",
    checkedAt,
    workspaceId: asString(record.workspaceId) ?? asString(record.workspace_id),
    profileId:
      asString(record.profileId) ??
      asString(record.profile_id) ??
      asString(record.providerProfileId) ??
      asString(record.provider_profile_id),
    providerName,
    baseUrl,
    model,
    protocol,
    protocolFamily:
      asString(record.protocolFamily) ??
      asString(record.protocol_family) ??
      (protocol ? providerProtocolFamily(protocol) : undefined),
    errorCategory: asString(record.errorCategory) ?? asString(record.error_category),
    retryable: asBoolean(record.retryable),
    statusCode: asNumber(record.statusCode) ?? asNumber(record.status_code),
    responseLanguage:
      toComposerLanguage(asString(record.responseLanguage) ?? asString(record.response_language)),
    capabilityEvidence: capabilityTruth.capabilityEvidence,
    toolsReady: capabilityTruth.toolsReady,
    toolProbeStatus: capabilityTruth.toolProbeStatus,
    streamingReady: capabilityTruth.streamingReady,
    streamProbeStatus: capabilityTruth.streamProbeStatus,
  };
}

function isCompatiblePreviewLastTestResult(
  provider: Pick<ProviderConfigView, "name" | "baseUrl" | "model" | "protocol">,
  result: ProviderLastTestResult | undefined,
): boolean {
  if (!result) {
    return false;
  }
  const resultProtocol = result.protocol ? normalizeProviderProtocol(result.protocol) : undefined;
  return (
    result.providerName.trim().toLowerCase() === provider.name.trim().toLowerCase() &&
    normalizePreviewBaseUrl(result.baseUrl).toLowerCase() ===
      normalizePreviewBaseUrl(provider.baseUrl).toLowerCase() &&
    result.model.trim().toLowerCase() === provider.model.trim().toLowerCase() &&
    (!resultProtocol || resultProtocol === normalizeProviderProtocol(provider.protocol))
  );
}

function buildPreviewProviderDashboard(
  currentProfile: Record<string, unknown> | undefined,
  profiles: Array<Record<string, unknown>>,
  fallback: unknown,
  diagnostics: string[] | undefined,
): Record<string, unknown> | undefined {
  const base = asRecord(fallback);
  const next: Record<string, unknown> = {
    ...(base ?? {}),
    currentProfile: currentProfile ? { ...currentProfile } : base?.currentProfile,
    templateCount: asNumber(base?.templateCount ?? base?.template_count) ?? 0,
    taskBindingCount: asNumber(base?.taskBindingCount ?? base?.task_binding_count) ?? 0,
    diagnostics: diagnostics ?? asStringArray(base?.diagnostics) ?? [],
    profileCount: profiles.length,
  };
  return next;
}

function buildPreviewProviderView(value: unknown): ProviderConfigView | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  const protocol = normalizeProviderProtocol(asString(record.protocol));
  const name = asString(record.name) ?? "";
  const baseUrl = normalizePreviewBaseUrl(asString(record.baseUrl));
  const model = asString(record.model) ?? "";
  const profileId = asString(record.profileId) ?? undefined;
  const profiles = normalizeProviderProfiles(record.providerProfiles);
  const providerKey = previewProviderKey({
    profileId,
    name,
    baseUrl,
    protocol,
  });
  const providerModelKey = previewProviderModelKey({
    profileId,
    name,
    baseUrl,
    protocol,
    model,
  });
  const secretStore = previewProviderSecrets();
  const cache = secretStore.modelCachesByProvider[providerKey];
  const inlineModels = asStringArray(record.availableModels) ?? [];
  const availableModels = Array.from(
    new Set([...inlineModels, ...(cache?.availableModels ?? [])].filter(Boolean)),
  );
  const capabilities = normalizeCapabilityFlags(record.capabilities, protocol);
  const lastTest =
    asProviderLastTestResult(record.lastTestResult) ??
    secretStore.lastTestsByProviderModel[providerModelKey];
  const cachedModelTokenLimits = cache?.modelTokenLimits;
  const inlineModelTokenLimits = record.modelTokenLimits as ProviderConfigView["modelTokenLimits"];
  const effectiveModelTokenLimits = mergeProviderModelTokenLimits(
    inlineModelTokenLimits,
    cachedModelTokenLimits,
  );
  const activeProfile =
    profiles.find((item) => asString(item.id) === profileId) ??
    profiles[0];
  const requestDefaults = normalizePreviewRequestDefaults(
    { name, baseUrl, model },
    record.requestDefaults,
  );
  const thinkingConfig = normalizePreviewThinkingConfig(
    record.thinkingConfig ?? record.requestDefaults,
    protocol,
  );
  const tokenState = resolveProviderModelTokenState(
    {
      model,
      contextWindowTokens: asNumber(record.contextWindowTokens),
      maxOutputTokens: asNumber(record.maxOutputTokens),
      modelTokenLimits: effectiveModelTokenLimits,
    },
    model,
    {
      modelTokenLimits: effectiveModelTokenLimits,
      hasModelTokenLimits: hasOwn(record, "modelTokenLimits") || Boolean(cachedModelTokenLimits),
      contextWindowTokens: asNumber(record.contextWindowTokens),
      maxOutputTokens: asNumber(record.maxOutputTokens),
      hasContextWindowTokens: hasOwn(record, "contextWindowTokens"),
      hasMaxOutputTokens: hasOwn(record, "maxOutputTokens"),
    },
  );

  return {
    configured: Boolean(name && baseUrl && model),
    name,
    baseUrl,
    model,
    contextWindowTokens: tokenState.contextWindowTokens,
    maxOutputTokens: tokenState.maxOutputTokens,
    apiKeyConfigured:
      Boolean(secretStore.apiKeysByProvider[providerKey]?.trim()) ||
      (isBrowserPreviewFixture() && asBoolean(record.apiKeyConfigured) === true),
    capabilities,
    requestDefaults,
    thinkingConfig,
    protocol,
    ignoreSystemProxy: asBoolean(record.ignoreSystemProxy) ?? false,
    protocolFamily:
      asString(record.protocolFamily) ?? providerProtocolFamily(protocol),
    credentialMode:
      asString(record.credentialMode) === "workspace_secret"
        ? "workspace_secret"
        : "ui_proxy",
    allowedModels:
      asStringArray(record.allowedModels) ??
      asStringArray(activeProfile?.allowedModels) ??
      undefined,
    deniedModels:
      asStringArray(record.deniedModels) ??
      asStringArray(activeProfile?.deniedModels) ??
      undefined,
    catalogModels:
      asStringArray(record.catalogModels) ??
      asStringArray(activeProfile?.catalogModels) ??
      undefined,
    modelAliases:
      (asRecord(record.modelAliases) as Record<string, string> | undefined) ??
      (asRecord(activeProfile?.modelAliases) as Record<string, string> | undefined) ??
      undefined,
    profileId,
    profileLabel:
      asString(record.profileLabel) ??
      asString(activeProfile?.label) ??
      (name || undefined),
    profileMode: asString(record.profileMode) ?? asString(activeProfile?.mode) ?? undefined,
    profileCount:
      asNumber(record.profileCount) ?? (profiles.length > 0 ? profiles.length : undefined),
    availableModels,
    resolvedModel:
      asString(record.resolvedModel) ??
      cache?.resolvedModel ??
      (model || undefined),
    modelCapabilities:
      (asRecord(record.modelCapabilities) as Record<string, ProviderConfigView["capabilities"]>) ??
      undefined,
    modelTokenLimits: tokenState.modelTokenLimits,
    taskBindings:
      (asRecord(record.taskBindings) as Record<string, unknown> | undefined) ??
      (asRecord(activeProfile?.taskBindings) as Record<string, unknown> | undefined) ??
      undefined,
    embeddingModel:
      asString(record.embeddingModel) ??
      asString(activeProfile?.embeddingModel) ??
      undefined,
    catalogSource:
      (asString(record.catalogSource) as ProviderConfigView["catalogSource"] | undefined) ??
      (asString(activeProfile?.catalogSource) as ProviderConfigView["catalogSource"] | undefined) ??
      undefined,
    cacheTtlSeconds:
      asNumber(record.cacheTtlSeconds) ??
      asNumber(activeProfile?.cacheTtlSeconds) ??
      undefined,
    modelListStatus: toModelListStatus(
      asString(record.modelListStatus) ?? cache?.modelListStatus,
      availableModels.length > 0 ? "ready" : "idle",
    ),
    modelListDetail: asString(record.modelListDetail) ?? cache?.modelListDetail,
    cacheFetchedAt: asString(record.cacheFetchedAt) ?? cache?.cacheFetchedAt,
    cacheExpiresAt: asString(record.cacheExpiresAt) ?? cache?.cacheExpiresAt,
    cacheSource:
      (asString(record.cacheSource) as ProviderConfigView["cacheSource"] | undefined) ??
      cache?.cacheSource,
    modelErrorCategory:
      asString(record.modelErrorCategory) ?? cache?.modelErrorCategory,
    modelStatusCode:
      asNumber(record.modelStatusCode) ?? cache?.modelStatusCode,
    modelRetryable:
      asBoolean(record.modelRetryable) ?? cache?.modelRetryable,
    workspaceSecretConfigured: asBoolean(record.workspaceSecretConfigured),
    protocolDiagnostic: asRecord(record.protocolDiagnostic) ?? undefined,
    taskBindingDiagnostics:
      Array.isArray(record.taskBindingDiagnostics) &&
      record.taskBindingDiagnostics.every((item) => Boolean(asRecord(item)))
        ? (record.taskBindingDiagnostics as Array<Record<string, unknown>>)
        : undefined,
    modelDiagnostics:
      Array.isArray(record.modelDiagnostics) &&
      record.modelDiagnostics.every((item) => Boolean(asRecord(item)))
        ? (record.modelDiagnostics as Array<Record<string, unknown>>)
        : undefined,
    modelTest: asRecord(record.modelTest) ?? undefined,
    modelListing: asRecord(record.modelListing) ?? undefined,
    diagnostics: asStringArray(record.diagnostics) ?? undefined,
    warnings: asStringArray(record.warnings) ?? undefined,
    profileHistory:
      Array.isArray(record.profileHistory) &&
      record.profileHistory.every((item) => Boolean(asRecord(item)))
        ? (record.profileHistory as Array<Record<string, unknown>>)
        : undefined,
    providerProfiles: profiles.length > 0 ? profiles : undefined,
    providerDashboard: buildPreviewProviderDashboard(
      activeProfile,
      profiles,
      record.providerDashboard,
      asStringArray(record.diagnostics) ?? undefined,
    ),
    lastTestResult: isCompatiblePreviewLastTestResult(
      {
        name,
        baseUrl,
        model,
        protocol,
      },
      lastTest,
    )
      ? lastTest
      : undefined,
  };
}

function buildPreviewProviderOverride() {
  const storedProvider = buildPreviewProviderView(activePreviewProviderRecord());
  if (!storedProvider?.configured) {
    return undefined;
  }
  const transport = buildPreviewProviderTransport(storedProvider);
  return transport
    ? {
        ...transport,
        view: storedProvider,
      }
    : undefined;
}

function buildPreviewProviderTransport(
  providerConfig: ProviderConfigView,
  apiKeyOverride?: string,
) {
  const providerKey = previewProviderKey({
    profileId: providerConfig.profileId,
    name: providerConfig.name,
    baseUrl: providerConfig.baseUrl,
    protocol: providerConfig.protocol,
  });
  const apiKey = apiKeyOverride?.trim() || previewProviderSecrets().apiKeysByProvider[providerKey]?.trim() || undefined;
  return {
    apiKey,
    provider: {
      name: providerConfig.name,
      baseUrl: providerConfig.baseUrl,
      model: providerConfig.model,
      contextWindowTokens: providerConfig.contextWindowTokens,
      maxOutputTokens: providerConfig.maxOutputTokens,
      modelTokenLimits: providerConfig.modelTokenLimits,
      protocol: providerConfig.protocol,
      apiKeyRef: `${providerKey}.default`,
      ignoreSystemProxy: Boolean(providerConfig.ignoreSystemProxy),
      requestDefaults: normalizePreviewRequestDefaults(providerConfig, providerConfig.requestDefaults),
      capabilities: providerConfig.capabilities,
    },
  };
}

function buildPreviewProfileRecord(
  input: {
    id: string;
    label: string;
    name: string;
    protocol: ProviderProtocol;
    baseUrl: string;
    model: string;
    availableModels: string[];
    contextWindowTokens?: number;
    maxOutputTokens?: number;
    modelTokenLimits?: ProviderConfigView["modelTokenLimits"];
    capabilities: ProviderConfigView["capabilities"];
    requestDefaults?: Record<string, unknown>;
    mode?: string;
    credentialMode?: ProviderConfigView["credentialMode"];
  ignoreSystemProxy?: boolean;
    modelAliases?: ProviderConfigView["modelAliases"];
    taskBindings?: ProviderConfigView["taskBindings"];
    allowedModels?: string[];
    deniedModels?: string[];
    embeddingModel?: string;
    catalogSource?: ProviderConfigView["catalogSource"];
    cacheTtlSeconds?: number;
    thinkingConfig?: ProviderConfigView["thinkingConfig"];
  },
): Record<string, unknown> {
  const requestDefaults = normalizePreviewRequestDefaults(input, input.requestDefaults);
  return {
    id: input.id,
    label: input.label,
    name: input.name,
    protocol: input.protocol,
    mode: input.mode ?? "direct",
    credentialMode: input.credentialMode ?? "ui_proxy",
    ignoreSystemProxy: Boolean(input.ignoreSystemProxy),
    baseUrl: input.baseUrl,
    apiKeyRef: `${input.id}.default`,
    model: input.model,
    availableModels: Array.from(new Set(input.availableModels.filter(Boolean))),
    contextWindowTokens: input.contextWindowTokens,
    maxOutputTokens: input.maxOutputTokens,
    modelTokenLimits: input.modelTokenLimits,
    capabilities: input.capabilities,
    requestDefaults,
    thinkingConfig: input.thinkingConfig,
    modelAliases: input.modelAliases ?? {},
    taskBindings: input.taskBindings ?? {},
    allowedModels: input.allowedModels ?? [],
    deniedModels: input.deniedModels ?? [],
    embeddingModel: input.embeddingModel,
    catalogSource: input.catalogSource ?? "provider_live",
    cacheTtlSeconds: input.cacheTtlSeconds,
  };
}

export function browserPreviewProviderRequestOverride() {
  const override = buildPreviewProviderOverride();
  if (!override) {
    return undefined;
  }
  return {
    provider: override.provider,
    apiKey: override.apiKey,
  };
}

function buildPreviewProviderPatch(
  providerConfig: ProviderConfigView,
): Partial<BootstrapData> {
  return {
    // The preview sidecar transport and a tested model are different facts.
    // Preserve the transport state supplied by bootstrap; Settings derives
    // model readiness exclusively from ProviderConfig.lastTestResult.
    providerConfig,
  };
}

function buildPreviewProviderResult(
  sessionId: string,
  providerConfig: ProviderConfigView,
  status: { tone: "info" | "success" | "error"; message: string },
): PreviewProviderActionResult {
  return {
    sessionId,
    messages: [
      {
        type: "state/patch",
        payload: buildPreviewProviderPatch(providerConfig),
      },
      {
        type: "operation/status",
        payload: status,
      },
    ],
  };
}

function uniquePreviewProfileId(
  name: string,
  profiles: Array<Record<string, unknown>>,
): string {
  const base =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "provider";
  const taken = new Set(
    profiles
      .map((item) => asString(item.id)?.trim())
      .filter((item): item is string => Boolean(item)),
  );
  if (!taken.has(base)) {
    return base;
  }
  let index = 2;
  while (taken.has(`${base}-${index}`)) {
    index += 1;
  }
  return `${base}-${index}`;
}

function storePreviewProviderApiKey(
  providerConfig: Pick<ProviderConfigView, "profileId" | "name" | "baseUrl" | "protocol">,
  apiKey: string | undefined,
): void {
  if (apiKey === undefined) {
    return;
  }
  const next = previewProviderSecrets();
  const providerKey = previewProviderKey(providerConfig);
  if (apiKey.trim()) {
    next.apiKeysByProvider[providerKey] = apiKey.trim();
  } else {
    delete next.apiKeysByProvider[providerKey];
  }
  savePreviewProviderSecrets(next);
}

function storePreviewProviderLastTest(
  providerConfig: Pick<ProviderConfigView, "profileId" | "name" | "baseUrl" | "protocol" | "model">,
  result: ProviderLastTestResult,
): void {
  const next = previewProviderSecrets();
  next.lastTestsByProviderModel[previewProviderModelKey(providerConfig)] = result;
  savePreviewProviderSecrets(next);
}

function storePreviewProviderModelCache(
  providerConfig: Pick<ProviderConfigView, "profileId" | "name" | "baseUrl" | "protocol">,
  cache: PreviewProviderModelCache,
): void {
  const next = previewProviderSecrets();
  next.modelCachesByProvider[previewProviderKey(providerConfig)] = cache;
  savePreviewProviderSecrets(next);
}

function clearPreviewProviderSecrets(): void {
  previewProviderSecretsInMemory = {
    apiKeysByProvider: {},
    modelCachesByProvider: {},
    lastTestsByProviderModel: {},
  };
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(PREVIEW_PROVIDER_SECRETS_STORAGE_KEY);
    } catch {
      // Storage may be unavailable in hardened preview environments.
    }
  }
}

function buildPreviewProviderStatusResult(
  sessionId: string,
  status: { tone: "info" | "success" | "error"; message: string },
): PreviewProviderActionResult {
  return {
    sessionId,
    messages: [
      {
        type: "operation/status",
        payload: status,
      },
    ],
  };
}

function buildPreviewDraftProvider(
  draft: PreviewProviderDraftInput,
  current?: ProviderConfigView,
): ProviderConfigView {
  const protocol = normalizeProviderProtocol(draft.protocol ?? current?.protocol);
  const name = draft.name?.trim() || current?.name?.trim() || PREVIEW_DEFAULT_PROVIDER_NAME;
  const baseUrl = normalizePreviewBaseUrl(
    draft.baseUrl !== undefined ? draft.baseUrl : current?.baseUrl,
  );
  const model = draft.model !== undefined ? draft.model.trim() : current?.model ?? "";
  const sameTransportAsCurrent = Boolean(
    current &&
      protocol === normalizeProviderProtocol(current.protocol) &&
      baseUrl === normalizePreviewBaseUrl(current.baseUrl),
  );
  const draftAvailableModels =
    draft.catalogModels ?? (sameTransportAsCurrent ? current?.availableModels : undefined) ?? [];
  const draftCatalogModels =
    draft.catalogModels ?? (sameTransportAsCurrent ? current?.catalogModels : undefined) ?? [];
  const provider = buildPreviewProviderView({
    ...(current ?? {}),
    configured: false,
    name,
    baseUrl,
    model,
    protocol,
    availableModels: draftAvailableModels,
    catalogModels: draftCatalogModels,
    allowedModels: draft.allowedModels ?? current?.allowedModels,
    deniedModels: draft.deniedModels ?? current?.deniedModels,
    capabilities: draft.capabilities ?? current?.capabilities,
    requestDefaults: draft.requestDefaults ?? current?.requestDefaults,
    ignoreSystemProxy:
      typeof draft.ignoreSystemProxy === "boolean"
        ? draft.ignoreSystemProxy
        : Boolean(current?.ignoreSystemProxy),
    thinkingConfig:
      draft.thinkingConfig ?? (sameTransportAsCurrent ? current?.thinkingConfig : undefined),
  });
  if (!provider) {
    throw new Error("Preview provider draft could not be prepared.");
  }
  return provider;
}

function buildPreviewDraftModelResult(
  sessionId: string,
  current: ProviderConfigView | undefined,
  refreshed: { detail?: string; provider: ProviderConfigView; ok: boolean },
): PreviewProviderActionResult {
  const baseProvider =
    current ??
    buildPreviewProviderView({
      configured: false,
      name: "",
      baseUrl: "",
      model: "",
      protocol: "openai_chat_completions_compatible",
      capabilities: previewProtocolCapabilityDefaults("openai_chat_completions_compatible"),
      availableModels: [],
    });
  if (!baseProvider) {
    throw new Error("Preview provider draft model refresh could not preserve provider state.");
  }
  const draftProtocol = normalizeProviderProtocol(refreshed.provider.protocol);
  const draftListing = {
    source: "draft",
    name: refreshed.provider.name,
    baseUrl: refreshed.provider.baseUrl,
    protocol: draftProtocol,
    protocolFamily: providerProtocolFamily(draftProtocol),
    model: refreshed.provider.model,
    availableModels: refreshed.provider.availableModels,
    resolvedModel: refreshed.provider.resolvedModel,
    modelTokenLimits: refreshed.provider.modelTokenLimits,
    fetchedAt: refreshed.provider.cacheFetchedAt,
    errorCategory: refreshed.provider.modelErrorCategory,
    retryable: refreshed.provider.modelRetryable,
    statusCode: refreshed.provider.modelStatusCode,
    status: refreshed.provider.modelListStatus,
  };
  const providerConfig = {
    ...baseProvider,
    availableModels: baseProvider.configured
      ? baseProvider.availableModels
      : refreshed.provider.availableModels,
    modelListStatus: refreshed.provider.modelListStatus,
    modelListDetail: refreshed.provider.modelListDetail,
    cacheFetchedAt: refreshed.provider.cacheFetchedAt,
    cacheExpiresAt: refreshed.provider.cacheExpiresAt,
    cacheSource: refreshed.provider.cacheSource,
    modelErrorCategory: refreshed.provider.modelErrorCategory,
    modelStatusCode: refreshed.provider.modelStatusCode,
    modelRetryable: refreshed.provider.modelRetryable,
    modelListing: draftListing,
  };
  return {
    sessionId,
    messages: [
      {
        type: "state/patch",
        payload: { providerConfig },
      },
      {
        type: "operation/status",
        payload: {
          tone: refreshed.ok ? "success" : "error",
          message:
            refreshed.detail ??
            previewText("Model refresh completed.", "模型列表已刷新。"),
        },
      },
    ],
  };
}

function clearPreviewProviderRuntimeState(providerKey: string): void {
  const next = previewProviderSecrets();
  delete next.apiKeysByProvider[providerKey];
  delete next.modelCachesByProvider[providerKey];
  for (const key of Object.keys(next.lastTestsByProviderModel)) {
    if (key.startsWith(`${providerKey}:model:`)) {
      delete next.lastTestsByProviderModel[key];
    }
  }
  savePreviewProviderSecrets(next);
}

function upsertPreviewProfile(
  profiles: Array<Record<string, unknown>>,
  profile: Record<string, unknown>,
): Array<Record<string, unknown>> {
  const profileId = asString(profile.id)?.trim();
  if (!profileId) {
    return profiles;
  }
  const next = profiles.map((item) => ({ ...item }));
  const existingIndex = next.findIndex((item) => asString(item.id)?.trim() === profileId);
  if (existingIndex >= 0) {
    next.splice(existingIndex, 1, { ...profile });
    return next;
  }
  return [{ ...profile }, ...next];
}

function appendPreviewProfileHistory(
  history: Array<Record<string, unknown>> | undefined,
  fromProfileId: string | undefined,
  toProfileId: string,
  reason: string,
): Array<Record<string, unknown>> {
  return [
    {
      entryId: `history-${Date.now()}`,
      fromProfileId,
      toProfileId,
      reason,
      timestamp: new Date().toISOString(),
    },
    ...(history ?? []).map((item) => ({ ...item })),
  ].slice(0, 20);
}

import { isBrowserPreviewFixtureMode } from "./browserPreviewMode";
export { isBrowserPreviewFixtureMode };

function isBrowserPreviewFixture(): boolean {
  return isBrowserPreviewFixtureMode();
}

function compactPreviewGoal(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= 120) {
    return normalized;
  }
  return `${normalized.slice(0, 119).trimEnd()}...`;
}

function looksLikePreviewGoal(value: string): boolean {
  const normalized = value.toLowerCase();
  return [
    "i want",
    "i'd like",
    "want to learn",
    "want to build",
    "my goal",
    "learn ",
    "build ",
    "make ",
    "start ",
    "become ",
    "想学",
    "想做",
    "我要",
    "我想",
    "帮我",
    "做一个",
    "做个",
    "学会",
    "入门",
    "想在",
    "目标",
    "希望",
  ].some((marker) => normalized.includes(marker));
}

function fixturePreviewTimestamp(language: ComposerLanguage): string {
  switch (language) {
    case "zh-CN":
      return "刚刚";
    case "es-ES":
      return "Ahora mismo";
    case "fr-FR":
      return "A l'instant";
    case "de-DE":
      return "Gerade eben";
    case "ja-JP":
      return "たった今";
    case "ko-KR":
      return "방금";
    case "pt-BR":
      return "Agora mesmo";
    case "en-US":
    default:
      return "Just now";
  }
}

function resolveFixturePreviewGoal(request: SessionMessageRequest, sessionId: string): string {
  const candidate = compactPreviewGoal(request.text);
  const saved = previewFixtureGoalsBySession.get(sessionId);
  if (looksLikePreviewGoal(candidate)) {
    previewFixtureGoalsBySession.set(sessionId, candidate);
    return candidate;
  }
  if (saved) {
    return saved;
  }
  return browserPreviewCoachCopy(request.responseLanguage ?? resolvePreviewLanguage()).fallbackGoal;
}

/** §十五: fixture-preview copy in eight languages (no zh/en binary). */
const FIXTURE_PREVIEW_TEXT: Record<string, Record<ComposerLanguage, string>> = {
  "已经看到附图。先说图里实际有什么、哪里不清楚，再给最小下一步。": {
    "zh-CN": "已经看到附图。先说图里实际有什么、哪里不清楚，再给最小下一步。",
    "en-US": "Inspect the attached image. First say what is actually visible and what is unclear, then give the smallest next step.",
    "es-ES": "He visto la imagen adjunta. Di primero qué se ve realmente y qué no está claro, y da el siguiente paso más pequeño.",
    "fr-FR": "J’ai vu l’image jointe. Dites d’abord ce qui est réellement visible et ce qui manque de clarté, puis donnez la plus petite étape suivante.",
    "de-DE": "Ich habe das angehängte Bild gesehen. Sage zuerst, was wirklich zu sehen ist und was unklar ist, und gib dann den kleinsten nächsten Schritt.",
    "ja-JP": "添付画像を確認しました。まず実際に何が見えるか、どこが不明瞭かを述べ、次に最小の次のステップを出してください。",
    "ko-KR": "첨부한 이미지를 확인했습니다. 먼저 실제로 보이는 것과 불명확한 부분을 말한 뒤 가장 작은 다음 단계를 주세요.",
    "pt-BR": "Vi a imagem anexada. Diga primeiro o que realmente aparece e o que não está claro e dê o menor próximo passo.",
  },
  "本地预览已记录这次计划解释讨论；正式计划保持不变。": {
    "zh-CN": "本地预览已记录这次计划解释讨论；正式计划保持不变。",
    "en-US": "The local preview recorded this plan explanation; the formal plan is unchanged.",
    "es-ES": "La vista previa local registró esta explicación del plan; el plan formal no cambia.",
    "fr-FR": "L’aperçu local a enregistré cette explication de plan ; le plan formel reste inchangé.",
    "de-DE": "Die lokale Vorschau hat diese Plan-Erklärung aufgezeichnet; der formale Plan bleibt unverändert.",
    "ja-JP": "ローカルプレビューはこのプラン説明の議論を記録しました。正式プランは変更されていません。",
    "ko-KR": "로컬 미리보기가 이 계획 설명 논의를 기록했습니다. 정식 계획은 변경되지 않습니다.",
    "pt-BR": "A pré-visualização local registrou esta explicação de plano; o plano formal permanece inalterado.",
  },
  "本地预览已记录这条证据讨论；正式计划保持不变。": {
    "zh-CN": "本地预览已记录这条证据讨论；正式计划保持不变。",
    "en-US": "The local preview recorded this evidence discussion; the formal plan is unchanged.",
    "es-ES": "La vista previa local registró esta discusión de evidencia; el plan formal no cambia.",
    "fr-FR": "L’aperçu local a enregistré cette discussion de preuves ; le plan formel reste inchangé.",
    "de-DE": "Die lokale Vorschau hat diese Beleg-Diskussion aufgezeichnet; der formale Plan bleibt unverändert.",
    "ja-JP": "ローカルプレビューはこの証拠の議論を記録しました。正式プランは変更されていません。",
    "ko-KR": "로컬 미리보기가 이 증거 논의를 기록했습니다. 정식 계획은 변경되지 않습니다.",
    "pt-BR": "A pré-visualização local registrou esta discussão de evidências; o plano formal permanece inalterado.",
  },
  "本地预览已记录这个 blocker，并保留当前正式计划不变。": {
    "zh-CN": "本地预览已记录这个 blocker，并保留当前正式计划不变。",
    "en-US": "The local preview recorded this blocker; the formal plan remains unchanged.",
    "es-ES": "La vista previa local registró este bloqueo y mantiene el plan formal sin cambios.",
    "fr-FR": "L’aperçu local a enregistré ce blocage et conserve le plan formel inchangé.",
    "de-DE": "Die lokale Vorschau hat diese Blockade aufgezeichnet und den formalen Plan unverändert gelassen.",
    "ja-JP": "ローカルプレビューはこのブロッカーを記録し、現在の正式プランを変更せずに保ちました。",
    "ko-KR": "로컬 미리보기가 이 블로컈를 기록하고 현재 정식 계획을 변경하지 않고 유지합니다.",
    "pt-BR": "A pré-visualização local registrou este bloqueio e mantém o plano formal inalterado.",
  },
  "本地预览已生成一份候选计划草案；它尚未写入正式计划。": {
    "zh-CN": "本地预览已生成一份候选计划草案；它尚未写入正式计划。",
    "en-US": "The local preview generated a candidate plan draft; it has not been written to the formal plan.",
    "es-ES": "La vista previa local generó un borrador de plan candidato; aún no se ha escrito en el plan formal.",
    "fr-FR": "L’aperçu local a généré un brouillon de plan candidat ; il n’a pas encore été écrit dans le plan formel.",
    "de-DE": "Die lokale Vorschau hat einen Kandidaten-Planentwurf erzeugt; er wurde noch nicht in den formalen Plan geschrieben.",
    "ja-JP": "ローカルプレビューが候補プランの草案を生成しました。まだ正式プランには書き込まれていません。",
    "ko-KR": "로컬 미리보기가 후보 계획 초안을 생성했습니다. 아직 정식 계획에 기록되지 않았습니다.",
    "pt-BR": "A pré-visualização local gerou um rascunho de plano candidato; ele ainda não foi escrito no plano formal.",
  },
  "检查候选草案后，再通过正式计划能力明确确认。": {
    "zh-CN": "检查候选草案后，再通过正式计划能力明确确认。",
    "en-US": "Review the candidate draft, then explicitly confirm it through formal-plan capability.",
    "es-ES": "Revisa el borrador candidato y luego confírmalo explícitamente mediante la capacidad de plan formal.",
    "fr-FR": "Examinez le brouillon candidat, puis confirmez-le explicitement via la capacité de plan formel.",
    "de-DE": "Prüfe den Kandidatenentwurf und bestätige ihn dann explizit über die formale Plan-Fähigkeit.",
    "ja-JP": "候補草案を確認したうえで、正式プラン機能を使って明示的に確定してください。",
    "ko-KR": "후보 초안을 검토한 뒤 정식 계획 기능으로 명시적으로 확정하세요.",
    "pt-BR": "Revise o rascunho candidato e depois confirme-o explicitamente pela capacidade de plano formal.",
  },
  "先完成当前任务的最小可见结果，再回到主线。": {
    "zh-CN": "先完成当前任务的最小可见结果，再回到主线。",
    "en-US": "Finish the smallest visible result for the current task, then return to the main thread.",
    "es-ES": "Termina el resultado visible más pequeño de la tarea actual y vuelve al hilo principal.",
    "fr-FR": "Terminez le résultat visible le plus petit de la tâche actuelle, puis revenez au fil principal.",
    "de-DE": "Schließe das kleinste sichtbare Ergebnis der aktuellen Aufgabe ab und kehre dann zum Hauptfaden zurück.",
    "ja-JP": "現在のタスクの最小の可視結果を完成させてから、本線に戻りましょう。",
    "ko-KR": "현재 작업의 가장 작은 보이는 결과를 끝낸 뒤 본선으로 돌아가세요.",
    "pt-BR": "Termine o menor resultado visível da tarefa atual e depois volte ao fio principal.",
  },
  "先生成正式计划，再决定当前任务。": {
    "zh-CN": "先生成正式计划，再决定当前任务。",
    "en-US": "Create the formal plan before choosing the current task.",
    "es-ES": "Crea el plan formal antes de elegir la tarea actual.",
    "fr-FR": "Créez le plan formel avant de choisir la tâche actuelle.",
    "de-DE": "Erstelle den formalen Plan, bevor du die aktuelle Aufgabe wählst.",
    "ja-JP": "現在のタスクを選ぶ前に、正式プランを作成しましょう。",
    "ko-KR": "현재 작업을 정하기 전에 정식 계획을 만드세요.",
    "pt-BR": "Crie o plano formal antes de escolher a tarefa atual.",
  },
  "一次只完成这一小步，完成后再继续。": {
    "zh-CN": "一次只完成这一小步，完成后再继续。",
    "en-US": "Complete this one small step, then continue.",
    "es-ES": "Completa este pequeño paso y luego continúa.",
    "fr-FR": "Terminez cette petite étape, puis continuez.",
    "de-DE": "Vollende diesen einen kleinen Schritt und fahre dann fort.",
    "ja-JP": "この小さなステップを 1 つだけ完成させ、そのあと続けましょう。",
    "ko-KR": "이 작은 단계 하나만 끝낸 뒤 계속하세요.",
    "pt-BR": "Complete este pequeno passo e depois continue.",
  },
  "先把方向固定成正式计划，下一步就会清楚。": {
    "zh-CN": "先把方向固定成正式计划，下一步就会清楚。",
    "en-US": "Fix the direction as a formal plan first; the next step will become clear.",
    "es-ES": "Fija primero la dirección como plan formal; el siguiente paso se aclarará.",
    "fr-FR": "Fixez d’abord la direction dans un plan formel ; la prochaine étape deviendra claire.",
    "de-DE": "Lege die Richtung zuerst als formalen Plan fest; der nächste Schritt wird klar.",
    "ja-JP": "まず方向性を正式プランとして固定しましょう。そうすれば次のステップが明確になります。",
    "ko-KR": "먼저 방향을 정식 계획으로 고정하면 다음 단계가 명확해집니다.",
    "pt-BR": "Fixe primeiro a direção como plano formal; o próximo passo ficará claro.",
  },
  "完成这一小步后，再带着结果继续。": {
    "zh-CN": "完成这一小步后，再带着结果继续。",
    "en-US": "Finish this small step, then continue with the result.",
    "es-ES": "Termina este pequeño paso y luego continúa con el resultado.",
    "fr-FR": "Terminez cette petite étape, puis continuez avec le résultat.",
    "de-DE": "Schließe diesen kleinen Schritt ab und mache dann mit dem Ergebnis weiter.",
    "ja-JP": "この小さなステップを終えたら、結果を持って続けましょう。",
    "ko-KR": "이 작은 단계를 끝낸 뒤 결과를 가지고 계속하세요.",
    "pt-BR": "Termine este pequeno passo e depois continue com o resultado.",
  },
  "先生成正式计划，再继续。": {
    "zh-CN": "先生成正式计划，再继续。",
    "en-US": "Create the formal plan first, then continue.",
    "es-ES": "Crea primero el plan formal y luego continúa.",
    "fr-FR": "Créez d’abord le plan formel, puis continuez.",
    "de-DE": "Erstelle zuerst den formalen Plan und fahre dann fort.",
    "ja-JP": "まず正式プランを作成してから、続けましょう。",
    "ko-KR": "먼저 정식 계획을 만든 뒤 계속하세요.",
    "pt-BR": "Crie primeiro o plano formal e depois continue.",
  },
  "你想开始学习的目标": {
    "zh-CN": "你想开始学习的目标",
    "en-US": "your learning goal",
    "es-ES": "tu objetivo de aprendizaje",
    "fr-FR": "votre objectif d’apprentissage",
    "de-DE": "dein Lernziel",
    "ja-JP": "学びたい目標",
    "ko-KR": "학습 목표",
    "pt-BR": "seu objetivo de aprendizagem",
  },
  "为「{goal}」安排第一周的起步成果": {
    "zh-CN": "为「{goal}」安排第一周的起步成果",
    "en-US": "Prepare a first-week outcome for \"{goal}\"",
    "es-ES": "Prepara un resultado de primera semana para \"{goal}\"",
    "fr-FR": "Préparez un résultat de première semaine pour « {goal} »",
    "de-DE": "Lege ein Ergebnis für die erste Woche für \"{goal}\" fest",
    "ja-JP": "「{goal}」の最初の 1 週間の成果を準備する",
    "ko-KR": "\"{goal}\" 의 첫 주 성과를 준비하기",
    "pt-BR": "Prepare um resultado de primeira semana para \"{goal}\"",
  },
  "说清楚每周能投入的时间，以及第一周想完成的成果。": {
    "zh-CN": "说清楚每周能投入的时间，以及第一周想完成的成果。",
    "en-US": "State your weekly time and the outcome you want to finish in week one.",
    "es-ES": "Indica tu tiempo semanal y el resultado que quieres terminar en la primera semana.",
    "fr-FR": "Indiquez votre temps hebdomadaire et le résultat à terminer en première semaine.",
    "de-DE": "Nenne deine wöchentliche Zeit und das Ergebnis, das du in Woche eins schaffen willst.",
    "ja-JP": "毎週投入到できる時間と、最初の 1 週間で終えたい成果を明確にしてください。",
    "ko-KR": "매주 투자할 수 있는 시간과 첫 주에 끝내고 싶은 성과를 분명히 말해 주세요.",
    "pt-BR": "Diga seu tempo semanal e o resultado que quer concluir na primeira semana.",
  },
  "先确认你的基础、每周时间和第一周能完成的小成果。": {
    "zh-CN": "先确认你的基础、每周时间和第一周能完成的小成果。",
    "en-US": "First confirm your current level, weekly time, and one small outcome you can finish in week one.",
    "es-ES": "Primero confirma tu nivel actual, tu tiempo semanal y un pequeño resultado que puedas terminar en la primera semana.",
    "fr-FR": "Confirmez d’abord votre niveau actuel, votre temps hebdomadaire et un petit résultat à terminer en première semaine.",
    "de-DE": "Bestätige zuerst dein aktuelles Niveau, deine Wochenzeit und ein kleines Ergebnis für Woche eins.",
    "ja-JP": "まず現在のレベル、毎週の時間、最初の 1 週間で終えられる小さな成果を確認しましょう。",
    "ko-KR": "먼저 현재 수준, 주간 시간, 첫 주에 끝낼 수 있는 작은 성과를 확인하세요.",
    "pt-BR": "Primeiro confirme seu nível atual, tempo semanal e um pequeno resultado que consiga terminar na primeira semana.",
  },
  "不需要先提供代码、报错或文件。": {
    "zh-CN": "不需要先提供代码、报错或文件。",
    "en-US": "No code, error, or file is needed first.",
    "es-ES": "No hace falta aportar código, error ni archivo de antemano.",
    "fr-FR": "Aucun code, erreur ni fichier n’est nécessaire au préalable.",
    "de-DE": "Code, Fehler oder Dateien sind vorab nicht nötig.",
    "ja-JP": "最初にコード、エラー、ファイルは必要ありません。",
    "ko-KR": "먼저 코드, 오류, 파일을 제공할 필요는 없습니다.",
    "pt-BR": "Não é preciso fornecer código, erro ou arquivo de antemão.",
  },
  "补充每周时间": {
    "zh-CN": "补充每周时间",
    "en-US": "Add weekly time",
    "es-ES": "Añade el tiempo semanal",
    "fr-FR": "Ajoutez le temps hebdomadaire",
    "de-DE": "Wochenzeit ergänzen",
    "ja-JP": "毎週の時間を追加",
    "ko-KR": "주간 시간 추가",
    "pt-BR": "Adicione o tempo semanal",
  },
  "先了解目标、基础和可投入时间，再安排学习路径。": {
    "zh-CN": "先了解目标、基础和可投入时间，再安排学习路径。",
    "en-US": "Understand the goal, starting point, and available time before choosing a learning path.",
    "es-ES": "Entiende el objetivo, el punto de partida y el tiempo disponible antes de trazar la ruta de aprendizaje.",
    "fr-FR": "Comprenez l’objectif, le point de départ et le temps disponible avant de tracer le parcours d’apprentissage.",
    "de-DE": "Verstehe Ziel, Ausgangspunkt und verfügbare Zeit, bevor du den Lernpfad festlegst.",
    "ja-JP": "学習路径を決める前に、目標・現在地・投入到できる時間を把握しましょう。",
    "ko-KR": "학습 경로를 정하기 전에 목표, 현재 수준, 투자 가능 시간을 파악하세요.",
    "pt-BR": "Entenda o objetivo, o ponto de partida e o tempo disponível antes de traçar a trilha de aprendizagem.",
  },
  "先从能完成的一小步开始，方向会越来越清楚。": {
    "zh-CN": "先从能完成的一小步开始，方向会越来越清楚。",
    "en-US": "Start with one finishable step, and the path will become clearer.",
    "es-ES": "Empieza con un paso que puedas completar y el camino se irá aclarando.",
    "fr-FR": "Commencez par une étape réalisable et le chemin deviendra plus clair.",
    "de-DE": "Beginne mit einem machbaren Schritt, und der Weg wird klarer.",
    "ja-JP": "完了できる小さな一歩から始めれば、方向はだんだん明確になります。",
    "ko-KR": "완료할 수 있는 작은 한 걸음부터 시작하면 방향이 점점 분명해집니다.",
    "pt-BR": "Comece com um passo que dê para concluir e o caminho ficará mais claro.",
  },
  "候选计划草案（未写入正式计划）": {
    "zh-CN": "候选计划草案（未写入正式计划）",
    "en-US": "Candidate plan draft (not written to the formal plan)",
    "es-ES": "Borrador de plan candidato (no escrito en el plan formal)",
    "fr-FR": "Brouillon de plan candidat (non écrit dans le plan formel)",
    "de-DE": "Kandidaten-Planentwurf (nicht in den formalen Plan geschrieben)",
    "ja-JP": "候補プラン草案（正式プランには未記録）",
    "ko-KR": "후보 계획 초안(정식 계획에 미기록)",
    "pt-BR": "Rascunho de plano candidato (não escrito no plano formal)",
  },
  "正在准备当前工作区和学习上下文。": {
    "zh-CN": "正在准备当前工作区和学习上下文。",
    "en-US": "Preparing the current workspace and learning context.",
    "es-ES": "Preparando el workspace actual y el contexto de aprendizaje.",
    "fr-FR": "Préparation du workspace actuel et du contexte d’apprentissage.",
    "de-DE": "Aktueller Workspace und Lernkontext werden vorbereitet.",
    "ja-JP": "現在のワークスペースと学習コンテキストを準備しています。",
    "ko-KR": "현재 워크스페이스와 학습 컨텍스트를 준비하는 중입니다.",
    "pt-BR": "Preparando o workspace atual e o contexto de aprendizagem.",
  },
  "正在向已配置的模型请求回复。": {
    "zh-CN": "正在向已配置的模型请求回复。",
    "en-US": "Requesting a reply from the configured model.",
    "es-ES": "Solicitando una respuesta al modelo configurado.",
    "fr-FR": "Demande d’une réponse au modèle configuré.",
    "de-DE": "Antwort vom konfigurierten Modell wird angefordert.",
    "ja-JP": "設定されたモデルに回答を要求しています。",
    "ko-KR": "구성된 모델에 응답을 요청하는 중입니다.",
    "pt-BR": "Solicitando uma resposta ao modelo configurado.",
  },
};

function fixturePreviewCopy(language: ComposerLanguage, key: string): string {
  return FIXTURE_PREVIEW_TEXT[key]?.[language] ?? FIXTURE_PREVIEW_TEXT[key]?.["en-US"] ?? key;
}

function fixturePreviewReply(
  request: SessionMessageRequest,
  fixtureGoal?: string,
  options?: {
    continuation?: boolean;
    activeTask?: string;
  },
): FixturePreviewReply {
  const language = request.responseLanguage ?? resolvePreviewLanguage();
  const copy = browserPreviewCoachCopy(language);
  if (request.attachments && request.attachments.length > 0) {
    const body = fixturePreviewCopy(
      language,
      "已经看到附图。先说图里实际有什么、哪里不清楚，再给最小下一步。",
    );
    return {
      summary: body,
      nextStep: copy.nextAfterCurrent,
      body,
    };
  }
  const goal =
    fixtureGoal ||
    compactPreviewGoal(request.text) ||
    copy.fallbackGoal;
  const planMode = request.planComposerMode;
  if (request.activeView === "plan" && planMode) {
    const modeCopy = {
      explain: fixturePreviewCopy(language, "本地预览已记录这次计划解释讨论；正式计划保持不变。"),
      evidence: fixturePreviewCopy(language, "本地预览已记录这条证据讨论；正式计划保持不变。"),
      blocker: fixturePreviewCopy(language, "本地预览已记录这个 blocker，并保留当前正式计划不变。"),
      generate: fixturePreviewCopy(language, "本地预览已生成一份候选计划草案；它尚未写入正式计划。"),
    };
    const body = modeCopy[planMode];
    return {
      summary: modeCopy[planMode],
      nextStep:
        planMode === "generate"
          ? fixturePreviewCopy(language, "检查候选草案后，再通过正式计划能力明确确认。")
          : copy.nextAfterCurrent,
      body,
    };
  }
  if (options?.continuation) {
    const activeTask = options.activeTask?.trim();
    const nextStep = activeTask
      ? copy.taskReady(activeTask)
      : copy.nextAfterCurrent;
    return {
      summary: copy.planSummary,
      nextStep,
      body: `${copy.planSummary}\n\n${goal}\n\n${nextStep}`,
    };
  }
  const nextStep = copy.nextAfterCurrent;
  return {
    summary: copy.planSummary,
    nextStep,
    body: `${copy.planSummary}\n\n${goal}\n\n${nextStep}`,
  };
}

function fixturePreviewGoalStart(
  request: SessionMessageRequest,
  goal: string,
): { patch: BrowserPreviewPatch; result: FixturePreviewNextTaskResult } {
  const language = request.responseLanguage ?? resolvePreviewLanguage();
  const copy = browserPreviewCoachCopy(language);
  const bootstrap =
    getInjectedBootstrapState<BrowserPreviewBootstrap>() ?? ({} as BrowserPreviewBootstrap);
  const patch = buildGoalAwarePreviewPlanPatch(bootstrap, language, goal);
  const task = patch.task;
  if (!task) {
    throw new Error("Preview starter plan did not produce a current task.");
  }
  const summary = copy.generateSucceeded;
  const nextStep = copy.taskReady(task.title);
  return {
    patch,
    result: {
      goal,
      task,
      reply: {
        summary,
        nextStep,
        body: `${copy.generateSucceeded}\n\n${task.title}\n${task.description}\n\n${copy.nextAfterCurrent}`,
      },
    },
  };
}

function fixturePreviewNextTaskResult(
  request: SessionMessageRequest,
): FixturePreviewNextTaskResult {
  const language = request.responseLanguage ?? resolvePreviewLanguage();
  const copy = browserPreviewCoachCopy(language);
  const bootstrap =
    getInjectedBootstrapState<BrowserPreviewBootstrap>() ?? ({} as BrowserPreviewBootstrap);
  const goal = resolveBrowserPreviewGoal(bootstrap, language);
  const result = runBrowserPreviewAction({ type: "task/next" }, bootstrap, language);
  const task = result.patch?.task;

  if (!task) {
    const nextStep = copy.missingPlan;
    const message = result.message.trim();
    return {
      goal,
      reply: {
        summary: message,
        nextStep,
        body: message === nextStep.trim() ? message : `${message}\n\n${nextStep}`,
      },
    };
  }

  const acceptance =
    task.acceptanceCriteria[0] ??
    copy.verification;
  return {
    goal,
    task,
    reply: {
      summary: result.message,
      nextStep: task.nextActionLabel,
      body: `${copy.taskReady(task.title)}\n\n${task.description}\n\n${acceptance}`,
    },
  };
}

function fixturePreviewStatePatch(
  request: SessionMessageRequest,
  sessionId: string,
  conversation: ConversationMessage[],
  reply: FixturePreviewReply,
  nextTaskResult?: FixturePreviewNextTaskResult,
): FixturePreviewStatePatch {
  const responseLanguage = request.responseLanguage ?? "en-US";
  const language = responseLanguage;
  if (nextTaskResult) {
    const task = nextTaskResult.task;
    const taskReady = Boolean(task);
    return {
      conversation,
      ...(task ? { task } : {}),
      coachFocus: {
        currentFocus: nextTaskResult.goal,
        nextStep: reply.nextStep,
        activeTask: task?.title,
        scenario: taskReady ? "next_task" : "plan",
        relationshipStage: taskReady ? "active" : "intake",
        firstTurnPriority: fixturePreviewCopy(
          language,
          taskReady
            ? "先完成当前任务的最小可见结果，再回到主线。"
            : "先生成正式计划，再决定当前任务。",
        ),
        language: responseLanguage,
      },
      coachingState: {
        scenario: taskReady ? "next_task" : "plan",
        answerMode: "guided",
        learnerSignal: taskReady ? "steady" : "uncertain",
        summary: reply.summary,
        nextStep: reply.nextStep,
        encouragement: fixturePreviewCopy(
          language,
          taskReady
            ? "一次只完成这一小步，完成后再继续。"
            : "先把方向固定成正式计划，下一步就会清楚。",
        ),
        updatedAt: new Date().toISOString(),
      },
      coachTurn: {
        scenario: taskReady ? "next_task" : "plan",
        learnerSignal: taskReady ? "steady" : "uncertain",
        summary: reply.summary,
        nextStep: reply.nextStep,
        encouragement: fixturePreviewCopy(
          language,
          taskReady
            ? "完成这一小步后，再带着结果继续。"
            : "先生成正式计划，再继续。",
        ),
        activeTask: task?.title,
        artifactKinds: [taskReady ? "task" : "plan"],
        suggestedActionTypes: [taskReady ? "next_task" : "plan"],
        backgroundMode: "embedded",
      },
    };
  }
  const goal =
    resolveFixturePreviewGoal(request, sessionId) ||
    fixturePreviewCopy(language, "你想开始学习的目标");
  const intakeId = `browser-preview-intake-${sessionId}`;
  const taskTitle = fixturePreviewCopy(language, "为「{goal}」安排第一周的起步成果").replace(
    "{goal}",
    goal,
  );
  const verification = fixturePreviewCopy(
    language,
    "说清楚每周能投入的时间，以及第一周想完成的成果。",
  );

  return {
    conversation,
    task: {
      id: `task-${intakeId}`,
      title: taskTitle,
      description: fixturePreviewCopy(
        language,
        "先确认你的基础、每周时间和第一周能完成的小成果。",
      ),
      constraints: [
        fixturePreviewCopy(language, "不需要先提供代码、报错或文件。"),
      ],
      acceptanceCriteria: [verification],
      nextActionLabel: fixturePreviewCopy(language, "补充每周时间"),
    },
    coachFocus: {
      currentFocus: goal,
      nextStep: reply.nextStep,
      activeTask: taskTitle,
      scenario: "onboarding",
      relationshipStage: "intake",
      firstTurnPriority: fixturePreviewCopy(
        language,
        "先了解目标、基础和可投入时间，再安排学习路径。",
      ),
      language: responseLanguage,
    },
    coachingState: {
      scenario: "onboarding",
      answerMode: "guided",
      learnerSignal: "curious",
      summary: reply.summary,
      nextStep: reply.nextStep,
      encouragement: fixturePreviewCopy(
        language,
        "先从能完成的一小步开始，方向会越来越清楚。",
      ),
      updatedAt: new Date().toISOString(),
    },
    coachTurn: {
      scenario: "onboarding",
      learnerSignal: "curious",
      summary: reply.summary,
      nextStep: reply.nextStep,
      encouragement: fixturePreviewCopy(
        language,
        "先从能完成的一小步开始，方向会越来越清楚。",
      ),
      activeTask: taskTitle,
      artifactKinds: ["task"],
      suggestedActionTypes: ["task"],
      backgroundMode: "embedded",
    },
  };
}

function fixturePreviewConversation(
  request: SessionMessageRequest,
  sessionId: string,
): { patch: FixturePreviewStatePatch; reply: FixturePreviewReply } {
  const existing = previewFixtureConversationsBySession.get(sessionId);
  const injected = getInjectedBootstrapState<BootstrapData>();
  const priorGoal = previewFixtureGoalsBySession.get(sessionId);
  const candidate = compactPreviewGoal(request.text);
  const hasFormalPlan = Boolean(
    (injected as BrowserPreviewBootstrap | undefined)?.hasFormalPlan || injected?.plan?.stages?.length,
  );
  const startsNewGoal = Boolean(candidate) && !hasFormalPlan && (!priorGoal || looksLikePreviewGoal(candidate));
  const nextTaskResult = request.intent === "next_task" ? fixturePreviewNextTaskResult(request) : undefined;
  const fixtureGoal = nextTaskResult?.goal ?? resolveFixturePreviewGoal(request, sessionId);
  const starter =
    !nextTaskResult && startsNewGoal && fixtureGoal
      ? fixturePreviewGoalStart(request, fixtureGoal)
      : undefined;
  const hasContinuation = Boolean(existing?.some((message) => message.role === "user")) || hasFormalPlan;
  const reply =
    nextTaskResult?.reply ??
    starter?.result.reply ??
    fixturePreviewReply(request, fixtureGoal, {
      continuation: hasContinuation,
      activeTask: injected?.task?.title,
    });
  const hasStarterPlan =
    (injected as BrowserPreviewBootstrap | undefined)?.hasFormalPlan === true ||
    Boolean(injected?.plan?.stages?.length);
  const continuationResult =
    !nextTaskResult && !starter && hasContinuation && hasStarterPlan && injected?.task
      ? { goal: fixtureGoal, task: injected.task, reply }
      : undefined;
  const conversation = existing
    ? [...existing]
    : Array.isArray(injected?.conversation)
      ? injected.conversation.map((message) => ({ ...message }))
      : [];
  const idPrefix = `browser-preview-${Date.now()}`;
  const language = request.responseLanguage ?? resolvePreviewLanguage();
  const timestamp = fixturePreviewTimestamp(language);
  const fixtureImagePreviews = (request.attachments ?? [])
    .filter(
      (item) =>
        item.kind === "image" &&
        typeof item.dataBase64 === "string" &&
        item.dataBase64.trim().length > 0 &&
        /^image\/(?:png|jpeg|jpg|webp|gif)$/i.test(item.mimeType),
    )
    .slice(0, 4)
    .map((item) => ({
      id: item.id,
      ...(item.name ? { name: item.name } : {}),
      mimeType: item.mimeType,
      dataUrl: `data:${item.mimeType};base64,${item.dataBase64}`,
    }));
  const nextConversation = [
    ...conversation,
    {
      id: `${idPrefix}-user`,
      role: "user" as const,
      author: resolveCopy(language).you,
      body: request.text.trim(),
      ...(fixtureImagePreviews.length > 0 ? { imagePreviews: fixtureImagePreviews } : {}),
      sourceView: request.activeView,
      timestamp,
    },
    {
      id: `${idPrefix}-assistant`,
      role: "assistant" as const,
      author: "Trainer",
      body: reply.body,
      sourceView: request.activeView,
      timestamp,
    },
  ];
  previewFixtureConversationsBySession.set(sessionId, nextConversation);
  const patch = fixturePreviewStatePatch(
    request,
    sessionId,
    nextConversation,
    reply,
    nextTaskResult ?? starter?.result ?? continuationResult,
  );
  const mergedPatch = starter ? { ...starter.patch, ...patch } : patch;
  if (request.activeView === "plan" && request.planComposerMode === "generate" && !request.formalPlanMutation) {
    const language = request.responseLanguage ?? resolvePreviewLanguage();
    const candidateLabel = fixturePreviewCopy(language, "候选计划草案（未写入正式计划）");
    mergedPatch.coachTurn = {
      ...mergedPatch.coachTurn,
      scenario: "plan",
      learnerSignal: "curious",
      summary: reply.summary,
      nextStep: reply.nextStep,
      activeTask: candidateLabel,
      artifactKinds: ["plan"],
      suggestedActionTypes: ["plan"],
    };
  }
  if (injected) {
    window.__TRAINER_BOOTSTRAP__ = {
      ...injected,
      ...mergedPatch,
    };
  }
  return { patch: mergedPatch, reply };
}

/**
 * Smart skill authoring: turn a one-line description into a ready-to-save
 * custom skill. The configured model writes the trigger/title/prompt when a
 * provider is connected; a deterministic template is the fallback so the flow
 * works everywhere (VS Code parity).
 */
export async function generateBrowserPreviewSkillDraft(
  description: string,
): Promise<
  | {
      trigger: string;
      title: string;
      detail: string;
      prompt: string;
      source: "model" | "template";
    }
  | undefined
> {
  const trimmed = description.trim();
  if (trimmed.length < 2) {
    return undefined;
  }
  const template = templateSkillDraft(trimmed);
  if (
    typeof window === "undefined" ||
    window.__TRAINER_BROWSER_PREVIEW__ !== true ||
    isBrowserPreviewFixture()
  ) {
    return template;
  }
  const override = browserPreviewProviderRequestOverride();
  if (!override?.apiKey?.trim() || !override.provider.baseUrl) {
    return template;
  }
  const base = normalizePreviewBaseUrl(override.provider.baseUrl);
  if (!base) {
    return template;
  }
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${override.apiKey}`,
      },
      body: JSON.stringify({
        model: override.provider.model,
        temperature: 0.3,
        max_tokens: 2000,
        messages: [
          {
            role: "system",
            content:
              "You design compact reusable coach skills. Reply with ONLY a JSON object: "
              + '{"trigger":"$kebab-case-short","title":"<=40 chars","detail":"<=140 chars summary",'
              + '"prompt":"imperative coach instructions, <=600 chars"}. The trigger must be a single '
              + "lowercase kebab-case word starting with $. No markdown, no extra text.",
          },
          {
            role: "user",
            content: `为 Trainer 设计一个技能。技能描述:${trimmed}`,
          },
        ],
      }),
    });
    if (!response.ok) {
      return template;
    }
    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const raw = String(payload.choices?.[0]?.message?.content ?? "");
    const cleaned = raw.replace(/<think\b[\s\S]*?<\/think>/gi, "").trim();
    const jsonStart = cleaned.indexOf("{");
    const jsonEnd = cleaned.lastIndexOf("}");
    if (jsonStart < 0 || jsonEnd <= jsonStart) {
      return template;
    }
    const parsed = JSON.parse(cleaned.slice(jsonStart, jsonEnd + 1)) as Record<string, unknown>;
    const trigger = normalizeCustomSkillTrigger(parsed.trigger) ?? template.trigger;
    const title = String(parsed.title ?? "").trim().slice(0, 200) || template.title;
    const prompt = String(parsed.prompt ?? "").trim().slice(0, 4000) || template.prompt;
    const detail = String(parsed.detail ?? "").trim().slice(0, 300) || prompt.slice(0, 140);
    return { trigger, title, detail, prompt, source: "model" };
  } catch {
    return template;
  }
}

function templateSkillDraft(description: string): {
  trigger: string;
  title: string;
  detail: string;
  prompt: string;
  source: "model" | "template";
} {
  const latinWords = description.toLowerCase().match(/[a-z][a-z0-9]{2,}/g);
  const base = latinWords?.[0] ?? "custom";
  const title = description.length <= 40 ? description : `${description.slice(0, 38)}…`;
  return {
    trigger: `$${base}`,
    title,
    detail: description.length <= 140 ? description : `${description.slice(0, 137)}…`,
    prompt: `任务:${description}\n\n要求:\n- 先确认你理解的目标与边界,有含糊处先问一句。\n- 用小步骤推进,每步给出可见结果。\n- 最后给出验证方式,确认这一步真正落地。`,
    source: "template",
  };
}

let inFlightPreviewSessionStart: Promise<string> | null = null;

/**
 * Host-trust emulation for the browser preview. The extension host attests
 * window trust by carrying `workspace_trusted` on its sidecar requests
 * (/session/start among them); without the same attestation the preview's
 * capability summary stays untrusted forever and every trust-gated surface
 * (training cards, attestation) is dead, no matter how often the learner
 * clicks "Trust this window".
 */
export async function attestBrowserPreviewWorkspaceTrust(): Promise<boolean> {
  if (
    typeof window === "undefined" ||
    window.__TRAINER_BROWSER_PREVIEW__ !== true ||
    isBrowserPreviewFixture()
  ) {
    return false;
  }
  const workspaceId = previewWorkspaceId();
  try {
    const response = await fetchPreview(`${baseUrl()}/session/start`, {
      method: "POST",
      headers: asJsonHeaders(),
      body: JSON.stringify({
        workspace_id: workspaceId,
        workspace_name: DEV_WORKSPACE_NAME,
        workspace_trusted: true,
      }),
    }, "session");
    return response.ok;
  } catch {
    return false;
  }
}

export async function ensureBrowserPreviewSession(existingSessionId?: string): Promise<string> {
  if (existingSessionId?.trim()) {
    return existingSessionId;
  }
  const workspaceId = previewWorkspaceId();

  if (isBrowserPreviewFixture()) {
    return `browser-preview-local-${workspaceId}`;
  }
  const storedSessionId = readStoredLivePreviewSessionId();
  if (storedSessionId) {
    return storedSessionId;
  }

  // Deduplicate concurrent session-start calls: without this, two callers racing
  // through this path each POST /session/start and the workspace ends up with
  // split session identities (writes land on session A, reads on session B).
  if (inFlightPreviewSessionStart) {
    return inFlightPreviewSessionStart;
  }

  inFlightPreviewSessionStart = (async () => {
    try {
      const response = await fetchPreview(`${baseUrl()}/session/start`, {
        method: "POST",
        headers: asJsonHeaders(),
        body: JSON.stringify({
          workspace_id: workspaceId,
          workspace_name: DEV_WORKSPACE_NAME,
        }),
      }, "session");

      if (!response.ok) {
        await throwPreviewHttpFailure(response, "session");
      }

      const payload = await readPreviewJson<{ session_id?: string }>(response, "session");
      if (!payload.session_id) {
        throw previewRequestError("session", "malformed response", response.status);
      }
      storeLivePreviewSessionId(payload.session_id);
      return payload.session_id;
    } finally {
      inFlightPreviewSessionStart = null;
    }
  })();
  return inFlightPreviewSessionStart;
}

/** Concurrent live bootstraps for the same session collapse into one round trip. */
let inFlightLiveBootstrap: Promise<{ sessionId: string; message: HostMessage }> | null = null;
let inFlightLiveBootstrapKey = "";

export async function fetchBrowserPreviewBootstrap(
  sessionId?: string,
  forceLive = false,
): Promise<{ sessionId: string; message: HostMessage }> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const previewBootstrap =
    typeof window !== "undefined"
      ? (window as Window & { __TRAINER_BOOTSTRAP__?: unknown }).__TRAINER_BOOTSTRAP__
      : undefined;
  if (!forceLive && previewBootstrap && typeof previewBootstrap === "object") {
    return {
      sessionId: resolvedSessionId,
      message: {
        type: "bootstrap",
        payload: structuredClone(previewBootstrap) as BootstrapData,
      },
    };
  }
  // Multiple mount effects and the request/bootstrap bridge can kick off the
  // same live bootstrap in the same tick; share one in-flight request so the
  // sidecar never sees a burst of identical /memory/settings writes. The
  // injected-bootstrap path never reaches the network, so it needs no key.
  const dedupeKey = resolvedSessionId;
  if (inFlightLiveBootstrap && inFlightLiveBootstrapKey === dedupeKey) {
    return inFlightLiveBootstrap;
  }
  const request = (async (): Promise<{ sessionId: string; message: HostMessage }> => {
    const workspaceId = previewWorkspaceId();
    const responseLanguage = resolvePreviewLanguage();
    const settingsResponse = await fetchPreview(`${baseUrl()}/memory/settings`, {
      method: "POST",
      headers: asJsonHeaders(),
      body: JSON.stringify({
        session_id: resolvedSessionId,
        workspace_id: workspaceId,
        response_language: responseLanguage,
      }),
    }, "bootstrap");
    if (!settingsResponse.ok) {
      await throwPreviewHttpFailure(settingsResponse, "bootstrap");
    }
    const snapshotResponse = await fetchPreview(
      `${baseUrl()}/memory/summary?session_id=${encodeURIComponent(resolvedSessionId)}&workspace_id=${encodeURIComponent(
        workspaceId,
      )}`,
      {},
      "bootstrap",
    );
    if (!snapshotResponse.ok) {
      await throwPreviewHttpFailure(snapshotResponse, "bootstrap");
    }
    const snapshot = await readPreviewJson(snapshotResponse, "bootstrap");
    return {
      sessionId: resolvedSessionId,
      message: {
        type: "bootstrap",
        payload: mapSnapshotToBootstrap(snapshot),
      },
    };
  })();
  inFlightLiveBootstrap = request;
  inFlightLiveBootstrapKey = dedupeKey;
  try {
    return await request;
  } finally {
    if (inFlightLiveBootstrapKey === dedupeKey) {
      inFlightLiveBootstrap = null;
      inFlightLiveBootstrapKey = "";
    }
  }
}

export interface BrowserPreviewResourceSearchRequest {
  query: string;
  requestId: string;
  mode?: ResourceSearchMode;
  topK?: number;
  projectOnly?: boolean;
}

export async function searchBrowserPreviewResources(
  request: BrowserPreviewResourceSearchRequest,
  sessionId?: string,
): Promise<{ sessionId: string; message: HostMessage }> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const query = request.query.trim();
  if (!query) {
    throw previewRequestError("resource_search", "query is empty");
  }

  if (isBrowserPreviewFixture()) {
    const injected = window.__TRAINER_BOOTSTRAP__;
    const bootstrap =
      injected && typeof injected === "object"
        ? (injected as BootstrapData)
        : undefined;
    const normalizedQuery = query.toLocaleLowerCase();
    const hits = (bootstrap?.resources ?? []).filter((resource) =>
      [resource.title, resource.summary, resource.source, ...(resource.tags ?? [])]
        .filter((value): value is string => Boolean(value))
        .some((value) => value.toLocaleLowerCase().includes(normalizedQuery)),
    );
    const resourceSearch: ResourceSearchState = {
      requestId: request.requestId,
      workspaceId: undefined,
      query,
      total: hits.length,
      rankingStrategy: "fixture_local",
      filters: {},
      hits,
    };
    if (bootstrap) {
      window.__TRAINER_BOOTSTRAP__ = { ...bootstrap, resourceSearch };
    }
    return {
      sessionId: resolvedSessionId,
      message: { type: "state/patch", payload: { resourceSearch } },
    };
  }

  const workspaceId = previewWorkspaceId();
  const mode = normalizeResourceSearchMode(request.mode);
  const modeRequest = resourceSearchModeRequest(mode);
  const response = await fetchPreview(`${baseUrl()}/resource/search`, {
    method: "POST",
    headers: asJsonHeaders(),
    body: JSON.stringify({
      session_id: resolvedSessionId,
      workspace_id: workspaceId,
      workspace_only: request.projectOnly === true,
      ...(request.projectOnly === true && workspaceId ? { project_id: workspaceId } : {}),
      query,
      top_k: request.topK ?? 10,
      ...(modeRequest.trustState ? { trust_state: modeRequest.trustState } : {}),
      ...(modeRequest.indexState ? { index_state: modeRequest.indexState } : {}),
    }),
  }, "resource_search");
  if (!response.ok) {
    await throwPreviewHttpFailure(response, "resource_search");
  }

  const payload = await readPreviewJson(response, "resource_search");
  const resourceSearch = normalizePreviewResourceSearchResult(
    payload,
    query,
    request.requestId,
  );
  return {
    sessionId: resolvedSessionId,
    message: { type: "state/patch", payload: { resourceSearch } },
  };
}

export async function sendBrowserPreviewMessage(
  request: SessionMessageRequest,
  sessionId?: string,
): Promise<{ sessionId: string; message: HostMessage }> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  if (isBrowserPreviewFixture()) {
    const fixture = fixturePreviewConversation(request, resolvedSessionId);
    return {
      sessionId: resolvedSessionId,
      message: {
        type: "state/patch",
        payload: fixture.patch,
      },
    };
  }
  const workspaceId = previewWorkspaceId();
  const requestPath = usesSessionMessageRoute(request) ? "/session/message" : "/turn";
  const providerOverride = buildPreviewProviderOverride();
  const response = await fetchPreview(`${baseUrl()}${requestPath}`, {
    method: "POST",
    headers: asJsonHeaders(),
    body: JSON.stringify({
      ...browserPreviewTurnPayload(request, resolvedSessionId, workspaceId),
      ...(providerOverride
        ? {
            provider: providerOverride.provider,
            api_key: providerOverride.apiKey,
          }
        : {}),
    }),
  }, "send");

  if (!response.ok) {
    await throwPreviewHttpFailure(response, "send");
  }

  const payload = await readPreviewJson(response, "send");
  return {
    sessionId: resolvedSessionId,
    message: {
      type: "state/patch",
      payload: mapTurnPayloadToPatch(payload),
    },
  };
}

export async function saveBrowserPreviewCoachSettings(
  request: CoachSettingsRequest,
  sessionId?: string,
): Promise<{ sessionId: string; message: HostMessage }> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const workspaceId = previewWorkspaceId();
  const response = await fetchPreview(`${baseUrl()}/memory/settings`, {
    method: "POST",
    headers: asJsonHeaders(),
    body: JSON.stringify({
      session_id: resolvedSessionId,
      workspace_id: workspaceId,
      response_language: request.responseLanguage,
      answer_mode: request.answerMode,
      teaching_style: request.teachingStyle,
      coach_defaults: request.coachDefaults
        ? {
            memory_scope: request.coachDefaults.memoryScope,
            working_set_mode: request.coachDefaults.workingSetMode,
            review_cadence: request.coachDefaults.reviewCadence,
            review_reminder_mode: request.coachDefaults.reviewReminderMode,
            workspace_memory_toggles: request.coachDefaults.workspaceMemoryToggles,
            custom_skills: request.coachDefaults.customSkills,
          }
        : undefined,
      follow_current_file: request.followCurrentFile,
      context_detail: request.contextDetail,
      include_current_file: request.includeCurrentFile,
      include_selection: request.includeSelection,
      include_diagnostics: request.includeDiagnostics,
      include_related_files: request.includeRelatedFiles,
    }),
  }, "settings");

  if (!response.ok) {
    await throwPreviewHttpFailure(response, "settings");
  }

  const snapshot = await readPreviewJson(response, "settings");
  return {
    sessionId: resolvedSessionId,
    message: {
      type: "state/patch",
      payload: mapSnapshotToBootstrap(snapshot),
    },
  };
}

async function saveBrowserPreviewProviderCore(
  draft: PreviewProviderDraftInput,
  sessionId: string | undefined,
  mode: "save" | "profile" | "template",
): Promise<PreviewProviderActionResult> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const current = buildPreviewProviderView(activePreviewProviderRecord());
  const protocol = normalizeProviderProtocol(draft.protocol ?? current?.protocol);
  if (!protocol) {
    throw new Error(
      previewText(
        "Select a chat protocol before saving. A gateway connection type is not a protocol, and unknown gateways are not assumed OpenAI-compatible.",
        "保存前请先选择聊天协议。网关连接类型不是协议，未知网关不会被默认成 OpenAI 兼容。",
      ),
    );
  }
  const name = draft.name?.trim() || current?.name?.trim() || PREVIEW_DEFAULT_PROVIDER_NAME;
  const baseUrl = normalizePreviewBaseUrl(draft.baseUrl ?? current?.baseUrl);
  let model = (draft.model ?? current?.model ?? "").trim();

  // The quick-setup copy promises "a model will be picked automatically when
  // you save" — keep that promise: with an address and key but no model, list
  // the catalog and take the resolved/first entry instead of failing the save.
  if (!model && baseUrl && draft.apiKey?.trim() && !isBrowserPreviewFixture()) {
    try {
      const draftProvider = buildPreviewDraftProvider({ ...draft, model: "" }, current);
      const refreshed = await refreshPreviewProviderModelState(draftProvider, draft.apiKey.trim());
      model =
        refreshed.provider.resolvedModel?.trim() ||
        refreshed.provider.availableModels[0]?.trim() ||
        "";
      if (model) {
        draft.model = model;
      }
    } catch {
      // Fall through with the empty model; the honest "add a model" error below.
    }
  }

  if (!baseUrl || !model) {
    throw new Error(
      previewText(
        "Add the service root and model before saving.",
        "请先填写服务地址并选择模型。",
      ),
    );
  }

  const allowedModels = draft.allowedModels ?? current?.allowedModels ?? [];
  const deniedModels = draft.deniedModels ?? current?.deniedModels ?? [];
  if (mode !== "profile") {
    // Profile saves preserve draft metadata even when the chosen model is
    // currently unavailable; the stricter policy gate stays on save-and-use.
    requireAllowedPreviewProviderModel(model, { allowedModels, deniedModels });
  }

  const profiles = normalizeProviderProfiles(current?.providerProfiles);
  const capabilities = normalizeCapabilityFlags(
    draft.capabilities ?? current?.capabilities,
    protocol,
  );
  const sameTransport =
    Boolean(current) &&
    current?.name.trim() === name &&
    normalizePreviewBaseUrl(current.baseUrl) === baseUrl &&
    normalizeProviderProtocol(current.protocol) === protocol;
  const profileId =
    mode === "save" && current?.profileId?.trim()
      ? current.profileId.trim()
      : uniquePreviewProfileId(name, profiles);
  const profileLabel = name;
  const profileMode = current?.profileMode ?? "direct";
  const credentialMode = draft.credentialMode ?? current?.credentialMode ?? "ui_proxy";
  const embeddingModel =
    typeof draft.embeddingModel === "string"
      ? draft.embeddingModel.trim() || undefined
      : current?.embeddingModel;
  const catalogSource = draft.catalogSource ?? current?.catalogSource ?? "provider_live";
  const cacheTtlSeconds =
    typeof draft.cacheTtlSeconds === "number" && Number.isFinite(draft.cacheTtlSeconds) && draft.cacheTtlSeconds > 0
      ? Math.round(draft.cacheTtlSeconds)
      : current?.cacheTtlSeconds;
  const requestDefaultsInput = asRecord(draft.requestDefaults) ?? current?.requestDefaults ?? {};
  const requestDefaults = normalizePreviewRequestDefaults(
    { name, baseUrl, model },
    requestDefaultsInput,
  );
  // Mirrors the host save path: explicit draft intent wins, wire markers in the
  // submitted defaults come next, and the stored intent carries over only while
  // the transport is unchanged.
  const thinkingConfig =
    normalizePreviewThinkingConfig(draft.thinkingConfig, protocol) ??
    normalizePreviewThinkingConfig(requestDefaultsInput, protocol) ??
    (sameTransport ? current?.thinkingConfig : undefined);
  const currentProviderKey = current
    ? previewProviderKey({
        profileId: current.profileId,
        name: current.name,
        baseUrl: current.baseUrl,
        protocol: current.protocol,
      })
    : undefined;

  if (mode === "save" && currentProviderKey && !sameTransport) {
    clearPreviewProviderRuntimeState(currentProviderKey);
  }

  const nextProviderKey = previewProviderKey({
    profileId,
    name,
    baseUrl,
    protocol,
  });
  const storedSecrets = previewProviderSecrets();
  const currentApiKey = currentProviderKey
    ? storedSecrets.apiKeysByProvider[currentProviderKey]?.trim()
    : undefined;
  const nextApiKey =
    draft.apiKey?.trim() || (mode === "save" || sameTransport ? currentApiKey : undefined);
  const cachedModels = storedSecrets.modelCachesByProvider[nextProviderKey]?.availableModels ?? [];
  const availableModels = Array.from(
    new Set(
      [
        model,
        ...(sameTransport ? current?.availableModels ?? [] : []),
        ...cachedModels,
      ].filter(Boolean),
    ),
  );
  const tokenState = resolveProviderModelTokenState(sameTransport ? current : undefined, model, {
    modelTokenLimits: draft.modelTokenLimits,
    hasModelTokenLimits: hasOwn(draft, "modelTokenLimits"),
    contextWindowTokens: draft.contextWindowTokens,
    maxOutputTokens: draft.maxOutputTokens,
    hasContextWindowTokens: hasOwn(draft, "contextWindowTokens"),
    hasMaxOutputTokens: hasOwn(draft, "maxOutputTokens"),
  });
  const profileRecord = buildPreviewProfileRecord({
    id: profileId,
    label: profileLabel,
    name,
    protocol,
    baseUrl,
    model,
    availableModels,
    contextWindowTokens: tokenState.contextWindowTokens,
    maxOutputTokens: tokenState.maxOutputTokens,
    modelTokenLimits: tokenState.modelTokenLimits,
    capabilities,
    requestDefaults,
    thinkingConfig,
    mode: profileMode,
    credentialMode,
    ignoreSystemProxy:
      typeof draft.ignoreSystemProxy === "boolean"
        ? draft.ignoreSystemProxy
        : Boolean(current?.ignoreSystemProxy),
    modelAliases: current?.modelAliases,
    taskBindings: current?.taskBindings,
    allowedModels,
    deniedModels,
    embeddingModel,
    catalogSource,
    cacheTtlSeconds,
  });
  const nextProfiles = upsertPreviewProfile(profiles, profileRecord);
  // Carry over a compatible last test. Draft tests are stored under the
  // transport key (no profileId), so look there too and re-scope the result
  // onto the saved profile — mirroring the VS Code host, where the scoped
  // last-test store survives the draft -> saved transition.
  const carriedLastTest = (() => {
    const fromCurrent =
      sameTransport &&
      isCompatiblePreviewLastTestResult(
        { name, baseUrl, model, protocol },
        current?.lastTestResult,
      )
        ? current?.lastTestResult
        : undefined;
    const fromDraftKey =
      storedSecrets.lastTestsByProviderModel[
        previewProviderModelKey({ name, baseUrl, protocol, model })
      ];
    const compatible =
      fromCurrent ??
      (isCompatiblePreviewLastTestResult({ name, baseUrl, model, protocol }, fromDraftKey)
        ? fromDraftKey
        : undefined);
    if (!compatible) {
      return undefined;
    }
    return {
      ...compatible,
      workspaceId: previewWorkspaceId(),
      profileId,
    };
  })();
  if (carriedLastTest) {
    storePreviewProviderLastTest({ profileId, name, baseUrl, protocol, model }, carriedLastTest);
  }
  const nextRaw: Record<string, unknown> = {
    ...(current ?? {}),
    configured: true,
    name,
    baseUrl,
    model,
    contextWindowTokens: tokenState.contextWindowTokens,
    maxOutputTokens: tokenState.maxOutputTokens,
    modelTokenLimits: tokenState.modelTokenLimits,
    protocol,
    protocolFamily: providerProtocolFamily(protocol),
    credentialMode,
    ignoreSystemProxy:
      typeof draft.ignoreSystemProxy === "boolean"
        ? draft.ignoreSystemProxy
        : Boolean(current?.ignoreSystemProxy),
    capabilities,
    requestDefaults,
    allowedModels,
    deniedModels,
    embeddingModel,
    catalogSource,
    cacheTtlSeconds,
    profileId,
    profileLabel,
    profileMode,
    profileCount: nextProfiles.length,
    providerProfiles: nextProfiles,
    providerDashboard: buildPreviewProviderDashboard(profileRecord, nextProfiles, current?.providerDashboard, undefined),
    availableModels,
    resolvedModel: model,
    modelListStatus:
      availableModels.length > 1 ? "ready" : sameTransport ? current?.modelListStatus ?? "idle" : "idle",
    modelListDetail: sameTransport ? current?.modelListDetail : undefined,
    cacheFetchedAt: sameTransport ? current?.cacheFetchedAt : undefined,
    cacheExpiresAt: sameTransport ? current?.cacheExpiresAt : undefined,
    cacheSource: sameTransport ? current?.cacheSource : undefined,
    modelErrorCategory: sameTransport ? current?.modelErrorCategory : undefined,
    modelStatusCode: sameTransport ? current?.modelStatusCode : undefined,
    modelRetryable: sameTransport ? current?.modelRetryable : undefined,
    lastTestResult: carriedLastTest,
  };
  if (draft.apiKey !== undefined) {
    storePreviewProviderApiKey(
      {
        profileId,
        name,
        baseUrl,
        protocol,
      },
      draft.apiKey,
    );
  } else if (nextApiKey) {
    storePreviewProviderApiKey(
      {
        profileId,
        name,
        baseUrl,
        protocol,
      },
      nextApiKey,
    );
  }

  const nextProvider = buildPreviewProviderView(nextRaw);
  if (!nextProvider) {
    throw new Error("Preview provider state could not be prepared.");
  }
  persistBrowserPreviewProviderConfig(nextProvider);

  const message =
    mode === "profile"
      ? previewText(
          `Saved '${profileLabel}' as a provider profile.`,
          "Saved provider profile.",
        )
      : mode === "template"
        ? previewText(
            "MiniMax template is ready. Add an API key before testing.",
            "已填好 MiniMax 模板。填好 API key 后再测试。",
          )
        : nextProvider.apiKeyConfigured
          ? previewText(
              "Provider saved. You can test it or send a coach turn now.",
              "\u63d0\u4f9b\u5546\u5df2\u4fdd\u5b58\u3002\u73b0\u5728\u53ef\u4ee5\u6d4b\u8bd5\u8fde\u63a5\u6216\u53d1\u9001\u6559\u7ec3\u6d88\u606f\u3002",
            )
          : previewText(
              "Provider saved. Add an API key before testing or sending.",
              "\u63d0\u4f9b\u5546\u5df2\u4fdd\u5b58\u3002\u8bf7\u5148\u6dfb\u52a0 API key\uff0c\u518d\u6d4b\u8bd5\u6216\u53d1\u9001\u3002",
            );

  return buildPreviewProviderResult(resolvedSessionId, nextProvider, {
    tone: "success",
    message,
  });
}

export async function saveBrowserPreviewProvider(
  draft: PreviewProviderDraftInput,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  return saveBrowserPreviewProviderCore(draft, sessionId, "save");
}

export async function saveBrowserPreviewProviderProfile(
  draft: PreviewProviderDraftInput,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  return saveBrowserPreviewProviderCore(draft, sessionId, "profile");
}

export async function useBrowserPreviewProviderTemplate(
  templateLabel?: string,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const preset = (templateLabel && PROVIDER_TEMPLATE_PRESETS[templateLabel]) || {
    protocol: "openai_chat_completions_compatible",
    baseUrl: "",
    model: "",
  };
  return saveBrowserPreviewProviderCore(
    {
      name: templateLabel || "Custom (OpenAI-compatible)",
      protocol: preset.protocol,
      baseUrl: preset.baseUrl,
      model: preset.model,
    },
    sessionId,
    "template",
  );
}

export async function refreshBrowserPreviewProviderProfiles(
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const current = buildPreviewProviderView(activePreviewProviderRecord());
  if (!current) {
    return {
      sessionId: resolvedSessionId,
      messages: [
        {
          type: "operation/status",
          payload: {
            tone: "info",
            message: "No provider profiles are saved yet.",
          },
        },
      ],
    };
  }

  return buildPreviewProviderResult(resolvedSessionId, current, {
    tone: "success",
    message: previewText(
      "Provider profiles refreshed.",
      "已刷新 provider profiles。",
    ),
  });
}

export async function switchBrowserPreviewProviderProfile(
  profileId: string,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const current = buildPreviewProviderView(activePreviewProviderRecord());
  if (!current?.configured) {
    throw new Error(
      previewText(
        "Save a provider before switching profiles.",
        "先保存 provider，再切换 profile。",
      ),
    );
  }

  const normalizedProfileId = profileId.trim();
  if (!normalizedProfileId) {
    throw new Error(previewText("Profile id is required.", "需要先提供 profile id。"));
  }

  const profiles = normalizeProviderProfiles(current.providerProfiles);
  const target = profiles.find((item) => asString(item.id) === normalizedProfileId);
  if (!target) {
    throw new Error(
      previewText(
        `Provider profile '${normalizedProfileId}' was not found.`,
        "Provider profile 不存在。",
      ),
    );
  }

  const protocol = normalizeProviderProtocol(asString(target.protocol) ?? current.protocol);
  if (!protocol) {
    throw new Error(
      previewText(
        "Select a chat protocol before switching this connection. Unknown gateways are not assumed OpenAI-compatible.",
        "切换前请先选择聊天协议。未知网关不会被默认成 OpenAI 兼容。",
      ),
    );
  }
  const name = asString(target.name) ?? asString(target.label) ?? current.name;
  const baseUrl = normalizePreviewBaseUrl(asString(target.baseUrl) ?? current.baseUrl);
  const model = asString(target.model) ?? current.model;
  const allowedModels = asStringArray(target.allowedModels) ?? [];
  const deniedModels = asStringArray(target.deniedModels) ?? [];
  requireAllowedPreviewProviderModel(model, { allowedModels, deniedModels });
  const capabilities = normalizeCapabilityFlags(target.capabilities ?? current.capabilities, protocol);
  const cache = previewProviderSecrets().modelCachesByProvider[
    previewProviderKey({
      profileId: normalizedProfileId,
      name,
      baseUrl,
      protocol,
    })
  ];
  const availableModels = Array.from(
    new Set(
      [
        model,
        ...(asStringArray(target.availableModels) ?? []),
        ...(cache?.availableModels ?? []),
      ].filter(Boolean),
    ),
  );
  const history = appendPreviewProfileHistory(
    current.profileHistory,
    current.profileId,
    normalizedProfileId,
    "preview_switch",
  );
  const tokenState = resolveProviderModelTokenState(
    {
      model,
      contextWindowTokens: asNumber(target.contextWindowTokens),
      maxOutputTokens: asNumber(target.maxOutputTokens),
      modelTokenLimits: target.modelTokenLimits as ProviderConfigView["modelTokenLimits"],
    },
    model,
    {
      modelTokenLimits: target.modelTokenLimits as ProviderConfigView["modelTokenLimits"],
      hasModelTokenLimits: hasOwn(target, "modelTokenLimits"),
      contextWindowTokens: asNumber(target.contextWindowTokens),
      maxOutputTokens: asNumber(target.maxOutputTokens),
      hasContextWindowTokens: hasOwn(target, "contextWindowTokens"),
      hasMaxOutputTokens: hasOwn(target, "maxOutputTokens"),
    },
  );
  const nextRaw: Record<string, unknown> = {
    ...(current ?? {}),
    configured: true,
    name,
    baseUrl,
    model,
    contextWindowTokens: tokenState.contextWindowTokens,
    maxOutputTokens: tokenState.maxOutputTokens,
    modelTokenLimits: tokenState.modelTokenLimits,
    protocol,
    protocolFamily: providerProtocolFamily(protocol),
    credentialMode:
      asString(target.credentialMode) === "workspace_secret"
        ? "workspace_secret"
        : "ui_proxy",
    ignoreSystemProxy: asBoolean(target.ignoreSystemProxy) ?? false,
    capabilities,
    requestDefaults: normalizePreviewRequestDefaults(
      { name, baseUrl, model },
      asRecord(target.requestDefaults) ?? current.requestDefaults ?? {},
    ),
    allowedModels,
    deniedModels,
    profileId: normalizedProfileId,
    profileLabel: asString(target.label) ?? name,
    profileMode: asString(target.mode) ?? "direct",
    profileCount: profiles.length,
    providerProfiles: profiles,
    providerDashboard: buildPreviewProviderDashboard(target, profiles, current.providerDashboard, undefined),
    profileHistory: history,
    availableModels,
    resolvedModel: cache?.resolvedModel ?? model,
    modelListStatus: cache?.modelListStatus ?? (availableModels.length > 1 ? "ready" : "idle"),
    modelListDetail: cache?.modelListDetail,
    cacheFetchedAt: cache?.cacheFetchedAt,
    cacheExpiresAt: cache?.cacheExpiresAt,
    cacheSource: cache?.cacheSource,
    modelErrorCategory: cache?.modelErrorCategory,
    modelStatusCode: cache?.modelStatusCode,
    modelRetryable: cache?.modelRetryable,
  };
  let nextProvider = buildPreviewProviderView(nextRaw);
  if (!nextProvider) {
    throw new Error("Preview provider profile switch failed.");
  }

  let tone: "success" | "info" = "success";
  let message = previewText(
    `Switched to '${nextProvider.profileLabel ?? nextProvider.name}'.`,
    `已切换到「${nextProvider.profileLabel ?? nextProvider.name}」。`,
  );
  const switchedTransport = buildPreviewProviderTransport(nextProvider);
  if (switchedTransport.apiKey?.trim()) {
    try {
      const refreshed = await refreshPreviewProviderModelState(nextProvider);
      nextProvider = refreshed.provider;
      message =
        refreshed.detail ??
        previewText(
          `Switched to '${nextProvider.profileLabel ?? nextProvider.name}' and refreshed models.`,
          `已切换到「${nextProvider.profileLabel ?? nextProvider.name}」，并刷新了模型列表。`,
        );
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      tone = "info";
      message = previewText(
        `Switched to '${nextProvider.profileLabel ?? nextProvider.name}', but live model refresh still needs attention. ${detail}`,
        `已切换到「${nextProvider.profileLabel ?? nextProvider.name}」，但 live model refresh 还需要处理。${detail}`,
      );
    }
  }

  return buildPreviewProviderResult(resolvedSessionId, nextProvider, {
    tone,
    message,
  });
}

export async function switchBrowserPreviewProviderModel(
  model: string,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const current = buildPreviewProviderView(activePreviewProviderRecord());
  if (!current?.configured) {
    throw new Error(
      previewText(
        "Save a provider before switching models.",
        "先保存 provider，再切换模型。",
      ),
    );
  }

  const nextModel = model.trim();
  if (!nextModel) {
    throw new Error(
      previewText("Model is required.", "需要先提供 model。"),
    );
  }

  requireAllowedPreviewProviderModel(nextModel, current);

  const nextModelTokenState = resolveProviderModelTokenState(current, nextModel, {
    hasContextWindowTokens: false,
    hasMaxOutputTokens: false,
    hasModelTokenLimits: false,
  });
  const profiles = normalizeProviderProfiles(current.providerProfiles);
  const nextProfiles =
    current.profileId?.trim()
      ? upsertPreviewProfile(
          profiles,
          buildPreviewProfileRecord({
            id: current.profileId.trim(),
            label: current.profileLabel?.trim() || current.name,
            name: current.name,
            protocol: requirePreviewProviderProtocol(current.protocol),
            baseUrl: current.baseUrl,
            model: nextModel,
            availableModels: Array.from(
              new Set([nextModel, ...current.availableModels].filter(Boolean)),
            ),
            contextWindowTokens: nextModelTokenState.contextWindowTokens,
            maxOutputTokens: nextModelTokenState.maxOutputTokens,
            modelTokenLimits: nextModelTokenState.modelTokenLimits,
            capabilities: current.capabilities,
            requestDefaults: current.requestDefaults,
            mode: current.profileMode,
            credentialMode: current.credentialMode,
          }),
        )
      : profiles;
  const nextRaw: Record<string, unknown> = {
    ...(current ?? {}),
    model: nextModel,
    contextWindowTokens: nextModelTokenState.contextWindowTokens,
    maxOutputTokens: nextModelTokenState.maxOutputTokens,
    modelTokenLimits: nextModelTokenState.modelTokenLimits,
    resolvedModel: nextModel,
    availableModels: Array.from(new Set([nextModel, ...current.availableModels].filter(Boolean))),
    providerProfiles: nextProfiles,
    profileCount: nextProfiles.length > 0 ? nextProfiles.length : current.profileCount,
    lastTestResult:
      isCompatiblePreviewLastTestResult(
        {
          name: current.name,
          baseUrl: current.baseUrl,
          model: nextModel,
          protocol: current.protocol,
        },
        current.lastTestResult,
      )
        ? current.lastTestResult
        : undefined,
  };
  const nextProvider = buildPreviewProviderView(nextRaw);
  if (!nextProvider) {
    throw new Error("Preview model switch failed.");
  }

  return buildPreviewProviderResult(resolvedSessionId, nextProvider, {
    tone: "success",
    message: previewText(
      `Using model '${nextModel}'.`,
      `已切换到模型「${nextModel}」。`,
    ),
  });
}

export async function setBrowserPreviewProviderThinking(
  thinking: ThinkingConfigInput,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const current =
    buildPreviewProviderView(activePreviewProviderRecord()) ??
    buildPreviewProviderView(
      (getInjectedBootstrapState<{ providerConfig?: unknown }>()?.providerConfig) ?? undefined,
    );
  if (!current?.configured) {
    throw new Error(
      previewText(
        "Save a provider before adjusting thinking.",
        "先保存连接，再调整思考强度。",
      ),
    );
  }
  const protocol = requirePreviewProviderProtocol(current.protocol);
  const normalizedThinking = normalizePreviewThinkingConfig(thinking, protocol) ?? {
    mode: "auto" as const,
  };
  let nextRequestDefaults = updateProviderThinking(
    {
      protocol,
      model: current.model,
      providerName: current.name,
      baseUrl: current.baseUrl,
      modelCapabilities: current.modelCapabilities?.[current.model],
      profileCapabilities: current.capabilities,
      contextWindowTokens: current.contextWindowTokens,
      maxOutputTokens: current.maxOutputTokens,
    },
    current.requestDefaults,
    normalizedThinking,
  );
  if (
    normalizedThinking.mode === "enabled" &&
    (normalizedThinking as { reasoningEffort?: string }).reasoningEffort === "xhigh" &&
    (protocol === "openai_responses" ||
      protocol === "openai_chat_completions" ||
      protocol === "openai_chat_completions_compatible")
  ) {
    nextRequestDefaults = {
      ...nextRequestDefaults,
      reasoning_effort: "xhigh",
    };
  }
  const profiles = normalizeProviderProfiles(current.providerProfiles);
  const nextProfiles = current.profileId?.trim()
    ? upsertPreviewProfile(
        profiles,
        buildPreviewProfileRecord({
          id: current.profileId.trim(),
          label: current.profileLabel?.trim() || current.name,
          name: current.name,
          protocol,
          baseUrl: current.baseUrl,
          model: current.model,
          availableModels: current.availableModels,
          contextWindowTokens: current.contextWindowTokens,
          maxOutputTokens: current.maxOutputTokens,
          modelTokenLimits: current.modelTokenLimits,
          capabilities: current.capabilities,
          requestDefaults: nextRequestDefaults,
          thinkingConfig: normalizedThinking,
          mode: current.profileMode,
          credentialMode: current.credentialMode,
        }),
      )
    : profiles;
  const nextProvider = buildPreviewProviderView({
    ...current,
    requestDefaults: nextRequestDefaults,
    thinkingConfig: normalizedThinking,
    providerProfiles: nextProfiles,
    profileCount: nextProfiles.length > 0 ? nextProfiles.length : current.profileCount,
  });
  if (!nextProvider) {
    throw new Error("Preview thinking update failed.");
  }
  return buildPreviewProviderResult(resolvedSessionId, nextProvider, {
    tone: "success",
    message: previewText("Updated thinking intensity.", "已更新思考强度。"),
  });
}

let previewFixtureSessionsStore: CoachSessionSummary[] | undefined;

function ensurePreviewFixtureSessions(): CoachSessionSummary[] {
  if (!previewFixtureSessionsStore) {
    const bootstrap = getInjectedBootstrapState<BootstrapData>();
    const activeId = bootstrap?.sessionLabel?.trim() || "preview-session";
    previewFixtureSessionsStore = [
      {
        session_id: activeId,
        summary: previewText("Current conversation", "当前会话"),
        message_count: bootstrap?.conversation?.length ?? 0,
        updated_at: new Date().toISOString(),
        is_active: true,
      },
    ];
  }
  return previewFixtureSessionsStore;
}

export async function renameBrowserPreviewSession(
  sessionId: string,
  title: string,
): Promise<{ ok: boolean; sessionId: string; title: string; sessions: CoachSessionSummary[] }> {
  const trimmedId = sessionId.trim();
  const trimmedTitle = title.trim();
  if (!trimmedId || !trimmedTitle) {
    return { ok: false, sessionId: trimmedId, title: trimmedTitle, sessions: [] };
  }
  if (isBrowserPreviewFixture()) {
    const sessions = ensurePreviewFixtureSessions();
    const existing = sessions.find((item) => item.session_id === trimmedId);
    if (existing) {
      existing.summary = trimmedTitle;
      existing.updated_at = new Date().toISOString();
    } else {
      sessions.unshift({
        session_id: trimmedId,
        summary: trimmedTitle,
        message_count: 0,
        updated_at: new Date().toISOString(),
        is_active: true,
      });
    }
    return {
      ok: true,
      sessionId: trimmedId,
      title: trimmedTitle,
      sessions: sessions.map((item) => ({ ...item })),
    };
  }
  await ensureBrowserPreviewSidecar();
  const workspaceId = previewWorkspaceId();
  const response = await fetch(`${baseUrl()}/session/${encodeURIComponent(trimmedId)}`, {
    method: "PATCH",
    headers: asJsonHeaders(),
    body: JSON.stringify({
      workspace_id: workspaceId,
      title: trimmedTitle,
      summary: trimmedTitle,
    }),
  });
  if (!response.ok) {
    throw new Error(`Rename session failed (HTTP ${response.status}).`);
  }
  const body = (await response.json().catch(() => ({}))) as { sessions?: CoachSessionSummary[] };
  return {
    ok: true,
    sessionId: trimmedId,
    title: trimmedTitle,
    sessions: Array.isArray(body.sessions) ? body.sessions : [],
  };
}

export async function deleteBrowserPreviewSession(
  sessionId: string,
): Promise<{ ok: boolean; deletedSessionId: string; activeSessionId: string | null; sessions: CoachSessionSummary[] }> {
  const trimmedId = sessionId.trim();
  if (!trimmedId) {
    return { ok: false, deletedSessionId: "", activeSessionId: null, sessions: [] };
  }
  if (isBrowserPreviewFixture()) {
    const sessions = ensurePreviewFixtureSessions().filter(
      (item) => item.session_id !== trimmedId,
    );
    if (sessions.length > 0 && !sessions.some((item) => item.is_active)) {
      sessions[0].is_active = true;
    }
    previewFixtureSessionsStore = sessions;
    const active = sessions.find((item) => item.is_active)?.session_id ?? null;
    return {
      ok: true,
      deletedSessionId: trimmedId,
      activeSessionId: active,
      sessions: sessions.map((item) => ({ ...item })),
    };
  }
  await ensureBrowserPreviewSidecar();
  const workspaceId = previewWorkspaceId();
  const params = new URLSearchParams({ workspace_id: workspaceId });
  const response = await fetch(
    `${baseUrl()}/session/${encodeURIComponent(trimmedId)}?${params.toString()}`,
    {
      method: "DELETE",
      headers: asJsonHeaders(),
    },
  );
  if (!response.ok) {
    throw new Error(`Delete session failed (HTTP ${response.status}).`);
  }
  const body = (await response.json().catch(() => ({}))) as {
    active_session_id?: string | null;
    sessions?: CoachSessionSummary[];
  };
  return {
    ok: true,
    deletedSessionId: trimmedId,
    activeSessionId:
      typeof body.active_session_id === "string" ? body.active_session_id : null,
    sessions: Array.isArray(body.sessions) ? body.sessions : [],
  };
}

type PreviewProviderModelRefresh = {
  ok: boolean;
  detail?: string;
  listedModels?: string[];
  resolvedModel?: string;
  modelTokenLimits?: ProviderConfigView["modelTokenLimits"];
  cacheSource?: ProviderConfigView["cacheSource"];
  modelErrorCategory?: string;
  modelStatusCode?: number;
  modelRetryable?: boolean;
};

function previewFixtureModelOptions(current: ProviderConfigView): string[] {
  const configuredModels = [
    current.model,
    ...(current.catalogModels ?? []),
    ...current.availableModels,
  ]
    .map((model) => model.trim())
    .filter(Boolean);

  return Array.from(
    new Set(configuredModels.length > 0 ? configuredModels : PREVIEW_FIXTURE_MODEL_OPTIONS),
  );
}

function completePreviewProviderModelRefresh(
  current: ProviderConfigView,
  refresh: PreviewProviderModelRefresh,
): {
  ok: boolean;
  detail?: string;
  provider: ProviderConfigView;
} {
  const resolvedModel = refresh.resolvedModel ?? current.model;
  requireAllowedPreviewProviderModel(resolvedModel, current);
  const discoveredModelTokenLimits = refresh.modelTokenLimits;
  const availableModels = Array.from(
    new Set([
      resolvedModel,
      current.model,
      ...current.availableModels,
      ...(refresh.listedModels ?? []),
    ].filter(Boolean)),
  );
  const cacheFetchedAt = new Date().toISOString();
  const cacheExpiresAt = new Date(Date.now() + PREVIEW_PROVIDER_MODEL_CACHE_TTL_MS).toISOString();
  const cache: PreviewProviderModelCache = {
    availableModels,
    resolvedModel,
    modelTokenLimits: discoveredModelTokenLimits,
    modelListStatus: refresh.ok ? "ready" : "error",
    modelListDetail: refresh.detail,
    cacheFetchedAt,
    cacheExpiresAt,
    cacheSource: refresh.ok ? refresh.cacheSource : undefined,
    modelErrorCategory: refresh.modelErrorCategory,
    modelStatusCode: refresh.modelStatusCode,
    modelRetryable: refresh.modelRetryable,
  };
  storePreviewProviderModelCache(current, cache);
  const resolvedProviderState = applyProviderModelCatalog(current, {
    resolvedModel,
    modelTokenLimits: discoveredModelTokenLimits,
  });
  const profiles = normalizeProviderProfiles(current.providerProfiles);
  const nextProfiles =
    current.profileId?.trim()
      ? upsertPreviewProfile(
          profiles,
          buildPreviewProfileRecord({
            id: current.profileId.trim(),
            label: current.profileLabel?.trim() || current.name,
            name: current.name,
            protocol: requirePreviewProviderProtocol(current.protocol),
            baseUrl: current.baseUrl,
            model: resolvedModel,
            availableModels,
            contextWindowTokens: resolvedProviderState.contextWindowTokens,
            maxOutputTokens: resolvedProviderState.maxOutputTokens,
            modelTokenLimits: resolvedProviderState.modelTokenLimits,
            capabilities: current.capabilities,
            requestDefaults: current.requestDefaults,
            mode: current.profileMode,
            credentialMode: current.credentialMode,
          }),
        )
      : profiles;
  const nextRaw: Record<string, unknown> = {
    ...(current ?? {}),
    model: resolvedModel,
    contextWindowTokens: resolvedProviderState.contextWindowTokens,
    maxOutputTokens: resolvedProviderState.maxOutputTokens,
    modelTokenLimits: resolvedProviderState.modelTokenLimits,
    resolvedModel,
    availableModels,
    providerProfiles: nextProfiles,
    profileCount: nextProfiles.length > 0 ? nextProfiles.length : current.profileCount,
    modelListStatus: cache.modelListStatus,
    modelListDetail: cache.modelListDetail,
    cacheFetchedAt,
    cacheExpiresAt,
    cacheSource: cache.cacheSource,
    modelErrorCategory: cache.modelErrorCategory,
    modelStatusCode: cache.modelStatusCode,
    modelRetryable: cache.modelRetryable,
  };
  const nextProvider = buildPreviewProviderView(nextRaw);
  if (!nextProvider) {
    throw new Error("Preview model refresh could not update provider state.");
  }

  return {
    ok: refresh.ok,
    detail: refresh.detail,
    provider: nextProvider,
  };
}

async function refreshPreviewProviderModelState(
  current: ProviderConfigView,
  apiKeyOverride?: string,
): Promise<{
  ok: boolean;
  detail?: string;
  provider: ProviderConfigView;
}> {
  if (isBrowserPreviewFixture()) {
    return completePreviewProviderModelRefresh(current, {
      ok: true,
      detail: previewText(
        "Browser preview refreshed a local model list. Run a real connection test in VS Code before coaching.",
        "浏览器预览已刷新本地模型列表；开始对话前请在 VS Code 中完成真实连接测试。",
      ),
      listedModels: previewFixtureModelOptions(current),
      resolvedModel: current.model.trim() || undefined,
      cacheSource: "cache",
    });
  }

  const transport = buildPreviewProviderTransport(current, apiKeyOverride);
  if (!transport.apiKey?.trim()) {
    throw new Error(
      previewText(
        "Add an API key before refreshing models.",
        "先补一个 API key，再刷新模型列表。",
      ),
    );
  }

  const response = await fetchPreview(`${baseUrl()}/provider/models`, {
    method: "POST",
    headers: asJsonHeaders(),
    body: JSON.stringify({
      provider: transport.provider,
      api_key: transport.apiKey,
    }),
  }, "models");
  if (!response.ok) {
    await throwPreviewHttpFailure(response, "models");
  }

  const payload = asRecord(await readPreviewJson(response, "models")) ?? {};
  const ok = asBoolean(payload.ok) ?? false;
  const errorCategory = normalizePreviewProviderErrorCategory(payload.error_category);
  return completePreviewProviderModelRefresh(current, {
    ok,
    detail: previewProviderResultDetail("models", ok, errorCategory),
    listedModels: asStringArray(payload.available_models) ?? [],
    resolvedModel: asString(payload.resolved_model) ?? current.model,
    modelTokenLimits: normalizeProviderModelTokenLimits(
      payload.model_token_limits ?? payload.modelTokenLimits,
    ) as ProviderConfigView["modelTokenLimits"] | undefined,
    cacheSource: "live",
    modelErrorCategory: errorCategory,
    modelStatusCode: asNumber(payload.status_code),
    modelRetryable: asBoolean(payload.retryable),
  });
}

/**
 * List models for a not-yet-saved provider draft (the onboarding paste flow).
 * Unlike refreshBrowserPreviewProviderModels this returns the raw id list
 * instead of host messages, so the wizard can prefill its model field before
 * anything is persisted.
 */
export async function listBrowserPreviewDraftModels(
  draft: PreviewProviderDraftInput,
  apiKey: string,
): Promise<string[]> {
  const current = buildPreviewProviderView(activePreviewProviderRecord());
  const draftProvider = buildPreviewDraftProvider(draft, current);
  if (!draftProvider.baseUrl || !apiKey.trim() || isBrowserPreviewFixture()) {
    return [];
  }
  const refreshed = await refreshPreviewProviderModelState(draftProvider, apiKey);
  return refreshed.provider.availableModels;
}

export async function refreshBrowserPreviewProviderModels(
  draftOrSessionId?: PreviewProviderDraftInput | string,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const draft = typeof draftOrSessionId === "string" ? undefined : draftOrSessionId;
  const resolvedSessionId = await ensureBrowserPreviewSession(
    typeof draftOrSessionId === "string" ? draftOrSessionId : sessionId,
  );
  const providerOverride = buildPreviewProviderOverride();
  if (draft) {
    const current = providerOverride?.view ?? buildPreviewProviderView(activePreviewProviderRecord());
    const draftProvider = buildPreviewDraftProvider(draft, current);
    const draftApiKey =
      draft.apiKey?.trim() ||
      (hasSamePreviewCredentialTransport(providerOverride?.view, draftProvider)
        ? providerOverride?.apiKey
        : undefined);
    if (!draftProvider.baseUrl) {
      throw new Error(previewText("Add a service root before finding models.", "先填写服务根地址，再查找模型。"));
    }
    if (!draftApiKey?.trim()) {
      throw new Error(previewText("Add an API key before finding models.", "先填写 API key，再查找模型。"));
    }
    const refreshed = await refreshPreviewProviderModelState(
      draftProvider,
      draftApiKey,
    );
    return buildPreviewDraftModelResult(resolvedSessionId, current, refreshed);
  }
  if (!providerOverride?.view.configured) {
    throw new Error(
      previewText(
        "Save a provider before refreshing models.",
        "先保存 provider，再刷新模型列表。",
      ),
    );
  }

  const refreshed = await refreshPreviewProviderModelState(providerOverride.view);

  return buildPreviewProviderResult(resolvedSessionId, refreshed.provider, {
    tone: refreshed.ok ? "success" : "error",
    message:
      refreshed.detail ??
      previewText("Model refresh completed.", "模型列表已刷新。"),
  });
}

type PreviewProviderTest = {
  ok: boolean;
  status?: string;
  detail?: string;
  diagnostics?: string[];
  errorCategory?: string;
  retryable?: boolean;
  statusCode?: number;
  capability_evidence?: unknown;
  capabilityEvidence?: unknown;
  tools_ready?: boolean;
  toolsReady?: boolean;
  tool_probe_status?: unknown;
  toolProbeStatus?: unknown;
  streaming_ready?: boolean;
  streamingReady?: boolean;
  stream_probe_status?: unknown;
  streamProbeStatus?: unknown;
};

function completePreviewProviderTest(
  current: ProviderConfigView,
  previewTest: PreviewProviderTest,
  persist = true,
): { detail: string; provider: ProviderConfigView; ok: boolean } {
  const errorCategory = normalizePreviewProviderErrorCategory(previewTest.errorCategory);
  const detail =
    previewTest.detail ??
    previewText("Provider test completed.", "provider 测试已完成。");
  const capabilityTruth = normalizeProviderCapabilityTruth(previewTest);
  const toolsEvidence = capabilityTruth.capabilityEvidence.find(
    (entry) => entry.name.trim().toLowerCase() === "tools",
  );
  const streamingEvidence = capabilityTruth.capabilityEvidence.find((entry) => {
    const name = entry.name.trim().toLowerCase();
    return name === "streaming" || name === "stream";
  });
  const capabilities = {
    ...current.capabilities,
    ...(toolsEvidence?.state === "verified" && toolsEvidence.observed === true
      ? { tools: true }
      : toolsEvidence?.state === "unsupported" || toolsEvidence?.state === "disabled"
        ? { tools: false }
        : {}),
    ...(streamingEvidence?.state === "verified" && streamingEvidence.observed === true
      ? { streaming: true }
      : streamingEvidence?.state === "unsupported" || streamingEvidence?.state === "disabled"
        ? { streaming: false }
        : {}),
  };
  const lastTestResult: ProviderLastTestResult = {
    ok: previewTest.ok,
    status: previewTest.ok ? "connected" : "failed",
    detail,
    checkedAt: new Date().toISOString(),
    // Scope the result exactly like the VS Code host does
    // (providerWebviewCommands.ts stamps workspaceId + profileId), otherwise
    // selectScopedSettingsLastTest rejects it and the UI shows "Never tested".
    workspaceId: previewWorkspaceId(),
    profileId: current.profileId,
    providerName: current.name,
    baseUrl: current.baseUrl,
    model: current.model,
    protocol: normalizeProviderProtocol(current.protocol),
    protocolFamily: providerProtocolFamily(normalizeProviderProtocol(current.protocol)),
    errorCategory,
    retryable: previewTest.retryable,
    statusCode: previewTest.statusCode,
    responseLanguage: resolvePreviewLanguage(),
    capabilityEvidence: capabilityTruth.capabilityEvidence,
    toolsReady: capabilityTruth.toolsReady,
    toolProbeStatus: capabilityTruth.toolProbeStatus,
    streamingReady: capabilityTruth.streamingReady,
    streamProbeStatus: capabilityTruth.streamProbeStatus,
  };
  if (persist) {
    storePreviewProviderLastTest(current, lastTestResult);
  }

  const nextProvider = buildPreviewProviderView({
    ...(current ?? {}),
    capabilities,
    lastTestResult,
    diagnostics: previewTest.ok ? current.diagnostics : [detail],
  });
  if (!nextProvider) {
    throw new Error("Preview provider test could not update provider state.");
  }

  return { detail, provider: nextProvider, ok: lastTestResult.ok };
}

export async function testBrowserPreviewProvider(
  draftOrSessionId?: PreviewProviderDraftInput | string,
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const draft = typeof draftOrSessionId === "string" ? undefined : draftOrSessionId;
  const resolvedSessionId = await ensureBrowserPreviewSession(
    typeof draftOrSessionId === "string" ? draftOrSessionId : sessionId,
  );
  const providerOverride = buildPreviewProviderOverride();
  if (draft) {
    const current = buildPreviewDraftProvider(draft, providerOverride?.view);
    const apiKey =
      draft.apiKey?.trim() ||
      (hasSamePreviewCredentialTransport(providerOverride?.view, current)
        ? providerOverride?.apiKey
        : undefined);
    if (!current.baseUrl || !current.model) {
      throw new Error(previewText("Choose a model before testing this draft.", "先选择模型，再测试这组草稿连接。"));
    }
    if (!apiKey?.trim()) {
      throw new Error(previewText("Add an API key before testing this draft.", "先填写 API key，再测试这组草稿连接。"));
    }
    if (isBrowserPreviewFixture()) {
      return buildPreviewProviderStatusResult(resolvedSessionId, {
        tone: "info",
        message: previewText(
          "Browser preview cannot verify this draft connection. Test it in VS Code; the draft was not saved.",
          "浏览器预览无法验证这组草稿连接；请在 VS Code 中测试，草稿未保存。",
        ),
      });
    }
    const transport = buildPreviewProviderTransport(current, apiKey);
    const response = await fetchPreview(`${baseUrl()}/provider/test`, {
      method: "POST",
      headers: asJsonHeaders(),
      body: JSON.stringify({
        provider: transport.provider,
        api_key: transport.apiKey,
        response_language: resolvePreviewLanguage(),
      }),
    }, "provider_test");
    if (!response.ok) {
      await throwPreviewHttpFailure(response, "provider_test");
    }
    const payload = asRecord(await readPreviewJson(response, "provider_test")) ?? {};
    const ok = asBoolean(payload.ok) ?? false;
    const errorCategory = normalizePreviewProviderErrorCategory(payload.error_category);
    // Persist draft test results just like the VS Code host does
    // (saveLastTestResult runs for drafts too). saveBrowserPreviewProviderCore
    // later migrates this entry onto the saved profile key.
    const completed = completePreviewProviderTest(current, {
      ok,
      detail: previewProviderResultDetail("test", ok, errorCategory),
      errorCategory,
      retryable: asBoolean(payload.retryable),
      statusCode: asNumber(payload.status_code),
      capability_evidence: payload.capability_evidence ?? payload.capabilityEvidence,
      tools_ready: asBoolean(payload.tools_ready) ?? asBoolean(payload.toolsReady),
      tool_probe_status: payload.tool_probe_status ?? payload.toolProbeStatus,
      streaming_ready: asBoolean(payload.streaming_ready) ?? asBoolean(payload.streamingReady),
      stream_probe_status: payload.stream_probe_status ?? payload.streamProbeStatus,
    }, true);
    const stateProvider = providerOverride?.view ?? current;
    return {
      sessionId: resolvedSessionId,
      messages: [
        {
          type: "state/patch",
          payload: {
            providerConfig: {
              ...stateProvider,
              lastTestResult: completed.provider.lastTestResult,
              capabilities: completed.provider.capabilities,
            },
          },
        },
        {
          type: "operation/status",
          payload: {
            tone: completed.ok ? "success" : "error",
            message: completed.detail,
          },
        },
      ],
    };
  }
  if (!providerOverride?.view.configured) {
    throw new Error(
      previewText(
        "Save a provider before testing it.",
        "先保存 provider，再测试连接。",
      ),
    );
  }

  const current = providerOverride.view;
  if (isBrowserPreviewFixture()) {
    return buildPreviewProviderStatusResult(resolvedSessionId, {
      tone: "info",
      message: previewText(
        "Browser preview cannot verify a real connection. Test it in VS Code before coaching.",
        "浏览器预览无法验证真实连接；开始对话前请在 VS Code 中测试。",
      ),
    });
  }

  const response = await fetchPreview(`${baseUrl()}/provider/test`, {
    method: "POST",
    headers: asJsonHeaders(),
    body: JSON.stringify({
      provider: providerOverride.provider,
      api_key: providerOverride.apiKey,
      response_language: resolvePreviewLanguage(),
    }),
  }, "provider_test");
  if (!response.ok) {
    await throwPreviewHttpFailure(response, "provider_test");
  }

  const payload = asRecord(await readPreviewJson(response, "provider_test")) ?? {};
  const ok = asBoolean(payload.ok) ?? false;
  const errorCategory = normalizePreviewProviderErrorCategory(payload.error_category);
  const completed = completePreviewProviderTest(current, {
    ok,
    detail: previewProviderResultDetail("test", ok, errorCategory),
    errorCategory,
    retryable: asBoolean(payload.retryable),
    statusCode: asNumber(payload.status_code),
    capability_evidence: payload.capability_evidence ?? payload.capabilityEvidence,
    tools_ready: asBoolean(payload.tools_ready) ?? asBoolean(payload.toolsReady),
    tool_probe_status: payload.tool_probe_status ?? payload.toolProbeStatus,
    streaming_ready: asBoolean(payload.streaming_ready) ?? asBoolean(payload.streamingReady),
    stream_probe_status: payload.stream_probe_status ?? payload.streamProbeStatus,
  });

  return buildPreviewProviderResult(resolvedSessionId, completed.provider, {
    tone: completed.ok ? "success" : "error",
    message: completed.detail,
  });
}

export async function clearBrowserPreviewProvider(
  sessionId?: string,
): Promise<PreviewProviderActionResult> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  clearPreviewProviderSecrets();

  const providerConfig: ProviderConfigView = {
    configured: false,
    name: "",
    baseUrl: "",
    model: "",
    apiKeyConfigured: false,
    capabilities: previewProtocolCapabilityDefaults("openai_chat_completions_compatible"),
    availableModels: [],
    resolvedModel: undefined,
    modelListStatus: "idle",
    modelListDetail: undefined,
    cacheFetchedAt: undefined,
    cacheExpiresAt: undefined,
    cacheSource: undefined,
    modelErrorCategory: undefined,
    modelStatusCode: undefined,
    modelRetryable: undefined,
    protocol: "openai_chat_completions_compatible",
    protocolFamily: providerProtocolFamily("openai_chat_completions_compatible"),
    credentialMode: "ui_proxy",
    providerProfiles: [],
    providerDashboard: buildPreviewProviderDashboard(undefined, [], undefined, []),
  };

  return buildPreviewProviderResult(resolvedSessionId, providerConfig, {
    tone: "success",
    message: previewText(
      "Cleared the preview provider state.",
      "",
    ),
  });
}

function classifyPreviewStreamFailure(detail: string, statusCode?: number): NonNullable<StreamErrorEvent["category"]> {
  return classifyPreviewRequestFailure(detail, statusCode, "send");
}

function safePreviewStreamFailure(detail: string, statusCode?: number): StreamErrorEvent {
  const category = classifyPreviewStreamFailure(detail, statusCode);
  return {
    error: category,
    category,
    statusCode,
    retryable: category === "rate_limit" || category === "timeout" || category === "network" || category === "provider_error",
  };
}

function previewStreamStatusMessage(
  phase: string | undefined,
  responseLanguage: string | undefined,
): string | undefined {
  const language = isComposerLanguage(responseLanguage) ? responseLanguage : "en-US";
  const messages: Record<string, string> = {
    preparing_context: fixturePreviewCopy(language, "正在准备当前工作区和学习上下文。"),
    requesting_model: fixturePreviewCopy(language, "正在向已配置的模型请求回复。"),
  };
  return phase === "preparing_context" || phase === "requesting_model"
    ? messages[phase]
    : undefined;
}

let previewBranchCount = 0;

export async function streamBrowserPreviewMessage(
  request: SessionMessageRequest,
  sessionId: string,
  callbacks: {
    onStart: (message: HostMessage) => void;
    onChunk: (message: HostMessage) => void;
    onComplete: (message: HostMessage, nextSessionId: string) => void;
    onError: (message: HostMessage) => void;
    onCancelled?: (message: HostMessage) => void;
  },
): Promise<void> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const messageId = `stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  registerBrowserPreviewStream(messageId, controller);
  // The preview has no host to log the wire request; keep the last ones so a
  // test can read what a turn actually sent.
  if (window.__TRAINER_BROWSER_PREVIEW__ === true) {
    const holder = window as typeof window & { __TRAINER_PREVIEW_TURN_REQUESTS__?: unknown[] };
    (holder.__TRAINER_PREVIEW_TURN_REQUESTS__ ??= []).push(request);
  }

  // A side question is asked on a branch: the preview opens one the way the
  // host does, so the thread can say where it came from and offer the way back.
  if (request.branchFrom) {
    const branchSessionId = `preview-branch-${(previewBranchCount += 1)}`;
    callbacks.onStart({
      type: "ui/sessionForked",
      payload: {
        sessionId: branchSessionId,
        parentSessionId: "preview-main-line",
        ...(request.branchFrom.anchorMessageId ? { anchorMessageId: request.branchFrom.anchorMessageId } : {}),
      },
    });
    callbacks.onStart({ type: "state/patch", payload: { sessionLabel: branchSessionId } });
  }

  try {
    callbacks.onStart({ type: "stream/start", payload: { messageId } });

  const emitStreamError = (detail: string, statusCode?: number): void => {
    callbacks.onError({
      type: "stream/error",
      payload: {
        ...safePreviewStreamFailure(detail, statusCode),
        messageId,
      },
    });
  };
  const emitStreamCancelled = (): void => {
    callbacks.onCancelled?.({ type: "stream/cancelled", payload: { messageId } });
  };

  if (isBrowserPreviewFixture()) {
    if (controller.signal.aborted) {
      emitStreamCancelled();
      return;
    }
    const fixture = fixturePreviewConversation(request, resolvedSessionId);
    const splitAt = Math.max(1, Math.ceil(fixture.reply.body.length / 2));
    // `?steer=1` scripts a reply that can be steered while it streams, the way
    // an agent-loop turn can: the turn says so, then leaves a window — as a
    // slow model would — in which an interjection can arrive.
    const steerable = browserPreviewSteerable();
    if (steerable) {
      callbacks.onStart({ type: "stream/stage", payload: { messageId, agentic: true } });
    }
    callbacks.onChunk({
      type: "stream/chunk",
      payload: { messageId, chunk: fixture.reply.body.slice(0, splitAt) },
    });
    if (controller.signal.aborted) {
      emitStreamCancelled();
      return;
    }
    if (steerable) {
      const deadline = Date.now() + PREVIEW_STEER_WINDOW_MS;
      while (Date.now() < deadline && previewSteerQueue.length === 0 && !controller.signal.aborted) {
        await new Promise((resolve) => window.setTimeout(resolve, 50));
      }
      if (controller.signal.aborted) {
        emitStreamCancelled();
        return;
      }
    }
    const steered = previewSteerQueue.splice(0).join("\n");
    const steerHoldMs = browserPreviewSteerHoldMs();
    if (steered && steerHoldMs) {
      await new Promise((resolve) => window.setTimeout(resolve, steerHoldMs));
      if (controller.signal.aborted) {
        emitStreamCancelled();
        return;
      }
    }
    const secondHalf = steered
      ? `好的，按你的插话调整：${steered}`
      : fixture.reply.body.slice(splitAt);
    callbacks.onChunk({
      type: "stream/chunk",
      payload: { messageId, chunk: secondHalf },
    });
    const replyBody = `${fixture.reply.body.slice(0, splitAt)}${secondHalf}`;
    const steeredConversation = steered
      ? steeredFixtureTranscript(fixture.patch, request, steered, replyBody)
      : undefined;
    if (steeredConversation) {
      previewFixtureConversationsBySession.set(resolvedSessionId, steeredConversation);
    }
    callbacks.onComplete(
      {
        type: "stream/complete",
        payload: {
          messageId,
          tokens: replyBody.length,
          summary: fixture.reply.summary,
          nextStep: fixture.reply.nextStep,
        },
      },
      resolvedSessionId,
    );
    callbacks.onComplete(
      {
        type: "state/patch",
        payload: steeredConversation ? { ...fixture.patch, conversation: steeredConversation } : fixture.patch,
      },
      resolvedSessionId,
    );
    return;
  }

  const workspaceId = previewWorkspaceId();

  const requestPath = usesSessionMessageRoute(request)
    ? "/session/message/stream"
    : "/turn/stream";
  const providerOverride = buildPreviewProviderOverride();
  let response: Response;
  try {
    await ensureBrowserPreviewSidecar();
    registerBrowserPreviewStream(messageId, controller, {
      sidecarBaseUrl: baseUrl(),
      streamId: messageId,
    });
    response = await fetch(`${baseUrl()}${requestPath}`, {
      method: "POST",
      headers: {
        ...asJsonHeaders(),
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        ...browserPreviewTurnPayload(request, resolvedSessionId, workspaceId),
        stream: true,
        stream_id: messageId,
        ...(providerOverride
          ? {
              provider: providerOverride.provider,
              api_key: providerOverride.apiKey,
            }
        : {}),
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      emitStreamCancelled();
      return;
    }
    emitStreamError(previewErrorDetail(error));
    return;
  }

  if (!response.ok || !response.body) {
    if (controller.signal.aborted) {
      emitStreamCancelled();
      return;
    }
    let detail = "";
    try {
      detail = await response.text();
    } catch {
      // A safe stream failure still reaches the user when no body can be read.
    }
    emitStreamError(detail, response.status);
    return;
  }

  const reader = response.body.getReader();
  attachBrowserPreviewStreamReader(messageId, reader);
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let pendingCarriageReturn = false;
  let sawCompletion = false;
  let streamFailed = false;

  const emitMessageBlock = (block: string) => {
    if (!block.trim()) {
      return;
    }
    let eventName = "message";
    let eventData = "";
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        eventData = line.slice(5).trimStart();
      }
    }

    if (!eventData) {
      return;
    }

    if (streamFailed || sawCompletion) {
      return;
    }

    if (eventName === "stream_restart") {
      callbacks.onChunk({
        type: "stream/reasoning",
        payload: { messageId, delta: "", reset: true },
      });
      return;
    }

    if (eventName === "reasoning_delta") {
      try {
        const parsed = JSON.parse(eventData) as {
          delta?: unknown;
          chunk?: unknown;
          text?: unknown;
          duration_ms?: unknown;
          durationMs?: unknown;
        };
        const delta =
          typeof parsed.delta === "string"
            ? parsed.delta
            : typeof parsed.chunk === "string"
              ? parsed.chunk
              : typeof parsed.text === "string"
                ? parsed.text
                : "";
        const durationMs = asNumber(parsed.duration_ms ?? parsed.durationMs);
        if (delta) {
          callbacks.onChunk({
            type: "stream/reasoning",
            payload: {
              messageId,
              delta,
              ...(durationMs !== undefined ? { durationMs } : {}),
            },
          });
        }
      } catch {
        // ignore malformed reasoning frame
      }
      return;
    }

    if (eventName === "complete") {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(eventData) as Record<string, unknown>;
      } catch {
        streamFailed = true;
        emitStreamError("malformed response");
        return;
      }
      sawCompletion = true;
      const responseRecord =
        parsed.response && typeof parsed.response === "object"
          ? (parsed.response as Record<string, unknown>)
          : undefined;
      const agentRecord =
        responseRecord?.agent && typeof responseRecord.agent === "object"
          ? (responseRecord.agent as Record<string, unknown>)
          : responseRecord?.agent_meta && typeof responseRecord.agent_meta === "object"
            ? (responseRecord.agent_meta as Record<string, unknown>)
            : undefined;
      const rawToolEvents = Array.isArray(agentRecord?.tool_events) ? agentRecord.tool_events : [];
      const toolCount = rawToolEvents.filter((item) => {
        return Boolean(
          item && typeof item === "object" && (item as Record<string, unknown>).type === "tool_call",
        );
      }).length;
      const latestTokenUsage = normalizePreviewLatestTokenUsage(
        parsed.latest_token_usage ??
          parsed.latestTokenUsage ??
          responseRecord?.latest_token_usage ??
          responseRecord?.latestTokenUsage,
      );
      const memoryUpdates = normalizePreviewTurnMemoryUpdates(
        parsed.memory_updates ??
          parsed.memoryUpdates ??
          responseRecord?.memory_updates ??
          responseRecord?.memoryUpdates,
      );
      const reasoningDurationMs = asNumber(
        parsed.reasoning_duration_ms ??
          parsed.reasoningDurationMs ??
          responseRecord?.reasoning_duration_ms ??
          responseRecord?.reasoningDurationMs,
      );
      callbacks.onComplete(
        {
          type: "stream/complete",
          payload: {
            messageId,
            tokens: typeof parsed.tokens === "number" ? parsed.tokens : 0,
            agentic: Boolean(agentRecord?.agentic),
            summary:
              typeof agentRecord?.summary === "string" && agentRecord.summary.trim().length > 0
                ? agentRecord.summary.trim()
                : undefined,
            nextStep:
              typeof agentRecord?.next_step === "string" && agentRecord.next_step.trim().length > 0
                ? agentRecord.next_step.trim()
                : typeof agentRecord?.nextStep === "string" && agentRecord.nextStep.trim().length > 0
                  ? agentRecord.nextStep.trim()
                  : undefined,
            stopReason:
              typeof agentRecord?.stop_reason === "string" && agentRecord.stop_reason.trim().length > 0
                ? agentRecord.stop_reason.trim()
                : typeof agentRecord?.stopReason === "string" && agentRecord.stopReason.trim().length > 0
                  ? agentRecord.stopReason.trim()
                  : undefined,
            toolCount: toolCount > 0 ? toolCount : undefined,
            ...(latestTokenUsage ? { latestTokenUsage } : {}),
            ...(memoryUpdates ? { memoryUpdates } : {}),
            ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
          } satisfies StreamCompleteEvent,
        },
        resolvedSessionId,
      );
      if (parsed.response) {
        const mappedPatch = mapTurnPayloadToPatch(parsed.response) as Partial<BootstrapData> & {
          latestTokenUsage?: LatestTokenUsage;
        };
        if (latestTokenUsage && !mappedPatch.latestTokenUsage) {
          mappedPatch.latestTokenUsage = latestTokenUsage;
        }
        callbacks.onComplete(
          {
            type: "state/patch",
            payload: mappedPatch,
          },
          resolvedSessionId,
        );
      }
      return;
    }

    if (eventName === "tool_call") {
      try {
        const parsed = JSON.parse(eventData) as {
          id?: string;
          name?: string;
          arguments?: unknown;
          step?: number;
        };
        callbacks.onChunk({
          type: "stream/tool_call",
          payload: {
            messageId,
            id: typeof parsed.id === "string" ? parsed.id : "",
            name: typeof parsed.name === "string" ? parsed.name : "",
            arguments: parsed.arguments,
            step: typeof parsed.step === "number" ? parsed.step : undefined,
          },
        });
      } catch {
        // Best effort: ignore malformed agent events.
      }
      return;
    }

    if (eventName === "tool_result") {
      try {
        const parsed = JSON.parse(eventData) as {
          id?: string;
          name?: string;
          ok?: boolean;
          result?: unknown;
          step?: number;
        };
        callbacks.onChunk({
          type: "stream/tool_result",
          payload: {
            messageId,
            id: typeof parsed.id === "string" ? parsed.id : "",
            name: typeof parsed.name === "string" ? parsed.name : "",
            ok: Boolean(parsed.ok),
            result: parsed.result,
            step: typeof parsed.step === "number" ? parsed.step : undefined,
          },
        });
      } catch {
        // ignore
      }
      return;
    }

    if (eventName === "step") {
      try {
        const parsed = JSON.parse(eventData) as {
          index?: number;
          stop_reason?: string | null;
        };
        callbacks.onChunk({
          type: "stream/step",
          payload: {
            messageId,
            index: typeof parsed.index === "number" ? parsed.index : 0,
            stop_reason: parsed.stop_reason ?? undefined,
          },
        });
      } catch {
        // ignore
      }
      return;
    }

    if (eventName === "status") {
      try {
        const parsed = JSON.parse(eventData) as { phase?: unknown };
        const phase = typeof parsed.phase === "string" ? parsed.phase : undefined;
        const message = previewStreamStatusMessage(phase, request.responseLanguage);
        if (message) {
          callbacks.onChunk({
            type: "operation/status",
            payload: { tone: "info", message },
          });
        }
      } catch {
        // Ignore malformed status events because they never represent user-visible reply text.
      }
      return;
    }

    if (eventName === "error") {
      streamFailed = true;
      emitStreamError(eventData);
      return;
    }

    let parsed: { chunk?: string };
    try {
      parsed = JSON.parse(eventData) as { chunk?: string };
    } catch {
      streamFailed = true;
      emitStreamError("malformed response");
      return;
    }
    callbacks.onChunk({
      type: "stream/chunk",
      payload: { messageId, chunk: parsed.chunk ?? "" },
    });
  };

  const appendSseText = (text: string, final = false) => {
    if (pendingCarriageReturn) {
      // A CRLF boundary can span two ReadableStream chunks.
      if (text.startsWith("\n")) {
        text = text.slice(1);
      }
      buffer += "\n";
      pendingCarriageReturn = false;
    }

    if (!final && text.endsWith("\r")) {
      text = text.slice(0, -1);
      pendingCarriageReturn = true;
    }

    buffer += text.replace(/\r\n?/g, "\n");
  };

  const drainSseBlocks = () => {
    let markerIndex = buffer.indexOf("\n\n");
    while (markerIndex !== -1) {
      const block = buffer.slice(0, markerIndex);
      buffer = buffer.slice(markerIndex + 2);
      emitMessageBlock(block);
      markerIndex = buffer.indexOf("\n\n");
    }
  };

  while (true) {
    let result: ReadableStreamReadResult<Uint8Array>;
    try {
      result = await reader.read();
    } catch (error) {
      if (controller.signal.aborted) {
        emitStreamCancelled();
        return;
      }
      if (!streamFailed) {
        streamFailed = true;
        emitStreamError(previewErrorDetail(error) || "stream read failed");
      }
      return;
    }
    const { done, value } = result;
    if (done) {
      break;
    }
    appendSseText(decoder.decode(value, { stream: true }));
    drainSseBlocks();
    if (streamFailed || sawCompletion) {
      return;
    }
  }

  if (streamFailed || sawCompletion) {
    return;
  }

  if (controller.signal.aborted) {
    emitStreamCancelled();
    return;
  }

  appendSseText(decoder.decode(), true);
  if (pendingCarriageReturn) {
    buffer += "\n";
    pendingCarriageReturn = false;
  }
  drainSseBlocks();
  if (buffer.trim()) {
    emitMessageBlock(buffer);
  }
  if (!streamFailed && !sawCompletion) {
    streamFailed = true;
    emitStreamError("malformed response: stream ended before completion");
  }
  } finally {
    releaseBrowserPreviewStream(messageId);
  }
}

function usesSessionMessageRoute(request: SessionMessageRequest): boolean {
  return resolveBrowserPreviewTurnIntent(request) === "coach" &&
    request.resourceComposerIntent?.mode !== "analyze" &&
    (!request.activeView || request.activeView === "coach");
}

function browserPreviewTurnPayload(
  request: SessionMessageRequest,
  sessionId: string,
  workspaceId: string,
): Record<string, unknown> {
  return {
    session_id: sessionId,
    workspace_id: workspaceId,
    // Both stream routes require this field; keep it in the shared transport payload.
    message: request.text,
    intent: resolveBrowserPreviewTurnIntent(request),
    goals: request.goals ?? [],
    formal_plan_mutation: request.formalPlanMutation === true,
    active_view: request.activeView,
    resource_ids: request.resourceIds ?? [],
    resource_composer_intent: resourceComposerIntentPayload(request),
    include_current_file: request.includeCurrentFile,
    include_selection: request.includeSelection,
    include_diagnostics: request.includeDiagnostics,
    include_related_files: request.includeRelatedFiles,
    context_detail: request.contextDetail,
    response_language: request.responseLanguage,
    answer_mode: request.answerMode,
    teaching_style: request.teachingStyle,
    coach_defaults: request.coachDefaults,
    attachments: request.attachments,
    use_agent_loop: request.useAgentLoop,
    request_id: request.requestId,
    plan_runtime_recovery: request.planRuntimeRecovery,
  };
}

function resolveBrowserPreviewTurnIntent(
  request: SessionMessageRequest,
): NonNullable<SessionMessageRequest["intent"]> {
  if (request.intent) {
    return request.intent;
  }
  return request.activeView === "resources" && request.resourceComposerIntent
    ? "resources"
    : "coach";
}

function resourceComposerIntentPayload(request: SessionMessageRequest):
  | { mode: NonNullable<SessionMessageRequest["resourceComposerIntent"]>["mode"]; resource_ids: string[] }
  | undefined {
  const intent = request.resourceComposerIntent;
  if (!intent) {
    return undefined;
  }
  return {
    mode: intent.mode,
    resource_ids: intent.resourceIds ?? [],
  };
}

function fixtureUploadTitle(value: string): string {
  const segments = value
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..");
  return segments[segments.length - 1] ?? "Imported resource";
}

function fixtureUploadId(title: string, index: number, usedIds: Set<string>): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "resource";
  const base = `preview-resource-${slug}-${index + 1}`;
  let candidate = base;
  let duplicate = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${duplicate}`;
    duplicate += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function fixtureUploadedResource(
  file: BrowserUploadResourceInput,
  index: number,
  usedIds: Set<string>,
  updatedAt: string,
): ResourceRecord {
  const source = file.source?.trim() || file.name.trim() || "Imported resource";
  const title = fixtureUploadTitle(source);
  const sourceSegments = source
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment && segment !== "." && segment !== "..");

  return {
    id: fixtureUploadId(title, index, usedIds),
    title,
    kind: file.kind,
    status: "ready",
    summary: previewText(
      "A local browser-preview copy. It was not saved to your workspace.",
      "浏览器预览中的本地副本，不会保存到工作区。",
    ),
    source,
    collectionPath: ["Imported", ...sourceSegments].join("/"),
    collectionRoot: "Browser preview",
    sourceItems: [source],
    tags: file.tags ?? [],
    sourceType: "file",
    freshness: "fresh",
    indexState: "indexed",
    previewTier: "metadata",
    previewKind: file.kind,
    canInjectTrainingCard: false,
    updatedAt,
  };
}

export async function uploadBrowserPreviewResources(
  files: BrowserUploadResourceInput[],
  sessionId?: string,
): Promise<{
  sessionId: string;
  patch: Partial<BootstrapData>;
  uploadedCount: number;
  indexedCount: number;
  failedIndexCount: number;
  failedUploadCount: number;
  failedUploads: Array<{ fileName: string; message: string }>;
  truncated: boolean;
}> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const limitedFiles = files.slice(0, MAX_BROWSER_UPLOADS);

  if (isBrowserPreviewFixture()) {
    const injected = window.__TRAINER_BOOTSTRAP__;
    const bootstrap =
      injected && typeof injected === "object"
        ? (injected as BrowserPreviewBootstrap)
        : ({} as BrowserPreviewBootstrap);
    const currentResources = Array.isArray(bootstrap.resources) ? bootstrap.resources : [];
    const usedIds = new Set(currentResources.map((resource) => resource.id));
    const updatedAt = new Date().toISOString();
    const importedResources = limitedFiles.map((file, index) =>
      fixtureUploadedResource(file, index, usedIds, updatedAt),
    );
    const resources = [...currentResources, ...importedResources];

    window.__TRAINER_BOOTSTRAP__ = {
      ...bootstrap,
      resources,
    };

    return {
      sessionId: resolvedSessionId,
      patch: { resources },
      uploadedCount: importedResources.length,
      indexedCount: importedResources.length,
      failedIndexCount: 0,
      failedUploadCount: 0,
      failedUploads: [],
      truncated: files.length > MAX_BROWSER_UPLOADS,
    };
  }

  const workspaceId = previewWorkspaceId();
  const uploadedRecords: ResourceRecord[] = [];
  const failedUploads: Array<{ fileName: string; message: string }> = [];
  let indexedCount = 0;
  let failedIndexCount = 0;

  for (const file of limitedFiles) {
    let uploaded: ResourceRecord;
    try {
      const uploadResponse = await fetchPreview(`${baseUrl()}/resource/upload`, {
        method: "POST",
        headers: asJsonHeaders(),
        body: JSON.stringify({
          session_id: resolvedSessionId,
          workspace_id: workspaceId,
          kind: file.kind,
          name: file.name,
          source: file.source ?? file.name,
          ...(file.kind === "url"
            ? { source_type: "url" }
            : {
                content: file.content,
                content_encoding: file.contentEncoding ?? "utf-8",
              }),
          tags: file.tags ?? [],
        }),
      }, "upload");

      if (!uploadResponse.ok) {
        await throwPreviewHttpFailure(uploadResponse, "upload");
      }

      uploaded = await readPreviewJson<ResourceRecord>(uploadResponse, "upload");
    } catch (error) {
      failedUploads.push({
        fileName: file.name,
        message: previewErrorDetail(error) || previewFailureMessage("provider_error"),
      });
      continue;
    }

    uploadedRecords.push(uploaded);

    try {
      const indexResponse = await fetchPreview(`${baseUrl()}/resource/index`, {
        method: "POST",
        headers: asJsonHeaders(),
        body: JSON.stringify({
          session_id: resolvedSessionId,
          workspace_id: workspaceId,
          resource_id: uploaded.id,
          enable_network: uploaded.kind === "url",
        }),
      }, "upload");

      if (indexResponse.ok) {
        const indexed = await readPreviewJson<ResourceRecord>(indexResponse, "upload");
        const existingIndex = uploadedRecords.findIndex((item) => item.id === indexed.id);
        if (existingIndex >= 0) {
          uploadedRecords[existingIndex] = indexed;
        }
        if (isCompletedBrowserPreviewResourceIndex(indexed)) {
          indexedCount += 1;
        } else {
          failedIndexCount += 1;
        }
      } else {
        failedIndexCount += 1;
      }
    } catch {
      failedIndexCount += 1;
    }
  }

  if (limitedFiles.length > 0 && uploadedRecords.length === 0) {
    throw new Error(
      failedUploads[0]?.message ?? previewFailureMessage("provider_error"),
    );
  }

  const summaryResponse = await fetchPreview(
    `${baseUrl()}/memory/summary?session_id=${encodeURIComponent(resolvedSessionId)}&workspace_id=${encodeURIComponent(
      workspaceId,
    )}`,
    {},
    "upload",
  );
  if (!summaryResponse.ok) {
    await throwPreviewHttpFailure(summaryResponse, "upload");
  }
  const snapshot = await readPreviewJson(summaryResponse, "upload");
  const payload = mapSnapshotToBootstrap(snapshot);
  return {
    sessionId: resolvedSessionId,
    patch: {
      resources: payload.resources,
      memory: payload.memory,
      workspaceTrainingState: payload.workspaceTrainingState,
      plan: payload.plan,
      conversation: payload.conversation,
      suggestedActions: payload.suggestedActions,
      reviewQueueSummary: payload.reviewQueueSummary,
      nextReviewDue: payload.nextReviewDue,
    },
    uploadedCount: uploadedRecords.length,
    indexedCount,
    failedIndexCount,
    failedUploadCount: failedUploads.length,
    failedUploads,
    truncated: files.length > MAX_BROWSER_UPLOADS,
  };
}

/**
 * P2: save one finished analysis reply as a Research Brief library asset,
 * straight from the browser preview. The server drafts and validates; this
 * stub only forwards the learner's goal, the reply and the attached ids.
 */
export async function saveBrowserPreviewResearchBrief(
  input: { researchGoal: string; reply: string; resourceIds: string[]; contextId?: string },
  sessionId?: string,
): Promise<ResearchBriefView> {
  const resolvedSessionId = await ensureBrowserPreviewSession(sessionId);
  const providerOverride = buildPreviewProviderOverride();
  // The fixture never fabricates a brief: the request still goes to a live
  // sidecar, and without one the honest network failure surfaces as an error.
  const response = await fetchPreview(`${baseUrl()}/resource/research-brief/draft`, {
    method: "POST",
    headers: asJsonHeaders(),
    body: JSON.stringify({
      session_id: resolvedSessionId,
      workspace_id: previewWorkspaceId(),
      context_id: input.contextId ?? previewWorkspaceId(),
      researchGoal: input.researchGoal,
      reply: input.reply,
      resourceIds: input.resourceIds,
      responseLanguage: resolvePreviewLanguage(),
      ...(providerOverride ? { provider: providerOverride.provider, api_key: providerOverride.apiKey } : {}),
      save: true,
    }),
  }, "upload");
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(detail.slice(0, 200) || `Research brief failed (${response.status})`);
  }
  const payload = asRecord(await response.json());
  const brief = mapResearchBriefAsset(payload?.asset);
  if (payload?.saved !== true || !brief) throw new Error("The saved research brief was not returned.");
  return brief;
}

function createPreviewSnapshotBaseline(): BootstrapData {
  const baseline = createNeutralBootstrapData("connected");
  return {
    ...baseline,
    workspaceName: DEV_WORKSPACE_NAME,
    sessionLabel: "Preview session",
    profile: { ...baseline.profile, weeklyHours: 4, preferredStyle: "" },
    plan: { ...baseline.plan, id: "preview-plan", title: "Training plan" },
    task: { ...baseline.task, id: "preview-task" },
    evaluation: { ...baseline.evaluation, updatedAt: "Just now" },
  };
}

function mapSnapshotToBootstrap(snapshot: unknown): BootstrapData {
  const record = asRecord(snapshot);
  const provider = asRecord(record?.provider);
  const memory = asRecord(record?.memory);
  const mappedMemoryWorkspace = asRecord(memory?.workspace);
  const scopedPreviewWorkspaceId =
    asString(mappedMemoryWorkspace?.workspace_id ?? mappedMemoryWorkspace?.workspaceId)?.trim() ||
    previewWorkspaceId();
  const previewProvider = buildPreviewProviderView(activePreviewProviderRecord());
  const fallbackCapabilities = previewProtocolCapabilityDefaults("openai_chat_completions_compatible");
  const baseProviderConfig: ProviderConfigView = {
    configured: Boolean(provider),
    name: asString(provider?.name) ?? "",
    baseUrl: "",
    model: asString(provider?.model) ?? "",
    apiKeyConfigured: false,
    capabilities: fallbackCapabilities,
    availableModels: [],
    resolvedModel: undefined,
    modelListStatus: "idle",
    modelListDetail: undefined,
    cacheFetchedAt: undefined,
    cacheExpiresAt: undefined,
    cacheSource: undefined,
    modelErrorCategory: undefined,
    modelStatusCode: undefined,
    modelRetryable: undefined,
    protocol: "openai_chat_completions_compatible",
    protocolFamily: providerProtocolFamily("openai_chat_completions_compatible"),
    credentialMode: "ui_proxy",
  };
  const effectiveProviderConfig = previewProvider ?? baseProviderConfig;
  const effectiveProviderProtocol = normalizeProviderProtocol(effectiveProviderConfig.protocol);

  const mapped = mapCanonicalSidecarSnapshotToBootstrapData(
    snapshot,
    createPreviewSnapshotBaseline(),
    {
      workspaceId: scopedPreviewWorkspaceId,
      workspaceName: DEV_WORKSPACE_NAME,
      paired: true,
      normalizeText: normalizeCoachSurfaceText,
      previewMode: true,
    },
  );
  return {
    ...mapped,
    workspaceName: DEV_WORKSPACE_NAME,
    sessionLabel: "Preview session",
    connection: {
      state: "connected",
      provider: {
        name: effectiveProviderConfig.name || asString(provider?.name) || "Preview sidecar",
        model:
          effectiveProviderConfig.resolvedModel?.trim() ||
          effectiveProviderConfig.model ||
          asString(provider?.model) ||
          "Not configured",
        capabilities: effectiveProviderConfig.capabilities,
        protocol: effectiveProviderProtocol,
        protocolFamily:
          effectiveProviderConfig.protocolFamily ?? providerProtocolFamily(effectiveProviderProtocol),
      },
    },
    providerConfig: effectiveProviderConfig,
    liveContext: {
      activeFile: undefined,
      activeLanguageId: undefined,
      selectionRange: undefined,
      selectionPreview: undefined,
      diagnosticsSummary: "",
      documentVersion: undefined,
      recentFiles: [],
      recentEditedFiles: [],
      relatedFiles: [],
      diagnosticErrors: undefined,
      diagnosticWarnings: undefined,
    },
  };
}

function mapTurnPayloadToPatch(payload: unknown): Partial<BootstrapData> {
  const record = asRecord(payload);
  const snapshot = asRecord(record?.snapshot);
  const reply = asRecord(record?.reply);
  const pedagogy = asRecord(record?.pedagogy);
  const base = mapSnapshotToBootstrap(snapshot ?? {});
  const mappedConversation =
    base.conversation.length > 0
      ? base.conversation
      : reply
        ? [mapConversationMessage(reply, 0, { previewMode: true, normalizeText: normalizeCoachSurfaceText })]
        : [];
  return {
    conversation: mappedConversation,
    memory: base.memory,
    workspaceTrainingState: base.workspaceTrainingState,
    profile: base.profile,
    plan: base.plan,
    task: base.task,
    evaluation: base.evaluation,
    coachingState: base.coachingState,
    coachTurn: base.coachTurn,
    coachFocus: base.coachFocus,
    coachOrientation:
      normalizeCoachOrientationRecord(record?.coach_orientation) ??
      normalizeCoachOrientationRecord(snapshot?.coach_orientation) ??
      base.coachOrientation,
    planRuntimeStatus: base.planRuntimeStatus,
    implementationGuide:
      mapImplementationGuide(
        record?.implementation_guide ?? snapshot?.implementation_guide ?? pedagogy?.implementation_guide,
        normalizeCoachSurfaceText,
      ) ?? base.implementationGuide,
    projectIdeas:
      mapProjectIdeas(
        record?.project_ideas ?? snapshot?.project_ideas ?? pedagogy?.project_ideas,
        normalizeCoachSurfaceText,
      ) ?? base.projectIdeas,
    projectAdaptationGuide:
      mapProjectAdaptationGuide(
        record?.project_adaptation_guide ??
          record?.adaptation_guide ??
          snapshot?.project_adaptation_guide ??
          snapshot?.adaptation_guide ??
          pedagogy?.project_adaptation_guide ??
          pedagogy?.adaptation_guide,
      ) ?? base.projectAdaptationGuide,
    principleNotes:
      mapPrincipleNote(
        record?.principle_notes ??
          record?.principle_note ??
          snapshot?.principle_notes ??
          snapshot?.principle_note ??
          pedagogy?.principle_notes ??
          pedagogy?.principle_note,
      ) ?? base.principleNotes,
    resources: base.resources,
    reviewQueueSummary: base.reviewQueueSummary,
    nextReviewDue: base.nextReviewDue,
  };
}

export async function fetchBrowserPreviewSessionConversation(
  sessionId: string,
): Promise<ConversationMessage[]> {
  const trimmed = sessionId.trim();
  if (!trimmed || isBrowserPreviewFixture()) {
    return [];
  }
  const params = new URLSearchParams({
    session_id: trimmed,
    workspace_id: previewWorkspaceId(),
    fields: "full",
  });
  const response = await fetchPreview(
    `${baseUrl()}/snapshot?${params.toString()}`,
    {
      method: "GET",
      headers: asJsonHeaders(),
    },
    "session",
  );
  if (!response.ok) {
    await throwPreviewHttpFailure(response, "session");
  }
  const raw = await readPreviewJson<Record<string, unknown>>(response, "session");
  const inner = (
    raw.snapshot && typeof raw.snapshot === "object" && !Array.isArray(raw.snapshot)
      ? raw.snapshot
      : raw
  ) as Record<string, unknown>;
  const messages = Array.isArray(inner.messages) ? inner.messages : [];
  return messages.map((item, index) =>
    mapConversationMessage(item, index, {
      previewMode: true,
      normalizeText: normalizeCoachSurfaceText,
    }),
  );
}

export async function renderBrowserPreviewExportPdf(payload: {
  title: string;
  markdown: string;
  filename: string;
}): Promise<Blob> {
  const response = await fetchPreview(
    `${baseUrl()}/resource/export/render`,
    {
      method: "POST",
      headers: asJsonHeaders(),
      body: JSON.stringify({
        title: payload.title,
        markdown: payload.markdown,
        format: "pdf",
        filename: payload.filename,
      }),
    },
    "session",
  );
  if (!response.ok) {
    await throwPreviewHttpFailure(response, "session");
  }
  return await response.blob();
}
