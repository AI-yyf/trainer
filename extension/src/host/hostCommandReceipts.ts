/**
 * Command-result receipts: what the host owes the webview after a command.
 *
 * Three separate questions, answered here so the surface controllers only
 * decide *when* to send, never *what* a result means:
 *
 * 1. Which commands stay silent on success (`SILENT_SUCCESS_COMMAND_IDS`) —
 *    chat-stream and read-only background sync report through state updates
 *    rather than a generic "Action completed." banner.
 * 2. What an `operation/status` frame says for a given command result
 *    (`operationStatusFromCommandResult`), including the capture receipt, the
 *    resource-version rows and the resource-operation correlation id.
 * 3. Whether a result still owes the webview a dedicated settlement frame —
 *    `training/persistenceAck` (`trainingPersistenceRequest`) or
 *    `training/resourceHandoff` (`resourceTrainingHandoffResult`). Both are
 *    receipts rather than state: a pending learner promise waits on them.
 * 4. What a command rejected before execution owes its originating UI
 *    (`outdatedScopeRejectionFrames`) — a rejection is still an outcome, and a
 *    promise that never settles is worse than an honest error.
 */

import type { TrainerOperationMessage, TrainerResourceOperationKind } from '../../../shared/src/protocol';
import type { WebviewOperationIdentity } from '../../../shared/src/webviewSync';

import { COMMAND_IDS } from '../core/constants';
import type { CommandExecutionResult, HostMessage, ResourceTrainingHandoffResult } from '../core/types';
import { toOperationStatus } from '../core/workbenchData';

const RESOURCE_OPERATION_REQUEST_ID_KEY = '__trainerResourceOperationId';
const RESOURCE_SEARCH_REQUEST_ID_KEY = 'requestId';
const RESOURCE_TRAINING_HANDOFF_REQUEST_ID_KEY = '__trainerResourceTrainingHandoffId';
const TRAINING_PERSISTENCE_REQUEST_ID_KEY = '__trainerTrainingPersistenceId';

// Chat-stream & read-only background sync commands report via state updates
// rather than surfacing a generic "Action completed." banner into the workbench.
export const SILENT_SUCCESS_COMMAND_IDS = new Set<string>([
  COMMAND_IDS.sendMessage,
  COMMAND_IDS.sendStreamMessage,
  COMMAND_IDS.cancelStreamMessage,
  COMMAND_IDS.resumeLatestCoachCheckpoint,
  COMMAND_IDS.replayLatestCoachCheckpoint,
  COMMAND_IDS.goalControl,
  COMMAND_IDS.renameSession,
  COMMAND_IDS.deleteSession,
  COMMAND_IDS.openWorkbench,
  COMMAND_IDS.openViewInEditor,
  COMMAND_IDS.listCoachSessions,
  COMMAND_IDS.activateCoachSession,
  COMMAND_IDS.refreshTelemetryStatus,
  COMMAND_IDS.refreshMemory,
  COMMAND_IDS.refreshLocalUsage,
  COMMAND_IDS.refreshProviderProfiles,
  COMMAND_IDS.refreshWorkspaceAuthority,
  COMMAND_IDS.refreshSandbox,
  COMMAND_IDS.refreshResourceTrash,
  COMMAND_IDS.userIdentityRefresh,
  COMMAND_IDS.evidenceRefreshQueue,
  COMMAND_IDS.libraryFoldersList,
  COMMAND_IDS.projectStructure,
  COMMAND_IDS.remoteCompanionState,
  COMMAND_IDS.trainingCardLibrary,
  COMMAND_IDS.saveCoachSettings,
]);

const TRAINING_PERSISTENCE_COMMAND_IDS = new Set<string>([
  COMMAND_IDS.trainingCardLibrary,
  COMMAND_IDS.evaluateCurrentFile,
  COMMAND_IDS.trainingGenerateCard,
  COMMAND_IDS.trainingFlashcardAnswer,
  COMMAND_IDS.trainingPracticeReturn,
  COMMAND_IDS.trainingReflect,
  COMMAND_IDS.trainingReturn,
  COMMAND_IDS.evidenceEnqueue,
  COMMAND_IDS.trainingCardStatusTransition,
]);

