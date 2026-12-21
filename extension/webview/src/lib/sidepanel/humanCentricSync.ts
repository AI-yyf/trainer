import { normalizeUserRelationshipMaturity } from "../../../../../shared/src/models";
import {
  asRecord,
  mergeCanonicalUserProfile,
  normalizeCrossDomainCapabilityOverview,
  normalizeGlobalUserProfile,
  normalizeIdentityFilesSnapshot,
  normalizePersonalMemoryItems,
} from "../../../../../shared/src/snapshotMapper";
import type { BootstrapData } from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import type { BrowserPairedAuth, SidePanelCoreServices, SidePanelMutableState } from "./types";

export interface HumanCentricSync {
  hydrateHumanCentricUserData: (
    auth: BrowserPairedAuth,
    base: BootstrapData,
  ) => Promise<Partial<BootstrapData>>;
  syncHumanCentricUserData: (auth: BrowserPairedAuth) => Promise<void>;
  executeUserApi: (
    path: string,
    request: { method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: Record<string, unknown>; failMessage: string },
  ) => Promise<void>;
}

export function createHumanCentricSync(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
  fetchBootstrapSnapshot: (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
  ) => Promise<BootstrapData | undefined>,
): HumanCentricSync {
  const hydrateHumanCentricUserData = async (
    auth: BrowserPairedAuth,
    base: BootstrapData,
  ): Promise<Partial<BootstrapData>> => {
    const [profileJson, memoryJson, identityJson, capabilityJson] = await Promise.all(
      [
        "/v1/learning/user?section=profile",
        "/v1/learning/user?section=memory",
        "/v1/learning/user?section=identity_files&include_content=true",
        "/v1/learning/user?section=capability",
      ].map((path) => authClient.fetchSidecarJson(auth, path, { cache: "no-store" })),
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
    if (!state.latestBootstrap) {
      await fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
      return;
    }
    const patch = await hydrateHumanCentricUserData(auth, state.latestBootstrap);
    state.latestBootstrap = {
      ...state.latestBootstrap,
      ...patch,
      memory: patch.memory ?? state.latestBootstrap.memory,
    };
    services.emitStatePatch(patch, auth.workspaceId);
  };

  const executeUserApi = async (
    path: string,
    request: { method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: Record<string, unknown>; failMessage: string },
  ): Promise<void> => {
    const auth = await authClient.requirePairedAuth();
    if (!auth) return;
    const response = await authClient.fetchSidecar(auth, path, {
      method: request.method,
      ...(request.body !== undefined ? { body: request.body } : {}),
    });
    if (!response?.ok) {
      services.emitOperationStatus("error", authClient.formatHttpFailure(request.failMessage, response));
      return;
    }
    await syncHumanCentricUserData(auth);
    services.emitOperationStatus("success", "OK");
  };

  return {
    hydrateHumanCentricUserData,
    syncHumanCentricUserData,
    executeUserApi,
  };
}
