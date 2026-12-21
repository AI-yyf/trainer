import { normalizeProviderProtocol } from "./providerProtocols";
import { stripHostLastTestSecrets } from "./hostLastTestGovernance";

type SettingsCapabilityName = "tools" | "streaming" | "thinking" | "vision";

type SettingsLastTestScope = {
  workspaceId?: string;
  providerProfileId?: string;
  baseUrl?: string;
  protocol?: string;
  model?: string;
};

type SettingsCapabilityEvidenceLike = {
  name?: string;
  declared?: boolean;
  observed?: boolean | null;
  state?: string;
};

type SettingsLastTestLike = {
  workspaceId?: string;
  profileId?: string;
  providerProfileId?: string;
  ok?: boolean;
  status?: string;
  detail?: string;
  checkedAt?: string;
  providerName?: string;
  baseUrl?: string;
  model?: string;
  errorCategory?: string;
  retryable?: boolean;
  responseLanguage?: string;
  toolsReady?: boolean;
  toolProbeStatus?: string;
  streamingReady?: boolean;
  streamProbeStatus?: string;
  thinkingReady?: boolean;
  thinkingProbeStatus?: string;
  visionReady?: boolean;
  visionProbeStatus?: string;
  capabilityEvidence?: SettingsCapabilityEvidenceLike[];
  protocol?: string;
};

type SettingsCapabilityTruth = {
  toolsReady: boolean;
  streamingReady: boolean;
  thinkingReady: boolean;
  visionReady: boolean;
};

type SettingsCapabilitySurfaceStatus =
  | "never_tested"
  | "failed"
  | "unknown_protocol"
  | "live";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function evidenceName(name: SettingsCapabilityName): string[] {
  if (name === "streaming") {
    return ["streaming", "stream"];
  }
  return [name];
}

function findEvidence(
  lastTest: SettingsLastTestLike | undefined,
  name: SettingsCapabilityName,
): SettingsCapabilityEvidenceLike | undefined {
  const aliases = evidenceName(name);
  return lastTest?.capabilityEvidence?.find((entry) => {
    const entryName = text(entry.name).toLowerCase();
    return aliases.includes(entryName);
  });
}

function readyFlag(lastTest: SettingsLastTestLike, name: SettingsCapabilityName): boolean {
  if (name === "tools") {
    return lastTest.toolsReady === true;
  }
  if (name === "streaming") {
    return lastTest.streamingReady === true;
  }
  if (name === "thinking") {
    return lastTest.thinkingReady === true;
  }
  return lastTest.visionReady === true;
}

function probeStatus(lastTest: SettingsLastTestLike, name: SettingsCapabilityName): string {
  if (name === "tools") {
    return text(lastTest.toolProbeStatus).toLowerCase();
  }
  if (name === "streaming") {
    return text(lastTest.streamProbeStatus).toLowerCase();
  }
  if (name === "thinking") {
    return text(lastTest.thinkingProbeStatus).toLowerCase();
  }
  return text(lastTest.visionProbeStatus).toLowerCase();
}

function normUrl(value: string | undefined): string {
  return text(value).replace(/\/+$/, "").toLowerCase();
}

