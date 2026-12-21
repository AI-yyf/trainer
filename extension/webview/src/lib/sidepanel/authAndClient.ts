import { nonEmptyString } from "../chromeSidePanelHelpers";
import type { SidePanelProjectsPayload } from "../types";
import { AUTH_KEYS, HOST_DEEP_LINK_BASE, sessionStorageKey } from "./chromeStorage";
import type {
  AuthRecoveryResult,
  BrowserPairedAuth,
  SidecarFetchOptions,
  SidePanelCoreServices,
  SidePanelMutableState,
} from "./types";

export interface SidePanelAuthAndClient {
  openInVsCode: (targetPath?: string) => Promise<void>;
  fetchSidecarRaw: (auth: BrowserPairedAuth, path: string, req?: SidecarFetchOptions) => Promise<Response>;
  fetchSidecar: (auth: BrowserPairedAuth, path: string, req?: SidecarFetchOptions) => Promise<Response | null>;
  readResponseJson: <T = unknown>(response: Response | null | undefined, fallback?: T) => Promise<T | undefined>;
  fetchSidecarJson: <T = unknown>(
    auth: BrowserPairedAuth,
    path: string,
    req?: SidecarFetchOptions,
    fallback?: T,
  ) => Promise<T | undefined>;
  formatHttpFailure: (failMessage: string, response: Response | null) => string;
  emitSidePanelProjects: (patch: Partial<SidePanelProjectsPayload>) => void;
  pinnedProjectName: (pinnedWorkspaceId: string) => string;
  loadPairedAuth: (
    allowAutoPair?: boolean,
    queryRuntimeState?: boolean,
  ) => Promise<{ auth: BrowserPairedAuth | null; needsPairing: boolean; pinnedWorkspaceId: string }>;
  requirePairedAuth: (onMissing?: () => void) => Promise<BrowserPairedAuth | null>;
  loadStoredSessionId: (workspaceId?: string) => Promise<string>;
  saveStoredSessionId: (sessionId: string, workspaceId?: string) => Promise<void>;
  rememberRejectedCredential: (credential: string) => void;
  recoverFromUnauthorized: (staleCredential: string) => Promise<AuthRecoveryResult>;
}

