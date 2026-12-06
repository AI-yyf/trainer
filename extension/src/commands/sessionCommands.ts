import * as vscode from "vscode";
import type { CommandContext } from "../core/commandContext";
import { SidecarHttpError } from "../core/httpClient";
import { buildTrainerRuntimeStatus, rehydrateWorkbenchRuntime } from "../core/runtimeRehydration";
import { normalizeUserRelationshipMaturity } from "../../../shared/src/models";
import { asRecord, mergeCanonicalUserProfile, normalizeGlobalUserProfile } from "../../../shared/src/snapshotMapper";
import type { CommandExecutionResult } from "../core/types";
import { mergeMemorySummarySnapshot, mergePlanResultSnapshot, mergeTaskResultSnapshot } from "../core/workbenchData";
import { getRuntimeWorkspaceId } from "./workspaceContext";
import { normalizeResourceSearchMode } from "../../../shared/src/resourceSearch";
import { asNonEmptyString, asRecord as asTrainingRecord } from "./trainingRestoreGovernance";
import { extractTextPayload, extractGoals, extractCoachSettingsPayload } from "./session/contextPayload";
import { resolveProviderGuardLanguage, frozenPlanGenerationMessage, ensureCoachProviderReady, userFacingErrorText, livePlanTaskGateCommandFailure, planRevisionConflictResult } from "./session/guards";
import { resolveHostCommandLanguage } from "./hostCommandCopy";
import { sidecarStatusMessage } from "../core/sidecarStatusCopy";
import { sessionHostCopy, type SessionHostCopyKey } from "./session/sessionHostCopy";
import { sendStreamMessageCommand } from "./session/streaming";

export async function generatePlanCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  if (context.getHostState().bootstrap.plan.frozen) {
    return {
      ok: false,
      message: frozenPlanGenerationMessage(resolveProviderGuardLanguage(context)),
    };
  }

  const goals = extractGoals(payload) ?? context.getHostState().bootstrap.profile.goals;
  const responseLanguage = resolveProviderGuardLanguage(context);
  const goalText = goals.length > 0 ? goals.join('; ') : 'the current learning goal';
  return sendStreamMessageCommand(context, {
    text: `Generate a formal learning plan for ${goalText}. Use the attached library materials as evidence, ask for clarification when the goal or available time is ambiguous, and explain stages, why now, verification, and the next step.`,
    intent: 'plan',
    activeView: 'plan',
    formalPlanMutation: true,
    resourceIds: context.getHostState().bootstrap.resources.map((resource) => resource.id),
    responseLanguage,
    useAgentLoop: true,
  });
}

export async function updatePlanCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const payloadRecord = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
  if (
    payloadRecord &&
    (
      payloadRecord.evidenceAction !== undefined ||
      payloadRecord.evidenceActionScope !== undefined ||
      payloadRecord.evidenceIds !== undefined ||
      payloadRecord.evidenceFocusArea !== undefined ||
      payloadRecord.dryRun === true ||
      payloadRecord.restoreOrchestrationRunId !== undefined ||
      payloadRecord.restoreOrchestrationSteps !== undefined
    )
  ) {
    return {
      ok: false,
      message: sessionHostCopy(lang, 'governedPlanRouteUnsupported'),
    };
  }

  const instructions =
    typeof payloadRecord?.instructions === 'string'
      ? payloadRecord.instructions
      : extractTextPayload(payload) ?? '';
  const planId = context.getHostState().bootstrap.plan.id;
  const restorePlanHistoryEntryId =
    typeof payloadRecord?.restorePlanHistoryEntryId === 'string'
      ? payloadRecord.restorePlanHistoryEntryId
      : undefined;
  const restorePlanHistoryVersion =
    typeof payloadRecord?.restorePlanHistoryVersion === 'number'
      ? payloadRecord.restorePlanHistoryVersion
      : undefined;

  if (restorePlanHistoryEntryId !== undefined || restorePlanHistoryVersion !== undefined) {
    const revision = context.getHostState().bootstrap.plan.revision;
    const restorePayload: Record<string, unknown> = {
      plan_id: planId,
      workspace_id: getRuntimeWorkspaceId(context),
      instructions,
      restorePlanHistoryEntryId,
      restorePlanHistoryVersion,
    };
    restorePayload.formal_plan_mutation = true;
    if (typeof revision === 'number' && Number.isInteger(revision) && revision >= 0) {
      restorePayload.expected_revision = revision;
    }
    const restoreResult = await runPlanCommand(
      context,
      '/plan/update',
      'planTitleUpdate',
      restorePayload,
    );
    if (restoreResult.ok) {
      await context.patchWorkbenchData(
        mergePlanResultSnapshot(
          context.getHostState().bootstrap,
          restoreResult.data,
          getRuntimeWorkspaceId(context),
        ),
      );
    }
    return restoreResult;
  }

  const frozen =
    payloadRecord && 'frozen' in payloadRecord
      ? Boolean(payloadRecord.frozen)
      : true;
  const revision = context.getHostState().bootstrap.plan.revision;
  const planPayload: Record<string, unknown> = {
    plan_id: planId,
    workspace_id: getRuntimeWorkspaceId(context),
    instructions,
    freeze: frozen,
    frozen,
    // §十九: the formal UI chain opts into the server's 428 revision guard —
    // a missing expected_revision must fail loudly, never silently overwrite.
    formal_plan_mutation: true,
  };
  if (typeof revision === 'number' && Number.isInteger(revision) && revision >= 0) {
    planPayload.expected_revision = revision;
  }
  const result = await runPlanCommand(
    context,
    '/plan/update',
    'planTitleUpdate',
    planPayload,
  );
  if (result.ok) {
    await context.patchWorkbenchData(
      mergePlanResultSnapshot(
        context.getHostState().bootstrap,
        result.data,
        getRuntimeWorkspaceId(context),
      ),
    );
  }
  return result;
}

