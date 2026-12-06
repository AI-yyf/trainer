import * as path from "node:path";
import * as vscode from "vscode";
import type { CommandContext } from "../../core/commandContext";
import { SidecarHttpError } from "../../core/httpClient";
import { bumpSessionActivationGeneration, isCurrentSessionActivation } from "../../core/runtimeRehydration";
import type { CoachSessionSummary, CommandExecutionResult } from "../../core/types";
import { hostCommandCopy, resolveHostCommandLanguage } from "../hostCommandCopy";
import { sidecarStatusMessage } from "../../core/sidecarStatusCopy";
import { mergeMemorySummary, mergeMemorySummarySnapshot, mergeSessionStartSnapshot } from "../../core/workbenchData";
import { getRuntimeWorkspaceContext, getWorkspaceId } from "../workspaceContext";
import { buildWorkspaceFileSnapshot } from "../../core/workspaceFileSnapshot";
import { createEmptyTrainerStreamingState } from "../../../../shared/src/protocol";
import { asNonEmptyString, asRecord as asTrainingRecord, buildMemorySummaryQueryPath, resolveExplicitTrainingRestoreStepFromSummary, resolveLatestTrainingNextHopFromSummary } from "../trainingRestoreGovernance";
import { type CoachCheckpointScope, type LatestCoachCheckpoint, normalizeResumeProjectLanePayload } from "./contextPayload";
import { invalidateActiveTrainerStreams, trainerWorkspaceSessionGate, userFacingErrorText } from "./guards";
import { sessionHostCopy } from "./sessionHostCopy";

function normalizeWorkspacePath(value: string | undefined): string | undefined {
  return value ? path.normalize(value).replace(/[\\\/]+$/, '').toLowerCase() : undefined;
}

function sameWorkspacePath(left: string | undefined, right: string | undefined): boolean {
  return Boolean(
    left &&
      right &&
      normalizeWorkspacePath(left) === normalizeWorkspacePath(right),
  );
}

export function activeWorkspaceRoot(context: CommandContext): string | undefined {
  return (
    context.getHostState().workspace.activeWorkspaceRoot ??
    context.getHostState().workspace.workspaceFolder
  );
}

function deriveImplicitTrainingRestorePayload(
  summary: unknown,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (payload.trainingRestoreTarget) {
    return payload;
  }
  const memory = asTrainingRecord(asTrainingRecord(summary)?.memory);
  if (!memory) {
    return payload;
  }
  const theoryDrillId = asNonEmptyString(asTrainingRecord(memory.theory_drill)?.id);
  if (theoryDrillId && Array.isArray(memory.theory_drill_history) && memory.theory_drill_history.length > 0) {
    return {
      ...payload,
      trainingRestoreTarget: 'theory_drill',
      theoryDrillId,
    };
  }
  const scenarioLabId = asNonEmptyString(asTrainingRecord(memory.scenario_lab)?.id);
  if (scenarioLabId && Array.isArray(memory.scenario_lab_history) && memory.scenario_lab_history.length > 0) {
    return {
      ...payload,
      trainingRestoreTarget: 'scenario_lab',
      scenarioLabId,
    };
  }
  const reviewArtifactId = asNonEmptyString(asTrainingRecord(memory.review_artifact)?.id);
  if (
    reviewArtifactId &&
    Array.isArray(memory.review_artifact_history) &&
    memory.review_artifact_history.length > 0
  ) {
    return {
      ...payload,
      trainingRestoreTarget: 'review_artifact',
      reviewArtifactId,
    };
  }
  return payload;
}

function resolveResumeTrainingSubmode(
  summary: unknown,
  fallback: string | undefined,
): string | undefined {
  return (
    asNonEmptyString(asTrainingRecord(asTrainingRecord(asTrainingRecord(summary)?.memory)?.workspace)?.latest_training_submode) ??
    fallback
  );
}

function resolveResumeFocusArea(
  summary: unknown,
  fallback: string | undefined,
): string | undefined {
  return (
    asNonEmptyString(asTrainingRecord(asTrainingRecord(asTrainingRecord(summary)?.memory)?.workspace)?.latest_learning_focus_area) ??
    fallback
  );
}

export async function fetchMemorySummaryForWorkspace(
  context: CommandContext,
  workspaceId: string,
  sessionId: string | undefined,
): Promise<unknown> {
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    const language = resolveHostCommandLanguage(context);
    throw new Error(
      sidecarStatusMessage(status, language) ?? hostCommandCopy(language, 'sidecarUnavailable'),
    );
  }

  return context.sidecarClient.getJson<unknown>(
    status.port,
    buildMemorySummaryQueryPath(workspaceId, sessionId),
  );
}

function currentCoachCheckpointScope(context: CommandContext): CoachCheckpointScope | undefined {
  const sessionId = asNonEmptyString(context.getSessionId());
  if (!sessionId) {
    return undefined;
  }
  return {
    workspaceId: getRuntimeWorkspaceContext(context).workspaceId,
    sessionId,
  };
}

