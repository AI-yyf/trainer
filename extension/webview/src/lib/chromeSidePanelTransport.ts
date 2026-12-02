import { trainerCommands } from "../../../../shared/src/commands";
import { normalizeUserRelationshipMaturity } from "../../../../shared/src/models";
import {
  asRecord,
  mergeCanonicalUserProfile,
  normalizeCrossDomainCapabilityOverview,
  normalizeGlobalUserProfile,
  normalizeIdentityFilesSnapshot,
  normalizePersonalMemoryItems,
} from "../../../../shared/src/snapshotMapper";
import { normalizeTrainerCustomSkills } from "../../../../shared/src/skillCatalog";
import { continueInVsCodeTarget } from "./continueInVsCode";
import type { WebviewSyncEnvelope } from "../../../../shared/src/webviewSync";

import {
  registerWorkbenchHostTransport,
  type WorkbenchHostTransport,
} from "./hostTransport";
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
  LatestTokenUsage,
  PersistedWorkbenchState,
  ResourceDetailRecord,
  ResourceSearchState,
  SidePanelProject,
  SidePanelProjectsPayload,
  SessionMessageRequest,
  StreamMessageRequest,
  TurnMemoryUpdate,
  WebviewAction,
} from "./types";

const WEBVIEW_STATE_STORAGE_KEY = "trainer:sidepanel:webviewState";
const SESSION_STORAGE_KEY = "trainer.sidepanel.session";
const HOST_DEEP_LINK_BASE = "vscode://local.trainer-extension/";

export { continueInVsCodeTarget } from "./continueInVsCode";

export function webviewStateStorageKey(workspaceId: string): string {
  const cleaned = String(workspaceId || "").trim();
  return cleaned && cleaned !== "browser-workspace"
    ? `${WEBVIEW_STATE_STORAGE_KEY}:${cleaned}`
    : WEBVIEW_STATE_STORAGE_KEY;
}

function sessionStorageKey(workspaceId: string): string {
  const cleaned = String(workspaceId || "").trim();
  return cleaned && cleaned !== "browser-workspace"
    ? `${SESSION_STORAGE_KEY}:${cleaned}`
    : SESSION_STORAGE_KEY;
}

/**
 * Action types the side panel leaves unanswered on purpose. Each one is a
 * receipt, a diagnostic, or a UI preference that the webview posts without
 * waiting for a reply — the lifecycle set the VS Code host also resolves to no
 * command (`extension/src/core/webviewCommandRouting.ts`), plus the
 * model-list prefetch, whose outcome the host never reports either.
 * Anything else that reaches the end of `dispatchAction` is a request the
 * learner is waiting on, so it answers with an explicit failure rather than
 * being dropped.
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

interface ChromeTabLike {
  id?: number;
  url?: string;
  title?: string;
  active?: boolean;
}

interface ChromeExtensionGlobals {
  storage?: {
    local?: {
      get(
        keys: string | string[] | Record<string, unknown>,
        callback?: (items: Record<string, unknown>) => void,
      ): Promise<Record<string, unknown>> | void;
      set(items: Record<string, unknown>, callback?: () => void): Promise<void> | void;
    };
    onChanged?: {
      addListener(
        listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void,
      ): void;
      removeListener(
        listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void,
      ): void;
    };
  };
  runtime?: {
    sendMessage(message: Record<string, unknown>, callback?: (response: unknown) => void): Promise<unknown> | void;
    lastError?: { message?: string };
  };
  tabs?: {
    query(queryInfo: Record<string, unknown>): Promise<ChromeTabLike[]>;
    create?(createProperties: { url: string }): Promise<ChromeTabLike> | void;
    onActivated?: {
      addListener(listener: () => void): void;
      removeListener(listener: () => void): void;
    };
    onUpdated?: {
      addListener(listener: (tabId: number, changeInfo: Record<string, unknown>, tab: ChromeTabLike) => void): void;
      removeListener(listener: (tabId: number, changeInfo: Record<string, unknown>, tab: ChromeTabLike) => void): void;
    };
  };
}

function getChromeApi(): ChromeExtensionGlobals | undefined {
  const candidate = (globalThis as { chrome?: ChromeExtensionGlobals }).chrome;
  return candidate && typeof candidate === "object" ? candidate : undefined;
}

function isHttpUrl(url: string | undefined): url is string {
  if (typeof url !== "string" || !url.trim()) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * The id the webview is waiting to have acknowledged. `requestTrainingPersistence`
 * stamps it on every durable training command, whatever the command's prefix,
 * and holds the caller's promise open until a `training/persistenceAck` carrying
 * it arrives — so a command that has one must always be answered that way.
 */
function trainingPersistenceRequestId(rawPayload: Record<string, unknown>): string | undefined {
  const value = rawPayload.__trainerTrainingPersistenceId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isTrainingPersistenceCommand(commandId: string, rawPayload: Record<string, unknown>): boolean {
  return (
    commandId.startsWith("trainer.training.") ||
    commandId.startsWith("trainer.evidence.") ||
    trainingPersistenceRequestId(rawPayload) !== undefined
  );
}

async function storageGet(defaults: Record<string, unknown>): Promise<Record<string, unknown>> {
  const storage = getChromeApi()?.storage?.local;
  if (!storage) {
    return { ...defaults };
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      resolve(
        value && typeof value === "object"
          ? { ...defaults, ...(value as Record<string, unknown>) }
          : { ...defaults },
      );
    };
    try {
      const maybePromise = storage.get(defaults, finish);
      if (maybePromise && typeof (maybePromise as Promise<Record<string, unknown>>).then === "function") {
        void (maybePromise as Promise<Record<string, unknown>>).then(finish, () => finish(defaults));
      }
    } catch {
      finish(defaults);
    }
  });
}

async function storageSet(items: Record<string, unknown>): Promise<void> {
  const storage = getChromeApi()?.storage?.local;
  if (!storage) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      const maybePromise = storage.set(items, finish);
      if (maybePromise && typeof (maybePromise as Promise<void>).then === "function") {
        void (maybePromise as Promise<void>).then(finish, finish);
      }
    } catch {
      finish();
    }
  });
}

async function sendRuntimeMessage(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  const runtime = getChromeApi()?.runtime;
  if (!runtime || typeof runtime.sendMessage !== "function") {
    return {};
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: unknown) => {
      if (settled) return;
      settled = true;
      resolve(value && typeof value === "object" ? (value as Record<string, unknown>) : {});
    };
    try {
      const maybePromise = runtime.sendMessage(message, (response) => {
        if (getChromeApi()?.runtime?.lastError) {
          finish({});
          return;
        }
        finish(response);
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === "function") {
        void (maybePromise as Promise<unknown>).then(finish, () => finish({}));
      }
    } catch {
      finish({});
    }
  });
}

interface SidePanelBridgeCopy {
  connectInVsCode: string;
  openedSettingsInVsCode: string;
  notConnected: string;
  unsupportedTrainingInBrowser: string;
  unsupportedActionInBrowser: string;
  /** A side question could not be asked on a branch. */
  branchUnavailable: string;
}

const SIDEPANEL_BRIDGE_COPY: Record<ComposerLanguage, SidePanelBridgeCopy> = {
  "zh-CN": {
    connectInVsCode: "请先在 VS Code 中打开 Trainer 完成连接。",
    openedSettingsInVsCode: "已在 VS Code 中打开 Trainer 设置以管理模型连接与工作区。",
    notConnected: "尚未连接到 VS Code，请先在 VS Code 中打开 Trainer。",
    unsupportedTrainingInBrowser:
      "此练习操作需要在 VS Code 中完成并验证结果，当前未保存。请切回 VS Code 继续。",
    unsupportedActionInBrowser:
      "此操作需要在 VS Code 中完成，请切回 VS Code 继续。",
    branchUnavailable:
      "这条支线没有开成：请等当前回复结束，或稍后再试。",
  },
  "en-US": {
    connectInVsCode: "Open Trainer in VS Code first to connect this workspace.",
    openedSettingsInVsCode: "Opened Trainer Settings in VS Code to manage model and workspace connection.",
    notConnected: "Not connected to VS Code. Open Trainer in VS Code first.",
    unsupportedTrainingInBrowser:
      "This practice step must be completed and verified in VS Code; nothing was saved. Continue in VS Code.",
    unsupportedActionInBrowser:
      "This action is only available in VS Code. Open Trainer in VS Code to continue.",
    branchUnavailable:
      "The side thread could not be opened: wait for the reply to finish, then try again.",
  },
  "es-ES": {
    connectInVsCode: "Abre primero Trainer en VS Code para conectar este espacio de trabajo.",
    openedSettingsInVsCode: "Se abrió Ajustes de Trainer en VS Code para gestionar el modelo y el espacio de trabajo.",
    notConnected: "Sin conexión con VS Code. Abre primero Trainer en VS Code.",
    unsupportedTrainingInBrowser:
      "Este paso de práctica debe completarse y verificarse en VS Code; no se guardó nada. Continúa en VS Code.",
    unsupportedActionInBrowser:
      "Esta acción solo está disponible en VS Code. Abre Trainer en VS Code para continuar.",
    branchUnavailable:
      "No se pudo abrir el hilo aparte: espera a que termine la respuesta y vuelve a intentarlo.",
  },
  "fr-FR": {
    connectInVsCode: "Ouvrez d'abord Trainer dans VS Code pour connecter cet espace de travail.",
    openedSettingsInVsCode: "Réglages Trainer ouverts dans VS Code pour gérer le modèle et l'espace de travail.",
    notConnected: "Non connecté à VS Code. Ouvrez d'abord Trainer dans VS Code.",
    unsupportedTrainingInBrowser:
      "Cette étape pratique doit être effectuée et vérifiée dans VS Code ; rien n'a été enregistré. Continuez dans VS Code.",
    unsupportedActionInBrowser:
      "Cette action est uniquement disponible dans VS Code. Ouvrez Trainer dans VS Code pour continuer.",
    branchUnavailable:
      "Le fil à part n’a pas pu être ouvert : attendez la fin de la réponse, puis réessayez.",
  },
  "de-DE": {
    connectInVsCode: "Öffne zuerst Trainer in VS Code, um diesen Arbeitsbereich zu verbinden.",
    openedSettingsInVsCode: "Trainer-Einstellungen in VS Code geöffnet, um Modell und Arbeitsbereich zu verwalten.",
    notConnected: "Nicht mit VS Code verbunden. Öffne zuerst Trainer in VS Code.",
    unsupportedTrainingInBrowser:
      "Dieser Übungsschritt muss in VS Code abgeschlossen und geprüft werden; nichts wurde gespeichert. Fahre in VS Code fort.",
    unsupportedActionInBrowser:
      "Diese Aktion ist nur in VS Code verfügbar. Öffne Trainer in VS Code, um fortzufahren.",
    branchUnavailable:
      "Der Seitenfaden konnte nicht geöffnet werden: warte, bis die Antwort fertig ist, und versuche es dann erneut.",
  },
  "ja-JP": {
    connectInVsCode: "先に VS Code で Trainer を開いて接続してください。",
    openedSettingsInVsCode: "モデルとワークスペースを管理するため VS Code で Trainer 設定を開きました。",
    notConnected: "VS Code に接続されていません。先に VS Code で Trainer を開いてください。",
    unsupportedTrainingInBrowser:
      "この練習ステップは VS Code で完了・検証する必要があります（保存されていません）。VS Code に戻って続けてください。",
    unsupportedActionInBrowser:
      "この操作は VS Code でのみ利用できます。VS Code で Trainer を開いて続けてください。",
    branchUnavailable:
      "この脇線を開けませんでした。回答が終わってからもう一度お試しください。",
  },
  "ko-KR": {
    connectInVsCode: "먼저 VS Code에서 Trainer를 열어 연결을 완료하세요.",
    openedSettingsInVsCode: "모델 및 작업 공간 연결을 관리하기 위해 VS Code에서 Trainer 설정을 열었습니다.",
    notConnected: "VS Code에 연결되지 않았습니다. 먼저 VS Code에서 Trainer를 여세요.",
    unsupportedTrainingInBrowser:
      "이 연습 단계는 VS Code에서 완료하고 검증해야 하며 저장되지 않았습니다. VS Code에서 계속하세요.",
    unsupportedActionInBrowser:
      "이 작업은 VS Code에서만 사용할 수 있습니다. VS Code에서 Trainer를 열어 계속하세요.",
    branchUnavailable:
      "이 가지 대화를 열지 못했습니다. 답변이 끝난 뒤 다시 시도하세요.",
  },
  "pt-BR": {
    connectInVsCode: "Abra primeiro o Trainer no VS Code para conectar este espaço de trabalho.",
    openedSettingsInVsCode: "Configurações do Trainer abertas no VS Code para gerenciar o modelo e o espaço de trabalho.",
    notConnected: "Não conectado ao VS Code. Abra primeiro o Trainer no VS Code.",
    unsupportedTrainingInBrowser:
      "Esta etapa prática precisa ser concluída e verificada no VS Code; nada foi salvo. Continue no VS Code.",
    unsupportedActionInBrowser:
      "Esta ação está disponível apenas no VS Code. Abra o Trainer no VS Code para continuar.",
    branchUnavailable:
      "Não foi possível abrir o ramo: aguarde o fim da resposta e tente de novo.",
  },
};

