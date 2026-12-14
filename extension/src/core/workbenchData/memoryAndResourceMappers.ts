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
import { normalizePlanRuntimeRecovery, normalizeProviderCapabilityRecovery, recoverStreamingCheckpointAfterRestart, selectPlanRuntimeForScope, selectResourcesForScope, isCurrentForWorkspace, trainingRecordMatchesWorkspace } from "../../../../shared/src/workspaceRecoveryGovernance";
import type { ComposerLanguage } from "../../../../shared/src/types";
import type { BootstrapData, ConversationMessageView, ResourceRecordView, SuggestedActionView, EvidenceItemView } from "../types";
import { asRecord, asString, asText, asNumber, asBoolean, asStringArray, asRecordArray, formatTimestamp, inferSuggestedAction, normalizeConversationSourceView, pickBool, pickNum, pickRawStr, pickRawStrArr, pickStr, toAnswerPolicy, toComposerLanguage, toArtifactKind, toContextDetail, type UnknownRecord, type SandboxAuthorityView } from "./coercion";
import { workspaceIdsChanged, emptyLiveEvidenceQueue } from "./defaults";
import { leftoverFallbackTitleIsNotLiveForBoundPlan } from "./recovery";
import { mapCoachingAdaptation, mapSubplans, mapCurrentFocus } from "./planAndCoachingMappers";
import { workbenchFallbackCopy } from "./fallbackCopy";