function buildLatestCoachCheckpointQueryPath(scope: CoachCheckpointScope): string {
  const params = new URLSearchParams();
  params.set('workspace_id', scope.workspaceId);
  params.set('session_id', scope.sessionId);
  params.set('limit', '1');
  return `/session/checkpoints?${params.toString()}`;
}

function isCoachCheckpointId(value: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value);
}

function parseLatestCoachCheckpoint(
  value: unknown,
  scope: CoachCheckpointScope,
): LatestCoachCheckpoint | undefined {
  const record = asTrainingRecord(value);
  const checkpointId = asNonEmptyString(record?.checkpoint_id);
  const sessionId = asNonEmptyString(record?.session_id);
  if (!checkpointId || !sessionId || !isCoachCheckpointId(checkpointId) || sessionId !== scope.sessionId) {
    return undefined;
  }
  return {
    checkpointId,
    sessionId,
    createdAt: asNonEmptyString(record?.created_at),
    nextStep: asNonEmptyString(record?.next_step),
  };
}

function checkpointUserMessage(kind: 'noSession' | 'none' | 'unavailable' | 'invalid'): string {
  switch (kind) {
    case 'noSession':
      return 'There is no Coach conversation to restore yet.';
    case 'none':
      return 'There is no saved Coach checkpoint for this conversation yet.';
    case 'unavailable':
      return 'Trainer cannot reach saved Coach progress right now. Try again in a moment.';
    case 'invalid':
      return 'Trainer found saved Coach progress, but it cannot be opened safely.';
  }
}

function logCheckpointFailure(context: CommandContext, action: string, error: unknown): void {
  context.outputChannel.appendLine(`[checkpoint:${action}] ${userFacingErrorText(error)}`);
}

async function findLatestCoachCheckpoint(
  context: CommandContext,
  port: number,
  scope: CoachCheckpointScope,
): Promise<{ checkpoint?: LatestCoachCheckpoint; message?: string }> {
  let response: unknown;
  try {
    response = await context.sidecarClient.getJson<unknown>(
      port,
      buildLatestCoachCheckpointQueryPath(scope),
    );
  } catch (error) {
    logCheckpointFailure(context, 'list', error);
    return { message: checkpointUserMessage('unavailable') };
  }

  const checkpoints = asTrainingRecord(response)?.checkpoints;
  if (!Array.isArray(checkpoints)) {
    return { message: checkpointUserMessage('invalid') };
  }
  if (checkpoints.length === 0) {
    return { message: checkpointUserMessage('none') };
  }

  const checkpoint = parseLatestCoachCheckpoint(checkpoints[0], scope);
  return checkpoint
    ? { checkpoint }
    : { message: checkpointUserMessage('invalid') };
}

function formatCheckpointText(value: unknown): string | undefined {
  return asNonEmptyString(value)?.replace(/\r\n/g, '\n');
}

