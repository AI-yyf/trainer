import { handleSidePanelFetchBlob } from "./chromeSidePanelBlob";
import { trainerCommands } from "../../../../shared/src/commands";
import { normalizeUserRelationshipMaturity } from "../../../../shared/src/models";
import {
  normalizeTurnMemoryUpdates,
  type TrainerResourceOperationKind,
} from "../../../../shared/src/protocol";
import {
  asRecord,
  mergeCanonicalUserProfile,
  normalizeCrossDomainCapabilityOverview,
  normalizeGlobalUserProfile,
  normalizeIdentityFilesSnapshot,
  normalizeLatestTokenUsage,
  normalizePersonalMemoryItems,
} from "../../../../shared/src/snapshotMapper";
import { parseToolCallArguments } from "../../../../shared/src/turnProcessTimeline";
import type { WebviewSyncEnvelope } from "../../../../shared/src/webviewSync";
import { extractSidePanelCompleteExtras, parseSidecarHttpError } from "./sidePanelStreamHelpers"; import { createSidePanelAutoSyncBridge, extractSseStagedUpdateHint } from "./sidePanelAutoSyncBridge";
import type { ChromeExtensionGlobals, ChromeTabLike } from "./chromeExtensionApi";
import {
  buildStreamRequestBody,
  classifyResourceHandoffReason,
  computeReconnectDelayMs,
  consumeSseFrames,
  finalizeBootstrapPayload,
  finiteNumber,
  formatActiveTabLabel,
  isHttpUrl,
  nonEmptyString,
  omitUndefined,
  pickString,
  resolveCurrentLanguage,
  resolveUsageWindowDays,
  resourceTrainingHandoffRequest,
  trainingPersistenceRequestId,
} from "./chromeSidePanelHelpers";
import { buildExtendedTrainingLaneRequest, buildPlanLaneRequest, buildUserApiCommandRequest, isExtendedTrainingCommand, isPlanLaneCommand } from "./sidePanelCommandRoutes";
import { buildPreservedHumanCentricOverlay, isDisplayableBrowserPageUrl, isReadableWebPageUrl } from "./sidePanelPagePolicy";
export { buildExtendedTrainingLaneRequest as buildTrainingLaneRequest };
import { continueInVsCodeTarget } from "./continueInVsCode";
import { registerWorkbenchHostTransport, type WorkbenchHostTransport } from "./hostTransport";
import { sanitizeImageAttachments } from "./imageAttachments";
import {
  coachConversationMarkdown,
  exportChatStatusText,
  sanitizeExportFilename,
  triggerBlobDownload,
} from "./shareUtils";
import {
  mapSidecarSnapshotToBootstrapData,
  type BrowserTabLiveSummary,
  type RedactedWorkspaceProviderSummary,
} from "./sidecarSnapshotMapper";
import type {
  BootstrapData,
  CoachSessionSummary,
  CoachSettingsRequest,
  ComposerLanguage,
  HostMessage,
  LocalUsageInsights,
  PersistedWorkbenchState,
  ResourceDetailRecord,
  ResourceSearchState,
  ResourceTrainingHandoffResult,
  SessionMessageRequest,
  SidePanelProject,
  SidePanelProjectsPayload,
  StreamMessageRequest,
  WebviewAction,
} from "./types";

const WEBVIEW_STATE_STORAGE_KEY = "trainer:sidepanel:webviewState";
const SESSION_STORAGE_KEY = "trainer.sidepanel.session";
const HOST_DEEP_LINK_BASE = "vscode://local.trainer-extension/";
const GOAL_CONTROL_ACTIONS = new Set(["start", "pause", "resume", "complete", "clear"]);
const CAPTURE_OK_STATUSES = new Set(["ok", "duplicated", "queued"]);

export { continueInVsCodeTarget } from "./continueInVsCode";

function scopedStorageKey(prefix: string, workspaceId: string): string {
  const cleaned = String(workspaceId || "").trim();
  return cleaned && cleaned !== "browser-workspace" ? `${prefix}:${cleaned}` : prefix;
}

export function webviewStateStorageKey(workspaceId: string): string {
  return scopedStorageKey(WEBVIEW_STATE_STORAGE_KEY, workspaceId);
}

function sessionStorageKey(workspaceId: string): string {
  return scopedStorageKey(SESSION_STORAGE_KEY, workspaceId);
}

/**
 * Action types the side panel leaves unanswered on purpose (receipts,
 * diagnostics, UI preferences, and model-list prefetch). Anything else that
 * reaches the end of `dispatchAction` answers with an explicit failure.
 */
const UNANSWERED_ACTION_TYPES: ReadonlySet<string> = new Set([
  "state/ack",
  "ui/coachDraftPrefillApplied",
  "provider/cancelTest",
  "debug/error",
  "debug/visibleFacts",
  "ui/liveFollow",
  "ui/focus",
  "ui/collapseToSidebar",
  "settings/primeProviderModels",
]);

const AUTH_KEYS = {
  baseUrl: "trainerCapture.baseUrl",
  credential: "trainerCapture.credential",
  workspaceId: "trainerCapture.workspaceId",
  workspaceName: "trainerCapture.workspaceName",
  pinnedWorkspaceId: "trainerCapture.pinnedWorkspaceId",
  pinnedWorkspaceName: "trainerCapture.pinnedWorkspaceName",
} as const;

/** Where the service worker stages a question sent from a page's context menu. */
const PENDING_QUESTION_KEY = "trainerCapture.pendingQuestion";

interface BrowserPairedAuth {
  baseUrl: string;
  credential: string;
  workspaceId: string;
  workspaceName: string;
}

interface ChromeSidePanelPlatformAdapter {
  storageGet?: (defaults: Record<string, unknown>) => Promise<Record<string, unknown>>;
  storageSet?: (items: Record<string, unknown>) => Promise<void>;
  sendRuntimeMessage?: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  queryActiveTab?: () => Promise<ChromeTabLike | undefined>;
  fetchFn?: typeof fetch;
  extensionVersion?: string;
}

interface CreateChromeSidePanelTransportOptions {
  initialPersistedState?: PersistedWorkbenchState;
  initialWorkspaceId?: string;
  platform?: ChromeSidePanelPlatformAdapter;
  enableEventStream?: boolean;
}

type SidecarMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface SidecarFetchOptions {
  method?: SidecarMethod;
  body?: unknown;
  accept?: string;
  cache?: RequestCache;
  signal?: AbortSignal;
  includeSession?: boolean;
}

interface SidePanelBridgeCopy {
  connectInVsCode: string;
  openedSettingsInVsCode: string;
  notConnected: string;
  unsupportedTrainingInBrowser: string;
  unsupportedActionInBrowser: string;
  branchUnavailable: string;
  streamFailed: string;
  streamInterrupted: string;
  sidecarVersionMismatch: string;
}

const SIDEPANEL_BRIDGE_COPY: Record<ComposerLanguage, SidePanelBridgeCopy> = {
  "zh-CN": {
    connectInVsCode: "请先在 VS Code 中打开 Trainer 完成连接。",
    openedSettingsInVsCode: "已在 VS Code 中打开 Trainer 设置以管理模型连接与工作区。",
    notConnected: "尚未连接到 VS Code，请先在 VS Code 中打开 Trainer。",
    unsupportedTrainingInBrowser: "此练习操作需要在 VS Code 中完成并验证结果，当前未保存。请切回 VS Code 继续。",
    unsupportedActionInBrowser: "此操作需要在 VS Code 中完成，请切回 VS Code 继续。",
    branchUnavailable: "这条支线没有开成：请等当前回复结束，或稍后再试。",
    streamFailed: "回复流中断。",
    streamInterrupted: "回复在完成前中断。",
    sidecarVersionMismatch: "当前连接的本地 Trainer 服务版本与扩展（{detail}）不一致，请打开 VS Code 中的 Trainer 或更新独立服务。",
  },
  "en-US": {
    connectInVsCode: "Open Trainer in VS Code first to connect this workspace.",
    openedSettingsInVsCode: "Opened Trainer Settings in VS Code to manage model and workspace connection.",
    notConnected: "Not connected to VS Code. Open Trainer in VS Code first.",
    unsupportedTrainingInBrowser: "This practice step must be completed and verified in VS Code; nothing was saved. Continue in VS Code.",
    unsupportedActionInBrowser: "This action is only available in VS Code. Open Trainer in VS Code to continue.",
    branchUnavailable: "The side thread could not be opened: wait for the reply to finish, then try again.",
    streamFailed: "Stream failed.",
    streamInterrupted: "Stream interrupted before completion.",
    sidecarVersionMismatch: "Connected Trainer service version does not match this extension ({detail}). Open Trainer in VS Code or update the standalone service.",
  },
  "es-ES": {
    connectInVsCode: "Abre primero Trainer en VS Code para conectar este espacio de trabajo.",
    openedSettingsInVsCode: "Se abrió Ajustes de Trainer en VS Code para gestionar el modelo y el espacio de trabajo.",
    notConnected: "Sin conexión con VS Code. Abre primero Trainer en VS Code.",
    unsupportedTrainingInBrowser: "Este paso de práctica debe completarse y verificarse en VS Code; no se guardó nada. Continúa en VS Code.",
    unsupportedActionInBrowser: "Esta acción solo está disponible en VS Code. Abre Trainer en VS Code para continuar.",
    branchUnavailable: "No se pudo abrir el hilo aparte: espera a que termine la respuesta y vuelve a intentarlo.",
    streamFailed: "El flujo falló.",
    streamInterrupted: "El flujo se interrumpió antes de completarse.",
    sidecarVersionMismatch: "La versión del servicio local de Trainer no coincide con esta extensión ({detail}). Abre Trainer en VS Code o actualiza el servicio independiente.",
  },
  "fr-FR": {
    connectInVsCode: "Ouvrez d'abord Trainer dans VS Code pour connecter cet espace de travail.",
    openedSettingsInVsCode: "Réglages Trainer ouverts dans VS Code pour gérer le modèle et l'espace de travail.",
    notConnected: "Non connecté à VS Code. Ouvrez d'abord Trainer dans VS Code.",
    unsupportedTrainingInBrowser: "Cette étape pratique doit être effectuée et vérifiée dans VS Code ; rien n'a été enregistré. Continuez dans VS Code.",
    unsupportedActionInBrowser: "Cette action est uniquement disponible dans VS Code. Ouvrez Trainer dans VS Code pour continuer.",
    branchUnavailable: "Le fil à part n’a pas pu être ouvert : attendez la fin de la réponse, puis réessayez.",
    streamFailed: "Le flux a échoué.",
    streamInterrupted: "Le flux a été interrompu avant la fin.",
    sidecarVersionMismatch: "La version du service local Trainer ne correspond pas à cette extension ({detail}). Ouvrez Trainer dans VS Code ou mettez à jour le service autonome.",
  },
  "de-DE": {
    connectInVsCode: "Öffne zuerst Trainer in VS Code, um diesen Arbeitsbereich zu verbinden.",
    openedSettingsInVsCode: "Trainer-Einstellungen in VS Code geöffnet, um Modell und Arbeitsbereich zu verwalten.",
    notConnected: "Nicht mit VS Code verbunden. Öffne zuerst Trainer in VS Code.",
    unsupportedTrainingInBrowser: "Dieser Übungsschritt muss in VS Code abgeschlossen und geprüft werden; nichts wurde gespeichert. Fahre in VS Code fort.",
    unsupportedActionInBrowser: "Diese Aktion ist nur in VS Code verfügbar. Öffne Trainer in VS Code, um fortzufahren.",
    branchUnavailable: "Der Seitenfaden konnte nicht geöffnet werden: warte, bis die Antwort fertig ist, und versuche es dann erneut.",
    streamFailed: "Der Stream ist fehlgeschlagen.",
    streamInterrupted: "Der Stream wurde vor Abschluss unterbrochen.",
    sidecarVersionMismatch: "Die Version des lokalen Trainer-Dienstes stimmt nicht mit dieser Erweiterung ({detail}) überein. Öffne Trainer in VS Code oder aktualisiere den eigenständigen Dienst.",
  },
  "ja-JP": {
    connectInVsCode: "先に VS Code で Trainer を開いて接続してください。",
    openedSettingsInVsCode: "モデルとワークスペースを管理するため VS Code で Trainer 設定を開きました。",
    notConnected: "VS Code に接続されていません。先に VS Code で Trainer を開いてください。",
    unsupportedTrainingInBrowser: "この練習ステップは VS Code で完了・検証する必要があります（保存されていません）。VS Code に戻って続けてください。",
    unsupportedActionInBrowser: "この操作は VS Code でのみ利用できます。VS Code で Trainer を開いて続けてください。",
    branchUnavailable: "この脇線を開けませんでした。回答が終わってからもう一度お試しください。",
    streamFailed: "ストリームが失敗しました。",
    streamInterrupted: "ストリームが完了前に中断されました。",
    sidecarVersionMismatch: "接続中のローカル Trainer サービスのバージョンが拡張機能（{detail}）と一致しません。VS Code で Trainer を開くか、スタンドアロンサービスを更新してください。",
  },
  "ko-KR": {
    connectInVsCode: "먼저 VS Code에서 Trainer를 열어 연결을 완료하세요.",
    openedSettingsInVsCode: "모델 및 작업 공간 연결을 관리하기 위해 VS Code에서 Trainer 설정을 열었습니다.",
    notConnected: "VS Code에 연결되지 않았습니다. 먼저 VS Code에서 Trainer를 여세요.",
    unsupportedTrainingInBrowser: "이 연습 단계는 VS Code에서 완료하고 검증해야 하며 저장되지 않았습니다. VS Code에서 계속하세요.",
    unsupportedActionInBrowser: "이 작업은 VS Code에서만 사용할 수 있습니다. VS Code에서 Trainer를 열어 계속하세요.",
    branchUnavailable: "이 가지 대화를 열지 못했습니다. 답변이 끝난 뒤 다시 시도하세요.",
    streamFailed: "스트림이 실패했습니다.",
    streamInterrupted: "스트림이 완료되기 전에 중단되었습니다.",
    sidecarVersionMismatch: "연결된 로컬 Trainer 서비스 버전이 이 확장 프로그램({detail})과 일치하지 않습니다. VS Code에서 Trainer를 열거나 독립 서비스를 업데이트하세요.",
  },
  "pt-BR": {
    connectInVsCode: "Abra primeiro o Trainer no VS Code para conectar este espaço de trabalho.",
    openedSettingsInVsCode: "Configurações do Trainer abertas no VS Code para gerenciar o modelo e o espaço de trabalho.",
    notConnected: "Não conectado ao VS Code. Abra primeiro o Trainer no VS Code.",
    unsupportedTrainingInBrowser: "Esta etapa prática precisa ser concluída e verificada no VS Code; nada foi salvo. Continue no VS Code.",
    unsupportedActionInBrowser: "Esta ação está disponível apenas no VS Code. Abra o Trainer no VS Code para continuar.",
    branchUnavailable: "Não foi possível abrir o ramo: aguarde o fim da resposta e tente de novo.",
    streamFailed: "O stream falhou.",
    streamInterrupted: "O stream foi interrompido antes de concluir.",
    sidecarVersionMismatch: "A versão do serviço local do Trainer não corresponde a esta extensão ({detail}). Abra o Trainer no VS Code ou atualize o serviço independente.",
  },
};

