import type { AutoPairCandidate, PairedAuth } from "../types/capture";
import { getTC } from "./state";

export interface CandidateSelectionResult {
  candidateUrls: string[];
  attemptingVsCodeUpgrade: boolean;
  pinnedCandidates: AutoPairCandidate[];
}

export function selectAutoPairCandidateUrls(input: {
  existing: PairedAuth;
  ranked: AutoPairCandidate[];
  discoveredUrls: string[];
  pinnedWorkspaceId: string;
  expectedVersion: string;
  currentIsStandalone: boolean;
  currentVersionMismatch: boolean;
}): CandidateSelectionResult {
  const tc = getTC();
  const { existing, ranked, discoveredUrls, pinnedWorkspaceId, expectedVersion, currentIsStandalone, currentVersionMismatch } = input;
  const pinnedCandidates = pinnedWorkspaceId
    ? ranked.filter((candidate) => candidate.workspaceId === pinnedWorkspaceId)
    : [];
  let candidateUrls = discoveredUrls;
  let attemptingVsCodeUpgrade = false;

  if (pinnedWorkspaceId) {
    const existingMatchesPinnedReachable = Boolean(
      existing.baseUrl &&
        discoveredUrls.includes(existing.baseUrl) &&
        (!existing.workspaceId || existing.workspaceId === pinnedWorkspaceId),
    );
    candidateUrls = [
      ...(existing.baseUrl &&
      (pinnedCandidates.some((candidate) => candidate.baseUrl === existing.baseUrl) ||
        (pinnedCandidates.length === 0 && existingMatchesPinnedReachable))
        ? [existing.baseUrl]
        : []),
      ...pinnedCandidates.map((candidate) => candidate.baseUrl),
    ].filter((url, index, all) => all.indexOf(url) === index);
    return { candidateUrls, attemptingVsCodeUpgrade, pinnedCandidates };
  }

  if (existing.credential && existing.baseUrl) {
    const existingReachable = discoveredUrls.includes(existing.baseUrl);
    const current = ranked.find(
      (candidate) => candidate.baseUrl === existing.baseUrl && candidate.workspaceId === existing.workspaceId,
    );
    const currentCandidateStandalone = current ? tc.isStandaloneCandidate(current) : currentIsStandalone;
    const currentCandidateVersionOk =
      !expectedVersion ||
      (current
        ? tc.compareSidecarVersion(current.sidecarVersion, expectedVersion).compatible
        : !currentVersionMismatch);
    const lastFocus = Math.max(existing.workspaceFocusAt || 0, current?.focusAt || 0);
    const upgradeCandidates = ranked.filter((candidate) => {
      if (candidate.baseUrl === existing.baseUrl) return false;
      const candidateStandalone = tc.isStandaloneCandidate(candidate);
      const candidateVersionOk =
        !expectedVersion ||
        tc.compareSidecarVersion(candidate.sidecarVersion, expectedVersion).compatible;
      if (currentCandidateStandalone && !candidateStandalone) return true;
      if (!currentCandidateVersionOk && candidateVersionOk && (!candidateStandalone || currentCandidateStandalone)) {
        return true;
      }
      return false;
    });
    const rankedUrlsSet = new Set(ranked.map((candidate) => candidate.baseUrl));
    const unrankedManagedUrls =
      currentCandidateStandalone || !currentCandidateVersionOk
        ? discoveredUrls.filter(
            (url) => url !== existing.baseUrl && tc.isVsCodeManagedBaseUrl(url) && !rankedUrlsSet.has(url),
          )
        : [];
    const upgradeUrls = [
      ...upgradeCandidates.map((candidate) => candidate.baseUrl),
      ...unrankedManagedUrls,
    ].filter((url, index, all) => all.indexOf(url) === index);
    const replacements = ranked.filter((candidate) => {
      if (candidate.workspaceId === existing.workspaceId && candidate.baseUrl !== existing.baseUrl) return true;
      if (candidate.workspaceId === existing.workspaceId) return false;
      if (!currentCandidateStandalone && tc.isStandaloneCandidate(candidate)) return false;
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
        candidateUrls = ranked
          .filter((candidate) => candidate.baseUrl !== existing.baseUrl && tc.isStandaloneCandidate(candidate))
          .map((candidate) => candidate.baseUrl);
      } else {
        candidateUrls = [];
      }
    } else if (replacements.length && replacements[0].focusAt > lastFocus) {
      candidateUrls = [replacements[0].baseUrl];
    } else {
      candidateUrls = [];
    }
    return { candidateUrls, attemptingVsCodeUpgrade, pinnedCandidates };
  }

  if (ranked.length || discoveredUrls.length) {
    const rankedVsCodeUrls = ranked
      .filter((candidate) => !tc.isStandaloneCandidate(candidate))
      .map((candidate) => candidate.baseUrl);
    const rankedStandaloneUrls = ranked
      .filter((candidate) => tc.isStandaloneCandidate(candidate))
      .map((candidate) => candidate.baseUrl);
    const rankedSet = new Set([...rankedVsCodeUrls, ...rankedStandaloneUrls]);
    const unrankedManagedUrls = discoveredUrls.filter(
      (url) => tc.isVsCodeManagedBaseUrl(url) && !rankedSet.has(url),
    );
    const rememberedManaged =
      existing.baseUrl &&
      tc.isVsCodeManagedBaseUrl(existing.baseUrl) &&
      !rankedVsCodeUrls.includes(existing.baseUrl) &&
      !unrankedManagedUrls.includes(existing.baseUrl)
        ? [existing.baseUrl]
        : [];
    const remainingUrls = discoveredUrls.filter(
      (url) => !rankedSet.has(url) && !unrankedManagedUrls.includes(url) && !rememberedManaged.includes(url),
    );
    candidateUrls = [
      ...rememberedManaged,
      ...rankedVsCodeUrls,
      ...unrankedManagedUrls,
      ...rankedStandaloneUrls,
      ...remainingUrls,
    ];
  }
  return { candidateUrls, attemptingVsCodeUpgrade, pinnedCandidates };
}