export function mapResourceTrash(
  payload: unknown,
  expectedWorkspaceId: string,
): NonNullable<BootstrapData['deletedResources']> {
  const record = asRecord(payload);
  if (!record || Array.isArray(payload)) {
    throw new Error('Resource Trash response must be an object.');
  }
  const workspaceId = asString(record.workspace_id) ?? asString(record.workspaceId);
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
  snapshotRecord?: UnknownRecord,
  language: ComposerLanguage = 'zh-CN',
): BootstrapData['memory'] {
  const record = asRecord(value);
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
  const reflections = asStringArray(record.reflections);
  const recentWins =
    asStringArray(record.recent_wins) ??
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
          const activity = asRecord(value);
          const id = asString(activity?.event_id);
          const kind = asString(activity?.event_type);
          const timestamp = asString(activity?.occurred_at);
          return id && kind && timestamp ? [{
            id, kind, timestamp, title: asString(activity?.title), cardId: asString(activity?.card_id),
            resourceId: asString(activity?.resource_id), nextDue: asString(activity?.next_due),
            trustLevel: asString(activity?.trust_level), result: asString(activity?.result),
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
    weakSpots: asStringArray(record.weaknesses) ?? fallback.weakSpots,
    recentWins: (recentWins ?? []).slice(0, 3),
    reviewSummary:
      asString(record.review_rhythm) ??
      reflections?.[0] ??
      (workspaceChanged ? '' : fallback.reviewSummary),
    reviewRhythm: asString(record.review_rhythm) ?? (workspaceChanged ? '' : fallback.reviewRhythm),
    dueReviews: mapDueReviews(
      record.due_reviews ?? record.dueReviews,
      incomingWorkspaceId,
      workspaceChanged,
    ),
    teachingObservations:
      asStringArray(record.teaching_observations) ?? (workspaceChanged ? [] : fallback.teachingObservations),
    coachingAdaptation: mapCoachingAdaptation(
      record.coaching_adaptation ?? record.coachingAdaptation,
      fallback.coachingAdaptation,
      incomingWorkspaceId,
      previousWorkspaceId,
    ),
    coachAnchor: asString(record.coach_anchor) ?? fallback.coachAnchor,
    topWeakness: asString(record.top_weakness) ?? fallback.topWeakness,
    lowestMasteryConcepts: asStringArray(record.lowest_mastery_concepts) ?? fallback.lowestMasteryConcepts,
    dueReviewCount:
      asNumber(record.due_review_count) ??
      asNumber(record.dueReviewCount) ??
      (workspaceChanged ? 0 : fallback.dueReviewCount),
    paceSignal: asString(record.pace_signal) ?? fallback.paceSignal,
    activeThread: mapActiveThread(
      record.active_thread,
      fallback.activeThread,
      incomingWorkspaceId,
      previousWorkspaceId,
    ),
    memoryEvidence: asStringArray(record.memory_evidence) ?? fallback.memoryEvidence,
    evidenceQueue: mapEvidenceQueue(
      record.evidence_queue ?? record.evidenceQueue,
      fallback.evidenceQueue,
      incomingWorkspaceId,
      workspaceChanged,
    ),
    subplans: mapSubplans(record.subplans, fallback.subplans, language),
    providerDiagnostics:
      asRecordArray(record.provider_diagnostics) ?? asRecordArray(record.providerDiagnostics) ?? fallback.providerDiagnostics,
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
          asRecord(record.workspace),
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
  const record = asRecord(value);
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
  fallback: SandboxAuthorityView,
): SandboxAuthorityView {
  const record = asRecord(value);
  if (!record) return fallback;

  const activeWorkspaceRoot = pickStr(record, 'activeWorkspaceRoot', fallback?.activeWorkspaceRoot);
  const writeEvidence = asRecord(record.resourceWriteEvidence ?? record.resource_write_evidence);
  const rootUri = pickStr(record, 'rootUri', fallback?.rootUri);
  const authoritySource = pickStr(record, 'authoritySource', fallback?.authoritySource);
  const remoteName = pickStr(record, 'remoteName', fallback?.remoteName);
  const authorityMode = pickStr(record, 'authorityMode', fallback?.authorityMode);
  const permissionLevel = pickStr(record, 'permissionLevel', fallback?.permissionLevel);
  const permissionLabel = pickStr(record, 'permissionLabel', fallback?.permissionLabel);
  const allowedOperations = pickRawStrArr(record, 'allowedOperations', fallback?.allowedOperations);
  const mountedSources = pickRawStrArr(record, 'mountedSources', fallback?.mountedSources);
  const ledgerEntryCount = pickNum(record, 'ledgerEntryCount', fallback?.ledgerEntryCount);
  const checkpointCount = pickNum(record, 'checkpointCount', fallback?.checkpointCount);
  const trashRoot = pickStr(record, 'trashRoot', fallback?.trashRoot);
  const nextSafeAction =
    pickStr(record, 'nextSafeAction', fallback?.nextSafeAction) ??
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
    authorityScope: pickStr(record, 'authorityScope'),
    resourceWriteAllowed: pickBool(record, 'resourceWriteAllowed'),
    resourceWriteEvidence: writeEvidence ? {
      operation: asText(writeEvidence.operation),
      scope: asText(writeEvidence.scope),
      targetRoot: pickStr(writeEvidence, 'targetRoot'),
      allowed: asBoolean(writeEvidence.allowed),
      reason: asText(writeEvidence.reason),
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
  const record = asRecord(value);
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
      asNumber(record.total_count) ??
      asNumber(record.totalCount) ??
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
    const record = asRecord(entry);
    const id = asString(record?.id);
    const summary = asString(record?.summary);
    if (!id || !summary) {
      return items;
    }
    if (incomingWorkspaceId) {
      const stamp = asString(record?.workspace_id) ?? asString(record?.workspaceId);
      if (workspaceChanged) {
        if (stamp && !isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId)) {
          return items;
        }
      } else if (!trainingRecordMatchesWorkspace(record, incomingWorkspaceId)) {
        return items;
      }
    }
    items.push({
      id,
      workspaceId: asString(record?.workspace_id) ?? asString(record?.workspaceId) ?? undefined,
      summary,
      source: asString(record?.source) ?? "card_result",
      sourceCardId: asString(record?.source_card_id) ?? asString(record?.sourceCardId) ?? undefined,
      concepts: asStringArray(record?.concepts) ?? [],
      outcome: asString(record?.outcome) ?? "partial",
      confidence: asNumber(record?.confidence) ?? 0,
      verified: asBoolean(record?.verified) ?? undefined,
      verificationSource:
        asString(record?.verification_source) ?? asString(record?.verificationSource) ?? undefined,
      timestamp: asString(record?.timestamp) ?? undefined,
      targetPlanStageId:
        asString(record?.target_plan_stage_id) ?? asString(record?.targetPlanStageId) ?? undefined,
      ...(asString(record?.target_plan_step ?? record?.targetPlanStep)
        ? { targetPlanStep: asString(record?.target_plan_step ?? record?.targetPlanStep) }
        : {}),
      adopted: asBoolean(record?.adopted) ?? undefined,
      adoptedAt: asString(record?.adopted_at) ?? asString(record?.adoptedAt) ?? null,
      deferredAt: asString(record?.deferred_at) ?? asString(record?.deferredAt) ?? null,
      deferralReason:
        asString(record?.deferral_reason) ?? asString(record?.deferralReason) ?? undefined,
      rejectedAt: asString(record?.rejected_at) ?? asString(record?.rejectedAt) ?? null,
      rejectionReason:
        asString(record?.rejection_reason) ?? asString(record?.rejectionReason) ?? undefined,
    });
    return items;
  }, []);
}