const getChromeApi = (): ChromeExtensionGlobals | undefined => {
  const candidate = (globalThis as { chrome?: ChromeExtensionGlobals }).chrome;
  return candidate && typeof candidate === "object" ? candidate : undefined;
};

function settleChromeAsync<T>(
  invoke: (finish: (value: unknown) => void) => Promise<unknown> | void,
  fallback: () => T,
  transform: (value: unknown) => T,
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: T) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const finish = (value: unknown) => settle(transform(value));
    try {
      const maybePromise = invoke(finish);
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
        void (maybePromise as Promise<unknown>).then(finish, () => settle(fallback()));
      }
    } catch {
      settle(fallback());
    }
  });
}

async function storageGet(defaults: Record<string, unknown>): Promise<Record<string, unknown>> {
  const storage = getChromeApi()?.storage?.local;
  if (!storage) return { ...defaults };
  return settleChromeAsync(
    (finish) => storage.get(defaults, finish),
    () => ({ ...defaults }),
    (value) => (value && typeof value === "object" ? { ...defaults, ...(value as Record<string, unknown>) } : { ...defaults }),
  );
}

async function storageSet(items: Record<string, unknown>): Promise<void> {
  const storage = getChromeApi()?.storage?.local;
  if (!storage) return;
  await settleChromeAsync(
    (finish) => storage.set(items, () => finish(undefined)),
    () => undefined,
    () => undefined,
  );
}

async function sendRuntimeMessage(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const runtime = getChromeApi()?.runtime;
  if (!runtime || typeof runtime.sendMessage !== "function") return {};
  return settleChromeAsync(
    (finish) => runtime.sendMessage(message, (res) => finish(getChromeApi()?.runtime?.lastError ? {} : res)),
    () => ({}),
    (value) => (value && typeof value === "object" ? (value as Record<string, unknown>) : {}),
  );
}

/**
 * Creates a `WorkbenchHostTransport` that mounts the exact VS Code React
 * sidebar (`extension/webview`) inside the Browser Extension MV3 `sidePanel`.
 */
