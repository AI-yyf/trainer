'use strict';

// Pairing state, auto-pair discovery, sidecar status sync, and live bundle updates.

async function loadPairingNeededUrl() {
  if (lastPairingNeededUrl) {
    return lastPairingNeededUrl;
  }
  const stored = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.pairingNeededUrl]: ''
  });
  lastPairingNeededUrl = String(stored[TrainerCapture.STORAGE_KEYS.pairingNeededUrl] || '');
  return lastPairingNeededUrl;
}

async function rememberPairingNeededUrl(baseUrl) {
  lastPairingNeededUrl = String(baseUrl || '');
  await chrome.storage.local.set({
    [TrainerCapture.STORAGE_KEYS.pairingNeededUrl]: lastPairingNeededUrl
  });
}

function resetAutoPairCache() {
  lastAutoPairAt = 0;
  lastAutoPairResult = null;
}

/**
 * Redeem a pre-seeded single-use handshake credential written into the
 * unpacked bundle directory by VS Code (`bootstrap-pair.json`). Once redeemed,
 * the sidecar trusts this extension's origin so all future connections are
 * zero-code via `/browser/auto-pair`.
 */
async function redeemBootstrapSeed(candidateUrls) {
  const seed = await TrainerCapture.readBootstrapPairSeed();
  if (!seed) {
    return null;
  }
  const urls = [
    ...new Set(
      [
        seed.baseUrl,
        ...(Array.isArray(candidateUrls) ? candidateUrls : [])
      ].filter(Boolean)
    )
  ];
  for (const baseUrl of urls) {
    const paired = await TrainerCapture.pairSidecar(baseUrl, seed.code);
    if (paired.ok) {
      await TrainerCapture.markBootstrapSeedConsumed(seed.code);
      const workspaceId = paired.workspaceId || seed.workspaceId;
      const workspaceName = paired.workspaceName || seed.workspaceName;
      if (workspaceName) {
        await TrainerCapture.saveWorkspaceName(workspaceName);
      }
      await chrome.storage.local.set({ [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false });
      await recordConnection('ok');
      await rememberPairingNeededUrl('');
      const saved = await TrainerCapture.saveAuth(
        paired.baseUrl,
        paired.credential,
        workspaceId,
        Date.now(),
        paired.bindingSecret
      );
      await persistPairedSidecarStatus(paired, workspaceId, workspaceName, '');
      void ensureBackgroundEventStream({ forceRestart: true });
      return { ok: true, auth: Object.assign({}, saved, { workspaceName: workspaceName || '' }) };
    }
    if (paired.reason === 'rejected' && paired.status !== 404) {
      await TrainerCapture.markBootstrapSeedConsumed(seed.code);
      return null;
    }
  }
  return null;
}

// --------------------------------------------------------------- pin ----

function effectiveRuntimeMode(auth, status) {
  return TrainerCapture.normalizeRuntimeMode((status && status.runtimeMode) || '', {
    baseUrl: auth && auth.baseUrl,
    workspaceId: (auth && auth.workspaceId) || (status && status.workspaceId)
  });
}

function isStandaloneAuth(auth, status) {
  if (!auth || !auth.baseUrl) {
    return false;
  }
  const mode = effectiveRuntimeMode(auth, status);
  if (mode === 'standalone') {
    return true;
  }
  if (mode === 'vscode') {
    return false;
  }
  return !TrainerCapture.isVsCodeManagedBaseUrl(auth.baseUrl);
}

function hasObservedStatus(status) {
  return Boolean(
    status &&
      (status.workspaceId || status.workspaceName || status.sidecarVersion || status.runtimeMode)
  );
}

function versionComparisonForStatus(status) {
  const expected = TrainerCapture.extensionVersion();
  if (!expected) {
    return {
      compatible: true,
      state: 'unknown',
      sidecarVersion: String((status && status.sidecarVersion) || '').trim(),
      expectedVersion: ''
    };
  }
  return TrainerCapture.compareSidecarVersion((status && status.sidecarVersion) || '', expected);
}

function hasLiveVsCodeSidecar(discoveredUrls, ranked) {
  const rankedList = Array.isArray(ranked) ? ranked : [];
  if (rankedList.some((candidate) => !TrainerCapture.isStandaloneCandidate(candidate))) {
    return true;
  }
  const standaloneRankedUrls = new Set(
    rankedList
      .filter((candidate) => TrainerCapture.isStandaloneCandidate(candidate))
      .map((candidate) => candidate.baseUrl)
  );
  return (Array.isArray(discoveredUrls) ? discoveredUrls : []).some(
    (url) => TrainerCapture.isVsCodeManagedBaseUrl(url) && !standaloneRankedUrls.has(url)
  );
}

/**
 * Personal standalone mode (`browser-home.json`) is active only while no live
 * VS Code-hosted sidecar is reachable. Whenever VS Code is running on 8765 or
 * 34891-34911, VS Code takes precedence cleanly; closing VS Code falls back to
 * the personal standalone descriptor.
 */
async function resolveEffectiveBrowserHome() {
  const home = await TrainerCapture.readBrowserHome();
  if (!home) {
    return null;
  }
  const existing = await TrainerCapture.loadAuth();
  const preferredStored =
    existing.baseUrl && TrainerCapture.isVsCodeManagedBaseUrl(existing.baseUrl)
      ? existing.baseUrl
      : '';
  const discovered = await TrainerCapture.discoverSidecar({ storedBaseUrl: preferredStored });
  const managedUrls = (discovered.baseUrls || []).filter((url) =>
    TrainerCapture.isVsCodeManagedBaseUrl(url)
  );
  if (!managedUrls.length) {
    return home;
  }
  const candidates = (
    await Promise.all(managedUrls.map((baseUrl) => TrainerCapture.fetchAutoPairCandidate(baseUrl)))
  ).filter(Boolean);
  return hasLiveVsCodeSidecar(managedUrls, candidates) ? null : home;
}

/**
 * The learner can lock this browser to one Trainer project, so the side panel
 * and every capture stay on it instead of following whichever VS Code window
 * was focused last. Empty means "follow the focused window" (the default).
 */
async function loadPinnedWorkspaceId() {
  if (await resolveEffectiveBrowserHome()) return '';
  const stored = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId]: ''
  });
  return String(stored[TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId] || '').trim();
}

