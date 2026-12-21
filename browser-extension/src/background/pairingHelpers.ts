import type {
  AutoPairCandidate,
  PairedAuth,
  PairSuccessResult,
  SidecarStatus,
  VersionComparison,
} from "../types/capture";
import { dict, recordConnection } from "./notificationsAndBadge";
import { type AutoPairOutcome, bgState, getTC } from "./state";

export async function loadPairingNeededUrl(): Promise<string> {
  if (bgState.lastPairingNeededUrl) return bgState.lastPairingNeededUrl;
  const tc = getTC();
  const stored = await chrome.storage!.local.get({ [tc.STORAGE_KEYS.pairingNeededUrl]: "" });
  bgState.lastPairingNeededUrl = String(stored[tc.STORAGE_KEYS.pairingNeededUrl] || "");
  return bgState.lastPairingNeededUrl;
}

export async function rememberPairingNeededUrl(baseUrl: string): Promise<void> {
  bgState.lastPairingNeededUrl = String(baseUrl || "");
  await chrome.storage!.local.set({
    [getTC().STORAGE_KEYS.pairingNeededUrl]: bgState.lastPairingNeededUrl,
  });
}

export function resetAutoPairCache(): void {
  bgState.lastAutoPairAt = 0;
  bgState.lastAutoPairResult = null;
}

export function effectiveRuntimeMode(auth?: Partial<PairedAuth> | null, status?: Partial<SidecarStatus> | null): string {
  return getTC().normalizeRuntimeMode((status && status.runtimeMode) || "", {
    baseUrl: auth?.baseUrl,
    workspaceId: (auth && auth.workspaceId) || (status && status.workspaceId) || undefined,
  });
}

export function isStandaloneAuth(auth?: Partial<PairedAuth> | null, status?: Partial<SidecarStatus> | null): boolean {
  if (!auth || !auth.baseUrl) return false;
  const mode = effectiveRuntimeMode(auth, status);
  if (mode === "standalone") return true;
  if (mode === "vscode") return false;
  return !getTC().isVsCodeManagedBaseUrl(auth.baseUrl);
}

export function hasObservedStatus(status?: Partial<SidecarStatus> | null): boolean {
  return Boolean(
    status && (status.workspaceId || status.workspaceName || status.sidecarVersion || status.runtimeMode),
  );
}

export function versionComparisonForStatus(status?: Partial<SidecarStatus> | null): VersionComparison {
  const tc = getTC();
  const expected = tc.extensionVersion();
  if (!expected) {
    return {
      compatible: true,
      state: "unknown",
      sidecarVersion: String((status && status.sidecarVersion) || "").trim(),
      expectedVersion: "",
    };
  }
  return tc.compareSidecarVersion((status && status.sidecarVersion) || "", expected);
}

export function hasLiveVsCodeSidecar(discoveredUrls: string[], ranked: AutoPairCandidate[]): boolean {
  const tc = getTC();
  const rankedList = Array.isArray(ranked) ? ranked : [];
  if (rankedList.some((candidate) => !tc.isStandaloneCandidate(candidate))) return true;
  const standaloneRankedUrls = new Set(
    rankedList
      .filter((candidate) => tc.isStandaloneCandidate(candidate))
      .map((candidate) => candidate.baseUrl),
  );
  return (Array.isArray(discoveredUrls) ? discoveredUrls : []).some(
    (url) => tc.isVsCodeManagedBaseUrl(url) && !standaloneRankedUrls.has(url),
  );
}

export async function resolveEffectiveBrowserHome() {
  const tc = getTC();
  const home = await tc.readBrowserHome();
  if (!home) return null;
  const existing = await tc.loadAuth();
  const preferredStored =
    existing.baseUrl && tc.isVsCodeManagedBaseUrl(existing.baseUrl) ? existing.baseUrl : "";
  const discovered = await tc.discoverSidecar({ storedBaseUrl: preferredStored });
  const managedUrls = (discovered.baseUrls || []).filter((url) => tc.isVsCodeManagedBaseUrl(url));
  if (!managedUrls.length) return home;
  const candidates = (
    await Promise.all(managedUrls.map((baseUrl) => tc.fetchAutoPairCandidate(baseUrl)))
  ).filter((item): item is AutoPairCandidate => Boolean(item));
  return hasLiveVsCodeSidecar(managedUrls, candidates) ? null : home;
}

export async function loadPinnedWorkspaceId(): Promise<string> {
  if (await resolveEffectiveBrowserHome()) return "";
  const tc = getTC();
  const stored = await chrome.storage!.local.get({ [tc.STORAGE_KEYS.pinnedWorkspaceId]: "" });
  return String(stored[tc.STORAGE_KEYS.pinnedWorkspaceId] || "").trim();
}

export async function savePinnedWorkspaceId(workspaceId: string, workspaceName?: string): Promise<string> {
  const tc = getTC();
  const value = String(workspaceId || "").trim();
  await chrome.storage!.local.set({
    [tc.STORAGE_KEYS.pinnedWorkspaceId]: value,
    [tc.STORAGE_KEYS.pinnedWorkspaceName]: value ? String(workspaceName || "").trim() : "",
  });
  return value;
}