export async function createGlobalPlanCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const request = {
    session_id: context.getSessionId(),
    workspace_id: getRuntimeWorkspaceId(context),
    ...globalPlanCreateOverrides(payload),
  };
  return runGlobalPlanCommand(
    context,
    'post',
    '/plan/global',
    'planTitleCreateGlobal',
    request,
  );
}

export async function linkCurrentProjectPlanCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const projectPlanId = context.getHostState().bootstrap.plan.id.trim();
  if (!projectPlanId) {
    return {
      ok: false,
      message: sessionHostCopy(lang, 'createProjectPlanBeforeLinking'),
    };
  }

  return runGlobalPlanCommand(
    context,
    'put',
    '/plan/global/projects',
    'planTitleLinkProject',
    {
      session_id: context.getSessionId(),
      workspace_id: getRuntimeWorkspaceId(context),
      project_plan_id: projectPlanId,
    },
  );
}

export async function specifyTaskCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('turn a natural-language goal into a task spec'))) {
    return { ok: false, message: sessionHostCopy(lang, 'trustRequiredSpecifyTask') };
  }

  const providerGuard = await ensureCoachProviderReady(context, 'specify training tasks');
  if (providerGuard) {
    return providerGuard;
  }

  const naturalLanguageGoal =
    extractTextPayload(payload) ??
    (await vscode.window.showInputBox({
      title: sessionHostCopy(lang, 'inputTitleSpecifyTask'),
      prompt: sessionHostCopy(lang, 'inputPromptSpecifyTask'),
      ignoreFocusOut: true,
    }));

  if (!naturalLanguageGoal) {
    return { ok: false, message: sessionHostCopy(lang, 'noNaturalLanguageGoal') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'sidecarUnavailable') };
  }

  let response: unknown;
  try {
    response = await context.sidecarClient.postJson<unknown>(status.port, '/task/specify', {
      session_id: context.getSessionId(),
      workspace_id: getRuntimeWorkspaceId(context),
      natural_language_goal: naturalLanguageGoal,
    });
  } catch (error) {
    const gateFailure = livePlanTaskGateCommandFailure(error);
    if (gateFailure) {
      return gateFailure;
    }
    const revisionConflict = planRevisionConflictResult(error);
    if (revisionConflict) {
      return revisionConflict;
    }
    return { ok: false, message: userFacingErrorText(error) };
  }

  await context.patchWorkbenchData(
    mergeTaskResultSnapshot(
      context.getHostState().bootstrap,
      response,
      getRuntimeWorkspaceId(context),
    ),
  );
  return {
    ok: true,
    message: sessionHostCopy(lang, 'taskSpecCreated'),
    data: response,
  };
}

export async function nextTaskCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('request the next Trainer task'))) {
    return { ok: false, message: sessionHostCopy(lang, 'trustRequiredNextTask') };
  }

  const providerGuard = await ensureCoachProviderReady(context, 'generate the next training task');
  if (providerGuard) {
    return providerGuard;
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'sidecarUnavailable') };
  }

  const focusArea =
    extractTextPayload(payload) ?? context.getHostState().bootstrap.profile.focusAreas[0];
  let response: unknown;
  try {
    response = await context.sidecarClient.postJson<unknown>(status.port, '/task/next', {
      session_id: context.getSessionId(),
      workspace_id: getRuntimeWorkspaceId(context),
      focus_area: focusArea,
    });
  } catch (error) {
    const gateFailure = livePlanTaskGateCommandFailure(error);
    if (gateFailure) {
      return gateFailure;
    }
    return { ok: false, message: userFacingErrorText(error) };
  }

  await context.patchWorkbenchData(
    mergeTaskResultSnapshot(
      context.getHostState().bootstrap,
      response,
      getRuntimeWorkspaceId(context),
    ),
  );
  return {
    ok: true,
    message: sessionHostCopy(lang, 'nextTaskGenerated'),
    data: response,
  };
}

