import * as path from "node:path";
import type { ResourceVersionCheckResult } from "../../../../shared/src/models";
import type { ComposerLanguage } from "../../../../shared/src/types";
import { createEmptyTrainerStreamingState, type TrainerOperationMessage } from "../../../../shared/src/protocol";
import { defaultCapabilitiesForProtocol, normalizeProviderProtocol, providerEndpointIdentity, providerProtocolFamily } from "../../../../shared/src/providerProtocols";
import { providerTransportIsConfigured } from "../../../../shared/src/providerStatus";
import { looksLikeCoachSurfaceNoise } from "../../../../shared/src/snapshotMapper";
import { stripHostLastTestSecrets } from "../../../../shared/src/hostLastTestGovernance";
import type { RecoveryScope } from "../../../../shared/src/workspaceRecoveryGovernance";
import type { AffectStateView, BootstrapData, CapabilityFlags, EvaluationReportView, ImplementationGuideView, LearnerStateView, HostMessage, LiveContextView, LearningPlanView, NextStepHintView, PrincipleNoteView, ProviderConfig, ProviderSummary, ProviderConfigView, ProjectAdaptationGuideView, SidecarStatus, TaskSpecView, TeachingDecisionView, TrainerHostState, ToneDecisionView, WorkspaceSnapshot, ProviderTestOutcomeSummary } from "../types";
import { asString, truncateText } from "./coercion";
import { DEFAULT_BOOTSTRAP_COPY_LANGUAGE, defaultBootstrapCopy } from "./defaultBootstrapCopy";

export function coachSurfaceText(value: unknown): string | undefined {
  const text = asString(value);
  if (!text) {
    return undefined;
  }
  const normalized = text.trim().replace(/\s+/g, ' ');
  if (!normalized || looksLikeCoachSurfaceNoise(normalized)) {
    return undefined;
  }
  return normalized;
}

/**
 * Builds the first `BootstrapData` of a session.
 *
 * The language argument is required in arity so a caller cannot forget it:
 * TypeScript rejects a call that omits it. It stays nullable because the
 * activation-time default has no workspace language yet, the runtime-data
 * reset may run before the sidecar reported one, and the compiled module is
 * also loaded by the extension's JavaScript test harness, which cannot pass a
 * language. `undefined` falls back to the shipped zh-CN default, which is what
 * this product has always rendered.
 */