export function createChromeSidePanelTransport(
  options: CreateChromeSidePanelTransportOptions = {},
): WorkbenchHostTransport {
  let persistedState = options.initialPersistedState;
  const platform = options.platform;
  const getFromStorage = platform?.storageGet ?? storageGet;
  const setInStorage = platform?.storageSet ?? storageSet;
  const sendToRuntime = platform?.sendRuntimeMessage ?? sendRuntimeMessage;
  const doFetch = platform?.fetchFn ?? fetch;
  const subscriptions = new Set<{ listener: (message: unknown) => void }>();

  let syncGeneration = 1;
  let syncRevision = 0;
  let sessionSwitchEpoch = 0;
  let activeSessionId = "";
  let activeWorkspaceId = nonEmptyString(options.initialWorkspaceId) ?? "browser-workspace";
  let currentAuth: BrowserPairedAuth | null = null;
  let pendingQuestionWhileHidden = false;
  let activeTabMeta: { id?: number; windowId?: number; url: string; title: string } | null = null;
  let latestBootstrap: BootstrapData | undefined;
  let activeStreamAbort: AbortController | null = null;
  let activeStreamId = "";
  let eventStreamAbort: AbortController | null = null;
  let eventStreamKey = "";
  let eventStreamRefreshPending = false;
  let deferredWorkspaceEventRefresh = false;
  let stagedSelection: { selection: string; url?: string; title?: string } | null = null;
  let liveSelection: { selection: string; url?: string; title?: string; anchor?: string } | null = null;
  let autoIncludePageUrl: string | null = null;
  const effectiveSelection = () => stagedSelection ?? liveSelection;
  let sidePanelProjects: SidePanelProject[] | undefined;
  let pinnedWorkspaceName = "";
  let personalHome: { workspaceId: string; baseUrl: string } | undefined;
  let followInFlight = false;
  let authRecoveryPromise: Promise<{
    ok: boolean;
    needsPairing: boolean;
    auth: BrowserPairedAuth | null;
    pinnedWorkspaceId: string;
  }> | null = null;
  const rejectedCredentials = new Set<string>();
  let lastRecoveredCredential = "";
  let lastReportedVersionMismatchKey = "";
  const expectedExtensionVersion = (): string =>
    nonEmptyString(platform?.extensionVersion ?? getChromeApi()?.runtime?.getManifest?.()?.version) ?? "";
  const sidePanelStatus: SidePanelProjectsPayload = {
    connection: "offline",
    workspaceId: "",
    workspaceName: "",
    pinnedWorkspaceId: "",
  };
  const shouldConnectEventStream =
    options.enableEventStream === true || (options.enableEventStream !== false && !platform?.fetchFn);

  const nextSyncEnvelope = (workspaceId = activeWorkspaceId, sessionId = activeSessionId): WebviewSyncEnvelope => {
    const baseRevision = syncRevision;
    syncRevision += 1;
    return {
      generation: syncGeneration,
      revision: syncRevision,
      baseRevision,
      messageId: `sidepanel-sync-${syncGeneration}-${syncRevision}`,
      workspaceId: workspaceId || "browser-workspace",
      sessionId: sessionId || "browser-session",
    };
  };

  const emitHostMessage = (message: HostMessage): void => {
    for (const sub of Array.from(subscriptions)) sub.listener(message);
  };

  const activeBridgeCopy = (): SidePanelBridgeCopy =>
    SIDEPANEL_BRIDGE_COPY[resolveCurrentLanguage(persistedState)] ?? SIDEPANEL_BRIDGE_COPY["en-US"];

  const emitOperationStatus = (
    tone: "info" | "success" | "error",
    message: string,
    extra?: {
      openInVsCode?: string;
      resourceOperation?: { kind: TrainerResourceOperationKind; requestId: string };
    },
  ): void => emitHostMessage({ type: "operation/status", payload: { tone, message, ...extra } });

  const emitStatePatch = (payload: Partial<BootstrapData>, workspaceId = activeWorkspaceId): void =>
    emitHostMessage({
      type: "state/patch",
      sync: nextSyncEnvelope(workspaceId, activeSessionId || "default"),
      payload,
    });

  const emitUnsupportedCommandStatus = (_target: string): void =>
    emitOperationStatus("error", activeBridgeCopy().unsupportedActionInBrowser);

  const emitResourceOperationResult = (
    operationKind: string,
    operationId: string | undefined,
    ok: boolean,
    message: string,
  ): void => {
    if (!message && !operationId) return;
    emitOperationStatus(
      ok ? "success" : "error",
      message,
      operationId
        ? { resourceOperation: { kind: operationKind as TrainerResourceOperationKind, requestId: operationId } }
        : undefined,
    );
  };

  const answerLibraryFolders = (operationId: string, ok: boolean, message: string, folders?: unknown): void => {
    if (!operationId) return;
    emitHostMessage({
      type: "library/folders",
      payload: { operationId, ok, message, ...(folders === undefined ? {} : { folders: folders as never }) },
    });
  };

  const openInVsCode = async (targetPath = "coach"): Promise<void> => {
    await sendToRuntime({ type: "trainer:open", url: `${HOST_DEEP_LINK_BASE}${targetPath.replace(/^\/+/, "")}` });
  };

  const fetchSidecarRaw = (
    auth: BrowserPairedAuth,
    path: string,
    req: SidecarFetchOptions = {},
  ): Promise<Response> => {
    const hasBody = req.body !== undefined;
    const bodyPayload =
      req.includeSession && activeSessionId && req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? { session_id: activeSessionId, ...(req.body as Record<string, unknown>) }
        : req.body;
    return doFetch(`${auth.baseUrl}${path}`, {
      ...(req.method ? { method: req.method } : {}),
      headers: {
        ...(hasBody ? { "Content-Type": "application/json" } : {}),
        ...(req.accept ? { Accept: req.accept } : {}),
        Authorization: `Bearer ${auth.credential}`,
      },
      ...(hasBody ? { body: JSON.stringify(bodyPayload) } : {}),
      ...(req.cache ? { cache: req.cache } : {}),
      ...(req.signal ? { signal: req.signal } : {}),
    });
  };

  const fetchSidecar = (
    auth: BrowserPairedAuth,
    path: string,
    req: SidecarFetchOptions = {},
  ): Promise<Response | null> => fetchSidecarRaw(auth, path, req).catch(() => null);

  const readResponseJson = async <T = unknown>(
    response: Response | null | undefined,
    fallback?: T,
  ): Promise<T | undefined> => {
    if (!response?.ok) return fallback;
    try {
      return (await response.json()) as T;
    } catch {
      return fallback;
    }
  };

  const fetchSidecarJson = async <T = unknown>(
    auth: BrowserPairedAuth,
    path: string,
    req: SidecarFetchOptions = {},
    fallback?: T,
  ): Promise<T | undefined> => readResponseJson<T>(await fetchSidecar(auth, path, req), fallback);

  const formatHttpFailure = (failMessage: string, response: Response | null): string =>
    response ? `${failMessage} (HTTP ${response.status})` : failMessage;

  const readPassiveActiveTab = async (): Promise<{ id?: number; windowId?: number; url: string; title: string } | null> => {
    try {
      const tab = platform?.queryActiveTab
        ? await platform.queryActiveTab()
        : (await getChromeApi()?.tabs?.query?.({ active: true, currentWindow: true }))?.[0];
      if (!tab || !isDisplayableBrowserPageUrl(tab.url)) {
        activeTabMeta = null;
        return null;
      }
      activeTabMeta = {
        id: typeof tab.id === "number" ? tab.id : undefined,
        windowId: typeof tab.windowId === "number" ? tab.windowId : undefined,
        url: tab.url,
        title: typeof tab.title === "string" ? tab.title : tab.url,
      };
      return activeTabMeta;
    } catch {
      activeTabMeta = null;
      return null;
    }
  };

  const extractTabContextOnDemand = async (): Promise<BrowserTabLiveSummary | undefined> => {
    const tab = await readPassiveActiveTab();
    if (!tab || !isReadableWebPageUrl(tab.url)) return undefined;
    if (typeof tab.id !== "number") return { url: tab.url, title: tab.title };
    const extracted = await sendToRuntime({ type: "trainer:extract-tab-context", tabId: tab.id, url: tab.url });
    const pageContext = asRecord(extracted.pageContext);
    const selection = nonEmptyString(pageContext?.selection);
    const content = nonEmptyString(pageContext?.content);
    const anchor = nonEmptyString(pageContext?.anchor);
    return {
      url: typeof pageContext?.url === "string" && isReadableWebPageUrl(pageContext.url) ? pageContext.url : tab.url,
      title: nonEmptyString(pageContext?.title) ?? tab.title,
      ...(selection ? { selection } : {}),
      ...(content ? { content } : {}),
      ...(anchor ? { anchor } : {}),
    };
  };

  const emitPageContext = (extra?: { includePage?: boolean }): void => {
    const activeSel = effectiveSelection();
    emitHostMessage({
      type: "ui/pageContext",
      payload: {
        ...(activeSel ? { selection: activeSel.selection } : {}),
        ...(typeof extra?.includePage === "boolean" ? { includePage: extra.includePage } : {}),
        title: activeTabMeta?.title ?? "",
        url: activeTabMeta?.url ?? "",
      },
    });
  };

  const urlWithoutHash = (raw: string | undefined | null): string => {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) return "";
    const hashIdx = trimmed.indexOf("#");
    return hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  };

  const takeStagedSelection = async (): Promise<{ autoIncludePage: boolean; url?: string }> => {
    try {
      // The staged question belongs to this panel's tab: another window's
      // question must not land here.
      const taken = (await sendToRuntime({ type: "trainer:take-pending-question", tabId: activeTabMeta?.id })) as
        | { question?: { selection?: unknown; url?: unknown; title?: unknown; autoIncludePage?: unknown } }
        | undefined;
      const questionObj = taken?.question && typeof taken.question === "object" ? taken.question : undefined;
      const selection = nonEmptyString(questionObj?.selection);
      const questionUrl = nonEmptyString(questionObj?.url);
      if (selection) {
        stagedSelection = {
          selection,
          ...(questionUrl ? { url: questionUrl } : {}),
          ...(typeof questionObj?.title === "string" ? { title: questionObj.title } : {}),
        };
      }
      return {
        autoIncludePage: Boolean(questionObj && questionObj.autoIncludePage === true && !selection),
        ...(questionUrl ? { url: questionUrl } : {}),
      };
    } catch {
      // Without a runtime the panel reads the page on demand.
      return { autoIncludePage: false };
    }
  };

  const emitSidePanelProjects = (patch: Partial<SidePanelProjectsPayload>): void => {
    Object.assign(sidePanelStatus, patch);
    emitHostMessage({
      type: "ui/sidePanelProjects",
      payload: { ...sidePanelStatus, ...(sidePanelProjects ? { projects: sidePanelProjects } : {}) },
    });
  };

  const pinnedProjectName = (pinnedWorkspaceId: string): string =>
    sidePanelProjects?.find((project) => project.workspaceId === pinnedWorkspaceId)?.workspaceName ??
    pinnedWorkspaceName;

  const loadPairedAuth = async (
    allowAutoPair = true,
    queryRuntimeState = true,
  ): Promise<{
    auth: BrowserPairedAuth | null;
    needsPairing: boolean;
    pinnedWorkspaceId: string;
  }> => {
    // Check the installation's service before reading a previously paired
    // editor credential. A first open must never paint the old project's chat.
    const home = await sendToRuntime({ type: "trainer:browser-home" });
    personalHome = home?.workspaceId === "trainer-browser-personal" && typeof home.baseUrl === "string"
      ? { workspaceId: home.workspaceId, baseUrl: home.baseUrl } : undefined;
    const readStored = async (): Promise<{ auth: BrowserPairedAuth | null; pinnedWorkspaceId: string }> => {
      const stored = await getFromStorage({
        [AUTH_KEYS.baseUrl]: "",
        [AUTH_KEYS.credential]: "",
        [AUTH_KEYS.workspaceId]: "",
        [AUTH_KEYS.workspaceName]: "",
        [AUTH_KEYS.pinnedWorkspaceId]: "",
        [AUTH_KEYS.pinnedWorkspaceName]: "",
      });
      const pinnedWorkspaceId = personalHome ? "" : String(stored[AUTH_KEYS.pinnedWorkspaceId] ?? "").trim();
      pinnedWorkspaceName = String(stored[AUTH_KEYS.pinnedWorkspaceName] ?? "").trim();
      const baseUrl = String(stored[AUTH_KEYS.baseUrl] ?? "").trim().replace(/\/+$/, "");
      const credential = String(stored[AUTH_KEYS.credential] ?? "").trim();
      if (!baseUrl || !credential) return { auth: null, pinnedWorkspaceId };
      const workspaceId = String(stored[AUTH_KEYS.workspaceId] ?? "").trim() || "browser-workspace";
      if (personalHome && (workspaceId !== personalHome.workspaceId || baseUrl !== personalHome.baseUrl)) return { auth: null, pinnedWorkspaceId };
      if (pinnedWorkspaceId && workspaceId !== pinnedWorkspaceId) return { auth: null, pinnedWorkspaceId };
      const workspaceName = String(stored[AUTH_KEYS.workspaceName] ?? "").trim() || workspaceId;
      return { auth: { baseUrl, credential, workspaceId, workspaceName }, pinnedWorkspaceId };
    };

    let { auth, pinnedWorkspaceId } = await readStored();
    let needsPairing = false;
    if (!auth && allowAutoPair) {
      const auto = await sendToRuntime({ type: "trainer:auto-pair" });
      needsPairing = auto.needsPairing === true;
      ({ auth, pinnedWorkspaceId } = await readStored());
    }
    if (auth && queryRuntimeState) {
      const state = await sendToRuntime({ type: "trainer:state" });
      const stateBaseUrl = nonEmptyString(state.baseUrl);
      if (stateBaseUrl && stateBaseUrl !== auth.baseUrl) ({ auth, pinnedWorkspaceId } = await readStored());
      const workspaceName = nonEmptyString(state.workspaceName);
      if (auth && workspaceName) auth.workspaceName = workspaceName;
    }
    currentAuth = auth;
    return { auth, needsPairing, pinnedWorkspaceId };
  };

  const requirePairedAuth = async (onMissing?: () => void): Promise<BrowserPairedAuth | null> => {
    const { auth } = await loadPairedAuth(true);
    if (!auth) {
      if (onMissing) onMissing();
      else emitOperationStatus("error", activeBridgeCopy().notConnected);
      return null;
    }
    return auth;
  };

  const loadStoredSessionId = async (workspaceId = activeWorkspaceId): Promise<string> => {
    const key = sessionStorageKey(workspaceId);
    return String((await getFromStorage({ [key]: "" }))[key] ?? "").trim();
  };

  const saveStoredSessionId = async (sessionId: string, workspaceId = activeWorkspaceId): Promise<void> => {
    activeSessionId = sessionId;
    await setInStorage({ [sessionStorageKey(workspaceId)]: sessionId });
  };

  let eventStreamReconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let eventStreamReconnectAttempt = 0;

  const stopWorkspaceEventStream = (): void => {
    clearTimeout(eventStreamReconnectTimer);
    eventStreamReconnectTimer = undefined;
    eventStreamAbort?.abort();
    eventStreamAbort = null;
    eventStreamKey = "";
    eventStreamRefreshPending = false;
  };

  const scheduleEventStreamReconnect = (auth: BrowserPairedAuth): void => {
    if (!shouldConnectEventStream || subscriptions.size === 0 || eventStreamReconnectTimer !== undefined) return;
    const delay = computeReconnectDelayMs(eventStreamReconnectAttempt);
    eventStreamReconnectAttempt += 1;
    eventStreamReconnectTimer = setTimeout(() => {
      eventStreamReconnectTimer = undefined;
      if (subscriptions.size > 0 && currentAuth && currentAuth.credential === auth.credential) {
        ensureWorkspaceEventStream(currentAuth);
      }
    }, delay);
  };

  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectDelay = 1500;
  const scheduleReconnect = (): void => {
    if (!shouldConnectEventStream || !subscriptions.size || reconnectTimer !== undefined) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (subscriptions.size) void fetchBootstrapSnapshot(undefined, { follow: false }).catch(scheduleReconnect);
    }, reconnectDelay);
    reconnectDelay = Math.min(30000, reconnectDelay * 2);
  };
  const clearReconnect = (): void => {
    clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    reconnectDelay = 1500;
  };

  const emitOfflineBootstrap = async (needsPairing: boolean, pinnedWorkspaceId = ""): Promise<void> => {
    if (!needsPairing) scheduleReconnect();
    const tab = await readPassiveActiveTab();
    const targetWorkspaceId = personalHome?.workspaceId || pinnedWorkspaceId || activeWorkspaceId;
    const payload = mapSidecarSnapshotToBootstrapData({}, {
      workspaceId: targetWorkspaceId,
      workspaceName: (pinnedWorkspaceId && pinnedProjectName(pinnedWorkspaceId)) || currentAuth?.workspaceName || "Trainer",
      paired: false,
      needsPairing,
      activeTab: tab,
    });
    // Keep the last confirmed conversation readable during a brief service restart or reload.
    if (!needsPairing && latestBootstrap && targetWorkspaceId && targetWorkspaceId === activeWorkspaceId) {
      payload.conversation = latestBootstrap.conversation;
      payload.sessionLabel = latestBootstrap.sessionLabel;
    }
    latestBootstrap = payload;
    emitHostMessage({ type: "bootstrap", sync: nextSyncEnvelope(activeWorkspaceId, activeSessionId || "offline"), payload });
    emitSidePanelProjects({
      connection: needsPairing ? "needs-pairing" : "offline",
      workspaceId: targetWorkspaceId,
      workspaceName: pinnedWorkspaceId ? pinnedProjectName(pinnedWorkspaceId) : "",
      pinnedWorkspaceId,
    });
  };

  const followFocusedProject = async (): Promise<void> => {
    if (personalHome || followInFlight || activeStreamAbort) return;
    followInFlight = true;
    try {
      const followed = await sendToRuntime({ type: "trainer:follow-focus" });
      if (followed.changed === true && !getChromeApi()?.storage?.onChanged) {
        await fetchBootstrapSnapshot(undefined, { follow: false });
      }
    } catch {
      // Following focus is a convenience: failing to look changes nothing.
    } finally {
      followInFlight = false;
    }
  };

  const hydrateHumanCentricUserData = async (
    auth: BrowserPairedAuth,
    base: BootstrapData,
  ): Promise<Partial<BootstrapData>> => {
    const [profileJson, memoryJson, identityJson, capabilityJson] = await Promise.all(
      [
        "/browser/chat/user/profile",
        "/browser/chat/user/memory",
        "/browser/chat/user/identity-files?include_content=true",
        "/browser/chat/user/capability",
      ].map((path) => fetchSidecarJson(auth, path, { cache: "no-store" })),
    );

    const profileRecord = asRecord(profileJson);
    const memoryRecord = asRecord(memoryJson);
    const globalUserProfile =
      normalizeGlobalUserProfile(profileRecord?.profile ?? profileRecord) ??
      base.memory.globalUserProfile ??
      base.globalUserProfile;
    const personalMemoryItems =
      normalizePersonalMemoryItems(memoryRecord?.items) ?? base.memory.personalMemoryItems;
    const identityFiles = normalizeIdentityFilesSnapshot(identityJson) ?? base.memory.identityFiles;
    const capabilityOverview = normalizeCrossDomainCapabilityOverview(asRecord(capabilityJson));
    const userRelationshipMaturity =
      normalizeUserRelationshipMaturity(
        profileRecord?.userRelationshipMaturity ??
          profileRecord?.user_relationship_maturity ??
          memoryRecord?.userRelationshipMaturity ??
          memoryRecord?.user_relationship_maturity ??
          capabilityOverview?.userRelationshipMaturity,
      ) ??
      base.memory.userRelationshipMaturity ??
      base.userRelationshipMaturity;

    return {
      profile: mergeCanonicalUserProfile({
        snapshotProfile: base.profile,
        globalUserProfile,
        projectOverride: base.memory.projectProfileOverride,
        memoryWorkspace: base.memory.workspace,
        fallback: base.profile,
      }),
      ...(globalUserProfile ? { globalUserProfile } : {}),
      ...(userRelationshipMaturity ? { userRelationshipMaturity } : {}),
      memory: {
        ...base.memory,
        ...(globalUserProfile ? { globalUserProfile } : {}),
        ...(personalMemoryItems ? { personalMemoryItems } : {}),
        ...(userRelationshipMaturity ? { userRelationshipMaturity } : {}),
        ...(identityFiles ? { identityFiles } : {}),
        ...(capabilityOverview
          ? {
              globalMemory: {
                ...base.memory.globalMemory,
                capabilityProfile: capabilityOverview.capabilityProfile,
                growthHistory: capabilityOverview.growthHistory,
                teachingInsights: capabilityOverview.teachingInsights,
                longTermGoals: capabilityOverview.longTermGoals,
                preferences: capabilityOverview.preferences,
              },
            }
          : {}),
        ...(globalUserProfile?.customSkills
          ? {
              workspace: {
                ...base.memory.workspace,
                coachDefaults: {
                  ...(base.memory.workspace?.coachDefaults ?? {}),
                  customSkills: globalUserProfile.customSkills,
                },
              },
            }
          : {}),
      },
    };
  };

  const syncHumanCentricUserData = async (auth: BrowserPairedAuth): Promise<void> => {
    if (!latestBootstrap) {
      await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
      return;
    }
    const patch = await hydrateHumanCentricUserData(auth, latestBootstrap);
    latestBootstrap = { ...latestBootstrap, ...patch, memory: patch.memory ?? latestBootstrap.memory };
    emitStatePatch(patch, auth.workspaceId);
  };

  const executeUserApi = async (
    path: string,
    request: { method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: Record<string, unknown>; failMessage: string },
  ): Promise<void> => {
    const auth = await requirePairedAuth();
    if (!auth) return;
    const response = await fetchSidecar(auth, path, {
      method: request.method,
      ...(request.body !== undefined ? { body: request.body } : {}),
    });
    if (!response?.ok) {
      emitOperationStatus("error", formatHttpFailure(request.failMessage, response));
      return;
    }
    await syncHumanCentricUserData(auth);
    emitOperationStatus("success", "OK");
  };

  const rememberRejectedCredential = (credential: string): void => {
    const trimmed = credential.trim();
    if (!trimmed) return;
    if (rejectedCredentials.size >= 32) {
      const oldest = rejectedCredentials.values().next().value;
      if (oldest) rejectedCredentials.delete(oldest);
    }
    rejectedCredentials.add(trimmed);
  };

  const recoverFromUnauthorized = (
    staleCredential: string,
  ): Promise<{
    ok: boolean;
    needsPairing: boolean;
    auth: BrowserPairedAuth | null;
    pinnedWorkspaceId: string;
  }> => {
    rememberRejectedCredential(staleCredential);
    if (authRecoveryPromise) {
      return authRecoveryPromise;
    }
    authRecoveryPromise = (async () => {
      const retryAuth = await sendToRuntime({
        type: "trainer:auto-pair",
        forceRePair: true,
        staleCredential,
      });
      const refreshed = await loadPairedAuth(false);
      lastRecoveredCredential = refreshed.auth?.credential ?? "";
      return {
        ok: retryAuth.ok !== false,
        needsPairing: retryAuth.needsPairing === true,
        auth: refreshed.auth,
        pinnedWorkspaceId: refreshed.pinnedWorkspaceId,
      };
    })().finally(() => {
      authRecoveryPromise = null;
    });
    return authRecoveryPromise;
  };

  const fetchBootstrapSnapshot = async (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
  ): Promise<BootstrapData | undefined> => {
    const snapshot = await loadBootstrapSnapshot(requestedSessionId, optionsOverride);
    if (snapshot !== undefined && optionsOverride?.follow !== false) void followFocusedProject();
    return snapshot;
  };

  const loadBootstrapSnapshot = async (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; allowAuthRetry?: boolean; allowAutoPair?: boolean; allowVersionSwitch?: boolean },
  ): Promise<BootstrapData | undefined> => {
    const switchedSessionExplicitly = Boolean(
      optionsOverride?.createNewSession ||
        (requestedSessionId && activeSessionId && requestedSessionId !== activeSessionId),
    );
    // Increment synchronously BEFORE awaiting auth/storage so any in-flight stream
    // completion awaiting readPassiveActiveTab() is invalidated immediately.
    if (switchedSessionExplicitly) {
      sessionSwitchEpoch += 1;
    }

    const { auth, needsPairing, pinnedWorkspaceId } = await loadPairedAuth(optionsOverride?.allowAutoPair !== false);
    if (!auth) {
      await emitOfflineBootstrap(needsPairing, pinnedWorkspaceId);
      return undefined;
    }

    const workspaceChanged = Boolean(auth.workspaceId && auth.workspaceId !== activeWorkspaceId);
    const switchedBetweenRealWorkspaces =
      workspaceChanged && activeWorkspaceId !== "" && activeWorkspaceId !== "browser-workspace";
    if (switchedBetweenRealWorkspaces && !switchedSessionExplicitly) {
      sessionSwitchEpoch += 1;
    }
    if (workspaceChanged) {
      syncGeneration += 1;
      syncRevision = 0;
      activeWorkspaceId = auth.workspaceId;
      activeSessionId = "";
      stopWorkspaceEventStream();
      const nextStateKey = webviewStateStorageKey(auth.workspaceId);
      const rawWsState = (await getFromStorage({ [nextStateKey]: null }))[nextStateKey];
      if (rawWsState && typeof rawWsState === "object") persistedState = rawWsState as PersistedWorkbenchState;
      else if (switchedBetweenRealWorkspaces) persistedState = undefined;
    }

    const tab = await readPassiveActiveTab();
    const targetSession = optionsOverride?.createNewSession
      ? ""
      : workspaceChanged
        ? await loadStoredSessionId(auth.workspaceId)
        : (requestedSessionId ?? activeSessionId) || (await loadStoredSessionId(auth.workspaceId));

    // The epoch this switch owns. A later switch bumps it, and this response
    // is then stale: the newer switch owns the panel.
    const switchEpoch = sessionSwitchEpoch;

    try {
      const response = optionsOverride?.createNewSession
        ? await fetchSidecarRaw(auth, "/browser/chat/session/new", { method: "POST", body: {}, cache: "no-store" })
        : await fetchSidecarRaw(
            auth,
            `/browser/chat/bootstrap${targetSession ? `?${new URLSearchParams({ session_id: targetSession }).toString()}` : ""}`,
            { cache: "no-store" },
          );

      if (response.status === 401) {
        rememberRejectedCredential(auth.credential);
        if (optionsOverride?.allowAuthRetry === false) {
          currentAuth = null;
          stopWorkspaceEventStream();
          await emitOfflineBootstrap(true, pinnedWorkspaceId);
          return undefined;
        }
        const staleCredential = auth.credential;
        const recovered = await recoverFromUnauthorized(staleCredential);
        const unchangedOrRejectedCredential = Boolean(
          recovered.auth &&
            (recovered.auth.credential === staleCredential ||
              rejectedCredentials.has(recovered.auth.credential)),
        );
        if (!recovered.auth || !recovered.ok || unchangedOrRejectedCredential) {
          currentAuth = null;
          stopWorkspaceEventStream();
          await emitOfflineBootstrap(
            recovered.needsPairing || !recovered.auth || unchangedOrRejectedCredential,
            recovered.pinnedWorkspaceId,
          );
          return undefined;
        }
        return loadBootstrapSnapshot(targetSession, {
          ...optionsOverride,
          allowAuthRetry: false,
          allowAutoPair: false,
        });
      }

      if (!response.ok) {
        await emitOfflineBootstrap(false, pinnedWorkspaceId);
        return undefined;
      }

      rejectedCredentials.clear();
      lastRecoveredCredential = "";

      const snapshot = (await response.json()) as Record<string, unknown>;
      // A newer switch started while this one was in flight; drop the stale response.
      if (sessionSwitchEpoch !== switchEpoch) return undefined;
      const expectedVersion = expectedExtensionVersion();
      const sidecarVersion = nonEmptyString(snapshot.sidecar_version ?? snapshot.sidecarVersion) ?? "";
      const runtimeMode = (nonEmptyString(snapshot.runtime_mode ?? snapshot.runtimeMode) ?? "").toLowerCase();
      let versionMismatchDetail = "";
      if (expectedVersion && sidecarVersion !== expectedVersion) {
        if (optionsOverride?.allowVersionSwitch !== false && runtimeMode !== "vscode") {
          const switched = await sendToRuntime({ type: "trainer:follow-focus" });
          if (switched.changed === true) {
            return loadBootstrapSnapshot(requestedSessionId, { ...optionsOverride, allowVersionSwitch: false });
          }
        }
        versionMismatchDetail = sidecarVersion ? `${sidecarVersion} / ${expectedVersion}` : expectedVersion;
      } else if (expectedVersion) {
        lastReportedVersionMismatchKey = "";
      }
      const resolvedSession = String(snapshot.session_id ?? snapshot.sessionId ?? targetSession ?? "").trim();
      if (resolvedSession && activeSessionId && resolvedSession !== activeSessionId) {
        sessionSwitchEpoch += 1;
        // The conversation scope changed, so the snapshot belongs to a new
        // generation. Without this the webview rejects it: a delta may only
        // extend the exact base it was cut from, and a bootstrap that arrives
        // under the previous generation but a different session id is not
        // applied. The panel would then keep showing the old conversation —
        // and the old conversation's unsent draft.
        syncGeneration += 1;
        syncRevision = 0;
      }
      if (resolvedSession) await saveStoredSessionId(resolvedSession);
      const owningEpoch = sessionSwitchEpoch;
      const workspaceProviderRecord = asRecord(snapshot.workspace_provider);
      const takenMeta = await takeStagedSelection();
      if (sessionSwitchEpoch !== owningEpoch) return undefined;
      const activeSel = effectiveSelection();
      const basePayload = mapSidecarSnapshotToBootstrapData(snapshot, {
        workspaceId: auth.workspaceId,
        workspaceName: auth.workspaceName,
        paired: true,
        activeTab: activeSel && tab ? { ...tab, selection: activeSel.selection } : tab,
        workspaceProvider: workspaceProviderRecord as RedactedWorkspaceProviderSummary | undefined,
      });
      const userOverlay = await hydrateHumanCentricUserData(auth, basePayload).catch((): Partial<BootstrapData> => ({}));
      if (sessionSwitchEpoch !== owningEpoch) return undefined;
      const payload = finalizeBootstrapPayload(basePayload, {
        overlay: userOverlay,
        thinkingConfigFallback: workspaceProviderRecord?.thinkingConfig ?? workspaceProviderRecord?.thinking_config,
        latestTokenUsage: normalizeLatestTokenUsage(
          snapshot.latest_token_usage ?? snapshot.latestTokenUsage,
        ),
      });
      // The conversation identity travels with the bootstrap: the workbench
      // scopes an unsent draft by it, so a draft written in one conversation
      // must not follow the learner into the next one.
      if (resolvedSession) {
        payload.sessionLabel = resolvedSession;
      }
      latestBootstrap = payload;
      emitHostMessage({
        type: "bootstrap",
        sync: nextSyncEnvelope(auth.workspaceId, resolvedSession || "default"),
        payload,
      });
      emitSidePanelProjects({
        connection: "connected",
        workspaceId: auth.workspaceId,
        workspaceName: auth.workspaceName,
        pinnedWorkspaceId,
      });
      if (takenMeta.autoIncludePage) {
        autoIncludePageUrl = takenMeta.url ?? tab?.url ?? null;
        emitPageContext({ includePage: true });
      } else if (
        autoIncludePageUrl &&
        (!tab || urlWithoutHash(tab.url) !== urlWithoutHash(autoIncludePageUrl))
      ) {
        autoIncludePageUrl = null;
        emitPageContext({ includePage: false });
      } else {
        emitPageContext();
      }
      clearReconnect();
      ensureWorkspaceEventStream(auth);
      if (versionMismatchDetail) {
        const mismatchKey = `${auth.baseUrl}|${sidecarVersion}|${expectedVersion}`;
        if (mismatchKey !== lastReportedVersionMismatchKey) {
          lastReportedVersionMismatchKey = mismatchKey;
          emitOperationStatus("info", activeBridgeCopy().sidecarVersionMismatch.replace("{detail}", versionMismatchDetail));
        }
      }
      return payload;
    } catch {
      await emitOfflineBootstrap(false, pinnedWorkspaceId);
      return undefined;
    }
  };

  const refreshSidePanelProjects = async (): Promise<void> => {
    const listed = await sendToRuntime({ type: "trainer:projects" });
    const raw: unknown[] = Array.isArray(listed.projects) ? listed.projects : [];
    sidePanelProjects = raw
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item) => ({
        workspaceId: String(item.workspaceId ?? ""),
        workspaceName: String(item.workspaceName || item.workspaceId || ""),
        focused: item.focused === true,
      }))
      .filter((project) => project.workspaceId);
    emitSidePanelProjects({
      connection: listed.connected === true ? "connected" : sidePanelStatus.connection,
      pinnedWorkspaceId: String(listed.pinnedWorkspaceId ?? sidePanelStatus.pinnedWorkspaceId),
      workspaceName: String(listed.workspaceName || "") || sidePanelStatus.workspaceName,
    });
  };

  const pinSidePanelProject = async (workspaceId: string): Promise<void> => {
    const target = String(workspaceId || "").trim();
    sessionSwitchEpoch += 1;
    await sendToRuntime({
      type: "trainer:pin-project",
      workspaceId: target,
      workspaceName: sidePanelProjects?.find((project) => project.workspaceId === target)?.workspaceName ?? "",
    });
    pinnedWorkspaceName = target ? pinnedProjectName(target) : "";
    emitSidePanelProjects({
      pinnedWorkspaceId: target,
      ...(target && pinnedWorkspaceName ? { workspaceId: target, workspaceName: pinnedWorkspaceName } : {}),
    });
    await fetchBootstrapSnapshot(undefined, { follow: target === "" });
    await refreshSidePanelProjects();
  };

  const ensureWorkspaceEventStream = (auth: BrowserPairedAuth): void => {
    if (!shouldConnectEventStream || subscriptions.size === 0 || !auth.baseUrl || !auth.credential) return;
    const streamKey = `${auth.baseUrl}|${auth.workspaceId}|${auth.credential}`;
    if (eventStreamAbort && eventStreamKey === streamKey) return;
    stopWorkspaceEventStream();
    const controller = new AbortController();
    eventStreamAbort = controller;
    eventStreamKey = streamKey;
    void (async () => {
      let unauthorized = false;
      try {
        const response = await fetchSidecarRaw(auth, "/browser/chat/events/stream", {
          accept: "text/event-stream",
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401) {
          unauthorized = true;
          rememberRejectedCredential(auth.credential);
          const recovered = await recoverFromUnauthorized(auth.credential);
          if (recovered.ok && recovered.auth && recovered.auth.credential !== auth.credential) {
            eventStreamReconnectAttempt = 0;
            void fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
          } else {
            currentAuth = null;
            await emitOfflineBootstrap(true, recovered.pinnedWorkspaceId);
          }
          return;
        }
        if (!response?.ok || !response.body || typeof response.body.getReader !== "function") return;
        eventStreamReconnectAttempt = 0;
        await consumeSseFrames(
          response.body,
          (frameText) => {
            const stagedHint = extractSseStagedUpdateHint(frameText);
            if (stagedHint) {
              autoSyncBridge.reportStagedUpdateHint(stagedHint);
              if (stagedHint.kind === "staged-update-event") return;
            }
            if ((frameText.includes("event: workspace_event") || frameText.includes("event: learning_state_changed")) && !eventStreamRefreshPending) {
              if (activeStreamAbort) {
                deferredWorkspaceEventRefresh = true;
                return;
              }
              eventStreamRefreshPending = true;
              queueMicrotask(() => {
                eventStreamRefreshPending = false;
                if (!controller.signal.aborted && !activeStreamAbort) void fetchBootstrapSnapshot(activeSessionId || undefined);
              });
            }
          },
          controller.signal,
        );
      } catch {
        // Offline or aborted streams stay silent.
      } finally {
        if (eventStreamAbort === controller) {
          eventStreamAbort = null;
          eventStreamKey = "";
          if (!controller.signal.aborted && !unauthorized) {
            scheduleEventStreamReconnect(auth);
          }
        }
      }
    })();
  };

  const forkBrowserSession = async (
    auth: BrowserPairedAuth,
    branchFrom: { anchorMessageId?: string },
  ): Promise<boolean> => {
    const parentSessionId = activeSessionId;
    if (!parentSessionId) return false;
    sessionSwitchEpoch += 1;
    const forkEpoch = sessionSwitchEpoch;
    const forked = await fetchSidecarJson<{ session_id?: unknown }>(auth, "/browser/chat/session/fork", {
      method: "POST",
      cache: "no-store",
      body: omitUndefined({ session_id: parentSessionId, anchor_message_id: branchFrom.anchorMessageId }),
    });
    if (sessionSwitchEpoch !== forkEpoch) return false;
    const branchSessionId = String(forked?.session_id ?? "").trim();
    if (!branchSessionId) return false;
    await fetchBootstrapSnapshot(branchSessionId, { follow: false });
    const postBootstrapEpoch = sessionSwitchEpoch;
    await saveStoredSessionId(branchSessionId);
    if (sessionSwitchEpoch !== postBootstrapEpoch) return false;
    emitHostMessage({
      type: "ui/sessionForked",
      payload: {
        sessionId: branchSessionId,
        parentSessionId,
        ...(branchFrom.anchorMessageId ? { anchorMessageId: branchFrom.anchorMessageId } : {}),
      },
    });
    return true;
  };

  const handleStreamingSend = async (
    request: StreamMessageRequest | SessionMessageRequest,
  ): Promise<void> => {
    const auth = await requirePairedAuth(() => emitOperationStatus("error", activeBridgeCopy().connectInVsCode));
    if (!auth) return;

    if (request.branchFrom && !(await forkBrowserSession(auth, request.branchFrom))) {
      emitOperationStatus("error", activeBridgeCopy().branchUnavailable);
      return;
    }

    if (auth.workspaceId && (!activeWorkspaceId || activeWorkspaceId === "browser-workspace")) {
      activeWorkspaceId = auth.workspaceId;
    }
    const messageId = `browser-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const streamWorkspaceId = auth.workspaceId;
    const streamSessionId = activeSessionId;
    const streamGeneration = syncGeneration;
    const streamSessionEpoch = sessionSwitchEpoch;
    const sentPrompt = String(request.text ?? "").trim();
    const baselineHadBootstrap = Boolean(latestBootstrap);
    const baselineConversation = latestBootstrap?.conversation ?? [];
    const baselineAssistants = baselineConversation.filter((msg) => msg.role === "assistant");
    const baselineAssistantCount = baselineAssistants.length;
    const baselineLastAssistantId = baselineAssistants.at(-1)?.id ?? "";
    const baselineLastAssistantBody = baselineAssistants.at(-1)?.body ?? "";

    activeStreamId = messageId;
    activeStreamAbort?.abort();
    const abortController = new AbortController();
    activeStreamAbort = abortController;

    const isStreamStillCurrent = (): boolean => {
      if (abortController.signal.aborted) return false;
      if (activeStreamAbort !== abortController) return false;
      if (syncGeneration !== streamGeneration) return false;
      if (sessionSwitchEpoch !== streamSessionEpoch) return false;
      if (activeWorkspaceId && activeWorkspaceId !== streamWorkspaceId) return false;
      if (streamSessionId && activeSessionId && activeSessionId !== streamSessionId) return false;
      return true;
    };

    emitHostMessage({ type: "stream/start", payload: { messageId } });

    const allowPage = request.includeCurrentFile !== false;
    const allowSel = request.includeSelection !== false;
    const carriedSelection = nonEmptyString(request.pageContext?.selection);
    const carried = carriedSelection
      ? { selection: carriedSelection, url: request.pageContext?.url, title: request.pageContext?.title }
      : allowSel
        ? effectiveSelection()
        : null;
    const extracted = allowPage ? await extractTabContextOnDemand() : undefined;
    if (!isStreamStillCurrent()) return;
    const pageContext =
      carried || extracted
        ? omitUndefined({
            url: carried?.url ?? extracted?.url ?? activeTabMeta?.url,
            title: carried?.title ?? extracted?.title ?? activeTabMeta?.title,
            selection: carried?.selection ?? (allowSel ? extracted?.selection : undefined),
            content: allowPage ? extracted?.content : undefined,
            anchor: extracted?.anchor,
          })
        : undefined;
    if (carried) {
      stagedSelection = null;
      liveSelection = null;
      emitPageContext();
    }

    const cleanRequest = request.attachments?.length
      ? { ...request, attachments: sanitizeImageAttachments(request.attachments) }
      : request;
    const body = buildStreamRequestBody(cleanRequest, messageId, pageContext as Record<string, unknown> | undefined);

    try {
      const response = await fetchSidecarRaw(auth, "/browser/chat/message/stream", {
        method: "POST",
        accept: "text/event-stream",
        body,
        includeSession: true,
        cache: "no-store",
        signal: abortController.signal,
      });
      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => "");
        if (!isStreamStillCurrent()) return;
        const httpErr = parseSidecarHttpError(detail, response.status, activeBridgeCopy().streamFailed);
        emitHostMessage({ type: "stream/error", payload: { messageId, ...httpErr, retryable: response.status >= 500 || response.status === 429 } });
        return;
      }

      let settledInlineSnapshot = false;
      let sawTerminalFrame = false;

      await consumeSseFrames(response.body, async (frame) => {
        if (!isStreamStillCurrent()) return;
        let eventName = "message";
        let dataText = "";
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) {
            dataText += (dataText ? "\n" : "") + line.slice(5).trim();
          }
        }
        if (!dataText) return;
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(dataText) as Record<string, unknown>;
        } catch {
          return;
        }

        const frameType = typeof parsed.type === "string" ? parsed.type : eventName;
        if (frameType === "stream_restart") {
          emitHostMessage({
            type: "stream/reasoning",
            payload: { messageId, delta: "", reset: true },
          });
        } else if (frameType === "reasoning_delta") {
          const delta = pickString(parsed, "delta", "chunk", "text") ?? "";
          const durationMs = finiteNumber(parsed.duration_ms ?? parsed.durationMs);
          const step = finiteNumber(parsed.step);
          if (delta) emitHostMessage({ type: "stream/reasoning", payload: { messageId, delta, ...(durationMs !== undefined ? { durationMs } : {}), ...(step !== undefined ? { step } : {}) } });
        } else if (frameType === "process_note") {
          const text = nonEmptyString(parsed.text);
          const step = finiteNumber(parsed.step);
          const promotedFromText = parsed.promoted_from_text === true || parsed.promotedFromText === true;
          if (text) emitHostMessage({ type: "stream/process_note", payload: { messageId, text, ...(step !== undefined ? { step } : {}), ...(promotedFromText ? { promotedFromText: true } : {}) } });
        } else if (typeof parsed.chunk === "string" && parsed.chunk.length > 0) {
          emitHostMessage({ type: "stream/chunk", payload: { messageId, chunk: parsed.chunk } });
        } else if (frameType === "stage") {
          emitHostMessage({ type: "stream/stage", payload: { messageId, kind: parsed.kind as "starting" | "prepare" | "think" | "reason" | "retrieve" | "download" | "organize" | "cards" | "finalize" | undefined, toolName: typeof parsed.tool_name === "string" ? parsed.tool_name : undefined } });
        } else if (frameType === "status" && parsed.phase === "agent_loop") {
          emitHostMessage({ type: "stream/stage", payload: { messageId, agentic: true } });
        } else if (frameType === "status" && (parsed.phase === "preparing_context" || parsed.phase === "requesting_model")) {
          emitHostMessage({ type: "stream/stage", payload: { messageId, kind: parsed.phase === "preparing_context" ? "prepare" : "think" } });
        } else if (frameType === "status" && parsed.phase === "model_reasoning") {
          emitHostMessage({ type: "stream/stage", payload: { messageId, kind: "reason" } });
        } else if (frameType === "status" && parsed.phase === "tool_intent") {
          const toolName = typeof parsed.name === "string" ? parsed.name.trim() : "";
          emitHostMessage({ type: "stream/stage", payload: { messageId, ...(toolName ? { toolName } : {}) } });
        } else if (frameType === "tool_call" || frameType === "tool_result") {
          const baseTool = { messageId, id: String(parsed.id ?? `tool-${Date.now()}`), name: String(parsed.name ?? "tool"), step: typeof parsed.step === "number" ? parsed.step : undefined };
          if (frameType === "tool_call") {
            emitHostMessage({ type: "stream/tool_call", payload: { ...baseTool, arguments: parseToolCallArguments(parsed.arguments) ?? parsed.arguments } });
          } else {
            const durationMs = finiteNumber(parsed.duration_ms ?? parsed.durationMs);
            emitHostMessage({ type: "stream/tool_result", payload: { ...baseTool, ok: parsed.ok !== false, result: parsed.result, ...(durationMs !== undefined ? { durationMs } : {}) } });
          }
        } else if (frameType === "step") {
          emitHostMessage({
            type: "stream/step",
            payload: {
              messageId,
              index: typeof parsed.index === "number" ? parsed.index : 0,
              stop_reason:
                typeof parsed.stop_reason === "string" || parsed.stop_reason === null ? parsed.stop_reason : undefined,
            },
          });
        } else if (frameType === "error") {
          sawTerminalFrame = parsed.terminal !== false;
          emitHostMessage({
            type: "stream/error",
            payload: {
              messageId,
              error: String(parsed.error ?? parsed.message ?? parsed.detail ?? activeBridgeCopy().streamFailed),
              retryable: typeof parsed.retryable === "boolean" ? parsed.retryable : true,
            },
          });
        } else if (frameType === "complete" || parsed.response) {
          sawTerminalFrame = true;
          const responseObj = asRecord(parsed.response);
          const inlineSnapshot = asRecord(responseObj?.snapshot);
          const latestTokenUsage = normalizeLatestTokenUsage(
            parsed.latest_token_usage ??
              parsed.latestTokenUsage ??
              responseObj?.latest_token_usage ??
              responseObj?.latestTokenUsage ??
              inlineSnapshot?.latest_token_usage ??
              inlineSnapshot?.latestTokenUsage,
          );
          const memoryUpdates = normalizeTurnMemoryUpdates(
            parsed.memory_updates ?? parsed.memoryUpdates ?? responseObj?.memory_updates ?? responseObj?.memoryUpdates,
            { defaultKind: "preference" },
          );
          const reasoningDurationMs = finiteNumber(
            parsed.reasoning_duration_ms ??
              parsed.reasoningDurationMs ??
              responseObj?.reasoning_duration_ms ??
              responseObj?.reasoningDurationMs,
          );
          if (inlineSnapshot) {
            const activeTab = await readPassiveActiveTab();
            // Guard across the async boundary so cancellation or a session/project switch
            // cannot be overwritten by a stale completion snapshot.
            if (!isStreamStillCurrent()) return;
            const cfg = latestBootstrap?.providerConfig;
            const baseMapped = mapSidecarSnapshotToBootstrapData(inlineSnapshot, {
              workspaceId: auth.workspaceId,
              workspaceName: auth.workspaceName,
              paired: true,
              activeTab,
              workspaceProvider: cfg
                ? {
                    configured: cfg.configured,
                    name: cfg.name,
                    model: cfg.model,
                    protocol: cfg.protocol,
                    apiKeyConfigured: cfg.apiKeyConfigured,
                    capabilities: cfg.capabilities as unknown as Record<string, unknown>,
                  }
                : undefined,
            });
            latestBootstrap = finalizeBootstrapPayload(baseMapped, {
              thinkingConfigFallback: cfg?.thinkingConfig,
              latestTokenUsage,
              overlay: buildPreservedHumanCentricOverlay(latestBootstrap, baseMapped),
            });
            settledInlineSnapshot = true;
            emitStatePatch(latestBootstrap, auth.workspaceId);
            if (memoryUpdates?.length) void syncHumanCentricUserData(auth);
          } else if (latestTokenUsage) {
            if (!isStreamStillCurrent()) return;
            emitStatePatch({ latestTokenUsage } as unknown as Partial<BootstrapData>, auth.workspaceId);
          }
          if (!isStreamStillCurrent()) return;
          const completeExtras = extractSidePanelCompleteExtras(parsed, responseObj);
          const completeTruncated =
            parsed.truncated === true ||
            responseObj?.truncated === true ||
            (typeof responseObj?.agent === "object" &&
              responseObj?.agent !== null &&
              (responseObj.agent as Record<string, unknown>).truncated === true);
          emitHostMessage({
            type: "stream/complete",
            payload: { messageId, tokens: typeof parsed.tokens === "number" ? parsed.tokens : 0, ...completeExtras, ...(latestTokenUsage ? { latestTokenUsage } : {}), ...(memoryUpdates ? { memoryUpdates } : {}), ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}), ...(completeTruncated ? { truncated: true } : {}) },
          });
        }
      });

      if (!isStreamStillCurrent()) return;
      if (sawTerminalFrame) {
        if (!settledInlineSnapshot) await fetchBootstrapSnapshot(streamSessionId || activeSessionId);
      } else {
        // SSE closed without a terminal `complete` or `error` frame: verify persisted server
        // turn state rather than fabricating `stopReason: "completed"`.
        const refreshed = settledInlineSnapshot
          ? latestBootstrap
          : await fetchBootstrapSnapshot(streamSessionId || activeSessionId);
        if (!isStreamStillCurrent()) return;
        const refreshedConversation = refreshed?.conversation ?? [];
        const refreshedAssistants = refreshedConversation.filter((msg) => msg.role === "assistant");
        const lastMessage = refreshedConversation.at(-1);
        const prevMessage = refreshedConversation.length >= 2 ? refreshedConversation.at(-2) : undefined;
        const endsWithAssistantReply =
          lastMessage?.role === "assistant" && Boolean(lastMessage.body?.trim());
        const promptAligned =
          !sentPrompt ||
          prevMessage?.role !== "user" ||
          prevMessage.body.trim() === sentPrompt;
        const hasNewAssistantTurn = baselineHadBootstrap
          ? refreshedAssistants.length > baselineAssistantCount ||
            (refreshedConversation.length > baselineConversation.length &&
              ((Boolean(lastMessage?.id) && lastMessage?.id !== baselineLastAssistantId) ||
                (Boolean(lastMessage?.body) && lastMessage?.body !== baselineLastAssistantBody)))
          : refreshedConversation.length >= 2 &&
            prevMessage?.role === "user" &&
            (!sentPrompt || prevMessage.body.trim() === sentPrompt);
        const persistedTurnCompleted =
          Boolean(refreshed) &&
          endsWithAssistantReply &&
          promptAligned &&
          hasNewAssistantTurn;
        if (persistedTurnCompleted) {
          emitHostMessage({
            type: "stream/complete",
            payload: { messageId, tokens: 0, stopReason: "completed" },
          });
        } else {
          emitHostMessage({
            type: "stream/error",
            payload: {
              messageId,
              error: activeBridgeCopy().streamInterrupted,
              retryable: true,
            },
          });
        }
      }
    } catch (error) {
      if (abortController.signal.aborted || !isStreamStillCurrent()) return;
      emitHostMessage({
        type: "stream/error",
        payload: { messageId, error: error instanceof Error ? error.message : String(error), retryable: true },
      });
    } finally {
      if (activeStreamAbort === abortController) {
        activeStreamAbort = null;
        activeStreamId = "";
        if (deferredWorkspaceEventRefresh) {
          deferredWorkspaceEventRefresh = false;
          void fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
        }
      }
    }
  };

  const handleCancelStream = async (messageId?: string): Promise<void> => {
    const streamToCancel = messageId || activeStreamId;
    const abortToStop = activeStreamAbort;
    activeStreamAbort = null;
    activeStreamId = "";
    if (currentAuth && streamToCancel) {
      await Promise.race([
        fetchSidecar(currentAuth, "/browser/chat/cancel", {
          method: "POST",
          includeSession: true,
          body: { stream_id: streamToCancel },
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
    }
    abortToStop?.abort();
    emitHostMessage({
      type: "stream/cancelled",
      payload: { ...(streamToCancel ? { messageId: streamToCancel } : {}) },
    });
  };

  const handleSteerStream = async (text: string): Promise<void> => {
    const streamId = activeStreamId;
    const queued =
      currentAuth && streamId
        ? await fetchSidecarJson<{ queued?: unknown; reason?: unknown }>(currentAuth, "/browser/chat/steer", {
            method: "POST",
            includeSession: true,
            body: { stream_id: streamId, message: text },
          })
        : undefined;
    if (queued?.queued === true) return;
    if (activeStreamAbort) {
      const reason = typeof queued?.reason === "string" ? queued.reason : undefined;
      emitHostMessage({ type: "stream/steerRejected", payload: { text, ...(reason ? { reason } : {}) } });
      return;
    }
    await handleStreamingSend({ text, responseLanguage: resolveCurrentLanguage(persistedState) });
  };

  const handleTrainingCommand = async (
    commandId: string,
    rawPayload: Record<string, unknown>,
  ): Promise<void> => {
    const handoff = resourceTrainingHandoffRequest(commandId, rawPayload);
    const persistenceId = trainingPersistenceRequestId(rawPayload);
    const requestId = persistenceId ?? handoff?.requestId ?? `training-${Date.now()}`;
    const emitAck = (
      ok: boolean,
      extra?: { message?: string; continueInVsCode?: boolean; data?: unknown },
    ): void => {
      if (persistenceId || !handoff) {
        emitHostMessage({ type: "training/persistenceAck", payload: { requestId, commandId, ok, ...extra } });
      }
    };
    const emitHandoff = (result: ResourceTrainingHandoffResult): void => {
      emitHostMessage({ type: "training/resourceHandoff", payload: result });
    };
    const emitHandoffFailure = (detail: string): void => {
      if (!handoff) return;
      const reason = classifyResourceHandoffReason(detail, "failed");
      const outcome: ResourceTrainingHandoffResult["outcome"] =
        reason === "resource_missing" || reason === "resource_needs_refresh" ? "blocked" : "failed";
      emitHandoff({
        ...handoff,
        outcome,
        ...(reason ? { reason } : {}),
      });
    };

    const auth = currentAuth ?? (await loadPairedAuth(true)).auth;
    if (!auth) {
      emitHandoffFailure("Sidecar connection unavailable");
      emitAck(false, { message: activeBridgeCopy().notConnected });
      return;
    }

    const lane = buildExtendedTrainingLaneRequest(
      commandId,
      rawPayload,
      activeSessionId,
      requestId,
      resolveCurrentLanguage(persistedState),
    );
    if (!lane) {
      emitHandoffFailure("Action unavailable in browser side panel");
      emitAck(false, { message: activeBridgeCopy().unsupportedTrainingInBrowser, continueInVsCode: true });
      emitOperationStatus("info", activeBridgeCopy().unsupportedTrainingInBrowser, {
        openInVsCode: continueInVsCodeTarget(rawPayload),
      });
      return;
    }

    try {
      const response = await fetchSidecarRaw(auth, `/browser/chat${lane.lanePath}`, {
        method: "POST",
        body: lane.body,
      });
      const responseData = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      if (!response.ok) {
        const detailRecord = asRecord(responseData.detail);
        const detailText =
          nonEmptyString(detailRecord?.message) ??
          nonEmptyString(responseData.detail) ??
          nonEmptyString(responseData.reason) ??
          `HTTP ${response.status}`;
        emitHandoffFailure(detailText);
        emitAck(false, { data: responseData, message: detailText });
        return;
      }
      emitAck(true, { data: responseData });
      const refreshed = await fetchBootstrapSnapshot(activeSessionId, { follow: false });
      if (handoff) {
        const card = asRecord(responseData.card);
        const activeRouting = asRecord(responseData.active_routing ?? responseData.activeRouting);
        const generatedCardId = nonEmptyString(
          card?.card_id ?? card?.cardId ?? responseData.generatedCardId ?? responseData.generated_card_id,
        );
        const selectedCardId = nonEmptyString(
          activeRouting?.selected_card_id ??
            activeRouting?.selectedCardId ??
            refreshed?.workspaceTrainingState?.selectedCardId ??
            refreshed?.workspaceTrainingState?.activeTrainingCardRouting?.selectedCardId,
        );
        const generationSucceeded =
          typeof responseData.success === "boolean" ? responseData.success : Boolean(generatedCardId);
        const outcome: ResourceTrainingHandoffResult["outcome"] =
          generationSucceeded && generatedCardId && (!selectedCardId || selectedCardId === generatedCardId)
            ? "ready"
            : generationSucceeded && selectedCardId
              ? "not-current"
              : "blocked";
        const reason = classifyResourceHandoffReason(nonEmptyString(responseData.reason) ?? "", outcome);
        emitHandoff({
          ...handoff,
          outcome,
          ...(reason ? { reason } : {}),
          ...(generatedCardId ? { generatedCardId } : {}),
          ...(selectedCardId ? { selectedCardId } : {}),
        });
      }
    } catch (error) {
      const errorText = error instanceof Error ? error.message : String(error);
      emitHandoffFailure(errorText);
      emitAck(false, { message: errorText });
    }
  };

  const runResourcePost = async (
    opKind: string,
    operationId: string | undefined,
    path: string,
    body: Record<string, unknown>,
    messages: { ok: string; fail: string },
    includeSession = true,
  ): Promise<void> => {
    const auth = await requirePairedAuth(() =>
      emitResourceOperationResult(opKind, operationId, false, activeBridgeCopy().notConnected),
    );
    if (!auth) return;
    const response = await fetchSidecar(auth, path, { method: "POST", body: { op: opKind, ...body }, includeSession });
    if (response?.ok) {
      await fetchBootstrapSnapshot(activeSessionId, { follow: false });
      emitResourceOperationResult(opKind, operationId, true, messages.ok);
    } else {
      emitResourceOperationResult(opKind, operationId, false, messages.fail);
    }
  };

  const runRuntimeCapture = async (
    opKind: "upload" | "capture",
    operationId: string | undefined,
    message: Record<string, unknown>,
    onlyEmitWithOperationId = false,
  ): Promise<void> => {
    const captureOutcome = await sendToRuntime(message);
    await fetchBootstrapSnapshot(activeSessionId);
    if (onlyEmitWithOperationId && !operationId) return;
    const ok = CAPTURE_OK_STATUSES.has(String(captureOutcome.status ?? ""));
    emitResourceOperationResult(opKind, operationId, ok, String(captureOutcome.message ?? (ok ? "Captured" : "Capture failed")));
  };

  const fetchFolderTree = async (auth: BrowserPairedAuth): Promise<{ ok: boolean; tree: unknown }> => {
    const response = await fetchSidecar(auth, "/browser/chat/library/groups", { cache: "no-store" });
    return { ok: Boolean(response?.ok), tree: await readResponseJson(response) };
  };

  const publishSessionListOrReload = async (sessions: unknown): Promise<void> => {
    if (Array.isArray(sessions)) {
      emitHostMessage({ type: "session/list", payload: { ok: true, sessions: sessions as CoachSessionSummary[] } });
      return;
    }
    await handleCommandExecute(trainerCommands.listCoachSessions, {});
  };

  const executePlanLaneCommand = async (
    commandId: string,
    payload: Record<string, unknown>,
    language: ComposerLanguage,
  ): Promise<void> => {
    const auth = await requirePairedAuth();
    const planLane = auth ? buildPlanLaneRequest(commandId, payload, activeSessionId, latestBootstrap, language) : null;
    if (!auth || !planLane) return;
    const response = await fetchSidecar(auth, `/browser/chat${planLane.lanePath}`, {
      method: "POST",
      body: planLane.body,
    });
    if (response?.ok) {
      await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
      emitOperationStatus("success", "OK");
    } else {
      emitOperationStatus("error", formatHttpFailure("Plan update failed", response));
    }
  };

  const handleCommandExecute = async (commandId: unknown, rawPayload: unknown): Promise<void> => {
    const payload = asRecord(rawPayload) ?? {};
    const language = resolveCurrentLanguage(persistedState);
    if (typeof commandId !== "string" || !commandId) {
      emitUnsupportedCommandStatus(typeof commandId === "string" ? commandId : `<${typeof commandId}>`);
      return;
    }
    const opId = typeof payload.__trainerResourceOperationId === "string" ? payload.__trainerResourceOperationId : undefined;

    switch (commandId) {
      case trainerCommands.listCoachSessions:
      case "trainer.session.list": {
        const auth = await requirePairedAuth(() =>
          emitHostMessage({ type: "session/list", payload: { ok: false, sessions: [] } }),
        );
        if (!auth) return;
        const response = await fetchSidecar(auth, "/browser/chat/sessions", { cache: "no-store" });
        const body = await readResponseJson<unknown>(response, []);
        const sessions: CoachSessionSummary[] = Array.isArray(body)
          ? body
          : Array.isArray((body as { sessions?: unknown })?.sessions)
            ? (body as { sessions: CoachSessionSummary[] }).sessions
            : [];
        emitHostMessage({ type: "session/list", payload: { ok: Boolean(response?.ok), sessions } });
        return;
      }
      case trainerCommands.newCoachSession:
      case "trainer.session.new":
        if (activeStreamAbort) await handleCancelStream();
        await fetchBootstrapSnapshot("", { createNewSession: true });
        return;
      case trainerCommands.activateCoachSession:
      case "trainer.session.select":
        if (activeStreamAbort) await handleCancelStream();
        await fetchBootstrapSnapshot(String(payload.sessionId ?? payload.session_id ?? "").trim());
        return;
      case "trainer.session.rename": {
        const targetSessionId = String(payload.sessionId ?? payload.session_id ?? activeSessionId ?? "").trim();
        const nextTitle = String(payload.title ?? payload.summary ?? "").trim();
        const auth = await requirePairedAuth();
        if (!auth) return;
        if (!targetSessionId || !nextTitle) {
          emitOperationStatus("error", "Session id and title are required.");
          return;
        }
        const response = await fetchSidecar(auth, `/browser/chat/session/${encodeURIComponent(targetSessionId)}`, {
          method: "PATCH",
          body: { title: nextTitle, summary: nextTitle },
        });
        if (!response?.ok) {
          emitOperationStatus("error", formatHttpFailure("Rename session failed", response));
          return;
        }
        const body = await readResponseJson<{ sessions?: CoachSessionSummary[] }>(response, {});
        await publishSessionListOrReload(body?.sessions);
        return;
      }
      case "trainer.session.delete": {
        const targetSessionId = String(payload.sessionId ?? payload.session_id ?? "").trim();
        const auth = await requirePairedAuth();
        if (!auth) return;
        if (!targetSessionId) {
          emitOperationStatus("error", "Session id is required.");
          return;
        }
        if (activeStreamAbort && targetSessionId === activeSessionId) await handleCancelStream();
        const query = activeSessionId ? `?${new URLSearchParams({ active_session_id: activeSessionId }).toString()}` : "";
        const response = await fetchSidecar(auth, `/browser/chat/session/${encodeURIComponent(targetSessionId)}${query}`, {
          method: "DELETE",
        });
        if (!response?.ok) {
          emitOperationStatus("error", formatHttpFailure("Delete session failed", response));
          return;
        }
        const body = await readResponseJson<{ active_session_id?: string | null; sessions?: CoachSessionSummary[] }>(
          response,
          {},
        );
        await publishSessionListOrReload(body?.sessions);
        const nextActiveId = typeof body?.active_session_id === "string" ? body.active_session_id.trim() : "";
        if (targetSessionId === activeSessionId || nextActiveId !== activeSessionId) {
          sessionSwitchEpoch += 1;
          await saveStoredSessionId(nextActiveId);
          await fetchBootstrapSnapshot(nextActiveId || "", { createNewSession: !nextActiveId, follow: false });
        }
        return;
      }
      case trainerCommands.goalControl: {
        const rawAction = String(payload.action ?? "").trim();
        if (!GOAL_CONTROL_ACTIONS.has(rawAction)) {
          emitUnsupportedCommandStatus(commandId);
          return;
        }
        const action = rawAction === "clear" ? "complete" : rawAction;
        const auth = await requirePairedAuth();
        if (!auth) return;
        const response = await fetchSidecar(auth, "/browser/chat/goal/action", {
          method: "POST",
          includeSession: true,
          body: omitUndefined({
            action,
            title: nonEmptyString(payload.title),
            goal_id: nonEmptyString(payload.goalId),
          }),
        });
        if (response?.ok) await fetchBootstrapSnapshot(activeSessionId, { follow: false });
        else emitOperationStatus("error", formatHttpFailure("Goal update failed", response));
        return;
      }
      case trainerCommands.remoteCompanionState:
      case "trainer.remoteCompanion.state":
        emitHostMessage({ type: "remoteCompanion/state", payload: { state: "not_installed" } });
        return;
      case trainerCommands.refreshTelemetryStatus: {
        const res = currentAuth ? await fetchSidecarJson<Record<string, unknown>>(currentAuth, "/browser/chat/telemetry/status", { cache: "no-store" }) : undefined;
        emitStatePatch({ telemetryOptIn: Boolean(res?.opt_in ?? res?.optIn ?? res?.enabled) }, currentAuth?.workspaceId);
        return;
      }
      case trainerCommands.openResource: {
        const resourceId = nonEmptyString(payload.resourceId ?? payload.resource_id);
        if (!resourceId) { emitOperationStatus("error", activeBridgeCopy().unsupportedActionInBrowser); return; }
        await dispatchAction({ type: "resource/open", payload: { ...payload, resourceId } });
        emitOperationStatus("success", "OK");
        return;
      }
      case trainerCommands.refreshWorkspaceAuthority:
        if (currentAuth) await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
        return;
      case trainerCommands.generateSkillDraft: {
        const requestId = nonEmptyString(payload.requestId) ?? opId ?? `skill-draft-${Date.now()}`;
        const description = nonEmptyString(payload.description) ?? "";
        const { auth } = await loadPairedAuth(true);
        if (!auth) {
          emitHostMessage({
            type: "skills/draftResult",
            payload: { requestId, ok: false, message: activeBridgeCopy().notConnected },
          });
          return;
        }
        if (description.length < 2 || description.length > 2000) {
          emitHostMessage({
            type: "skills/draftResult",
            payload: { requestId, ok: false, message: "Describe the skill in 2-2000 characters." },
          });
          return;
        }
        const response = await fetchSidecar(auth, "/browser/chat/skills/generate-draft", {
          method: "POST",
          body: { description, response_language: language },
        });
        const body = asRecord(await response?.json().catch(() => undefined));
        const trigger = nonEmptyString(body?.trigger);
        const title = nonEmptyString(body?.title);
        const detail = nonEmptyString(body?.detail);
        const prompt = nonEmptyString(body?.prompt);
        if (response?.ok && trigger && title && detail && prompt) {
          emitHostMessage({
            type: "skills/draftResult",
            payload: {
              requestId,
              ok: true,
              draft: {
                trigger,
                title,
                detail,
                prompt,
                source: body?.source === "template" ? "template" : "model",
              },
            },
          });
          return;
        }
        const errDetail =
          nonEmptyString(asRecord(body?.detail)?.message) ??
          nonEmptyString(body?.detail) ??
          formatHttpFailure("Skill generation failed.", response);
        emitHostMessage({
          type: "skills/draftResult",
          payload: { requestId, ok: false, message: errDetail },
        });
        return;
      }
      case trainerCommands.refreshLocalUsage: {
        const requestId = nonEmptyString(payload.requestId) ?? opId ?? `local-usage-${Date.now()}`;
        const windowDays = resolveUsageWindowDays(payload.windowDays ?? payload.window_days);
        const { auth } = await loadPairedAuth(true);
        if (!auth) {
          emitHostMessage({
            type: "insights/localUsageResult",
            payload: { requestId, ok: false, message: activeBridgeCopy().notConnected },
          });
          return;
        }
        const response = await fetchSidecar(
          auth,
          `/browser/chat/insights/local-usage?window_days=${windowDays}`,
          { cache: "no-store" },
        );
        const insights = asRecord(await readResponseJson(response));
        if (response?.ok && insights) {
          emitHostMessage({
            type: "insights/localUsageResult",
            payload: { requestId, ok: true, insights: insights as unknown as LocalUsageInsights },
          });
          return;
        }
        emitHostMessage({
          type: "insights/localUsageResult",
          payload: {
            requestId,
            ok: false,
            message: formatHttpFailure("Local usage data is unavailable right now.", response),
          },
        });
        return;
      }
      case trainerCommands.searchResources: {
        const operationId = String(opId ?? payload.requestId ?? `search-${Date.now()}`);
        const query = String(payload.query ?? "").trim();
        if (!currentAuth) return emitResourceOperationResult("search", operationId, false, "Not connected");
        if (!query) return emitResourceOperationResult("search", operationId, false, "Search query is empty");
        const projectOnly = payload.projectOnly === true || payload.workspaceOnly === true;
        const response = await fetchSidecar(currentAuth, "/browser/chat/resource/search", {
          method: "POST",
          includeSession: true,
          body: omitUndefined({
            workspace_only: projectOnly,
            project_id: projectOnly && currentAuth.workspaceId ? currentAuth.workspaceId : undefined,
            query,
            top_k: typeof payload.topK === "number" ? payload.topK : 10,
          }),
        });
        if (!response?.ok) {
          emitResourceOperationResult("search", operationId, false, formatHttpFailure("Resource search failed", response));
          return;
        }
        const result = (await readResponseJson<Record<string, unknown>>(response, {})) ?? {};
        const hitsRaw = Array.isArray(result.hits) ? result.hits : [];
        const resourceSearch: ResourceSearchState = {
          requestId: operationId,
          workspaceId: currentAuth.workspaceId,
          query,
          total: typeof result.total === "number" ? result.total : hitsRaw.length,
          filters: {},
          hits: hitsRaw as ResourceDetailRecord[],
        };
        emitStatePatch({ resourceSearch }, currentAuth.workspaceId);
        emitResourceOperationResult("search", operationId, true, "OK");
        return;
      }
      case trainerCommands.uploadResource: {
        const inlineUploads = Array.isArray(payload.uploads) ? payload.uploads : [];
        if (inlineUploads.length > 0) {
          await runResourcePost("upload", opId, "/browser/chat/resource/upload", { uploads: inlineUploads }, { ok: "Saved", fail: "Save failed" });
          return;
        }
        // Importing a local file needs the VS Code app: the browser panel has
        // no native file picker. Capturing the current tab would be a
        // different action under the learner's click, so say so instead.
        emitResourceOperationResult(
          "upload",
          opId,
          false,
          activeBridgeCopy().unsupportedActionInBrowser,
        );
        emitOperationStatus("error", activeBridgeCopy().unsupportedActionInBrowser);
        return;
      }
      case trainerCommands.saveResearchBrief:
        await runResourcePost(
          "save-research-brief",
          opId,
          "/browser/chat/resource/research-brief/draft",
          {
            researchGoal: String(payload.researchGoal ?? payload.research_goal ?? ""),
            reply: String(payload.reply ?? ""),
            resourceIds: Array.isArray(payload.resourceIds) ? payload.resourceIds : [],
            responseLanguage: language,
            save: true,
          },
          { ok: "OK", fail: "Brief save failed" },
          false,
        );
        return;
      case trainerCommands.libraryFoldersList:
      case trainerCommands.libraryFoldersCreate:
      case trainerCommands.libraryFoldersRename:
      case trainerCommands.libraryFoldersDelete: {
        const operationId = String(payload.operationId || `folders-${Date.now()}`);
        const auth = await requirePairedAuth(() => answerLibraryFolders(operationId, false, activeBridgeCopy().notConnected));
        if (!auth) return;
        if (commandId === trainerCommands.libraryFoldersList) {
          const listed = await fetchFolderTree(auth);
          answerLibraryFolders(operationId, listed.ok, listed.ok ? "" : "Folder list failed", listed.ok ? listed.tree : undefined);
          return;
        }
        const isRename = commandId === trainerCommands.libraryFoldersRename;
        const response = await fetchSidecar(
          auth,
          isRename ? "/browser/chat/library/groups/rename" : "/browser/chat/library/groups",
          {
            method: commandId === trainerCommands.libraryFoldersDelete ? "DELETE" : "POST",
            includeSession: true,
            body: omitUndefined({
              path: String(payload.path ?? ""),
              new_path: isRename ? String(payload.new_path ?? payload.newPath ?? "") : undefined,
            }),
          },
        );
        if (!response?.ok) return answerLibraryFolders(operationId, false, "Folder update failed");
        const updated = await fetchFolderTree(auth);
        if (commandId !== trainerCommands.libraryFoldersCreate) {
          await fetchBootstrapSnapshot(activeSessionId, { follow: false });
        }
        answerLibraryFolders(operationId, true, "", updated.tree);
        return;
      }
      case trainerCommands.organizeResource:
        await runResourcePost(
          "organize",
          opId,
          "/browser/chat/resource/write",
          omitUndefined({
            resource_id: String(payload.resource_id ?? payload.resourceId ?? ""),
            action: String(payload.action ?? ""),
            title: typeof payload.title === "string" ? payload.title : undefined,
            tags: Array.isArray(payload.tags) ? payload.tags : undefined,
            group: typeof payload.group === "string" ? payload.group : undefined,
          }),
          { ok: "OK", fail: "Organize failed" },
        );
        return;
      case trainerCommands.deleteResource:
      case trainerCommands.restoreResource: {
        const opKind = commandId === trainerCommands.deleteResource ? "delete" : "restore";
        const auth = await requirePairedAuth(() =>
          emitResourceOperationResult(opKind, opId, false, activeBridgeCopy().notConnected),
        );
        if (!auth) return;
        const ids = Array.isArray(payload.resourceIds)
          ? payload.resourceIds.map((item) => String(item).trim()).filter(Boolean)
          : payload.resourceId
            ? [String(payload.resourceId).trim()]
            : [];
        let allOk = ids.length > 0;
        for (const id of ids) {
          const res = await fetchSidecar(auth, "/browser/chat/resource/write", {
            method: "POST",
            includeSession: true,
            body: { op: opKind, resource_id: id },
          });
          if (!res?.ok) allOk = false;
        }
        await fetchBootstrapSnapshot(activeSessionId, { follow: false });
        emitResourceOperationResult(opKind, opId, allOk, allOk ? "OK" : "Failed");
        return;
      }
      case trainerCommands.refreshResourceTrash: {
        const auth = await requirePairedAuth();
        if (auth) await fetchBootstrapSnapshot(activeSessionId, { follow: false });
        return;
      }
      case trainerCommands.captureResource:
      case "trainer.browserCapture.captureActiveTab": {
        const url = nonEmptyString(payload.url);
        await runRuntimeCapture(
          "capture",
          opId,
          url
            ? {
                type: "trainer:capture",
                url,
                title: typeof payload.title === "string" ? payload.title : "",
                // The whole request travels: "link only" and "this selection"
                // are different captures, and the learning binding decides
                // where the result lands.
                kind: nonEmptyString(payload.kind),
                captureMode: nonEmptyString(payload.capture_mode ?? payload.captureMode),
                selection: typeof payload.selection === "string" ? payload.selection : undefined,
                bindFocusId: nonEmptyString(payload.bind_focus_id ?? payload.bindFocusId),
                bindPlanId: nonEmptyString(payload.bind_plan_id ?? payload.bindPlanId),
                bindPlanRevision:
                  typeof payload.bind_plan_revision === "number"
                    ? payload.bind_plan_revision
                    : typeof payload.bindPlanRevision === "number"
                      ? payload.bindPlanRevision
                      : undefined,
                download: payload.download === true,
                targetDir: typeof payload.target_dir === "string" ? payload.target_dir : undefined,
              }
            : { type: "trainer:capture-tab" },
          true,
        );
        return;
      }
      case "trainer.browserCapture.status":
        emitHostMessage({
          type: "browserCapture/statusResult",
          payload: { prepared: true, paired: Boolean(currentAuth), capturedCount: latestBootstrap?.resources.length ?? null },
        });
        return;
      case trainerCommands.exportResource: {
        const resourceId = String(payload.resource_id ?? payload.resourceId ?? "").trim();
        const format = String(payload.format ?? "markdown").trim().toLowerCase() === "pdf" ? "pdf" : "markdown";
        const auth = await requirePairedAuth(() =>
          emitResourceOperationResult("export", opId, false, activeBridgeCopy().notConnected),
        );
        if (!auth) return;
        if (!resourceId) {
          emitResourceOperationResult("export", opId, false, exportChatStatusText(language, "failed"));
          return;
        }
        const response = await fetchSidecar(
          auth,
          `/browser/chat/resource/export?${new URLSearchParams({ resource_id: resourceId, format }).toString()}`,
          { cache: "no-store" },
        );
        if (!response?.ok) {
          emitResourceOperationResult(
            "export",
            opId,
            false,
            formatHttpFailure(exportChatStatusText(language, "failed"), response),
          );
          return;
        }
        const blob = await response.blob();
        const resourceTitle =
          latestBootstrap?.resources.find((item) => item.id === resourceId)?.title ?? resourceId;
        const fileName = sanitizeExportFilename(resourceTitle, format === "pdf" ? "pdf" : "md");
        const downloaded = triggerBlobDownload(blob, fileName);
        emitResourceOperationResult(
          "export",
          opId,
          downloaded,
          exportChatStatusText(language, downloaded ? "exported" : "failed", fileName),
        );
        return;
      }
      case trainerCommands.exportChat: {
        const auth = await requirePairedAuth();
        if (!auth) return;
        const format = String(payload.format ?? "markdown").trim().toLowerCase() === "pdf" ? "pdf" : "markdown";
        let title = String(payload.title ?? "").trim() || "Trainer Notes";
        let markdown = typeof payload.markdown === "string" ? payload.markdown : "";
        const sessionId = nonEmptyString(payload.sessionId ?? payload.session_id);
        if (!markdown.trim() && sessionId) {
          const snapPayload = asRecord(
            await fetchSidecarJson(
              auth,
              `/browser/chat/snapshot?${new URLSearchParams({ session_id: sessionId }).toString()}`,
              { cache: "no-store" },
            ),
          );
          const innerSnap = asRecord(snapPayload?.snapshot) ?? snapPayload;
          if (innerSnap) {
            const mapped = mapSidecarSnapshotToBootstrapData(innerSnap, {
              workspaceId: auth.workspaceId,
              workspaceName: auth.workspaceName,
              paired: true,
              activeTab: null,
            });
            if (mapped.conversation.length > 0) {
              const built = coachConversationMarkdown(mapped.conversation, title, language);
              markdown = built.markdown;
              title = built.title;
            }
          }
        }
        if (!markdown.trim()) {
          emitOperationStatus("info", exportChatStatusText(language, "empty"));
          return;
        }
        const fileName = sanitizeExportFilename(
          nonEmptyString(payload.filename) ?? title,
          format === "pdf" ? "pdf" : "md",
        );
        if (format === "markdown") {
          const ok = triggerBlobDownload(
            new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
            fileName,
          );
          emitOperationStatus(
            ok ? "success" : "error",
            exportChatStatusText(language, ok ? "exported" : "failed", fileName),
          );
          return;
        }
        const response = await fetchSidecar(auth, "/browser/chat/export/render", {
          method: "POST",
          body: { title, markdown, format: "pdf", filename: fileName },
        });
        if (!response?.ok) {
          emitOperationStatus("error", exportChatStatusText(language, "failed"));
          return;
        }
        const pdfBlob = await response.blob();
        const ok = triggerBlobDownload(pdfBlob, fileName);
        emitOperationStatus(
          ok ? "success" : "error",
          exportChatStatusText(language, ok ? "exported" : "failed", fileName),
        );
        return;
      }
      case trainerCommands.refreshMemory:
        await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
        return;
      case trainerCommands.userIdentityRefresh: {
        const auth = await requirePairedAuth();
        if (!auth) return;
        await syncHumanCentricUserData(auth);
        emitOperationStatus("success", "OK");
        return;
      }
      default:
        break;
    }

    const userApiReq = buildUserApiCommandRequest(commandId, payload);
    if (userApiReq) {
      if (userApiReq.kind === "error") emitOperationStatus("error", userApiReq.message);
      else await executeUserApi(userApiReq.path, userApiReq);
      return;
    }

    if (isPlanLaneCommand(commandId)) {
      await executePlanLaneCommand(commandId, payload, language);
      return;
    }
    if (isExtendedTrainingCommand(commandId, payload)) {
      await handleTrainingCommand(commandId, payload);
      return;
    }

    if (
      commandId.startsWith("trainer.provider.") ||
      commandId.startsWith("trainer.workspace.") ||
      commandId === "trainer.config.openWorkspace"
    ) {
      await openInVsCode("settings");
      emitOperationStatus("info", activeBridgeCopy().openedSettingsInVsCode);
      return;
    }

    emitUnsupportedCommandStatus(commandId);
  };

  const dispatchAction = async (rawMessage: unknown): Promise<void> => {
    if (!rawMessage || typeof rawMessage !== "object" || !("type" in rawMessage)) return;
    const action = rawMessage as WebviewAction | { type: string; payload?: unknown };
    switch (action.type) {
      case "webview/ready":
        return;
      case "request/bootstrap":
        await fetchBootstrapSnapshot(activeSessionId || undefined);
        return;
      case "session/fetchBlob":
        await handleSidePanelFetchBlob((action as { payload?: { requestId?: string; blobId?: string } }).payload, requirePairedAuth, fetchSidecarJson, emitHostMessage);
        return;
      case "session/sendStreamMessage":
      case "session/sendMessage":
        await handleStreamingSend((action as { payload: StreamMessageRequest | SessionMessageRequest }).payload);
        return;
      case "session/cancelStreamMessage":
        await handleCancelStream((action as { payload?: { messageId?: string } }).payload?.messageId);
        return;
      case "ui/openInVsCode":
        await openInVsCode((action as { payload?: { target?: string } }).payload?.target ?? "coach");
        return;
      case "workspace/openFile": {
        const filePayload = (action as { payload?: { path?: string; line?: number } }).payload;
        const rawPath = String(filePayload?.path ?? "").trim().replace(/^\/+/, "");
        if (!rawPath) return openInVsCode("coach");
        const params = new URLSearchParams({ file: rawPath });
        if (typeof filePayload?.line === "number" && filePayload.line >= 1) {
          params.set("line", String(Math.floor(filePayload.line)));
        }
        await openInVsCode(`coach?${params.toString()}`);
        return;
      }
      case "ui/dismissPageSelection":
        stagedSelection = null;
        liveSelection = null;
        emitPageContext();
        return;
      case "ui/requestSidePanelProjects":
        await refreshSidePanelProjects();
        return;
      case "ui/pinSidePanelProject":
        await pinSidePanelProject(String((action as { payload?: { workspaceId?: unknown } }).payload?.workspaceId ?? ""));
        return;
      case "session/steerStreamMessage": {
        const steerText = nonEmptyString((action as { payload?: { text?: string } }).payload?.text);
        if (steerText) await handleSteerStream(steerText);
        return;
      }
      case "plan/freeze":
        await handleCommandExecute("plan/freeze", (action as { payload?: unknown }).payload);
        return;
      case "command/execute": {
        const cmd = (action as { payload?: { commandId?: unknown; payload?: unknown } }).payload;
        await handleCommandExecute(cmd?.commandId, cmd?.payload);
        return;
      }
      case "settings/saveCoach": {
        const settings = (action as { payload?: CoachSettingsRequest }).payload;
        const auth = await requirePairedAuth(() =>
          emitOperationStatus("error", activeBridgeCopy().unsupportedActionInBrowser),
        );
        if (!auth) return;
        const userProfileUpdates = omitUndefined({
          teachingStyle: settings?.teachingStyle || undefined,
          answerPolicy: settings?.answerMode || undefined,
          responseLanguage: settings?.responseLanguage || undefined,
          customSkills: settings?.coachDefaults?.customSkills,
        });
        const wantsUserProfileUpdate = Object.keys(userProfileUpdates).length > 0;
        const userProfileRes = wantsUserProfileUpdate
          ? await fetchSidecar(auth, "/browser/chat/user/profile", { method: "PUT", body: userProfileUpdates })
          : null;
        const settingsRes = await fetchSidecar(auth, "/browser/chat/memory/settings", {
          method: "POST",
          includeSession: true,
          body: {
            workspace_id: auth.workspaceId,
            response_language: settings?.responseLanguage,
            answer_mode: settings?.answerMode,
            resource_search_mode: settings?.resourceSearchMode,
            teaching_style: settings?.teachingStyle,
            coach_defaults: settings?.coachDefaults,
            follow_current_file: settings?.followCurrentFile,
            context_detail: settings?.contextDetail,
            include_current_file: settings?.includeCurrentFile,
            include_selection: settings?.includeSelection,
            include_diagnostics: settings?.includeDiagnostics,
            include_related_files: settings?.includeRelatedFiles,
          },
        });
        const userProfileOk = !wantsUserProfileUpdate || Boolean(userProfileRes?.ok);
        if (settingsRes?.ok && userProfileOk) {
          await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
          emitOperationStatus("success", "OK");
        } else {
          emitOperationStatus(
            "error",
            !userProfileOk ? "Failed updating global coaching profile" : "Failed saving coach settings",
          );
        }
        return;
      }
      case "resource/upload": {
        // The same honest answer as the command path: a local file import is
        // a VS Code action, not a page capture.
        emitOperationStatus("error", activeBridgeCopy().unsupportedActionInBrowser);
        return;
      }
      case "resource/open": {
        const openPayload = (action as { payload: { resourceId: string; page?: number } }).payload;
        const requestedPage =
          typeof openPayload.page === "number" && Number.isFinite(openPayload.page) && openPayload.page >= 1
            ? Math.floor(openPayload.page)
            : undefined;
        const resource = latestBootstrap?.resources.find((item) => item.id === openPayload.resourceId);
        const externalUrl = resource?.canonicalSource ?? resource?.source;
        if (isHttpUrl(externalUrl) && getChromeApi()?.tabs?.create) {
          const targetUrl =
            requestedPage !== undefined && !externalUrl.includes("#") && /\.pdf(?:$|[?])/i.test(externalUrl)
              ? `${externalUrl}#page=${requestedPage}`
              : externalUrl;
          void getChromeApi()?.tabs?.create?.({ url: targetUrl });
        } else {
          const suffix = requestedPage !== undefined ? `?page=${requestedPage}` : "";
          await openInVsCode(`library/${encodeURIComponent(openPayload.resourceId)}${suffix}`);
        }
        return;
      }
      default:
        if (!UNANSWERED_ACTION_TYPES.has(action.type)) emitUnsupportedCommandStatus(action.type);
        return;
    }
  };

  const handleTabSwitch = (): void => {
    const previousTabId = activeTabMeta?.id;
    void readPassiveActiveTab().then((tab) => {
      const switchedTabId = previousTabId !== undefined && tab?.id !== undefined && previousTabId !== tab.id;
      if (stagedSelection && (!tab || switchedTabId || (stagedSelection.url && stagedSelection.url !== tab.url))) {
        stagedSelection = null;
      }
      if (liveSelection && (!tab || switchedTabId || (liveSelection.url && liveSelection.url !== tab.url))) {
        liveSelection = null;
      }
      let resetAutoInclude = false;
      if (autoIncludePageUrl && (!tab || urlWithoutHash(tab.url) !== urlWithoutHash(autoIncludePageUrl))) {
        autoIncludePageUrl = null;
        resetAutoInclude = true;
      }
      emitPageContext(resetAutoInclude ? { includePage: false } : undefined);
      if (!latestBootstrap) return;
      emitStatePatch({
        liveContext: {
          ...latestBootstrap.liveContext,
          activeFile: tab ? formatActiveTabLabel(tab) : undefined,
          recentFiles: tab?.url ? [tab.url] : [],
        },
      });
    });
  };
  const handleWindowFocusChanged = (windowId: number): void => {
    if (windowId !== (getChromeApi()?.windows?.WINDOW_ID_NONE ?? -1)) handleTabSwitch();
  };

  const handleTabUpdated = (_tabId: number, changeInfo: Record<string, unknown>, tab: ChromeTabLike): void => {
    if (tab?.active && (changeInfo.status === "complete" || changeInfo.title || changeInfo.url)) {
      handleTabSwitch();
    }
  };

  const handleStorageChanged = (
    changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
    areaName: string,
  ): void => {
    if (areaName !== "local") return;
    if (
      Object.entries(changes).some(
        ([key, delta]) =>
          (key === PENDING_QUESTION_KEY || key.startsWith(`${PENDING_QUESTION_KEY}:`)) &&
          Boolean(delta?.newValue),
      )
    ) {
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        pendingQuestionWhileHidden = false;
        void fetchBootstrapSnapshot(undefined, { follow: false });
      } else {
        pendingQuestionWhileHidden = true;
      }
      return;
    }
    if (changes[AUTH_KEYS.credential] || changes[AUTH_KEYS.baseUrl] || changes[AUTH_KEYS.workspaceId]) {
      if (authRecoveryPromise) return;
      const nextCredential = nonEmptyString(changes[AUTH_KEYS.credential]?.newValue);
      if (changes[AUTH_KEYS.credential] && nextCredential) {
        if (rejectedCredentials.has(nextCredential)) return;
        if (nextCredential === lastRecoveredCredential) {
          lastRecoveredCredential = "";
          return;
        }
      }
      const credentialCleared =
        Boolean(changes[AUTH_KEYS.credential]) && !nextCredential;
      void fetchBootstrapSnapshot(undefined, {
        follow: !credentialCleared,
        allowAutoPair: !credentialCleared,
      });
    }
  };

  const handleRuntimeMessage = (msg: Record<string, unknown>): void => {
    if (!msg || msg.type !== "trainer:tab-selection-changed") return;
    const msgTabId = typeof msg.tabId === "number" ? msg.tabId : undefined;
    const msgWindowId = typeof msg.windowId === "number" ? msg.windowId : undefined;
    if (activeTabMeta?.id !== undefined && msgTabId !== undefined && activeTabMeta.id !== msgTabId) return;
    if (activeTabMeta?.windowId !== undefined && msgWindowId !== undefined && activeTabMeta.windowId !== msgWindowId) return;
    const msgUrl = typeof msg.url === "string" ? msg.url.trim() : "";
    if (activeTabMeta?.url && msgUrl && activeTabMeta.url !== msgUrl) return;
    const sel = typeof msg.selection === "string" ? msg.selection.trim() : "";
    liveSelection = sel
      ? {
          selection: sel,
          url: msgUrl || activeTabMeta?.url,
          title: typeof msg.title === "string" && msg.title.trim() ? msg.title.trim() : activeTabMeta?.title,
          ...(typeof msg.anchor === "string" && msg.anchor.trim() ? { anchor: msg.anchor.trim() } : {}),
        }
      : null;
    emitPageContext();
  };

  let attachedChromeApi: ChromeExtensionGlobals | undefined;
  const autoSyncBridge = createSidePanelAutoSyncBridge({
    sendRuntimeMessage: sendToRuntime,
    flushPersistedState: async () => {
      if (persistedState !== undefined) {
        await setInStorage({ [webviewStateStorageKey(activeWorkspaceId)]: persistedState });
      }
    },
  });

  const handleVisibilityChange = (): void => {
    if (typeof document === "undefined" || document.visibilityState !== "visible") return;
    if (pendingQuestionWhileHidden) {
      pendingQuestionWhileHidden = false;
      void fetchBootstrapSnapshot(undefined, { follow: false });
    } else if (!currentAuth && sidePanelStatus.connection === "offline") {
      void fetchBootstrapSnapshot(undefined, { follow: false });
    }
  };

  const attachChromeListeners = (): void => {
    autoSyncBridge.start();
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (attachedChromeApi) return;
    const chromeApi = getChromeApi();
    if (!chromeApi) return;
    attachedChromeApi = chromeApi;
    chromeApi.tabs?.onActivated?.addListener(handleTabSwitch);
    chromeApi.tabs?.onUpdated?.addListener(handleTabUpdated);
    chromeApi.windows?.onFocusChanged?.addListener(handleWindowFocusChanged);
    chromeApi.storage?.onChanged?.addListener(handleStorageChanged);
    chromeApi.runtime?.onMessage?.addListener(handleRuntimeMessage);
  };

  const detachChromeListeners = (): void => {
    autoSyncBridge.stop();
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    }
    if (!attachedChromeApi) return;
    const chromeApi = attachedChromeApi;
    attachedChromeApi = undefined;
    chromeApi.tabs?.onActivated?.removeListener(handleTabSwitch);
    chromeApi.tabs?.onUpdated?.removeListener(handleTabUpdated);
    chromeApi.windows?.onFocusChanged?.removeListener(handleWindowFocusChanged);
    chromeApi.storage?.onChanged?.removeListener(handleStorageChanged);
    chromeApi.runtime?.onMessage?.removeListener(handleRuntimeMessage);
  };

  return {
    id: "chrome-sidepanel",
    surface: "browser-sidepanel",
    isNativeHost: true,
    getState: () => persistedState,
    setState: (next) => {
      persistedState = next;
      void setInStorage({ [webviewStateStorageKey(activeWorkspaceId)]: next });
    },
    postMessage: (message) => {
      void dispatchAction(message);
    },
    subscribe: (listener) => {
      const subscription = { listener };
      subscriptions.add(subscription);
      attachChromeListeners();
      if (currentAuth) ensureWorkspaceEventStream(currentAuth);

      let unsubscribed = false;
      return () => {
        if (unsubscribed) return;
        unsubscribed = true;
        subscriptions.delete(subscription);
        if (subscriptions.size === 0) {
          clearReconnect();
          stopWorkspaceEventStream();
          detachChromeListeners();
        }
      };
    },
  };
}