export async function saveCoachSettingsCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('save Trainer coach settings'))) {
    return { ok: false, message: sessionHostCopy(lang, 'trustRequiredSaveCoachSettings') };
  }

  const settings = extractCoachSettingsPayload(payload);
  const resourceSearchMode = settings?.resourceSearchMode
    ? normalizeResourceSearchMode(settings.resourceSearchMode)
    : undefined;

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'sidecarUnavailable') };
  }

  const userProfileUpdates: Record<string, unknown> = {
    ...(settings?.teachingStyle ? { teachingStyle: settings.teachingStyle } : {}),
    ...(settings?.answerMode ? { answerPolicy: settings.answerMode } : {}),
    ...(settings?.responseLanguage ? { responseLanguage: settings.responseLanguage } : {}),
    ...(settings?.coachDefaults?.customSkills !== undefined
      ? { customSkills: settings.coachDefaults.customSkills }
      : {}),
  };

  let userProfileResponse: Record<string, unknown> | undefined;
  if (Object.keys(userProfileUpdates).length > 0 && typeof context.sidecarClient.putJson === 'function') {
    try {
      const savedProfilePayload = await context.sidecarClient.putJson<unknown>(
        status.port,
        '/user/profile',
        userProfileUpdates,
      );
      userProfileResponse = asRecord(savedProfilePayload);
    } catch (error) {
      if (error instanceof SidecarHttpError && error.statusCode === 404) {
        context.outputChannel.appendLine(
          `[user] /user/profile unavailable on legacy sidecar; continuing with /memory/settings (${error.message})`,
        );
      } else {
        const message =
          error instanceof Error ? error.message : sessionHostCopy(lang, 'coachProfileUpdateFailed');
        context.outputChannel.appendLine(
          `[user] failed updating /user/profile from settings/saveCoach: ${message}`,
        );
        return { ok: false, message };
      }
    }
  }

  const response = await context.sidecarClient.postJson<unknown>(status.port, '/memory/settings', {
    session_id: context.getSessionId(),
    workspace_id: getRuntimeWorkspaceId(context),
    response_language: settings?.responseLanguage,
    answer_mode: settings?.answerMode,
    resource_search_mode: resourceSearchMode,
    teaching_style: settings?.teachingStyle,
    coach_defaults: settings?.coachDefaults,
    follow_current_file: settings?.followCurrentFile,
    context_detail: settings?.contextDetail,
    include_current_file: settings?.includeCurrentFile,
    include_selection: settings?.includeSelection,
    include_diagnostics: settings?.includeDiagnostics,
    include_related_files: settings?.includeRelatedFiles,
  });

  const mergedPatch = mergeMemorySummarySnapshot(
    context.getHostState().bootstrap,
    response,
    getRuntimeWorkspaceId(context),
  );
  const savedGlobalProfile = normalizeGlobalUserProfile(
    userProfileResponse?.profile ?? userProfileResponse,
  );
  const savedMaturity = normalizeUserRelationshipMaturity(
    userProfileResponse?.userRelationshipMaturity ??
      userProfileResponse?.user_relationship_maturity,
  );
  if (savedGlobalProfile || savedMaturity) {
    const baseMemory = mergedPatch.memory ?? context.getHostState().bootstrap.memory;
    const baseProfile = mergedPatch.profile ?? context.getHostState().bootstrap.profile;
    mergedPatch.profile = mergeCanonicalUserProfile({
      snapshotProfile: baseProfile,
      globalUserProfile: savedGlobalProfile ?? baseMemory.globalUserProfile,
      projectOverride: baseMemory.projectProfileOverride,
      memoryWorkspace: baseMemory.workspace,
      fallback: baseProfile,
    });
    if (savedGlobalProfile) {
      mergedPatch.globalUserProfile = savedGlobalProfile;
    }
    if (savedMaturity) {
      mergedPatch.userRelationshipMaturity = savedMaturity;
    }
    mergedPatch.memory = {
      ...baseMemory,
      ...(savedGlobalProfile ? { globalUserProfile: savedGlobalProfile } : {}),
      ...(savedMaturity ? { userRelationshipMaturity: savedMaturity } : {}),
    };
  }

  await context.patchWorkbenchData(mergedPatch);
  await context.workbench.syncState();

  return {
    ok: true,
    data: response,
  };
}