export function createDefaultBootstrapData(
  workspace: WorkspaceSnapshot,
  provider: ProviderConfig | undefined,
  sidecar: SidecarStatus | undefined,
  language: ComposerLanguage | undefined,
): BootstrapData {
  const resolvedSidecar: SidecarStatus = sidecar ?? {
    lifecycle: 'idle',
    host: '127.0.0.1',
    canStart: true,
  };
  const copyLanguage: ComposerLanguage = language ?? DEFAULT_BOOTSTRAP_COPY_LANGUAGE;
  return applyDerivedHostState(
    {
      workspaceName: workspaceName(workspace),
      sessionLabel: defaultBootstrapCopy(copyLanguage, "sessionLabel"),
      connection: {
        state: 'offline',
        provider: toProviderSummary(provider),
      },
      providerConfig: toProviderConfigView(provider, false),
      liveContext: toLiveContext(workspace),
      profile: {
        learnerName: defaultBootstrapCopy(copyLanguage, "learnerName"),
        goals: [defaultBootstrapCopy(copyLanguage, "firstGoal")],
        weeklyHours: 4,
        preferredStyle: 'auto',
        answerPolicy: 'auto',
        focusAreas: [],
        targetProject: undefined,
        preferredRhythm: undefined,
        preferredLearningMode: undefined,
        onboardingRequest: undefined,
        projectContext: undefined,
      },
      plan: {
        id: 'plan-pending',
        title: defaultBootstrapCopy(copyLanguage, "planPendingTitle"),
        frozen: false,
        cadence: defaultBootstrapCopy(copyLanguage, "planWeeklyCadence"),
        summary: defaultBootstrapCopy(copyLanguage, "planPendingSummary"),
        stages: [],
      },
      task: {
        id: 'task-pending',
        title: defaultBootstrapCopy(copyLanguage, "taskPendingTitle"),
        description: defaultBootstrapCopy(copyLanguage, "taskPendingDescription"),
        constraints: [],
        acceptanceCriteria: [],
        nextActionLabel: defaultBootstrapCopy(copyLanguage, "taskPendingNextAction"),
      },
      evaluation: {
        headline: defaultBootstrapCopy(copyLanguage, "evaluationPendingHeadline"),
        summary: defaultBootstrapCopy(copyLanguage, "evaluationPendingSummary"),
        passRate: 0,
        updatedAt: defaultBootstrapCopy(copyLanguage, "evaluationNotRun"),
        checks: [],
        nextStep: defaultBootstrapCopy(copyLanguage, "evaluationPendingNextStep"),
      },
      memory: {
        currentFocus: defaultBootstrapCopy(copyLanguage, "memoryPendingFocus"),
        weakSpots: [],
        recentWins: [],
        reviewSummary: defaultBootstrapCopy(copyLanguage, "memoryPendingReviewSummary"),
        reviewRhythm: defaultBootstrapCopy(copyLanguage, "noReviewScheduled"),
        dueReviews: [],
        teachingObservations: [],
        memoryEvidence: [],
        workspace: {},
      },
      workspaceTrainingState: undefined,
      coachingState: {
        scenario: 'general',
        answerMode: 'guided',
        learnerSignal: 'steady',
        summary: defaultBootstrapCopy(copyLanguage, "coachingPendingSummary"),
        nextStep: defaultBootstrapCopy(copyLanguage, "coachingPendingNextStep"),
        encouragement: defaultBootstrapCopy(copyLanguage, "coachingPendingEncouragement"),
        updatedAt: new Date().toISOString(),
      },
      learnerState: undefined,
      affectState: undefined,
      teachingDecision: undefined,
      toneDecision: undefined,
      implementationGuide: undefined,
      projectIdeas: [],
      projectAdaptationGuide: undefined,
      projectSources: [],
      principleNotes: undefined,
      coachTurn: undefined,
      coachFocus: undefined,
      coachOrientation: undefined,
      planRuntimeStatus: undefined,
      nextStepHint: undefined,
      reviewQueueSummary: defaultBootstrapCopy(copyLanguage, "noReviewScheduled"),
      nextReviewDue: undefined,
      streamingState: createEmptyTrainerStreamingState(),
      resources: [],
      conversation: [],
      suggestedActions: [],
    },
    provider,
    resolvedSidecar,
    workspace,
    undefined,
  );
}