async function savePinnedWorkspaceId(workspaceId, workspaceName) {
  const value = String(workspaceId || '').trim();
  await chrome.storage.local.set({
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId]: value,
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceName]: value ? String(workspaceName || '').trim() : ''
  });
  return value;
}

async function loadPinnedWorkspaceName() {
  const stored = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceName]: ''
  });
  return String(stored[TrainerCapture.STORAGE_KEYS.pinnedWorkspaceName] || '').trim();
}

/**
 * The auth a capture may use. While a project is locked, a pairing with a
 * different project is never used: the capture waits in the queue instead of
 * landing somewhere the learner did not choose.
 */
async function usableAuth(auth) {
  const pinnedWorkspaceId = await loadPinnedWorkspaceId();
  if (!pinnedWorkspaceId || String(auth.workspaceId || '') === pinnedWorkspaceId) {
    return auth;
  }
  return { baseUrl: '', credential: '', workspaceId: pinnedWorkspaceId, workspaceFocusAt: 0 };
}

/** The Trainer windows open right now, most recently focused first. */
async function listProjects() {
  const existing = await TrainerCapture.loadAuth();
  if (await resolveEffectiveBrowserHome()) return { existing, projects: [] };
  const discovered = await TrainerCapture.discoverSidecar({ storedBaseUrl: existing.baseUrl });
  const urls = Array.isArray(discovered.baseUrls) ? discovered.baseUrls : [];
  const candidates = urls.length
    ? (await Promise.all(urls.map((baseUrl) => TrainerCapture.fetchAutoPairCandidate(baseUrl)))).filter(Boolean)
    : [];
  const newestFocus = candidates.reduce((newest, candidate) => Math.max(newest, candidate.focusAt || 0), 0);
  const seen = new Set();
  const projects = [];
  for (const candidate of TrainerCapture.rankAutoPairCandidates(candidates)) {
    if (seen.has(candidate.workspaceId)) {
      continue;
    }
    seen.add(candidate.workspaceId);
    projects.push({
      workspaceId: candidate.workspaceId,
      workspaceName: candidate.workspaceName || candidate.workspaceId,
      focused: newestFocus > 0 && (candidate.focusAt || 0) === newestFocus
    });
  }
  return { existing, projects };
}


async function hasOpenExtensionUi() {
  if (typeof hasVisibleOrBusyUiPort === 'function' && hasVisibleOrBusyUiPort()) {
    return true;
  }
  const hiddenIdleOnly =
    typeof hasHiddenIdleSidePanelOnly === 'function' && hasHiddenIdleSidePanelOnly();
  try {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime ||
      typeof chrome.runtime.getContexts !== 'function'
    ) {
      return false;
    }
    const contexts = await chrome.runtime.getContexts({
      contextTypes: hiddenIdleOnly ? ['POPUP'] : ['SIDE_PANEL', 'POPUP']
    });
    return Array.isArray(contexts) && contexts.length > 0;
  } catch (_error) {
    return false;
  }
}

async function inspectPendingUnpackedUpdate(status) {
  if (!status) {
    return { pending: false, targetVersion: '', targetHash: '', reason: 'no_status' };
  }
  const stagedVersion = String(status.stagedExtensionVersion || '').trim();
  const stagedHash = String(status.stagedExtensionHash || '').trim();
  if (!stagedVersion) {
    return { pending: false, targetVersion: '', targetHash: '', reason: 'missing_staged' };
  }
  const currentVersion = TrainerCapture.extensionVersion();
  const [installType, ownMarker, lastAttempt] = await Promise.all([
    TrainerCapture.getExtensionInstallType(),
    captureLoadedBundleMarker(),
    TrainerCapture.loadAutoReloadAttempt()
  ]);
  const currentHash = String((ownMarker && ownMarker.contentHash) || '').trim();
  const decision = TrainerCapture.evaluateUnpackedAutoReload({
    installType, currentVersion, currentHash, stagedVersion, stagedHash, lastAttempt
  });
  return {
    pending: Boolean(decision.shouldReload),
    targetVersion: decision.targetVersion || stagedVersion,
    targetHash: decision.targetHash || stagedHash,
    reason: decision.reason
  };
}

