import { normalizeTrainerMessageParts } from "../../../../shared/src/protocol";
import { normalizeResourceSearchMode } from "../../../../shared/src/resourceSearch";
import { mapResearchBriefCatalog, mapResearchPreparation } from "../../../../shared/src/researchBrief";
import { describeWorkspaceAuthoritySummary } from "../../../../shared/src/workspaceAuthority";
import {
  extractHumanCentricSnapshotState,
  mapActiveThread as mapCanonicalActiveThread,
  mapCoachDefaultsRecord,
  mapDueReviews,
  mapMessageArtifacts,
  mapMessageImagePreviews,
  mapResourceRecord,
  mapSandboxPreview as mapCanonicalSandboxPreview,
  mapTrainerProjectsList,
  mapTrainerWorkspaceAdmission,
  mapWorkspaceUnderstanding as mapCanonicalWorkspaceUnderstanding,
  scopedLatestTransferState,
  scopedTrainingSubmodeValue,
} from "../../../../shared/src/snapshotMapper";
import * as recoveryGov from "../../../../shared/src/workspaceRecoveryGovernance";
import type { ComposerLanguage } from "../../../../shared/src/types";
import type { BootstrapData, ConversationMessageView, ResourceRecordView, SuggestedActionView, EvidenceItemView } from "../types";
import * as coercion from "./coercion";
import { workspaceIdsChanged, emptyLiveEvidenceQueue } from "./defaults";
import { leftoverFallbackTitleIsNotLiveForBoundPlan } from "./recovery";
import { mapCoachingAdaptation, mapSubplans, mapCurrentFocus } from "./planAndCoachingMappers";
import { workbenchFallbackCopy } from "./fallbackCopy";

export function mapResourceTrash(
  payload: unknown,
  expectedWorkspaceId: string,
): NonNullable<BootstrapData['deletedResources']> {
  const record = coercion.asRecord(payload);
  if (!record || Array.isArray(payload)) {
    throw new Error('Resource Trash response must be an object.');
  }
  const workspaceId = coercion.asString(record.workspace_id) ?? coercion.asString(record.workspaceId);
  if (!workspaceId || workspaceId !== expectedWorkspaceId) {
    throw new Error('Resource Trash response workspace did not match the active workspace.');
  }
  const items = Array.isArray(record.items) ? record.items : undefined;
  if (!items) {
    throw new Error('Resource Trash response did not include items.');
  }

  const seenResourceIds = new Set<string>();
  const deletedResources: NonNullable<BootstrapData['deletedResources']> = [];
  for (const item of items) {
    const deletedResource = mapDeletedResource(item);
    if (!deletedResource) {
      throw new Error('Resource Trash response included an invalid item.');
    }
    if (seenResourceIds.has(deletedResource.resourceId)) {
      throw new Error('Resource Trash response included duplicate resource IDs.');
    }
    seenResourceIds.add(deletedResource.resourceId);
    deletedResources.push(deletedResource);
  }
  return deletedResources;
}