function mapSandboxState(
  value: unknown,
  fallback: BootstrapData['memory']['sandboxState'],
): BootstrapData['memory']['sandboxState'] {
  const record = asRecord(value);
  if (!record) {
    return fallback
      ? {
          ...fallback,
          authority: fallback.authority ? mapWorkspaceAuthority(fallback.authority, fallback.authority) : fallback.authority,
        }
      : fallback;
  }

  return {
    rootPath: pickStr(record, 'rootPath', fallback?.rootPath),
    sandboxRootPath: pickStr(record, 'sandboxRootPath', fallback?.sandboxRootPath),
    workspaceRootPath: pickStr(record, 'workspaceRootPath', fallback?.workspaceRootPath),
    activeWorkspaceRoot: pickStr(record, 'activeWorkspaceRoot', fallback?.activeWorkspaceRoot),
    trashRootPath: pickStr(record, 'trashRootPath', fallback?.trashRootPath),
    managedRoots: pickRawStrArr(record, 'managedRoots', fallback?.managedRoots),
    ready: asBoolean(record.ready) ?? fallback?.ready,
    linkedResourceCount: pickNum(record, 'linkedResourceCount', fallback?.linkedResourceCount),
    totalFiles: pickNum(record, 'totalFiles', fallback?.totalFiles),
    totalDirectories: pickNum(record, 'totalDirectories', fallback?.totalDirectories),
    totalSizeBytes: pickNum(record, 'totalSizeBytes', fallback?.totalSizeBytes),
    lastUpdatedAt: pickStr(record, 'lastUpdatedAt', fallback?.lastUpdatedAt),
    selectedPath: pickStr(record, 'selectedPath', fallback?.selectedPath),
    nodes: Array.isArray(record.nodes)
      ? record.nodes.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      : fallback?.nodes,
    notes: asStringArray(record.notes) ?? fallback?.notes,
    preview: mapCanonicalSandboxPreview(record.preview ?? record.previewData, fallback?.preview, true),
    recentCommands: asRecordArray(record.recentCommands ?? record.recent_commands) ?? fallback?.recentCommands,
    latestCommand: asRecord(record.latestCommand ?? record.latest_command) ?? fallback?.latestCommand ?? null,
    authority: mapWorkspaceAuthority(record.authority, fallback?.authority),
    capabilitySummary: asRecord(record.capabilitySummary ?? record.capability_summary) ?? fallback?.capabilitySummary,
    threatSummary: asRecord(record.threatSummary ?? record.threat_summary) ?? fallback?.threatSummary,
  };
}

export function mapActiveThread(
  value: unknown,
  fallback: BootstrapData['memory']['activeThread'],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): BootstrapData['memory']['activeThread'] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  const record = asRecord(value);
  if (!record || (incomingWorkspaceId && !trainingRecordMatchesWorkspace(record, incomingWorkspaceId))) {
    return workspaceChanged ? undefined : fallback;
  }
  return mapCanonicalActiveThread(record, asString, workspaceChanged ? undefined : fallback);
}