function resourceOperationMeta(
  commandId: string,
  payload: unknown,
): TrainerOperationMessage['resourceOperation'] {
  const kind: TrainerResourceOperationKind | undefined =
    commandId === COMMAND_IDS.uploadResource
      ? 'upload'
      : commandId === COMMAND_IDS.saveResearchBrief
      ? 'save-research-brief'
      : commandId === COMMAND_IDS.captureResource
      ? 'capture'
      : commandId === COMMAND_IDS.linkResourceToLearning
      ? 'link-learning'
      : commandId === COMMAND_IDS.checkResourceVersions
      ? 'check-versions'
      : commandId === COMMAND_IDS.organizeResource
      ? 'organize'
      : commandId === COMMAND_IDS.exportResource
      ? 'export'
      : commandId === COMMAND_IDS.deleteResource
      ? 'delete'
      : commandId === COMMAND_IDS.restoreResource
        ? 'restore'
        : commandId === COMMAND_IDS.indexResources
          ? 'index'
          : commandId === COMMAND_IDS.searchResources
            ? 'search'
            : undefined;
  if (!kind || !payload || typeof payload !== 'object') {
    return undefined;
  }
  const payloadRecord = payload as Record<string, unknown>;
  const requestId =
    kind === 'search'
      ? payloadRecord[RESOURCE_SEARCH_REQUEST_ID_KEY] ??
        payloadRecord[RESOURCE_OPERATION_REQUEST_ID_KEY]
      : payloadRecord[RESOURCE_OPERATION_REQUEST_ID_KEY];
  const normalizedRequestId = typeof requestId === 'string' ? requestId.trim() : '';
  return /^[a-z0-9-]{1,96}$/i.test(normalizedRequestId)
    ? { kind, requestId: normalizedRequestId }
    : undefined;
}

export function operationStatusFromCommandResult(
  commandId: string,
  payload: unknown,
  result: CommandExecutionResult,
) {
  const resourceOperation = resourceOperationMeta(commandId, payload);
  const message = result.message ?? '';
  const code = result.code ?? (result.message === undefined && result.ok ? 'operation_completed' : undefined);
  return toOperationStatus(
    result.ok,
    message,
    result.providerTest,
    captureReceipt(commandId, result.data),
    resourceVersionResults(commandId, result.data),
    {
      ...(code ? { code } : {}),
      ...(result.curated ? { curated: true } : {}),
      ...(result.currentRevision !== undefined ? { currentRevision: result.currentRevision } : {}),
      ...(result.gateKind ? { gateKind: result.gateKind } : {}),
      ...(resourceOperation ? { resourceOperation } : {}),
    },
  );
}

export function shouldDeliverOperationStatus(
  commandId: string,
  result: { ok?: boolean; cancelled?: boolean },
): boolean {
  if (result.cancelled || commandId === COMMAND_IDS.primeProviderModels) {
    return false;
  }
  // Successful chat-stream commands stay silent (the stream is the feedback);
  // failures still surface so the learner sees what went wrong.
  if (result.ok && SILENT_SUCCESS_COMMAND_IDS.has(commandId)) {
    return false;
  }
  return true;
}

function readNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function captureReceipt(commandId: string, data: unknown) {
  if (commandId !== COMMAND_IDS.captureResource || !data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  const resourceId = readNonEmptyString(record.resource_id);
  if (!resourceId) return undefined;
  const warnings: unknown[] = Array.isArray(record.warnings) ? record.warnings : [];
  const binding = warnings.find((warning): warning is string => typeof warning === 'string' && warning.startsWith('focus_binding:'));
  const versionId = readNonEmptyString(record.version_id);
  const contentHash = readNonEmptyString(record.content_hash);
  return { resourceId, title: readNonEmptyString(record.name) ?? readNonEmptyString(record.title), deduped: record.deduped === true,
    focusBinding: binding?.slice('focus_binding:'.length),
    ...(versionId ? { versionId } : {}), ...(contentHash ? { contentHash } : {}) };
}

function resourceVersionResults(commandId: string, data: unknown) {
  return commandId === COMMAND_IDS.checkResourceVersions && Array.isArray(data)
    ? data as import('../../../shared/src/models').ResourceVersionCheckResult[]
    : undefined;
}

export function browserCaptureInstallResult(
  commandId: string,
  result: { ok: boolean; cancelled?: boolean; data?: unknown; message?: string },
): {
  ok: boolean;
  zipPath?: string;
  zipFileName?: string;
  targetDir?: string;
  version?: string;
  revealed?: boolean;
  openedBrowser?: string;
  extensionsUrl?: string;
  handshakeSeeded?: boolean;
  message?: string;
} | undefined {
  if (
    commandId !== COMMAND_IDS.browserCaptureInstall &&
    commandId !== COMMAND_IDS.browserCaptureInstallForBrowser
  ) {
    return undefined;
  }
  const installData = (result.data ?? {}) as {
    zipPath?: string;
    zipFileName?: string;
    targetDir?: string;
    version?: string;
    revealed?: boolean;
    openedBrowser?: string;
    extensionsUrl?: string;
    handshakeSeeded?: boolean;
  };
  return {
    ok: result.ok && !result.cancelled,
    ...(installData.zipPath ? { zipPath: installData.zipPath } : {}),
    ...(installData.zipFileName ? { zipFileName: installData.zipFileName } : {}),
    ...(installData.targetDir ? { targetDir: installData.targetDir } : {}),
    ...(installData.version ? { version: installData.version } : {}),
    ...(typeof installData.revealed === 'boolean' ? { revealed: installData.revealed } : {}),
    ...(installData.openedBrowser ? { openedBrowser: installData.openedBrowser } : {}),
    ...(installData.extensionsUrl ? { extensionsUrl: installData.extensionsUrl } : {}),
    ...(typeof installData.handshakeSeeded === 'boolean'
      ? { handshakeSeeded: installData.handshakeSeeded }
      : {}),
    ...(result.message ? { message: result.message } : {}),
  };
}

export function trainingPersistenceRequest(
  commandId: string,
  payload: unknown,
): { requestId: string; commandId: string } | undefined {
  if (!TRAINING_PERSISTENCE_COMMAND_IDS.has(commandId) || !payload || typeof payload !== 'object') {
    return undefined;
  }
  const requestId = readNonEmptyString(
    (payload as Record<string, unknown>)[TRAINING_PERSISTENCE_REQUEST_ID_KEY],
  );
  if (!requestId || !/^[a-z0-9-]{1,96}$/i.test(requestId)) {
    return undefined;
  }
  return { requestId, commandId };
}

function resourceTrainingHandoffRequest(
  payload: unknown,
): { requestId: string; resourceId: string } | undefined {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return undefined;
  }
  const record = payload as Record<string, unknown>;
  const requestId = readNonEmptyString(record[RESOURCE_TRAINING_HANDOFF_REQUEST_ID_KEY]);
  const resourceId = readNonEmptyString(record.resourceId ?? record.resource_id);
  if (!requestId || !resourceId || !/^[a-z0-9-]{1,96}$/i.test(requestId)) {
    return undefined;
  }
  return { requestId, resourceId };
}

