import type { ResearchBriefView } from "../../../../shared/src/researchBrief";
import type { ResourceSearchMode } from "../../../../shared/src/resourceSearch";
import type {
  BootstrapData,
  BrowserUploadResourceInput,
  CoachSessionSummary,
  CoachSettingsRequest,
  ConversationMessage,
  HostMessage,
  ProviderConfigView,
  SessionMessageRequest,
  ThinkingConfigInput,
} from "./types";

type PreviewProviderActionResult = {
  sessionId: string;
  messages: HostMessage[];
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

interface BrowserPreviewResourceSearchRequest {
  query: string;
  requestId: string;
  mode?: ResourceSearchMode;
  topK?: number;
  projectOnly?: boolean;
}

/**
 * Pure adapter contract for standalone developer browser-preview surfaces.
 *
 * Production surfaces (VS Code Webview and the Browser Extension Side Panel)
 * never register or bundle the `preview-sidecar` implementation; only the
 * standalone preview harness wires it at runtime.
 */
export interface BrowserPreviewAdapter {
  browserPreviewSidecarHeaders?(baseHeaders?: Record<string, string>): Record<string, string>;
  browserUploadLimit(): number;
  clearBrowserPreviewProvider(sessionId?: string): Promise<PreviewProviderActionResult>;
  ensureBrowserPreviewSidecar(): Promise<string>;
  fetchBrowserPreviewBootstrap(
    sessionId?: string,
    forceLive?: boolean,
  ): Promise<{ sessionId: string; message: HostMessage }>;
  fetchBrowserPreviewSessionConversation(
    sessionId: string,
  ): Promise<ConversationMessage[]>;
  renderBrowserPreviewExportPdf(payload: {
    title: string;
    markdown: string;
    filename: string;
  }): Promise<Blob>;
  generateBrowserPreviewSkillDraft(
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
  >;
  listBrowserPreviewDraftModels(
    draft: PreviewProviderDraftInput,
    apiKey: string,
  ): Promise<string[]>;
  refreshBrowserPreviewProviderModels(
    draftOrSessionId?: PreviewProviderDraftInput | string,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  refreshBrowserPreviewProviderProfiles(
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  saveBrowserPreviewCoachSettings(
    request: CoachSettingsRequest,
    sessionId?: string,
  ): Promise<{ sessionId: string; message: HostMessage }>;
  saveBrowserPreviewProvider(
    draft: PreviewProviderDraftInput,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  saveBrowserPreviewProviderProfile(
    draft: PreviewProviderDraftInput,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  saveBrowserPreviewResearchBrief(
    input: { researchGoal: string; reply: string; resourceIds: string[]; contextId?: string },
    sessionId?: string,
  ): Promise<ResearchBriefView>;
  searchBrowserPreviewResources(
    request: BrowserPreviewResourceSearchRequest,
    sessionId?: string,
  ): Promise<{ sessionId: string; message: HostMessage }>;
  sendBrowserPreviewMessage(
    request: SessionMessageRequest,
    sessionId?: string,
  ): Promise<{ sessionId: string; message: HostMessage }>;
  /** Hand a learner interjection to the scripted reply that is streaming. */
  steerBrowserPreviewStream(text: string): boolean;
  streamBrowserPreviewMessage(
    request: SessionMessageRequest,
    sessionId: string,
    callbacks: {
      onStart: (message: HostMessage) => void;
      onChunk: (message: HostMessage) => void;
      onComplete: (message: HostMessage, nextSessionId: string) => void;
      onError: (message: HostMessage) => void;
      onCancelled?: (message: HostMessage) => void;
    },
  ): Promise<void>;
  switchBrowserPreviewProviderModel(
    model: string,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  switchBrowserPreviewProviderProfile(
    profileId: string,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  setBrowserPreviewProviderThinking(
    thinking: ThinkingConfigInput,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  renameBrowserPreviewSession(
    sessionId: string,
    title: string,
  ): Promise<{ ok: boolean; sessionId: string; title: string; sessions: CoachSessionSummary[] }>;
  deleteBrowserPreviewSession(
    sessionId: string,
  ): Promise<{ ok: boolean; deletedSessionId: string; activeSessionId: string | null; sessions: CoachSessionSummary[] }>;
  testBrowserPreviewProvider(
    draftOrSessionId?: PreviewProviderDraftInput | string,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
  uploadBrowserPreviewResources(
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
  }>;
  useBrowserPreviewProviderTemplate(
    templateLabel?: string,
    sessionId?: string,
  ): Promise<PreviewProviderActionResult>;
}

let registeredAdapter: BrowserPreviewAdapter | undefined;

export function registerBrowserPreviewAdapter(
  adapter: BrowserPreviewAdapter | undefined,
): void {
  registeredAdapter = adapter;
}

export function getBrowserPreviewAdapter(): BrowserPreviewAdapter | undefined {
  return registeredAdapter;
}

const PREVIEW_SIDECAR_TOKEN_STORAGE_KEY = "trainer:webview:preview:sidecar-token";

function readStandalonePreviewSidecarToken(): string | undefined {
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
      window.sessionStorage?.setItem(PREVIEW_SIDECAR_TOKEN_STORAGE_KEY, fromQuery);
      return fromQuery;
    }
    const stored = window.sessionStorage?.getItem(PREVIEW_SIDECAR_TOKEN_STORAGE_KEY)?.trim();
    if (stored) {
      return stored;
    }
  } catch {
    // Session storage may be unavailable in restricted contexts.
  }
  return undefined;
}

/**
 * Decorate standalone / browser-preview sidecar requests with the active
 * `x-trainer-token` without pulling browser-preview modules into the VS Code
 * webview bundle.
 */
export function withPreviewSidecarTokenHeaders(
  baseHeaders?: Record<string, string>,
): Record<string, string> {
  if (registeredAdapter?.browserPreviewSidecarHeaders) {
    return registeredAdapter.browserPreviewSidecarHeaders(baseHeaders);
  }
  const headers: Record<string, string> = { ...(baseHeaders ?? {}) };
  const token = readStandalonePreviewSidecarToken();
  if (token && !Object.keys(headers).some((key) => key.toLowerCase() === "x-trainer-token")) {
    headers["x-trainer-token"] = token;
  }
  return headers;
}

export async function requireBrowserPreviewAdapter(): Promise<BrowserPreviewAdapter> {
  if (!registeredAdapter) {
    throw new Error("Browser preview adapter is not installed in this host surface.");
  }
  return registeredAdapter;
}