export function mapMemory(
  value: unknown,
  fallback: BootstrapData['memory'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  snapshotRecord?: coercion.UnknownRecord,
  language: ComposerLanguage = 'zh-CN',
): BootstrapData['memory'] {
  const record = coercion.asRecord(value);
  const humanCentricFallback = {
    globalUserProfile: fallback.globalUserProfile,
    projectProfileOverride: fallback.projectProfileOverride,
    personalMemoryItems: fallback.personalMemoryItems,
    userRelationshipMaturity: fallback.userRelationshipMaturity,
    identityFiles: fallback.identityFiles,
    globalMemory: fallback.globalMemory,
  };
  if (!record) {
    const topHumanCentric = extractHumanCentricSnapshotState(
      snapshotRecord,
      undefined,
      humanCentricFallback,
    );
    return { ...fallback, ...topHumanCentric };
  }
  const humanCentric = extractHumanCentricSnapshotState(
    snapshotRecord,
    record,
    humanCentricFallback,
  );
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const reflections = coercion.asStringArray(record.reflections);
  const recentWins =
    coercion.asStringArray(record.recent_wins) ??
    (reflections
      ? reflections.slice(0, 3)
      : workspaceChanged
        ? []
        : fallback.recentWins);
  return {
    researchBriefs: mapResearchBriefCatalog(record.asset_catalog ?? record.assetCatalog) ??
      (workspaceChanged ? undefined : fallback.researchBriefs),
    learningActivity: Array.isArray(record.learning_activity)
      ? record.learning_activity.flatMap((value: unknown) => {
          const activity = coercion.asRecord(value);
          const id = coercion.asString(activity?.event_id);
          const kind = coercion.asString(activity?.event_type);
          const timestamp = coercion.asString(activity?.occurred_at);
          return id && kind && timestamp ? [{
            id, kind, timestamp, title: coercion.asString(activity?.title), cardId: coercion.asString(activity?.card_id),
            resourceId: coercion.asString(activity?.resource_id), nextDue: coercion.asString(activity?.next_due),
            trustLevel: coercion.asString(activity?.trust_level), result: coercion.asString(activity?.result),
          }] : [];
        })
      : workspaceChanged ? [] : fallback.learningActivity,
    currentFocus: mapCurrentFocus(
      record.current_focus ?? record.currentFocus ?? record.recent_summary,
      fallback.currentFocus,
      incomingWorkspaceId,
      previousWorkspaceId,
      record,
    ),
    weakSpots: coercion.asStringArray(record.weaknesses) ?? fallback.weakSpots,
    recentWins: (recentWins ?? []).slice(0, 3),
    reviewSummary:
      coercion.asString(record.review_rhythm) ??
      reflections?.[0] ??
      (workspaceChanged ? '' : fallback.reviewSummary),
    reviewRhythm: coercion.asString(record.review_rhythm) ?? (workspaceChanged ? '' : fallback.reviewRhythm),
    dueReviews: mapDueReviews(
      record.due_reviews ?? record.dueReviews,
      incomingWorkspaceId,
      workspaceChanged,
    ),
    teachingObservations:
      coercion.asStringArray(record.teaching_observations) ?? (workspaceChanged ? [] : fallback.teachingObservations),
    coachingAdaptation: mapCoachingAdaptation(
      record.coaching_adaptation ?? record.coachingAdaptation,
      fallback.coachingAdaptation,
      incomingWorkspaceId,
      previousWorkspaceId,
    ),
    coachAnchor: coercion.asString(record.coach_anchor) ?? fallback.coachAnchor,
    topWeakness: coercion.asString(record.top_weakness) ?? fallback.topWeakness,
    lowestMasteryConcepts: coercion.asStringArray(record.lowest_mastery_concepts) ?? fallback.lowestMasteryConcepts,
    dueReviewCount:
      coercion.asNumber(record.due_review_count) ??
      coercion.asNumber(record.dueReviewCount) ??
      (workspaceChanged ? 0 : fallback.dueReviewCount),
    paceSignal: coercion.asString(record.pace_signal) ?? fallback.paceSignal,
    activeThread: mapActiveThread(
      record.active_thread,
      fallback.activeThread,
      incomingWorkspaceId,
      previousWorkspaceId,
    ),
    memoryEvidence: coercion.asStringArray(record.memory_evidence) ?? fallback.memoryEvidence,
    evidenceQueue: mapEvidenceQueue(
      record.evidence_queue ?? record.evidenceQueue,
      fallback.evidenceQueue,
      incomingWorkspaceId,
      workspaceChanged,
    ),
    subplans: mapSubplans(record.subplans, fallback.subplans, language),
    providerDiagnostics:
      coercion.asRecordArray(record.provider_diagnostics) ?? coercion.asRecordArray(record.providerDiagnostics) ?? fallback.providerDiagnostics,
    selectedResourceDetail: mapResourceDetail(
      record.selected_resource_detail ?? record.selectedResourceDetail,
      workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId)
        ? undefined
        : fallback.selectedResourceDetail,
      language,
    ),
    sandboxPreview: mapCanonicalSandboxPreview(
      scopedTrainingSubmodeValue(
        record.sandbox_preview ?? record.sandboxPreview,
        incomingWorkspaceId,
        !workspaceChanged,
      ),
      workspaceChanged ||
        leftoverFallbackTitleIsNotLiveForBoundPlan(
          fallback.sandboxPreview?.title,
          coercion.asRecord(record.workspace),
        )
        ? undefined
        : fallback.sandboxPreview,
      true,
    ),
    sandboxState: mapSandboxState(
      scopedTrainingSubmodeValue(
        record.sandbox_state ?? record.sandboxState,
        incomingWorkspaceId,
        !workspaceChanged,
      ),
      workspaceChanged ? undefined : fallback.sandboxState,
    ),
    workspaceUnderstanding: mapCanonicalWorkspaceUnderstanding(
      scopedTrainingSubmodeValue(
        record.workspace_understanding ?? record.workspaceUnderstanding,
        incomingWorkspaceId,
        !workspaceChanged,
      ),
      workspaceChanged ? undefined : fallback.workspaceUnderstanding,
      { defaultUpdatedAt: new Date().toISOString(), includeSubjectFamily: true },
    ),
    ...humanCentric,
    workspace: mapMemoryWorkspace(record.workspace, fallback.workspace),
  };
}

