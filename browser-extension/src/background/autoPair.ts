import type { AutoPairCandidate, PairSuccessResult, SidecarStatus } from "../types/capture";
import { selectAutoPairCandidateUrls } from "./autoPairCandidates";
import { getUpdateCoordinatorHooks } from "./autoSync";
import { ensureBackgroundEventStream } from "./autoSyncStream";
import { dict, recordConnection } from "./notificationsAndBadge";
import {
  hasLiveVsCodeSidecar,
  hasObservedStatus,
  isStandaloneAuth,
  loadPinnedWorkspaceId,
  persistPairedSidecarStatus,
  redeemBootstrapSeed,
  rememberPairingNeededUrl,
  resetAutoPairCache,
  versionComparisonForStatus,
} from "./pairingHelpers";
import { type AutoPairOutcome, bgState, getTC } from "./state";
import { maybeAutoReloadUnpackedExtension } from "./updateCoordinator";

export function persistStatusWithAutoReload(
  paired: PairSuccessResult,
  fallbackWorkspaceId: string,
  fallbackWorkspaceName: string,
  fallbackRuntimeMode: string,
): Promise<SidecarStatus> {
  return persistPairedSidecarStatus(
    paired,
    fallbackWorkspaceId,
    fallbackWorkspaceName,
    fallbackRuntimeMode,
    (status, options) => maybeAutoReloadUnpackedExtension(status, options, getUpdateCoordinatorHooks()),
  );
}

