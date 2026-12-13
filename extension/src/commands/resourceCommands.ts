import type { ResourceVersionCheckResult } from "../../../shared/src/models";
import { mapResearchBriefAsset, upsertResearchBrief } from "../../../shared/src/researchBrief";
import type { CommandContext } from "../core/commandContext";
import type { CommandExecutionResult } from "../core/types";
import { mergeMemorySummarySnapshot, mergeResourceRecords } from "../core/workbenchData";
import { getRuntimeWorkspaceId, withWorkspaceQuery } from "./workspaceContext";
import { isComposerLanguage } from "../../../shared/src/types";
import { hostCommandCopy } from "./hostCommandCopy";
import { sidecarStatusMessage } from "../core/sidecarStatusCopy";
import { v1Post } from "../core/v1Contract";
import { resourceMutationAdmissionBlock, resourceResponseLanguage, RESOURCE_CAPTURE_TIMEOUT_MS, RESOURCE_INDEX_TIMEOUT_MS, libraryFailure, errorSidecarDetail, refreshResourceLearningState, buildResourceIndexMessage, asRecord, asString, asStringArray } from "./resources/shared";
import { isResourceCapturePayloadRecord } from "./resources/importAndExport";

export async function checkResourceVersionsCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resourceResponseLanguage(context);
  const request = isResourceCapturePayloadRecord(payload);
  const workspaceId = getRuntimeWorkspaceId(context);
  const sessionId = context.getSessionId();
  if (request.workspace_id !== workspaceId) {
    return { ok: false, message: hostCommandCopy(lang, 'projectChangedCheckSourcesAgain') };
  }
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  if (workspaceId !== getRuntimeWorkspaceId(context) || sessionId !== context.getSessionId()) {
    return { ok: false, message: hostCommandCopy(lang, 'projectChangedCheckSourcesAgain') };
  }
  const results = await context.sidecarClient.postJson<ResourceVersionCheckResult[]>(
    status.port, '/resources/check-versions',
    { workspace_id: workspaceId, session_id: sessionId, sources: request.sources },
    { timeoutMs: RESOURCE_CAPTURE_TIMEOUT_MS },
  );
  return { ok: true, data: results };
}

export async function linkResourceToLearningCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) return admissionBlock;
  const lang = resourceResponseLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('link library sources to learning'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredLinkSources') };
  }
  const request = isResourceCapturePayloadRecord(payload);
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  if (request.workspace_id && request.workspace_id !== getRuntimeWorkspaceId(context)) {
    return { ok: false, message: hostCommandCopy(lang, 'projectChangedConfirmLink') };
  }
  try {
    const linked = await context.sidecarClient.postJson(
      status.port,
      '/resources/link-learning',
      { ...request, session_id: context.getSessionId(), workspace_id: getRuntimeWorkspaceId(context) },
    );
    try {
      await refreshResourceLearningState(context, status.port);
    } catch {
      context.outputChannel.appendLine('[resources] Could not refresh the learning snapshot after linking.');
    }
    return { ok: true, data: linked };
  } catch (error) {
    return { ok: false, message: errorSidecarDetail(error) ?? hostCommandCopy(lang, 'resourceLinkSaveFailed') };
  }
}

/**
 * P2 (Trainer 2.0): turn one finished library/analysis reply into a Research
 * Brief library asset. The server drafts, validates and pins the citations —
 * the host only forwards the learner's goal, the reply text and the attached
 * resource ids, and never invents brief content itself.
 */