async function maybeAutoReloadUnpackedExtension(status, options) {
  if (!status || autoReloadInFlight) {
    return { reloaded: false, reason: autoReloadInFlight ? 'in_flight' : 'no_status' };
  }
  const stagedVersion = String(status.stagedExtensionVersion || '').trim();
  const stagedHash = String(status.stagedExtensionHash || '').trim();
  if (!stagedVersion) {
    return { reloaded: false, reason: 'missing_staged' };
  }
  const currentVersion = TrainerCapture.extensionVersion();
  const [installType, ownMarker, lastAttempt] = await Promise.all([
    TrainerCapture.getExtensionInstallType(),
    captureLoadedBundleMarker(),
    TrainerCapture.loadAutoReloadAttempt()
  ]);
  const currentHash = String((ownMarker && ownMarker.contentHash) || '').trim();
  const nowMs = Date.now();
  const decision = TrainerCapture.evaluateUnpackedAutoReload({
    installType, currentVersion, currentHash, stagedVersion, stagedHash, lastAttempt, nowMs
  });
  if (decision.reason === 'up_to_date') {
    if (lastAttempt) await TrainerCapture.clearAutoReloadAttempt();
    if (typeof notifyUiPortsUpdateState === 'function') notifyUiPortsUpdateState(null);
  }
  if (!decision.shouldReload) {
    return { reloaded: false, reason: decision.reason };
  }
  if (options && options.deferIfUiOpen && (await hasOpenExtensionUi())) {
    if (typeof notifyUiPortsUpdateState === 'function') {
      notifyUiPortsUpdateState({
        pending: true, targetVersion: decision.targetVersion, targetHash: decision.targetHash
      });
    }
    return { reloaded: false, reason: 'deferred_ui_open', targetVersion: decision.targetVersion };
  }
  if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.reload !== 'function') {
    return { reloaded: false, reason: 'reload_unavailable' };
  }
  autoReloadInFlight = true;
  try {
    const recentAttempt =
      lastAttempt && Number(lastAttempt.attemptedAt || 0) > 0 && nowMs - Number(lastAttempt.attemptedAt) < 60000;
    const persisted = await TrainerCapture.saveAutoReloadAttempt({
      fromVersion: currentVersion,
      fromHash: currentHash,
      targetVersion: decision.targetVersion,
      targetHash: decision.targetHash,
      attemptedAt: nowMs,
      attemptCount: recentAttempt ? Number(lastAttempt.attemptCount || 1) + 1 : 1
    });
    if (!persisted) {
      autoReloadInFlight = false;
      return { reloaded: false, reason: 'attempt_persist_failed' };
    }
    if (typeof stopBackgroundEventStream === 'function') stopBackgroundEventStream();
    chrome.runtime.reload();
    return { reloaded: true, reason: decision.reason, targetVersion: decision.targetVersion };
  } catch (_error) {
    autoReloadInFlight = false;
    return { reloaded: false, reason: 'reload_failed' };
  }
}

async function pollStagedExtensionUpdate() {
  try {
    const auth = await TrainerCapture.loadAuth();
    if (!auth.credential || !auth.baseUrl) {
      return { reloaded: false, reason: 'unpaired' };
    }
    const result = await TrainerCapture.fetchStatus(auth.baseUrl, auth.credential);
    if (!result.ok || !result.status) {
      return { reloaded: false, reason: 'unreachable' };
    }
    const liveStatus = TrainerCapture.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status)
    });
    await TrainerCapture.saveStatusCache(liveStatus);
    return await maybeAutoReloadUnpackedExtension(liveStatus, { deferIfUiOpen: true });
  } catch (_error) {
    return { reloaded: false, reason: 'poll_error' };
  }
}

async function persistPairedSidecarStatus(paired, fallbackWorkspaceId, fallbackWorkspaceName, fallbackRuntimeMode) {
  const seeded = TrainerCapture.normalizeStatusPayload({
    workspaceId: paired.workspaceId || fallbackWorkspaceId || '',
    workspaceName: paired.workspaceName || fallbackWorkspaceName || '',
    sidecarVersion: paired.sidecarVersion || '',
    stagedExtensionVersion: paired.stagedExtensionVersion || '',
    stagedExtensionHash: paired.stagedExtensionHash || '',
    runtimeMode: paired.runtimeMode || fallbackRuntimeMode || ''
  });
  await TrainerCapture.saveStatusCache(seeded);
  const versionCheck = versionComparisonForStatus(seeded);
  if (!versionCheck.compatible) {
    await TrainerCapture.saveNotice(TrainerCapture.formatVersionMismatchNotice(versionCheck, dict()));
  } else {
    await TrainerCapture.clearNotice();
  }
  await maybeAutoReloadUnpackedExtension(seeded, { deferIfUiOpen: true });
  return seeded;
}

/**
 * Zero-code connection: discover the loopback sidecar and let it mint a
 * workspace-bound credential. The popup asks for a pair code only when the
 * sidecar answers that it has not authorised this extension yet — once per
 * browser, after which the extension reconnects on its own; it never asks for
 * a port or token. A failed probe is cached for a few seconds so opening the
 * popup does not rescan the whole managed port range twice.
 */