function mapResourceDetail(
  value: unknown,
  fallback: BootstrapData['memory']['selectedResourceDetail'],
  language: ComposerLanguage = 'zh-CN',
): BootstrapData['memory']['selectedResourceDetail'] {
  const record = coercion.asRecord(value);
  if (!record) return fallback;
  const base = mapResourceRecord(record, {
    fallbackId: fallback?.id ?? 'resource',
    fallbackTitle: fallback?.title ?? workbenchFallbackCopy(language, 'resourceTitle'),
    defaultKind: fallback?.kind ?? 'text',
    preferNameOverTitle: false,
    trimText: true,
    parseStatusTakesPrecedence: false,
    deriveTrustState: true,
    includeCanonicalFields: true,
    kindFallbackKeys: ['preview_kind', 'previewKind', 'file_kind', 'fileKind'],
  });
  if (!base) return fallback;
  return fallback ? mergeDefinedResourceFields(fallback, base) : base;
}

export function mapWorkspaceAuthority(
  value: unknown,
  fallback: coercion.SandboxAuthorityView,
): coercion.SandboxAuthorityView {
  const record = coercion.asRecord(value);
  if (!record) return fallback;

  const activeWorkspaceRoot = coercion.pickStr(record, 'activeWorkspaceRoot', fallback?.activeWorkspaceRoot);
  const writeEvidence = coercion.asRecord(record.resourceWriteEvidence ?? record.resource_write_evidence);
  const rootUri = coercion.pickStr(record, 'rootUri', fallback?.rootUri);
  const authoritySource = coercion.pickStr(record, 'authoritySource', fallback?.authoritySource);
  const remoteName = coercion.pickStr(record, 'remoteName', fallback?.remoteName);
  const authorityMode = coercion.pickStr(record, 'authorityMode', fallback?.authorityMode);
  const permissionLevel = coercion.pickStr(record, 'permissionLevel', fallback?.permissionLevel);
  const permissionLabel = coercion.pickStr(record, 'permissionLabel', fallback?.permissionLabel);
  const allowedOperations = coercion.pickRawStrArr(record, 'allowedOperations', fallback?.allowedOperations);
  const mountedSources = coercion.pickRawStrArr(record, 'mountedSources', fallback?.mountedSources);
  const ledgerEntryCount = coercion.pickNum(record, 'ledgerEntryCount', fallback?.ledgerEntryCount);
  const checkpointCount = coercion.pickNum(record, 'checkpointCount', fallback?.checkpointCount);
  const trashRoot = coercion.pickStr(record, 'trashRoot', fallback?.trashRoot);
  const nextSafeAction =
    coercion.pickStr(record, 'nextSafeAction', fallback?.nextSafeAction) ??
    describeWorkspaceAuthoritySummary(
      {
        activeWorkspaceRoot, rootUri, authoritySource, remoteName, authorityMode,
        permissionLevel, permissionLabel, allowedOperations, mountedSources,
        ledgerEntryCount, checkpointCount, trashRoot,
      },
      'en-US',
    ).nextSafeAction;

  return {
    activeWorkspaceRoot, rootUri, authoritySource, remoteName, authorityMode,
    authorityScope: coercion.pickStr(record, 'authorityScope'),
    resourceWriteAllowed: coercion.pickBool(record, 'resourceWriteAllowed'),
    resourceWriteEvidence: writeEvidence ? {
      operation: coercion.asText(writeEvidence.operation),
      scope: coercion.asText(writeEvidence.scope),
      targetRoot: coercion.pickStr(writeEvidence, 'targetRoot'),
      allowed: coercion.asBoolean(writeEvidence.allowed),
      reason: coercion.asText(writeEvidence.reason),
    } : undefined,
    permissionLevel, permissionLabel, allowedOperations, mountedSources,
    ledgerEntryCount, checkpointCount, trashRoot, nextSafeAction,
  };
}