export async function saveResearchBriefCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resourceResponseLanguage(context);
  const request = isResourceCapturePayloadRecord(payload);
  const researchGoal = asString(request.researchGoal ?? request.research_goal)?.trim() ?? '';
  const reply = asString(request.reply)?.trim() ?? '';
  if (!researchGoal || !reply) {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'briefMissingGoalOrReply'),
    };
  }
  const workspaceId = getRuntimeWorkspaceId(context);
  const sessionId = context.getSessionId();
  const generation = context.getHostState().bootstrap.runtimeDataGeneration;
  const currentScope = () => getRuntimeWorkspaceId(context) === workspaceId &&
    context.getSessionId() === sessionId && context.getHostState().bootstrap.runtimeDataGeneration === generation;
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }
  const resourceIds = Array.isArray(request.resourceIds)
    ? request.resourceIds
        .map((item) => asString(item)?.trim() ?? '')
        .filter(Boolean)
        .slice(0, 4)
    : [];
  try {
    const provider = context.providerStore.getConfig();
    const apiKey = await context.providerStore.getApiKey();
    if (!currentScope()) return { ok: false, message: hostCommandCopy(lang, 'workspaceChangedBeforeBrief') };
    const result = await context.sidecarClient.postJson(
      status.port,
      '/resource/research-brief/draft',
      {
        researchGoal: researchGoal.slice(0, 300),
        reply: reply.slice(0, 12000),
        resourceIds,
        responseLanguage: lang,
        contextId: workspaceId,
        provider,
        api_key: apiKey,
        save: true,
        __trainerResourceOperationId: request.__trainerResourceOperationId,
      },
    );
    const payload = asRecord(result);
    const brief = mapResearchBriefAsset(payload?.asset);
    if (payload?.saved !== true || !brief) return { ok: false, message: hostCommandCopy(lang, 'briefNotReturned') };
    if (currentScope()) {
      const memory = context.getHostState().bootstrap.memory;
      await context.patchWorkbenchData({ memory: { ...memory, researchBriefs: upsertResearchBrief(memory.researchBriefs, brief) } });
    }
    return { ok: true, data: result };
  } catch (error) {
    return {
      ok: false,
      message: errorSidecarDetail(error) ?? hostCommandCopy(lang, 'briefPrepareFailed'),
    };
  }
}

/** Internal bridge: rename/retag/regroup one resource from the reader. */
export async function organizeResourceCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }

  const language = resourceResponseLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('organize the resource library'))) {
    return { ok: false, message: hostCommandCopy(language, 'trustRequiredOrganize') };
  }

  const request = isResourceCapturePayloadRecord(payload);
  const resourceId = asString(request.resource_id ?? request.resourceId)?.trim();
  const action = asString(request.action)?.trim();
  if (!resourceId || !action || !['rename', 'set_tags', 'set_group'].includes(action)) {
    return libraryFailure('organizeInvalid', language);
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return libraryFailure('serviceUnavailable', language);
  }

  const tags = asStringArray(request.tags)?.map((tag) => tag.trim()).filter(Boolean);
  try {
    const organized = await v1Post<unknown>(context.sidecarClient, status.port, '/v1/library/resources/organize', {
      session_id: context.getSessionId(),
      workspace_id: getRuntimeWorkspaceId(context) || asString(request.workspace_id)?.trim() || undefined,
      resource_id: resourceId,
      action,
      ...(action === 'rename' && asString(request.title)?.trim() ? { title: asString(request.title)?.trim() } : {}),
      ...(action === 'set_tags' && tags ? { tags } : {}),
      ...(action === 'set_group' ? { group: asString(request.group)?.trim() ?? '' } : {}),
    });
    await context.patchWorkbenchData(
      mergeResourceRecords(context.getHostState().bootstrap, [organized]),
    );
    return { ok: true, message: '', data: organized };
  } catch (error) {
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (statusCode === 404) {
      return libraryFailure('organizeNotFound', language);
    }
    if (statusCode === 409) {
      return libraryFailure('organizeBlocked', language);
    }
    if (statusCode === 422) {
      return libraryFailure('organizeInvalid', language);
    }
    return libraryFailure('serviceUnavailable', language);
  }
}

export async function indexResourcesCommand(  context: CommandContext,
): Promise<CommandExecutionResult> {
  const admissionBlock = resourceMutationAdmissionBlock(context);
  if (admissionBlock) {
    return admissionBlock;
  }
  const lang = resourceResponseLanguage(context);

  if (!(await context.trustGuard.ensureTrusted('index training resources'))) {
    return { ok: false, message: hostCommandCopy(lang, 'trustRequiredIndex') };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const resources = context.getHostState().bootstrap.resources;
  const indexed: unknown[] = [];
  let failedCount = 0;
  for (const resource of resources) {
    if (resource.status === 'ready' && resource.freshness !== 'stale') {
      continue;
    }
    try {
      const response = await context.sidecarClient.postJson<unknown>(status.port, '/resource/index', {
        session_id: context.getSessionId(),
        workspace_id: getRuntimeWorkspaceId(context),
        resource_id: resource.id,
        enable_network: resource.kind === 'url',
      }, { timeoutMs: RESOURCE_INDEX_TIMEOUT_MS });
      indexed.push(response);
    } catch {
      failedCount += 1;
    }
  }

  if (indexed.length > 0) {
    await context.patchWorkbenchData(
      mergeResourceRecords(context.getHostState().bootstrap, indexed),
    );
  }

  let summaryRefreshed = true;
  try {
    const summary = await context.sidecarClient.getJson<unknown>(
      status.port,
      withWorkspaceQuery('/memory/summary', context),
    );
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(
        context.getHostState().bootstrap,
        summary,
        getRuntimeWorkspaceId(context),
      ),
    );
  } catch {
    summaryRefreshed = false;
  }

  return {
    ok: failedCount === 0 && summaryRefreshed,
    message: buildResourceIndexMessage({
      indexedCount: indexed.length,
      failedCount,
      summaryRefreshed,
      language: resourceResponseLanguage(context),
    }),
    data: indexed,
  };
}

