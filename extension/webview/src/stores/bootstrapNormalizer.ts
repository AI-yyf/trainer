import { stripProviderSnapshotSecrets } from "../../../../shared/src/hostLastTestGovernance";
import { normalizeLatestTokenUsage } from "../../../../shared/src/snapshotMapper";
import {
  formalPlanIdentityIsLive,
  normalizeWorkspaceProjection,
  resolveProjectionAuthority,
} from "../../../../shared/src/workspaceRecoveryGovernance";
import { createNeutralBootstrapData } from "../lib/neutralBootstrap";
import { sanitizeVisibleData } from "../lib/visibleText";
import { inVsCodeWebview } from "../lib/vscode";
import type {
  BootstrapData,
  ComposerLanguage,
  PersistedWorkbenchState,
  ProviderConfigView,
  ProviderSummary,
  StageMaterialItem,
} from "../lib/types";
import { normalizeTeachingStyle } from "../lib/types";
import { defaultPersistedLayout } from "./layoutPersistence";
import type { WorkbenchBootstrapInput, WorkbenchBootstrapState } from "./types";

export function buildNeutralBootstrapData(): WorkbenchBootstrapState {
  return {
    ...createNeutralBootstrapData(inVsCodeWebview() ? "starting" : "offline"),
    hasFormalPlan: false,
  };
}

/** The connection summary is a projection of the single ProviderFacts record. */
export function providerSummaryFromFacts(facts: ProviderConfigView): ProviderSummary {
  return {
    name: facts.name,
    model: facts.model,
    capabilities: facts.capabilities,
    protocol: facts.protocol,
    protocolFamily: facts.protocolFamily,
  };
}