function formatCheckpointCode(value: unknown): string | undefined {
  const text = formatCheckpointText(value);
  return text ? text.replace(/```/g, '``\\`') : undefined;
}

function formatSavedCoachTrace(
  replayResponse: unknown,
  checkpoint: LatestCoachCheckpoint,
): string | undefined {
  const replay = asTrainingRecord(replayResponse);
  if (replay?.mode !== 'stored_trace' || replay.replayed !== true || replay.executed !== false) {
    return undefined;
  }

  const storedCheckpoint = asTrainingRecord(replay.checkpoint);
  if (!storedCheckpoint || asNonEmptyString(storedCheckpoint.checkpoint_id) !== checkpoint.checkpointId) {
    return undefined;
  }

  const request = asTrainingRecord(storedCheckpoint.request);
  const final = asTrainingRecord(storedCheckpoint.final);
  const recovery = asTrainingRecord(storedCheckpoint.recovery);
  const trace = asTrainingRecord(storedCheckpoint.trace);
  const requestMessage = formatCheckpointText(request?.message);
  const reply = formatCheckpointText(final?.content);
  const nextStep = formatCheckpointText(recovery?.next_step) ?? checkpoint.nextStep;
  const traceJson = trace ? formatCheckpointCode(JSON.stringify(trace, null, 2)) : undefined;
  const lines = [
    '# Saved Coach checkpoint',
    '',
    'This is a saved replay. Trainer did not send a new message, run tools, or call a model.',
    '',
    `Saved: ${checkpoint.createdAt ?? 'Unknown time'}`,
  ];

  if (requestMessage) {
    lines.push('', '## Your saved message', '', requestMessage);
  }
  if (reply) {
    lines.push('', '## Trainer\'s saved reply', '', reply);
  }
  if (nextStep) {
    lines.push('', '## Saved next step', '', nextStep);
  }
  if (traceJson) {
    lines.push('', '## Saved activity', '', '```json', traceJson, '```');
  }

  return lines.join('\n');
}

async function openSavedCoachTrace(context: CommandContext, content: string): Promise<void> {
  const lang = resolveHostCommandLanguage(context);
  const document = await vscode.workspace.openTextDocument({
    content,
    language: 'markdown',
  });
  await vscode.window.showTextDocument(document, {
    preview: true,
    preserveFocus: false,
  });
  await vscode.window.showInformationMessage(
    sessionHostCopy(lang, 'traceOpened'),
  );
}

export async function resumeLatestCoachCheckpointCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const scope = currentCoachCheckpointScope(context);
  if (!scope) {
    return { ok: false, message: checkpointUserMessage('noSession') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? checkpointUserMessage('unavailable') };
  }

  const latest = await findLatestCoachCheckpoint(context, status.port, scope);
  if (!latest.checkpoint) {
    return { ok: false, message: latest.message ?? checkpointUserMessage('none') };
  }

  let resumeResponse: unknown;
  try {
    resumeResponse = await context.sidecarClient.postJson<unknown>(
      status.port,
      `/session/checkpoints/${latest.checkpoint.checkpointId}/resume`,
      {
        workspaceId: scope.workspaceId,
        sessionId: scope.sessionId,
      },
    );
  } catch (error) {
    logCheckpointFailure(context, 'resume', error);
    return {
      ok: false,
      message: sessionHostCopy(lang, 'traceRestoreFailed'),
    };
  }

  const resumedSessionId = asNonEmptyString(asTrainingRecord(resumeResponse)?.session_id);
  if (resumedSessionId !== scope.sessionId || asTrainingRecord(resumeResponse)?.executed !== false) {
    return { ok: false, message: checkpointUserMessage('invalid') };
  }

  let summary: unknown;
  try {
    summary = await fetchMemorySummaryForWorkspace(context, scope.workspaceId, resumedSessionId);
  } catch (error) {
    logCheckpointFailure(context, 'refresh', error);
    return {
      ok: false,
      message: sessionHostCopy(lang, 'traceRefreshFailed'),
    };
  }

  await context.patchWorkbenchData(
    mergeMemorySummarySnapshot(context.getHostState().bootstrap, summary, scope.workspaceId),
  );
  await context.setSessionId(resumedSessionId);
  await context.setStreamingState(createEmptyTrainerStreamingState());
  await context.workbench.show();
  await context.workbench.syncState();
  await context.workbench.postMessage({
    type: 'ui/restoreView',
    payload: {
      sessionId: resumedSessionId,
      activeView: 'coach',
      resumeReason: latest.checkpoint.nextStep,
    },
  });

  return {
    ok: true,
    message: sessionHostCopy(lang, 'checkpointRestored'),
    data: resumeResponse,
  };
}

export async function replayLatestCoachCheckpointCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const scope = currentCoachCheckpointScope(context);
  if (!scope) {
    return { ok: false, message: checkpointUserMessage('noSession') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? checkpointUserMessage('unavailable') };
  }

  const latest = await findLatestCoachCheckpoint(context, status.port, scope);
  if (!latest.checkpoint) {
    return { ok: false, message: latest.message ?? checkpointUserMessage('none') };
  }

  let replayResponse: unknown;
  try {
    replayResponse = await context.sidecarClient.postJson<unknown>(
      status.port,
      `/session/checkpoints/${latest.checkpoint.checkpointId}/replay`,
      {
        workspaceId: scope.workspaceId,
        sessionId: scope.sessionId,
      },
    );
  } catch (error) {
    logCheckpointFailure(context, 'replay', error);
    return {
      ok: false,
      message: sessionHostCopy(lang, 'traceOpenFailed'),
    };
  }

  const trace = formatSavedCoachTrace(replayResponse, latest.checkpoint);
  if (!trace) {
    return { ok: false, message: checkpointUserMessage('invalid') };
  }

  try {
    await openSavedCoachTrace(context, trace);
  } catch (error) {
    logCheckpointFailure(context, 'display', error);
    return {
      ok: false,
      message: sessionHostCopy(lang, 'traceShowFailed'),
    };
  }

  return {
    ok: true,
    message: sessionHostCopy(lang, 'traceOpened'),
    data: replayResponse,
  };
}

