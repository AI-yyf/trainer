import type { TrainerResourceOperationKind } from "../../../../../shared/src/protocol";
import type { WebviewSyncEnvelope } from "../../../../../shared/src/webviewSync";
import type { ChromeExtensionGlobals, ChromeTabLike } from "../chromeExtensionApi";
import type {
  BootstrapData,
  HostMessage,
  PersistedWorkbenchState,
  SidePanelProject,
  SidePanelProjectsPayload,
} from "../types";
import type { SidePanelBridgeCopy } from "./bridgeCopy";

export interface BrowserPairedAuth {
  baseUrl: string;
  credential: string;
  workspaceId: string;
  workspaceName: string;
}

export interface ChromeSidePanelPlatformAdapter {
  storageGet?: (defaults: Record<string, unknown>) => Promise<Record<string, unknown>>;
  storageSet?: (items: Record<string, unknown>) => Promise<void>;
  sendRuntimeMessage?: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  queryActiveTab?: () => Promise<ChromeTabLike | undefined>;
  fetchFn?: typeof fetch;
  extensionVersion?: string;
}

export interface CreateChromeSidePanelTransportOptions {
  initialPersistedState?: PersistedWorkbenchState;
  initialWorkspaceId?: string;
  platform?: ChromeSidePanelPlatformAdapter;
  enableEventStream?: boolean;
}

export type SidecarMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface SidecarFetchOptions {
  method?: SidecarMethod;
  body?: unknown;
  accept?: string;
  cache?: RequestCache;
  signal?: AbortSignal;
  includeSession?: boolean;
}

export interface AuthRecoveryResult {
  ok: boolean;
  needsPairing: boolean;
  auth: BrowserPairedAuth | null;
  pinnedWorkspaceId: string;
}

export interface SidePanelMutableState {
  persistedState: PersistedWorkbenchState | undefined;
  syncGeneration: number;
  syncRevision: number;
  sessionSwitchEpoch: number;
  activeSessionId: string;
  activeWorkspaceId: string;
  currentAuth: BrowserPairedAuth | null;
  pendingQuestionWhileHidden: boolean;
  activeTabMeta: { id?: number; windowId?: number; url: string; title: string } | null;
  latestBootstrap: BootstrapData | undefined;
  activeStreamAbort: AbortController | null;
  activeStreamId: string;
  eventStreamAbort: AbortController | null;
  eventStreamKey: string;
  eventStreamRefreshPending: boolean;
  deferredWorkspaceEventRefresh: boolean;
  stagedSelection: { selection: string; url?: string; title?: string } | null;
  liveSelection: { selection: string; url?: string; title?: string; anchor?: string } | null;
  autoIncludePageUrl: string | null;
  sidePanelProjects: SidePanelProject[] | undefined;
  pinnedWorkspaceName: string;
  personalHome: { workspaceId: string; baseUrl: string } | undefined;
  followInFlight: boolean;
  authRecoveryPromise: Promise<AuthRecoveryResult> | null;
  rejectedCredentials: Set<string>;
  lastRecoveredCredential: string;
  lastReportedVersionMismatchKey: string;
  sidePanelStatus: SidePanelProjectsPayload;
  eventStreamReconnectTimer: ReturnType<typeof setTimeout> | undefined;
  eventStreamReconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  reconnectDelay: number;
  attachedChromeApi: ChromeExtensionGlobals | undefined;
}

export interface SidePanelCoreServices {
  platform: ChromeSidePanelPlatformAdapter | undefined;
  getFromStorage: (defaults: Record<string, unknown>) => Promise<Record<string, unknown>>;
  setInStorage: (items: Record<string, unknown>) => Promise<void>;
  sendToRuntime: (message: Record<string, unknown>) => Promise<Record<string, unknown>>;
  doFetch: typeof fetch;
  subscriptions: Set<{ listener: (message: unknown) => void }>;
  shouldConnectEventStream: boolean;
  expectedExtensionVersion: () => string;
  nextSyncEnvelope: (workspaceId?: string, sessionId?: string) => WebviewSyncEnvelope;
  emitHostMessage: (message: HostMessage) => void;
  activeBridgeCopy: () => SidePanelBridgeCopy;
  emitOperationStatus: (
    tone: "info" | "success" | "error",
    message: string,
    extra?: {
      openInVsCode?: string;
      resourceOperation?: { kind: TrainerResourceOperationKind; requestId: string };
    },
  ) => void;
  emitStatePatch: (payload: Partial<BootstrapData>, workspaceId?: string) => void;
  emitUnsupportedCommandStatus: (target: string) => void;
  emitResourceOperationResult: (
    operationKind: string,
    operationId: string | undefined,
    ok: boolean,
    message: string,
  ) => void;
  answerLibraryFolders: (operationId: string, ok: boolean, message: string, folders?: unknown) => void;
}