function mapEvidenceQueue(
  value: unknown,
  fallback: BootstrapData['memory']['evidenceQueue'],
  incomingWorkspaceId?: string,
  workspaceChanged?: boolean,
): BootstrapData['memory']['evidenceQueue'] {
  const chromeFallback = workspaceChanged ? undefined : fallback;
  const record = coercion.asRecord(value);
  if (!record) {
    return chromeFallback ?? emptyLiveEvidenceQueue();
  }
  const pending = mapEvidenceItems(
    record.pending,
    chromeFallback?.pending,
    incomingWorkspaceId,
    workspaceChanged,
  );
  const deferred = mapEvidenceItems(
    record.deferred,
    chromeFallback?.deferred,
    incomingWorkspaceId,
    workspaceChanged,
  );
  const adopted = mapEvidenceItems(
    record.adopted,
    chromeFallback?.adopted,
    incomingWorkspaceId,
    workspaceChanged,
  );
  const rejected = mapEvidenceItems(
    record.rejected,
    chromeFallback?.rejected,
    incomingWorkspaceId,
    workspaceChanged,
  );
  const history = mapEvidenceItems(
    record.history,
    chromeFallback?.history,
    incomingWorkspaceId,
    workspaceChanged,
  );
  const unscoped = mapEvidenceItems(
    record.unscoped, chromeFallback?.unscoped, incomingWorkspaceId, workspaceChanged,
  );
  return {
    pending,
    deferred,
    adopted,
    rejected,
    history,
    ...(Array.isArray(record.unscoped) || chromeFallback?.unscoped
      ? { unscoped }
      : {}),
    totalCount:
      coercion.asNumber(record.total_count) ??
      coercion.asNumber(record.totalCount) ??
      pending.length + deferred.length + adopted.length + rejected.length + history.length +
        unscoped.length,
  };
}

function mapEvidenceItems(
  value: unknown,
  fallback: EvidenceItemView[] | undefined,
  incomingWorkspaceId?: string,
  workspaceChanged?: boolean,
): EvidenceItemView[] {
  if (!Array.isArray(value)) {
    return fallback ?? [];
  }
  return value.reduce<EvidenceItemView[]>((items, entry) => {
    const record = coercion.asRecord(entry);
    const id = coercion.asString(record?.id);
    const summary = coercion.asString(record?.summary);
    if (!id || !summary) {
      return items;
    }
    if (incomingWorkspaceId) {
      const stamp = coercion.asString(record?.workspace_id) ?? coercion.asString(record?.workspaceId);
      if (workspaceChanged) {
        if (stamp && !recoveryGov.isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId)) {
          return items;
        }
      } else if (!recoveryGov.trainingRecordMatchesWorkspace(record, incomingWorkspaceId)) {
        return items;
      }
    }
    items.push({
      id,
      workspaceId: coercion.asString(record?.workspace_id) ?? coercion.asString(record?.workspaceId) ?? undefined,
      summary,
      source: coercion.asString(record?.source) ?? "card_result",
      sourceCardId: coercion.asString(record?.source_card_id) ?? coercion.asString(record?.sourceCardId) ?? undefined,
      concepts: coercion.asStringArray(record?.concepts) ?? [],
      outcome: coercion.asString(record?.outcome) ?? "partial",
      confidence: coercion.asNumber(record?.confidence) ?? 0,
      verified: coercion.asBoolean(record?.verified) ?? undefined,
      verificationSource:
        coercion.asString(record?.verification_source) ?? coercion.asString(record?.verificationSource) ?? undefined,
      timestamp: coercion.asString(record?.timestamp) ?? undefined,
      targetPlanStageId:
        coercion.asString(record?.target_plan_stage_id) ?? coercion.asString(record?.targetPlanStageId) ?? undefined,
      ...(coercion.asString(record?.target_plan_step ?? record?.targetPlanStep)
        ? { targetPlanStep: coercion.asString(record?.target_plan_step ?? record?.targetPlanStep) }
        : {}),
      adopted: coercion.asBoolean(record?.adopted) ?? undefined,
      adoptedAt: coercion.asString(record?.adopted_at) ?? coercion.asString(record?.adoptedAt) ?? null,
      deferredAt: coercion.asString(record?.deferred_at) ?? coercion.asString(record?.deferredAt) ?? null,
      deferralReason:
        coercion.asString(record?.deferral_reason) ?? coercion.asString(record?.deferralReason) ?? undefined,
      rejectedAt: coercion.asString(record?.rejected_at) ?? coercion.asString(record?.rejectedAt) ?? null,
      rejectionReason:
        coercion.asString(record?.rejection_reason) ?? coercion.asString(record?.rejectionReason) ?? undefined,
    });
    return items;
  }, []);
}

