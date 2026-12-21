/**
 * Editor Panel webview message & command router with full lifecycle, language,
 * live-follow, and persistence receipt parity against the sidebar controller.
 */

import type * as vscode from 'vscode';
import type { CompanionInstallState } from '../../../shared/src/companionInstallState';
import type {
  WebviewOperationIdentity,
  WebviewOperationPhase,
  WebviewSyncCursor,
} from '../../../shared/src/webviewSync';
import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';

import { COMMAND_IDS } from '../core/constants';
import type { CommandRegistry } from '../core/commandRegistry';
import type {
  CoachSessionSummary,
  HostMessage,
  TrainerWebviewMessage,
} from '../core/types';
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
import type { SidebarOperationScope } from './sidebarOperationScope';

export interface EditorPanelDispatchHost {
  readonly outputChannel: vscode.OutputChannel;
  readonly commandRegistry: CommandRegistry;
  readonly operationScope: SidebarOperationScope;
  hasPanel(): boolean;
  markReadyAndFlush(language?: unknown): Promise<void>;
  acknowledgeState(
    payload: Parameters<import('../core/webviewStateTransport').WebviewStateTransport['acknowledge']>[0],
  ): void;
  notifyDraftApplied(draftId: string): void;
  setLiveFollow(enabled: boolean): void;
  collapseToSidebar(): Promise<void>;
  currentScope(): WebviewSyncCursor;
  transportScope(): WebviewSyncCursor;
  transportMaxRevision(): number;
  syncState(options?: { forceFull?: boolean }): Promise<void>;
  refreshHostAndSync?(reason: string, options?: { forceFull?: boolean }): Promise<void>;
  synchronizeAppliedState(): Promise<boolean>;
  onCommandComplete(): Promise<void>;
  postMessage(message: HostMessage): Promise<boolean>;
}

async function postEditorOperationPhase(
  host: EditorPanelDispatchHost,
  identity: WebviewOperationIdentity,
  phase: WebviewOperationPhase,
): Promise<void> {
  await host.operationScope.postPhase(identity, phase, async (frame) => {
    await host.postMessage(frame);
  });
}

async function runEditorPanelCommand(
  host: EditorPanelDispatchHost,
  command: { commandId: string; payload?: unknown },
): Promise<void> {
  const result = await host.commandRegistry.execute(command.commandId, command.payload);
  const identity = host.operationScope.current();
  if (identity) {
    const data =
      result.data && typeof result.data === 'object'
        ? (result.data as Record<string, unknown>)
        : undefined;
    const phase: WebviewOperationPhase =
      result.cancelled || data?.state === 'cancelled'
        ? 'cancelled'
        : data?.state === 'connection_lost' || data?.state === 'timed_out'
          ? 'interrupted'
          : result.ok
            ? 'succeeded'
            : 'failed';
    await postEditorOperationPhase(host, identity, phase);
  }

  const handoff = resourceTrainingHandoffResult(command.commandId, command.payload, result);
  const persistence = trainingPersistenceRequest(command.commandId, command.payload);

  if (handoff) {
    await host.onCommandComplete();
    if (!(await host.synchronizeAppliedState())) {
      return;
    }
    await host.postMessage({ type: 'training/resourceHandoff', payload: handoff });
    return;
  }

  if (persistence) {
    await host.onCommandComplete();
    if (!(await host.synchronizeAppliedState())) {
      return;
    }
    await host.postMessage({
      type: 'training/persistenceAck',
      payload: {
        ...persistence,
        ok: result.ok && !result.cancelled,
        data: result.data,
        message: result.message ? sanitizeErrorSurfaceText(result.message) : undefined,
      },
    });
    if (result.ui?.focusProviderApiKey) {
      await host.postMessage({
        type: 'ui/restoreView',
        payload: { activeView: 'settings', focusProviderApiKey: true },
      });
    }
    if (shouldDeliverOperationStatus(command.commandId, result)) {
      await host.postMessage(
        operationStatusFromCommandResult(command.commandId, command.payload, result),
      );
    }
    return;
  }

  await host.syncState();
  await host.onCommandComplete();

  if (command.commandId === COMMAND_IDS.remoteCompanionState) {
    const data = (result.data ?? {}) as { state?: CompanionInstallState; remoteName?: string };
    await host.postMessage({
      type: 'remoteCompanion/state',
      payload: {
        state: data.state ?? 'not_installed',
        ...(data.remoteName ? { remoteName: data.remoteName } : {}),
      },
    });
    return;
  }

  if (result.ui?.focusProviderApiKey) {
    await host.postMessage({
      type: 'ui/restoreView',
      payload: { activeView: 'settings', focusProviderApiKey: true },
    });
    if (shouldDeliverOperationStatus(command.commandId, result)) {
      await host.postMessage(
        operationStatusFromCommandResult(command.commandId, command.payload, result),
      );
    }
    return;
  }

  if (command.commandId === COMMAND_IDS.providerSpeedTest) {
    await host.postMessage({
      type: 'provider/speedTest',
      payload: (result.data as { results: unknown[] } | undefined) ?? { results: [] },
    });
  }
  if (command.commandId === COMMAND_IDS.listCoachSessions) {
    await host.postMessage({
      type: 'session/list',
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
    });
  }
  const installResult = browserCaptureInstallResult(command.commandId, result);
  if (installResult) {
    await host.postMessage({ type: 'browserCapture/installResult', payload: installResult });
  }
  if (shouldDeliverOperationStatus(command.commandId, result)) {
    await host.postMessage(
      operationStatusFromCommandResult(command.commandId, command.payload, result),
    );
  }
}