export function normalizeBootstrapData(
  value: WorkbenchBootstrapInput | undefined,
  fallbackState: WorkbenchBootstrapState = buildNeutralBootstrapData(),
): WorkbenchBootstrapState {
  const fallback = fallbackState;
  const source = sanitizeVisibleData(value ?? {}) as WorkbenchBootstrapInput;
  const workspaceSettings = source.memory?.workspace;
  const fallbackWorkspaceSettings = fallback.memory.workspace;
  const fallbackMemoryEvidence =
    "memoryEvidence" in fallback.memory && Array.isArray(fallback.memory.memoryEvidence)
      ? fallback.memory.memoryEvidence.filter((item): item is string => typeof item === "string")
      : [];
  const memoryEvidence = Array.isArray(source.memory?.memoryEvidence)
    ? source.memory.memoryEvidence.filter((item): item is string => typeof item === "string")
    : fallbackMemoryEvidence;
  const hasProjectionField = Object.prototype.hasOwnProperty.call(source, "workspaceProjection");
  const workspaceProjection = hasProjectionField
    ? normalizeWorkspaceProjection(source.workspaceProjection)
    : fallback.workspaceProjection;
  const projectionAuthority = resolveProjectionAuthority({
    projection: workspaceProjection,
    planId: source.plan?.id ?? fallback.plan.id,
  });
  const hasFormalPlan =
    projectionAuthority.formalPlanLiveOverride !== undefined
      ? projectionAuthority.formalPlanLiveOverride
      : source.plan === null
        ? false
        : source.plan !== undefined
          ? formalPlanIdentityIsLive(source.plan)
          : typeof source.hasFormalPlan === "boolean"
            ? source.hasFormalPlan
            : fallback.hasFormalPlan;

  const mergedProviderConfig = {
    ...fallback.providerConfig,
    ...(source.providerConfig ?? {}),
    capabilities: {
      ...fallback.providerConfig.capabilities,
      ...(source.providerConfig?.capabilities ?? {}),
    },
  };

  const hasLatestTokenUsageField =
    Object.prototype.hasOwnProperty.call(source, "latestTokenUsage") ||
    Object.prototype.hasOwnProperty.call(source, "latest_token_usage");
  const normalizedLatestTokenUsage = normalizeLatestTokenUsage(
    source.latestTokenUsage ?? source.latest_token_usage,
  );
  const nextConversation = Array.isArray(source.conversation)
    ? source.conversation
    : fallback.conversation;
  const resolvedLatestTokenUsage = hasLatestTokenUsageField
    ? normalizedLatestTokenUsage
    : nextConversation.length === 0
      ? undefined
      : fallback.latestTokenUsage;

  return {
    ...fallback,
    ...source,
    latestTokenUsage: resolvedLatestTokenUsage,
    workspaceProjection,
    workspaceTrainingState:
      source.workspaceTrainingState ?? fallback.workspaceTrainingState,
    connection: {
      ...fallback.connection,
      ...(source.connection ?? {}),
      state:
        source.connection?.state === "connected" ||
        source.connection?.state === "starting" ||
        source.connection?.state === "offline"
          ? source.connection.state
          : fallback.connection.state,
      provider: providerSummaryFromFacts(mergedProviderConfig),
    },
    providerConfig: mergedProviderConfig,
    liveContext: {
      ...fallback.liveContext,
      ...(source.liveContext ?? {}),
      recentFiles: source.liveContext?.recentFiles ?? fallback.liveContext.recentFiles,
      recentEditedFiles:
        source.liveContext?.recentEditedFiles ?? fallback.liveContext.recentEditedFiles,
      relatedFiles: source.liveContext?.relatedFiles ?? fallback.liveContext.relatedFiles,
    },
    profile: {
      ...fallback.profile,
      ...(source.profile ?? {}),
      goals: source.profile?.goals ?? fallback.profile.goals,
      focusAreas: source.profile?.focusAreas ?? fallback.profile.focusAreas,
    },
    globalUserProfile: source.globalUserProfile ?? fallback.globalUserProfile,
    userRelationshipMaturity:
      source.userRelationshipMaturity ?? fallback.userRelationshipMaturity,
    plan: {
      ...fallback.plan,
      ...(source.plan ?? {}),
      stages: source.plan?.stages ?? fallback.plan.stages,
    },
    hasFormalPlan,
    task: {
      ...fallback.task,
      ...(source.task ?? {}),
      constraints: source.task?.constraints ?? fallback.task.constraints,
      acceptanceCriteria:
        source.task?.acceptanceCriteria ?? fallback.task.acceptanceCriteria,
    },
    evaluation: {
      ...fallback.evaluation,
      ...(source.evaluation ?? {}),
      checks: source.evaluation?.checks ?? fallback.evaluation.checks,
    },
    memory: {
      ...fallback.memory,
      ...(source.memory ?? {}),
      weakSpots: source.memory?.weakSpots ?? fallback.memory.weakSpots,
      recentWins: source.memory?.recentWins ?? fallback.memory.recentWins,
      dueReviews: source.memory?.dueReviews ?? fallback.memory.dueReviews,
      teachingObservations:
        source.memory?.teachingObservations ?? fallback.memory.teachingObservations,
      lowestMasteryConcepts:
        source.memory?.lowestMasteryConcepts ?? fallback.memory.lowestMasteryConcepts,
      activeThread: source.memory?.activeThread ?? fallback.memory.activeThread,
      memoryEvidence,
      globalUserProfile:
        source.memory?.globalUserProfile ??
        source.globalUserProfile ??
        fallback.memory.globalUserProfile,
      projectProfileOverride:
        source.memory?.projectProfileOverride ?? fallback.memory.projectProfileOverride,
      personalMemoryItems:
        source.memory?.personalMemoryItems ?? fallback.memory.personalMemoryItems,
      userRelationshipMaturity:
        source.memory?.userRelationshipMaturity ??
        source.userRelationshipMaturity ??
        fallback.memory.userRelationshipMaturity,
      identityFiles: source.memory?.identityFiles ?? fallback.memory.identityFiles,
      globalMemory: source.memory?.globalMemory ?? fallback.memory.globalMemory,
      workspace: workspaceSettings
        ? {
            ...(fallbackWorkspaceSettings ?? {}),
            ...workspaceSettings,
            coachDefaults: workspaceSettings.coachDefaults
              ? {
                  ...(fallbackWorkspaceSettings?.coachDefaults ?? {}),
                  ...workspaceSettings.coachDefaults,
                  workspaceMemoryToggles: workspaceSettings.coachDefaults.workspaceMemoryToggles
                    ? {
                        ...(fallbackWorkspaceSettings?.coachDefaults?.workspaceMemoryToggles ?? {}),
                        ...workspaceSettings.coachDefaults.workspaceMemoryToggles,
                      }
                    : fallbackWorkspaceSettings?.coachDefaults?.workspaceMemoryToggles,
                }
              : fallbackWorkspaceSettings?.coachDefaults,
          }
        : source.memory?.workspace ?? fallback.memory.workspace,
    },
    conversation: nextConversation,
    resources: Array.isArray(source.resources) ? source.resources : fallback.resources,
    suggestedActions: Array.isArray(source.suggestedActions)
      ? source.suggestedActions
      : fallback.suggestedActions,
    projectIdeas: source.projectIdeas ?? fallback.projectIdeas,
    stageMaterials: source.stageMaterials ?? fallback.stageMaterials,
  };
}