function resolveCurrentLanguage(persisted: PersistedWorkbenchState | undefined): ComposerLanguage {
  if (persisted?.composerLanguage) {
    return persisted.composerLanguage;
  }
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")) {
    return "zh-CN";
  }
  return "en-US";
}

function normalizeSidePanelNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function normalizeSidePanelLatestTokenUsage(value: unknown): LatestTokenUsage | undefined {
  const rec = asRecord(value);
  if (!rec) return undefined;
  const promptTokens = normalizeSidePanelNumber(rec.promptTokens ?? rec.prompt_tokens);
  const completionTokens = normalizeSidePanelNumber(rec.completionTokens ?? rec.completion_tokens);
  const cachedTokens = normalizeSidePanelNumber(rec.cachedTokens ?? rec.cached_tokens) ?? 0;
  const totalTokens =
    normalizeSidePanelNumber(rec.totalTokens ?? rec.total_tokens) ??
    ((promptTokens ?? 0) + (completionTokens ?? 0));
  if (promptTokens === undefined && completionTokens === undefined && totalTokens <= 0) {
    return undefined;
  }
  const model = typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : undefined;
  const updatedAtRaw = rec.updatedAt ?? rec.updated_at;
  const updatedAt =
    typeof updatedAtRaw === "string" && updatedAtRaw.trim() ? updatedAtRaw.trim() : undefined;
  return {
    promptTokens: Math.max(0, Math.floor(promptTokens ?? 0)),
    completionTokens: Math.max(0, Math.floor(completionTokens ?? 0)),
    cachedTokens: Math.max(0, Math.floor(cachedTokens)),
    totalTokens: Math.max(0, Math.floor(totalTokens)),
    ...(model ? { model } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function normalizeSidePanelTurnMemoryUpdates(value: unknown): TurnMemoryUpdate[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const items: TurnMemoryUpdate[] = [];
  for (const entry of value) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const content = typeof rec.content === "string" ? rec.content.trim() : "";
    if (!id || !content) continue;
    items.push({
      id,
      kind: typeof rec.kind === "string" && rec.kind.trim() ? rec.kind.trim() : "preference",
      content,
      action: rec.action === "updated" ? "updated" : "added",
    });
  }
  return items.length > 0 ? items : undefined;
}

function attachLatestTokenUsage(
  target: BootstrapData,
  usage: LatestTokenUsage | undefined,
): BootstrapData {
  if (!usage) {
    return target;
  }
  return {
    ...target,
    ...( { latestTokenUsage: usage } as Record<string, unknown> ),
  } as BootstrapData;
}

interface ChromeSidePanelPlatformAdapter {
  storageGet?: (defaults: Record<string, unknown>) => Promise<Record<string, unknown>>;
  storageSet?: (items: Record<string, unknown>) => Promise<void>;
  sendRuntimeMessage?: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  queryActiveTab?: () => Promise<ChromeTabLike | undefined>;
  fetchFn?: typeof fetch;
}

interface CreateChromeSidePanelTransportOptions {
  initialPersistedState?: PersistedWorkbenchState;
  platform?: ChromeSidePanelPlatformAdapter;
  enableEventStream?: boolean;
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
  const listeners = new Set<(message: unknown) => void>();

  let syncGeneration = 1;
  let syncRevision = 0;
  let activeSessionId = "";
  let activeWorkspaceId = "browser-workspace";
  let currentAuth: BrowserPairedAuth | null = null;
  let activeTabMeta: { id?: number; url: string; title: string } | null = null;
  let latestBootstrap: BootstrapData | undefined;
  let activeStreamAbort: AbortController | null = null;
  let activeStreamId = "";
  let eventStreamAbort: AbortController | null = null;
  let eventStreamKey = "";
  let eventStreamRefreshPending = false;
  const shouldConnectEventStream =
    options.enableEventStream === true ||
    (options.enableEventStream !== false && !platform?.fetchFn);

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
    for (const listener of listeners) {
      listener(message);
    }
  };

  const readPassiveActiveTab = async (): Promise<{ id?: number; url: string; title: string } | null> => {
    try {
      const tab = platform?.queryActiveTab
        ? await platform.queryActiveTab()
        : (await getChromeApi()?.tabs?.query?.({ active: true, currentWindow: true }))?.[0];
      if (!tab || !isHttpUrl(tab.url)) {
        activeTabMeta = null;
        return null;
      }
      activeTabMeta = {
        id: typeof tab.id === "number" ? tab.id : undefined,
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
    if (!tab) {
      return undefined;
    }
    if (typeof tab.id !== "number") {
      return { url: tab.url, title: tab.title };
    }
    const extracted = await sendToRuntime({
      type: "trainer:extract-tab-context",
      tabId: tab.id,
      url: tab.url,
    });
    const pageContext =
      extracted.pageContext && typeof extracted.pageContext === "object"
        ? (extracted.pageContext as Record<string, unknown>)
        : undefined;
    const resolvedUrl =
      typeof pageContext?.url === "string" && isHttpUrl(pageContext.url)
        ? pageContext.url
        : tab.url;
    const resolvedTitle =
      typeof pageContext?.title === "string" && pageContext.title.trim()
        ? pageContext.title.trim()
        : tab.title;
    const selection =
      typeof pageContext?.selection === "string" && pageContext.selection.trim()
        ? pageContext.selection.trim()
        : undefined;
    return {
      url: resolvedUrl,
      title: resolvedTitle,
      ...(selection ? { selection } : {}),
    };
  };

  let stagedSelection: { selection: string; url?: string; title?: string } | null = null;

  const emitPageContext = (): void => {
    emitHostMessage({
      type: "ui/pageContext",
      payload: {
        ...(stagedSelection ? { selection: stagedSelection.selection } : {}),
        ...(activeTabMeta ? { title: activeTabMeta.title, url: activeTabMeta.url } : {}),
      },
    });
  };

  const takeStagedSelection = async (): Promise<void> => {
    try {
      const taken = (await sendToRuntime({ type: "trainer:take-pending-question" })) as
        | { question?: { selection?: unknown; url?: unknown; title?: unknown } }
        | undefined;
      const question = taken?.question;
      if (question && typeof question.selection === "string" && question.selection.trim()) {
        stagedSelection = {
          selection: question.selection.trim(),
          ...(typeof question.url === "string" ? { url: question.url } : {}),
          ...(typeof question.title === "string" ? { title: question.title } : {}),
        };
      }
    } catch {
      // Without a runtime the panel reads the page on demand.
    }
  };

  const sidePanelStatus: SidePanelProjectsPayload = {
    connection: "offline",
    workspaceId: "",
    workspaceName: "",
    pinnedWorkspaceId: "",
  };
  let sidePanelProjects: SidePanelProject[] | undefined;
  let pinnedWorkspaceName = "";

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

  const loadPairedAuth = async (allowAutoPair = true): Promise<{
    auth: BrowserPairedAuth | null;
    needsPairing: boolean;
    pinnedWorkspaceId: string;
  }> => {
    const readStored = async (): Promise<{ auth: BrowserPairedAuth | null; pinnedWorkspaceId: string }> => {
      const stored = await getFromStorage({
        [AUTH_KEYS.baseUrl]: "",
        [AUTH_KEYS.credential]: "",
        [AUTH_KEYS.workspaceId]: "",
        [AUTH_KEYS.workspaceName]: "",
        [AUTH_KEYS.pinnedWorkspaceId]: "",
        [AUTH_KEYS.pinnedWorkspaceName]: "",
      });
      const pinnedWorkspaceId = String(stored[AUTH_KEYS.pinnedWorkspaceId] ?? "").trim();
      pinnedWorkspaceName = String(stored[AUTH_KEYS.pinnedWorkspaceName] ?? "").trim();
      const baseUrl = String(stored[AUTH_KEYS.baseUrl] ?? "").trim().replace(/\/+$/, "");
      const credential = String(stored[AUTH_KEYS.credential] ?? "").trim();
      if (!baseUrl || !credential) {
        return { auth: null, pinnedWorkspaceId };
      }
      const workspaceId = String(stored[AUTH_KEYS.workspaceId] ?? "").trim() || "browser-workspace";
      if (pinnedWorkspaceId && workspaceId !== pinnedWorkspaceId) {
        return { auth: null, pinnedWorkspaceId };
      }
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
    if (auth) {
      const stateInfo = await sendToRuntime({ type: "trainer:state" });
      if (typeof stateInfo.workspaceName === "string" && stateInfo.workspaceName.trim()) {
        auth.workspaceName = stateInfo.workspaceName.trim();
      }
    }
    currentAuth = auth;
    return { auth, needsPairing, pinnedWorkspaceId };
  };

  const loadStoredSessionId = async (workspaceId = activeWorkspaceId): Promise<string> => {
    const key = sessionStorageKey(workspaceId);
    const stored = await getFromStorage({ [key]: "" });
    return String(stored[key] ?? "").trim();
  };

  const saveStoredSessionId = async (
    sessionId: string,
    workspaceId = activeWorkspaceId,
  ): Promise<void> => {
    activeSessionId = sessionId;
    await setInStorage({ [sessionStorageKey(workspaceId)]: sessionId });
  };

  const stopWorkspaceEventStream = (): void => {
    eventStreamAbort?.abort();
    eventStreamAbort = null;
    eventStreamKey = "";
    eventStreamRefreshPending = false;
  };

  const emitOfflineBootstrap = async (needsPairing: boolean, pinnedWorkspaceId = ""): Promise<void> => {
    const tab = await readPassiveActiveTab();
    const payload = mapSidecarSnapshotToBootstrapData(
      {},
      {
        workspaceId: pinnedWorkspaceId || activeWorkspaceId,
        workspaceName: (pinnedWorkspaceId && pinnedProjectName(pinnedWorkspaceId)) || currentAuth?.workspaceName || "Trainer",
        paired: false,
        needsPairing,
        activeTab: tab,
      },
    );
    latestBootstrap = payload;
    emitHostMessage({
      type: "bootstrap",
      sync: nextSyncEnvelope(activeWorkspaceId, activeSessionId || "offline"),
      payload,
    });
    emitSidePanelProjects({
      connection: needsPairing ? "needs-pairing" : "offline",
      workspaceId: pinnedWorkspaceId || activeWorkspaceId,
      workspaceName: pinnedWorkspaceId ? pinnedProjectName(pinnedWorkspaceId) : "",
      pinnedWorkspaceId,
    });
  };

  let followInFlight = false;
  const followFocusedProject = async (): Promise<void> => {
    if (followInFlight || activeStreamAbort) {
      return;
    }
    followInFlight = true;
    try {
      const followed = await sendToRuntime({ type: "trainer:follow-focus" });
      if (followed.changed !== true) {
        return;
      }
      if (!getChromeApi()?.storage?.onChanged) {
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
    const authHeader = { Authorization: `Bearer ${auth.credential}` };
    const [profileRes, memoryRes, identityRes, capabilityRes] = await Promise.allSettled([
      doFetch(`${auth.baseUrl}/browser/chat/user/profile`, { headers: authHeader, cache: "no-store" }),
      doFetch(`${auth.baseUrl}/browser/chat/user/memory`, { headers: authHeader, cache: "no-store" }),
      doFetch(`${auth.baseUrl}/browser/chat/user/identity-files?include_content=true`, {
        headers: authHeader,
        cache: "no-store",
      }),
      doFetch(`${auth.baseUrl}/browser/chat/user/capability`, { headers: authHeader, cache: "no-store" }),
    ]);

    const readJson = async (settled: PromiseSettledResult<Response>): Promise<unknown> => {
      if (settled.status !== "fulfilled" || !settled.value.ok) {
        return undefined;
      }
      return settled.value.json().catch(() => undefined);
    };

    const [profileJson, memoryJson, identityJson, capabilityJson] = await Promise.all([
      readJson(profileRes),
      readJson(memoryRes),
      readJson(identityRes),
      readJson(capabilityRes),
    ]);

    const profileRecord = asRecord(profileJson);
    const memoryRecord = asRecord(memoryJson);
    const capabilityRecord = asRecord(capabilityJson);

    const globalUserProfile =
      normalizeGlobalUserProfile(profileRecord?.profile ?? profileRecord) ??
      base.memory.globalUserProfile ??
      base.globalUserProfile;
    const personalMemoryItems =
      normalizePersonalMemoryItems(memoryRecord?.items) ?? base.memory.personalMemoryItems;
    const identityFiles =
      normalizeIdentityFilesSnapshot(identityJson) ?? base.memory.identityFiles;
    const capabilityOverview = normalizeCrossDomainCapabilityOverview(capabilityRecord);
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

    const mergedProfile = mergeCanonicalUserProfile({
      snapshotProfile: base.profile,
      globalUserProfile,
      projectOverride: base.memory.projectProfileOverride,
      memoryWorkspace: base.memory.workspace,
      fallback: base.profile,
    });

    return {
      profile: mergedProfile,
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

  const fetchBootstrapSnapshot = async (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; follow?: boolean },
  ): Promise<BootstrapData | undefined> => {
    const snapshot = await loadBootstrapSnapshot(requestedSessionId, optionsOverride);
    if (optionsOverride?.follow !== false) {
      void followFocusedProject();
    }
    return snapshot;
  };

  const loadBootstrapSnapshot = async (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean },
  ): Promise<BootstrapData | undefined> => {
    const { auth, needsPairing, pinnedWorkspaceId } = await loadPairedAuth(true);
    if (!auth) {
      await emitOfflineBootstrap(needsPairing, pinnedWorkspaceId);
      return undefined;
    }

    const workspaceChanged = Boolean(auth.workspaceId && auth.workspaceId !== activeWorkspaceId);
    const switchedBetweenRealWorkspaces =
      workspaceChanged &&
      activeWorkspaceId !== "" &&
      activeWorkspaceId !== "browser-workspace";
    if (workspaceChanged) {
      syncGeneration += 1;
      syncRevision = 0;
      activeWorkspaceId = auth.workspaceId;
      activeSessionId = "";
      stopWorkspaceEventStream();
      const nextStateKey = webviewStateStorageKey(auth.workspaceId);
      const storedWsState = await getFromStorage({ [nextStateKey]: null });
      const rawWsState = storedWsState[nextStateKey];
      if (rawWsState && typeof rawWsState === "object") {
        persistedState = rawWsState as PersistedWorkbenchState;
      } else if (switchedBetweenRealWorkspaces) {
        persistedState = undefined;
      }
    }

    const tab = await readPassiveActiveTab();
    const targetSession = optionsOverride?.createNewSession
      ? ""
      : workspaceChanged
        ? await loadStoredSessionId(auth.workspaceId)
        : (requestedSessionId ?? activeSessionId) || (await loadStoredSessionId(auth.workspaceId));

    try {
      let response: Response;
      if (optionsOverride?.createNewSession) {
        response = await doFetch(`${auth.baseUrl}/browser/chat/session/new`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${auth.credential}`,
          },
          body: JSON.stringify({}),
          cache: "no-store",
        });
      } else {
        const params = new URLSearchParams();
        if (targetSession) {
          params.set("session_id", targetSession);
        }
        const query = params.toString();
        response = await doFetch(
          `${auth.baseUrl}/browser/chat/bootstrap${query ? `?${query}` : ""}`,
          {
            headers: { Authorization: `Bearer ${auth.credential}` },
            cache: "no-store",
          },
        );
      }

      if (response.status === 401) {
        const retryAuth = await sendToRuntime({ type: "trainer:auto-pair" });
        const refreshed = await loadPairedAuth(false);
        if (!refreshed.auth) {
          await emitOfflineBootstrap(retryAuth.needsPairing === true, refreshed.pinnedWorkspaceId);
          return undefined;
        }
        return loadBootstrapSnapshot(targetSession, optionsOverride);
      }

      if (!response.ok) {
        await emitOfflineBootstrap(false, pinnedWorkspaceId);
        return undefined;
      }

      const snapshot = (await response.json()) as Record<string, unknown>;
      const resolvedSession = String(
        snapshot.session_id ?? snapshot.sessionId ?? targetSession ?? "",
      ).trim();
      if (resolvedSession) {
        await saveStoredSessionId(resolvedSession);
      }
      const workspaceProvider =
        snapshot.workspace_provider && typeof snapshot.workspace_provider === "object"
          ? (snapshot.workspace_provider as RedactedWorkspaceProviderSummary)
          : undefined;

      await takeStagedSelection();
      const basePayload = mapSidecarSnapshotToBootstrapData(snapshot, {
        workspaceId: auth.workspaceId,
        workspaceName: auth.workspaceName,
        paired: true,
        activeTab: stagedSelection && tab ? { ...tab, selection: stagedSelection.selection } : tab,
        workspaceProvider,
      });
      const userOverlay = await hydrateHumanCentricUserData(auth, basePayload).catch(
        (): Partial<BootstrapData> => ({}),
      );
      const snapshotTokenUsage = normalizeSidePanelLatestTokenUsage(
        snapshot.latest_token_usage ?? snapshot.latestTokenUsage,
      );
      const workspaceProviderRecord = asRecord(snapshot.workspace_provider);
      const workspaceThinkingConfig =
        workspaceProviderRecord?.thinkingConfig ?? workspaceProviderRecord?.thinking_config;
      const mergedProviderConfig =
        workspaceThinkingConfig && typeof workspaceThinkingConfig === "object" && !basePayload.providerConfig.thinkingConfig
          ? {
              ...basePayload.providerConfig,
              thinkingConfig: workspaceThinkingConfig as BootstrapData["providerConfig"]["thinkingConfig"],
            }
          : basePayload.providerConfig;
      const payload: BootstrapData = attachLatestTokenUsage(
        {
          ...basePayload,
          ...userOverlay,
          providerConfig: mergedProviderConfig,
          memory: userOverlay.memory ?? basePayload.memory,
        },
        snapshotTokenUsage,
      );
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
      emitPageContext();
      ensureWorkspaceEventStream(auth);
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
    if (!shouldConnectEventStream || listeners.size === 0 || !auth.baseUrl || !auth.credential) {
      return;
    }
    const streamKey = `${auth.baseUrl}|${auth.workspaceId}|${auth.credential}`;
    if (eventStreamAbort && eventStreamKey === streamKey) {
      return;
    }
    stopWorkspaceEventStream();
    const controller = new AbortController();
    eventStreamAbort = controller;
    eventStreamKey = streamKey;
    void (async () => {
      try {
        const response = await doFetch(`${auth.baseUrl}/browser/chat/events/stream`, {
          headers: {
            Authorization: `Bearer ${auth.credential}`,
            Accept: "text/event-stream",
          },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response?.ok || !response.body || typeof response.body.getReader !== "function") {
          return;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!controller.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          let boundaryIndex = buffer.indexOf("\n\n");
          while (boundaryIndex >= 0) {
            const frameText = buffer.slice(0, boundaryIndex);
            buffer = buffer.slice(boundaryIndex + 2);
            if (frameText.includes("event: workspace_event") && !eventStreamRefreshPending) {
              eventStreamRefreshPending = true;
              queueMicrotask(() => {
                eventStreamRefreshPending = false;
                if (!controller.signal.aborted) {
                  void fetchBootstrapSnapshot(activeSessionId || undefined);
                }
              });
            }
            boundaryIndex = buffer.indexOf("\n\n");
          }
        }
      } catch {
        // Offline or aborted streams stay silent.
      } finally {
        if (eventStreamAbort === controller) {
          eventStreamAbort = null;
          eventStreamKey = "";
        }
      }
    })();
  };

  const forkBrowserSession = async (
    auth: BrowserPairedAuth,
    branchFrom: { anchorMessageId?: string },
  ): Promise<boolean> => {
    const parentSessionId = activeSessionId;
    if (!parentSessionId) {
      return false;
    }
    try {
      const response = await doFetch(`${auth.baseUrl}/browser/chat/session/fork`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.credential}`,
        },
        body: JSON.stringify({
          session_id: parentSessionId,
          ...(branchFrom.anchorMessageId ? { anchor_message_id: branchFrom.anchorMessageId } : {}),
        }),
        cache: "no-store",
      });
      if (!response.ok) {
        return false;
      }
      const forked = (await response.json()) as { session_id?: unknown };
      const branchSessionId = String(forked?.session_id ?? "").trim();
      if (!branchSessionId) {
        return false;
      }
      await fetchBootstrapSnapshot(branchSessionId, { follow: false });
      await saveStoredSessionId(branchSessionId);
      emitHostMessage({
        type: "ui/sessionForked",
        payload: {
          sessionId: branchSessionId,
          parentSessionId,
          ...(branchFrom.anchorMessageId ? { anchorMessageId: branchFrom.anchorMessageId } : {}),
        },
      });
      return true;
    } catch {
      return false;
    }
  };

  const handleStreamingSend = async (
    request: StreamMessageRequest | SessionMessageRequest,
  ): Promise<void> => {
    const language = resolveCurrentLanguage(persistedState);
    const { auth } = await loadPairedAuth(true);
    if (!auth) {
      emitHostMessage({
        type: "operation/status",
        payload: {
          tone: "error",
          message: (SIDEPANEL_BRIDGE_COPY[language] ?? SIDEPANEL_BRIDGE_COPY["en-US"]).connectInVsCode,
        },
      });
      return;
    }

    if (request.branchFrom) {
      const branched = await forkBrowserSession(auth, request.branchFrom);
      if (!branched) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().branchUnavailable },
        });
        return;
      }
    }

    const messageId = `browser-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    activeStreamId = messageId;
    activeStreamAbort?.abort();
    const abortController = new AbortController();
    activeStreamAbort = abortController;

    emitHostMessage({
      type: "stream/start",
      payload: { messageId },
    });

    const carried = request.pageContext?.selection?.trim()
      ? { selection: request.pageContext.selection.trim(), url: request.pageContext.url, title: request.pageContext.title }
      : stagedSelection;
    const pageContext = carried
      ? {
          url: carried.url ?? activeTabMeta?.url,
          title: carried.title ?? activeTabMeta?.title,
          selection: carried.selection,
        }
      : request.includeCurrentFile !== false
        ? await extractTabContextOnDemand()
        : undefined;
    if (carried) {
      stagedSelection = null;
      emitPageContext();
    }

    const resourceIds = Array.isArray(request.resourceIds)
      ? request.resourceIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    const resourceComposerIntent =
      request.resourceComposerIntent && typeof request.resourceComposerIntent === "object"
        ? {
            mode: request.resourceComposerIntent.mode,
            ...(Array.isArray(request.resourceComposerIntent.resourceIds) &&
            request.resourceComposerIntent.resourceIds.length > 0
              ? { resource_ids: request.resourceComposerIntent.resourceIds }
              : {}),
          }
        : undefined;
    const answerMode =
      request.answerMode === "coach-first"
        ? "guided"
        : request.answerMode === "balanced" || request.answerMode === "direct"
          ? request.answerMode
          : undefined;
    const extraFields = request as unknown as Record<string, unknown>;
    const attachments = Array.isArray(request.attachments)
      ? request.attachments
          .filter((item) => item && item.kind === "image" && item.dataBase64)
          .slice(0, 4)
          .map((item) => ({
            id: item.id,
            kind: "image",
            mime_type: item.mimeType,
            data_base64: item.dataBase64,
            ...(item.name ? { name: item.name } : {}),
          }))
      : [];

    const body: Record<string, unknown> = {
      ...(activeSessionId ? { session_id: activeSessionId } : {}),
      message: request.text,
      stream_id: messageId,
      request_id: request.requestId ?? messageId,
      ...(request.responseLanguage ? { response_language: request.responseLanguage } : {}),
      ...(pageContext ? { page_context: pageContext } : {}),
      ...(resourceIds.length > 0 ? { resource_ids: resourceIds } : {}),
      ...(resourceComposerIntent ? { resource_composer_intent: resourceComposerIntent } : {}),
      ...(answerMode ? { answer_mode: answerMode } : {}),
      ...(extraFields.goalMode === true
        ? {
            goal_mode: true,
            ...(typeof extraFields.goalText === "string" && extraFields.goalText.trim()
              ? { goal_text: extraFields.goalText.trim() }
              : {}),
          }
        : {}),
      ...(extraFields.closedBookAssessment === true ? { closed_book_assessment: true } : {}),
      ...(extraFields.assessmentRevealedAnswer === true ? { assessment_revealed_answer: true } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    };

    try {
      const response = await doFetch(`${auth.baseUrl}/browser/chat/message/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          Authorization: `Bearer ${auth.credential}`,
        },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: abortController.signal,
      });

      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || `HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let settledInlineSnapshot = false;
      let sawTerminalFrame = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          let eventName = "message";
          let dataText = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataText += line.slice(5).trim();
            }
          }
          if (!dataText) continue;
          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(dataText) as Record<string, unknown>;
          } catch {
            continue;
          }

          const frameType = typeof parsed.type === "string" ? parsed.type : eventName;
          if (frameType === "reasoning_delta") {
            const delta =
              typeof parsed.delta === "string"
                ? parsed.delta
                : typeof parsed.chunk === "string"
                  ? parsed.chunk
                  : typeof parsed.text === "string"
                    ? parsed.text
                    : "";
            const durationMs = normalizeSidePanelNumber(parsed.duration_ms ?? parsed.durationMs);
            if (delta) {
              emitHostMessage({
                type: "stream/reasoning",
                payload: {
                  messageId,
                  delta,
                  ...(durationMs !== undefined ? { durationMs } : {}),
                },
              });
            }
          } else if (typeof parsed.chunk === "string" && parsed.chunk.length > 0) {
            emitHostMessage({
              type: "stream/chunk",
              payload: { messageId, chunk: parsed.chunk },
            });
          } else if (frameType === "stage") {
            emitHostMessage({
              type: "stream/stage",
              payload: {
                messageId,
                kind: parsed.kind as
                  | "think"
                  | "reason"
                  | "retrieve"
                  | "download"
                  | "organize"
                  | "cards"
                  | "finalize"
                  | undefined,
                toolName: typeof parsed.tool_name === "string" ? parsed.tool_name : undefined,
              },
            });
          } else if (frameType === "status" && parsed.phase === "agent_loop") {
            emitHostMessage({
              type: "stream/stage",
              payload: { messageId, agentic: true },
            });
          } else if (frameType === "tool_call") {
            emitHostMessage({
              type: "stream/tool_call",
              payload: {
                messageId,
                id: String(parsed.id ?? `tool-${Date.now()}`),
                name: String(parsed.name ?? "tool"),
                arguments: parsed.arguments,
                step: typeof parsed.step === "number" ? parsed.step : undefined,
              },
            });
          } else if (frameType === "tool_result") {
            emitHostMessage({
              type: "stream/tool_result",
              payload: {
                messageId,
                id: String(parsed.id ?? `tool-${Date.now()}`),
                name: String(parsed.name ?? "tool"),
                ok: parsed.ok !== false,
                result: parsed.result,
                step: typeof parsed.step === "number" ? parsed.step : undefined,
              },
            });
          } else if (frameType === "step") {
            emitHostMessage({
              type: "stream/step",
              payload: {
                messageId,
                index: typeof parsed.index === "number" ? parsed.index : 0,
                stop_reason:
                  typeof parsed.stop_reason === "string" || parsed.stop_reason === null
                    ? parsed.stop_reason
                    : undefined,
              },
            });
          } else if (frameType === "error") {
            sawTerminalFrame = true;
            emitHostMessage({
              type: "stream/error",
              payload: {
                messageId,
                error: String(parsed.message ?? parsed.detail ?? "Stream failed."),
                retryable: typeof parsed.retryable === "boolean" ? parsed.retryable : true,
              },
            });
          } else if (frameType === "complete" || parsed.response) {
            sawTerminalFrame = true;
            const responseObj =
              parsed.response && typeof parsed.response === "object"
                ? (parsed.response as Record<string, unknown>)
                : undefined;
            const inlineSnapshot =
              responseObj?.snapshot && typeof responseObj.snapshot === "object"
                ? (responseObj.snapshot as Record<string, unknown>)
                : undefined;
            const latestTokenUsage = normalizeSidePanelLatestTokenUsage(
              parsed.latest_token_usage ??
                parsed.latestTokenUsage ??
                responseObj?.latest_token_usage ??
                responseObj?.latestTokenUsage ??
                inlineSnapshot?.latest_token_usage ??
                inlineSnapshot?.latestTokenUsage,
            );
            const memoryUpdates = normalizeSidePanelTurnMemoryUpdates(
              parsed.memory_updates ??
                parsed.memoryUpdates ??
                responseObj?.memory_updates ??
                responseObj?.memoryUpdates,
            );
            const reasoningDurationMs = normalizeSidePanelNumber(
              parsed.reasoning_duration_ms ??
                parsed.reasoningDurationMs ??
                responseObj?.reasoning_duration_ms ??
                responseObj?.reasoningDurationMs,
            );
            if (inlineSnapshot) {
              const tab = await readPassiveActiveTab();
              const baseMapped = mapSidecarSnapshotToBootstrapData(inlineSnapshot, {
                workspaceId: auth.workspaceId,
                workspaceName: auth.workspaceName,
                paired: true,
                activeTab: tab,
                workspaceProvider: latestBootstrap?.providerConfig
                  ? {
                      configured: latestBootstrap.providerConfig.configured,
                      name: latestBootstrap.providerConfig.name,
                      model: latestBootstrap.providerConfig.model,
                      protocol: latestBootstrap.providerConfig.protocol,
                      apiKeyConfigured: latestBootstrap.providerConfig.apiKeyConfigured,
                      capabilities: latestBootstrap.providerConfig
                        .capabilities as unknown as Record<string, unknown>,
                    }
                  : undefined,
              });
              const mapped = attachLatestTokenUsage(
                latestBootstrap?.providerConfig?.thinkingConfig && !baseMapped.providerConfig.thinkingConfig
                  ? {
                      ...baseMapped,
                      providerConfig: {
                        ...baseMapped.providerConfig,
                        thinkingConfig: latestBootstrap.providerConfig.thinkingConfig,
                      },
                    }
                  : baseMapped,
                latestTokenUsage,
              );
              latestBootstrap = mapped;
              settledInlineSnapshot = true;
              emitHostMessage({
                type: "state/patch",
                sync: nextSyncEnvelope(auth.workspaceId, activeSessionId || "default"),
                payload: mapped,
              });
            } else if (latestTokenUsage) {
              emitHostMessage({
                type: "state/patch",
                sync: nextSyncEnvelope(auth.workspaceId, activeSessionId || "default"),
                payload: { latestTokenUsage } as unknown as Partial<BootstrapData>,
              });
            }
            emitHostMessage({
              type: "stream/complete",
              payload: {
                messageId,
                tokens: typeof parsed.tokens === "number" ? parsed.tokens : 0,
                stopReason:
                  typeof parsed.stop_reason === "string"
                    ? parsed.stop_reason
                    : "completed",
                ...(latestTokenUsage ? { latestTokenUsage } : {}),
                ...(memoryUpdates ? { memoryUpdates } : {}),
                ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
              },
            });
          }
        }
      }

      if (!settledInlineSnapshot) {
        await fetchBootstrapSnapshot(activeSessionId);
      }
      if (!sawTerminalFrame) {
        emitHostMessage({
          type: "stream/complete",
          payload: { messageId, tokens: 0, stopReason: "completed" },
        });
      }
    } catch (error) {
      if (abortController.signal.aborted) {
        return;
      }
      emitHostMessage({
        type: "stream/error",
        payload: {
          messageId,
          error: error instanceof Error ? error.message : String(error),
          retryable: true,
        },
      });
    } finally {
      if (activeStreamAbort === abortController) {
        activeStreamAbort = null;
        activeStreamId = "";
      }
    }
  };

  const handleCancelStream = async (messageId?: string): Promise<void> => {
    const streamToCancel = messageId || activeStreamId;
    activeStreamAbort?.abort();
    activeStreamAbort = null;
    activeStreamId = "";
    emitHostMessage({
      type: "stream/cancelled",
      payload: { ...(streamToCancel ? { messageId: streamToCancel } : {}) },
    });
    if (currentAuth && streamToCancel) {
      await doFetch(`${currentAuth.baseUrl}/browser/chat/cancel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentAuth.credential}`,
        },
        body: JSON.stringify({
          ...(activeSessionId ? { session_id: activeSessionId } : {}),
          stream_id: streamToCancel,
        }),
      }).catch(() => undefined);
    }
  };

  const handleSteerStream = async (text: string): Promise<void> => {
    const streamId = activeStreamId;
    const queued =
      !currentAuth || !streamId
        ? undefined
        : await doFetch(`${currentAuth.baseUrl}/browser/chat/steer`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${currentAuth.credential}`,
            },
            body: JSON.stringify({
              ...(activeSessionId ? { session_id: activeSessionId } : {}),
              stream_id: streamId,
              message: text,
            }),
          })
            .then(
              (response) =>
                (response.ok ? response.json() : undefined) as Promise<
                  { queued?: unknown; reason?: unknown } | undefined
                >,
            )
            .catch(() => undefined);
    if (queued?.queued === true) {
      return;
    }
    if (activeStreamAbort) {
      const reason = typeof queued?.reason === "string" ? queued.reason : undefined;
      emitHostMessage({ type: "stream/steerRejected", payload: { text, ...(reason ? { reason } : {}) } });
      return;
    }
    await handleStreamingSend({ text, responseLanguage: resolveCurrentLanguage(persistedState) });
  };

  const openInVsCode = async (targetPath = "coach"): Promise<void> => {
    await sendToRuntime({
      type: "trainer:open",
      url: `${HOST_DEEP_LINK_BASE}${targetPath.replace(/^\/+/, "")}`,
    });
  };

  const activeBridgeCopy = (): SidePanelBridgeCopy => {
    const language = resolveCurrentLanguage(persistedState);
    return SIDEPANEL_BRIDGE_COPY[language] ?? SIDEPANEL_BRIDGE_COPY["en-US"];
  };

  const handleTrainingCommand = async (
    commandId: string,
    rawPayload: Record<string, unknown>,
  ): Promise<void> => {
    const requestId =
      trainingPersistenceRequestId(rawPayload) ?? `training-${Date.now()}`;
    if (!currentAuth) {
      emitHostMessage({
        type: "training/persistenceAck",
        payload: {
          requestId,
          commandId,
          ok: false,
          message: activeBridgeCopy().notConnected,
        },
      });
      return;
    }

    let lanePath = "";
    let body: Record<string, unknown> = {};
    if (commandId === trainerCommands.trainingAttemptStart) {
      lanePath = "/training/attempt/start";
      body = {
        card_id: rawPayload.cardId ?? rawPayload.card_id,
        ...(activeSessionId ? { session_id: activeSessionId } : {}),
      };
    } else if (commandId === trainerCommands.trainingFlashcardAnswer) {
      lanePath = "/training/flashcard/answer";
      body = {
        card_id: rawPayload.cardId ?? rawPayload.card_id,
        learner_answer: rawPayload.learnerAnswer ?? rawPayload.answer ?? "",
        ...(typeof rawPayload.selectedOptionIndex === "number"
          ? { selected_option_index: rawPayload.selectedOptionIndex }
          : {}),
        ...(Array.isArray(rawPayload.selectedOptionIndices)
          ? { selected_option_indices: rawPayload.selectedOptionIndices }
          : {}),
        ...(Array.isArray(rawPayload.fillBlankAnswers)
          ? { fill_blank_answers: rawPayload.fillBlankAnswers }
          : {}),
        ...(Array.isArray(rawPayload.sortOrder)
          ? { sort_order: rawPayload.sortOrder }
          : {}),
        ...(typeof rawPayload.assistanceLevel === "string"
          ? { assistance_level: rawPayload.assistanceLevel }
          : {}),
      };
    } else if (
      commandId === trainerCommands.trainingPracticeReturn ||
      commandId === trainerCommands.trainingReturn
    ) {
      lanePath = "/training/practice-return";
      body = {
        card_id: rawPayload.cardId ?? rawPayload.card_id,
        passed: rawPayload.passed !== false,
        summary: String(rawPayload.summary ?? rawPayload.note ?? ""),
        next_step: String(rawPayload.nextStep ?? ""),
        focus_area: String(rawPayload.focusArea ?? ""),
        evidence_source: "learner_return",
        ...(typeof rawPayload.assistanceLevel === "string"
          ? { assistance_level: rawPayload.assistanceLevel }
          : {}),
      };
    } else if (commandId === trainerCommands.trainingGenerateCard) {
      lanePath = "/training/generate-card";
      body = {
        ...(activeSessionId ? { session_id: activeSessionId } : {}),
        source: String(rawPayload.source ?? "coach_reply"),
        card_type: String(rawPayload.cardType ?? rawPayload.card_type ?? "flashcard"),
        ...(typeof rawPayload.submode === "string" ? { submode: rawPayload.submode } : {}),
        ...(typeof rawPayload.prompt === "string" ? { prompt: rawPayload.prompt } : {}),
        ...(typeof rawPayload.contextHint === "string"
          ? { context_hint: rawPayload.contextHint }
          : typeof rawPayload.context_hint === "string"
            ? { context_hint: rawPayload.context_hint }
            : {}),
        ...(typeof rawPayload.focusArea === "string"
          ? { focus_area: rawPayload.focusArea }
          : typeof rawPayload.focus_area === "string"
            ? { focus_area: rawPayload.focus_area }
            : {}),
        ...(typeof rawPayload.resourceId === "string"
          ? { resource_id: rawPayload.resourceId }
          : typeof rawPayload.resource_id === "string"
            ? { resource_id: rawPayload.resource_id }
            : {}),
        response_language:
          typeof rawPayload.responseLanguage === "string"
            ? rawPayload.responseLanguage
            : resolveCurrentLanguage(persistedState),
        request_id: requestId,
      };
    }

    if (!lanePath) {
      emitHostMessage({
        type: "training/persistenceAck",
        payload: {
          requestId,
          commandId,
          ok: false,
          message: activeBridgeCopy().unsupportedTrainingInBrowser,
          continueInVsCode: true,
        },
      });
      emitHostMessage({
        type: "operation/status",
        payload: {
          tone: "info",
          message: activeBridgeCopy().unsupportedTrainingInBrowser,
          openInVsCode: continueInVsCodeTarget(rawPayload),
        },
      });
      return;
    }

    try {
      const response = await doFetch(`${currentAuth.baseUrl}/browser/chat${lanePath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentAuth.credential}`,
        },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      emitHostMessage({
        type: "training/persistenceAck",
        payload: {
          requestId,
          commandId,
          ok: response.ok,
          data,
        },
      });
      if (response.ok) {
        await fetchBootstrapSnapshot(activeSessionId);
      }
    } catch (error) {
      emitHostMessage({
        type: "training/persistenceAck",
        payload: {
          requestId,
          commandId,
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  };

  const emitUnsupportedCommandStatus = (_target: string): void => {
    emitHostMessage({
      type: "operation/status",
      payload: { tone: "error", message: activeBridgeCopy().unsupportedActionInBrowser },
    });
  };

  const emitResourceOperationResult = (
    operationKind: string,
    operationId: string | undefined,
    ok: boolean,
    message: string,
  ): void => {
    if (!message && !operationId) {
      return;
    }
    emitHostMessage({
      type: "operation/status",
      payload: {
        tone: ok ? "success" : "error",
        message,
        ...(operationId
          ? {
              resourceOperation: {
                kind: operationKind as import("../../../../shared/src/protocol").TrainerResourceOperationKind,
                requestId: operationId,
              },
            }
          : {}),
      },
    });
  };

  const answerLibraryFolders = (
    operationId: string,
    ok: boolean,
    message: string,
    folders?: unknown,
  ): void => {
    if (!operationId) return;
    emitHostMessage({
      type: "library/folders",
      payload: {
        operationId,
        ok,
        message,
        ...(folders === undefined ? {} : { folders: folders as never }),
      },
    });
  };

  const handleCommandExecute = async (commandId: unknown, rawPayload: unknown): Promise<void> => {
    const payload =
      rawPayload && typeof rawPayload === "object"
        ? (rawPayload as Record<string, unknown>)
        : {};
    const language = resolveCurrentLanguage(persistedState);

    if (typeof commandId !== "string" || !commandId) {
      emitUnsupportedCommandStatus(
        typeof commandId === "string" ? commandId : `<${typeof commandId}>`,
      );
      return;
    }

    if (commandId === trainerCommands.listCoachSessions || commandId === "trainer.session.list") {
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitHostMessage({
          type: "session/list",
          payload: { ok: false, sessions: [] },
        });
        return;
      }
      const response = await doFetch(`${auth.baseUrl}/browser/chat/sessions`, {
        headers: { Authorization: `Bearer ${auth.credential}` },
        cache: "no-store",
      }).catch(() => null);
      const body = response && response.ok ? await response.json().catch(() => []) : [];
      const sessions: CoachSessionSummary[] = Array.isArray(body)
        ? body
        : Array.isArray((body as { sessions?: unknown }).sessions)
          ? ((body as { sessions: CoachSessionSummary[] }).sessions)
          : [];
      emitHostMessage({
        type: "session/list",
        payload: { ok: Boolean(response?.ok), sessions },
      });
      return;
    }

    if (commandId === trainerCommands.newCoachSession || commandId === "trainer.session.new") {
      await fetchBootstrapSnapshot("", { createNewSession: true });
      return;
    }

    if (commandId === trainerCommands.activateCoachSession || commandId === "trainer.session.select") {
      const nextSessionId = String(payload.sessionId ?? payload.session_id ?? "").trim();
      await fetchBootstrapSnapshot(nextSessionId);
      return;
    }

    if (commandId === "trainer.session.rename") {
      const targetSessionId = String(payload.sessionId ?? payload.session_id ?? activeSessionId ?? "").trim();
      const nextTitle = String(payload.title ?? payload.summary ?? "").trim();
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().notConnected },
        });
        return;
      }
      if (!targetSessionId || !nextTitle) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: "Session id and title are required." },
        });
        return;
      }
      const response = await doFetch(
        `${auth.baseUrl}/browser/chat/session/${encodeURIComponent(targetSessionId)}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${auth.credential}`,
          },
          body: JSON.stringify({ title: nextTitle, summary: nextTitle }),
        },
      ).catch(() => null);
      if (!response?.ok) {
        emitHostMessage({
          type: "operation/status",
          payload: {
            tone: "error",
            message: response ? `Rename session failed (HTTP ${response.status})` : "Rename session failed",
          },
        });
        return;
      }
      const body = (await response.json().catch(() => ({}))) as { sessions?: CoachSessionSummary[] };
      if (Array.isArray(body.sessions)) {
        emitHostMessage({
          type: "session/list",
          payload: { ok: true, sessions: body.sessions },
        });
      } else {
        await handleCommandExecute(trainerCommands.listCoachSessions, {});
      }
      return;
    }

    if (commandId === "trainer.session.delete") {
      const targetSessionId = String(payload.sessionId ?? payload.session_id ?? "").trim();
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().notConnected },
        });
        return;
      }
      if (!targetSessionId) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: "Session id is required." },
        });
        return;
      }
      const params = new URLSearchParams();
      if (activeSessionId) {
        params.set("active_session_id", activeSessionId);
      }
      const query = params.toString();
      const response = await doFetch(
        `${auth.baseUrl}/browser/chat/session/${encodeURIComponent(targetSessionId)}${query ? `?${query}` : ""}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${auth.credential}` },
        },
      ).catch(() => null);
      if (!response?.ok) {
        emitHostMessage({
          type: "operation/status",
          payload: {
            tone: "error",
            message: response ? `Delete session failed (HTTP ${response.status})` : "Delete session failed",
          },
        });
        return;
      }
      const body = (await response.json().catch(() => ({}))) as {
        active_session_id?: string | null;
        sessions?: CoachSessionSummary[];
      };
      if (Array.isArray(body.sessions)) {
        emitHostMessage({
          type: "session/list",
          payload: { ok: true, sessions: body.sessions },
        });
      } else {
        await handleCommandExecute(trainerCommands.listCoachSessions, {});
      }
      const nextActiveId =
        typeof body.active_session_id === "string" ? body.active_session_id.trim() : "";
      if (targetSessionId === activeSessionId || nextActiveId !== activeSessionId) {
        await saveStoredSessionId(nextActiveId);
        await fetchBootstrapSnapshot(nextActiveId || "", {
          createNewSession: !nextActiveId,
          follow: false,
        });
      }
      return;
    }

    if (commandId === trainerCommands.goalControl) {
      const action = String(payload.action ?? "").trim();
      if (!["start", "pause", "resume", "complete", "clear"].includes(action)) {
        emitUnsupportedCommandStatus(commandId);
        return;
      }
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().notConnected },
        });
        return;
      }
      const response = await doFetch(`${auth.baseUrl}/browser/chat/goal/action`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.credential}`,
        },
        body: JSON.stringify({
          ...(activeSessionId ? { session_id: activeSessionId } : {}),
          action,
          ...(typeof payload.title === "string" && payload.title.trim() ? { title: payload.title.trim() } : {}),
          ...(typeof payload.goalId === "string" && payload.goalId.trim() ? { goal_id: payload.goalId.trim() } : {}),
        }),
      }).catch(() => null);
      if (response?.ok) {
        await fetchBootstrapSnapshot(activeSessionId, { follow: false });
      } else {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().unsupportedActionInBrowser },
        });
      }
      return;
    }

    if (commandId === trainerCommands.searchResources) {
      const operationId = String(payload.__trainerResourceOperationId ?? payload.requestId ?? `search-${Date.now()}`);
      const query = String(payload.query ?? "").trim();
      const emitSearchStatus = (tone: "success" | "error", message: string) => {
        emitHostMessage({
          type: "operation/status",
          payload: {
            tone,
            message,
            resourceOperation: { kind: "search", requestId: operationId },
          },
        });
      };
      if (!currentAuth) {
        emitSearchStatus("error", "Not connected");
        return;
      }
      if (!query) {
        emitSearchStatus("error", "Search query is empty");
        return;
      }
      const projectOnly = payload.projectOnly === true || payload.workspaceOnly === true;
      const response = await doFetch(`${currentAuth.baseUrl}/browser/chat/resource/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentAuth.credential}`,
        },
        body: JSON.stringify({
          ...(activeSessionId ? { session_id: activeSessionId } : {}),
          workspace_only: projectOnly,
          ...(projectOnly && currentAuth.workspaceId ? { project_id: currentAuth.workspaceId } : {}),
          query,
          top_k: typeof payload.topK === "number" ? payload.topK : 10,
        }),
      }).catch(() => null);
      if (!response?.ok) {
        emitSearchStatus(
          "error",
          response ? `Resource search failed (HTTP ${response.status})` : "Resource search failed",
        );
        return;
      }
      const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const hitsRaw = Array.isArray(result.hits) ? result.hits : [];
      const resourceSearch: ResourceSearchState = {
        requestId: operationId,
        workspaceId: currentAuth.workspaceId,
        query,
        total: typeof result.total === "number" ? result.total : hitsRaw.length,
        filters: {},
        hits: hitsRaw as ResourceDetailRecord[],
      };
      emitHostMessage({
        type: "state/patch",
        sync: nextSyncEnvelope(currentAuth.workspaceId, activeSessionId || "default"),
        payload: { resourceSearch },
      });
      emitSearchStatus("success", "OK");
      return;
    }

    if (commandId === trainerCommands.uploadResource) {
      const operationId =
        typeof payload.__trainerResourceOperationId === "string"
          ? payload.__trainerResourceOperationId
          : undefined;
      const inlineUploads = Array.isArray(payload.uploads) ? payload.uploads : [];
      if (inlineUploads.length > 0) {
        const { auth } = await loadPairedAuth(true);
        if (!auth) {
          emitResourceOperationResult("upload", operationId, false, activeBridgeCopy().notConnected);
          return;
        }
        const response = await doFetch(`${auth.baseUrl}/browser/chat/resource/upload`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${auth.credential}`,
          },
          body: JSON.stringify({
            ...(activeSessionId ? { session_id: activeSessionId } : {}),
            uploads: inlineUploads,
          }),
        }).catch(() => null);
        if (response?.ok) {
          await fetchBootstrapSnapshot(activeSessionId, { follow: false });
          emitResourceOperationResult("upload", operationId, true, "Saved");
        } else {
          emitResourceOperationResult("upload", operationId, false, "Save failed");
        }
        return;
      }
      const captureOutcome = await sendToRuntime({ type: "trainer:capture-tab" });
      await fetchBootstrapSnapshot(activeSessionId);
      const ok =
        captureOutcome.status === "ok" ||
        captureOutcome.status === "duplicated" ||
        captureOutcome.status === "queued";
      emitResourceOperationResult(
        "upload",
        operationId,
        ok,
        String(captureOutcome.message ?? (ok ? "Captured" : "Capture failed")),
      );
      return;
    }

    if (commandId === trainerCommands.saveResearchBrief) {
      const operationId =
        typeof payload.__trainerResourceOperationId === "string"
          ? payload.__trainerResourceOperationId
          : undefined;
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitResourceOperationResult("save-research-brief", operationId, false, activeBridgeCopy().notConnected);
        return;
      }
      const response = await doFetch(`${auth.baseUrl}/browser/chat/resource/research-brief/draft`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.credential}`,
        },
        body: JSON.stringify({
          researchGoal: String(payload.researchGoal ?? payload.research_goal ?? ""),
          reply: String(payload.reply ?? ""),
          resourceIds: Array.isArray(payload.resourceIds) ? payload.resourceIds : [],
          responseLanguage: language,
          save: true,
        }),
      }).catch(() => null);
      if (response?.ok) {
        await fetchBootstrapSnapshot(activeSessionId, { follow: false });
        emitResourceOperationResult("save-research-brief", operationId, true, "OK");
      } else {
        emitResourceOperationResult("save-research-brief", operationId, false, "Brief save failed");
      }
      return;
    }

    if (
      commandId === trainerCommands.libraryFoldersList ||
      commandId === trainerCommands.libraryFoldersCreate ||
      commandId === trainerCommands.libraryFoldersRename ||
      commandId === trainerCommands.libraryFoldersDelete
    ) {
      const operationId = String(payload.operationId || `folders-${Date.now()}`);
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        answerLibraryFolders(operationId, false, activeBridgeCopy().notConnected);
        return;
      }
      if (commandId === trainerCommands.libraryFoldersList) {
        const res = await doFetch(`${auth.baseUrl}/browser/chat/library/groups`, {
          headers: { Authorization: `Bearer ${auth.credential}` },
          cache: "no-store",
        }).catch(() => null);
        if (!res?.ok) {
          answerLibraryFolders(operationId, false, "Folder list failed");
          return;
        }
        const tree = await res.json().catch(() => undefined);
        answerLibraryFolders(operationId, true, "", tree);
        return;
      }
      const method = commandId === trainerCommands.libraryFoldersDelete ? "DELETE" : "POST";
      const route =
        commandId === trainerCommands.libraryFoldersRename
          ? "/browser/chat/library/groups/rename"
          : "/browser/chat/library/groups";
      const res = await doFetch(`${auth.baseUrl}${route}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.credential}`,
        },
        body: JSON.stringify({
          ...(activeSessionId ? { session_id: activeSessionId } : {}),
          path: String(payload.path ?? ""),
          ...(commandId === trainerCommands.libraryFoldersRename
            ? { new_path: String(payload.new_path ?? payload.newPath ?? "") }
            : {}),
        }),
      }).catch(() => null);
      if (!res?.ok) {
        answerLibraryFolders(operationId, false, "Folder update failed");
        return;
      }
      const listRes = await doFetch(`${auth.baseUrl}/browser/chat/library/groups`, {
        headers: { Authorization: `Bearer ${auth.credential}` },
        cache: "no-store",
      }).catch(() => null);
      const updatedTree = listRes?.ok ? await listRes.json().catch(() => undefined) : undefined;
      if (commandId !== trainerCommands.libraryFoldersCreate) {
        await fetchBootstrapSnapshot(activeSessionId, { follow: false });
      }
      answerLibraryFolders(operationId, true, "", updatedTree);
      return;
    }

    if (commandId === trainerCommands.organizeResource) {
      const operationId =
        typeof payload.__trainerResourceOperationId === "string"
          ? payload.__trainerResourceOperationId
          : undefined;
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitResourceOperationResult("organize", operationId, false, activeBridgeCopy().notConnected);
        return;
      }
      const response = await doFetch(`${auth.baseUrl}/browser/chat/resource/organize`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.credential}`,
        },
        body: JSON.stringify({
          ...(activeSessionId ? { session_id: activeSessionId } : {}),
          resource_id: String(payload.resource_id ?? payload.resourceId ?? ""),
          action: String(payload.action ?? ""),
          ...(typeof payload.title === "string" ? { title: payload.title } : {}),
          ...(Array.isArray(payload.tags) ? { tags: payload.tags } : {}),
          ...(typeof payload.group === "string" ? { group: payload.group } : {}),
        }),
      }).catch(() => null);
      if (response?.ok) {
        await fetchBootstrapSnapshot(activeSessionId, { follow: false });
        emitResourceOperationResult("organize", operationId, true, "OK");
      } else {
        emitResourceOperationResult("organize", operationId, false, "Organize failed");
      }
      return;
    }

    if (commandId === trainerCommands.deleteResource || commandId === trainerCommands.restoreResource) {
      const isDelete = commandId === trainerCommands.deleteResource;
      const opKind = isDelete ? "delete" : "restore";
      const operationId =
        typeof payload.__trainerResourceOperationId === "string"
          ? payload.__trainerResourceOperationId
          : undefined;
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitResourceOperationResult(opKind, operationId, false, activeBridgeCopy().notConnected);
        return;
      }
      const ids = Array.isArray(payload.resourceIds)
        ? payload.resourceIds.map((item) => String(item).trim()).filter(Boolean)
        : payload.resourceId
          ? [String(payload.resourceId).trim()]
          : [];
      let allOk = ids.length > 0;
      for (const id of ids) {
        const res = await doFetch(
          `${auth.baseUrl}/browser/chat/resource/${isDelete ? "delete" : "restore"}`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${auth.credential}`,
            },
            body: JSON.stringify({
              ...(activeSessionId ? { session_id: activeSessionId } : {}),
              resource_id: id,
            }),
          },
        ).catch(() => null);
        if (!res?.ok) {
          allOk = false;
        }
      }
      await fetchBootstrapSnapshot(activeSessionId, { follow: false });
      emitResourceOperationResult(opKind, operationId, allOk, allOk ? "OK" : "Failed");
      return;
    }

    if (commandId === trainerCommands.refreshResourceTrash) {
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().notConnected },
        });
        return;
      }
      await fetchBootstrapSnapshot(activeSessionId, { follow: false });
      return;
    }

    if (
      commandId === trainerCommands.captureResource ||
      commandId === "trainer.browserCapture.captureActiveTab"
    ) {
      const url = typeof payload.url === "string" ? payload.url.trim() : "";
      const captureOutcome = url
        ? await sendToRuntime({
            type: "trainer:capture",
            url,
            title: typeof payload.title === "string" ? payload.title : "",
          })
        : await sendToRuntime({ type: "trainer:capture-tab" });
      await fetchBootstrapSnapshot(activeSessionId);
      const operationId =
        typeof payload.__trainerResourceOperationId === "string"
          ? payload.__trainerResourceOperationId
          : undefined;
      if (operationId) {
        const ok =
          captureOutcome.status === "ok" ||
          captureOutcome.status === "duplicated" ||
          captureOutcome.status === "queued";
        emitHostMessage({
          type: "operation/status",
          payload: {
            tone: ok ? "success" : "error",
            message: String(captureOutcome.message ?? (ok ? "Captured" : "Capture failed")),
            resourceOperation: { kind: "capture", requestId: operationId },
          },
        });
      }
      return;
    }

    if (commandId === "trainer.browserCapture.status") {
      emitHostMessage({
        type: "browserCapture/statusResult",
        payload: {
          prepared: true,
          paired: Boolean(currentAuth),
          capturedCount: latestBootstrap?.resources.length ?? null,
        },
      });
      return;
    }

    if (isTrainingPersistenceCommand(commandId, payload)) {
      await handleTrainingCommand(commandId, payload);
      return;
    }

    if (commandId === trainerCommands.refreshMemory) {
      await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
      return;
    }

    const executeUserApi = async (
      path: string,
      options: { method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: Record<string, unknown>; failMessage: string },
    ): Promise<void> => {
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().notConnected },
        });
        return;
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${auth.credential}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      };
      const response = await doFetch(`${auth.baseUrl}${path}`, {
        method: options.method,
        headers,
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      }).catch(() => null);
      if (!response?.ok) {
        emitHostMessage({
          type: "operation/status",
          payload: {
            tone: "error",
            message: response ? `${options.failMessage} (HTTP ${response.status})` : options.failMessage,
          },
        });
        return;
      }
      if (!latestBootstrap) {
        await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
      } else {
        const patch = await hydrateHumanCentricUserData(auth, latestBootstrap);
        latestBootstrap = {
          ...latestBootstrap,
          ...patch,
          memory: patch.memory ?? latestBootstrap.memory,
        };
        emitHostMessage({
          type: "state/patch",
          sync: nextSyncEnvelope(auth.workspaceId, activeSessionId || "default"),
          payload: patch,
        });
      }
      emitHostMessage({
        type: "operation/status",
        payload: { tone: "success", message: "OK" },
      });
    };

    if (commandId === trainerCommands.userProfileSave) {
      await executeUserApi("/browser/chat/user/profile", {
        method: "PUT",
        body: payload,
        failMessage: "Failed updating coaching profile",
      });
      return;
    }

    if (commandId === trainerCommands.userSkillsSave) {
      const skills = normalizeTrainerCustomSkills(payload.skills ?? payload.customSkills) ?? [];
      await executeUserApi("/browser/chat/user/skills", {
        method: "PUT",
        body: { skills },
        failMessage: "Failed saving personal skills",
      });
      return;
    }

    if (commandId === trainerCommands.userMemoryCreate) {
      await executeUserApi("/browser/chat/user/memory", {
        method: "POST",
        body: {
          ...payload,
          provenance: payload.provenance ?? "explicit_user",
        },
        failMessage: "Failed saving personal memory",
      });
      return;
    }

    if (commandId === trainerCommands.userMemoryUpdate) {
      const memoryId = String(payload.id ?? payload.memoryId ?? "").trim();
      if (!memoryId) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: "Memory item id is required." },
        });
        return;
      }
      const { id: _id, memoryId: _memoryId, ...updates } = payload;
      await executeUserApi(`/browser/chat/user/memory/${encodeURIComponent(memoryId)}`, {
        method: "PATCH",
        body: updates,
        failMessage: "Failed updating personal memory",
      });
      return;
    }

    if (commandId === trainerCommands.userMemoryConfirm) {
      const memoryId = String(payload.id ?? payload.memoryId ?? "").trim();
      if (!memoryId) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: "Memory item id is required." },
        });
        return;
      }
      await executeUserApi(`/browser/chat/user/memory/${encodeURIComponent(memoryId)}/confirm`, {
        method: "POST",
        body: { provenance: "explicit_user" },
        failMessage: "Failed confirming personal memory",
      });
      return;
    }

    if (commandId === trainerCommands.userMemoryDelete) {
      const memoryId = String(payload.id ?? payload.memoryId ?? "").trim();
      if (!memoryId) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: "Memory item id is required." },
        });
        return;
      }
      await executeUserApi(`/browser/chat/user/memory/${encodeURIComponent(memoryId)}`, {
        method: "DELETE",
        failMessage: "Failed deleting personal memory",
      });
      return;
    }

    if (commandId === trainerCommands.userIdentityRefresh) {
      const { auth } = await loadPairedAuth(true);
      if (!auth) {
        emitHostMessage({
          type: "operation/status",
          payload: { tone: "error", message: activeBridgeCopy().notConnected },
        });
        return;
      }
      if (!latestBootstrap) {
        await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
      } else {
        const patch = await hydrateHumanCentricUserData(auth, latestBootstrap);
        latestBootstrap = {
          ...latestBootstrap,
          ...patch,
          memory: patch.memory ?? latestBootstrap.memory,
        };
        emitHostMessage({
          type: "state/patch",
          sync: nextSyncEnvelope(auth.workspaceId, activeSessionId || "default"),
          payload: patch,
        });
      }
      emitHostMessage({
        type: "operation/status",
        payload: { tone: "success", message: "OK" },
      });
      return;
    }

    if (commandId === trainerCommands.userSoulSave) {
      await executeUserApi("/browser/chat/user/soul", {
        method: "PUT",
        body: { content: typeof payload.content === "string" ? payload.content : "" },
        failMessage: "Failed saving SOUL.md",
      });
      return;
    }

    if (
      commandId.startsWith("trainer.provider.") ||
      commandId.startsWith("trainer.workspace.") ||
      commandId === "trainer.config.openWorkspace"
    ) {
      await openInVsCode("settings");
      emitHostMessage({
        type: "operation/status",
        payload: {
          tone: "info",
          message: (SIDEPANEL_BRIDGE_COPY[language] ?? SIDEPANEL_BRIDGE_COPY["en-US"]).openedSettingsInVsCode,
        },
      });
      return;
    }

    emitUnsupportedCommandStatus(commandId);
  };

  const dispatchAction = async (rawMessage: unknown): Promise<void> => {
    if (!rawMessage || typeof rawMessage !== "object" || !("type" in rawMessage)) {
      return;
    }
    const action = rawMessage as WebviewAction | { type: string; payload?: unknown };
    switch (action.type) {
      case "webview/ready":
        return;
      case "request/bootstrap":
        await fetchBootstrapSnapshot(activeSessionId || undefined);
        return;
      case "session/sendStreamMessage":
        await handleStreamingSend((action as { payload: StreamMessageRequest }).payload);
        return;
      case "session/sendMessage":
        await handleStreamingSend((action as { payload: SessionMessageRequest }).payload);
        return;
      case "session/cancelStreamMessage":
        await handleCancelStream(
          (action as { payload?: { messageId?: string } }).payload?.messageId,
        );
        return;
      case "ui/openInVsCode": {
        await openInVsCode((action as { payload?: { target?: string } }).payload?.target ?? "coach");
        return;
      }
      case "workspace/openFile": {
        const filePayload = (action as { payload?: { path?: string; line?: number } }).payload;
        const rawPath = String(filePayload?.path ?? "").trim().replace(/^\/+/, "");
        if (rawPath) {
          const params = new URLSearchParams({ file: rawPath });
          if (typeof filePayload?.line === "number" && filePayload.line >= 1) {
            params.set("line", String(Math.floor(filePayload.line)));
          }
          await openInVsCode(`coach?${params.toString()}`);
        } else {
          await openInVsCode("coach");
        }
        return;
      }
      case "ui/dismissPageSelection": {
        stagedSelection = null;
        emitPageContext();
        return;
      }
      case "ui/requestSidePanelProjects": {
        await refreshSidePanelProjects();
        return;
      }
      case "ui/pinSidePanelProject": {
        await pinSidePanelProject(
          String((action as { payload?: { workspaceId?: unknown } }).payload?.workspaceId ?? ""),
        );
        return;
      }
      case "session/steerStreamMessage": {
        const steerText = (action as { payload?: { text?: string } }).payload?.text?.trim();
        if (steerText) {
          await handleSteerStream(steerText);
        }
        return;
      }
      case "command/execute": {
        const cmd = (action as { payload?: { commandId?: unknown; payload?: unknown } }).payload;
        await handleCommandExecute(cmd?.commandId, cmd?.payload);
        return;
      }
      case "settings/saveCoach": {
        const settings = (action as { payload?: CoachSettingsRequest }).payload;
        const { auth } = await loadPairedAuth(true);
        if (!auth) {
          emitHostMessage({
            type: "operation/status",
            payload: { tone: "error", message: activeBridgeCopy().unsupportedActionInBrowser },
          });
          return;
        }
        const headers = {
          "Content-Type": "application/json",
          Authorization: `Bearer ${auth.credential}`,
        };
        const userProfileUpdates: Record<string, unknown> = {
          ...(settings?.teachingStyle ? { teachingStyle: settings.teachingStyle } : {}),
          ...(settings?.answerMode ? { answerPolicy: settings.answerMode } : {}),
          ...(settings?.responseLanguage ? { responseLanguage: settings.responseLanguage } : {}),
          ...(settings?.coachDefaults?.customSkills !== undefined
            ? { customSkills: settings.coachDefaults.customSkills }
            : {}),
        };
        const wantsUserProfileUpdate = Object.keys(userProfileUpdates).length > 0;
        const userProfileRes = wantsUserProfileUpdate
          ? await doFetch(`${auth.baseUrl}/browser/chat/user/profile`, {
              method: "PUT",
              headers,
              body: JSON.stringify(userProfileUpdates),
            }).catch(() => null)
          : null;
        const settingsRes = await doFetch(`${auth.baseUrl}/browser/chat/memory/settings`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            ...(activeSessionId ? { session_id: activeSessionId } : {}),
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
          }),
        }).catch(() => null);
        const userProfileOk = !wantsUserProfileUpdate || Boolean(userProfileRes?.ok);
        if (settingsRes?.ok && userProfileOk) {
          await fetchBootstrapSnapshot(activeSessionId || undefined, { follow: false });
          emitHostMessage({
            type: "operation/status",
            payload: { tone: "success", message: "OK" },
          });
        } else {
          emitHostMessage({
            type: "operation/status",
            payload: {
              tone: "error",
              message: !userProfileOk
                ? "Failed updating global coaching profile"
                : "Failed saving coach settings",
            },
          });
        }
        return;
      }
      case "resource/upload": {
        await sendToRuntime({ type: "trainer:capture-tab" });
        await fetchBootstrapSnapshot(activeSessionId);
        return;
      }
      case "resource/open": {
        const openPayload = (action as { payload: { resourceId: string } }).payload;
        const resource = latestBootstrap?.resources.find(
          (item) => item.id === openPayload.resourceId,
        );
        const externalUrl = resource?.canonicalSource ?? resource?.source;
        if (isHttpUrl(externalUrl) && getChromeApi()?.tabs?.create) {
          void getChromeApi()?.tabs?.create?.({ url: externalUrl });
        } else {
          await openInVsCode(`library/${encodeURIComponent(openPayload.resourceId)}`);
        }
        return;
      }
      default:
        if (UNANSWERED_ACTION_TYPES.has(action.type)) {
          return;
        }
        emitUnsupportedCommandStatus(action.type);
        return;
    }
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
      listeners.add(listener);

      const handleTabSwitch = () => {
        void readPassiveActiveTab().then((tab) => {
          if (stagedSelection && tab && stagedSelection.url && stagedSelection.url !== tab.url) {
            stagedSelection = null;
          }
          emitPageContext();
          if (!latestBootstrap) return;
          const activeFile = tab
            ? (() => {
                try {
                  const host = new URL(tab.url).hostname;
                  return tab.title ? `${tab.title} (${host})` : tab.url;
                } catch {
                  return tab.title || tab.url;
                }
              })()
            : undefined;
          emitHostMessage({
            type: "state/patch",
            sync: nextSyncEnvelope(activeWorkspaceId, activeSessionId || "default"),
            payload: {
              liveContext: {
                ...latestBootstrap.liveContext,
                activeFile,
                recentFiles: tab?.url ? [tab.url] : [],
              },
            },
          });
        });
      };

      const handleTabUpdated = (_tabId: number, changeInfo: Record<string, unknown>, tab: ChromeTabLike) => {
        if (tab?.active && (changeInfo.status === "complete" || changeInfo.title || changeInfo.url)) {
          handleTabSwitch();
        }
      };

      const handleStorageChanged = (
        changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
        areaName: string,
      ) => {
        if (areaName !== "local") return;
        if (changes[PENDING_QUESTION_KEY]?.newValue) {
          if (typeof document === "undefined" || document.visibilityState === "visible") {
            void fetchBootstrapSnapshot(undefined, { follow: false });
          }
          return;
        }
        if (
          changes[AUTH_KEYS.credential] ||
          changes[AUTH_KEYS.baseUrl] ||
          changes[AUTH_KEYS.workspaceId]
        ) {
          void fetchBootstrapSnapshot();
        }
      };

      const chromeApi = getChromeApi();
      chromeApi?.tabs?.onActivated?.addListener(handleTabSwitch);
      chromeApi?.tabs?.onUpdated?.addListener(handleTabUpdated);
      chromeApi?.storage?.onChanged?.addListener(handleStorageChanged);
      if (currentAuth) {
        ensureWorkspaceEventStream(currentAuth);
      }

      return () => {
        listeners.delete(listener);
        stopWorkspaceEventStream();
        chromeApi?.tabs?.onActivated?.removeListener(handleTabSwitch);
        chromeApi?.tabs?.onUpdated?.removeListener(handleTabUpdated);
        chromeApi?.storage?.onChanged?.removeListener(handleStorageChanged);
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
  const stored = await storageGet({
    [AUTH_KEYS.workspaceId]: "",
    [WEBVIEW_STATE_STORAGE_KEY]: null,
  });
  const storedWorkspaceId = String(stored[AUTH_KEYS.workspaceId] ?? "").trim();
  const wsKey = webviewStateStorageKey(storedWorkspaceId);
  let rawState = stored[WEBVIEW_STATE_STORAGE_KEY];
  if (wsKey !== WEBVIEW_STATE_STORAGE_KEY) {
    const wsStored = await storageGet({ [wsKey]: null });
    rawState = wsStored[wsKey];
  }
  const initialPersistedState =
    rawState && typeof rawState === "object"
      ? (rawState as PersistedWorkbenchState)
      : undefined;
  const transport = createChromeSidePanelTransport({ initialPersistedState });
  registerWorkbenchHostTransport(transport);
  return transport;
}