function mapSandboxState(
  value: unknown,
  fallback: BootstrapData['memory']['sandboxState'],
): BootstrapData['memory']['sandboxState'] {
  const record = coercion.asRecord(value);
  if (!record) {
    return fallback
      ? {
          ...fallback,
          authority: fallback.authority ? mapWorkspaceAuthority(fallback.authority, fallback.authority) : fallback.authority,
        }
      : fallback;
  }

  return {
    rootPath: coercion.pickStr(record, 'rootPath', fallback?.rootPath),
    sandboxRootPath: coercion.pickStr(record, 'sandboxRootPath', fallback?.sandboxRootPath),
    workspaceRootPath: coercion.pickStr(record, 'workspaceRootPath', fallback?.workspaceRootPath),
    activeWorkspaceRoot: coercion.pickStr(record, 'activeWorkspaceRoot', fallback?.activeWorkspaceRoot),
    trashRootPath: coercion.pickStr(record, 'trashRootPath', fallback?.trashRootPath),
    managedRoots: coercion.pickRawStrArr(record, 'managedRoots', fallback?.managedRoots),
    ready: coercion.asBoolean(record.ready) ?? fallback?.ready,
    linkedResourceCount: coercion.pickNum(record, 'linkedResourceCount', fallback?.linkedResourceCount),
    totalFiles: coercion.pickNum(record, 'totalFiles', fallback?.totalFiles),
    totalDirectories: coercion.pickNum(record, 'totalDirectories', fallback?.totalDirectories),
    totalSizeBytes: coercion.pickNum(record, 'totalSizeBytes', fallback?.totalSizeBytes),
    lastUpdatedAt: coercion.pickStr(record, 'lastUpdatedAt', fallback?.lastUpdatedAt),
    selectedPath: coercion.pickStr(record, 'selectedPath', fallback?.selectedPath),
    nodes: Array.isArray(record.nodes)
      ? record.nodes.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      : fallback?.nodes,
    notes: coercion.asStringArray(record.notes) ?? fallback?.notes,
    preview: mapCanonicalSandboxPreview(record.preview ?? record.previewData, fallback?.preview, true),
    recentCommands: coercion.asRecordArray(record.recentCommands ?? record.recent_commands) ?? fallback?.recentCommands,
    latestCommand: coercion.asRecord(record.latestCommand ?? record.latest_command) ?? fallback?.latestCommand ?? null,
    authority: mapWorkspaceAuthority(record.authority, fallback?.authority),
    capabilitySummary: coercion.asRecord(record.capabilitySummary ?? record.capability_summary) ?? fallback?.capabilitySummary,
    threatSummary: coercion.asRecord(record.threatSummary ?? record.threat_summary) ?? fallback?.threatSummary,
  };
}