export function applyDerivedHostState(
  data: BootstrapData,
  provider: ProviderConfig | undefined,
  sidecar: SidecarStatus,
  workspace: WorkspaceSnapshot,
  sessionId: string | undefined,
  providerHasApiKey = data.providerConfig.apiKeyConfigured,
): BootstrapData {
  const baseProviderConfig = toProviderConfigView(provider, providerHasApiKey);
  const preserveProviderSupplement =
    providerEndpointIdentity(data.providerConfig.baseUrl) === providerEndpointIdentity(baseProviderConfig.baseUrl) &&
    data.providerConfig.profileId === baseProviderConfig.profileId &&
    normalizeProviderProtocol(data.providerConfig.protocol) === normalizeProviderProtocol(baseProviderConfig.protocol);
  // Keep the memory subtree reference-stable when only the window-trust flag
  // is involved: incremental sync compares subtree identity first, and a
  // rebuilt memory object would force a large fingerprint on every patch.
  const memoryNext =
    data.memory?.workspace?.windowTrusted === workspace.trusted
      ? data.memory
      : {
          ...data.memory,
          workspace: {
            ...data.memory.workspace,
            // Host window trust verdict (VS Code workspace trust). The sidecar
            // capability summary only appears after the first classification, so
            // the webview falls back to this flag on a genuine first run.
            windowTrusted: workspace.trusted,
          },
        };

  return {
    ...data,
    workspaceName: workspaceName(workspace),
    sessionLabel: sessionId ?? data.sessionLabel,
    workspace: {
      ...data.workspace,
      remoteName: workspace.remoteName,
      isRemoteWorkspace: workspace.isRemoteWorkspace,
    },
    memory: memoryNext,
    connection: {
      state: toConnectionState(sidecar),
      provider: toProviderSummary(provider),
    },
    providerConfig: preserveProviderSupplement
      ? {
          ...baseProviderConfig,
          availableModels: data.providerConfig.availableModels,
          resolvedModel: data.providerConfig.model === baseProviderConfig.model
            ? data.providerConfig.resolvedModel : baseProviderConfig.resolvedModel,
          modelCapabilities:
            Object.keys(data.providerConfig.modelCapabilities ?? {}).length > 0
              ? data.providerConfig.modelCapabilities
              : baseProviderConfig.modelCapabilities,
          modelListStatus: data.providerConfig.modelListStatus,
          modelListDetail: data.providerConfig.modelListDetail,
          cacheFetchedAt: data.providerConfig.cacheFetchedAt,
          cacheExpiresAt: data.providerConfig.cacheExpiresAt,
          cacheSource: data.providerConfig.cacheSource,
          modelErrorCategory: data.providerConfig.modelErrorCategory,
          modelStatusCode: data.providerConfig.modelStatusCode,
          modelRetryable: data.providerConfig.modelRetryable,
          protocolDiagnostic: data.providerConfig.protocolDiagnostic,
          taskBindingDiagnostics: data.providerConfig.taskBindingDiagnostics,
          modelDiagnostics: data.providerConfig.modelDiagnostics,
          modelTest: data.providerConfig.model === baseProviderConfig.model ? data.providerConfig.modelTest : undefined,
          modelListing: data.providerConfig.modelListing,
          diagnostics: data.providerConfig.diagnostics,
          warnings: data.providerConfig.warnings,
          // The dashboard (template catalog, diagnostics) only ever arrives
          // through a patch; the profile list itself is re-read from the store.
          profileCount: baseProviderConfig.profileCount ?? data.providerConfig.profileCount,
          profileHistory: baseProviderConfig.profileHistory ?? data.providerConfig.profileHistory,
          providerProfiles: baseProviderConfig.providerProfiles ?? data.providerConfig.providerProfiles,
          providerDashboard: data.providerConfig.providerDashboard,
          lastTestResult: isCompatibleLastTestResult(baseProviderConfig, data.providerConfig.lastTestResult)
            ? (stripHostLastTestSecrets({
                ...(data.providerConfig.lastTestResult as unknown as Record<string, unknown>),
              }) as unknown as BootstrapData['providerConfig']['lastTestResult'])
            : undefined,
        }
      : baseProviderConfig,
    liveContext: toLiveContext(workspace),
  };
}

export function toBootstrapPayload(state: TrainerHostState): BootstrapData {
  return {
    ...state.bootstrap,
    streamingState:
      state.streamingState ?? state.bootstrap.streamingState ?? createEmptyTrainerStreamingState(),
  };
}

type OperationStatusMeta = Pick<
  TrainerOperationMessage,
  'code' | 'curated' | 'currentRevision' | 'gateKind' | 'resourceOperation'
>;