/**
 * Hydrates persisted Side Panel workbench state from `chrome.storage.local` and
 * registers the unified Chrome Side Panel `WorkbenchHostTransport` before the
 * React application mounts.
 */
export async function installChromeSidePanelTransport(): Promise<WorkbenchHostTransport> {
  if (typeof window !== "undefined") {
    window.__TRAINER_SURFACE__ = "browser-sidepanel";
  }
  const stored = await storageGet({ [AUTH_KEYS.workspaceId]: "", [WEBVIEW_STATE_STORAGE_KEY]: null });
  const home = await sendRuntimeMessage({ type: "trainer:browser-home" });
  const workspaceId = home.workspaceId === "trainer-browser-personal" ? home.workspaceId : stored[AUTH_KEYS.workspaceId];
  const wsKey = webviewStateStorageKey(String(workspaceId ?? "").trim());
  const rawState =
    wsKey !== WEBVIEW_STATE_STORAGE_KEY ? (await storageGet({ [wsKey]: null }))[wsKey] : stored[WEBVIEW_STATE_STORAGE_KEY];
  const initialPersistedState =
    rawState && typeof rawState === "object" ? (rawState as PersistedWorkbenchState) : undefined;
  const initialWorkspaceId = String(workspaceId ?? "").trim() || undefined;
  const transport = createChromeSidePanelTransport({ initialPersistedState, initialWorkspaceId });
  registerWorkbenchHostTransport(transport);
  return transport;
}