export async function resumeProjectLaneCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const resumePayload = normalizeResumeProjectLanePayload(payload);
  if (!resumePayload) {
    return { ok: false, message: sessionHostCopy(lang, 'noWorkspaceLaneToResume') };
  }

  const requestedSessionId = resumePayload.resumeSessionId ?? resumePayload.sessionId;
  const currentWorkspace = activeWorkspaceRoot(context);
  const requestedWorkspacePath = resumePayload.workspacePath ?? resumePayload.workspaceId;
  if (
    !sameWorkspacePath(currentWorkspace, resumePayload.workspaceId) &&
    !sameWorkspacePath(currentWorkspace, requestedWorkspacePath)
  ) {
    const pendingResume = {
      workspaceId: resumePayload.workspaceId,
      workspacePath: requestedWorkspacePath,
      workspaceLabel: resumePayload.workspaceLabel,
      resumeSessionId: requestedSessionId,
      targetView: resumePayload.targetView,
      targetTrainingSubmode: resumePayload.targetTrainingSubmode ?? resumePayload.trainingSubmode,
      activeView: resumePayload.targetView ?? resumePayload.activeView,
      trainingSubmode: resumePayload.targetTrainingSubmode ?? resumePayload.trainingSubmode,
      resourceSurface: resumePayload.resourceSurface,
      trainingRestoreTarget: resumePayload.trainingRestoreTarget,
      theoryDrillId: resumePayload.theoryDrillId,
      scenarioLabId: resumePayload.scenarioLabId,
      reviewArtifactId: resumePayload.reviewArtifactId,
      resourceId: resumePayload.resourceId,
      sandboxPath: resumePayload.sandboxPath,
      resourceDetailId: resumePayload.resourceDetailId,
      previewPath: resumePayload.previewPath,
      resumeReason: resumePayload.resumeReason,
      focusArea: resumePayload.focusArea,
      currentStageTitle: resumePayload.currentStageTitle,
      latestSummary: resumePayload.latestSummary,
    };
    await context.extensionContext.globalState.update(
      'trainer.session.pendingResumeProjectLane',
      pendingResume,
    );
    await vscode.commands.executeCommand(
      'vscode.openFolder',
      requestedWorkspacePath.includes('://')
        ? vscode.Uri.parse(requestedWorkspacePath, true)
        : vscode.Uri.file(requestedWorkspacePath),
      false,
    );
    return {
      ok: true,
      message: sessionHostCopy(lang, 'openingWorkspaceToResume'),
      data: pendingResume,
    };
  }

  const workspaceGate = trainerWorkspaceSessionGate(context);
  if (workspaceGate) {
    return workspaceGate;
  }

  let summary = await fetchMemorySummaryForWorkspace(
    context,
    resumePayload.workspaceId,
    requestedSessionId,
  );
  const derivedPayload = deriveImplicitTrainingRestorePayload(summary, {
    ...resumePayload,
    resumeReason: resumePayload.resumeReason,
  });
  const restoreStep = resolveExplicitTrainingRestoreStepFromSummary(
    summary,
    derivedPayload,
    resumePayload.workspaceId,
  );
  if (derivedPayload.trainingRestoreTarget && !restoreStep) {
    return {
      ok: false,
      message: sessionHostCopy(lang, 'noRestoreHistoryForAsset'),
    };
  }

  if (restoreStep) {
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(
        context.getHostState().bootstrap,
        summary,
        resumePayload.workspaceId,
      ),
    );
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle !== 'ready' || !status.port) {
      return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'sidecarUnavailable') };
    }
    await context.sidecarClient.postJson(status.port, restoreStep.requestPath, restoreStep.body);
    summary = await fetchMemorySummaryForWorkspace(
      context,
      resumePayload.workspaceId,
      requestedSessionId,
    );
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(
        context.getHostState().bootstrap,
        summary,
        resumePayload.workspaceId,
      ),
    );
  } else {
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(
        context.getHostState().bootstrap,
        summary,
        resumePayload.workspaceId,
      ),
    );
  }

  await context.setSessionId(requestedSessionId ?? context.getSessionId());
  await context.workbench.syncState();

  const latestTrainingNextHop = resolveLatestTrainingNextHopFromSummary(summary);
  const memoryRecord = asTrainingRecord(asTrainingRecord(summary)?.memory);
  const theoryDrillRecord = asTrainingRecord(memoryRecord?.theory_drill);
  const scenarioLabRecord = asTrainingRecord(memoryRecord?.scenario_lab);
  const reviewArtifactRecord = asTrainingRecord(memoryRecord?.review_artifact);
  const restorePayload: Record<string, unknown> = {
    sessionId: requestedSessionId ?? context.getSessionId(),
    activeView: 'training',
    trainingSubmode: resolveResumeTrainingSubmode(
      summary,
      resumePayload.targetTrainingSubmode ?? resumePayload.trainingSubmode,
    ),
    workspaceLabel: resumePayload.workspaceLabel,
    resumeReason: resumePayload.resumeReason,
    focusArea: resolveResumeFocusArea(summary, resumePayload.focusArea),
    currentStageTitle: resumePayload.currentStageTitle,
    latestSummary: resumePayload.latestSummary,
    latestTrainingNextHop,
    resourceSurface: resumePayload.resourceSurface,
    resourceId: resumePayload.resourceId,
    sandboxPath: resumePayload.sandboxPath,
    resourceDetailId: resumePayload.resourceDetailId,
    previewPath: resumePayload.previewPath,
  };
  if (restoreStep?.target === 'theory_drill') {
    restorePayload.trainingRestoreTarget = 'theory_drill';
    restorePayload.theoryDrillId =
      asNonEmptyString(theoryDrillRecord?.id) ??
      derivedPayload.theoryDrillId;
  } else if (restoreStep?.target === 'scenario_lab') {
    restorePayload.trainingRestoreTarget = 'scenario_lab';
    restorePayload.scenarioLabId =
      asNonEmptyString(scenarioLabRecord?.id) ??
      derivedPayload.scenarioLabId;
  } else if (restoreStep?.target === 'review_artifact') {
    restorePayload.trainingRestoreTarget = 'review_artifact';
    restorePayload.reviewArtifactId =
      asNonEmptyString(reviewArtifactRecord?.id) ??
      derivedPayload.reviewArtifactId;
  }

  await context.workbench.postMessage({
    type: 'ui/restoreView',
    payload: restorePayload,
  });

  return {
    ok: true,
    message: sessionHostCopy(lang, 'projectLaneResumed'),
    data: restorePayload,
  };
}

