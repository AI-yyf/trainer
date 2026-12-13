import * as vscode from "vscode";
import type { CommandContext } from "../../core/commandContext";
import { SIDECAR_DEFAULTS } from "../../core/constants";
import { SidecarRequestAbortedError, type SSEMessage } from "../../core/httpClient";
import { recordSendFirstTokenMs } from "../../core/runtimeMetrics";
import { currentSessionActivationGeneration, ensureInitialSession, isCurrentSessionActivation } from "../../core/runtimeRehydration";
import { sameProviderRequestIdentity } from "../../../../shared/src/providerProtocols";
import type { CommandExecutionResult, ProviderConfig } from "../../core/types";
import { mergeMemorySummarySnapshot, mergeSessionMessageSnapshot } from "../../core/workbenchData";
import { getRuntimeWorkspaceContext, getRuntimeWorkspaceId } from "../workspaceContext";
import { providerBaseUrlIsLocalService } from "../../../../shared/src/providerStatus";
import { buildWorkspaceFileSnapshot, noteRequestedWorkspaceFileToolResult, noteRequestedWorkspaceFilesFromSessionResponse } from "../../core/workspaceFileSnapshot";
import { createEmptyTrainerStreamingState, normalizeTrainerStreamingState, normalizeTurnMemoryUpdates, toolResultWasSkipped, upsertTrainerToolActivity, type TrainerStreamingState } from "../../../../shared/src/protocol";
import { appendTurnProcessNote, appendTurnReasoningSegment, parseToolCallArguments } from "../../../../shared/src/turnProcessTimeline";
import { normalizeLatestTokenUsage } from "../../../../shared/src/snapshotMapper";
import { mapStreamStatusToReliabilityPhase } from "../../../../shared/src/operationReliabilityGovernance";
import type { ComposerLanguage } from "../../../../shared/src/types";
import { sanitizeErrorSurfaceText, sanitizeHostToolResult } from "../../../../shared/src/errorSurfaceSanitizer";
import { asNonEmptyString } from "../trainingRestoreGovernance";
import { cancelTrainingCardStreamCommand, hasActiveTrainingCardStream } from "../trainingCommands";
import { sidecarStatusMessage } from "../../core/sidecarStatusCopy";
import { isLibraryMutatingActivity, noteResourceOrganizationToolResult, noteResourceOrganizationFromSessionResponse, consumeResourceOrganizationConfirmed, notifyResourceOrganizationPending } from "./organizationHooks";
import { type StreamAgentCompletionMeta, extractSessionPayload, resourceComposerIntentWire, normalizeAttachments, extractBranchFrom, extractStreamPayload, getCurrentFilePayload, normalizeAnswerMode, usesSessionMessageRoute } from "./contextPayload";
import { activeCoachStreamContexts, type ActiveCoachStream, activeCoachStreams, streamGenerations, nextStreamGeneration, isCurrentCoachStream, isWorkspaceInvalidatedCoachStream, trainerWorkspaceSessionGate, providerImageInputGuard, resolveProviderGuardLanguage, streamAlreadyInProgressMessage, ensureCoachProviderReady, currentStreamingState, updateStreamingState, normalizeErrorText, userFacingErrorText, classifyProviderFailure, patchProviderFailureState, providerUsesWorkspaceSecret, buildCoachProviderRequestBody, friendlyStreamFailureMessage, unusableReplyFailure, extractUnusableReplyFailureFromResponse, resolveStreamOperationReliability, markProviderReplyUnusable, isRetryableTimeoutFailure, extractStreamAgentCompletion } from "./guards";
import { activeWorkspaceRoot, fetchMemorySummaryForWorkspace, branchAndAdoptSession } from "./checkpointsAndSessions";
import { sessionHostCopy } from "./sessionHostCopy";

export async function sendMessageCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const sessionPayload = extractSessionPayload(payload);
  const sessionLanguage = resolveProviderGuardLanguage(context, sessionPayload?.responseLanguage);
  if (!(await context.trustGuard.ensureTrusted('send Trainer session messages'))) {
    return { ok: false, message: sessionHostCopy(sessionLanguage, 'trustRequiredSessionMessages') };
  }

  const workspaceGate = trainerWorkspaceSessionGate(context, payload);
  if (workspaceGate) {
    return workspaceGate;
  }
  const requestWorkspaceId = getRuntimeWorkspaceId(context);
  const requestWorkspaceFolder = context.getHostState().workspace.workspaceFolder;
  const requestIsCurrent = (): boolean =>
    getRuntimeWorkspaceId(context) === requestWorkspaceId &&
    context.getHostState().workspace.workspaceFolder === requestWorkspaceFolder;
  // A session activation during this request invalidates its UI ownership even
  // when the workspace did not change. Without this fence the late response
  // would write the old session id and transcript over the newly opened one.
  const requestActivationGeneration = currentSessionActivationGeneration(context);
  const responseIsStale = (): boolean =>
    !requestIsCurrent() ||
    !isCurrentSessionActivation(context, requestActivationGeneration);

  const message =
    sessionPayload?.text ??
    (await vscode.window.showInputBox({
      title: sessionHostCopy(sessionLanguage, 'inputTitleTrainerMessage'),
      prompt: sessionHostCopy(sessionLanguage, 'inputPromptSessionMessage'),
      ignoreFocusOut: true,
    }));

  if (!message) {
    return { ok: false, message: sessionHostCopy(sessionLanguage, 'noMessageProvided') };
  }

  const branchFrom = extractBranchFrom(payload);
  if (branchFrom) {
    const branched = await branchAndAdoptSession(context, branchFrom);
    if (!branched.ok) {
      return branched;
    }
    if ('cancelled' in branched) {
      return {
        ok: true,
        message: sessionHostCopy(sessionLanguage, 'sessionResponseDiscarded'),
      };
    }
  }

  const providerConfig = context.providerStore.getConfig();
  const apiKey = await context.providerStore.getApiKey();
  if (responseIsStale()) {
    return {
      ok: true,
      message: sessionHostCopy(sessionLanguage, 'sessionResponseDiscarded'),
    };
  }
  if (!providerConfig) {
    return {
      ok: false,
      message: sessionHostCopy(sessionLanguage, 'providerNeededToSend'),
    };
  }
  if (
    !providerUsesWorkspaceSecret(providerConfig) &&
    !providerBaseUrlIsLocalService(providerConfig.baseUrl) &&
    !apiKey?.trim()
  ) {
    return {
      ok: false,
      message: sessionHostCopy(sessionLanguage, 'providerAndKeyNeededToSend'),
    };
  }
  const providerGuard = await ensureCoachProviderReady(context, 'send messages', {
    responseLanguage: sessionPayload?.responseLanguage,
  });
  if (providerGuard) {
    return providerGuard;
  }
  if (responseIsStale()) {
    return {
      ok: true,
      message: sessionHostCopy(sessionLanguage, 'sessionResponseDiscarded'),
    };
  }
  if (sessionPayload?.attachments?.length) {
    const imageGuard = providerImageInputGuard(
      context,
      providerConfig,
      apiKey,
      sessionPayload?.responseLanguage,
    );
    if (imageGuard.blocked) {
      return {
        ok: false,
        message:
          imageGuard.message ??
          sessionHostCopy(sessionLanguage, 'providerImageInputUnsupported'),
      };
    }
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      message:
        sidecarStatusMessage(status, sessionLanguage) ??
        sessionHostCopy(sessionLanguage, 'sidecarUnavailable'),
    };
  }
  if (responseIsStale()) {
    return {
      ok: true,
      message: sessionHostCopy(sessionLanguage, 'sessionResponseDiscarded'),
    };
  }

  const useSessionMessageRoute = usesSessionMessageRoute(sessionPayload);
  const requestPath = useSessionMessageRoute ? '/session/message' : '/turn';
  const initialSessionId =
    context.getSessionId() ??
    (useSessionMessageRoute ? undefined : await ensureInitialSession(context, status.port));
  const workspaceFileSnapshot = await buildWorkspaceFileSnapshot(context);
  const requestBody = {
    session_id: initialSessionId,
    intent: sessionPayload?.intent ?? 'coach',
    intent_source: sessionPayload?.intentSource ?? 'explicit',
    formal_plan_mutation: sessionPayload?.formalPlanMutation === true,
    // Host-armed only — ignore any webview self-attestation.
    resource_organization_confirmed: consumeResourceOrganizationConfirmed(context),
    goals: sessionPayload?.goals ?? [],
    active_view: sessionPayload?.activeView,
    message,
    provider: providerConfig,
    resource_ids: sessionPayload?.resourceIds ?? [],
    resource_composer_intent: resourceComposerIntentWire(sessionPayload?.resourceComposerIntent),
    current_file: await getCurrentFilePayload(context, sessionPayload, message),
    workspace_file_snapshot: workspaceFileSnapshot,
    response_language: sessionPayload?.responseLanguage,
    answer_mode: normalizeAnswerMode(sessionPayload?.answerMode),
    closed_book_assessment:
      typeof sessionPayload?.closedBookAssessment === 'boolean'
        ? sessionPayload.closedBookAssessment
        : undefined,
    assessment_revealed_answer:
      sessionPayload?.assessmentRevealedAnswer === true ? true : undefined,
    goal_mode: sessionPayload?.goalMode === true,
    goal_text: sessionPayload?.goalText?.trim() || undefined,
    teaching_style: sessionPayload?.teachingStyle,
    coach_defaults: sessionPayload?.coachDefaults,
    attachments: normalizeAttachments(sessionPayload?.attachments),
    use_agent_loop: sessionPayload?.useAgentLoop,
    workspace_path:
      getRuntimeWorkspaceContext(context).canonicalProjectPath ??
      activeWorkspaceRoot(context) ??
      undefined,
    request_id:
      sessionPayload?.requestId?.trim() ||
      `coach-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    plan_runtime_recovery: sessionPayload?.planRuntimeRecovery,
    // Mid-session host re-attest (never JSON-omit undefined).
    remote_name: context.getHostState().workspace.remoteName ?? '',
    workspace_trusted: Boolean(context.getHostState().workspace.trusted),
    ...buildCoachProviderRequestBody(context, providerConfig, apiKey),
  };
  const port = status.port;

  const sendRequest = async () =>
    context.sidecarClient.postJson<unknown>(port, requestPath, requestBody, {
      timeoutMs: SIDECAR_DEFAULTS.coachTurnRequestTimeoutMs,
    });

  let response: unknown;
  try {
    response = await sendRequest();
  } catch (error) {
    if (responseIsStale()) {
      throw error;
    }
    const failure = classifyProviderFailure(normalizeErrorText(error));
    if (failure.category) {
      await patchProviderFailureState(context, failure, providerConfig, apiKey);
    }
    if (isRetryableTimeoutFailure(error)) {
      return { ok: false, message: userFacingErrorText(error) };
    }
    throw error;
  }

  if (responseIsStale()) {
    return {
      ok: true,
      message: sessionHostCopy(sessionLanguage, 'sessionResponseDiscarded'),
    };
  }
  const { sessionId, patch } = mergeSessionMessageSnapshot(
    context.getHostState().bootstrap,
    response,
    message,
    getRuntimeWorkspaceId(context),
  );
  try {
    await context.setSessionId(sessionId ?? context.getSessionId());
  } catch (error) {
    // The in-memory id is already updated before the durable write. A failed
    // workspace-state write only affects restore-after-reload; the sidecar has
    // persisted the turn, so reporting the send as failed would be false.
    context.outputChannel.appendLine(
      `[session] session id persistence failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (responseIsStale()) {
    return {
      ok: true,
      message: sessionHostCopy(sessionLanguage, 'sessionResponseDiscarded'),
    };
  }
  try {
    await context.patchWorkbenchData(patch);
  } catch (error) {
    // The turn is already committed server-side. Try a full resync; only when
    // that also fails do we report a partial success with an explicit next
    // action instead of inviting the learner to send the message twice.
    try {
      await context.workbench.syncState();
    } catch {
      return {
        ok: false,
        message: sessionHostCopy(sessionLanguage, 'conversationRefreshFailed'),
        data: response,
      };
    }
  }
  if (!responseIsStale()) {
    noteRequestedWorkspaceFilesFromSessionResponse(context, response);
    const organizationPending = noteResourceOrganizationFromSessionResponse(
      context,
      response,
      sessionPayload?.responseLanguage,
    );
    if (organizationPending) {
      await notifyResourceOrganizationPending(context, organizationPending);
    }
  }
  const replyFailure = extractUnusableReplyFailureFromResponse(response);
  if (replyFailure && requestIsCurrent()) {
    await markProviderReplyUnusable(context, providerConfig, replyFailure, undefined, apiKey);
  }
  return {
    ok: true,
    message: sessionHostCopy(sessionLanguage, 'sessionMessageSent'),
    data: response,
  };
}