export function toOperationStatus(
  ok: boolean,
  message: string,
  providerTest?: ProviderTestOutcomeSummary,
  resourceCapture?: { resourceId: string; title?: string; deduped: boolean; focusBinding?: string },
  resourceVersionResults?: ResourceVersionCheckResult[],
  meta?: OperationStatusMeta,
): HostMessage {
  return {
    type: 'operation/status',
    payload: {
      tone: ok ? 'success' : 'error',
      message,
      ...(meta?.code ? { code: meta.code } : {}),
      ...(meta?.curated ? { curated: true } : {}),
      ...(meta?.currentRevision !== undefined ? { currentRevision: meta.currentRevision } : {}),
      ...(meta?.gateKind ? { gateKind: meta.gateKind } : {}),
      ...(meta?.resourceOperation ? { resourceOperation: meta.resourceOperation } : {}),
      ...(resourceCapture ? { resourceCapture } : {}),
      ...(resourceVersionResults ? { resourceVersionResults } : {}),
      ...(providerTest ? { providerTest: {
        ...(typeof providerTest.ok === 'boolean' ? { ok: providerTest.ok } : {}),
        ...(typeof providerTest.errorCategory === 'string' ? { errorCategory: providerTest.errorCategory } : {}),
        ...(typeof providerTest.statusCode === 'number' ? { statusCode: providerTest.statusCode } : {}),
        ...(typeof providerTest.retryable === 'boolean' ? { retryable: providerTest.retryable } : {}),
      } } : {}),
    },
  };
}

// A configured provider should never read as "unconfigured" just because its
// name field is empty — fall back to the model name so the connected service
// is identified meaningfully.
const UNCONFIGURED_PROVIDER_NAME = '未配置模型服务';

function providerDisplayName(provider: ProviderConfig | undefined): string {
  if (!provider) return UNCONFIGURED_PROVIDER_NAME;
  const name = provider.name?.trim();
  if (name && name !== UNCONFIGURED_PROVIDER_NAME) return name;
  const model = provider.model?.trim();
  if (model) return model;
  return UNCONFIGURED_PROVIDER_NAME;
}

function toProviderSummary(provider: ProviderConfig | undefined): ProviderSummary {
  const protocol = normalizeProviderProtocol(provider?.protocol);
  const capabilities: CapabilityFlags =
    provider?.capabilities ?? defaultCapabilitiesForProtocol(protocol);

  return {
    name: providerDisplayName(provider),
    model: provider?.model ?? '未选择模型',
    capabilities,
    protocol,
    protocolFamily: provider ? providerProtocolFamily(protocol) : undefined,
  };
}

function toProviderConfigView(
  provider: ProviderConfig | undefined,
  apiKeyConfigured: boolean,
): ProviderConfigView {
  const capabilities: CapabilityFlags =
    provider?.capabilities ?? defaultCapabilitiesForProtocol(normalizeProviderProtocol(provider?.protocol));
  const protocol = normalizeProviderProtocol(provider?.protocol);

  return {
    configured: providerTransportIsConfigured(provider),
    name: providerDisplayName(provider),
    baseUrl: provider?.baseUrl ?? '',
    model: provider?.model ?? '',
    contextWindowTokens: provider?.contextWindowTokens,
    maxOutputTokens: provider?.maxOutputTokens,
    apiKeyConfigured,
    capabilities,
    protocol,
    protocolFamily: provider ? providerProtocolFamily(protocol) : undefined,
    connectionType: provider?.connectionType,
    requestDefaults: provider?.requestDefaults ?? {},
    thinkingConfig: provider?.thinkingConfig,
    profileId: provider?.profileId,
    profileLabel: provider?.profileLabel,
    profileMode: provider?.profileMode,
    // Saved connections travel with the active config. The composer's other
    // connection groups and the Settings connection list are rendered from
    // them, and every host patch re-derives this view, so they have to be part
    // of it: a one-off patch from refreshProviderProfiles was dropped here.
    profileCount: provider?.profileCount,
    profileHistory: provider?.profileHistory,
    providerProfiles: provider?.providerProfiles,
    credentialMode: provider?.credentialMode,
    ignoreSystemProxy: Boolean(provider?.ignoreSystemProxy),
    availableModels: provider?.availableModels ?? [],
    catalogModels: provider?.catalogModels ?? [],
    allowedModels: provider?.allowedModels ?? [],
    deniedModels: provider?.deniedModels ?? [],
    modelAliases: provider?.modelAliases ?? {},
    resolvedModel: provider?.model,
    modelCapabilities: provider?.modelCapabilities ?? {},
    modelTokenLimits: provider?.modelTokenLimits,
    taskBindings: provider?.taskBindings ?? {},
    embeddingModel: provider?.embeddingModel,
    catalogSource: provider?.catalogSource,
    cacheTtlSeconds: provider?.cacheTtlSeconds,
    modelListStatus: apiKeyConfigured ? 'idle' : 'idle',
    modelListDetail: undefined,
    cacheFetchedAt: undefined,
    cacheExpiresAt: undefined,
    cacheSource: undefined,
    modelErrorCategory: undefined,
    modelStatusCode: undefined,
    modelRetryable: undefined,
    workspaceSecretConfigured:
      provider?.credentialMode === 'workspace_secret' ? apiKeyConfigured : undefined,
    lastTestResult: undefined,
  };
}

