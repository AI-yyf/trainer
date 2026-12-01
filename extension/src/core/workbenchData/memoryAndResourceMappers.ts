import { normalizeTrainerMessageParts } from "../../../../shared/src/protocol";
import { normalizeResourceSearchMode } from "../../../../shared/src/resourceSearch";
import { mapResearchBriefCatalog, mapResearchPreparation } from "../../../../shared/src/researchBrief";
import { deriveResourceTrustState } from "../../../../shared/src/resourceTrust";
import { describeWorkspaceAuthoritySummary } from "../../../../shared/src/workspaceAuthority";
import { normalizeTrainerCustomSkills } from "../../../../shared/src/skillCatalog";
import { extractHumanCentricSnapshotState } from "../../../../shared/src/snapshotMapper";
import { normalizePlanRuntimeRecovery, normalizeProviderCapabilityRecovery, recoverStreamingCheckpointAfterRestart, selectPlanRuntimeForScope, selectResourcesForScope, isCurrentForWorkspace, trainingRecordMatchesWorkspace } from "../../../../shared/src/workspaceRecoveryGovernance";
import type { BootstrapData, ConversationArtifactView, ConversationMessageView, ResourceDetailRecordView, ResourceRecordView, SuggestedActionView, EvidenceItemView } from "../types";
import type { UnknownRecord, SandboxAuthorityView, FirstLookSummaryView } from "./types";
import { asRecord, asString, asText, asNumber, asBoolean, asStringArray, asRecordArray, canonicalResourceFields, formatTimestamp, inferSuggestedAction, toAnswerPolicy, toComposerLanguage, toArtifactKind, toFirstLookFolderRole, toProjectTypeGuess, toSuggestedAction, toContextDetail, toMemoryScope, toWorkingSetMode, toReviewCadence, toReviewReminderMode, asResourceKind, asResourceStatus, asPreviewTier } from "./coercion";
import { workspaceIdsChanged, emptyLiveEvidenceQueue } from "./defaults";
import { leftoverFallbackTitleIsNotLiveForBoundPlan } from "./recovery";
import { scopedTrainingSubmodeValue, scopedLatestTransferState, mapTrainerWorkspaceAdmission, mapTrainerProjectsList, mapDueReviews } from "./trainingMappers";
import { mapCoachingAdaptation, mapSubplans, mapCurrentFocus } from "./planAndCoachingMappers";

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
    subplans: mapSubplans(record.subplans, fallback.subplans),
    providerDiagnostics:
      asRecordArray(record.provider_diagnostics) ?? asRecordArray(record.providerDiagnostics) ?? fallback.providerDiagnostics,
    selectedResourceDetail: mapResourceDetail(
      record.selected_resource_detail ?? record.selectedResourceDetail,
      workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId)
        ? undefined
        : fallback.selectedResourceDetail,
    ),
    sandboxPreview: mapSandboxPreview(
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
    ),
    sandboxState: mapSandboxState(
      scopedTrainingSubmodeValue(
        record.sandbox_state ?? record.sandboxState,
        incomingWorkspaceId,
        !workspaceChanged,
      ),
      workspaceChanged ? undefined : fallback.sandboxState,
    ),
    workspaceUnderstanding: mapWorkspaceUnderstanding(
      scopedTrainingSubmodeValue(
        record.workspace_understanding ?? record.workspaceUnderstanding,
        incomingWorkspaceId,
        !workspaceChanged,
      ),
      workspaceChanged ? undefined : fallback.workspaceUnderstanding,
    ),
    ...humanCentric,
    workspace: mapMemoryWorkspace(record.workspace, fallback.workspace),
  };
}