async function runPlanCommand(
  context: CommandContext,
  path: string,
  titleKey: SessionHostCopyKey,
  requestBody?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('work with learning plans'))) {
    return { ok: false, message: sessionHostCopy(lang, 'trustRequiredPlanOperations') };
  }

  const providerGuard = await ensureCoachProviderReady(context, 'work with learning plans');
  if (providerGuard) {
    return providerGuard;
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'sidecarUnavailable') };
  }

  try {
    const response = await context.sidecarClient.postJson<unknown>(
      status.port,
      path,
      requestBody,
    );

    await context.workbench.syncState();
    return {
      ok: true,
      message: sessionHostCopy(lang, 'planRequestSent', {
        title: sessionHostCopy(lang, titleKey),
      }),
      data: response,
    };
  } catch (error) {
    const gateFailure = livePlanTaskGateCommandFailure(error);
    if (gateFailure) {
      return gateFailure;
    }
    // A losing window must see the localized conflict marker, not a bare
    // HTTP 409: the webview turns it into "re-read and re-apply" copy.
    const revisionConflict = planRevisionConflictResult(error);
    if (revisionConflict) {
      return revisionConflict;
    }
    return { ok: false, message: userFacingErrorText(error) };
  }
}

async function runGlobalPlanCommand(
  context: CommandContext,
  method: 'post' | 'put',
  path: string,
  titleKey: SessionHostCopyKey,
  requestBody: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('manage global learning plans'))) {
    return { ok: false, message: sessionHostCopy(lang, 'trustRequiredGlobalPlanOperations') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? sessionHostCopy(lang, 'sidecarUnavailable') };
  }

  const response =
    method === 'put'
      ? await context.sidecarClient.putJson<unknown>(status.port, path, requestBody)
      : await context.sidecarClient.postJson<unknown>(status.port, path, requestBody);
  await context.patchWorkbenchData(
    mergePlanResultSnapshot(
      context.getHostState().bootstrap,
      response,
      getRuntimeWorkspaceId(context),
    ),
  );
  await context.workbench.syncState();

  return {
    ok: true,
    message: sessionHostCopy(lang, 'planRequestSent', {
      title: sessionHostCopy(lang, titleKey),
    }),
    data: response,
  };
}

function globalPlanCreateOverrides(payload: unknown): Record<string, string | string[]> {
  const record = asTrainingRecord(payload);
  if (!record) {
    return {};
  }

  const title = asNonEmptyString(record.title);
  const summary = asNonEmptyString(record.summary);
  const goals = Array.isArray(record.goals)
    ? record.goals.filter(
        (goal): goal is string => typeof goal === 'string' && goal.trim().length > 0,
      )
    : undefined;

  return {
    ...(title ? { title } : {}),
    ...(summary ? { summary } : {}),
    ...(goals && goals.length > 0 ? { goals } : {}),
  };
}

export async function restartSidecarCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('start the Trainer sidecar'))) {
    return { ok: false, message: sessionHostCopy(lang, 'trustRequiredStartSidecar') };
  }

  const status = await context.sidecarManager.restart();
  await rehydrateWorkbenchRuntime(context, {
    ensureSidecar: false,
    syncWorkbench: true,
  });
  const runtimeStatus = buildTrainerRuntimeStatus(context, status);
  await context.workbench.postMessage({
    type: 'operation/status',
    payload: runtimeStatus,
  });
  return {
    ok: status.lifecycle === 'ready',
    message: runtimeStatus.message,
    data: status,
  };
}

export async function stopSidecarCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  await context.sidecarManager.stop();
  await context.workbench.syncState();
  return {
    ok: true,
    message: sessionHostCopy(lang, 'sidecarStopped'),
  };
}

export { invalidateActiveTrainerStreams } from "./session/guards";

export { isLibraryMutatingActivity, noteResourceOrganizationToolResult } from "./session/organizationHooks";

export { resumeLatestCoachCheckpointCommand, replayLatestCoachCheckpointCommand, resumeProjectLaneCommand, restartSessionCommand, listCoachSessionsCommand, activateCoachSessionCommand, renameSessionCommand, deleteSessionCommand } from "./session/checkpointsAndSessions";


export { sendMessageCommand, sendStreamMessageCommand, steerStreamMessageCommand, cancelStreamMessageCommand } from "./session/streaming";
export { exportChatCommand } from "./session/exportChatCommand";