export async function ensureAutoPair(options?: {
  force?: boolean;
  forceRePair?: boolean;
  staleCredential?: string;
}): Promise<AutoPairOutcome> {
  const tc = getTC();
  const forceRePair = Boolean(options && options.forceRePair);
  const force = Boolean(options && (options.force || forceRePair));
  const staleCredential = typeof options?.staleCredential === "string" ? options.staleCredential.trim() : "";

  if (bgState.autoPairPromise) {
    if (
      !forceRePair ||
      (bgState.autoPairInFlightRePair &&
        (!staleCredential || bgState.autoPairInFlightStaleCredential === staleCredential))
    ) {
      return bgState.autoPairPromise;
    }
    const prior = await bgState.autoPairPromise.catch(() => null);
    if (
      staleCredential &&
      prior &&
      prior.ok &&
      prior.auth &&
      prior.auth.credential &&
      prior.auth.credential !== staleCredential
    ) {
      return prior;
    }
  }

  const now = Date.now();
  if (!force && !forceRePair && bgState.lastAutoPairResult && now - bgState.lastAutoPairAt < 5000) {
    const cachedAuth = bgState.lastAutoPairResult.ok ? bgState.lastAutoPairResult.auth : null;
    if (!cachedAuth) return bgState.lastAutoPairResult;
    const cachedStored = await tc.loadAuth();
    if (cachedStored.credential && cachedStored.baseUrl === cachedAuth.baseUrl) {
      return bgState.lastAutoPairResult;
    }
    resetAutoPairCache();
  }

  bgState.autoPairInFlightRePair = forceRePair;
  bgState.autoPairInFlightStaleCredential = staleCredential;
  bgState.autoPairPromise = (async (): Promise<AutoPairOutcome> => {
    if (forceRePair) {
      const beforeClear = await tc.loadAuth();
      if (!staleCredential || !beforeClear.credential || beforeClear.credential === staleCredential) {
        await tc.clearStaleCredential();
        resetAutoPairCache();
      } else {
        return { ok: true, auth: beforeClear };
      }
    }
    const [existing, cachedStatus, disabled, home] = await Promise.all([
      tc.loadAuth(),
      tc.loadStatusCache(),
      chrome.storage!.local.get({ [tc.STORAGE_KEYS.autoPairDisabled]: false }),
      tc.readBrowserHome(),
    ]);
    const expectedVersion = tc.extensionVersion();
    const currentIsStandalone = isStandaloneAuth(existing, cachedStatus);
    const currentVersionMismatch = Boolean(
      expectedVersion && hasObservedStatus(cachedStatus) && !versionComparisonForStatus(cachedStatus).compatible,
    );
    if (!force && disabled[tc.STORAGE_KEYS.autoPairDisabled]) {
      const discovered = await tc.discoverSidecar({
        storedBaseUrl: existing.baseUrl,
        fallbackBaseUrl: home ? home.baseUrl : "",
      });
      const preferredUrl =
        (discovered.baseUrls || []).find((url) => tc.isVsCodeManagedBaseUrl(url)) ||
        discovered.baseUrl ||
        existing.baseUrl ||
        (home ? home.baseUrl : "");
      return {
        ok: false,
        disabled: true,
        needsPairing: Boolean(preferredUrl || discovered.found),
        pairingBaseUrl: preferredUrl,
      };
    }
    if (existing.credential && existing.baseUrl && !force && !currentIsStandalone && !currentVersionMismatch) {
      return { ok: true, auth: existing };
    }
    const seedHooks = {
      persistStatus: persistStatusWithAutoReload,
      ensureStream: () => void ensureBackgroundEventStream({ forceRestart: true }),
    };
    if (!existing.credential) {
      const fastSeeded = await redeemBootstrapSeed([], seedHooks);
      if (fastSeeded && fastSeeded.ok) return fastSeeded;
    }

    const discovered = await tc.discoverSidecar({
      storedBaseUrl: existing.baseUrl || bgState.lastPairingNeededUrl,
      fallbackBaseUrl: home ? home.baseUrl : "",
    });
    const discoveredUrls = discovered.baseUrls || [];
    let ranked: AutoPairCandidate[] = [];
    if (discoveredUrls.length > 0) {
      const candidates = (
        await Promise.all(discoveredUrls.map((baseUrl) => tc.fetchAutoPairCandidate(baseUrl)))
      ).filter((item): item is AutoPairCandidate => Boolean(item));
      ranked = tc.rankAutoPairCandidates(candidates, { expectedVersion });
    }
    const liveVsCodeAvailable = hasLiveVsCodeSidecar(discoveredUrls, ranked);
    if (home && !liveVsCodeAvailable) {
      if (existing.credential && existing.workspaceId === home.workspaceId && existing.baseUrl === home.baseUrl) {
        return { ok: true, auth: existing };
      }
      let paired = await tc.autoPairSidecar(home.baseUrl);
      if (!paired.ok && paired.needsPairing && home.seed) {
        paired = await tc.pairSidecar(home.baseUrl, home.seed.code);
      }
      if (!paired.ok || paired.workspaceId !== home.workspaceId) {
        await recordConnection("offline");
        return {
          ok: false,
          needsPairing: !paired.ok && (paired.needsPairing || paired.reason === "rejected"),
          message: !paired.ok ? paired.message : undefined,
        };
      }
      await tc.saveWorkspaceName(home.workspaceName);
      await recordConnection("ok");
      const saved = await tc.saveAuth(home.baseUrl, paired.credential, home.workspaceId, 0, paired.bindingSecret);
      await persistStatusWithAutoReload(paired, home.workspaceId, home.workspaceName, "standalone");
      void ensureBackgroundEventStream({ forceRestart: true });
      return { ok: true, auth: { ...saved, workspaceName: home.workspaceName } };
    }

    const pinnedWorkspaceId = liveVsCodeAvailable
      ? String(
          (await chrome.storage!.local.get({ [tc.STORAGE_KEYS.pinnedWorkspaceId]: "" }))[
            tc.STORAGE_KEYS.pinnedWorkspaceId
          ] || "",
        ).trim()
      : await loadPinnedWorkspaceId();

    const selection = selectAutoPairCandidateUrls({
      existing,
      ranked,
      discoveredUrls,
      pinnedWorkspaceId,
      expectedVersion,
      currentIsStandalone,
      currentVersionMismatch,
    });
    if (
      pinnedWorkspaceId &&
      existing.credential &&
      existing.workspaceId === pinnedWorkspaceId &&
      selection.pinnedCandidates.some((candidate) => candidate.baseUrl === existing.baseUrl)
    ) {
      return { ok: true, auth: existing };
    }
    if (!pinnedWorkspaceId && existing.credential && existing.baseUrl && selection.candidateUrls.length === 0) {
      const current = ranked.find(
        (candidate) => candidate.baseUrl === existing.baseUrl && candidate.workspaceId === existing.workspaceId,
      );
      const lastFocus = Math.max(existing.workspaceFocusAt || 0, current?.focusAt || 0);
      if (current && lastFocus > existing.workspaceFocusAt) {
        await tc.saveAuth(existing.baseUrl, existing.credential, existing.workspaceId, lastFocus);
        existing.workspaceFocusAt = lastFocus;
      }
      if (current || !discoveredUrls.includes(existing.baseUrl)) {
        return { ok: true, auth: existing };
      }
    }

    let pairingNeededUrl = "";
    for (const baseUrl of selection.candidateUrls) {
      if (
        pairingNeededUrl &&
        tc.isVsCodeManagedBaseUrl(pairingNeededUrl) &&
        !tc.isVsCodeManagedBaseUrl(baseUrl)
      ) {
        break;
      }
      const paired = await tc.autoPairSidecar(baseUrl);
      if (paired.ok) {
        const matchedCandidate = ranked.find(
          (candidate) => candidate.baseUrl === baseUrl && candidate.workspaceId === paired.workspaceId,
        );
        await tc.saveWorkspaceName(paired.workspaceName);
        await chrome.storage!.local.set({ [tc.STORAGE_KEYS.autoPairDisabled]: false });
        await recordConnection("ok");
        await rememberPairingNeededUrl("");
        const saved = await tc.saveAuth(
          paired.baseUrl,
          paired.credential,
          paired.workspaceId,
          matchedCandidate?.focusAt || 0,
          paired.bindingSecret,
        );
        await persistStatusWithAutoReload(
          paired,
          paired.workspaceId,
          paired.workspaceName,
          matchedCandidate?.runtimeMode || "",
        );
        void ensureBackgroundEventStream({ forceRestart: true });
        return { ok: true, auth: { ...saved, workspaceName: paired.workspaceName } };
      }
      if (paired.needsPairing) pairingNeededUrl = pairingNeededUrl || baseUrl;
    }

    if (pinnedWorkspaceId) {
      if (existing.credential && existing.baseUrl && existing.workspaceId === pinnedWorkspaceId) {
        return { ok: true, auth: existing, pinnedMissing: selection.pinnedCandidates.length === 0 };
      }
      if (pairingNeededUrl) {
        await rememberPairingNeededUrl(pairingNeededUrl);
        return { ok: false, needsPairing: true, pairingBaseUrl: pairingNeededUrl, message: dict().pairCodeHint };
      }
      await recordConnection("offline");
      return { ok: false, message: dict().autoPairFailed, pinnedMissing: true };
    }
    if (pairingNeededUrl && tc.isVsCodeManagedBaseUrl(pairingNeededUrl)) {
      if (home?.baseUrl) {
        const seededHome = await redeemBootstrapSeed([home.baseUrl], seedHooks);
        if (seededHome && seededHome.ok) return seededHome;
      }
      const seededVsCode = await redeemBootstrapSeed([pairingNeededUrl, ...selection.candidateUrls], seedHooks);
      if (seededVsCode && seededVsCode.ok) return seededVsCode;
      await rememberPairingNeededUrl(pairingNeededUrl);
      if (existing.credential && existing.baseUrl && !home?.baseUrl) {
        return {
          ok: true,
          auth: existing,
          needsPairing: true,
          preferVsCodeUpgrade: selection.attemptingVsCodeUpgrade || currentIsStandalone,
          pairingBaseUrl: pairingNeededUrl,
          message: dict().pairCodeHint,
        };
      }
      await recordConnection("offline");
      return {
        ok: false,
        needsPairing: true,
        preferVsCodeUpgrade: selection.attemptingVsCodeUpgrade || currentIsStandalone,
        pairingBaseUrl: pairingNeededUrl,
        message: dict().pairCodeHint,
      };
    }
    if (existing.credential && existing.baseUrl) return { ok: true, auth: existing };
    const seeded = await redeemBootstrapSeed(
      [pairingNeededUrl, ...selection.candidateUrls, ...discoveredUrls],
      seedHooks,
    );
    if (seeded && seeded.ok) return seeded;
    await recordConnection("offline");
    if (pairingNeededUrl) {
      await rememberPairingNeededUrl(pairingNeededUrl);
      return { ok: false, needsPairing: true, pairingBaseUrl: pairingNeededUrl, message: dict().pairCodeHint };
    }
    return { ok: false, message: dict().autoPairFailed };
  })()
    .then((result) => {
      bgState.lastAutoPairAt = Date.now();
      bgState.lastAutoPairResult = result;
      return result;
    })
    .finally(() => {
      bgState.autoPairPromise = null;
      bgState.autoPairInFlightRePair = false;
      bgState.autoPairInFlightStaleCredential = "";
    });
  return bgState.autoPairPromise;
}