/**
 * Host confirm for organize_resources: arms one-shot stamp then sends an organize turn.
 * Fail-closed when no pending proposal exists (webview cannot self-attest).
 */
export async function confirmResourceOrganizationCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const {
    armResourceOrganizationConfirm,
    markResourceOrganizationConfirmInFlight,
  } = await import('./session/organizationHooks');
  const { sendStreamMessageCommand } = await import('./sessionCommands');
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const responseLanguage = isComposerLanguage(record.responseLanguage)
    ? record.responseLanguage
    : undefined;
  const lang = resourceResponseLanguage(context, responseLanguage);
  if (!armResourceOrganizationConfirm(context)) {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'resourceOrganizeProposalMissing'),
    };
  }
  const confirmText = hostCommandCopy(lang, 'confirmOrganizePrompt');
  markResourceOrganizationConfirmInFlight(context, true);
  try {
    return await sendStreamMessageCommand(context, {
      text: confirmText,
      stream: true,
      intent: 'coach',
      activeView: 'resources',
      resourceComposerIntent: { mode: 'organize' },
      responseLanguage,
      includeCurrentFile: false,
      includeDiagnostics: false,
      contextDetail: 'focused',
    });
  } finally {
    markResourceOrganizationConfirmInFlight(context, false);
  }
}

/** Cancel/absent confirmation — clear host + server pending; stamp must fail-closed. */
export async function cancelResourceOrganizationCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const {
    cancelResourceOrganizationConfirm,
    isResourceOrganizationConfirmInFlight,
  } = await import('./session/organizationHooks');
  const { cancelStreamMessageCommand } = await import('./sessionCommands');
  const abortConfirmTurn = isResourceOrganizationConfirmInFlight(context);
  cancelResourceOrganizationConfirm(context);
  await context.workbench.postMessage({
    type: 'resourceOrganization/pending',
    payload: { pending: false },
  });
  // Clear server pending before stream abort so an in-flight stamped organize
  // cannot consume pending after the learner cancelled.
  try {
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle === 'ready' && status.port) {
      await v1Post(
        context.sidecarClient,
        status.port,
        '/v1/library/organization/cancel',
        {
          session_id: context.getSessionId(),
          workspace_id: getRuntimeWorkspaceId(context),
        },
        { timeoutMs: 5000 },
      );
    }
  } catch {
    // Host pending already cleared. Server clear is best-effort; stamp stays fail-closed
    // without host arm, and without server pending once cancel reaches the sidecar.
  }
  if (abortConfirmTurn) {
    try {
      await cancelStreamMessageCommand(context);
    } catch {
      // Local + server pending already cleared; stream abort is best-effort.
    }
  }
  return { ok: true };
}

export { uploadResourceCommand, captureResourceCommand, exportResourceCommand, markdownOnlyMigrationCommand } from "./resources/importAndExport";

export { openResourceCommand, deleteResourceCommand, restoreResourceCommand, refreshResourceTrashCommand, searchResourcesCommand } from "./resources/trashAndSearch";

export { restoreSandboxPathCommand, chooseManagedDataFolderCommand, resetManagedDataFolderCommand, moveManagedDataUnderRootCommand, chooseSandboxRootCommand, resetSandboxRootCommand, createSandboxDirectoryCommand, createSandboxFileCommand, renameSandboxPathCommand, deleteSandboxPathCommand, deleteSandboxPathsCommand, refreshSandboxCommand, revealSandboxPathCommand } from "./resources/sandboxAndRoots";