export function mergeBootstrapPatch(
  current: WorkbenchBootstrapState,
  patch: WorkbenchBootstrapInput,
): WorkbenchBootstrapInput {
  const hasPlanPatch = Object.prototype.hasOwnProperty.call(patch, "plan");
  return {
    ...current,
    ...patch,
    hasFormalPlan: hasPlanPatch
      ? formalPlanIdentityIsLive(patch.plan)
      : patch.hasFormalPlan ?? current.hasFormalPlan,
  };
}

export function mergeStageMaterials(
  current: Record<string, StageMaterialItem[]>,
  incoming: Record<string, StageMaterialItem[]> | undefined,
): Record<string, StageMaterialItem[]> {
  if (!incoming) {
    return current;
  }
  const merged: Record<string, StageMaterialItem[]> = { ...current };
  for (const [stageId, materials] of Object.entries(incoming)) {
    if (Array.isArray(materials)) {
      merged[stageId] = materials;
    }
  }
  return merged;
}

export function clearStageMaterialGenerating(
  current: Record<string, boolean>,
  settledStageIds: ReadonlySet<string>,
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  let changed = false;
  for (const [stageId, busy] of Object.entries(current)) {
    if (settledStageIds.has(stageId)) {
      changed = true;
      continue;
    }
    next[stageId] = busy;
  }
  return changed ? next : current;
}

export function workspaceChromeAllowsLeftoverFill(
  incomingWorkspaceId: string | undefined,
  previousWorkspaceId: string | undefined,
): boolean {
  if (!incomingWorkspaceId) {
    return true;
  }
  return Boolean(previousWorkspaceId) && incomingWorkspaceId === previousWorkspaceId;
}

export function resolveComposerLanguage(
  incomingLanguage: ComposerLanguage | undefined,
  fallbackLanguage: ComposerLanguage,
  pendingLanguage?: ComposerLanguage,
): ComposerLanguage {
  if (pendingLanguage !== undefined && incomingLanguage !== pendingLanguage) {
    return pendingLanguage;
  }
  return incomingLanguage ?? fallbackLanguage;
}

export function reconcilePendingComposerLanguage(
  pendingLanguage: ComposerLanguage | undefined,
  incomingLanguage: ComposerLanguage | undefined,
): ComposerLanguage | undefined {
  if (pendingLanguage === undefined || incomingLanguage === pendingLanguage) {
    return undefined;
  }
  return pendingLanguage;
}