function isCompatibleLastTestResult(
  provider: ProviderConfigView,
  result: ProviderConfigView['lastTestResult'],
): boolean {
  if (!result) {
    return false;
  }
  const resultProtocol = result.protocol ? normalizeProviderProtocol(result.protocol) : undefined;
  if (provider.profileId?.trim()) {
    if (!result.profileId?.trim() || result.profileId.trim() !== provider.profileId.trim()) {
      return false;
    }
  } else if (result.profileId?.trim()) {
    return false;
  }
  return (
    providerEndpointIdentity(result.baseUrl) === providerEndpointIdentity(provider.baseUrl) &&
    result.model.trim() === provider.model.trim() &&
    (!resultProtocol || resultProtocol === normalizeProviderProtocol(provider.protocol))
  );
}

export function recoveryScopeFromProvider(
  workspaceId: string | undefined,
  provider: Pick<ProviderConfigView, 'profileId' | 'name' | 'baseUrl' | 'model'>,
): RecoveryScope | undefined {
  const scopedWorkspaceId = workspaceId?.trim();
  if (!scopedWorkspaceId) {
    return undefined;
  }
  return {
    workspaceId: scopedWorkspaceId,
    providerProfileId: provider.profileId?.trim() || undefined,
    providerName: provider.name,
    baseUrl: provider.baseUrl,
    model: provider.model,
  };
}

export function toLiveContext(workspace: WorkspaceSnapshot): LiveContextView {
  const diagnosticsSummary =
    workspace.diagnosticErrors || workspace.diagnosticWarnings
      ? `${workspace.diagnosticErrors ?? 0} 个错误，${workspace.diagnosticWarnings ?? 0} 个警告`
      : '当前没有诊断问题';

  return {
    activeFile: workspace.activeFile,
    activeLanguageId: workspace.activeLanguageId,
    selectionRange: workspace.selectionRange,
    selectionPreview: truncateText(workspace.selectionText),
    diagnosticsSummary,
    documentVersion: workspace.documentVersion,
    recentFiles: workspace.recentFiles ?? [],
    recentEditedFiles: workspace.recentEditedFiles ?? [],
    relatedFiles: workspace.relatedFiles ?? [],
    diagnosticErrors: workspace.diagnosticErrors,
    diagnosticWarnings: workspace.diagnosticWarnings,
  };
}

function toConnectionState(sidecar: SidecarStatus): BootstrapData['connection']['state'] {
  if (sidecar.lifecycle === 'ready') {
    return 'connected';
  }
  if (sidecar.lifecycle === 'starting') {
    return 'starting';
  }
  return 'offline';
}

function workspaceName(workspace: WorkspaceSnapshot): string {
  if (!workspace.workspaceFolder) {
    return 'Trainer 工作区';
  }
  const normalized = workspace.workspaceFolder.replace(/\\/g, '/');
  return path.posix.basename(normalized) || workspace.workspaceFolder;
}

export function workspaceIdsChanged(incomingWorkspaceId?: string, previousWorkspaceId?: string): boolean {
  const incomingId = incomingWorkspaceId?.trim() ?? '';
  const previousId = previousWorkspaceId?.trim() ?? '';
  return Boolean(incomingId) && Boolean(previousId) && incomingId !== previousId;
}

export function emptyLivePlan(): LearningPlanView {
  return {
    id: '',
    title: '',
    frozen: false,
    cadence: '',
    summary: '',
    stages: [],
  };
}