function mapResourceDetail(
  value: unknown,
  fallback: BootstrapData['memory']['selectedResourceDetail'],
): BootstrapData['memory']['selectedResourceDetail'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const base = mapResource(record);
  const id =
    asText(record.id) ??
    asText(record.resource_id) ??
    asText(record.resourceId) ??
    base?.id ??
    fallback?.id;
  const title =
    asText(record.title) ??
    asText(record.name) ??
    asText(record.resource_title) ??
    asText(record.resourceTitle) ??
    base?.title ??
    fallback?.title;
  if (!id || !title) {
    return fallback;
  }

  return {
    ...(base ?? fallback ?? {}),
    id,
    title,
    kind:
      asResourceKind(asText(record.kind)) ??
      asResourceKind(asText(record.preview_kind)) ??
      asResourceKind(asText(record.previewKind)) ??
      base?.kind ??
      fallback?.kind ??
      'text',
    status:
      asResourceStatus(asText(record.status)) ??
      base?.status ??
      fallback?.status ??
      'ready',
    summary:
      asText(record.summary) ??
      asText(record.match_summary) ??
      asText(record.matchSummary) ??
      base?.summary ??
      fallback?.summary ??
      '',
    source: asText(record.source) ?? asText(record.path) ?? base?.source ?? fallback?.source,
    canonicalSource:
      asText(record.canonical_source) ?? asText(record.canonicalSource) ?? base?.canonicalSource ?? fallback?.canonicalSource,
    sourceType: asText(record.source_type) ?? asText(record.sourceType) ?? base?.sourceType ?? fallback?.sourceType,
    fileType: asText(record.file_type) ?? asText(record.fileType) ?? base?.fileType ?? fallback?.fileType,
    projectScope:
      asText(record.project_scope) ?? asText(record.projectScope) ?? base?.projectScope ?? fallback?.projectScope,
    trustState:
      asText(record.trust_state) ?? asText(record.trustState) ?? base?.trustState ?? fallback?.trustState,
    trustScore: asNumber(record.trust_score) ?? asNumber(record.trustScore) ?? base?.trustScore ?? fallback?.trustScore,
    freshness:
      asText(record.freshness) === 'fresh' || asText(record.freshness) === 'stale' || asText(record.freshness) === 'unknown'
        ? (asText(record.freshness) as ResourceDetailRecordView['freshness'])
        : base?.freshness ?? fallback?.freshness,
    indexState: asText(record.index_state) ?? asText(record.indexState) ?? base?.indexState ?? fallback?.indexState,
    citationId: asText(record.citation_id) ?? asText(record.citationId) ?? base?.citationId ?? fallback?.citationId,
    previewTier: asPreviewTier(asText(record.preview_tier) ?? asText(record.previewTier)) ?? base?.previewTier ?? fallback?.previewTier,
    previewKind: asText(record.preview_kind) ?? asText(record.previewKind) ?? base?.previewKind ?? fallback?.previewKind,
    rankScore: asNumber(record.rank_score) ?? asNumber(record.rankScore) ?? base?.rankScore ?? fallback?.rankScore,
    rankReasons: asStringArray(record.rank_reasons ?? record.rankReasons) ?? base?.rankReasons ?? fallback?.rankReasons,
    matchSummary: asText(record.match_summary) ?? asText(record.matchSummary) ?? base?.matchSummary ?? fallback?.matchSummary,
    canInjectTrainingCard:
      asBoolean(record.can_inject_training_card) ??
      asBoolean(record.canInjectTrainingCard) ??
      base?.canInjectTrainingCard ??
      fallback?.canInjectTrainingCard,
    qualityFlags: asStringArray(record.quality_flags ?? record.qualityFlags) ?? base?.qualityFlags ?? fallback?.qualityFlags,
    sandboxPath: asText(record.sandbox_path) ?? asText(record.sandboxPath) ?? base?.sandboxPath ?? fallback?.sandboxPath,
    sandboxOrigin: asText(record.sandbox_origin) ?? asText(record.sandboxOrigin) ?? base?.sandboxOrigin ?? fallback?.sandboxOrigin,
    sandboxSyncedAt:
      asText(record.sandbox_synced_at) ?? asText(record.sandboxSyncedAt) ?? base?.sandboxSyncedAt ?? fallback?.sandboxSyncedAt,
    sandboxDirty:
      asBoolean(record.sandbox_dirty) ?? asBoolean(record.sandboxDirty) ?? base?.sandboxDirty ?? fallback?.sandboxDirty,
    extractedArtifactPath:
      asText(record.extracted_artifact_path) ??
      asText(record.extractedArtifactPath) ??
      base?.extractedArtifactPath ??
      fallback?.extractedArtifactPath,
    updatedAt: asText(record.updated_at) ?? asText(record.updatedAt) ?? base?.updatedAt ?? fallback?.updatedAt,
    sourceItems: asStringArray(record.source_items ?? record.sourceItems) ?? fallback?.sourceItems,
    tags: asStringArray(record.tags) ?? fallback?.tags,
    warnings: asStringArray(record.warnings) ?? fallback?.warnings,
  };
}

function mapSandboxPreview(
  value: unknown,
  fallback: BootstrapData['memory']['sandboxPreview'],
): BootstrapData['memory']['sandboxPreview'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const path = asText(record.path) ?? fallback?.path;
  if (!path) {
    return fallback;
  }

  const structuredData = asRecord(record.structured_data) ?? asRecord(record.structuredData);
  const metadata = asRecord(record.metadata) ?? fallback?.metadata;

  return {
    path,
    relativePath: asText(record.relative_path) ?? asText(record.relativePath) ?? fallback?.relativePath,
    title: asText(record.title) ?? fallback?.title,
    fileKind: asText(record.file_kind) ?? asText(record.fileKind) ?? fallback?.fileKind,
    previewTier: asText(record.preview_tier) ?? asText(record.previewTier) ?? fallback?.previewTier,
    previewKind: asText(record.preview_kind) ?? asText(record.previewKind) ?? fallback?.previewKind,
    languageHint: asText(record.language_hint) ?? asText(record.languageHint) ?? fallback?.languageHint,
    renderedFrom: asText(record.rendered_from) ?? asText(record.renderedFrom) ?? fallback?.renderedFrom,
    content: asText(record.content) ?? fallback?.content,
    excerpt: asText(record.excerpt) ?? fallback?.excerpt,
    html: asText(record.html) ?? fallback?.html,
    isBinary: asBoolean(record.is_binary) ?? asBoolean(record.isBinary) ?? fallback?.isBinary,
    isEditable: asBoolean(record.is_editable) ?? asBoolean(record.isEditable) ?? fallback?.isEditable,
    canNativeOpen: asBoolean(record.can_native_open) ?? asBoolean(record.canNativeOpen) ?? fallback?.canNativeOpen,
    structuredData: structuredData ?? fallback?.structuredData,
    metadata,
    assetUri: asText(record.asset_uri) ?? asText(record.assetUri) ?? fallback?.assetUri,
  };
}