export async function restartSessionCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  // A force-new chat owns the visible session. Invalidate any stored-session
  // restore or activation that started before this command.
  const activationGeneration = bumpSessionActivationGeneration(context);
  const requestedWorkspaceId = getRuntimeWorkspaceContext(context).workspaceId;

  await invalidateActiveTrainerStreams(context);

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'sidecarUnavailable') };
  }

  const runtimeWorkspace = getRuntimeWorkspaceContext(context);
  const workspacePath =
    runtimeWorkspace.canonicalProjectPath ?? activeWorkspaceRoot(context) ?? getWorkspaceId(context);
  const workspaceName =
    vscode.workspace?.name ?? path.basename(workspacePath) ?? workspacePath;
  const workspaceFileSnapshot = await buildWorkspaceFileSnapshot(context);
  const response = await context.sidecarClient.postJson<unknown>(status.port, '/session/start', {
    workspace_id: runtimeWorkspace.workspaceId,
    workspace_name: workspaceName,
    workspace_path: workspacePath,
    remote_name: context.getHostState().workspace.remoteName ?? '',
    workspace_trusted: Boolean(context.getHostState().workspace.trusted),
    force_new: true,
    ...(workspaceFileSnapshot ? { workspace_file_snapshot: workspaceFileSnapshot } : {}),
  });
  if (
    !isCurrentSessionActivation(context, activationGeneration) ||
    getRuntimeWorkspaceContext(context).workspaceId !== requestedWorkspaceId
  ) {
    return { ok: true, cancelled: true };
  }
  const startedSessionId =
    asNonEmptyString(asTrainingRecord(response)?.session_id) ?? context.getSessionId();
  await context.setStreamingState(createEmptyTrainerStreamingState());
  await context.setSessionId(startedSessionId);
  const startSnapshot = mergeSessionStartSnapshot(
    context.getHostState().bootstrap,
    response,
    runtimeWorkspace.workspaceId,
  );
  // A force-new session must not inherit the previous thread. The merge keeps
  // the current conversation when the incoming snapshot carries no messages
  // (a defensive fallback for ordinary refreshes), so clear it explicitly when
  // the server confirms an empty new session.
  const responseRecord =
    response && typeof response === 'object' ? (response as Record<string, unknown>) : undefined;
  const responseSnapshot =
    responseRecord && responseRecord.snapshot && typeof responseRecord.snapshot === 'object'
      ? (responseRecord.snapshot as Record<string, unknown>)
      : responseRecord;
  const responseMessages = Array.isArray(responseSnapshot?.messages)
    ? (responseSnapshot.messages as unknown[])
    : undefined;
  await context.patchWorkbenchData(
    responseMessages && responseMessages.length === 0
      ? { ...startSnapshot, conversation: [], latestTokenUsage: undefined }
      : startSnapshot,
  );

  const summary = await fetchMemorySummaryForWorkspace(
    context,
    runtimeWorkspace.workspaceId,
    startedSessionId,
  );
  if (
    !isCurrentSessionActivation(context, activationGeneration) ||
    getRuntimeWorkspaceContext(context).workspaceId !== requestedWorkspaceId
  ) {
    return { ok: true, cancelled: true };
  }
  await context.patchWorkbenchData(
    mergeMemorySummarySnapshot(
      context.getHostState().bootstrap,
      summary,
      runtimeWorkspace.workspaceId,
    ),
  );
  // A brand-new thread must not resurrect the previous thread from the
  // stale-while-revalidate cache on the next window open. Clear after the
  // last patch so a patch-scheduled write cannot repopulate it.
  await context.clearBootstrapCache?.();
  await context.workbench.syncState();
  await context.workbench.postMessage({
    type: 'ui/restoreView',
    payload: {
      sessionId: startedSessionId,
      activeView: 'coach',
    },
  });

  return {
    ok: true,
    message: sessionHostCopy(lang, 'coachingSessionRestarted'),
    data: summary,
  };
}