export function mapActiveThread(
  value: unknown,
  fallback: BootstrapData['memory']['activeThread'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['memory']['activeThread'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = coercion.asRecord(value);
  if (!record || (incomingWorkspaceId && !recoveryGov.trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? undefined : fallback;
  }
  return mapCanonicalActiveThread(record, coercion.asString, workspaceChanged ? undefined : fallback);
}

function mapMemoryWorkspace(
  value: unknown,
  fallback: BootstrapData['memory']['workspace'],
): BootstrapData['memory']['workspace'] {
  const record = coercion.asRecord(value);
  if (!record) return fallback;
  const incomingAnswerMode = coercion.pickRawStr(record, 'answerMode');
  const answerMode = incomingAnswerMode ? coercion.toAnswerPolicy(incomingAnswerMode) : undefined;
  const responseLanguage = coercion.toComposerLanguage(coercion.pickRawStr(record, 'responseLanguage'));
  const incomingWorkspaceId = coercion.pickRawStr(record, 'workspaceId');
  // A managed admission contextId is this host's runtime workspace identity (see
  // getRuntimeWorkspaceContext); honour it when workspaceId was never stamped yet.
  const fallbackWorkspaceId =
    fallback?.workspaceId ??
    (fallback?.trainerWorkspace?.status === 'managed'
      ? fallback.trainerWorkspace.contextId
      : undefined);
  const sameWorkspace =
    Boolean(incomingWorkspaceId) &&
    Boolean(fallbackWorkspaceId) &&
    incomingWorkspaceId === fallbackWorkspaceId;
  const fb = sameWorkspace ? fallback : undefined;
  const latestPlanRuntime = incomingWorkspaceId
    ? recoveryGov.selectPlanRuntimeForScope(record.latest_plan_runtime ?? record.latestPlanRuntime, {
        workspaceId: incomingWorkspaceId,
      })
    : recoveryGov.normalizePlanRuntimeRecovery(record.latest_plan_runtime ?? record.latestPlanRuntime);
  const latestProviderCapability = recoveryGov.normalizeProviderCapabilityRecovery(
    record.latest_provider_capability ?? record.latestProviderCapability,
  );
  const latestStreamingCheckpoint = recoveryGov.recoverStreamingCheckpointAfterRestart(
    record.latest_streaming_checkpoint ?? record.latestStreamingCheckpoint,
  );
  const selection = coercion.asRecord(record.live_training_selection ?? record.liveTrainingSelection);
  const scopedSandbox = coercion.asRecord(
    scopedTrainingSubmodeValue(
      record.resource_sandbox ?? record.resourceSandbox,
      incomingWorkspaceId,
      sameWorkspace,
    ),
  );
  const effectivePath = coercion.pickStr(scopedSandbox, 'effectivePath');
  const defaultPath = coercion.pickStr(scopedSandbox, 'defaultPath');

  return {
    workspaceId: incomingWorkspaceId ?? (sameWorkspace ? fallbackWorkspaceId : undefined),
    responseLanguage: responseLanguage ?? fb?.responseLanguage,
    answerMode: answerMode ?? fb?.answerMode,
    resourceSearchMode:
      record.resource_search_mode || record.resourceSearchMode
        ? normalizeResourceSearchMode(
            record.resource_search_mode ?? record.resourceSearchMode,
            fb?.resourceSearchMode ?? 'lexical',
          )
        : fb?.resourceSearchMode,
    followCurrentFile: coercion.pickBool(record, 'followCurrentFile', fb?.followCurrentFile),
    contextDetail: coercion.toContextDetail(coercion.pickRawStr(record, 'contextDetail')) ?? fb?.contextDetail,
    includeCurrentFile: coercion.pickBool(record, 'includeCurrentFile', fb?.includeCurrentFile),
    includeSelection: coercion.pickBool(record, 'includeSelection', fb?.includeSelection),
    includeDiagnostics: coercion.pickBool(record, 'includeDiagnostics', fb?.includeDiagnostics),
    includeRelatedFiles: coercion.pickBool(record, 'includeRelatedFiles', fb?.includeRelatedFiles),
    learnerName: coercion.pickRawStr(record, 'learnerName', fb?.learnerName),
    projectContext: coercion.pickRawStr(record, 'projectContext', fb?.projectContext),
    preferredRhythm: coercion.pickRawStr(record, 'preferredRhythm', fb?.preferredRhythm),
    preferredLearningMode: coercion.pickRawStr(record, 'preferredLearningMode', fb?.preferredLearningMode),
    onboardingRequest: coercion.pickRawStr(record, 'onboardingRequest', fb?.onboardingRequest),
    latestLearningFocusArea: coercion.pickRawStr(record, 'latestLearningFocusArea', fb?.latestLearningFocusArea),
    latestTransferState:
      scopedLatestTransferState(
        record.latest_transfer_state ?? record.latestTransferState,
        incomingWorkspaceId,
        sameWorkspace,
      ) ?? fb?.latestTransferState,
    latestPlanRuntime:
      record.latest_plan_runtime === null || record.latestPlanRuntime === null
        ? undefined
        : latestPlanRuntime ?? fb?.latestPlanRuntime,
    liveTrainingSelection: selection
      ? { workspaceId: coercion.pickRawStr(selection, 'workspaceId'), cardId: coercion.pickRawStr(selection, 'cardId'), selectedAt: coercion.pickRawStr(selection, 'selectedAt') }
      : undefined,
    latestProviderCapability: latestProviderCapability ?? fb?.latestProviderCapability,
    latestStreamingCheckpoint: latestStreamingCheckpoint ?? fb?.latestStreamingCheckpoint,
    trainerWorkspace: mapTrainerWorkspaceAdmission(
      scopedTrainingSubmodeValue(record.trainer_workspace ?? record.trainerWorkspace, incomingWorkspaceId, sameWorkspace),
      fb?.trainerWorkspace,
    ),
    trainerProjects: mapTrainerProjectsList(
      scopedTrainingSubmodeValue(record.trainer_projects ?? record.trainerProjects, incomingWorkspaceId, sameWorkspace),
      fb?.trainerProjects,
    ),
    resourceSandbox:
      scopedSandbox && effectivePath && defaultPath
        ? {
            configuredPath: coercion.pickStr(scopedSandbox, 'configuredPath', fb?.resourceSandbox?.configuredPath),
            effectivePath,
            defaultPath,
            source: coercion.asText(scopedSandbox.source) === 'custom' ? 'custom' : 'recommended',
            status: 'ready',
          }
        : fb?.resourceSandbox,
    coachDefaults: mapCoachDefaultsRecord(record, {
      fallback: fb?.coachDefaults,
      requirePresence: true,
    }),
  };
}

export function mapResources(
  value: unknown,
  fallback: ResourceRecordView[],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
  language: ComposerLanguage = 'zh-CN',
): ResourceRecordView[] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (!Array.isArray(value)) {
    return workspaceChanged ? [] : fallback;
  }
  const incoming = incomingWorkspaceId
    ? recoveryGov.selectResourcesForScope(value, { workspaceId: incomingWorkspaceId })
    : value;
  return incoming
    .map((item) => mapResource(item, language))
    .filter((item): item is ResourceRecordView => item !== undefined);
}

export function mapResource(
  value: unknown,
  language: ComposerLanguage = 'zh-CN',
): ResourceRecordView | undefined {
  return mapResourceRecord(value, {
    fallbackId: 'resource',
    fallbackTitle: workbenchFallbackCopy(language, 'resourceTitle'),
    defaultKind: 'text',
    preferNameOverTitle: true,
    trimText: true,
    parseStatusTakesPrecedence: true,
    deriveTrustState: true,
    includeCanonicalFields: true,
    kindFallbackKeys: ['file_kind', 'fileKind'],
  });
}

function mapDeletedResource(
  value: unknown,
): NonNullable<BootstrapData['deletedResources']>[number] | undefined {
  const record = coercion.asRecord(value);
  if (!record) return undefined;
  const resourceId = coercion.pickStr(record, 'resourceId');
  const title =
    coercion.asText(record.title) ?? coercion.pickStr(record, 'resourceTitle') ?? coercion.asText(record.name);
  if (!resourceId || !title) return undefined;
  return {
    resourceId,
    title,
    deletedAt: coercion.pickStr(record, 'deletedAt'),
    collectionPath: coercion.pickStr(record, 'collectionPath'),
    recoverable: coercion.asBoolean(record.recoverable) ?? false,
  };
}

export function mergeDefinedResourceFields(
  existing: ResourceRecordView,
  incoming: ResourceRecordView,
): ResourceRecordView {
  return {
    ...existing,
    ...Object.fromEntries(Object.entries(incoming).filter(([, value]) => value !== undefined)),
  } as ResourceRecordView;
}

export function mapConversation(
  value: unknown,
  fallback: BootstrapData['conversation'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['conversation'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (!Array.isArray(value) || value.length === 0) {
    return workspaceChanged ? [] : fallback;
  }
  return value.map((item, index) => {
    const record = coercion.asRecord(item);
    const role = coercion.asString(record?.role) === 'user' ? 'user' : 'assistant';
    const metadata = coercion.asRecord(record?.metadata);
    const imagePreviews = mapMessageImagePreviews(metadata?.image_previews);
    const durationMs = coercion.asNumber(metadata?.duration_ms);
    const truncated = metadata?.truncated === true ? true : undefined;
    const stoppedPartialReply = coercion.asString(metadata?.stopped_partial_reply);
    const artifacts = mapMessageArtifacts(metadata?.artifacts, coercion.asString, {
      maxBullets: 3,
      maxVerification: 3,
      omitEmptyArrays: true,
    })?.filter((artifact) => Boolean(artifact.kind && artifact.title));
    return {
      id: coercion.asString(record?.id) ?? `message-${index + 1}`,
      role,
      author: role === 'user' ? '你' : 'Trainer',
      body: coercion.asString(record?.content) ?? '',
      timestamp: coercion.formatTimestamp(coercion.asString(record?.timestamp)),
      sourceView: coercion.normalizeConversationSourceView(coercion.asString(metadata?.active_view)),
      sourceResourceIds: coercion.asStringArray(metadata?.resource_ids),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(truncated ? { truncated } : {}),
      ...(stoppedPartialReply ? { stoppedPartialReply } : {}),
      researchPreparation: mapResearchPreparation(metadata?.research_preparation),
      parts: metadata ? normalizeTrainerMessageParts(metadata.parts) : undefined,
      ...(imagePreviews ? { imagePreviews } : {}),
      // Context provenance (intent / mode / strategy / selection / file) stays
      // in the raw metadata for diagnostics, but the thread no longer prints
      // it under every user turn: Copilot-style chat keeps the user bubble to
      // what the learner actually said.
      artifacts: artifacts && artifacts.length > 0 ? artifacts : undefined,
      contextNote: coercion.asString(metadata?.context_note),
      support: mapConversationSupport(metadata),
    };
  });
}

export function mapSuggestedActions(
  value: unknown,
  fallback: SuggestedActionView[],
): SuggestedActionView[] {
  if (!Array.isArray(value) || value.length === 0) {
    return fallback;
  }

  return value
    .map<SuggestedActionView | undefined>((item, index) => {
      const record = coercion.asRecord(item);
      const label = typeof item === 'string' ? item : coercion.asString(record?.label);
      if (!label) {
        return undefined;
      }
      const rawAction = coercion.asString(record?.action);
      const action =
        rawAction === 'plan' ||
        rawAction === 'next_task' ||
        rawAction === 'review' ||
        rawAction === 'hint' ||
        rawAction === 'retry_review' ||
        rawAction === 'task'
          ? rawAction
          : coercion.inferSuggestedAction(label);
      const artifactKind = coercion.asString(record?.artifact_kind);
      return {
        id: coercion.asString(record?.id) ?? `suggested-${index + 1}`,
        label,
        action,
        rationale: coercion.asString(record?.rationale),
        artifactKind: artifactKind ? coercion.toArtifactKind(artifactKind) : undefined,
        prompt: coercion.asString(record?.prompt),
        focusArea: coercion.asString(record?.focus_area),
      } satisfies SuggestedActionView;
    })
    .filter((item): item is SuggestedActionView => item !== undefined);
}

export function ensureLiveTurnBodies<T extends { role: string; body: string; id?: string }>(
  messages: T[],
  userMessage: string,
  replyContent: string,
  replyId?: string,
): T[] {
  if (messages.length === 0) {
    return messages;
  }
  const next = [...messages];
  const last = next[next.length - 1];
  const prior = next[next.length - 2];
  const replyText = (replyContent ?? "").trim();
  const userText = (userMessage ?? "").trim();
  // A slim live turn can arrive with both bodies empty. Only repair it when
  // the trailing turn is demonstrably the current one: the reply id matches,
  // or a non-empty prior user body matches this send. Otherwise a stale
  // snapshot (no new messages yet) would overwrite the last old assistant
  // with the new reply.
  const replyIdMatches = Boolean(replyId && last?.id && last.id === replyId);
  const priorIsCurrentTurn =
    !prior ||
    prior.role !== "user" ||
    !(prior.body ?? "").trim() ||
    !userText ||
    prior.body.trim() === userText;
  if (!replyIdMatches && !priorIsCurrentTurn) {
    return messages;
  }
  if (last && last.role === "assistant" && replyIdMatches && !(last.body ?? "").trim() && replyText) {
    next[next.length - 1] = { ...last, body: replyContent };
  }
  if (prior && prior.role === "user" && !(prior.body ?? "").trim() && userText) {
    next[next.length - 2] = { ...prior, body: userMessage };
  }
  return next;
}

export function createConversationMessage(
  role: 'user' | 'assistant',
  author: string,
  body: string,
) {
  return {
    id: `${role}-${Date.now()}`,
    role,
    author,
    body,
    timestamp: coercion.formatTimestamp(new Date().toISOString()),
  };
}

function mapConversationSupport(
  metadata: coercion.UnknownRecord | undefined,
): ConversationMessageView['support'] | undefined {
  const support = coercion.asRecord(metadata?.support);
  if (!support) return undefined;
  const preview = coercion.asString(support.preview);
  const lines = coercion.asStringArray(support.lines)?.slice(0, 6);
  return !preview && (!lines || lines.length === 0) ? undefined : { preview, lines };
}
