import { trainerCommands } from "../../../../shared/src/commands";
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
  ComposerLanguage,
  HostMessage,
  PersistedWorkbenchState,
  ResourceDetailRecord,
  ResourceSearchState,
  SidePanelProject,
  SidePanelProjectsPayload,
  SessionMessageRequest,
  StreamMessageRequest,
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

export function sessionStorageKey(workspaceId: string): string {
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

export interface ChromeSidePanelPlatformAdapter {
  storageGet?: (defaults: Record<string, unknown>) => Promise<Record<string, unknown>>;
  storageSet?: (items: Record<string, unknown>) => Promise<void>;
  sendRuntimeMessage?: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  queryActiveTab?: () => Promise<ChromeTabLike | undefined>;
  fetchFn?: typeof fetch;
}

export interface CreateChromeSidePanelTransportOptions {
  initialPersistedState?: PersistedWorkbenchState;
  platform?: ChromeSidePanelPlatformAdapter;
  enableEventStream?: boolean;
}

/**
 * Creates a `WorkbenchHostTransport` that mounts the exact VS Code React
 * sidebar (`extension/webview`) inside the Browser Extension MV3 `sidePanel`.
 *
 * Key guarantees:
 * 1. Zero global content-script dependency: passive tab metadata uses
 *    `chrome.tabs.query` (title/URL only), and webpage selection/anchor context
 *    is extracted strictly on demand via `trainer:extract-tab-context`
 *    (`chrome.scripting.executeScript`) when the learner sends a message.
 * 2. Zero provider secrets in the browser: every call speaks Bearer-scoped
 *    `/browser/chat/*` on the local Sidecar.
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

  // A selection staged by the context menu or the shortcut is the learner's
  // pending question: shown as a reference they can drop, attached once.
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
      // Without a runtime the panel reads the page on demand, as before.
    }
  };

  // What the header's project chip shows: which project this panel answers
  // for, whether it is reachable, and the project it is locked to ("" = it
  // follows the VS Code window focused last). The window list is only looked
  // up when the learner opens the chip.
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
      // A locked project is the only one this panel may talk to.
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

  // While no project is locked the panel follows the VS Code window focused
  // last, so it opens on the project the learner is working in right now. The
  // bootstrap is already on screen by then; a moved focus re-runs it once.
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
      // With a storage listener the changed pairing re-runs the bootstrap by
      // itself; without one (a test platform) it has to be asked for.
      if (!getChromeApi()?.storage?.onChanged) {
        await fetchBootstrapSnapshot(undefined, { follow: false });
      }
    } catch {
      // Following focus is a convenience: failing to look changes nothing.
    } finally {
      followInFlight = false;
    }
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
        // Attempt one transparent auto-pair in case the sidecar restarted.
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
      const payload = mapSidecarSnapshotToBootstrapData(snapshot, {
        workspaceId: auth.workspaceId,
        workspaceName: auth.workspaceName,
        paired: true,
        activeTab: stagedSelection && tab ? { ...tab, selection: stagedSelection.selection } : tab,
        workspaceProvider,
      });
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

  /** Ask the worker which Trainer windows are open, for the chip's list. */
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
      // The panel's own bootstrap is the better reachability signal; a listing
      // only ever upgrades it.
      connection: listed.connected === true ? "connected" : sidePanelStatus.connection,
      pinnedWorkspaceId: String(listed.pinnedWorkspaceId ?? sidePanelStatus.pinnedWorkspaceId),
      workspaceName: String(listed.workspaceName || "") || sidePanelStatus.workspaceName,
    });
  };

  /** Lock this panel to one project ("" goes back to following the focused window). */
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
    // Unlocking resumes following the focused window right away.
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
        // Offline or aborted streams stay silent; manual refresh/bootstrap recovers.
      } finally {
        if (eventStreamAbort === controller) {
          eventStreamAbort = null;
          eventStreamKey = "";
        }
      }
    })();
  };

  /** Branch the conversation for a side question, and open the branch. */
  const forkBrowserSession = async (
    auth: BrowserPairedAuth,
    branchFrom: { anchorMessageId?: string },
  ): Promise<boolean> => {
    // The conversation on screen is the one being branched.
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
      // The branch opens on the history it carries, exactly as activating it
      // would; the fork's own answer names the session the question goes to.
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

    // A side question is asked on a branch of the conversation: branch it at
    // the anchored message and open the branch before this message goes out.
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

    // A staged selection is this turn's page context, read once and then
    // dropped. Otherwise the page is read strictly on demand: only when the
    // learner sends with page context enabled.
    // The composer consumes its staged reference before posting the send,
    // so the request carries it; the copy staged here is only the fallback.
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

    const body: Record<string, unknown> = {
      ...(activeSessionId ? { session_id: activeSessionId } : {}),
      message: request.text,
      stream_id: messageId,
      request_id: request.requestId ?? messageId,
      ...(request.responseLanguage ? { response_language: request.responseLanguage } : {}),
      ...(pageContext ? { page_context: pageContext } : {}),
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
          if (typeof parsed.chunk === "string" && parsed.chunk.length > 0) {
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
            // The sidecar runs the agent loop: a learner interjection is read
            // at its next step, so the composer offers steering while it runs.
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
            if (inlineSnapshot) {
              const tab = await readPassiveActiveTab();
              const mapped = mapSidecarSnapshotToBootstrapData(inlineSnapshot, {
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
              latestBootstrap = mapped;
              settledInlineSnapshot = true;
              emitHostMessage({
                type: "state/patch",
                sync: nextSyncEnvelope(auth.workspaceId, activeSessionId || "default"),
                payload: mapped,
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
    // With no live request behind the reply on screen — the panel is not
    // paired, or the stream was restored after a reload — there is nothing to
    // hand the text to. The webview has already shown it, so it takes the
    // same road as an interjection the reply could not take; it is never
    // dropped here.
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
      // Still streaming, with no boundary left that would read the text. A
      // send now would cancel the reply; the webview queues it as the next
      // message instead, so nothing the learner typed is dropped.
      const reason = typeof queued?.reason === "string" ? queued.reason : undefined;
      emitHostMessage({ type: "stream/steerRejected", payload: { text, ...(reason ? { reason } : {}) } });
      return;
    }
    // The reply had already finished: an interjection typed against it is an
    // ordinary follow-up, so nothing the learner wrote is dropped.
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
      };
    }

    // The only `ok: true` this channel ever emits comes from the server
    // response below. A command without a browser lane was not sent anywhere,
    // so it is answered as a failure — never as a saved acknowledgement.
    if (!lanePath) {
      // The step writes or tests local code, which the browser cannot do. The
      // caller is holding a promise only the acknowledgement settles, so that
      // comes first; the banner with the way back follows it.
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
      // Then the one line that says why, with the way back to VS Code — to
      // this practice, and to the file it touches when it names one.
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

    if (commandId === trainerCommands.searchResources) {
      const operationId = String(payload.__trainerResourceOperationId ?? payload.requestId ?? `search-${Date.now()}`);
      const query = String(payload.query ?? "").trim();
      // The webview holds a search open until a status carrying this marker
      // settles it, so every outcome has to answer. A search that never ran
      // is a failed search, not a silent one.
      const emitSearchStatus = (tone: "success" | "error", message: string) => {
        emitHostMessage({
          type: "operation/status",
          payload: {
            tone,
            message: `[[trainer-resource-operation:search:${operationId}]] ${message}`,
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
      const response = await doFetch(`${currentAuth.baseUrl}/browser/chat/resource/search`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${currentAuth.credential}`,
        },
        body: JSON.stringify({
          ...(activeSessionId ? { session_id: activeSessionId } : {}),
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
            message: `[[trainer-resource-operation:capture:${operationId}]] ${
              String(captureOutcome.message ?? (ok ? "Captured" : "Capture failed"))
            }`,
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

    // No browser implementation exists for this command. The webview reads
    // silence as "still pending", so the honest answer is an explicit failure.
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
        // Receipts and diagnostics need no answer; a request this transport
        // has no handler for does, so it fails out loud instead of vanishing.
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
          // "Ask Trainer" on a page while this panel is open: nothing reopens
          // the panel, so nothing would take the staged question into the
          // composer. The bootstrap does, exactly as it does on a panel open.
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