async function ensureAutoPair(options) {
  const forceRePair = Boolean(options && options.forceRePair);
  const force = Boolean(options && (options.force || forceRePair));
  const staleCredential =
    typeof (options && options.staleCredential) === 'string'
      ? options.staleCredential.trim()
      : '';
  if (autoPairPromise) {
    if (
      !forceRePair ||
      (autoPairInFlightRePair && (!staleCredential || autoPairInFlightStaleCredential === staleCredential))
    ) {
      return autoPairPromise;
    }
    const prior = await autoPairPromise.catch(() => null);
    if (staleCredential && prior && prior.ok && prior.auth && prior.auth.credential && prior.auth.credential !== staleCredential) {
      return prior;
    }
  }
  const now = Date.now();
  if (!force && !forceRePair && lastAutoPairResult && now - lastAutoPairAt < 5000) {
    // A cached success is only valid while its credential is still stored: a
    // revoke or a stale-token clear can land between two popup polls.
    const cachedAuth = lastAutoPairResult.ok ? lastAutoPairResult.auth : null;
    if (!cachedAuth) {
      return lastAutoPairResult;
    }
    const cachedStored = await TrainerCapture.loadAuth();
    if (cachedStored.credential && cachedStored.baseUrl === cachedAuth.baseUrl) {
      return lastAutoPairResult;
    }
    resetAutoPairCache();
  }
  autoPairInFlightRePair = forceRePair;
  autoPairInFlightStaleCredential = staleCredential;
  autoPairPromise = (async () => {
    if (forceRePair) {
      // Drop the rejected credential before probing so re-pair always mints a
      // fresh credential (or reports needsPairing) instead of handing back the
      // stale token that just triggered 401. If another recovery already
      // rotated away from staleCredential, preserve the fresh token.
      const beforeClear = await TrainerCapture.loadAuth();
      if (!staleCredential || !beforeClear.credential || beforeClear.credential === staleCredential) {
        await TrainerCapture.clearStaleCredential();
        resetAutoPairCache();
      } else {
        return { ok: true, auth: beforeClear };
      }
    }
    const [existing, cachedStatus, disabled, home] = await Promise.all([
      TrainerCapture.loadAuth(),
      TrainerCapture.loadStatusCache(),
      chrome.storage.local.get({
        [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false
      }),
      TrainerCapture.readBrowserHome()
    ]);
    const expectedVersion = TrainerCapture.extensionVersion();
    const currentIsStandalone = isStandaloneAuth(existing, cachedStatus);
    const currentVersionMismatch = Boolean(
      expectedVersion && hasObservedStatus(cachedStatus) && !versionComparisonForStatus(cachedStatus).compatible
    );
    if (!force && disabled[TrainerCapture.STORAGE_KEYS.autoPairDisabled]) {
      // Zero-code pairing is off (an explicit revoke set this), but the learner
      // may still pair with a code. Probe without minting so the popup can
      // offer the code form instead of a dead "offline" card.
      const discovered = await TrainerCapture.discoverSidecar({
        storedBaseUrl: existing.baseUrl,
        fallbackBaseUrl: home ? home.baseUrl : ''
      });
      const preferredUrl =
        (discovered.baseUrls || []).find((url) => TrainerCapture.isVsCodeManagedBaseUrl(url)) ||
        discovered.baseUrl ||
        existing.baseUrl ||
        (home ? home.baseUrl : '');
      const needsPairing = Boolean(preferredUrl || discovered.found);
      return {
        ok: false,
        disabled: true,
        needsPairing,
        pairingBaseUrl: preferredUrl
      };
    }
    // The fast path keeps popup polls and periodic flushes cheap for a healthy
    // VS Code pairing. A standalone or version-mismatched pairing still probes
    // (throttled by lastAutoPairAt) so launching VS Code upgrades immediately.
    if (existing.credential && existing.baseUrl && !force && !currentIsStandalone && !currentVersionMismatch) {
      return { ok: true, auth: existing };
    }
    if (!existing.credential) {
      const fastSeeded = await redeemBootstrapSeed([]);
      if (fastSeeded && fastSeeded.ok) {
        return fastSeeded;
      }
    }
    const discovered = await TrainerCapture.discoverSidecar({
      storedBaseUrl: existing.baseUrl || lastPairingNeededUrl,
      fallbackBaseUrl: home ? home.baseUrl : ''
    });
    const discoveredUrls = discovered.baseUrls || [];
    let ranked = [];
    // Several VS Code windows can be open at once. Prefer live VS Code over
    // standalone, matching version over stale, and most recently focused first.
    if (discoveredUrls.length > 0) {
      const candidates = (
        await Promise.all(
          discoveredUrls.map((baseUrl) => TrainerCapture.fetchAutoPairCandidate(baseUrl))
        )
      ).filter(Boolean);
      ranked = TrainerCapture.rankAutoPairCandidates(candidates, { expectedVersion });
    }
    const liveVsCodeAvailable = hasLiveVsCodeSidecar(discoveredUrls, ranked);
    if (home && !liveVsCodeAvailable) {
      if (existing.credential && existing.workspaceId === home.workspaceId && existing.baseUrl === home.baseUrl) {
        return { ok: true, auth: existing };
      }
      let paired = await TrainerCapture.autoPairSidecar(home.baseUrl);
      if (!paired.ok && paired.needsPairing && home.seed) {
        paired = await TrainerCapture.pairSidecar(home.baseUrl, home.seed.code);
      }
      if (!paired.ok || paired.workspaceId !== home.workspaceId) {
        await recordConnection('offline');
        return { ok: false, needsPairing: paired.needsPairing || paired.reason === 'rejected', message: paired.message };
      }
      await TrainerCapture.saveWorkspaceName(home.workspaceName);
      await recordConnection('ok');
      const saved = await TrainerCapture.saveAuth(
        home.baseUrl, paired.credential, home.workspaceId, 0, paired.bindingSecret
      );
      await persistPairedSidecarStatus(paired, home.workspaceId, home.workspaceName, 'standalone');
      void ensureBackgroundEventStream({ forceRestart: true });
      return { ok: true, auth: { ...saved, workspaceName: home.workspaceName } };
    }
    const pinnedWorkspaceId = liveVsCodeAvailable
      ? String((await chrome.storage.local.get({ [TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId]: '' }))[TrainerCapture.STORAGE_KEYS.pinnedWorkspaceId] || '').trim()
      : await loadPinnedWorkspaceId();
    const pinnedCandidates = pinnedWorkspaceId
      ? ranked.filter((candidate) => candidate.workspaceId === pinnedWorkspaceId)
      : [];
    let candidateUrls = discoveredUrls;
    let attemptingVsCodeUpgrade = false;
    if (pinnedWorkspaceId) {
      // Locked: the pinned project's window is the only candidate (the
      // instance this browser already used first). A window that was
      // focused more recently never takes over.
      const alreadyWithPinned = Boolean(
        existing.credential &&
        existing.workspaceId === pinnedWorkspaceId &&
        pinnedCandidates.some((candidate) => candidate.baseUrl === existing.baseUrl)
      );
      if (alreadyWithPinned) {
        // Already paired with the pinned project's sidecar, and it is up:
        // keep that pairing. Every capture asks afresh (force), and pairing
        // again each time minted a new credential per capture — which
        // re-bootstrapped every open panel and reopened its event stream.
        return { ok: true, auth: existing };
      }
      const existingMatchesPinnedReachable = Boolean(
        existing.baseUrl &&
        discoveredUrls.includes(existing.baseUrl) &&
        (!existing.workspaceId || existing.workspaceId === pinnedWorkspaceId)
      );
      candidateUrls = [
        ...(existing.baseUrl &&
        (pinnedCandidates.some((candidate) => candidate.baseUrl === existing.baseUrl) ||
          (pinnedCandidates.length === 0 && existingMatchesPinnedReachable))
          ? [existing.baseUrl]
          : []),
        ...pinnedCandidates.map((candidate) => candidate.baseUrl)
      ].filter((url, index, all) => all.indexOf(url) === index);
    } else if (existing.credential && existing.baseUrl) {
      const existingReachable = discoveredUrls.includes(existing.baseUrl);
      const current = ranked.find((candidate) =>
        candidate.baseUrl === existing.baseUrl && candidate.workspaceId === existing.workspaceId);
      const currentCandidateStandalone = current
        ? TrainerCapture.isStandaloneCandidate(current)
        : currentIsStandalone;
      const currentCandidateVersionOk =
        !expectedVersion ||
        (current
          ? TrainerCapture.compareSidecarVersion(current.sidecarVersion, expectedVersion).compatible
          : !currentVersionMismatch);
      const lastFocus = Math.max(existing.workspaceFocusAt || 0, current?.focusAt || 0);
      const upgradeCandidates = ranked.filter((candidate) => {
        if (candidate.baseUrl === existing.baseUrl) return false;
        const candidateStandalone = TrainerCapture.isStandaloneCandidate(candidate);
        const candidateVersionOk =
          !expectedVersion ||
          TrainerCapture.compareSidecarVersion(candidate.sidecarVersion, expectedVersion).compatible;
        if (currentCandidateStandalone && !candidateStandalone) {
          return true;
        }
        if (!currentCandidateVersionOk && candidateVersionOk && (!candidateStandalone || currentCandidateStandalone)) {
          return true;
        }
        return false;
      });
      const rankedUrlsSet = new Set(ranked.map((candidate) => candidate.baseUrl));
      const unrankedManagedUrls =
        currentCandidateStandalone || !currentCandidateVersionOk
          ? discoveredUrls.filter(
              (url) =>
                url !== existing.baseUrl &&
                TrainerCapture.isVsCodeManagedBaseUrl(url) &&
                !rankedUrlsSet.has(url)
            )
          : [];
      const upgradeUrls = [
        ...upgradeCandidates.map((candidate) => candidate.baseUrl),
        ...unrankedManagedUrls
      ].filter((url, index, all) => all.indexOf(url) === index);
      // A stopped sidecar has no live focus record. Keep its known workspace
      // until it returns or another VS Code workspace gets newer host focus.
      const replacements = ranked.filter((candidate) => {
        if (candidate.workspaceId === existing.workspaceId && candidate.baseUrl !== existing.baseUrl) {
          return true;
        }
        if (candidate.workspaceId === existing.workspaceId) {
          return false;
        }
        if (!currentCandidateStandalone && TrainerCapture.isStandaloneCandidate(candidate)) {
          return false;
        }
        return candidate.focusAt > lastFocus;
      });
      if (upgradeUrls.length > 0) {
        candidateUrls = upgradeUrls;
        attemptingVsCodeUpgrade = currentCandidateStandalone;
      } else if (!existingReachable || !current) {
        const replacementUrls = replacements.map((candidate) => candidate.baseUrl);
        if (replacementUrls.length > 0) {
          candidateUrls = replacementUrls;
        } else if (!existingReachable) {
          // Live VS Code closed: fall back cleanly to standalone only; another
          // VS Code workspace with older focus must never steal offline drafts.
          candidateUrls = ranked
            .filter((candidate) =>
              candidate.baseUrl !== existing.baseUrl && TrainerCapture.isStandaloneCandidate(candidate)
            )
            .map((candidate) => candidate.baseUrl);
        } else {
          candidateUrls = [];
        }
      } else if (replacements.length && replacements[0].focusAt > lastFocus) {
        candidateUrls = [replacements[0].baseUrl];
      } else {
        if (lastFocus > existing.workspaceFocusAt) {
          await TrainerCapture.saveAuth(existing.baseUrl, existing.credential, existing.workspaceId, lastFocus);
          existing.workspaceFocusAt = lastFocus;
        }
        return { ok: true, auth: existing };
      }
    } else if (ranked.length || discoveredUrls.length) {
      const rankedVsCodeUrls = ranked
        .filter((candidate) => !TrainerCapture.isStandaloneCandidate(candidate))
        .map((candidate) => candidate.baseUrl);
      const rankedStandaloneUrls = ranked
        .filter((candidate) => TrainerCapture.isStandaloneCandidate(candidate))
        .map((candidate) => candidate.baseUrl);
      const rankedSet = new Set([...rankedVsCodeUrls, ...rankedStandaloneUrls]);
      const unrankedManagedUrls = discoveredUrls.filter(
        (url) => TrainerCapture.isVsCodeManagedBaseUrl(url) && !rankedSet.has(url)
      );
      const rememberedManaged =
        existing.baseUrl &&
        TrainerCapture.isVsCodeManagedBaseUrl(existing.baseUrl) &&
        !rankedVsCodeUrls.includes(existing.baseUrl) &&
        !unrankedManagedUrls.includes(existing.baseUrl)
          ? [existing.baseUrl]
          : [];
      const remainingUrls = discoveredUrls.filter(
        (url) => !rankedSet.has(url) && !unrankedManagedUrls.includes(url) && !rememberedManaged.includes(url)
      );
      candidateUrls = [
        ...rememberedManaged,
        ...rankedVsCodeUrls,
        ...unrankedManagedUrls,
        ...rankedStandaloneUrls,
        ...remainingUrls
      ];
    }
    let pairingNeededUrl = '';
    for (const baseUrl of candidateUrls) {
      // Do not silently fall back onto a standalone daemon when a live VS Code
      // sidecar already answered and asked for one-time pairing.
      if (
        pairingNeededUrl &&
        TrainerCapture.isVsCodeManagedBaseUrl(pairingNeededUrl) &&
        !TrainerCapture.isVsCodeManagedBaseUrl(baseUrl)
      ) {
        break;
      }
      const paired = await TrainerCapture.autoPairSidecar(baseUrl);
      if (paired.ok) {
        const matchedCandidate = ranked.find(
          (candidate) => candidate.baseUrl === baseUrl && candidate.workspaceId === paired.workspaceId
        );
        await TrainerCapture.saveWorkspaceName(paired.workspaceName);
        await chrome.storage.local.set({ [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false });
        await recordConnection('ok');
        await rememberPairingNeededUrl('');
        pairingNeededUrl = '';
        const saved = await TrainerCapture.saveAuth(
          paired.baseUrl, paired.credential, paired.workspaceId, matchedCandidate?.focusAt || 0, paired.bindingSecret
        );
        await persistPairedSidecarStatus(
          paired, paired.workspaceId, paired.workspaceName, matchedCandidate?.runtimeMode || ''
        );
        void ensureBackgroundEventStream({ forceRestart: true });
        return { ok: true, auth: { ...saved, workspaceName: paired.workspaceName } };
      }
      if (paired.needsPairing) {
        // Trainer is running and is waiting for the learner to authorise this
        // extension with a pairing code once; remember where, so the code the
        // learner pastes is redeemed against the window that asked for it.
        pairingNeededUrl = pairingNeededUrl || baseUrl;
      }
    }
    if (pinnedWorkspaceId) {
      // The lock holds even while the pinned project's window is closed:
      // no other window and no bootstrap seed stands in for it.
      if (existing.credential && existing.baseUrl && existing.workspaceId === pinnedWorkspaceId) {
        return { ok: true, auth: existing, pinnedMissing: pinnedCandidates.length === 0 };
      }
      if (pairingNeededUrl) {
        await rememberPairingNeededUrl(pairingNeededUrl);
        return { ok: false, needsPairing: true, pairingBaseUrl: pairingNeededUrl, message: dict().pairCodeHint };
      }
      await recordConnection('offline');
      return { ok: false, message: dict().autoPairFailed, pinnedMissing: true };
    }
    if (pairingNeededUrl && TrainerCapture.isVsCodeManagedBaseUrl(pairingNeededUrl)) {
      const seededVsCode = await redeemBootstrapSeed([pairingNeededUrl, ...candidateUrls]);
      if (seededVsCode && seededVsCode.ok) {
        return seededVsCode;
      }
      await rememberPairingNeededUrl(pairingNeededUrl);
      if (existing.credential && existing.baseUrl) {
        return {
          ok: true,
          auth: existing,
          needsPairing: true,
          preferVsCodeUpgrade: attemptingVsCodeUpgrade || currentIsStandalone,
          pairingBaseUrl: pairingNeededUrl,
          message: dict().pairCodeHint
        };
      }
      await recordConnection('offline');
      return {
        ok: false,
        needsPairing: true,
        pairingBaseUrl: pairingNeededUrl,
        message: dict().pairCodeHint
      };
    }
    if (existing.credential && existing.baseUrl) {
      return { ok: true, auth: existing };
    }
    const seeded = await redeemBootstrapSeed([
      pairingNeededUrl,
      ...candidateUrls,
      ...discoveredUrls
    ]);
    if (seeded && seeded.ok) {
      return seeded;
    }
    await recordConnection('offline');
    if (pairingNeededUrl) {
      await rememberPairingNeededUrl(pairingNeededUrl);
      return {
        ok: false,
        needsPairing: true,
        pairingBaseUrl: pairingNeededUrl,
        message: dict().pairCodeHint
      };
    }
    return { ok: false, message: dict().autoPairFailed };
  })()
    .then((result) => {
      lastAutoPairAt = Date.now();
      lastAutoPairResult = result;
      return result;
    })
    .finally(() => {
      autoPairPromise = null;
      autoPairInFlightRePair = false;
      autoPairInFlightStaleCredential = '';
    });
  return autoPairPromise;
}

/**
 * One-time authorisation: the learner pastes the pairing code Trainer shows,
 * this extension redeems it, and the sidecar remembers this extension's origin
 * so every later connection is zero-code.
 */
async function pairWithCode(rawCode) {
  const secret = TrainerCapture.normalizePairSecret(rawCode);
  if (!secret) {
    return { ok: false, reason: 'invalid_code', message: dict().pairInvalidCode };
  }
  const [auth, home, askedForTheCode] = await Promise.all([
    TrainerCapture.loadAuth(),
    TrainerCapture.readBrowserHome(),
    loadPairingNeededUrl()
  ]);
  // A service worker is torn down whenever it goes idle, so the sidecar that
  // asked for the code is read back from storage. Prefer live VS Code ports
  // ahead of a cached standalone fallback so a VS Code pairing code always
  // reaches VS Code even when `browser-home.json` is installed on disk.
  const discovered = await TrainerCapture.discoverSidecar({
    storedBaseUrl: askedForTheCode || auth.baseUrl,
    fallbackBaseUrl: home ? home.baseUrl : ''
  });
  const discoveredUrls = Array.isArray(discovered.baseUrls) ? discovered.baseUrls : [];
  const managedUrls = discoveredUrls.filter((url) => TrainerCapture.isVsCodeManagedBaseUrl(url));
  const fallbackUrls = discoveredUrls.filter((url) => !TrainerCapture.isVsCodeManagedBaseUrl(url));
  const candidateUrls = [
    ...new Set(
      [
        askedForTheCode,
        auth.baseUrl && TrainerCapture.isVsCodeManagedBaseUrl(auth.baseUrl) ? auth.baseUrl : '',
        ...managedUrls,
        auth.baseUrl,
        home ? home.baseUrl : '',
        ...fallbackUrls,
        discovered.baseUrl
      ].filter(Boolean)
    )
  ];
  for (const baseUrl of candidateUrls) {
    const paired = await TrainerCapture.pairSidecar(baseUrl, secret);
    if (paired.ok) {
      if (paired.workspaceName) await TrainerCapture.saveWorkspaceName(paired.workspaceName);
      await chrome.storage.local.set({ [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false });
      await recordConnection('ok');
      await rememberPairingNeededUrl('');
      resetAutoPairCache();
      const saved = await TrainerCapture.saveAuth(
        paired.baseUrl, paired.credential, paired.workspaceId, Date.now(), paired.bindingSecret
      );
      await persistPairedSidecarStatus(paired, paired.workspaceId, paired.workspaceName, '');
      void ensureBackgroundEventStream({ forceRestart: true });
      return { ok: true, auth: saved, workspaceName: paired.workspaceName || '' };
    }
    if (paired.reason === 'rejected' && paired.status !== 404) {
      // Expired, locked out or malformed: no other window will take it either.
      return { ok: false, reason: 'rejected', message: paired.message };
    }
  }
  return { ok: false, reason: 'rejected', message: dict().pairCodeRejected };
}

async function buildState(options) {
  const skipAutoPair = Boolean(options && options.skipAutoPair);
  let auth = await TrainerCapture.loadAuth();
  const initialCached = await TrainerCapture.loadStatusCache();
  let auto = null;
  if (!skipAutoPair && (!auth.credential || !auth.baseUrl || isStandaloneAuth(auth, initialCached))) {
    auto = await ensureAutoPair();
    if (auto.ok && auto.auth) {
      auth = auto.auth;
    }
  }
  const [cached, queue, drafts, history, targetDir, notice, connection, storedWorkspaceName] =
    await Promise.all([
      TrainerCapture.loadStatusCache(),
      TrainerCapture.loadQueue(),
      TrainerCapture.loadDraftQueue(),
      TrainerCapture.loadHistory(),
      TrainerCapture.loadTargetDir(),
      TrainerCapture.loadNotice(),
      TrainerCapture.loadConnection(),
      TrainerCapture.loadWorkspaceName()
    ]);
  const disabledState = await chrome.storage.local.get({
    [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: false,
    [TrainerCapture.STORAGE_KEYS.openPanelOnActionClick]: false
  });
  const autoPairDisabled = Boolean(
    disabledState[TrainerCapture.STORAGE_KEYS.autoPairDisabled]
  );
  const openPanelOnActionClick = Boolean(
    disabledState[TrainerCapture.STORAGE_KEYS.openPanelOnActionClick]
  );
  const paired = Boolean(auth.credential && auth.baseUrl);
  // Trainer is running but has not authorised this extension yet: the popup
  // offers the one-time pairing code instead of a bare "not running".
  const needsPairing = Boolean(
    auto && auto.needsPairing && (!paired || auto.preferVsCodeUpgrade)
  );
  const runtimeMode = effectiveRuntimeMode(auth, cached);
  const versionCheck = paired && hasObservedStatus(cached) ? versionComparisonForStatus(cached) : null;
  const versionMismatch = Boolean(versionCheck && !versionCheck.compatible);
  const pendingUpdate =
    paired && hasObservedStatus(cached)
      ? await inspectPendingUnpackedUpdate(cached)
      : { pending: false, targetVersion: '' };
  const effectiveNotice =
    notice || (versionMismatch ? TrainerCapture.formatVersionMismatchNotice(versionCheck, dict()) : '');
  const unscopedCount =
    queue.filter((entry) => !entry.workspaceId).length +
    drafts.filter((entry) => !entry.workspaceId).length;
  const fencedCount =
    queue.filter((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)).length +
    drafts.filter((entry) => !entry.workspaceId || (auth.workspaceId && entry.workspaceId !== auth.workspaceId)).length;
  return {
    paired,
    needsPairing,
    autoPairDisabled,
    openPanelOnActionClick,
    pinnedWorkspaceId: await loadPinnedWorkspaceId(),
    pinnedWorkspaceName: await loadPinnedWorkspaceName(),
    // 'connected' is only asserted from an actual sidecar answer.
    connected: paired && connection === 'ok',
    offline: !paired || connection === 'offline',
    baseUrl: auth.baseUrl,
    runtimeMode,
    sidecarVersion: (cached && cached.sidecarVersion) || '',
    extensionVersion: TrainerCapture.extensionVersion(),
    versionMismatch,
    versionStatus: versionCheck ? versionCheck.state : 'unknown',
    autoUpdatePending: Boolean(pendingUpdate.pending),
    autoUpdateVersion: pendingUpdate.pending ? pendingUpdate.targetVersion || '' : '',
    workspaceName:
      auth.workspaceName ||
      (cached && cached.workspaceName) ||
      storedWorkspaceName ||
      '',
    libraryCount: cached.libraryCount,
    // The sidecar owns the download target: the library folder that belongs
    // to this project. The popup never types a path.
    downloadTarget: (cached && cached.downloadTarget) || '',
    targetDir: targetDir || TrainerCapture.DEFAULT_TARGET_DIR,
    queueCount: queue.length + drafts.length,
    unscopedCount,
    fencedCount,
    queue: queue.slice(),
    drafts: drafts.slice(),
    history: history.slice(0, TrainerCapture.LIMITS.historyDisplay),
    notice: effectiveNotice
  };
}

/**
 * Find another reachable Trainer window that accepts this extension's stored
 * credential. A second VS Code window answers /health too, but it will reject
 * a credential minted by a sibling instance (401) — switching to it blindly
 * turns a real "Trainer is offline" case into "credential invalid".
 */
async function findPairedBaseUrl(auth) {
  const home = await TrainerCapture.readBrowserHome();
  const rediscovered = await TrainerCapture.discoverSidecar({
    storedBaseUrl: auth.baseUrl,
    fallbackBaseUrl: home ? home.baseUrl : ''
  });
  const candidates = Array.isArray(rediscovered.baseUrls) && rediscovered.baseUrls.length
    ? rediscovered.baseUrls
    : (rediscovered.baseUrl ? [rediscovered.baseUrl] : []);
  for (const baseUrl of candidates) {
    if (!baseUrl || baseUrl === auth.baseUrl) continue;
    const probe = await TrainerCapture.fetchStatus(baseUrl, auth.credential);
    if (probe.ok) return baseUrl;
  }
  return '';
}

async function fetchStatusWithRecovery(auth) {
  let result = await TrainerCapture.fetchStatus(auth.baseUrl, auth.credential);
  if (result.ok) {
    return result;
  }
  // A 401 is "reachable, wrong identity": another window may own this port.
  // Only switching to an instance that validates the credential counts.
  if (result.unauthorized) {
    const recoveredBaseUrl = await findPairedBaseUrl(auth);
    if (recoveredBaseUrl && recoveredBaseUrl !== auth.baseUrl) {
      await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
      return TrainerCapture.fetchStatus(recoveredBaseUrl, auth.credential);
    }
    return result;
  }
  if (!result.transportError) {
    return result;
  }
  const recoveredBaseUrl = await findPairedBaseUrl(auth);
  if (!recoveredBaseUrl) {
    return result;
  }
  await TrainerCapture.saveAuth(recoveredBaseUrl, auth.credential, auth.workspaceId);
  result = await TrainerCapture.fetchStatus(recoveredBaseUrl, auth.credential);
  return result;
}

async function refreshState() {
  let auth = await TrainerCapture.loadAuth();
  const cached = await TrainerCapture.loadStatusCache();
  let triedUpgrade = false;
  const needsUpgradeCheck =
    !auth.credential ||
    !auth.baseUrl ||
    isStandaloneAuth(auth, cached) ||
    (hasObservedStatus(cached) && !versionComparisonForStatus(cached).compatible);
  if (needsUpgradeCheck) {
    triedUpgrade = true;
    const auto = await ensureAutoPair({ force: Boolean(auth.credential && auth.baseUrl) });
    if (auto.ok && auto.auth) {
      auth = auto.auth;
    }
  }
  if (!auth.credential || !auth.baseUrl) {
    await recordConnection('offline');
    await updateBadge();
    return buildState();
  }
  let result = await fetchStatusWithRecovery(auth);
  if (result.ok) {
    const liveStatus = TrainerCapture.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status)
    });
    const liveVersionCheck = versionComparisonForStatus(liveStatus);
    if (!triedUpgrade && (isStandaloneAuth(auth, liveStatus) || !liveVersionCheck.compatible)) {
      triedUpgrade = true;
      const upgraded = await ensureAutoPair({ force: true });
      if (upgraded.ok && upgraded.auth && upgraded.auth.baseUrl !== auth.baseUrl) {
        auth = upgraded.auth;
        const switched = await fetchStatusWithRecovery(auth);
        if (switched.ok) {
          result = switched;
        }
      }
    }
  }
  if (result.ok) {
    const finalStatus = TrainerCapture.normalizeStatusPayload({
      ...result.status,
      runtimeMode: effectiveRuntimeMode(auth, result.status)
    });
    await TrainerCapture.saveStatusCache(finalStatus);
    // Keep the pinned identity in sync with the instance that actually
    // accepted the credential (T-0008): a re-pair or migration updates it.
    const authoritativeWorkspaceId = String(finalStatus.workspaceId || '').trim();
    if (authoritativeWorkspaceId && authoritativeWorkspaceId !== auth.workspaceId) {
      await TrainerCapture.saveAuth(auth.baseUrl, auth.credential, authoritativeWorkspaceId);
    }
    const finalVersionCheck = versionComparisonForStatus(finalStatus);
    if (!finalVersionCheck.compatible) {
      await TrainerCapture.saveNotice(
        TrainerCapture.formatVersionMismatchNotice(finalVersionCheck, dict())
      );
    } else {
      await TrainerCapture.clearNotice();
    }
    await recordConnection('ok');
    await maybeAutoReloadUnpackedExtension(finalStatus, { deferIfUiOpen: true });
  } else if (result.unauthorized) {
    // Drop the rejected credential so the UI accurately reflects `paired: false`
    // and prompts/re-pairs instead of looking paired with an invalid token.
    await TrainerCapture.clearStaleCredential();
    resetAutoPairCache();
    await TrainerCapture.saveNotice(result.message);
    await recordConnection('offline');
  } else {
    await recordConnection('offline');
  }
  await flushQueue({ notify: true });
  return buildState();
}

// --------------------------------------------------------------- actions ----

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs && tabs.length ? tabs[0] : null;
}