export function emptyLiveCoachingState(): NonNullable<BootstrapData['coachingState']> {
  return {
    scenario: 'general',
    answerMode: 'guided',
    learnerSignal: 'steady',
    summary: '',
    nextStep: '',
    encouragement: '',
    updatedAt: '',
  };
}

export function emptyLiveEvidenceQueue(): NonNullable<BootstrapData['memory']['evidenceQueue']> {
  return {
    pending: [],
    deferred: [],
    adopted: [],
    rejected: [],
    history: [],
    totalCount: 0,
  };
}

export function emptyLiveEvaluation(): EvaluationReportView {
  return {
    headline: '',
    summary: '',
    passRate: 0,
    updatedAt: '',
    checks: [],
    nextStep: '',
  };
}

export function emptyLiveLearnerState(): LearnerStateView {
  return {
    currentConfidence: 0,
    frustrationLevel: 0,
    attemptCountRecent: 0,
    needsRescue: false,
    needsReview: false,
    preferredHintDepth: 'guided',
    learnerSignal: 'steady',
    activeFocus: '',
    evidence: [],
  };
}

export function emptyLiveTeachingDecision(): TeachingDecisionView {
  return {
    mode: 'guided',
    reason: '',
    primaryGoal: '',
    lessonShape: '',
    exerciseShape: '',
    teachingStrategy: '',
    closingMove: '',
    artifactPriority: [],
    shouldEndWithQuestion: false,
    shouldGenerateExercise: false,
    shouldRevealCode: false,
    shouldProducePlanArtifact: false,
    shouldTriggerDeepAnalysis: false,
    shouldFocusOnImplementationSteps: false,
    toneProfile: 'steady',
    focusArea: '',
  };
}

export function emptyLiveAffectState(): AffectStateView {
  return {
    frustrationLevel: 0,
    confidenceLevel: 0.5,
    momentumLevel: 0.5,
    needsReassurance: false,
    urgencyLevel: 'medium',
  };
}

export function emptyLiveToneDecision(): ToneDecisionView {
  return {
    tone: 'steady',
    verbosityBias: 'medium',
    acknowledgeProgress: false,
    avoidOverwhelm: false,
  };
}

export function emptyLiveImplementationGuide(): ImplementationGuideView {
  return {
    ideaSummary: '',
    scopeBoundary: '',
    mvpDefinition: '',
    currentStep: '',
    nextSteps: [],
    validationStrategy: [],
    openQuestions: [],
  };
}

export function emptyLiveAdaptationGuide(): ProjectAdaptationGuideView {
  return {
    targetOutcome: '',
    currentConstraints: [],
    affectedAreas: [],
    preserveAreas: [],
    firstMigrationStep: '',
    migrationSequence: [],
    validationCheckpoints: [],
    rollbackNotes: [],
  };
}

export function emptyLivePrincipleNotes(): PrincipleNoteView {
  return {
    currentPrinciple: '',
    whyItMatters: '',
    commonMistake: '',
    applyNow: '',
    transferTargets: [],
  };
}

export function emptyLiveCoachTurn(): NonNullable<BootstrapData['coachTurn']> {
  return {
    scenario: 'general',
    learnerSignal: 'steady',
    summary: '',
    nextStep: '',
  };
}

export function emptyLiveCoachFocus(): NonNullable<BootstrapData['coachFocus']> {
  return {
    currentFocus: '',
    nextStep: '',
    firstTurnPriority: '',
    strategyPreferenceSummary: '',
    continuitySummary: '',
  };
}

export function emptyLiveTask(): TaskSpecView {
  return {
    id: '',
    title: '',
    description: '',
    constraints: [],
    acceptanceCriteria: [],
    nextActionLabel: '',
  };
}

export function emptyLiveNextStepHint(): NextStepHintView {
  return {
    title: '',
    summary: '',
  };
}

export function emptyLiveCoachingAdaptation(): NonNullable<BootstrapData['memory']['coachingAdaptation']> {
  return {
    summary: '',
    evidence: [],
  };
}