export async function sendStreamMessageCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const streamPayload = extractStreamPayload(payload);
  const responseLanguage = resolveProviderGuardLanguage(context, streamPayload?.responseLanguage);
  if (!(await context.trustGuard.ensureTrusted('send Trainer session messages'))) {
    return { ok: false, message: sessionHostCopy(responseLanguage, 'trustRequiredSessionMessages') };
  }

  const workspaceGate = trainerWorkspaceSessionGate(context, payload);
  if (workspaceGate) {
    return workspaceGate;
  }

  if (!streamPayload?.text) {
    return { ok: false, message: sessionHostCopy(responseLanguage, 'noMessageProvided') };
  }
  // A side question is asked on a branch: the conversation is branched at the
  // anchored message and the branch adopted, before this message goes out on
  // it. The main line keeps exactly what it had.
  const branchFrom = extractBranchFrom(payload);
  if (branchFrom) {
    const branched = await branchAndAdoptSession(context, branchFrom);
    if (!branched.ok) {
      return branched;
    }
    // A newer activation or a workspace switch took the screen while branching:
    // this message must not go out on whatever conversation they put there.
    if ('cancelled' in branched) {
      return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
    }
  }
  if (
    activeCoachStreamContexts.has(context) ||
    hasActiveTrainingCardStream(context) ||
    normalizeTrainerStreamingState(context.getStreamingState()).isStreaming
  ) {
    return {
      ok: false,
      message: streamAlreadyInProgressMessage(responseLanguage),
    };
  }

  const streamGeneration = nextStreamGeneration(context);
  activeCoachStreamContexts.add(context);
  let activeCoachStream: ActiveCoachStream | undefined;
  let requestProviderConfig: ProviderConfig | undefined;
  let requestApiKey: string | undefined;
  const CHUNK_COALESCE_WINDOW_MS = 66;
  let pendingChunkText = '';
  let streamedVisibleText = '';
  let lastChunkFlushAt = 0;
  let pendingFlushTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingReasoningText = '';
  let pendingReasoningStep: number | undefined;
  let lastReasoningFlushAt = 0;
  let pendingReasoningFlushTimer: ReturnType<typeof setTimeout> | undefined;
  let reasoningStartedAt: number | undefined;
  let lastReasoningDurationMs: number | undefined;
  const toolStartedAt = new Map<string, number>();
  const clearPendingFlushTimer = (): void => {
    if (pendingFlushTimer !== undefined) {
      clearTimeout(pendingFlushTimer);
      pendingFlushTimer = undefined;
    }
    if (pendingReasoningFlushTimer !== undefined) {
      clearTimeout(pendingReasoningFlushTimer);
      pendingReasoningFlushTimer = undefined;
    }
  };
  try {
    const providerConfig = context.providerStore.getConfig();
    const apiKey = await context.providerStore.getApiKey();
    requestProviderConfig = providerConfig;
    requestApiKey = apiKey;
    if (!providerConfig) {
      return {
        ok: false,
        message: sessionHostCopy(responseLanguage, 'providerNeededToStream'),
      };
    }
    if (
      !providerUsesWorkspaceSecret(providerConfig) &&
      !providerBaseUrlIsLocalService(providerConfig.baseUrl) &&
      !apiKey?.trim()
    ) {
      return {
        ok: false,
        message: sessionHostCopy(responseLanguage, 'providerAndKeyNeededToStream'),
      };
    }
    const providerGuard = await ensureCoachProviderReady(context, 'stream messages', {
      responseLanguage: streamPayload.responseLanguage,
    });
    if (providerGuard) {
      return providerGuard;
    }
    if (streamPayload.attachments?.length) {
      const imageGuard = providerImageInputGuard(
        context,
        providerConfig,
        apiKey,
        streamPayload.responseLanguage,
      );
      if (imageGuard.blocked) {
        return {
          ok: false,
          message:
            imageGuard.message ??
            sessionHostCopy(responseLanguage, 'providerImageInputUnsupported'),
        };
      }
    }
    // Streaming capability is not a send gate: a historical probe that did not
    // verify streaming is a diagnostic, and the first real send is the live
    // confirmation. Runtime stream failures surface honestly through the
    // request-failure attribution instead of a pre-flight re-test demand.

    if (streamGenerations.get(context) !== streamGeneration) {
      await context.workbench.postMessage({
        type: 'stream/cancelled',
        payload: {},
      });
      return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
    }
    const sidecarStatusBeforeStart =
      typeof context.sidecarManager.getStatus === 'function'
        ? context.sidecarManager.getStatus()
        : undefined;
    if (sidecarStatusBeforeStart && sidecarStatusBeforeStart.lifecycle !== 'ready') {
      await context.workbench.postMessage({
        type: 'stream/stage',
        payload: { kind: 'starting' },
      });
    }
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle !== 'ready' || !status.port) {
      return {
        ok: false,
        message:
          sidecarStatusMessage(status, responseLanguage) ??
          sessionHostCopy(responseLanguage, 'sidecarUnavailable'),
      };
    }
    if (streamGenerations.get(context) !== streamGeneration) {
      await context.workbench.postMessage({
        type: 'stream/cancelled',
        payload: {},
      });
      return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
    }

    const messageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const abortController = new AbortController();
    activeCoachStream = {
      messageId,
      abortController,
      sidecarPort: status.port,
      generation: streamGeneration,
    };
    activeCoachStreams.set(context, activeCoachStream);
    pendingStreamBuffers.set(activeCoachStream, () => ({
      content: pendingChunkText,
      reasoning: pendingReasoningText,
    }));

    await context.setStreamingState({
      ...createEmptyTrainerStreamingState(),
      isStreaming: true,
      streamMessageId: messageId,
      reliabilityPhase: 'pending',
    });

    // Notify webview that streaming is starting and advance past sidecar boot.
    await context.workbench.postMessage({
      type: 'stream/start',
      payload: { messageId },
    });
    await context.workbench.postMessage({
      type: 'stream/stage',
      payload: { messageId, kind: 'prepare' },
    });
    await postStreamReliabilityStatus(context, 'pending', responseLanguage);

    try {
    const useSessionMessageRoute = usesSessionMessageRoute(streamPayload);
    const requestPath = useSessionMessageRoute
      ? '/session/message/stream'
      : '/turn/stream';
    const sessionId =
      context.getSessionId() ??
      (useSessionMessageRoute ? undefined : await ensureInitialSession(context, status.port));
    const workspaceFileSnapshot = await buildWorkspaceFileSnapshot(context);
    const requestBody = {
      session_id: sessionId,
      stream_id: messageId,
      intent: streamPayload.intent ?? 'coach',
      intent_source: streamPayload.intentSource ?? 'explicit',
      formal_plan_mutation: streamPayload.formalPlanMutation === true,
      // Host-armed only — ignore any webview self-attestation.
      resource_organization_confirmed: consumeResourceOrganizationConfirmed(context),
      goals: streamPayload.goals ?? [],
      active_view: streamPayload.activeView,
      message: streamPayload.text,
      provider: providerConfig,
      resource_ids: streamPayload.resourceIds ?? [],
      resource_composer_intent: resourceComposerIntentWire(streamPayload.resourceComposerIntent),
      current_file: await getCurrentFilePayload(context, streamPayload, streamPayload.text),
      workspace_file_snapshot: workspaceFileSnapshot,
      response_language: streamPayload.responseLanguage,
      answer_mode: normalizeAnswerMode(streamPayload.answerMode),
      closed_book_assessment:
        typeof streamPayload.closedBookAssessment === 'boolean'
          ? streamPayload.closedBookAssessment
          : undefined,
      assessment_revealed_answer:
        streamPayload.assessmentRevealedAnswer === true ? true : undefined,
      goal_mode: streamPayload.goalMode === true,
      goal_text: streamPayload.goalText?.trim() || undefined,
      teaching_style: streamPayload.teachingStyle,
      coach_defaults: streamPayload.coachDefaults,
      attachments: normalizeAttachments(streamPayload.attachments),
      use_agent_loop: streamPayload.useAgentLoop,
      workspace_path:
        getRuntimeWorkspaceContext(context).canonicalProjectPath ??
        activeWorkspaceRoot(context) ??
        undefined,
      request_id: streamPayload.requestId?.trim() || `coach-${messageId}`,
      plan_runtime_recovery: streamPayload.planRuntimeRecovery,
      stream: true,
      // Deliver the turn-locked authoritative snapshot directly in the complete
      // SSE frame so completion settles in one round-trip without re-hydrating
      // a second /snapshot?fields=full outside the session lock.
      fields: 'full',
      // Mid-session host re-attest (never JSON-omit undefined).
      remote_name: context.getHostState().workspace.remoteName ?? '',
      workspace_trusted: Boolean(context.getHostState().workspace.trusted),
      ...buildCoachProviderRequestBody(context, providerConfig, apiKey),
    };

    let totalTokens = 0;
    let completionMeta: StreamAgentCompletionMeta = { agentic: false };
    let completionResponse: unknown;
    let sawCompletion = false;
    // §三十六: send → first visible token, for perceived-response tracking.
    const streamStartedAt = Date.now();
    let firstTokenRecorded = false;

    let flushChain: Promise<void> = Promise.resolve();
    const enqueueFlush = (work: () => Promise<void>): Promise<void> => {
      const next = flushChain.then(work, work);
      flushChain = next.catch(() => {});
      return next;
    };

    const postReasoningFrame = async (
      frame: string,
      frameStep: number | undefined,
      now: number,
    ): Promise<void> => {
      const durationMs =
        lastReasoningDurationMs ??
        (reasoningStartedAt !== undefined ? Math.max(0, now - reasoningStartedAt) : undefined);
      if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) return;
      await updateStreamingState(context, (state) => ({
        ...state,
        isStreaming: true,
        streamedReasoning: (state.streamedReasoning ?? '') + frame,
        reasoningSegments: appendTurnReasoningSegment(state.reasoningSegments, {
          step: frameStep ?? state.agentStep ?? 0,
          delta: frame,
          durationMs,
          now,
        }),
        ...(reasoningStartedAt !== undefined ? { reasoningStartedAt } : {}),
        ...(durationMs !== undefined ? { reasoningDurationMs: durationMs } : {}),
        ...(frameStep !== undefined ? { agentStep: Math.max(state.agentStep ?? 0, frameStep) } : {}),
        liveStageKind: 'reason',
      }));
      if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) return;
      await context.workbench.postMessage({
        type: 'stream/reasoning',
        payload: {
          messageId,
          delta: frame,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(frameStep !== undefined ? { step: frameStep } : {}),
        },
      });
    };

    const flushReasoningFrame = async (force = false): Promise<void> => {
      if (!pendingReasoningText) {
        if (pendingReasoningFlushTimer !== undefined) {
          clearTimeout(pendingReasoningFlushTimer);
          pendingReasoningFlushTimer = undefined;
        }
        if (force) await flushChain;
        return;
      }
      const now = Date.now();
      const elapsed = now - lastReasoningFlushAt;
      if (!force && elapsed < CHUNK_COALESCE_WINDOW_MS) {
        if (pendingReasoningFlushTimer === undefined) {
          pendingReasoningFlushTimer = setTimeout(() => {
            pendingReasoningFlushTimer = undefined;
            void flushReasoningFrame(true);
          }, CHUNK_COALESCE_WINDOW_MS - elapsed);
        }
        return;
      }
      if (pendingReasoningFlushTimer !== undefined) {
        clearTimeout(pendingReasoningFlushTimer);
        pendingReasoningFlushTimer = undefined;
      }
      const frame = pendingReasoningText;
      const frameStep = pendingReasoningStep;
      pendingReasoningText = '';
      lastReasoningFlushAt = now;
      await enqueueFlush(() => postReasoningFrame(frame, frameStep, now));
    };

    // Coalesce token deltas into ~66ms frames and serialize flushes through
    // flushChain so trailing timers never overtake tool_call/complete events.
    const flushChunkFrame = async (force = false): Promise<void> => {
      if (!pendingChunkText) {
        if (pendingFlushTimer !== undefined) {
          clearTimeout(pendingFlushTimer);
          pendingFlushTimer = undefined;
        }
        if (force) await flushChain;
        return;
      }
      const now = Date.now();
      const elapsed = now - lastChunkFlushAt;
      if (!force && elapsed < CHUNK_COALESCE_WINDOW_MS) {
        if (pendingFlushTimer === undefined) {
          pendingFlushTimer = setTimeout(() => {
            pendingFlushTimer = undefined;
            void flushChunkFrame(true);
          }, CHUNK_COALESCE_WINDOW_MS - elapsed);
        }
        return;
      }
      if (pendingFlushTimer !== undefined) {
        clearTimeout(pendingFlushTimer);
        pendingFlushTimer = undefined;
      }
      if (reasoningStartedAt !== undefined && lastReasoningDurationMs === undefined) {
        lastReasoningDurationMs = Math.max(0, now - reasoningStartedAt);
      }
      const reasoningFrame = pendingReasoningText;
      const reasoningStep = pendingReasoningStep;
      if (reasoningFrame) {
        pendingReasoningText = '';
        lastReasoningFlushAt = now;
        if (pendingReasoningFlushTimer !== undefined) {
          clearTimeout(pendingReasoningFlushTimer);
          pendingReasoningFlushTimer = undefined;
        }
      }
      const frame = pendingChunkText;
      pendingChunkText = '';
      if (!frame) {
        if (force) await flushChain;
        return;
      }
      streamedVisibleText += frame;
      lastChunkFlushAt = now;
      await enqueueFlush(async () => {
        if (reasoningFrame) await postReasoningFrame(reasoningFrame, reasoningStep, now);
        if (!firstTokenRecorded) {
          firstTokenRecorded = true;
          recordSendFirstTokenMs(Date.now() - streamStartedAt);
        }
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) return;
        await updateStreamingState(context, (state) => ({
          ...state,
          isStreaming: true,
          streamedContent: state.streamedContent + frame,
        }));
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) return;
        await context.workbench.postMessage({
          type: 'stream/chunk',
          payload: { messageId, chunk: frame },
        });
      });
    };

    const handleReasoningDelta = async (parsed: Record<string, unknown> | undefined): Promise<void> => {
      const delta =
        typeof parsed?.delta === 'string'
          ? parsed.delta
          : typeof parsed?.chunk === 'string'
            ? parsed.chunk
            : typeof parsed?.text === 'string'
              ? parsed.text
              : undefined;
      const parsedStep =
        typeof parsed?.step === 'number' && Number.isFinite(parsed.step) && parsed.step >= 0
          ? Math.floor(parsed.step)
          : undefined;
      if (typeof parsed?.duration_ms === 'number' && Number.isFinite(parsed.duration_ms) && parsed.duration_ms >= 0) {
        lastReasoningDurationMs = Math.round(parsed.duration_ms);
      } else if (typeof parsed?.durationMs === 'number' && Number.isFinite(parsed.durationMs) && parsed.durationMs >= 0) {
        lastReasoningDurationMs = Math.round(parsed.durationMs);
      }
      if (!delta) return;
      if (pendingReasoningText && parsedStep !== undefined && pendingReasoningStep !== undefined && parsedStep !== pendingReasoningStep) {
        await flushReasoningFrame(true);
      }
      if (parsedStep !== undefined) pendingReasoningStep = parsedStep;
      if (reasoningStartedAt === undefined) reasoningStartedAt = Date.now();
      pendingReasoningText += delta;
      await flushReasoningFrame();
    };

    const handleProcessNote = async (parsed: Record<string, unknown> | undefined): Promise<boolean> => {
      await flushReasoningFrame(true);
      const noteText = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
      if (!noteText) return true;
      const parsedStep =
        typeof parsed?.step === 'number' && Number.isFinite(parsed.step) && parsed.step >= 0
          ? Math.floor(parsed.step)
          : undefined;
      const promotedFromText = parsed?.promoted_from_text === true || parsed?.promotedFromText === true;
      if (promotedFromText) {
        pendingChunkText = '';
        streamedVisibleText = '';
        if (pendingFlushTimer !== undefined) {
          clearTimeout(pendingFlushTimer);
          pendingFlushTimer = undefined;
        }
        await flushChain;
      }
      if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) return false;
      await updateStreamingState(context, (state) => ({
        ...state,
        isStreaming: true,
        ...(promotedFromText ? { streamedContent: '' } : {}),
        processNotes: appendTurnProcessNote(state.processNotes, {
          step: parsedStep ?? state.agentStep ?? 0,
          text: noteText,
        }),
        ...(parsedStep !== undefined ? { agentStep: Math.max(state.agentStep ?? 0, parsedStep) } : {}),
      }));
      if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) return false;
      await context.workbench.postMessage({
        type: 'stream/process_note',
        payload: {
          messageId,
          text: noteText,
          ...(parsedStep !== undefined ? { step: parsedStep } : {}),
          ...(promotedFromText ? { promotedFromText: true } : {}),
        },
      });
      return true;
    };

    for await (const event of context.sidecarClient.fetchSSE(
      status.port,
      requestPath,
      requestBody,
      {
        timeoutMs: SIDECAR_DEFAULTS.coachTurnRequestTimeoutMs,
        signal: abortController.signal,
      },
    )) {
      if (event.event === 'complete' || event.event === 'error') {
        context.outputChannel?.appendLine(
          `[stream] ${requestPath} ${event.event} message=${messageId} bytes=${event.data.length}`,
        );
      }
      if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
        context.outputChannel?.appendLine(
          `[stream] ${requestPath} invalidated message=${messageId} event=${event.event}`,
        );
        return {
          ok: true,
          message: sessionHostCopy(responseLanguage, 'streamInvalidated'),
        };
      }

      if (event.event === 'stream_restart') {
        pendingReasoningText = '';
        pendingReasoningStep = undefined;
        reasoningStartedAt = undefined;
        lastReasoningDurationMs = undefined;
        if (pendingReasoningFlushTimer !== undefined) {
          clearTimeout(pendingReasoningFlushTimer);
          pendingReasoningFlushTimer = undefined;
        }
        await flushChain;
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        await updateStreamingState(context, (state) => ({
          ...state,
          isStreaming: true,
          streamedReasoning: '',
          reasoningStartedAt: undefined,
          reasoningDurationMs: undefined,
          reasoningSegments: undefined,
          processNotes: undefined,
        }));
        await context.workbench.postMessage({
          type: 'stream/reasoning',
          payload: { messageId, delta: '', reset: true },
        });
        continue;
      }

      if (event.event === 'reasoning_delta') {
        await handleReasoningDelta(parseSseJson(event));
        continue;
      }

      if (event.event === 'process_note') {
        if (!(await handleProcessNote(parseSseJson(event)))) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        continue;
      }

      if (event.event === 'complete') {
        await flushReasoningFrame(true);
        await flushChunkFrame(true);
        const completion = parseSseJson(event);
        const response = completion?.response;
        if (!completion || !response || typeof response !== 'object' || Array.isArray(response)) {
          throw new Error('SSE stream ended without a valid completion response.');
        }
        sawCompletion = true;
        const rawCompleteUsage = normalizeLatestTokenUsage(
          completion.latest_token_usage ?? completion.latestTokenUsage ?? completion.usage,
        );
        const rawCompleteMemoryUpdates = normalizeTurnMemoryUpdates(
          completion.memory_updates ?? completion.memoryUpdates,
        );
        const rawCompleteReasoningDuration =
          typeof completion.reasoning_duration_ms === 'number' && Number.isFinite(completion.reasoning_duration_ms) && completion.reasoning_duration_ms >= 0
            ? Math.round(completion.reasoning_duration_ms)
            : typeof completion.reasoningDurationMs === 'number' && Number.isFinite(completion.reasoningDurationMs) && completion.reasoningDurationMs >= 0
              ? Math.round(completion.reasoningDurationMs)
              : undefined;
        const extractedMeta = extractStreamAgentCompletion(response);
        const mergedLatestTokenUsage = rawCompleteUsage ?? extractedMeta.latestTokenUsage;
        const mergedMemoryUpdates = rawCompleteMemoryUpdates ?? extractedMeta.memoryUpdates;
        const mergedReasoningDurationMs =
          rawCompleteReasoningDuration ??
          extractedMeta.reasoningDurationMs ??
          lastReasoningDurationMs ??
          (reasoningStartedAt !== undefined ? Math.max(0, Date.now() - reasoningStartedAt) : undefined);
        completionMeta = {
          ...extractedMeta,
          ...(mergedLatestTokenUsage ? { latestTokenUsage: mergedLatestTokenUsage } : {}),
          ...(mergedMemoryUpdates ? { memoryUpdates: mergedMemoryUpdates } : {}),
          ...(mergedReasoningDurationMs !== undefined
            ? { reasoningDurationMs: mergedReasoningDurationMs }
            : {}),
        };
        if (typeof completion?.tokens === 'number') {
          totalTokens = completion.tokens;
        } else if (mergedLatestTokenUsage?.totalTokens) {
          totalTokens = mergedLatestTokenUsage.totalTokens;
        }

        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        // F3: slim complete frames carry snapshot_revision instead of the full
        // snapshot; refetch the authoritative snapshot once before merging.
        const responseRecord: Record<string, unknown> = {
          ...(response as Record<string, unknown>),
        };
        let effectiveResponse: Record<string, unknown> = responseRecord;
        if (!('snapshot' in responseRecord) && responseRecord.snapshot_revision != null) {
          try {
            const statusForSnapshot = await context.sidecarManager.ensureRunning();
            if (statusForSnapshot.lifecycle === 'ready' && statusForSnapshot.port) {
              const targetSessionId =
                asNonEmptyString(responseRecord.session_id) ?? context.getSessionId();
              const snapshotParams = new URLSearchParams({
                fields: 'full',
                workspace_id: getRuntimeWorkspaceId(context),
              });
              if (targetSessionId) {
                snapshotParams.set('session_id', targetSessionId);
              }
              const full = await context.sidecarClient.getJson<{
                snapshot?: unknown;
                workspace_projection?: unknown;
              }>(
                statusForSnapshot.port,
                `/snapshot?${snapshotParams.toString()}`,
              );
              if (full && full.snapshot) {
                effectiveResponse = {
                  ...responseRecord,
                  snapshot: full.snapshot,
                  ...(full.workspace_projection !== undefined
                    ? { workspace_projection: full.workspace_projection }
                    : {}),
                };
              }
            }
          } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            context.outputChannel.appendLine(
              `[trainer] slim snapshot refetch failed: ${detail}`,
            );
          }
        }
        completionResponse = effectiveResponse;
        const { sessionId, patch } = mergeSessionMessageSnapshot(
          context.getHostState().bootstrap,
          effectiveResponse,
          streamPayload.text,
          getRuntimeWorkspaceId(context),
          streamedVisibleText,
        );
        const finalLatestTokenUsage =
          completionMeta.latestTokenUsage ?? patch.latestTokenUsage;
        if (finalLatestTokenUsage) {
          completionMeta = {
            ...completionMeta,
            latestTokenUsage: finalLatestTokenUsage,
          };
          if (!patch.latestTokenUsage) {
            patch.latestTokenUsage = finalLatestTokenUsage;
          }
        }
        await context.setSessionId(sessionId ?? context.getSessionId());
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        await context.patchWorkbenchData(patch);
        // Agent resource tools mutate the library inside the sidecar. The turn
        // snapshot can be built before those writes land, so refresh the
        // authoritative resource list once when a mutating resource tool ran.
        const usedResourceOrCardTool = (context.getStreamingState().agentActivity ?? []).some(
          (activity) =>
            isLibraryMutatingActivity(activity.name, activity.args, activity.result) ||
            isCardMutatingActivity(activity.name, activity.args, activity.result),
        );
        if (usedResourceOrCardTool) {
          try {
            const runtimeWorkspaceId = getRuntimeWorkspaceId(context);
            const summary = await fetchMemorySummaryForWorkspace(
              context,
              runtimeWorkspaceId,
              context.getSessionId(),
            );
            if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
              return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
            }
            await context.patchWorkbenchData(
              mergeMemorySummarySnapshot(
                context.getHostState().bootstrap,
                summary,
                runtimeWorkspaceId,
              ),
            );
          } catch (error) {
            context.outputChannel?.appendLine(
              `[trainer] post-agent resource refresh failed: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          }
        }
        break;
      }

      if (event.event === 'tool_call') {
        await flushReasoningFrame(true);
        await flushChunkFrame(true);
        const parsed = parseSseJson(event);
        if (parsed) {
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          const toolId = typeof parsed.id === 'string' ? parsed.id : String(parsed.id ?? '');
          const toolName = typeof parsed.name === 'string' ? parsed.name : String(parsed.name ?? '');
          const parsedArgs = parseToolCallArguments(parsed.arguments);
          const sanitizedArgs = parsedArgs
            ? (sanitizeHostToolResult(parsedArgs, responseLanguage) as Record<string, unknown>)
            : undefined;
          const parsedStep = typeof parsed.step === 'number' ? parsed.step : undefined;
          const startedAt = Date.now();
          if (toolId) {
            toolStartedAt.set(toolId, startedAt);
          }
          await updateStreamingState(context, (state) => ({
            ...state,
            isStreaming: true,
            liveStageKind: resolveHostLiveStageKind(toolName, sanitizedArgs),
            ...(parsedStep !== undefined ? { agentStep: parsedStep } : {}),
            ...(reasoningStartedAt !== undefined ? { reasoningStartedAt } : {}),
            ...(lastReasoningDurationMs !== undefined
              ? { reasoningDurationMs: lastReasoningDurationMs }
              : {}),
            agentActivity: upsertTrainerToolActivity(state.agentActivity, {
              id: toolId,
              name: toolName,
              status: 'running',
              args: sanitizedArgs,
              step: parsedStep,
              startedAt,
            }),
          }));
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          await context.workbench.postMessage({
            type: 'stream/tool_call',
            payload: {
              messageId,
              id: toolId,
              name: typeof parsed.name === 'string' ? parsed.name : String(parsed.name ?? ''),
              arguments: sanitizedArgs,
              step: typeof parsed.step === 'number' ? parsed.step : undefined,
            },
          });
        }
        continue;
      }

      if (event.event === 'tool_result') {
        await flushReasoningFrame(true);
        await flushChunkFrame(true);
        const parsed = parseSseJson(event);
        if (parsed) {
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          const toolId = typeof parsed.id === 'string' ? parsed.id : String(parsed.id ?? '');
          const toolName =
            typeof parsed.name === 'string' ? parsed.name : String(parsed.name ?? '');
          const sanitizedResult = sanitizeHostToolResult(parsed.result, responseLanguage);
          const parsedStep = typeof parsed.step === 'number' ? parsed.step : undefined;
          const rawDurationMs = parsed.duration_ms ?? parsed.durationMs;
          const startedMs = toolId ? toolStartedAt.get(toolId) : undefined;
          const resolvedDurationMs =
            typeof rawDurationMs === 'number' && Number.isFinite(rawDurationMs) && rawDurationMs >= 0
              ? Math.round(rawDurationMs)
              : startedMs !== undefined
                ? Math.max(0, Date.now() - startedMs)
                : undefined;
          await updateStreamingState(context, (state) => {
            const nextActivities = upsertTrainerToolActivity(state.agentActivity, {
              id: toolId,
              name: toolName,
              status: parsed.ok
                ? 'succeeded'
                : toolResultWasCancelledOrSkipped(sanitizedResult)
                  ? 'skipped'
                  : 'failed',
              result: sanitizedResult,
              step: parsedStep,
              ...(resolvedDurationMs !== undefined ? { durationMs: resolvedDurationMs } : {}),
            });
            const hasRemainingRunning = nextActivities.some((item) => item.status === 'running');
            return {
              ...state,
              isStreaming: true,
              ...(parsedStep !== undefined ? { agentStep: parsedStep } : {}),
              ...(!hasRemainingRunning ? { liveStageKind: 'finalize' as const } : {}),
              ...(reasoningStartedAt !== undefined ? { reasoningStartedAt } : {}),
              ...(lastReasoningDurationMs !== undefined
                ? { reasoningDurationMs: lastReasoningDurationMs }
                : {}),
              agentActivity: nextActivities,
            };
          });
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          await context.workbench.postMessage({
            type: 'stream/tool_result',
            payload: {
              messageId,
              id: toolId,
              name: toolName,
              ok: Boolean(parsed.ok),
              result: sanitizedResult,
              step: typeof parsed.step === 'number' ? parsed.step : undefined,
              ...(resolvedDurationMs !== undefined ? { durationMs: resolvedDurationMs } : {}),
            },
          });
          noteRequestedWorkspaceFileToolResult(context, toolName, sanitizedResult);
          const organizationPending = noteResourceOrganizationToolResult(
            context,
            toolName,
            sanitizedResult,
          );
          if (organizationPending) {
            await notifyResourceOrganizationPending(context, organizationPending);
          }
        }
        continue;
      }

      if (event.event === 'step') {
        await flushReasoningFrame(true);
        await flushChunkFrame(true);
        const parsed = parseSseJson(event);
        if (parsed) {
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          await updateStreamingState(context, (state) => ({
            ...state,
            isStreaming: true,
            agentStep: typeof parsed.index === 'number' ? parsed.index : 0,
          }));
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          await context.workbench.postMessage({
            type: 'stream/step',
            payload: {
              messageId,
              index: typeof parsed.index === 'number' ? parsed.index : 0,
              stop_reason:
                typeof parsed.stop_reason === 'string' || parsed.stop_reason === null
                  ? (parsed.stop_reason as string | null)
                  : undefined,
            },
          });
        }
        continue;
      }

      if (event.event === 'status') {
        await flushChunkFrame(true);
        const parsed = parseSseJson(event);
        const phase = typeof parsed?.phase === 'string' ? parsed.phase : undefined;
        if (phase === 'agent_loop') {
          // The turn runs the agent loop: a learner interjection is read at
          // its next step, so the composer offers steering instead of queueing.
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          await updateStreamingState(context, (state) => ({ ...state, agentic: true }));
          await context.workbench.postMessage({
            type: 'stream/stage',
            payload: { messageId, agentic: true },
          });
        }
        if (phase === 'preparing_context' || phase === 'requesting_model') {
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          const currentStageKind = context.getStreamingState().liveStageKind;
          const nextPreTokenKind: NonNullable<TrainerStreamingState['liveStageKind']> =
            phase === 'preparing_context' ? 'prepare' : 'think';
          const shouldAdvanceStage =
            phase === 'preparing_context'
              ? !currentStageKind || currentStageKind === 'starting' || currentStageKind === 'think'
              : !currentStageKind || currentStageKind === 'starting' || currentStageKind === 'prepare';
          if (shouldAdvanceStage && currentStageKind !== nextPreTokenKind) {
            await updateStreamingState(context, (state) => ({
              ...state,
              isStreaming: true,
              liveStageKind: nextPreTokenKind,
            }));
            await context.workbench.postMessage({
              type: 'stream/stage',
              payload: { messageId, kind: nextPreTokenKind },
            });
          }
        }
        if (phase === 'model_reasoning' || phase === 'tool_intent') {
          await flushReasoningFrame(true);
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          const toolName = typeof parsed?.name === 'string' ? parsed.name : undefined;
          const toolArgs =
            parsed?.arguments && typeof parsed.arguments === 'object' && !Array.isArray(parsed.arguments)
              ? (parsed.arguments as Record<string, unknown>)
              : undefined;
          const nextLiveStageKind: NonNullable<TrainerStreamingState['liveStageKind']> =
            phase === 'model_reasoning'
              ? 'reason'
              : resolveHostLiveStageKind(toolName, toolArgs);
          if (phase === 'model_reasoning' && reasoningStartedAt === undefined) {
            reasoningStartedAt = Date.now();
          }
          if (
            phase === 'tool_intent' &&
            reasoningStartedAt !== undefined &&
            lastReasoningDurationMs === undefined
          ) {
            lastReasoningDurationMs = Math.max(0, Date.now() - reasoningStartedAt);
          }
          await updateStreamingState(context, (state) => ({
            ...state,
            isStreaming: true,
            liveStageKind: nextLiveStageKind,
            ...(reasoningStartedAt !== undefined ? { reasoningStartedAt } : {}),
            ...(lastReasoningDurationMs !== undefined
              ? { reasoningDurationMs: lastReasoningDurationMs }
              : {}),
          }));
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          await context.workbench.postMessage({
            type: 'stream/stage',
            payload: {
              messageId,
              kind: nextLiveStageKind,
              toolName,
            },
          });
        }
        const reliabilityPhase = mapStreamStatusToReliabilityPhase(phase);
        if (reliabilityPhase) {
          if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
            return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
          }
          await updateStreamingState(context, (state) => ({
            ...state,
            isStreaming: true,
            reliabilityPhase,
            reliabilityOutcome:
              reliabilityPhase === 'failed'
                ? 'failure'
                : reliabilityPhase === 'cancelled'
                  ? 'cancelled'
                  : state.reliabilityOutcome,
          }));
        }
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        await postStreamReliabilityStatus(context, phase, responseLanguage);
        continue;
      }

      if (event.event === 'stage') {
        await flushReasoningFrame(true);
        await flushChunkFrame(true);
        const parsed = parseSseJson(event);
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        const rawToolName =
          typeof parsed?.tool_name === 'string'
            ? parsed.tool_name
            : typeof parsed?.toolName === 'string'
              ? parsed.toolName
              : typeof parsed?.name === 'string'
                ? parsed.name
                : undefined;
        const rawArgs =
          parsed?.arguments && typeof parsed.arguments === 'object' && !Array.isArray(parsed.arguments)
            ? (parsed.arguments as Record<string, unknown>)
            : undefined;
        const resolvedKind = resolveHostStageKindFromEvent(parsed?.kind, rawToolName, rawArgs);
        if (resolvedKind === 'reason' && reasoningStartedAt === undefined) {
          reasoningStartedAt = Date.now();
        }
        await updateStreamingState(context, (state) => ({
          ...state,
          isStreaming: true,
          liveStageKind: resolvedKind,
          ...(reasoningStartedAt !== undefined ? { reasoningStartedAt } : {}),
          ...(lastReasoningDurationMs !== undefined
            ? { reasoningDurationMs: lastReasoningDurationMs }
            : {}),
        }));
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        await context.workbench.postMessage({
          type: 'stream/stage',
          payload: {
            messageId,
            kind: resolvedKind,
            ...(rawToolName ? { toolName: rawToolName } : {}),
          },
        });
        continue;
      }

      if (event.event === 'error') {
        if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        const parsed = parseSseJson(event);
        const detail =
          typeof parsed?.error === 'string'
            ? parsed.error
            : typeof parsed?.detail === 'string'
              ? parsed.detail
              : event.data;
        const explicitlyRecoverable = parsed?.recoverable === true || parsed?.terminal === false;
        const explicitlyTerminal = parsed?.terminal === true || parsed?.recoverable === false;
        if (explicitlyRecoverable && !explicitlyTerminal) {
          const failure = classifyProviderFailure(detail);
          const message =
            failure.category && failure.category !== 'unknown'
              ? friendlyStreamFailureMessage(failure, responseLanguage)
              : sessionHostCopy(responseLanguage, 'providerStreamingDegraded');
          await context.workbench.postMessage({
            type: 'operation/status',
            payload: { tone: 'info', message, surface: 'stream' },
          });
          continue;
        }
        throw new Error(detail || 'SSE stream failed.');
      }

      const parsed = parseSseJson(event);
      if (parsed?.type === 'reasoning_delta') {
        await handleReasoningDelta(parsed);
        continue;
      }
      if (parsed?.type === 'process_note' && typeof parsed.text === 'string' && parsed.text.trim()) {
        if (!(await handleProcessNote(parsed))) {
          return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
        }
        continue;
      }
      const chunkText = typeof parsed?.chunk === 'string' ? parsed.chunk : undefined;
      if (chunkText !== undefined) {
        if (chunkText) {
          totalTokens += 1;
          pendingChunkText += chunkText;
          await flushChunkFrame();
        }
        continue;
      }

      if (parsed === undefined && event.data) {
        const trimmedRaw = event.data.trim();
        if (trimmedRaw && trimmedRaw !== '[DONE]' && trimmedRaw !== 'DONE' && !trimmedRaw.startsWith('{') && !trimmedRaw.startsWith('[')) {
          pendingChunkText += event.data;
          await flushChunkFrame();
        }
      }
    }

    clearPendingFlushTimer();
    await flushReasoningFrame(true);
    await flushChunkFrame(true);
    context.outputChannel?.appendLine(
      `[stream] ${requestPath} loop-ended message=${messageId} complete=${sawCompletion} response=${completionResponse !== undefined}`,
    );

    if (!sawCompletion || completionResponse === undefined) {
      throw new Error('SSE stream ended before a valid completion event.');
    }

    if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
      return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
    }
    const replyFailure =
      completionResponse !== undefined
        ? extractUnusableReplyFailureFromResponse(completionResponse)
        : unusableReplyFailure(completionMeta);
    const reliability = resolveStreamOperationReliability(
      completionResponse,
      completionMeta,
      replyFailure,
    );
    await updateStreamingState(context, (state) => {
      const settledActivities = settleRunningActivities(
        state.agentActivity,
        completionMeta.stopReason === 'cancelled' ? 'skipped' : 'succeeded',
      );
      return {
        ...state,
        isStreaming: false,
        streamError: undefined,
        ...(completionMeta.reasoningDurationMs !== undefined
          ? { reasoningDurationMs: completionMeta.reasoningDurationMs }
          : {}),
        completionSummary: completionMeta.summary,
        completionNextStep: completionMeta.nextStep,
        completionStopReason: completionMeta.stopReason,
        agentActivity: settledActivities,
        toolCount:
          completionMeta.toolCount ?? (settledActivities.length > 0 ? settledActivities.length : undefined),
        agentic: completionMeta.agentic,
        reliabilityPhase: reliability.phase,
        reliabilityOutcome: reliability.outcome,
      };
    });
    if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
      return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
    }
    const providerResultIsCurrent = sameProviderRequestIdentity(providerConfig, context.providerStore.getConfig()) &&
      (apiKey?.trim() ?? '') === ((await context.providerStore.getApiKey())?.trim() ?? '') &&
      sameProviderRequestIdentity(providerConfig, context.providerStore.getConfig());
    if (replyFailure && providerResultIsCurrent) {
      await markProviderReplyUnusable(context, providerConfig, replyFailure, undefined, apiKey);
    } else if (
      !replyFailure && providerConfig && providerResultIsCurrent &&
      reliability.outcome !== 'failure' &&
      (completionResponse as { provider_failure_detected?: unknown }).provider_failure_detected !== true &&
      (completionResponse as { agent?: { fell_back?: unknown } }).agent?.fell_back !== true
    ) {
      const currentView = context.getHostState().bootstrap.providerConfig;
      const hadFailedTest = currentView.lastTestResult?.ok === false;
      const hadErrorStatus = currentView.modelListStatus === 'error';
      if (hadFailedTest || hadErrorStatus) {
        if (hadFailedTest && typeof context.providerStore.clearLastTestResult === 'function') {
          await context.providerStore.clearLastTestResult(providerConfig, {
            workspaceId: getRuntimeWorkspaceId(context),
          });
        }
        await context.patchWorkbenchData({
          providerConfig: {
            ...currentView,
            lastTestResult: hadFailedTest ? undefined : currentView.lastTestResult,
            modelListStatus: hadErrorStatus ? 'idle' : currentView.modelListStatus,
            modelListDetail: hadErrorStatus ? undefined : currentView.modelListDetail,
            modelErrorCategory: undefined,
            modelStatusCode: undefined,
            modelRetryable: undefined,
          },
        });
      }
    }
    if (!activeCoachStream || !isCurrentCoachStream(context, activeCoachStream)) {
      return { ok: true, message: sessionHostCopy(responseLanguage, 'streamInvalidated') };
    }
    await context.workbench.postMessage({
      type: 'stream/complete',
      payload: {
        messageId,
        tokens: totalTokens,
        agentic: completionMeta.agentic,
        summary: completionMeta.summary,
        nextStep: completionMeta.nextStep,
        stopReason: completionMeta.stopReason,
        toolCount: completionMeta.toolCount,
        nextStepRequiresConfirmation: completionMeta.nextStepRequiresConfirmation,
        reliabilityPhase: reliability.phase,
        reliabilityOutcome: reliability.outcome,
        ...(completionMeta.latestTokenUsage
          ? { latestTokenUsage: completionMeta.latestTokenUsage }
          : {}),
        ...(completionMeta.memoryUpdates
          ? { memoryUpdates: completionMeta.memoryUpdates }
          : {}),
        ...(completionMeta.reasoningDurationMs !== undefined
          ? { reasoningDurationMs: completionMeta.reasoningDurationMs }
          : {}),
        ...(completionMeta.truncated ? { truncated: true } : {}),
      },
    });
    await context.workbench.syncState();
    return {
      ok: true,
      message: sessionHostCopy(responseLanguage, 'streamMessageCompleted'),
    };
  } catch (error) {
    clearPendingFlushTimer();
    if (pendingChunkText) {
      streamedVisibleText += pendingChunkText;
      pendingChunkText = '';
    }
    const unflushedReasoning = pendingReasoningText;
    pendingReasoningText = '';
    if (
      error instanceof SidecarRequestAbortedError ||
      activeCoachStream?.abortController.signal.aborted ||
      (activeCoachStream !== undefined &&
        isWorkspaceInvalidatedCoachStream(context, activeCoachStream))
    ) {
      if (
        activeCoachStream !== undefined &&
        isWorkspaceInvalidatedCoachStream(context, activeCoachStream)
      ) {
        return {
          ok: true,
          message: sessionHostCopy(responseLanguage, 'streamInvalidated'),
        };
      }
      const existingContent = currentStreamingState(context).streamedContent;
      const bestPartial =
        streamedVisibleText.length > existingContent.length ? streamedVisibleText : existingContent;
      const partialContent = bestPartial || undefined;
      // Fail-closed OS timeline: pending→…→failure→ack (not silent success). Keep draft.
      await updateStreamingState(context, (state) => ({
        ...state,
        isStreaming: true,
        streamError: undefined,
        streamedContent: bestPartial || state.streamedContent || '',
        ...(unflushedReasoning ? { streamedReasoning: (state.streamedReasoning ?? '') + unflushedReasoning } : {}),
        agentActivity: settleRunningActivities(state.agentActivity, 'skipped'),
        reliabilityPhase: 'failed',
        reliabilityOutcome: 'failure',
      }));
      await postStreamReliabilityStatus(context, 'failed', responseLanguage);
      await updateStreamingState(context, (state) => ({
        ...state,
        isStreaming: false,
        streamError: undefined,
        streamedContent: bestPartial || state.streamedContent || '',
        agentActivity: settleRunningActivities(state.agentActivity, 'skipped'),
        completionStopReason: 'cancelled',
        reliabilityPhase: 'acked',
        reliabilityOutcome: 'failure',
      }));
      await postStreamReliabilityStatus(context, 'acked', responseLanguage);
      await context.workbench.postMessage({
        type: 'stream/cancelled',
        payload: { messageId, partialContent },
      });
      await context.workbench.syncState();
      return {
        ok: true,
        message: sessionHostCopy(responseLanguage, 'streamCancelled'),
      };
    }
    const errorMessage = normalizeErrorText(error);
    const failure = classifyProviderFailure(errorMessage);
    const userMessage = sanitizeErrorSurfaceText(
      friendlyStreamFailureMessage(failure, responseLanguage),
    );
    if (failure.category) {
      if (requestProviderConfig) await patchProviderFailureState(context, failure, requestProviderConfig, requestApiKey);
    }
    await updateStreamingState(context, (state) => ({
      ...state,
      isStreaming: false,
      streamError: userMessage,
      ...(streamedVisibleText.length > state.streamedContent.length
        ? { streamedContent: streamedVisibleText }
        : {}),
      ...(unflushedReasoning ? { streamedReasoning: (state.streamedReasoning ?? '') + unflushedReasoning } : {}),
      agentActivity: settleRunningActivities(state.agentActivity, 'failed'),
      reliabilityPhase: 'acked',
      reliabilityOutcome: 'failure',
    }));
    await postStreamReliabilityStatus(context, 'failed', responseLanguage);
    await postStreamReliabilityStatus(context, 'acked', responseLanguage);
    await context.workbench.postMessage({
      type: 'stream/error',
      payload: {
        messageId,
        error: userMessage,
        category: failure.category,
        statusCode: failure.statusCode,
        retryable: failure.retryable,
        reliabilityPhase: 'acked',
        reliabilityOutcome: 'failure',
      },
    });
    return {
      ok: false,
      message: userMessage,
    };
    }
  } finally {
    clearPendingFlushTimer();
    if (activeCoachStream) {
      pendingStreamBuffers.delete(activeCoachStream);
    }
    if (activeCoachStream && activeCoachStreams.get(context) === activeCoachStream) {
      activeCoachStreams.delete(context);
      activeCoachStreamContexts.delete(context);
    } else if (
      !activeCoachStream &&
      streamGenerations.get(context) === streamGeneration
    ) {
      activeCoachStreamContexts.delete(context);
    }
  }
}

export async function steerStreamMessageCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const responseLanguage = resolveProviderGuardLanguage(context);
  const payloadRecord = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : undefined;
  const text = [payloadRecord?.text, payloadRecord?.message]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
    ?.trim() ?? '';
  if (!text) {
    return { ok: false, message: sessionHostCopy(responseLanguage, 'steerNeedsMessage') };
  }
  const active = activeCoachStreams.get(context);
  if (!active || !currentStreamingState(context).isStreaming) {
    // The reply already finished: an interjection typed against it is an
    // ordinary follow-up, so nothing the learner wrote is dropped.
    return sendMessageCommand(context, { text, responseLanguage, includeCurrentFile: false });
  }
  let queued = false;
  let rejection: { reason?: string } | undefined;
  try {
    const result = await context.sidecarClient.postJson(
      active.sidecarPort,
      '/session/steer',
      {
        session_id: context.getSessionId(),
        workspace_id: getRuntimeWorkspaceId(context),
        message: text,
        stream_id: active.messageId,
      },
      { timeoutMs: 2000 },
    ) as { queued?: unknown; reason?: unknown } | undefined;
    queued = result?.queued === true;
    rejection = result && typeof result.reason === 'string' ? { reason: result.reason } : undefined;
  } catch {
    // The local abort is the fallback when the sidecar is unreachable.
  }
  if (!queued) {
    if (currentStreamingState(context).isStreaming) {
      // The reply is still running and has no boundary left that would read
      // the text. A send now would be refused, and dropping it would lose
      // what the learner typed: park it for the moment the reply ends.
      await context.workbench.postMessage({ type: 'stream/steerRejected', payload: { text, ...(rejection ?? {}) } });
      return {
        ok: true,
        message: sessionHostCopy(responseLanguage, 'steerQueuedAfterReply'),
      };
    }
    return sendMessageCommand(context, { text, responseLanguage, includeCurrentFile: false });
  }
  return {
    ok: true,
    message: sessionHostCopy(responseLanguage, 'steerAddedToRunningReply'),
  };
}

export async function cancelStreamMessageCommand(  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const responseLanguage = resolveProviderGuardLanguage(context);
  const active = activeCoachStreams.get(context);
  const streamingState = currentStreamingState(context);
  const requestedMessageId =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as { messageId?: unknown }).messageId
      : undefined;
  if (!active) {
    const trainingCancellation = await cancelTrainingCardStreamCommand(context, payload);
    if (trainingCancellation) {
      return trainingCancellation;
    }
    // Even before the SSE stream registers in activeCoachStreams (e.g., while
    // awaiting SecretStorage or sidecar readiness), bump the stream generation
    // so an in-flight pre-SSE send aborts cleanly instead of starting after Stop.
    nextStreamGeneration(context);
    activeCoachStreamContexts.delete(context);
    if (!streamingState.isStreaming) {
      // Even when the host has not yet registered streamMessageId (e.g. an
      // optimistic send still awaiting SecretStorage or sidecar startup),
      // emit stream/cancelled so the webview immediately exits `starting`.
      await context.workbench.postMessage({
        type: 'stream/cancelled',
        payload: {},
      });
      await context.workbench.syncState();
      return { ok: true, message: sessionHostCopy(responseLanguage, 'streamAlreadyStopped') };
    }
  }

  const messageId = active?.messageId ?? streamingState.streamMessageId;
  if (!messageId) {
    // An optimistic/in-flight streaming flag with no streamMessageId yet must
    // still settle cleanly rather than trapping the UI in a non-cancellable state.
    nextStreamGeneration(context);
    activeCoachStreams.delete(context);
    activeCoachStreamContexts.delete(context);
    await updateStreamingState(context, (state) => ({
      ...state,
      isStreaming: false,
      streamError: undefined,
      agentActivity: settleRunningActivities(state.agentActivity, 'skipped'),
      completionStopReason: 'cancelled',
      reliabilityPhase: 'acked',
      reliabilityOutcome: 'failure',
    }));
    await context.workbench.postMessage({
      type: 'stream/cancelled',
      payload: {
        partialContent: streamingState.streamedContent || undefined,
      },
    });
    await context.workbench.syncState();
    return {
      ok: true,
      message: sessionHostCopy(responseLanguage, 'replyCancelled'),
    };
  }
  if (typeof requestedMessageId === 'string' && requestedMessageId.trim() && requestedMessageId !== messageId) {
    return {
      ok: false,
      message: sessionHostCopy(responseLanguage, 'requestedStreamNotCurrent'),
    };
  }

  // Settle the local UI before waiting for a provider iterator or a snapshot.
  // Invalidate buffered events so an aborted iterator cannot revive this stream.
  const buffered = active ? pendingStreamBuffers.get(active)?.() : undefined;
  if (active) pendingStreamBuffers.delete(active);
  nextStreamGeneration(context);
  activeCoachStreams.delete(context);
  activeCoachStreamContexts.delete(context);
  active?.abortController.abort();
  if (active) void context.sidecarClient
    .postJson(
      active.sidecarPort,
      '/stream/cancel',
      { stream_id: active.messageId },
      { timeoutMs: 2000 },
    )
    .catch(() => {
      // The local abort remains the fallback when the sidecar has already
      // disconnected or is shutting down.
    });
  const combinedPartial = `${streamingState.streamedContent}${buffered?.content ?? ''}`;
  const partialContent = combinedPartial || undefined;
  await postStreamReliabilityStatus(context, 'failed', responseLanguage);
  await updateStreamingState(context, (state) => ({
    ...state,
    isStreaming: false,
    streamError: undefined,
    streamedContent: combinedPartial || state.streamedContent || '',
    ...(buffered?.reasoning
      ? { streamedReasoning: `${state.streamedReasoning ?? ''}${buffered.reasoning}` }
      : {}),
    agentActivity: settleRunningActivities(state.agentActivity, 'skipped'),
    completionStopReason: 'cancelled',
    reliabilityPhase: 'acked',
    reliabilityOutcome: 'failure',
  }));
  await postStreamReliabilityStatus(context, 'acked', responseLanguage);
  await context.workbench.postMessage({
    type: 'stream/cancelled',
    payload: { messageId, partialContent },
  });
  await context.workbench.syncState();
  return {
    ok: true,
    message: sessionHostCopy(responseLanguage, 'replyCancelledContentKept'),
  };
}

const pendingStreamBuffers = new WeakMap<ActiveCoachStream, () => { content: string; reasoning: string }>();

const toolResultWasCancelledOrSkipped = (result: unknown): boolean =>
  toolResultWasSkipped(result) ||
  (typeof result === 'object' && result !== null && (result as { cancelled?: unknown }).cancelled === true);

function settleRunningActivities(
  activities: TrainerStreamingState['agentActivity'],
  outcome: 'succeeded' | 'failed' | 'skipped',
): TrainerStreamingState['agentActivity'] {
  return (activities ?? []).map((item) => (item.status === 'running' ? { ...item, status: outcome } : item));
}

function isCardMutatingActivity(
  toolName: string,
  args?: Record<string, unknown>,
  result?: unknown,
): boolean {
  const normalized = toolName.trim();
  const action = args && typeof args === 'object' ? String(args.action ?? '').trim().toLowerCase() : '';
  const rec = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>) : undefined;
  if (rec?.card_created === true || rec?.cardCreated === true) return true;
  if (normalized === 'generate_training_card' || normalized === 'generate_cards') return true;
  return (normalized === 'manage_learning_task' || normalized === 'learning_action') &&
    (action === 'create_review_card' || action === 'create_practice_card' || action === 'schedule_review' || action === 'complete_task');
}

const HOST_STAGE_KINDS = new Set<NonNullable<TrainerStreamingState['liveStageKind']>>([
  'starting', 'prepare', 'think', 'reason', 'retrieve', 'download', 'organize', 'cards', 'finalize',
]);

function resolveHostStageKindFromEvent(
  rawKind: unknown,
  toolName: string | undefined,
  args?: Record<string, unknown>,
): NonNullable<TrainerStreamingState['liveStageKind']> {
  if (typeof rawKind === 'string' && HOST_STAGE_KINDS.has(rawKind as NonNullable<TrainerStreamingState['liveStageKind']>)) {
    return rawKind as NonNullable<TrainerStreamingState['liveStageKind']>;
  }
  return resolveHostLiveStageKind(toolName, args);
}

const RETRIEVE_STAGE_TOOLS = new Set([
  'project_read', 'project_verify', 'library_read', 'learning_inspect', 'search_resources',
  'list_resources', 'read_resource_excerpt', 'list_workspace_files', 'read_workspace_file',
  'web_search', 'search_academic_papers', 'fetch_web_page', 'recall_memory', 'inspect_plan',
]);
const DOWNLOAD_STAGE_TOOLS = new Set(['import_resource_url', 'import_workspace_file']);
const ORGANIZE_STAGE_TOOLS = new Set([
  'library_exec', 'organize_resources', 'write_sandbox_file', 'save_lecture_note', 'record_learning_note',
]);
const FINALIZE_STAGE_TOOLS = new Set([
  'save_formal_plan', 'remember_personal_memory', 'manage_learning_task', 'generate_image', 'coach_finalize',
]);
const CARDS_STAGE_TOOLS = new Set(['generate_training_card', 'generate_cards']);

function resolveHostLiveStageKind(
  toolName: string | undefined,
  args?: Record<string, unknown>,
): NonNullable<TrainerStreamingState['liveStageKind']> {
  const normalized = String(toolName ?? '').trim();
  const action = args && typeof args === 'object' ? String(args.action ?? '').trim().toLowerCase() : '';
  if (normalized === 'library_write' || normalized === 'library_organize') {
    return action === 'import_url' || action === 'import_workspace' ? 'download' : 'organize';
  }
  if (normalized === 'web_fetch') return action === 'import_url' ? 'download' : 'retrieve';
  if (normalized === 'learning_action' || normalized === 'manage_learning_task') {
    if (action === 'invoke_skill') return 'reason';
    if (action === 'record_note') return 'organize';
    if (action === 'create_review_card' || action === 'create_practice_card' || action === 'schedule_review') return 'cards';
    return 'finalize';
  }
  if (RETRIEVE_STAGE_TOOLS.has(normalized)) return 'retrieve';
  if (DOWNLOAD_STAGE_TOOLS.has(normalized)) return 'download';
  if (ORGANIZE_STAGE_TOOLS.has(normalized)) return 'organize';
  if (normalized === 'invoke_skill') return 'reason';
  if (CARDS_STAGE_TOOLS.has(normalized)) return 'cards';
  if (FINALIZE_STAGE_TOOLS.has(normalized)) return 'finalize';
  return 'think';
}

function parseSseJson(event: SSEMessage): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(event.data);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined;
  } catch { return undefined; }
}

function streamStatusMessage(
  phase: string | undefined,
  responseLanguage: ComposerLanguage,
): string | undefined {
  if (!phase) {
    return undefined;
  }
  const timeline: Record<string, Record<ComposerLanguage, string>> = {
    pending: {
      'zh-CN': '这一轮已受理，正在等待执行。',
      'en-US': 'This turn is pending. Trainer accepted it and has not finished yet.',
      'es-ES': 'Este turno está pendiente. Trainer lo aceptó y aún no ha terminado.',
      'fr-FR': 'Ce tour est en attente. Trainer l’a accepté et n’a pas encore terminé.',
      'de-DE': 'Dieser Zug wartet. Trainer hat ihn angenommen und ist noch nicht fertig.',
      'ja-JP': 'このターンは受付済みです。まだ完了していません。',
      'ko-KR': '이 턴은 접수되었습니다. 아직 끝나지 않았습니다.',
      'pt-BR': 'Este turno está pendente. O Trainer aceitou e ainda não terminou.',
    },
    executing: {
      'zh-CN': '正在执行这一轮，还没有确认结果。',
      'en-US': 'This turn is running. Wait for acknowledgement before treating it as done.',
      'es-ES': 'Este turno se está ejecutando. Espera el acuse antes de darlo por hecho.',
      'fr-FR': 'Ce tour est en cours. Attendez l’accusé avant de le considérer comme terminé.',
      'de-DE': 'Dieser Zug läuft. Warte auf die Bestätigung, bevor du ihn als erledigt siehst.',
      'ja-JP': 'このターンを実行中です。確認が戻るまで完了としないでください。',
      'ko-KR': '이 턴을 실행 중입니다. 확인이 오기 전에 완료로 보지 마세요.',
      'pt-BR': 'Este turno está em execução. Espere o reconhecimento antes de tratar como concluído.',
    },
    failed: {
      'zh-CN': '这一轮失败了，不能当成成功回复。',
      'en-US': 'This turn failed. It is not a successful reply.',
      'es-ES': 'Este turno falló. No es una respuesta correcta.',
      'fr-FR': 'Ce tour a échoué. Ce n’est pas une réponse réussie.',
      'de-DE': 'Dieser Zug ist fehlgeschlagen. Das ist keine erfolgreiche Antwort.',
      'ja-JP': 'このターンは失敗しました。成功した返信ではありません。',
      'ko-KR': '이 턴은 실패했습니다. 성공한 답변이 아닙니다.',
      'pt-BR': 'Este turno falhou. Não é uma resposta bem-sucedida.',
    },
    acked: {
      'zh-CN': '结果已记录。可以重试，或去设置里修复连接。',
      'en-US': 'Trainer recorded the result. Retry, or repair the connection in Settings.',
      'es-ES': 'Trainer registró el resultado. Reintenta o repara la conexión en Ajustes.',
      'fr-FR': 'Trainer a enregistré le résultat. Réessayez, ou réparez la connexion dans Réglages.',
      'de-DE': 'Trainer hat das Ergebnis festgehalten. Erneut versuchen oder die Verbindung in den Einstellungen reparieren.',
      'ja-JP': '結果を記録しました。再試行するか、設定で接続を直してください。',
      'ko-KR': '결과를 기록했습니다. 다시 시도하거나 설정에서 연결을 고치세요.',
      'pt-BR': 'O Trainer registrou o resultado. Tente de novo ou repare a conexão em Configurações.',
    },
    cancelled: {
      'zh-CN': '这一轮已取消。',
      'en-US': 'This turn was cancelled.',
      'es-ES': 'Este turno se canceló.',
      'fr-FR': 'Ce tour a été annulé.',
      'de-DE': 'Dieser Zug wurde abgebrochen.',
      'ja-JP': 'このターンはキャンセルされました。',
      'ko-KR': '이 턴이 취소되었습니다.',
      'pt-BR': 'Este turno foi cancelado.',
    },
  };
  const localized = timeline[phase];
  if (localized) {
    return localized[responseLanguage] ?? localized['en-US'];
  }
  const stageByLang: Record<string, Record<ComposerLanguage, string>> = {
    preparing_context: {
      'zh-CN': '正在准备当前工作区和学习上下文。',
      'en-US': 'Preparing the current workspace and learning context.',
      'es-ES': 'Preparando el espacio de trabajo actual y el contexto de aprendizaje.',
      'fr-FR': 'Préparation de l’espace de travail et du contexte d’apprentissage.',
      'de-DE': 'Aktueller Arbeitsbereich und Lernkontext werden vorbereitet.',
      'ja-JP': '現在のワークスペースと学習コンテキストを準備しています。',
      'ko-KR': '현재 작업 영역과 학습 컨텍스트를 준비하는 중입니다.',
      'pt-BR': 'Preparando o espaço de trabalho atual e o contexto de aprendizagem.',
    },
    requesting_model: {
      'zh-CN': '正在向已配置的模型请求回复。',
      'en-US': 'Requesting a reply from the configured model.',
      'es-ES': 'Solicitando una respuesta al modelo configurado.',
      'fr-FR': 'Demande de réponse au modèle configuré en cours.',
      'de-DE': 'Eine Antwort vom konfigurierten Modell wird angefordert.',
      'ja-JP': '設定されたモデルに返信をリクエストしています。',
      'ko-KR': '설정된 모델에 답변을 요청하는 중입니다.',
      'pt-BR': 'Solicitando uma resposta ao modelo configurado.',
    },
    model_reasoning: {
      'zh-CN': '模型正在推演思路。',
      'en-US': 'The model is reasoning through the next step.',
      'es-ES': 'El modelo está razonando el siguiente paso.',
      'fr-FR': 'Le modèle est en train de raisonner.',
      'de-DE': 'Das Modell durchdenkt den nächsten Schritt.',
      'ja-JP': 'モデルが推論を進めています。',
      'ko-KR': '모델이 추론을 진행하는 중입니다.',
      'pt-BR': 'O modelo está raciocinando sobre o próximo passo.',
    },
  };
  const stageLocalized = stageByLang[phase];
  return stageLocalized ? (stageLocalized[responseLanguage] ?? stageLocalized['en-US']) : undefined;
}

async function postStreamReliabilityStatus(
  context: CommandContext,
  phase: string | undefined,
  responseLanguage: ComposerLanguage,
): Promise<void> {
  const message = streamStatusMessage(phase, responseLanguage);
  if (!message || !phase) return;
  const tone = mapStreamStatusToReliabilityPhase(phase) === 'failed' ? 'error' : 'info';
  await context.workbench.postMessage({
    type: 'operation/status',
    payload: { tone, message, phase, surface: 'stream' },
  });
}