export async function loadPinnedWorkspaceName(): Promise<string> {
  const tc = getTC();
  const stored = await chrome.storage!.local.get({ [tc.STORAGE_KEYS.pinnedWorkspaceName]: "" });
  return String(stored[tc.STORAGE_KEYS.pinnedWorkspaceName] || "").trim();
}

export async function usableAuth(auth: PairedAuth): Promise<PairedAuth> {
  const pinnedWorkspaceId = await loadPinnedWorkspaceId();
  if (!pinnedWorkspaceId || String(auth.workspaceId || "") === pinnedWorkspaceId) return auth;
  return {
    baseUrl: "",
    credential: "",
    bindingSecret: "",
    bindingSecrets: {},
    workspaceId: pinnedWorkspaceId,
    workspaceFocusAt: 0,
  };
}

export async function listProjects() {
  const tc = getTC();
  const existing = await tc.loadAuth();
  if (await resolveEffectiveBrowserHome()) return { existing, projects: [] as Array<{ workspaceId: string; workspaceName: string; focused: boolean }> };
  const discovered = await tc.discoverSidecar({ storedBaseUrl: existing.baseUrl });
  const urls = Array.isArray(discovered.baseUrls) ? discovered.baseUrls : [];
  const candidates = urls.length
    ? (await Promise.all(urls.map((baseUrl) => tc.fetchAutoPairCandidate(baseUrl)))).filter(
        (item): item is AutoPairCandidate => Boolean(item),
      )
    : [];
  const newestFocus = candidates.reduce((newest, candidate) => Math.max(newest, candidate.focusAt || 0), 0);
  const seen = new Set<string>();
  const projects: Array<{ workspaceId: string; workspaceName: string; focused: boolean }> = [];
  for (const candidate of tc.rankAutoPairCandidates(candidates)) {
    if (seen.has(candidate.workspaceId)) continue;
    seen.add(candidate.workspaceId);
    projects.push({
      workspaceId: candidate.workspaceId,
      workspaceName: candidate.workspaceName || candidate.workspaceId,
      focused: newestFocus > 0 && (candidate.focusAt || 0) === newestFocus,
    });
  }
  return { existing, projects };
}

export async function persistPairedSidecarStatus(
  paired: PairSuccessResult,
  fallbackWorkspaceId: string,
  fallbackWorkspaceName: string,
  fallbackRuntimeMode: string,
  maybeAutoReload: (status: SidecarStatus, options?: { deferIfUiOpen?: boolean }) => Promise<unknown>,
): Promise<SidecarStatus> {
  const tc = getTC();
  const seeded = tc.normalizeStatusPayload({
    workspaceId: paired.workspaceId || fallbackWorkspaceId || "",
    workspaceName: paired.workspaceName || fallbackWorkspaceName || "",
    sidecarVersion: paired.sidecarVersion || "",
    stagedExtensionVersion: paired.stagedExtensionVersion || "",
    stagedExtensionHash: paired.stagedExtensionHash || "",
    runtimeMode: paired.runtimeMode || fallbackRuntimeMode || "",
  });
  await tc.saveStatusCache(seeded);
  const versionCheck = versionComparisonForStatus(seeded);
  if (!versionCheck.compatible) {
    await tc.saveNotice(tc.formatVersionMismatchNotice(versionCheck, dict()));
  } else {
    await tc.clearNotice();
  }
  await maybeAutoReload(seeded, { deferIfUiOpen: true });
  return seeded;
}

export async function redeemBootstrapSeed(
  candidateUrls: string[],
  hooks: {
    persistStatus: (
      paired: PairSuccessResult,
      workspaceId: string,
      workspaceName: string,
      fallbackRuntimeMode: string,
    ) => Promise<SidecarStatus>;
    ensureStream: () => void;
  },
): Promise<AutoPairOutcome | null> {
  const tc = getTC();
  const seed = await tc.readBootstrapPairSeed();
  if (!seed) return null;
  const urls = [
    ...new Set([seed.baseUrl, ...(Array.isArray(candidateUrls) ? candidateUrls : [])].filter(Boolean)),
  ];
  for (const baseUrl of urls) {
    const paired = await tc.pairSidecar(baseUrl, seed.code);
    if (paired.ok) {
      await tc.markBootstrapSeedConsumed(seed.code);
      const workspaceId = paired.workspaceId || seed.workspaceId;
      const workspaceName = paired.workspaceName || seed.workspaceName;
      if (workspaceName) await tc.saveWorkspaceName(workspaceName);
      await chrome.storage!.local.set({ [tc.STORAGE_KEYS.autoPairDisabled]: false });
      await recordConnection("ok");
      await rememberPairingNeededUrl("");
      const saved = await tc.saveAuth(
        paired.baseUrl,
        paired.credential,
        workspaceId,
        Date.now(),
        paired.bindingSecret,
      );
      await hooks.persistStatus(paired, workspaceId, workspaceName, "");
      hooks.ensureStream();
      return { ok: true, auth: { ...saved, workspaceName: workspaceName || "" } };
    }
    if (paired.reason === "rejected" && paired.status !== 404) {
      await tc.markBootstrapSeedConsumed(seed.code);
      return null;
    }
  }
  return null;
}