export function createSidePanelAuthAndClient(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
): SidePanelAuthAndClient {
  const openInVsCode = async (targetPath = "coach"): Promise<void> => {
    await services.sendToRuntime({
      type: "trainer:open",
      url: `${HOST_DEEP_LINK_BASE}${targetPath.replace(/^\/+/, "")}`,
    });
  };

  const fetchSidecarRaw = (
    auth: BrowserPairedAuth,
    path: string,
    req: SidecarFetchOptions = {},
  ): Promise<Response> => {
    const hasBody = req.body !== undefined;
    const bodyPayload =
      req.includeSession && state.activeSessionId && req.body && typeof req.body === "object" && !Array.isArray(req.body)
        ? { session_id: state.activeSessionId, ...(req.body as Record<string, unknown>) }
        : req.body;
    return services.doFetch(`${auth.baseUrl}${path}`, {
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

  const emitSidePanelProjects = (patch: Partial<SidePanelProjectsPayload>): void => {
    Object.assign(state.sidePanelStatus, patch);
    services.emitHostMessage({
      type: "ui/sidePanelProjects",
      payload: {
        ...state.sidePanelStatus,
        ...(state.sidePanelProjects ? { projects: state.sidePanelProjects } : {}),
      },
    });
  };

  const pinnedProjectName = (pinnedWorkspaceId: string): string =>
    state.sidePanelProjects?.find((project) => project.workspaceId === pinnedWorkspaceId)?.workspaceName ??
    state.pinnedWorkspaceName;

  const loadPairedAuth = async (
    allowAutoPair = true,
    queryRuntimeState = true,
  ): Promise<{ auth: BrowserPairedAuth | null; needsPairing: boolean; pinnedWorkspaceId: string }> => {
    // Check the installation's service before reading a previously paired
    // editor credential. A first open must never paint the old project's chat.
    const home = await services.sendToRuntime({ type: "trainer:browser-home" });
    state.personalHome =
      home?.workspaceId === "trainer-browser-personal" && typeof home.baseUrl === "string"
        ? { workspaceId: home.workspaceId, baseUrl: home.baseUrl }
        : undefined;
    const readStored = async (): Promise<{ auth: BrowserPairedAuth | null; pinnedWorkspaceId: string }> => {
      const stored = await services.getFromStorage({
        [AUTH_KEYS.baseUrl]: "",
        [AUTH_KEYS.credential]: "",
        [AUTH_KEYS.workspaceId]: "",
        [AUTH_KEYS.workspaceName]: "",
        [AUTH_KEYS.pinnedWorkspaceId]: "",
        [AUTH_KEYS.pinnedWorkspaceName]: "",
      });
      const pinnedWorkspaceId = state.personalHome
        ? ""
        : String(stored[AUTH_KEYS.pinnedWorkspaceId] ?? "").trim();
      state.pinnedWorkspaceName = String(stored[AUTH_KEYS.pinnedWorkspaceName] ?? "").trim();
      const baseUrl = String(stored[AUTH_KEYS.baseUrl] ?? "").trim().replace(/\/+$/, "");
      const credential = String(stored[AUTH_KEYS.credential] ?? "").trim();
      if (!baseUrl || !credential) return { auth: null, pinnedWorkspaceId };
      const workspaceId = String(stored[AUTH_KEYS.workspaceId] ?? "").trim() || "browser-workspace";
      if (
        state.personalHome &&
        (workspaceId !== state.personalHome.workspaceId || baseUrl !== state.personalHome.baseUrl)
      ) {
        return { auth: null, pinnedWorkspaceId };
      }
      if (pinnedWorkspaceId && workspaceId !== pinnedWorkspaceId) return { auth: null, pinnedWorkspaceId };
      const workspaceName = String(stored[AUTH_KEYS.workspaceName] ?? "").trim() || workspaceId;
      return { auth: { baseUrl, credential, workspaceId, workspaceName }, pinnedWorkspaceId };
    };

    let { auth, pinnedWorkspaceId } = await readStored();
    let needsPairing = false;
    if (!auth && allowAutoPair) {
      const auto = await services.sendToRuntime({ type: "trainer:auto-pair" });
      needsPairing = auto.needsPairing === true;
      ({ auth, pinnedWorkspaceId } = await readStored());
    }
    if (auth && queryRuntimeState) {
      const runtimeState = await services.sendToRuntime({ type: "trainer:state" });
      const stateBaseUrl = nonEmptyString(runtimeState.baseUrl);
      if (stateBaseUrl && stateBaseUrl !== auth.baseUrl) ({ auth, pinnedWorkspaceId } = await readStored());
      const workspaceName = nonEmptyString(runtimeState.workspaceName);
      if (auth && workspaceName) auth.workspaceName = workspaceName;
    }
    state.currentAuth = auth;
    return { auth, needsPairing, pinnedWorkspaceId };
  };

  const requirePairedAuth = async (onMissing?: () => void): Promise<BrowserPairedAuth | null> => {
    const { auth } = await loadPairedAuth(true);
    if (!auth) {
      if (onMissing) onMissing();
      else services.emitOperationStatus("error", services.activeBridgeCopy().notConnected);
      return null;
    }
    return auth;
  };

  const loadStoredSessionId = async (workspaceId = state.activeWorkspaceId): Promise<string> => {
    const key = sessionStorageKey(workspaceId);
    return String((await services.getFromStorage({ [key]: "" }))[key] ?? "").trim();
  };

  const saveStoredSessionId = async (
    sessionId: string,
    workspaceId = state.activeWorkspaceId,
  ): Promise<void> => {
    state.activeSessionId = sessionId;
    await services.setInStorage({ [sessionStorageKey(workspaceId)]: sessionId });
  };

  const rememberRejectedCredential = (credential: string): void => {
    const trimmed = credential.trim();
    if (!trimmed) return;
    if (state.rejectedCredentials.size >= 32) {
      const oldest = state.rejectedCredentials.values().next().value;
      if (oldest) state.rejectedCredentials.delete(oldest);
    }
    state.rejectedCredentials.add(trimmed);
  };

  const recoverFromUnauthorized = (staleCredential: string): Promise<AuthRecoveryResult> => {
    rememberRejectedCredential(staleCredential);
    if (state.authRecoveryPromise) {
      return state.authRecoveryPromise;
    }
    state.authRecoveryPromise = (async () => {
      const retryAuth = await services.sendToRuntime({
        type: "trainer:auto-pair",
        forceRePair: true,
        staleCredential,
      });
      const refreshed = await loadPairedAuth(false);
      state.lastRecoveredCredential = refreshed.auth?.credential ?? "";
      return {
        ok: retryAuth.ok !== false,
        needsPairing: retryAuth.needsPairing === true,
        auth: refreshed.auth,
        pinnedWorkspaceId: refreshed.pinnedWorkspaceId,
      };
    })().finally(() => {
      state.authRecoveryPromise = null;
    });
    return state.authRecoveryPromise;
  };

  return {
    openInVsCode,
    fetchSidecarRaw,
    fetchSidecar,
    readResponseJson,
    fetchSidecarJson,
    formatHttpFailure,
    emitSidePanelProjects,
    pinnedProjectName,
    loadPairedAuth,
    requirePairedAuth,
    loadStoredSessionId,
    saveStoredSessionId,
    rememberRejectedCredential,
    recoverFromUnauthorized,
  };
}