export function mapWorkspaceAuthority(
  value: unknown,
  fallback: SandboxAuthorityView,
): SandboxAuthorityView {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const activeWorkspaceRoot =
    asText(record.activeWorkspaceRoot) ?? asText(record.active_workspace_root) ?? fallback?.activeWorkspaceRoot;
  const writeEvidence = asRecord(record.resourceWriteEvidence ?? record.resource_write_evidence);
  const rootUri = asText(record.rootUri) ?? asText(record.root_uri) ?? fallback?.rootUri;
  const authoritySource =
    asText(record.authoritySource) ?? asText(record.authority_source) ?? fallback?.authoritySource;
  const remoteName = asText(record.remoteName) ?? asText(record.remote_name) ?? fallback?.remoteName;
  const authorityMode = asText(record.authorityMode) ?? asText(record.authority_mode) ?? fallback?.authorityMode;
  const permissionLevel =
    asText(record.permissionLevel) ?? asText(record.permission_level) ?? fallback?.permissionLevel;
  const permissionLabel =
    asText(record.permissionLabel) ?? asText(record.permission_label) ?? fallback?.permissionLabel;
  const allowedOperations =
    asStringArray(record.allowedOperations ?? record.allowed_operations) ?? fallback?.allowedOperations;
  const mountedSources =
    asStringArray(record.mountedSources ?? record.mounted_sources) ?? fallback?.mountedSources;
  const ledgerEntryCount =
    asNumber(record.ledgerEntryCount) ?? asNumber(record.ledger_entry_count) ?? fallback?.ledgerEntryCount;
  const checkpointCount =
    asNumber(record.checkpointCount) ?? asNumber(record.checkpoint_count) ?? fallback?.checkpointCount;
  const trashRoot = asText(record.trashRoot) ?? asText(record.trash_root) ?? fallback?.trashRoot;
  const nextSafeAction =
    asText(record.nextSafeAction) ??
    asText(record.next_safe_action) ??
    fallback?.nextSafeAction ??
    describeWorkspaceAuthoritySummary(
      {
        activeWorkspaceRoot,
        rootUri,
        authoritySource,
        remoteName,
        authorityMode,
        permissionLevel,
        permissionLabel,
        allowedOperations,
        mountedSources,
        ledgerEntryCount,
        checkpointCount,
        trashRoot,
      },
      'en-US',
    ).nextSafeAction;

  return {
    activeWorkspaceRoot,
    rootUri,
    authoritySource,
    remoteName,
    authorityMode,
    authorityScope: asText(record.authorityScope ?? record.authority_scope),
    resourceWriteAllowed: asBoolean(record.resourceWriteAllowed ?? record.resource_write_allowed),
    resourceWriteEvidence: writeEvidence ? {
      operation: asText(writeEvidence.operation),
      scope: asText(writeEvidence.scope),
      targetRoot: asText(writeEvidence.targetRoot ?? writeEvidence.target_root),
      allowed: asBoolean(writeEvidence.allowed),
      reason: asText(writeEvidence.reason),
    } : undefined,
    permissionLevel,
    permissionLabel,
    allowedOperations,
    mountedSources,
    ledgerEntryCount,
    checkpointCount,
    trashRoot,
    nextSafeAction,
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
    rootPath: asText(record.rootPath) ?? asText(record.root_path) ?? fallback?.rootPath,
    sandboxRootPath:
      asText(record.sandboxRootPath) ?? asText(record.sandbox_root_path) ?? fallback?.sandboxRootPath,
    workspaceRootPath:
      asText(record.workspaceRootPath) ?? asText(record.workspace_root_path) ?? fallback?.workspaceRootPath,
    activeWorkspaceRoot:
      asText(record.activeWorkspaceRoot) ?? asText(record.active_workspace_root) ?? fallback?.activeWorkspaceRoot,
    trashRootPath: asText(record.trashRootPath) ?? asText(record.trash_root_path) ?? fallback?.trashRootPath,
    managedRoots:
      asStringArray(record.managedRoots ?? record.managed_roots) ?? fallback?.managedRoots,
    ready: asBoolean(record.ready) ?? fallback?.ready,
    linkedResourceCount:
      asNumber(record.linkedResourceCount) ?? asNumber(record.linked_resource_count) ?? fallback?.linkedResourceCount,
    totalFiles: asNumber(record.totalFiles) ?? asNumber(record.total_files) ?? fallback?.totalFiles,
    totalDirectories:
      asNumber(record.totalDirectories) ?? asNumber(record.total_directories) ?? fallback?.totalDirectories,
    totalSizeBytes:
      asNumber(record.totalSizeBytes) ?? asNumber(record.total_size_bytes) ?? fallback?.totalSizeBytes,
    lastUpdatedAt:
      asText(record.lastUpdatedAt) ?? asText(record.last_updated_at) ?? fallback?.lastUpdatedAt,
    selectedPath: asText(record.selectedPath) ?? asText(record.selected_path) ?? fallback?.selectedPath,
    nodes: Array.isArray(record.nodes)
      ? record.nodes.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
      : fallback?.nodes,
    notes: asStringArray(record.notes) ?? fallback?.notes,
    preview: mapSandboxPreview(record.preview ?? record.previewData, fallback?.preview),
    recentCommands: asRecordArray(record.recentCommands ?? record.recent_commands) ?? fallback?.recentCommands,
    latestCommand: asRecord(record.latestCommand ?? record.latest_command) ?? fallback?.latestCommand ?? null,
    authority: mapWorkspaceAuthority(record.authority, fallback?.authority),
    capabilitySummary:
      asRecord(record.capabilitySummary) ?? asRecord(record.capability_summary) ?? fallback?.capabilitySummary,
    threatSummary:
      asRecord(record.threatSummary) ?? asRecord(record.threat_summary) ?? fallback?.threatSummary,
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
  const useFallback = !workspaceChanged;
  return {
    scenario: asString(record.scenario) ?? (useFallback ? fallback?.scenario : undefined),
    focusArea: asString(record.focus_area) ?? (useFallback ? fallback?.focusArea : undefined),
    summary: asString(record.summary) ?? (useFallback ? fallback?.summary : undefined),
    nextStep: asString(record.next_step) ?? (useFallback ? fallback?.nextStep : undefined),
    blocker: asString(record.blocker) ?? (useFallback ? fallback?.blocker : undefined),
    verifiedResult: asString(record.verified_result) ?? (useFallback ? fallback?.verifiedResult : undefined),
    decision: asString(record.decision) ?? (useFallback ? fallback?.decision : undefined),
    teachingNote: asString(record.teaching_note) ?? (useFallback ? fallback?.teachingNote : undefined),
    confidence: asString(record.confidence) ?? (useFallback ? fallback?.confidence : undefined),
    evidence: asStringArray(record.evidence) ?? (useFallback ? fallback?.evidence : undefined),
    updatedAt: asString(record.updated_at) ?? (useFallback ? fallback?.updatedAt : undefined),
  };
}

function mapFirstLookSummary(
  value: unknown,
  fallback: FirstLookSummaryView | undefined,
): FirstLookSummaryView | undefined {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const folderRole = toFirstLookFolderRole(asString(record.folder_role));
  const projectTypeGuess = toProjectTypeGuess(asString(record.project_type_guess));
  const subjectFamily =
    asString(record.subject_family) ?? asString(record.subjectFamily);
  const confidence = asNumber(record.confidence);
  const whyThisGuess = asString(record.why_this_guess) ?? asString(record.whyThisGuess) ?? "";
  const entryPoints = asStringArray(record.entry_points) ?? asStringArray(record.entryPoints) ?? [];
  const directoryAnchors =
    asStringArray(record.directory_anchors) ?? asStringArray(record.directoryAnchors) ?? [];
  const coreModulesOrMaterials =
    asStringArray(record.core_modules_or_materials) ?? asStringArray(record.coreModulesOrMaterials) ?? [];
  const riskZones = asStringArray(record.risk_zones) ?? asStringArray(record.riskZones) ?? [];
  const trainingOpportunities =
    asStringArray(record.training_opportunities) ?? asStringArray(record.trainingOpportunities) ?? [];
  const unknowns = asStringArray(record.unknowns) ?? [];
  const recommendedNextStep =
    asString(record.recommended_next_step) ?? asString(record.recommendedNextStep) ?? "";
  const classificationMethod = asString(record.classification_method) ?? asString(record.classificationMethod);
  const classifiedAt = asString(record.classified_at) ?? asString(record.classifiedAt) ?? "";

  if (
    !folderRole &&
    !projectTypeGuess &&
    !subjectFamily &&
    confidence === undefined &&
    !whyThisGuess &&
    entryPoints.length === 0 &&
    directoryAnchors.length === 0 &&
    coreModulesOrMaterials.length === 0 &&
    riskZones.length === 0 &&
    trainingOpportunities.length === 0 &&
    unknowns.length === 0 &&
    !recommendedNextStep &&
    !classificationMethod &&
    !classifiedAt
  ) {
    return fallback;
  }

  return {
    folderRole: folderRole ?? fallback?.folderRole ?? 'mixed_uncertain',
    projectTypeGuess: projectTypeGuess ?? fallback?.projectTypeGuess ?? 'unknown',
    subjectFamily:
      subjectFamily === 'literature'
        ? 'literature'
        : subjectFamily === 'code'
          ? 'code'
          : fallback?.subjectFamily ?? 'code',
    confidence: confidence ?? fallback?.confidence ?? 0,
    whyThisGuess: whyThisGuess || fallback?.whyThisGuess || '',
    entryPoints: entryPoints.length > 0 ? entryPoints : fallback?.entryPoints ?? [],
    directoryAnchors: directoryAnchors.length > 0 ? directoryAnchors : fallback?.directoryAnchors ?? [],
    coreModulesOrMaterials:
      coreModulesOrMaterials.length > 0 ? coreModulesOrMaterials : fallback?.coreModulesOrMaterials ?? [],
    riskZones: riskZones.length > 0 ? riskZones : fallback?.riskZones ?? [],
    trainingOpportunities:
      trainingOpportunities.length > 0 ? trainingOpportunities : fallback?.trainingOpportunities ?? [],
    unknowns: unknowns.length > 0 ? unknowns : fallback?.unknowns ?? [],
    recommendedNextStep: recommendedNextStep || fallback?.recommendedNextStep || '',
    classificationMethod:
      classificationMethod === 'llm_enhanced' ? 'llm_enhanced' : 'heuristic',
    classifiedAt: classifiedAt || fallback?.classifiedAt || new Date().toISOString(),
  };
}

function mapWorkspaceUnderstanding(
  value: unknown,
  fallback: BootstrapData['memory']['workspaceUnderstanding'],
): BootstrapData['memory']['workspaceUnderstanding'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const firstLookSummary = mapFirstLookSummary(
    record.first_look_summary ?? record.firstLookSummary,
    fallback?.firstLookSummary,
  );
  const repoSummary = asString(record.repo_summary) ?? asString(record.repoSummary) ?? '';
  const entryPoints = asStringArray(record.entry_points) ?? asStringArray(record.entryPoints) ?? [];
  const featureLanes = asStringArray(record.feature_lanes) ?? asStringArray(record.featureLanes) ?? [];
  const riskZones = asStringArray(record.risk_zones) ?? asStringArray(record.riskZones) ?? [];
  const trainingOpportunities =
    asStringArray(record.training_opportunities) ?? asStringArray(record.trainingOpportunities) ?? [];
  const resourceBrief = asString(record.resource_brief) ?? asString(record.resourceBrief) ?? '';

  if (
    !repoSummary &&
    entryPoints.length === 0 &&
    featureLanes.length === 0 &&
    riskZones.length === 0 &&
    trainingOpportunities.length === 0 &&
    !resourceBrief &&
    !firstLookSummary
  ) {
    return fallback;
  }

  return {
    repoSummary: repoSummary || fallback?.repoSummary || '',
    entryPoints: entryPoints.length > 0 ? entryPoints : fallback?.entryPoints ?? [],
    featureLanes: featureLanes.length > 0 ? featureLanes : fallback?.featureLanes ?? [],
    riskZones: riskZones.length > 0 ? riskZones : fallback?.riskZones ?? [],
    trainingOpportunities:
      trainingOpportunities.length > 0 ? trainingOpportunities : fallback?.trainingOpportunities ?? [],
    resourceBrief: resourceBrief || fallback?.resourceBrief || '',
    firstLookSummary,
    updatedAt: asString(record.updated_at) ?? asString(record.updatedAt) ?? fallback?.updatedAt ?? new Date().toISOString(),
  };
}

function mapMemoryWorkspace(
  value: unknown,
  fallback: BootstrapData['memory']['workspace'],
): BootstrapData['memory']['workspace'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const coachDefaults = asRecord(record.coach_defaults ?? record.coachDefaults);
  const toggles = asRecord(
    coachDefaults?.workspace_memory_toggles ??
      coachDefaults?.workspaceMemoryToggles ??
      record.workspace_memory_toggles ??
      record.workspaceMemoryToggles,
  );
  const incomingAnswerMode = asString(record.answer_mode) ?? asString(record.answerMode);
  const answerMode = incomingAnswerMode ? toAnswerPolicy(incomingAnswerMode) : undefined;
  const responseLanguage = toComposerLanguage(
    asString(record.response_language) ?? asString(record.responseLanguage),
  );
  const incomingWorkspaceId = asString(record.workspace_id) ?? asString(record.workspaceId);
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

  return {
    workspaceId: incomingWorkspaceId ?? (sameWorkspace ? fallbackWorkspaceId : undefined),
    responseLanguage: responseLanguage ?? (sameWorkspace ? fallback?.responseLanguage : undefined),
    answerMode: answerMode ?? (sameWorkspace ? fallback?.answerMode : undefined),
    resourceSearchMode:
      record.resource_search_mode || record.resourceSearchMode
        ? normalizeResourceSearchMode(
            record.resource_search_mode ?? record.resourceSearchMode,
            sameWorkspace ? fallback?.resourceSearchMode ?? 'lexical' : 'lexical',
          )
        : sameWorkspace
          ? fallback?.resourceSearchMode
          : undefined,
    followCurrentFile:
      asBoolean(record.follow_current_file) ??
      asBoolean(record.followCurrentFile) ??
      (sameWorkspace ? fallback?.followCurrentFile : undefined),
    contextDetail:
      toContextDetail(asString(record.context_detail) ?? asString(record.contextDetail)) ??
      (sameWorkspace ? fallback?.contextDetail : undefined),
    includeCurrentFile:
      asBoolean(record.include_current_file) ??
      asBoolean(record.includeCurrentFile) ??
      (sameWorkspace ? fallback?.includeCurrentFile : undefined),
    includeSelection:
      asBoolean(record.include_selection) ??
      asBoolean(record.includeSelection) ??
      (sameWorkspace ? fallback?.includeSelection : undefined),
    includeDiagnostics:
      asBoolean(record.include_diagnostics) ??
      asBoolean(record.includeDiagnostics) ??
      (sameWorkspace ? fallback?.includeDiagnostics : undefined),
    includeRelatedFiles:
      asBoolean(record.include_related_files) ??
      asBoolean(record.includeRelatedFiles) ??
      (sameWorkspace ? fallback?.includeRelatedFiles : undefined),
    learnerName:
      asString(record.learner_name) ??
      asString(record.learnerName) ??
      (sameWorkspace ? fallback?.learnerName : undefined),
    projectContext:
      asString(record.project_context) ??
      asString(record.projectContext) ??
      (sameWorkspace ? fallback?.projectContext : undefined),
    preferredRhythm:
      asString(record.preferred_rhythm) ??
      asString(record.preferredRhythm) ??
      (sameWorkspace ? fallback?.preferredRhythm : undefined),
    preferredLearningMode:
      asString(record.preferred_learning_mode) ??
      asString(record.preferredLearningMode) ??
      (sameWorkspace ? fallback?.preferredLearningMode : undefined),
    onboardingRequest:
      asString(record.onboarding_request) ??
      asString(record.onboardingRequest) ??
      (sameWorkspace ? fallback?.onboardingRequest : undefined),
    latestLearningFocusArea:
      asString(record.latest_learning_focus_area) ??
      asString(record.latestLearningFocusArea) ??
      (sameWorkspace ? fallback?.latestLearningFocusArea : undefined),
    latestTransferState:
      scopedLatestTransferState(
        record.latest_transfer_state ?? record.latestTransferState,
        incomingWorkspaceId,
        sameWorkspace,
      ) ?? (sameWorkspace ? fallback?.latestTransferState : undefined),
    latestPlanRuntime: latestPlanRuntime ?? (sameWorkspace ? fallback?.latestPlanRuntime : undefined),
    liveTrainingSelection: (() => {
      const selection = asRecord(record.live_training_selection ?? record.liveTrainingSelection);
      if (!selection) return undefined;
      return {
        workspaceId: asString(selection.workspace_id) ?? asString(selection.workspaceId),
        cardId: asString(selection.card_id) ?? asString(selection.cardId),
        selectedAt: asString(selection.selected_at) ?? asString(selection.selectedAt),
      };
    })(),
    latestProviderCapability:
      latestProviderCapability ?? (sameWorkspace ? fallback?.latestProviderCapability : undefined),
    latestStreamingCheckpoint:
      latestStreamingCheckpoint ?? (sameWorkspace ? fallback?.latestStreamingCheckpoint : undefined),
    trainerWorkspace: mapTrainerWorkspaceAdmission(
      scopedTrainingSubmodeValue(
        record.trainer_workspace ?? record.trainerWorkspace,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      sameWorkspace ? fallback?.trainerWorkspace : undefined,
    ),
    trainerProjects: mapTrainerProjectsList(
      scopedTrainingSubmodeValue(
        record.trainer_projects ?? record.trainerProjects,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      sameWorkspace ? fallback?.trainerProjects : undefined,
    ),
    resourceSandbox: (() => {
      const scopedSandbox = asRecord(
        scopedTrainingSubmodeValue(
          record.resource_sandbox ?? record.resourceSandbox,
          incomingWorkspaceId,
          sameWorkspace,
        ),
      );
      const chromeSandbox = sameWorkspace ? fallback?.resourceSandbox : undefined;
      if (
        scopedSandbox &&
        asText(scopedSandbox.effective_path ?? scopedSandbox.effectivePath) &&
        asText(scopedSandbox.default_path ?? scopedSandbox.defaultPath)
      ) {
        return {
          configuredPath:
            asText(scopedSandbox.configured_path ?? scopedSandbox.configuredPath) ??
            chromeSandbox?.configuredPath,
          effectivePath:
            asText(scopedSandbox.effective_path ?? scopedSandbox.effectivePath) ??
            chromeSandbox?.effectivePath ??
            '',
          defaultPath:
            asText(scopedSandbox.default_path ?? scopedSandbox.defaultPath) ??
            chromeSandbox?.defaultPath ??
            '',
          source: asText(scopedSandbox.source) === 'custom' ? 'custom' : 'recommended',
          status: 'ready',
        };
      }
      return chromeSandbox;
    })(),
    coachDefaults: (() => {
      const chromeDefaults = sameWorkspace ? fallback?.coachDefaults : undefined;
      const incomingMemoryScope =
        asString(coachDefaults?.memory_scope ?? coachDefaults?.memoryScope ?? record.memory_scope ?? record.memoryScope);
      const incomingWorkingSetMode =
        asString(
          coachDefaults?.working_set_mode ??
            coachDefaults?.workingSetMode ??
            record.working_set_mode ??
            record.workingSetMode,
        );
      const incomingReviewCadence =
        asString(
          coachDefaults?.review_cadence ??
            coachDefaults?.reviewCadence ??
            record.review_cadence ??
            record.reviewCadence,
        );
      const incomingReviewReminderMode =
        asString(
          coachDefaults?.review_reminder_mode ??
            coachDefaults?.reviewReminderMode ??
            record.review_reminder_mode ??
            record.reviewReminderMode,
        );
      const incomingCustomSkills =
        coachDefaults?.custom_skills ??
        coachDefaults?.customSkills ??
        record.custom_skills ??
        record.customSkills;
      if (
        !coachDefaults &&
        !incomingMemoryScope &&
        !incomingWorkingSetMode &&
        !incomingReviewCadence &&
        !incomingReviewReminderMode &&
        incomingCustomSkills === undefined
      ) {
        return chromeDefaults;
      }
      return {
        memoryScope: toMemoryScope(incomingMemoryScope) ?? chromeDefaults?.memoryScope,
        workingSetMode: toWorkingSetMode(incomingWorkingSetMode) ?? chromeDefaults?.workingSetMode,
        reviewCadence: toReviewCadence(incomingReviewCadence) ?? chromeDefaults?.reviewCadence,
        reviewReminderMode:
          toReviewReminderMode(incomingReviewReminderMode) ?? chromeDefaults?.reviewReminderMode,
        workspaceMemoryToggles: toggles
          ? {
              decisions:
                asBoolean(toggles.decisions) ?? chromeDefaults?.workspaceMemoryToggles?.decisions,
              patterns:
                asBoolean(toggles.patterns) ?? chromeDefaults?.workspaceMemoryToggles?.patterns,
              resources:
                asBoolean(toggles.resources) ?? chromeDefaults?.workspaceMemoryToggles?.resources,
            }
          : chromeDefaults?.workspaceMemoryToggles,
        // Only emit the key when a real value exists — an explicit
        // `customSkills: undefined` would wipe locally pending skills the next
        // time this snapshot spreads over the layout chrome.
        ...(incomingCustomSkills !== undefined
          ? { customSkills: normalizeTrainerCustomSkills(incomingCustomSkills) }
          : chromeDefaults?.customSkills !== undefined
            ? { customSkills: chromeDefaults.customSkills }
            : {}),
      };
    })(),
  };
}

export function mapResources(
  value: unknown,
  fallback: ResourceRecordView[],
  incomingWorkspaceId?: string,
  previousWorkspaceId?: string,
): ResourceRecordView[] {
  const workspaceChanged = workspaceIdsChanged(incomingWorkspaceId, previousWorkspaceId);
  if (!Array.isArray(value)) {
    return workspaceChanged ? [] : fallback;
  }
  const incoming = incomingWorkspaceId
    ? selectResourcesForScope(value, { workspaceId: incomingWorkspaceId })
    : value;
  return incoming
    .map((item) => mapResource(item))
    .filter((item): item is ResourceRecordView => item !== undefined);
}

export function mapResource(value: unknown): ResourceRecordView | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const parseStatus = asText(record.parse_status) ?? asText(record.parseStatus);
  const indexStatus = asText(record.index_status) ?? asText(record.indexStatus);
  let status = asResourceStatus(asText(record.status)) ?? 'ready';
  if (parseStatus === 'failed' || indexStatus === 'failed') {
    status = 'attention';
  } else if (parseStatus || indexStatus) {
    status = parseStatus === 'parsed' && indexStatus === 'indexed' ? 'ready' : 'indexing';
  }
  const freshness = asText(record.freshness);
  const trustScore = asNumber(record.trust_score) ?? asNumber(record.trustScore);
  const qualityFlags = asStringArray(record.quality_flags ?? record.qualityFlags);
  const trustState =
    asText(record.trust_state) ??
    asText(record.trustState) ??
    (trustScore !== undefined || freshness !== undefined || qualityFlags !== undefined
      ? deriveResourceTrustState({ trustScore, freshness, qualityFlags })
      : undefined);
  return {
    id: asText(record.id) ?? asText(record.resource_id) ?? asText(record.resourceId) ?? 'resource',
    title:
      asText(record.name) ??
      asText(record.title) ??
      asText(record.resource_title) ??
      asText(record.resourceTitle) ??
      '资源',
    kind:
      asResourceKind(asText(record.kind)) ??
      asResourceKind(asText(record.file_kind)) ??
      asResourceKind(asText(record.fileKind)) ??
      'text',
    status,
    summary: asText(record.summary) ?? asText(record.match_summary) ?? asText(record.matchSummary) ?? '',
    source: asText(record.source) ?? asText(record.path),
    collectionPath: asText(record.collection_path) ?? asText(record.collectionPath),
    collectionRoot: asText(record.collection_root) ?? asText(record.collectionRoot),
    canonicalSource: asText(record.canonical_source) ?? asText(record.canonicalSource),
    sourceItems: asStringArray(record.source_items ?? record.sourceItems),
    tags: asStringArray(record.tags),
    warnings: asStringArray(record.warnings),
    sourceType: asText(record.source_type) ?? asText(record.sourceType),
    fileType: asText(record.file_type) ?? asText(record.fileType),
    projectScope: asText(record.project_scope) ?? asText(record.projectScope),
    trustState,
    trustScore,
    freshness:
      freshness === 'fresh' || freshness === 'stale' || freshness === 'unknown' ? freshness : undefined,
    indexState: asText(record.index_state) ?? asText(record.indexState) ?? indexStatus,
    citationId: asText(record.citation_id) ?? asText(record.citationId),
    previewTier: asPreviewTier(asText(record.preview_tier) ?? asText(record.previewTier)),
    previewKind: asText(record.preview_kind) ?? asText(record.previewKind),
    rankScore: asNumber(record.rank_score) ?? asNumber(record.rankScore),
    rankReasons: asStringArray(record.rank_reasons ?? record.rankReasons),
    matchSummary: asText(record.match_summary) ?? asText(record.matchSummary),
    canInjectTrainingCard:
      asBoolean(record.can_inject_training_card) ?? asBoolean(record.canInjectTrainingCard),
    qualityFlags,
    sandboxPath: asText(record.sandbox_path) ?? asText(record.sandboxPath),
    sandboxOrigin: asText(record.sandbox_origin) ?? asText(record.sandboxOrigin),
    sandboxSyncedAt: asText(record.sandbox_synced_at) ?? asText(record.sandboxSyncedAt),
    sandboxDirty: asBoolean(record.sandbox_dirty) ?? asBoolean(record.sandboxDirty),
    extractedArtifactPath:
      asText(record.extracted_artifact_path) ?? asText(record.extractedArtifactPath),
    ...canonicalResourceFields(record),
    updatedAt: asText(record.updated_at) ?? asText(record.updatedAt),
  };
}

function mapDeletedResource(
  value: unknown,
): NonNullable<BootstrapData['deletedResources']>[number] | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const resourceId = asText(record.resource_id) ?? asText(record.resourceId);
  const title =
    asText(record.title) ??
    asText(record.resource_title) ??
    asText(record.resourceTitle) ??
    asText(record.name);
  if (!resourceId || !title) {
    return undefined;
  }
  return {
    resourceId,
    title,
    deletedAt: asText(record.deleted_at) ?? asText(record.deletedAt),
    collectionPath: asText(record.collection_path) ?? asText(record.collectionPath),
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

function mapConversationImagePreviews(
  value: unknown,
): BootstrapData['conversation'][number]['imagePreviews'] {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const previews: NonNullable<BootstrapData['conversation'][number]['imagePreviews']> = [];
  for (const item of value) {
    const record = asRecord(item);
    const id = asString(record?.id);
    const mimeType = asString(record?.mime_type ?? record?.mimeType);
    const dataUrl = asString(record?.data_url ?? record?.dataUrl);
    if (!id || !mimeType || !dataUrl) {
      continue;
    }
    if (!/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(dataUrl)) {
      continue;
    }
    const name = asString(record?.name);
    previews.push({
      id,
      mimeType,
      dataUrl,
      ...(name ? { name } : {}),
    });
  }
  return previews.length > 0 ? previews : undefined;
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
    const imagePreviews = mapConversationImagePreviews(metadata?.image_previews);
    return {
      id: asString(record?.id) ?? `message-${index + 1}`,
      role,
      author: role === 'user' ? '你' : 'Trainer',
      body: asString(record?.content) ?? '',
      timestamp: formatTimestamp(asString(record?.timestamp)),
      sourceView: normalizeConversationSourceView(metadata?.active_view),
      sourceResourceIds: asStringArray(metadata?.resource_ids),
      ...(typeof asNumber(metadata?.duration_ms) === "number" ? { durationMs: asNumber(metadata?.duration_ms) } : {}),
      researchPreparation: mapResearchPreparation(metadata?.research_preparation),
      parts: mapConversationParts(metadata),
      ...(imagePreviews ? { imagePreviews } : {}),
      // Context provenance (intent / mode / strategy / selection / file) stays
      // in the raw metadata for diagnostics, but the thread no longer prints
      // it under every user turn: Copilot-style chat keeps the user bubble to
      // what the learner actually said.
      artifacts: mapConversationArtifacts(metadata),
      contextNote: asString(metadata?.context_note),
      support: mapConversationSupport(metadata),
    };
  });
}

function normalizeConversationSourceView(
  value: unknown,
): ConversationMessageView['sourceView'] | undefined {
  const normalized = asString(value);
  return normalized === 'coach' ||
    normalized === 'plan' ||
    normalized === 'resources' ||
    normalized === 'training' ||
    normalized === 'settings'
    ? normalized
    : undefined;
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

function mapConversationArtifacts(
  metadata: UnknownRecord | undefined,
): ConversationArtifactView[] | undefined {
  if (!metadata || !Array.isArray(metadata.artifacts)) {
    return undefined;
  }

  const artifacts = metadata.artifacts
    .map((item) => asRecord(item))
    .filter((item): item is UnknownRecord => Boolean(item))
    .map<ConversationArtifactView>((item) => ({
      kind: toArtifactKind(asString(item.kind)),
      title: asString(item.title) ?? 'Artifact',
      summary: asString(item.summary),
      content: asString(item.content),
      bullets: asStringArray(item.bullets)?.slice(0, 3),
      teaser: asString(item.teaser),
      recommendedAction: toSuggestedAction(asString(item.recommended_action)),
      rationale: asString(item.rationale),
      focusArea: asString(item.focus_area),
      verification: asStringArray(item.verification)?.slice(0, 3),
      metadata: asRecord(item.metadata) ?? undefined,
    }))
    .filter((artifact) => Boolean(artifact.kind && artifact.title));

  return artifacts.length > 0 ? artifacts : undefined;
}

function mapConversationParts(
  metadata: UnknownRecord | undefined,
): ConversationMessageView['parts'] | undefined {
  if (!metadata) {
    return undefined;
  }
  return normalizeTrainerMessageParts(metadata.parts);
}

function mapConversationSupport(
  metadata: UnknownRecord | undefined,
): ConversationMessageView['support'] | undefined {
  if (!metadata) {
    return undefined;
  }

  const support = asRecord(metadata.support);
  if (!support) {
    return undefined;
  }

  const preview = asString(support.preview);
  const lines = asStringArray(support.lines)?.slice(0, 6);
  if (!preview && (!lines || lines.length === 0)) {
    return undefined;
  }

  return {
    preview: preview ?? undefined,
    lines,
  };
}