export async function branchAndAdoptSession(
  context: CommandContext,
  branchFrom: { anchorMessageId?: string },
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  // The conversation on screen is the one being branched: the same one this
  // message would otherwise go to.
  const parentSessionId = context.getSessionId();
  if (!parentSessionId) {
    return { ok: false, message: sessionHostCopy(lang, 'branchNeedsConversation') };
  }
  const activationGeneration = bumpSessionActivationGeneration(context);
  const requestedWorkspaceId = getRuntimeWorkspaceContext(context).workspaceId;
  await invalidateActiveTrainerStreams(context);
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'coachServiceUnreachable') };
  }
  let forkResponse: unknown;
  try {
    forkResponse = await context.sidecarClient.postJson<unknown>(status.port, '/session/fork', {
      session_id: parentSessionId,
      workspace_id: requestedWorkspaceId,
      anchor_message_id: branchFrom.anchorMessageId,
    });
  } catch (error) {
    logCheckpointFailure(context, 'fork', error);
    return { ok: false, message: sessionHostCopy(lang, 'branchFailed') };
  }
  const branchSessionId = asNonEmptyString(asTrainingRecord(forkResponse)?.session_id);
  if (!branchSessionId) {
    return { ok: false, message: sessionHostCopy(lang, 'branchFailed') };
  }
  const adopted = await adoptRestoredSession(context, {
    requestedSessionId: branchSessionId,
    activationGeneration,
    requestedWorkspaceId,
    response: forkResponse,
  });
  if (!adopted.ok) {
    return adopted;
  }
  // So the thread can say which main line this branch came from, and the main
  // line can point at the branch.
  await context.workbench.postMessage({
    type: 'ui/sessionForked',
    payload: {
      sessionId: branchSessionId,
      parentSessionId,
      ...(branchFrom.anchorMessageId ? { anchorMessageId: branchFrom.anchorMessageId } : {}),
    },
  });
  return adopted;
}

function normalizeCoachSessionList(value: unknown): CoachSessionSummary[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const sessions: CoachSessionSummary[] = [];
  for (const entry of value) {
    const record = asTrainingRecord(entry);
    const sessionId = asNonEmptyString(record?.session_id);
    if (!sessionId) {
      continue;
    }
    const title = asNonEmptyString(record?.title);
    const summary = asNonEmptyString(record?.summary) ?? title ?? '';
    sessions.push({
      session_id: sessionId,
      ...(title ? { title } : {}),
      summary,
      message_count: typeof record?.message_count === 'number' ? record.message_count : 0,
      updated_at: asNonEmptyString(record?.updated_at) ?? null,
      is_active: record?.is_active === true,
      latest_user_message: asNonEmptyString(record?.latest_user_message),
      latest_assistant_message: asNonEmptyString(record?.latest_assistant_message),
      parent_session_id: asNonEmptyString(record?.parent_session_id),
      branch_anchor_message_id: asNonEmptyString(record?.branch_anchor_message_id),
    });
  }
  return sessions;
}

async function fetchCoachSessionList(
  context: CommandContext,
  port: number,
  workspaceId: string,
  activeSessionId?: string,
): Promise<CoachSessionSummary[]> {
  const params = new URLSearchParams();
  params.set('workspace_id', workspaceId);
  const resolvedActive = asNonEmptyString(activeSessionId ?? context.getSessionId());
  if (resolvedActive) {
    params.set('session_id', resolvedActive);
  }
  const response = await context.sidecarClient.getJson<unknown>(
    port,
    `/session/list?${params.toString()}`,
  );
  return normalizeCoachSessionList(response);
}

export async function listCoachSessionsCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'coachServiceUnreachable') };
  }
  const workspaceId = getRuntimeWorkspaceContext(context).workspaceId;
  try {
    const sessions = await fetchCoachSessionList(context, status.port, workspaceId);
    return { ok: true, data: { sessions } };
  } catch (error) {
    logCheckpointFailure(context, 'list', error);
    return { ok: false, message: sessionHostCopy(lang, 'sessionListFailed') };
  }
}