export function workspaceIdentityChanged(
  incomingWorkspaceId: string | undefined,
  previousWorkspaceId: string | undefined,
): boolean {
  const incomingId = incomingWorkspaceId?.trim() ?? "";
  const previousId = previousWorkspaceId?.trim() ?? "";
  return Boolean(incomingId && previousId && incomingId !== previousId);
}

export function computeLayoutFromBootstrap(
  layout: PersistedWorkbenchState,
  data: BootstrapData,
  previousWorkspaceId?: string,
  pendingComposerLanguage?: ComposerLanguage,
): PersistedWorkbenchState {
  const workspace = data.memory.workspace;
  const leftoverFill = workspaceChromeAllowsLeftoverFill(workspace?.workspaceId, previousWorkspaceId);
  const layoutChrome = leftoverFill ? layout : defaultPersistedLayout();
  const nextCoachDefaults = workspace?.coachDefaults
    ? {
        ...layoutChrome.coachDefaults,
        ...workspace.coachDefaults,
        workspaceMemoryToggles: workspace.coachDefaults.workspaceMemoryToggles
          ? {
              ...layoutChrome.coachDefaults.workspaceMemoryToggles,
              ...workspace.coachDefaults.workspaceMemoryToggles,
            }
          : layoutChrome.coachDefaults.workspaceMemoryToggles,
      }
    : layoutChrome.coachDefaults;

  return {
    ...layout,
    composerLanguage: resolveComposerLanguage(
      workspace?.responseLanguage,
      layoutChrome.composerLanguage,
      pendingComposerLanguage,
    ),
    composerAnswerMode: workspace?.answerMode ?? layoutChrome.composerAnswerMode,
    resourceSearchMode: workspace?.resourceSearchMode ?? layoutChrome.resourceSearchMode,
    teachingStyle: data.profile?.preferredStyle?.trim()
      ? normalizeTeachingStyle(data.profile.preferredStyle)
      : layoutChrome.teachingStyle,
    followCurrentFile: workspace?.followCurrentFile ?? layoutChrome.followCurrentFile,
    contextDetail: workspace?.contextDetail ?? layoutChrome.contextDetail,
    includeCurrentFile: workspace?.includeCurrentFile ?? layoutChrome.includeCurrentFile,
    includeSelection: workspace?.includeSelection ?? layoutChrome.includeSelection,
    includeDiagnostics: workspace?.includeDiagnostics ?? layoutChrome.includeDiagnostics,
    includeRelatedFiles: workspace?.includeRelatedFiles ?? layoutChrome.includeRelatedFiles,
    coachDefaults: nextCoachDefaults,
    previewProviderConfig: stripProviderSnapshotSecrets(data.providerConfig),
  };
}

export function composerSessionKeyFor(data: Pick<WorkbenchBootstrapState, "memory" | "sessionLabel" | "workspaceName">, sessionId?: string): string {
  const workspace = data.memory.workspace;
  const session = String(data.sessionLabel ?? "").trim() || String(sessionId ?? "").trim();
  const workspaceId = workspace?.workspaceId ?? "";
  const dataRoot = workspace?.resourceSandbox?.effectivePath ?? "";
  const identity = workspaceId && dataRoot
    ? `${workspaceId}\u0000${dataRoot}`
    : workspaceId || dataRoot || data.workspaceName;
  return `${identity}\u0000${session}`;
}

export function switchComposerScope(
  layout: PersistedWorkbenchState,
  scope: string,
): PersistedWorkbenchState {
  if (layout.composerDraftScope === scope) return layout;
  const previous = layout.composerDraftScope;
  const drafts = previous
    ? { ...layout.composerDrafts, [previous]: layout.composerDraft }
    : layout.composerDrafts ?? {};
  return {
    ...layout,
    composerDraftScope: scope,
    composerDrafts: drafts,
    composerDraft: drafts[scope] ?? (previous ? "" : layout.composerDraft),
  };
}