function mapMemoryWorkspace(
  value: unknown,
  fallback: BootstrapData['memory']['workspace'],
): BootstrapData['memory']['workspace'] {
  const record = asRecord(value);
  if (!record) return fallback;
  const incomingAnswerMode = pickRawStr(record, 'answerMode');
  const answerMode = incomingAnswerMode ? toAnswerPolicy(incomingAnswerMode) : undefined;
  const responseLanguage = toComposerLanguage(pickRawStr(record, 'responseLanguage'));
  const incomingWorkspaceId = pickRawStr(record, 'workspaceId');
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
    ? selectPlanRuntimeForScope(record.latest_plan_runtime ?? record.latestPlanRuntime, {
        workspaceId: incomingWorkspaceId,
      })
    : normalizePlanRuntimeRecovery(record.latest_plan_runtime ?? record.latestPlanRuntime);
  const latestProviderCapability = normalizeProviderCapabilityRecovery(
    record.latest_provider_capability ?? record.latestProviderCapability,
  );
  const latestStreamingCheckpoint = recoverStreamingCheckpointAfterRestart(
    record.latest_streaming_checkpoint ?? record.latestStreamingCheckpoint,
  );
  const selection = asRecord(record.live_training_selection ?? record.liveTrainingSelection);
  const scopedSandbox = asRecord(
    scopedTrainingSubmodeValue(
      record.resource_sandbox ?? record.resourceSandbox,
      incomingWorkspaceId,
      sameWorkspace,
    ),
  );
  const effectivePath = pickStr(scopedSandbox, 'effectivePath');
  const defaultPath = pickStr(scopedSandbox, 'defaultPath');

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
    followCurrentFile: pickBool(record, 'followCurrentFile', fb?.followCurrentFile),
    contextDetail: toContextDetail(pickRawStr(record, 'contextDetail')) ?? fb?.contextDetail,
    includeCurrentFile: pickBool(record, 'includeCurrentFile', fb?.includeCurrentFile),
    includeSelection: pickBool(record, 'includeSelection', fb?.includeSelection),
    includeDiagnostics: pickBool(record, 'includeDiagnostics', fb?.includeDiagnostics),
    includeRelatedFiles: pickBool(record, 'includeRelatedFiles', fb?.includeRelatedFiles),
    learnerName: pickRawStr(record, 'learnerName', fb?.learnerName),
    projectContext: pickRawStr(record, 'projectContext', fb?.projectContext),
    preferredRhythm: pickRawStr(record, 'preferredRhythm', fb?.preferredRhythm),
    preferredLearningMode: pickRawStr(record, 'preferredLearningMode', fb?.preferredLearningMode),
    onboardingRequest: pickRawStr(record, 'onboardingRequest', fb?.onboardingRequest),
    latestLearningFocusArea: pickRawStr(record, 'latestLearningFocusArea', fb?.latestLearningFocusArea),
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
      ? { workspaceId: pickRawStr(selection, 'workspaceId'), cardId: pickRawStr(selection, 'cardId'), selectedAt: pickRawStr(selection, 'selectedAt') }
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
            configuredPath: pickStr(scopedSandbox, 'configuredPath', fb?.resourceSandbox?.configuredPath),
            effectivePath,
            defaultPath,
            source: asText(scopedSandbox.source) === 'custom' ? 'custom' : 'recommended',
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
    ? selectResourcesForScope(value, { workspaceId: incomingWorkspaceId })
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
  const record = asRecord(value);
  if (!record) return undefined;
  const resourceId = pickStr(record, 'resourceId');
  const title =
    asText(record.title) ?? pickStr(record, 'resourceTitle') ?? asText(record.name);
  if (!resourceId || !title) return undefined;
  return {
    resourceId,
    title,
    deletedAt: pickStr(record, 'deletedAt'),
    collectionPath: pickStr(record, 'collectionPath'),
    recoverable: asBoolean(record.recoverable) ?? false,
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
    const record = asRecord(item);
    const role = asString(record?.role) === 'user' ? 'user' : 'assistant';
    const metadata = asRecord(record?.metadata);
    const imagePreviews = mapMessageImagePreviews(metadata?.image_previews);
    const durationMs = asNumber(metadata?.duration_ms);
    const truncated = metadata?.truncated === true ? true : undefined;
    const stoppedPartialReply = asString(metadata?.stopped_partial_reply);
    const artifacts = mapMessageArtifacts(metadata?.artifacts, asString, {
      maxBullets: 3,
      maxVerification: 3,
      omitEmptyArrays: true,
    })?.filter((artifact) => Boolean(artifact.kind && artifact.title));
    return {
      id: asString(record?.id) ?? `message-${index + 1}`,
      role,
      author: role === 'user' ? '你' : 'Trainer',
      body: asString(record?.content) ?? '',
      timestamp: formatTimestamp(asString(record?.timestamp)),
      sourceView: normalizeConversationSourceView(asString(metadata?.active_view)),
      sourceResourceIds: asStringArray(metadata?.resource_ids),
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
      contextNote: asString(metadata?.context_note),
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
      const record = asRecord(item);
      const label = typeof item === 'string' ? item : asString(record?.label);
      if (!label) {
        return undefined;
      }
      const rawAction = asString(record?.action);
      const action =
        rawAction === 'plan' ||
        rawAction === 'next_task' ||
        rawAction === 'review' ||
        rawAction === 'hint' ||
        rawAction === 'retry_review' ||
        rawAction === 'task'
          ? rawAction
          : inferSuggestedAction(label);
      const artifactKind = asString(record?.artifact_kind);
      return {
        id: asString(record?.id) ?? `suggested-${index + 1}`,
        label,
        action,
        rationale: asString(record?.rationale),
        artifactKind: artifactKind ? toArtifactKind(artifactKind) : undefined,
        prompt: asString(record?.prompt),
        focusArea: asString(record?.focus_area),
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
    timestamp: formatTimestamp(new Date().toISOString()),
  };
}

function mapConversationSupport(
  metadata: UnknownRecord | undefined,
): ConversationMessageView['support'] | undefined {
  const support = asRecord(metadata?.support);
  if (!support) return undefined;
  const preview = asString(support.preview);
  const lines = asStringArray(support.lines)?.slice(0, 6);
  return !preview && (!lines || lines.length === 0) ? undefined : { preview, lines };
}