export async function renameSessionCommand(
  context: CommandContext,
  payload?: { sessionId?: string; session_id?: string; title?: string; summary?: string },
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const sessionId = asNonEmptyString(payload?.sessionId ?? payload?.session_id);
  if (!sessionId) {
    return {
      ok: false,
      curated: true,
      message: hostCommandCopy(lang, 'sessionRenameMissingId'),
    };
  }
  const title = asNonEmptyString(payload?.title ?? payload?.summary);
  if (!title) {
    return {
      ok: false,
      curated: true,
      message: hostCommandCopy(lang, 'sessionRenameEmptyTitle'),
    };
  }
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      curated: true,
      message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sessionServiceUnavailable'),
    };
  }
  const workspaceId = getRuntimeWorkspaceContext(context).workspaceId;
  let response: unknown;
  try {
    response = await context.sidecarClient.patchJson<unknown>(
      status.port,
      `/session/${encodeURIComponent(sessionId)}`,
      {
        workspace_id: workspaceId,
        title,
        summary: title,
      },
    );
  } catch (error) {
    logCheckpointFailure(context, 'rename', error);
    return {
      ok: false,
      curated: true,
      message: hostCommandCopy(lang, 'sessionRenameFailed'),
    };
  }

  const responseRecord = asTrainingRecord(response);
  let sessions: CoachSessionSummary[];
  if (Array.isArray(responseRecord?.sessions)) {
    sessions = normalizeCoachSessionList(responseRecord.sessions);
  } else {
    try {
      sessions = await fetchCoachSessionList(context, status.port, workspaceId);
    } catch (error) {
      logCheckpointFailure(context, 'list', error);
      sessions = [];
    }
  }
  const resolvedTitle = asNonEmptyString(responseRecord?.title) ?? title;
  const resolvedSummary = asNonEmptyString(responseRecord?.summary) ?? resolvedTitle;
  await context.workbench.postMessage({
    type: 'session/list',
    payload: { ok: true, sessions },
  });
  return {
    ok: true,
    data: {
      session_id: sessionId,
      title: resolvedTitle,
      summary: resolvedSummary,
      sessions,
    },
  };
}

export async function deleteSessionCommand(
  context: CommandContext,
  payload?: { sessionId?: string; session_id?: string },
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const sessionId = asNonEmptyString(payload?.sessionId ?? payload?.session_id);
  if (!sessionId) {
    return {
      ok: false,
      curated: true,
      message: hostCommandCopy(lang, 'sessionDeleteMissingId'),
    };
  }
  const currentSessionId = asNonEmptyString(context.getSessionId());
  const deletingActiveSession = currentSessionId === sessionId;
  const requestedWorkspaceId = getRuntimeWorkspaceContext(context).workspaceId;
  const activationGeneration = deletingActiveSession
    ? bumpSessionActivationGeneration(context)
    : undefined;
  if (deletingActiveSession) {
    await invalidateActiveTrainerStreams(context);
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      curated: true,
      message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sessionServiceUnavailable'),
    };
  }

  const params = new URLSearchParams();
  params.set('workspace_id', requestedWorkspaceId);
  if (currentSessionId) {
    params.set('active_session_id', currentSessionId);
  }

  let response: unknown;
  try {
    response = await context.sidecarClient.deleteJson<unknown>(
      status.port,
      `/session/${encodeURIComponent(sessionId)}?${params.toString()}`,
    );
  } catch (error) {
    logCheckpointFailure(context, 'delete', error);
    if (error instanceof SidecarHttpError && error.statusCode === 409) {
      return {
        ok: false,
        curated: true,
        message: hostCommandCopy(lang, 'sessionDeleteBusy'),
      };
    }
    return {
      ok: false,
      curated: true,
      message: hostCommandCopy(lang, 'sessionDeleteFailed'),
    };
  }

  const responseRecord = asTrainingRecord(response);
  const nextActiveSessionId = asNonEmptyString(
    responseRecord?.active_session_id ?? responseRecord?.activeSessionId,
  );
  let sessions: CoachSessionSummary[];
  if (Array.isArray(responseRecord?.sessions)) {
    sessions = normalizeCoachSessionList(responseRecord.sessions);
  } else {
    try {
      sessions = await fetchCoachSessionList(
        context,
        status.port,
        requestedWorkspaceId,
        nextActiveSessionId,
      );
    } catch (error) {
      logCheckpointFailure(context, 'list', error);
      sessions = [];
    }
  }

  if (deletingActiveSession && activationGeneration !== undefined) {
    if (
      !isCurrentSessionActivation(context, activationGeneration) ||
      getRuntimeWorkspaceContext(context).workspaceId !== requestedWorkspaceId
    ) {
      return { ok: true, cancelled: true };
    }
    if (nextActiveSessionId) {
      let adopted = false;
      try {
        const activateResponse = await context.sidecarClient.postJson<unknown>(
          status.port,
          '/session/activate',
          { session_id: nextActiveSessionId, workspace_id: requestedWorkspaceId },
        );
        const adoptResult = await adoptRestoredSession(context, {
          requestedSessionId: nextActiveSessionId,
          activationGeneration,
          requestedWorkspaceId,
          response: activateResponse,
        });
        adopted = adoptResult.ok && !adoptResult.cancelled;
      } catch (error) {
        logCheckpointFailure(context, 'activate-after-delete', error);
      }
      if (!adopted) {
        await context.setStreamingState(createEmptyTrainerStreamingState());
        await context.setSessionId(nextActiveSessionId);
        await context.clearBootstrapCache?.();
        await context.workbench.syncState();
        context.workbench.adoptOperationScope?.();
      }
    } else {
      await context.setStreamingState(createEmptyTrainerStreamingState());
      await context.setSessionId(undefined);
      await context.patchWorkbenchData({
        conversation: [],
        latestTokenUsage: undefined,
        sessionHistoryRestored: false,
      });
      await context.clearBootstrapCache?.();
      await context.workbench.syncState();
      context.workbench.adoptOperationScope?.();
      await context.workbench.postMessage({
        type: 'ui/restoreView',
        payload: { activeView: 'coach' },
      });
    }
  }

  await context.workbench.postMessage({
    type: 'session/list',
    payload: { ok: true, sessions },
  });
  return {
    ok: true,
    data: {
      deleted_session_id: sessionId,
      active_session_id: nextActiveSessionId ?? null,
      sessions,
    },
  };
}

