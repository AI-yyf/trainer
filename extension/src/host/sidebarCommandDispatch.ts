/**
 * Command dispatch for the sidebar surface.
 *
 * One inbound webview message, three outcomes:
 *
 * 1. A lifecycle or control frame the host handles itself (ready, state ack,
 *    draft receipt, provider cancel, bootstrap request, debug, live-follow).
 * 2. A command from the registry, which owes the webview up to four frames:
 *    the operation phase, a settlement frame on its own data channel (session
 *    list, speed test, companion state, resource handoff, training
 *    persistence), an operation status, and a refreshed snapshot.
 * 3. A failure, which still owes the same settlement frames — a pending
 *    learner promise that never settles is worse than an honest error.
 *
 * The settlement frames are receipts, not state: a resource→practice handoff
 * owns a pending promise, and without its frame the composer waits out the
 * full handoff timeout and then reports "the practice was not generated" for a
 * card the server did mint.
 */

import type * as vscode from 'vscode';
import type { CompanionInstallState } from '../../../shared/src/companionInstallState';
import type { WebviewOperationPhase, WebviewSyncCursor } from '../../../shared/src/webviewSync';
import { sanitizeErrorSurfaceJson, sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';

import { COMMAND_IDS } from '../core/constants';
import type { CommandRegistry } from '../core/commandRegistry';
import type { CoachSessionSummary, HostMessage, TrainerWebviewMessage } from '../core/types';
import type { WebviewStateTransport } from '../core/webviewStateTransport';
import { hostCommandCopy, resolveHostCommandLanguage } from '../commands/hostCommandCopy';
import { setWebviewPreferredLanguage } from '../commands/hostLanguageState';
import {
  browserCaptureInstallResult,
  operationStatusFromCommandResult,
  resourceTrainingHandoffResult,
  shouldDeliverOperationStatus,
  trainingPersistenceRequest,
} from './hostCommandReceipts';
import type { SidebarOperationScope } from './sidebarOperationScope';
import type { SidebarOutboundLog } from './sidebarOutboundLog';
import type { SidebarRenderState } from './sidebarRenderState';

export interface SidebarDispatchHost {
  readonly outputChannel: vscode.OutputChannel;
  readonly commandRegistry: CommandRegistry;
  readonly render: SidebarRenderState;
  readonly outboundLog: SidebarOutboundLog;
  readonly operationScope: SidebarOperationScope;
  draftPrefillReceiptHandler?: (draftId: string) => void;
  hasView(): boolean;
  setLiveFollow(enabled: boolean): void;
  resolveCommand(message: TrainerWebviewMessage): { commandId: string; payload?: unknown } | undefined;
  currentScope(): WebviewSyncCursor;
  acknowledgeState(payload: Parameters<WebviewStateTransport['acknowledge']>[0]): void;
  syncState(options?: { forceFull?: boolean }): Promise<void>;
  refreshHostAndSync(reason: string, options?: { forceFull?: boolean }): Promise<void>;
  synchronizeAppliedState(): Promise<boolean>;
  postMessage(message: HostMessage): Promise<void>;
  deliverMessage(message: HostMessage): Promise<boolean>;
}

export async function dispatchSidebarMessage(
  host: SidebarDispatchHost,
  message: TrainerWebviewMessage,
): Promise<void> {
  if (!host.hasView()) {
    return;
  }
  try {
    if (message.type === 'webview/ready') {
      if (message.payload?.language) {
        setWebviewPreferredLanguage(message.payload.language);
      }
      host.render.markLifecycleAcked();
      host.outputChannel.appendLine(`[webview] lifecycle ${message.type}`);
      const pendingMessages = host.outboundLog.takePending();
      await host.syncState({ forceFull: true });
      for (const pending of pendingMessages) {
        await host.postMessage(pending);
      }
      return;
    }

    if (message.type === 'state/ack') {
      host.acknowledgeState(message.payload);
      return;
    }

    if (message.type === 'ui/coachDraftPrefillApplied') {
      host.draftPrefillReceiptHandler?.(message.payload.draftId);
      return;
    }

    if (message.type === 'provider/cancelTest') {
      const { cancelProviderTest } = await import('../commands/providerCommands');
      cancelProviderTest(message.payload.requestId);
      return;
    }

    if (message.type === 'session/fetchBlob') {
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

    if (message.type === 'request/bootstrap') {
      host.outputChannel.appendLine('[webview] lifecycle request/bootstrap');
      await host.refreshHostAndSync('request/bootstrap', { forceFull: true });
      return;
    }

    if (message.type === 'debug/error') {
      host.outputChannel.appendLine(
        `[webview:${message.payload.source}] ${sanitizeErrorSurfaceText(message.payload.message)}${
          message.payload.stack ? `\n${sanitizeErrorSurfaceText(message.payload.stack)}` : ''
        }`,
      );
      return;
    }

    if (message.type === 'debug/visibleFacts') {
      host.outboundLog.recordVisibleFacts(message.payload);
      return;
    }

    if (message.type === 'ui/liveFollow') {
      host.setLiveFollow(message.payload.enabled);
      if (message.payload.enabled) {
        await host.syncState();
      }
      return;
    }

    const command = host.resolveCommand(message);
    if (command) {
      const result = await host.commandRegistry.execute(command.commandId, command.payload);
      const identity = host.operationScope.current();
      if (identity) {
        const data = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : undefined;
        const phase: WebviewOperationPhase = result.cancelled || data?.state === 'cancelled' ? 'cancelled'
          : data?.state === 'connection_lost' || data?.state === 'timed_out' ? 'interrupted'
          : result.ok ? 'succeeded' : 'failed';
        await host.operationScope.postPhase(identity, phase, (frame) => host.postMessage(frame));
        const current = host.currentScope();
        if (identity.generation !== current.generation || identity.workspaceId !== current.workspaceId ||
            identity.sessionId !== current.sessionId) {
          // Query data channels (history list, speed test, companion state)
          // still need their settlement frame so pending UI loaders never hang
          // when a background startup rehydration advances sessionId.
          if (
            command.commandId === COMMAND_IDS.listCoachSessions ||
            command.commandId === COMMAND_IDS.renameSession ||
            command.commandId === COMMAND_IDS.deleteSession
          ) {
            await host.deliverMessage({
              type: 'session/list',
              payload: {
                ok: result.ok,
                sessions: result.ok && result.data ? (result.data as { sessions?: CoachSessionSummary[] }).sessions ?? [] : [],
                ...(!result.ok ? { message: result.message ?? hostCommandCopy(resolveHostCommandLanguage(), 'sessionsLoadFailed') } : {}),
              },
            });
          } else if (command.commandId === COMMAND_IDS.providerSpeedTest) {
            await host.deliverMessage({
              type: 'provider/speedTest',
              payload: (result.data as { results: unknown[] } | undefined) ?? { results: [] },
            });
          } else if (command.commandId === COMMAND_IDS.remoteCompanionState) {
            const companionData = (result.data ?? {}) as { state?: CompanionInstallState; remoteName?: string };
            await host.deliverMessage({
              type: 'remoteCompanion/state',
              payload: {
                state: companionData.state ?? 'not_installed',
                ...(companionData.remoteName ? { remoteName: companionData.remoteName } : {}),
              },
            });
          }
          // The handoff frame is a receipt, not state: it must be delivered
          // even when the scope moved under the command.
          const scopeMovedHandoff = resourceTrainingHandoffResult(
            command.commandId,
            command.payload,
            result,
          );
          await host.syncState();
          if (scopeMovedHandoff) {
            await host.postMessage({
              type: 'training/resourceHandoff',
              payload: scopeMovedHandoff,
            });
          }
          return;
        }
      }
      if (command.commandId === COMMAND_IDS.remoteCompanionState) {
        // A quiet query: the Settings panel consumes the dedicated state
        // message instead of a toast.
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
      const trainingPersistence = trainingPersistenceRequest(command.commandId, command.payload);
      const resourceTrainingHandoff = resourceTrainingHandoffResult(
        command.commandId,
        command.payload,
        result,
      );
      if (resourceTrainingHandoff) {
        if (!(await host.synchronizeAppliedState())) return;
        await host.postMessage({
          type: 'training/resourceHandoff',
          payload: resourceTrainingHandoff,
        });
        return;
      }
      if (trainingPersistence) {
        // The acknowledgement is emitted only after the refreshed snapshot has
        // reached the webview, so a follow-up training stream sees durable state.
        if (!(await host.synchronizeAppliedState())) return;
        await host.postMessage({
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
      if (result.ui?.focusProviderApiKey) {
        await host.syncState();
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
      if (shouldDeliverOperationStatus(command.commandId, result)) {
        await host.postMessage(
          operationStatusFromCommandResult(command.commandId, command.payload, result),
        );
      }
      // Speed-test latency rows are data, not an operation status message:
      // always close the pending UI state even when the command errors.
      if (command.commandId === COMMAND_IDS.providerSpeedTest) {
        await host.postMessage({
          type: 'provider/speedTest',
          payload: (result.data as { results: unknown[] } | undefined) ?? { results: [] },
        });
      }
      // The session list is data for the coach history panel, not a status
      // line, so it travels on its own ack channel like the speed test.
      if (command.commandId === COMMAND_IDS.listCoachSessions) {
        await host.postMessage({
          type: 'session/list',
          payload: {
            ok: result.ok,
            sessions: result.ok && result.data ? (result.data as { sessions?: CoachSessionSummary[] }).sessions ?? [] : [],
            ...(!result.ok ? { message: result.message ?? hostCommandCopy(resolveHostCommandLanguage(), 'sessionsLoadFailed') } : {}),
          },
        });
      }
      const installResult = browserCaptureInstallResult(command.commandId, result);
      if (installResult) {
        await host.postMessage({ type: 'browserCapture/installResult', payload: installResult });
      }
      await host.syncState();
      return;
    }

    host.outputChannel.appendLine(
      `[webview] Unknown message: ${sanitizeErrorSurfaceJson(message)}`,
    );
  } catch (error) {
    const identity = host.operationScope.current();
    if (identity) await host.operationScope.postPhase(identity, 'failed', (frame) => host.postMessage(frame));
    host.outputChannel.appendLine(
      `[webview] handleMessage failed: ${sanitizeErrorSurfaceText(
        error instanceof Error ? error.stack ?? error.message : String(error),
      )}`,
    );
    const command = host.resolveCommand(message);
    if (command && command.commandId !== COMMAND_IDS.primeProviderModels) {
      const trainingPersistence = trainingPersistenceRequest(command.commandId, command.payload);
      const resourceTrainingHandoff = resourceTrainingHandoffResult(
        command.commandId,
        command.payload,
        {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        },
      );
      if (resourceTrainingHandoff) {
        await host.syncState();
        await host.postMessage({
          type: 'training/resourceHandoff',
          payload: resourceTrainingHandoff,
        });
        return;
      }
      if (trainingPersistence) {
        await host.syncState();
        await host.postMessage({
          type: 'training/persistenceAck',
          payload: {
            ...trainingPersistence,
            ok: false,
            data: undefined,
            message: sanitizeErrorSurfaceText(
              error instanceof Error ? error.message : hostCommandCopy(resolveHostCommandLanguage(), 'actionFailed'),
            ),
          },
        });
        await host.postMessage(
          operationStatusFromCommandResult(command.commandId, command.payload, {
            ok: false,
            message: hostCommandCopy(resolveHostCommandLanguage(), 'actionFailed'),
          }),
        );
        return;
      }
      await host.postMessage(
        operationStatusFromCommandResult(command.commandId, command.payload, {
          ok: false,
          message: hostCommandCopy(resolveHostCommandLanguage(), 'actionFailed'),
        }),
      );
      await host.syncState();
    }
  }
}