export async function dispatchEditorPanelMessage(
  host: EditorPanelDispatchHost,
  message: TrainerWebviewMessage,
): Promise<void> {
  if (!host.hasPanel()) {
    return;
  }
  const command = resolveWebviewCommand(message);
  const identity =
    message.operation && command ? { ...message.operation, commandId: command.commandId } : undefined;
  if (identity) {
    if (!/^[a-z0-9-]{1,128}$/i.test(identity.requestId)) {
      return;
    }
    const transportScope = host.transportScope();
    const scope = transportScope.generation > 0 ? transportScope : host.currentScope();
    const maxKnownRevision = Math.max(scope.revision, host.transportMaxRevision());
    if (
      identity.generation !== scope.generation ||
      identity.workspaceId !== scope.workspaceId ||
      identity.sessionId !== scope.sessionId ||
      identity.revision > maxKnownRevision
    ) {
      host.outputChannel.appendLine('[workbench-panel] ignored command from an outdated UI scope');
      await postEditorOperationPhase(host, identity, 'interrupted');
      for (const frame of outdatedScopeRejectionFrames(identity, command)) {
        await host.postMessage(frame);
      }
      await host.syncState({ forceFull: true });
      return;
    }
    if (host.operationScope.has(identity.requestId)) {
      return;
    }
    await host.operationScope.run(identity, async () => {
      await postEditorOperationPhase(host, identity, 'pending');
      await postEditorOperationPhase(host, identity, 'running');
      await dispatchEditorPanelInner(host, message, command);
      if (host.operationScope.isUnsettled(identity.requestId)) {
        await postEditorOperationPhase(host, identity, 'succeeded');
      }
    });
    return;
  }
  await dispatchEditorPanelInner(host, message, command);
}

async function dispatchEditorPanelInner(
  host: EditorPanelDispatchHost,
  message: TrainerWebviewMessage,
  resolvedCommand: { commandId: string; payload?: unknown } | undefined,
): Promise<void> {
  try {
    switch (message.type) {
      case 'webview/ready':
        if (message.payload?.language) {
          setWebviewPreferredLanguage(message.payload.language);
        }
        await host.markReadyAndFlush(message.payload?.language);
        return;
      case 'state/ack':
        host.acknowledgeState(message.payload);
        return;
      case 'ui/coachDraftPrefillApplied':
        host.notifyDraftApplied(message.payload.draftId);
        return;
      case 'provider/cancelTest': {
        const { cancelProviderTest } = await import('../commands/providerCommands');
        cancelProviderTest(message.payload.requestId);
        return;
      }
      case 'session/fetchBlob': {
        const { INTERNAL_FETCH_SESSION_BLOB_COMMAND } = await import('../commands/session/sessionBlobCommand');
        const res = await host.commandRegistry.execute(INTERNAL_FETCH_SESSION_BLOB_COMMAND, message.payload);
        const data = res.data as { content?: string } | undefined;
        await host.postMessage({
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
        if (host.refreshHostAndSync) {
          await host.refreshHostAndSync('request/bootstrap', { forceFull: true });
        } else {
          await host.onCommandComplete();
          await host.syncState({ forceFull: true });
        }
        return;
      case 'ui/collapseToSidebar':
        await host.collapseToSidebar();
        return;
      case 'debug/error':
        host.outputChannel.appendLine(
          `[workbench-panel:${message.payload.source}] ${sanitizeErrorSurfaceText(message.payload.message)}`,
        );
        return;
      case 'debug/visibleFacts':
        return;
      case 'ui/liveFollow':
        host.setLiveFollow(message.payload.enabled);
        if (message.payload.enabled) {
          await host.syncState();
        }
        return;
      default:
        break;
    }

    if (!resolvedCommand) {
      host.outputChannel.appendLine(
        `[workbench-panel] unknown message: ${sanitizeErrorSurfaceText(message.type)}`,
      );
      return;
    }
    await runEditorPanelCommand(host, resolvedCommand);
  } catch (error) {
    const identity = host.operationScope.current();
    if (identity) {
      await postEditorOperationPhase(host, identity, 'failed');
    }
    const safeMessage = sanitizeErrorSurfaceText(error);
    host.outputChannel.appendLine(`[workbench-panel] message handling failed: ${safeMessage}`);
    if (resolvedCommand && resolvedCommand.commandId !== COMMAND_IDS.primeProviderModels) {
      const handoff = resourceTrainingHandoffResult(
        resolvedCommand.commandId,
        resolvedCommand.payload,
        { ok: false, message: safeMessage },
      );
      if (handoff) {
        await host.syncState();
        await host.postMessage({ type: 'training/resourceHandoff', payload: handoff });
        return;
      }
      const persistence = trainingPersistenceRequest(
        resolvedCommand.commandId,
        resolvedCommand.payload,
      );
      if (persistence) {
        await host.syncState();
        await host.postMessage({
          type: 'training/persistenceAck',
          payload: { ...persistence, ok: false, data: undefined, message: safeMessage },
        });
      }
    }
    await host.postMessage({
      type: 'operation/status',
      payload: { tone: 'error', message: safeMessage },
    });
  }
}