// Session selection identity lives in core/sessionActivationFence.

export async function activateCoachSessionCommand(
  context: CommandContext,
  payload?: { sessionId?: string; session_id?: string },
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const requestedSessionId = asNonEmptyString(payload?.sessionId ?? payload?.session_id);
  if (!requestedSessionId) {
    return { ok: false, message: sessionHostCopy(lang, 'sessionIdRequired') };
  }
  const activationGeneration = bumpSessionActivationGeneration(context);
  const requestedWorkspaceId = getRuntimeWorkspaceContext(context).workspaceId;
  await invalidateActiveTrainerStreams(context);
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'coachServiceUnreachable') };
  }
  const workspaceId = getRuntimeWorkspaceContext(context).workspaceId;
  let activateResponse: unknown;
  try {
    activateResponse = await context.sidecarClient.postJson<unknown>(
      status.port,
      '/session/activate',
      { session_id: requestedSessionId, workspace_id: workspaceId },
    );
  } catch (error) {
    logCheckpointFailure(context, 'activate', error);
    return { ok: false, message: sessionHostCopy(lang, 'conversationOpenFailed') };
  }
  return adoptRestoredSession(context, {
    requestedSessionId,
    activationGeneration,
    requestedWorkspaceId,
    response: activateResponse,
  });
}

/** Make a restored or freshly branched conversation the one the webview shows. */
async function adoptRestoredSession(
  context: CommandContext,
  state: {
    requestedSessionId: string;
    activationGeneration: number;
    requestedWorkspaceId: string;
    response: unknown;
  },
): Promise<CommandExecutionResult> {
  const { requestedSessionId, activationGeneration, requestedWorkspaceId, response: activateResponse } = state;
  // Stale-result fence: a newer activation or a workspace switch owns the UI.
  if (
    !isCurrentSessionActivation(context, activationGeneration) ||
    getRuntimeWorkspaceContext(context).workspaceId !== requestedWorkspaceId
  ) {
    return { ok: true, cancelled: true };
  }
  const resolvedSessionId =
    asNonEmptyString(asTrainingRecord(activateResponse)?.session_id) ?? requestedSessionId;
  const activateRecord = asTrainingRecord(activateResponse);
  const snapshot = activateRecord?.snapshot;
  const snapshotWithProjection =
    snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && activateRecord?.workspace_projection !== undefined
      ? { ...(snapshot as Record<string, unknown>), workspace_projection: activateRecord.workspace_projection }
      : snapshot;
  const snapshotMessages = Array.isArray(asTrainingRecord(snapshot)?.messages)
    ? (asTrainingRecord(snapshot)?.messages as unknown[])
    : undefined;
  const snapshotRecord = asTrainingRecord(snapshot);
  const snapshotHasUsage = Boolean(
    snapshotRecord &&
      (snapshotRecord.latest_token_usage != null || snapshotRecord.latestTokenUsage != null),
  );
  await context.setStreamingState(createEmptyTrainerStreamingState());
  // Set the session id before patching so bootstrapCache persists the restored
  // session's transcript (never the previous session's) under resolvedSessionId.
  await context.setSessionId(resolvedSessionId);
  try {
    // mergeMemorySummary maps snapshot.messages -> conversation so the restored
    // session's transcript actually replaces the visible one. When activating an
    // empty session, explicitly clear conversation so the previous thread cannot
    // leak across sessions.
    const merged = mergeMemorySummary(context.getHostState().bootstrap, snapshotWithProjection);
    await context.patchWorkbenchData({
      ...merged,
      ...(snapshotMessages && snapshotMessages.length === 0 ? { conversation: [] } : {}),
      ...(!snapshotHasUsage ? { latestTokenUsage: undefined } : {}),
    });
  } catch {
    // Fall through to a plain resync if the embedded snapshot fails to merge.
  }
  await context.workbench.show();
  await context.workbench.syncState();
  // This request just moved the UI to another conversation: what follows is
  // the new conversation's, or the webview drops it as the old one's.
  context.workbench.adoptOperationScope?.();
  await context.workbench.postMessage({
    type: 'ui/restoreView',
    payload: { sessionId: resolvedSessionId, activeView: 'coach' },
  });
  return { ok: true, data: { session_id: resolvedSessionId } };
}