export function selectScopedSettingsLastTest<T extends SettingsLastTestLike>(
  lastTest: T | undefined,
  scope: SettingsLastTestScope,
): T | undefined {
  if (!lastTest) {
    return undefined;
  }
  const scopeProfileId = text(scope.providerProfileId);
  const recordProfileId = text(lastTest.profileId ?? lastTest.providerProfileId);
  if (scopeProfileId && (!recordProfileId || recordProfileId !== scopeProfileId)) {
    return undefined;
  }
  const scopeBaseUrl = normUrl(scope.baseUrl);
  const recordBaseUrl = normUrl(lastTest.baseUrl);
  if (scopeBaseUrl && recordBaseUrl && scopeBaseUrl !== recordBaseUrl) {
    return undefined;
  }
  const scopeProtocol = text(scope.protocol).toLowerCase();
  const recordProtocol = text(lastTest.protocol).toLowerCase();
  if (scopeProtocol && recordProtocol && scopeProtocol !== recordProtocol) {
    return undefined;
  }
  // Reuse verified probe results across workspaces when the caller identifies
  // the same provider profile/endpoint; fall back to workspaceId matching when
  // no profile/endpoint identity was supplied.
  const endpointMatched =
    Boolean(scopeProfileId && recordProfileId && scopeProfileId === recordProfileId) ||
    Boolean(scopeBaseUrl && recordBaseUrl && scopeBaseUrl === recordBaseUrl && scopeProtocol && recordProtocol);
  if (!endpointMatched) {
    const scopeWorkspaceId = text(scope.workspaceId);
    const recordWorkspaceId = text(lastTest.workspaceId);
    if (!scopeWorkspaceId || !recordWorkspaceId || recordWorkspaceId !== scopeWorkspaceId) {
      return undefined;
    }
  }
  return stripHostLastTestSecrets({ ...(lastTest as Record<string, unknown>) }) as T;
}

export function settingsProtocolIsKnown(protocol: string | undefined): boolean {
  return Boolean(normalizeProviderProtocol(protocol));
}

export function settingsLastTestAllowsChips(
  lastTest: SettingsLastTestLike | undefined,
  scope: SettingsLastTestScope,
): boolean {
  const scoped = selectScopedSettingsLastTest(lastTest, scope);
  if (!scoped || scoped.ok !== true) {
    return false;
  }
  // Fail-closed: missing/empty protocol is unknown — never promote chips or tools_ready.
  if (!settingsProtocolIsKnown(text(scoped.protocol))) {
    return false;
  }
  return true;
}

export function settingsCapabilityIsReady(
  lastTest: SettingsLastTestLike | undefined,
  name: SettingsCapabilityName,
  scope: SettingsLastTestScope,
): boolean {
  if (!settingsLastTestAllowsChips(lastTest, scope)) {
    return false;
  }
  const scoped = selectScopedSettingsLastTest(lastTest, scope);
  if (!scoped) {
    return false;
  }
  const evidence = findEvidence(scoped, name);
  return (
    readyFlag(scoped, name) &&
    probeStatus(scoped, name) === "verified" &&
    evidence?.state === "verified" &&
    evidence.observed === true
  );
}

export function scopedSettingsCapabilityTruth(
  lastTest: SettingsLastTestLike | undefined,
  scope: SettingsLastTestScope,
): SettingsCapabilityTruth {
  return {
    toolsReady: settingsCapabilityIsReady(lastTest, "tools", scope),
    streamingReady: settingsCapabilityIsReady(lastTest, "streaming", scope),
    thinkingReady: settingsCapabilityIsReady(lastTest, "thinking", scope),
    visionReady: settingsCapabilityIsReady(lastTest, "vision", scope),
  };
}

export function settingsCapabilitySurfaceStatus(
  lastTest: SettingsLastTestLike | undefined,
  scope: SettingsLastTestScope,
  protocol?: string,
): SettingsCapabilitySurfaceStatus {
  const currentProtocol = text(protocol) || text(lastTest?.protocol);
  if (currentProtocol && !settingsProtocolIsKnown(currentProtocol)) {
    return "unknown_protocol";
  }
  const scoped = selectScopedSettingsLastTest(lastTest, scope);
  if (!scoped) {
    return "never_tested";
  }
  if (scoped.ok !== true) {
    return "failed";
  }
  // Live ok last-test still needs a known protocol before chips are honest.
  if (!settingsProtocolIsKnown(text(scoped.protocol) || currentProtocol)) {
    return "unknown_protocol";
  }
  return settingsLastTestAllowsChips(scoped, scope) ? "live" : "never_tested";
}

export function settingsCapabilityChipsVisible(
  lastTest: SettingsLastTestLike | undefined,
  scope: SettingsLastTestScope,
  protocol?: string,
): boolean {
  return settingsCapabilitySurfaceStatus(lastTest, scope, protocol) === "live";
}
