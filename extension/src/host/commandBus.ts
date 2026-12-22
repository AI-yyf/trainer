/**
 * Unified command bus for VS Code workbench surfaces (Sidebar + Editor Panel).
 * Enforces identical operation-scope validation, lifecycle transitions,
 * scope-moved settlement receipts, and failure recovery on every surface.
 */

import type { CompanionInstallState } from '../../../shared/src/companionInstallState';
import { sanitizeErrorSurfaceJson, sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';
import type { WebviewOperationIdentity, WebviewOperationPhase } from '../../../shared/src/webviewSync';

import { COMMAND_IDS } from '../core/constants';
import type { CoachSessionSummary, TrainerWebviewMessage } from '../core/types';
import { resolveWebviewCommand } from '../core/webviewCommandRouting';
import { hostCommandCopy, resolveHostCommandLanguage } from '../commands/hostCommandCopy';
import { setWebviewPreferredLanguage } from '../commands/hostLanguageState';
import {
  browserCaptureInstallResult,
  operationStatusFromCommandResult,
  outdatedScopeRejectionFrames,
  resourceTrainingHandoffResult,
  shouldDeliverOperationStatus,
  trainingPersistenceRequest,
} from './hostCommandReceipts';
import type { SurfaceAdapter } from './surfaceAdapter';

const VALID_REQUEST_ID = /^[a-z0-9-]{1,128}$/i;

function resolveCommandPhase(result: {
  ok: boolean;
  cancelled?: boolean;
  data?: unknown;
}): WebviewOperationPhase {
  const data =
    result.data && typeof result.data === 'object'
      ? (result.data as Record<string, unknown>)
      : undefined;
  if (result.cancelled || data?.state === 'cancelled') return 'cancelled';
  if (data?.state === 'connection_lost' || data?.state === 'timed_out') return 'interrupted';
  return result.ok ? 'succeeded' : 'failed';
}

async function postPhase(
  adapter: SurfaceAdapter,
  identity: WebviewOperationIdentity,
  phase: WebviewOperationPhase,
): Promise<void> {
  await adapter.operationScope.postPhase(identity, phase, async (frame) => {
    await adapter.postMessage(frame);
  });
}

function buildSessionListFrame(result: {
  ok: boolean;
  data?: unknown;
  message?: string;
}) {
  return {
    type: 'session/list' as const,
    payload: {
      ok: result.ok,
      sessions:
        result.ok && result.data
          ? (result.data as { sessions?: CoachSessionSummary[] }).sessions ?? []
          : [],
      ...(!result.ok
        ? {
            message:
              result.message ?? hostCommandCopy(resolveHostCommandLanguage(), 'sessionsLoadFailed'),
          }
        : {}),
    },
  };
}

function buildRemoteCompanionFrame(result: { data?: unknown }) {
  const companion = (result.data ?? {}) as { state?: CompanionInstallState; remoteName?: string };
  return {
    type: 'remoteCompanion/state' as const,
    payload: {
      state: companion.state ?? 'not_installed',
      ...(companion.remoteName ? { remoteName: companion.remoteName } : {}),
    },
  };
}

function buildSpeedTestFrame(result: { data?: unknown }) {
  return {
    type: 'provider/speedTest' as const,
    payload: (result.data as { results: unknown[] } | undefined) ?? { results: [] },
  };
}

async function settleScopeMovedCommand(
  adapter: SurfaceAdapter,
  command: { commandId: string; payload?: unknown },
  result: { ok: boolean; data?: unknown; message?: string; cancelled?: boolean },
): Promise<void> {
  if (
    command.commandId === COMMAND_IDS.listCoachSessions ||
    command.commandId === COMMAND_IDS.renameSession ||
    command.commandId === COMMAND_IDS.deleteSession
  ) {
    await adapter.deliverMessage(buildSessionListFrame(result));
  } else if (command.commandId === COMMAND_IDS.providerSpeedTest) {
    await adapter.deliverMessage(buildSpeedTestFrame(result));
  } else if (command.commandId === COMMAND_IDS.remoteCompanionState) {
    await adapter.deliverMessage(buildRemoteCompanionFrame(result));
  }
  const scopeMovedHandoff = resourceTrainingHandoffResult(command.commandId, command.payload, result);
  await adapter.syncState();
  await adapter.onCommandComplete?.();
  if (scopeMovedHandoff) {
    await adapter.postMessage({ type: 'training/resourceHandoff', payload: scopeMovedHandoff });
  }
}

async function runResolvedCommand(
  adapter: SurfaceAdapter,
  command: { commandId: string; payload?: unknown },
): Promise<void> {
  const result = await adapter.commandRegistry.execute(command.commandId, command.payload);
  const identity = adapter.operationScope.current();
  if (identity) {
    await postPhase(adapter, identity, resolveCommandPhase(result));
    const current = adapter.currentScope();
    if (
      identity.generation !== current.generation ||
      identity.workspaceId !== current.workspaceId ||
      identity.sessionId !== current.sessionId
    ) {
      await settleScopeMovedCommand(adapter, command, result);
      return;
    }
  }

  if (command.commandId === COMMAND_IDS.remoteCompanionState) {
    await adapter.postMessage(buildRemoteCompanionFrame(result));
    return;
  }

  const trainingPersistence = trainingPersistenceRequest(command.commandId, command.payload);
  const handoff = resourceTrainingHandoffResult(command.commandId, command.payload, result);
  if (handoff) {
    await adapter.onCommandComplete?.();
    if (!(await adapter.synchronizeAppliedState())) return;
    await adapter.postMessage({ type: 'training/resourceHandoff', payload: handoff });
    return;
  }

  if (trainingPersistence) {
    await adapter.onCommandComplete?.();
    if (!(await adapter.synchronizeAppliedState())) return;
    await adapter.postMessage({
      type: 'training/persistenceAck',
      payload: {
        ...trainingPersistence,
        ok: result.ok && !result.cancelled,
        ...(result.data !== undefined ? { data: result.data } : {}),
        ...(!result.ok || result.cancelled
          ? {
              message: sanitizeErrorSurfaceText(
                result.message ?? hostCommandCopy(resolveHostCommandLanguage(), 'actionFailed'),
              ),
            }
          : {}),
      },
    });
    if (result.ui?.focusProviderApiKey) {
      await adapter.postMessage({
        type: 'ui/restoreView',
        payload: { activeView: 'settings', focusProviderApiKey: true },
      });
    }
    if (shouldDeliverOperationStatus(command.commandId, result)) {
      await adapter.postMessage(operationStatusFromCommandResult(command.commandId, command.payload, result));
    }
    return;
  }

  if (result.ui?.focusProviderApiKey) {
    await adapter.syncState();
    await adapter.onCommandComplete?.();
    await adapter.postMessage({
      type: 'ui/restoreView',
      payload: { activeView: 'settings', focusProviderApiKey: true },
    });
    if (shouldDeliverOperationStatus(command.commandId, result)) {
      await adapter.postMessage(operationStatusFromCommandResult(command.commandId, command.payload, result));
    }
    return;
  }

  await adapter.syncState();
  await adapter.onCommandComplete?.();
  if (command.commandId === COMMAND_IDS.providerSpeedTest) {
    await adapter.postMessage(buildSpeedTestFrame(result));
  }
  if (command.commandId === COMMAND_IDS.listCoachSessions) {
    await adapter.postMessage(buildSessionListFrame(result));
  }
  const installResult = browserCaptureInstallResult(command.commandId, result);
  if (installResult) {
    await adapter.postMessage({ type: 'browserCapture/installResult', payload: installResult });
  }
  if (shouldDeliverOperationStatus(command.commandId, result)) {
    await adapter.postMessage(operationStatusFromCommandResult(command.commandId, command.payload, result));
  }
}

async function handleDispatchError(
  adapter: SurfaceAdapter,
  command: { commandId: string; payload?: unknown } | undefined,
  error: unknown,
): Promise<void> {
  const identity = adapter.operationScope.current();
  if (identity) await postPhase(adapter, identity, 'failed');
  const detail =
    error instanceof Error ? error.stack ?? error.message : String(error);
  adapter.outputChannel.appendLine(
    `${adapter.logPrefix} handleMessage failed: ${sanitizeErrorSurfaceText(detail)}`,
  );
  if (!command || command.commandId === COMMAND_IDS.primeProviderModels) {
    return;
  }
  const fallbackMessage = hostCommandCopy(resolveHostCommandLanguage(), 'actionFailed');
  const rawMessage = error instanceof Error ? error.message : String(error);
  const handoff = resourceTrainingHandoffResult(command.commandId, command.payload, {
    ok: false,
    message: rawMessage,
  });
  if (handoff) {
    await adapter.syncState();
    await adapter.postMessage({ type: 'training/resourceHandoff', payload: handoff });
    return;
  }
  const persistence = trainingPersistenceRequest(command.commandId, command.payload);
  if (persistence) {
    await adapter.syncState();
    await adapter.postMessage({
      type: 'training/persistenceAck',
      payload: {
        ...persistence,
        ok: false,
        data: undefined,
        message: sanitizeErrorSurfaceText(error instanceof Error ? error.message : fallbackMessage),
      },
    });
    await adapter.postMessage(
      operationStatusFromCommandResult(command.commandId, command.payload, {
        ok: false,
        message: fallbackMessage,
      }),
    );
    return;
  }
  await adapter.postMessage(
    operationStatusFromCommandResult(command.commandId, command.payload, {
      ok: false,
      message: fallbackMessage,
    }),
  );
  await adapter.syncState();
}

async function dispatchInner(
  adapter: SurfaceAdapter,
  message: TrainerWebviewMessage,
  command: { commandId: string; payload?: unknown } | undefined,
): Promise<void> {
  try {
    switch (message.type) {
      case 'webview/ready':
        if (message.payload?.language) {
          setWebviewPreferredLanguage(message.payload.language);
        }
        await adapter.onReady(message.payload?.language);
        return;
      case 'state/ack':
        adapter.acknowledgeState(message.payload);
        return;
      case 'ui/coachDraftPrefillApplied':
        adapter.notifyDraftApplied(message.payload.draftId);
        return;
      case 'provider/cancelTest': {
        const { cancelProviderTest } = await import('../commands/providerCommands');
        cancelProviderTest(message.payload.requestId);
        return;
      }
      case 'session/fetchBlob': {
        const { INTERNAL_FETCH_SESSION_BLOB_COMMAND } = await import(
          '../commands/session/sessionBlobCommand'
        );
        const res = await adapter.commandRegistry.execute(
          INTERNAL_FETCH_SESSION_BLOB_COMMAND,
          message.payload,
        );
        const data = res.data as { content?: string } | undefined;
        await adapter.postMessage({
          type: 'session/blob',
          payload: {
            requestId: message.payload.requestId,
            blobId: message.payload.blobId,
            ok: res.ok && typeof data?.content === 'string',
            ...(typeof data?.content === 'string' ? { content: data.content } : {}),
            ...(!res.ok ? { error: res.message ?? 'Failed to load blob.' } : {}),
          },
        });
        return;
      }
      case 'request/bootstrap':
        adapter.outputChannel.appendLine(`${adapter.logPrefix} lifecycle request/bootstrap`);
        await adapter.refreshHostAndSync('request/bootstrap', { forceFull: true });
        return;
      case 'ui/collapseToSidebar':
        await adapter.collapseToSidebar?.();
        return;
      case 'ui/captureScreenshot': {
        const { captureHostScreenshot } = await import('../features/screenshot/captureHostScreenshot');
        await captureHostScreenshot(adapter);
        return;
      }
      case 'debug/error':
        adapter.outputChannel.appendLine(
          `${adapter.logPrefix.slice(0, -1)}:${message.payload.source}] ${sanitizeErrorSurfaceText(
            message.payload.message,
          )}${message.payload.stack ? `\n${sanitizeErrorSurfaceText(message.payload.stack)}` : ''}`,
        );
        return;
      case 'debug/visibleFacts':
        adapter.recordVisibleFacts?.(message.payload);
        return;
      case 'ui/liveFollow':
        adapter.setLiveFollow(message.payload.enabled);
        if (message.payload.enabled) {
          await adapter.syncState();
        }
        return;
      default:
        break;
    }

    if (command) {
      await runResolvedCommand(adapter, command);
      return;
    }
    adapter.outputChannel.appendLine(
      `${adapter.logPrefix} Unknown message: ${sanitizeErrorSurfaceJson(message)}`,
    );
  } catch (error) {
    await handleDispatchError(adapter, command, error);
  }
}

export async function dispatchSurfaceMessage(
  adapter: SurfaceAdapter,
  message: TrainerWebviewMessage,
): Promise<void> {
  if (!adapter.isAttached()) {
    return;
  }
  const command = resolveWebviewCommand(message);
  const identity =
    message.operation && command ? { ...message.operation, commandId: command.commandId } : undefined;
  if (!identity) {
    await dispatchInner(adapter, message, command);
    return;
  }
  if (!VALID_REQUEST_ID.test(identity.requestId)) {
    return;
  }
  const transportScope = adapter.transportScope();
  const scope = transportScope.generation > 0 ? transportScope : adapter.currentScope();
  const maxKnownRevision = Math.max(scope.revision, adapter.transportMaxRevision());
  if (
    identity.generation !== scope.generation ||
    identity.workspaceId !== scope.workspaceId ||
    identity.sessionId !== scope.sessionId ||
    identity.revision > maxKnownRevision
  ) {
    adapter.outputChannel.appendLine(`${adapter.logPrefix} ignored command from an outdated UI scope`);
    await postPhase(adapter, identity, 'interrupted');
    for (const frame of outdatedScopeRejectionFrames(identity, command)) {
      await adapter.deliverMessage(frame);
    }
    await adapter.syncState({ forceFull: true });
    return;
  }
  if (adapter.operationScope.has(identity.requestId)) {
    return;
  }
  await adapter.operationScope.run(identity, async () => {
    await postPhase(adapter, identity, 'pending');
    await postPhase(adapter, identity, 'running');
    await dispatchInner(adapter, message, command);
    if (adapter.operationScope.isUnsettled(identity.requestId)) {
      await postPhase(adapter, identity, 'succeeded');
    }
  });
}