export function resourceTrainingHandoffResult(
  commandId: string,
  payload: unknown,
  result: { ok: boolean; data?: unknown; message?: string },
): ResourceTrainingHandoffResult | undefined {
  if (commandId !== COMMAND_IDS.trainingGenerateCard) {
    return undefined;
  }
  const request = resourceTrainingHandoffRequest(payload);
  if (!request) {
    return undefined;
  }
  const data =
    result.data && typeof result.data === 'object' && !Array.isArray(result.data)
      ? (result.data as Record<string, unknown>)
      : undefined;
  const generatedCardId = readNonEmptyString(data?.generatedCardId);
  const selectedCardId = readNonEmptyString(data?.selectedCardId);
  const generationSucceeded = data?.success === true;
  const outcome = !result.ok
    ? 'failed'
    : generationSucceeded && generatedCardId && selectedCardId === generatedCardId
      ? 'ready'
      : generationSucceeded && generatedCardId && !selectedCardId
        ? 'ready'
        : generationSucceeded && selectedCardId
        ? 'not-current'
        : 'blocked';
  const rawReason = [readNonEmptyString(result.message), readNonEmptyString(data?.reason)]
    .filter((value): value is string => Boolean(value))
    .join(' ')
    .toLowerCase();
  const reason = rawReason.includes('resource') && /(not found|missing|deleted)/.test(rawReason)
    ? 'resource_missing'
    : /(provider|api key|connection|sidecar|service unavailable|\b503\b)/.test(rawReason)
      ? 'connection'
      : /(index|fresh|trust|source|generated_card_blocked|\b409\b|conflict)/.test(rawReason)
        ? 'resource_needs_refresh'
        : outcome === 'ready' || outcome === 'not-current'
          ? undefined
          : 'unavailable';
  return {
    ...request,
    outcome,
    ...(reason ? { reason } : {}),
    generatedCardId,
    selectedCardId,
  };
}

/**
 * What a command rejected before execution owes the UI that issued it, in
 * delivery order (the terminal `operation/lifecycle` frame is posted by the
 * caller before these).
 *
 * Every frame keeps the request's own identity, so a newer session cannot
 * mistake this rejection for one of its own operation outcomes. A library
 * folders operation still gets its settlement frame: without it the pending
 * promise in the webview waits out its timeout for work that never ran.
 */
export function outdatedScopeRejectionFrames(
  identity: WebviewOperationIdentity,
  command: { commandId: string; payload?: unknown } | undefined,
): HostMessage[] {
  const frames: HostMessage[] = [];
  if (
    command?.commandId.startsWith('trainer.library.folders.') &&
    command.payload &&
    typeof command.payload === 'object' &&
    typeof (command.payload as Record<string, unknown>).operationId === 'string'
  ) {
    const operationId = String((command.payload as Record<string, unknown>).operationId).trim();
    if (operationId) {
      frames.push({ type: 'library/folders', payload: { operationId, ok: false, message: '' } });
    }
  }
  frames.push({
    type: 'operation/status',
    operation: identity,
    scope: { ...identity, messageId: '' },
    payload: { tone: 'error', code: 'operation_scope_changed', message: '' },
  });
  return frames;
}