async function captureActiveTab(settings) {
  const options = settings || {};
  const copy = dict();
  const tab = await activeTab();
  const url = tab && tab.url ? String(tab.url).trim() : '';
  if (!TrainerCapture.httpUrlOnly(url)) {
    const message = copy.captureNoUrl;
    await notifyResult(copy.notifyFailedTitle, message, '');
    return { status: 'failed', message, deepLink: '' };
  }
  const kind = TrainerCapture.detectKind(url);
  const download = options.download === true;
  if (download && !TrainerCapture.supportsDownload(kind)) {
    const message = copy.downloadUnsupported;
    await notifyResult(copy.notifyFailedTitle, message, '');
    return { status: 'failed', message, deepLink: '' };
  }
  return runCapture({
    url,
    kind,
    title: tab && tab.title ? String(tab.title).trim() : '',
    download,
    targetDir: download ? String(options.targetDir || '') : ''
  });
}

async function revokePairing() {
  const auth = await TrainerCapture.loadAuth();
  let remote = { ok: false };
  if (auth.baseUrl && auth.credential) {
    remote = await TrainerCapture.revokePairing(auth.baseUrl, auth.credential);
  }
  if (typeof stopBackgroundEventStream === 'function') stopBackgroundEventStream();
  await TrainerCapture.clearAuth();
  resetAutoPairCache();
  await chrome.storage.local.set({
    [TrainerCapture.STORAGE_KEYS.autoPairDisabled]: true
  });
  // Preserve pending captures and drafts across revokePairing(): workspace
  // fencing ensures items captured for workspace A cannot leak into B on
  // re-pair, while re-pairing A resumes delivery without losing learner work.
  await recordConnection('unknown');
  await updateBadge();
  const message = remote.ok ? dict().pairRevokeDone : dict().pairRevokeLocalOnly;
  return { ok: true, remoteOk: remote.ok, message };
}

/** Queue manager: drop one pending capture (task 三). */
