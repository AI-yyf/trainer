/**
 * Workbench editor panel: the full-width second surface.
 *
 * The same webview bundle, bootstrap payload, command registry and
 * ACK-governed state transport as the sidebar view, but hosted in an editor
 * tab (`vscode.window.createWebviewPanel`, column Active).
 *
 * Deliberate boundary: this is a second surface, not a mirror. Messages the
 * sidebar controller receives directly (streaming chunks pushed through
 * `CommandContext.workbench.postMessage`) do not fan out here; the panel
 * re-syncs on ready, on becoming visible, after every command it runs, and
 * whenever a registered command finishes (the composed workbench host syncs
 * both surfaces). The "back to sidebar" control disposes the panel and reveals
 * the sidebar so the governed single-surface flow stays reachable.
 */

import * as vscode from 'vscode';
import type { CompanionInstallState } from '../../../shared/src/companionInstallState';
import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';

import { COMMAND_IDS, WORKBENCH_VIEW_TYPE } from '../core/constants';
import { buildWorkbenchHtml } from '../core/webviewContent';
import type { CommandRegistry } from '../core/commandRegistry';
import type {
  CoachSessionSummary,
  HostMessage,
  TrainerHostState,
  TrainerWebviewMessage,
} from '../core/types';
import { resolveWebviewCommand } from '../core/webviewCommandRouting';
import { toBootstrapPayload } from '../core/workbenchData';
import { WebviewStateTransport } from '../core/webviewStateTransport';
import { getRuntimeWorkspaceContext } from '../commands/workspaceContext';
import { hostCommandCopy, resolveHostCommandLanguage } from '../commands/hostCommandCopy';
import {
  SILENT_SUCCESS_COMMAND_IDS,
  browserCaptureInstallResult,
  operationStatusFromCommandResult,
  resourceTrainingHandoffResult,
  trainingPersistenceRequest,
} from './hostCommandReceipts';

/** The six internal routes can all surface in the editor panel. */
const WORKBENCH_PANEL_VIEWS = [
  'coach',
  'plan',
  'resources',
  'training',
  'progress',
  'settings',
] as const;

type WorkbenchPanelView = (typeof WORKBENCH_PANEL_VIEWS)[number];

export function normalizeWorkbenchPanelView(value: unknown): WorkbenchPanelView | undefined {
  return typeof value === 'string' && (WORKBENCH_PANEL_VIEWS as readonly string[]).includes(value)
    ? (value as WorkbenchPanelView)
    : undefined;
}

export class WorkbenchEditorPanel implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private ready = false;
  private pendingFocusView?: WorkbenchPanelView;
  private focusedView: WorkbenchPanelView = 'coach';
  private pendingMessagesBeforeReady: HostMessage[] = [];
  private disposed = false;
  private draftPrefillReceiptHandler?: (draftId: string) => void;
  private readonly stateTransport: WebviewStateTransport;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionContext: vscode.ExtensionContext,
    private readonly commandRegistry: CommandRegistry,
    private readonly getState: () => TrainerHostState,
    private readonly outputChannel: vscode.OutputChannel,
    private readonly revealSidebar: () => Promise<void>,
    private readonly onFirstSurfaceOpen?: () => void,
    private readonly onCommandComplete?: () => Promise<void>,
  ) {
    this.stateTransport = new WebviewStateTransport({
      send: async (message) => this.deliverStateMessage(message as HostMessage),
      received: () => undefined,
      attempt: () => undefined,
      acknowledged: () => undefined,
      status: (status, generation) => {
        if (status === 'stale') {
          this.outputChannel.appendLine(
            `[workbench-panel] state apply acknowledgement exhausted (generation ${generation})`,
          );
        }
      },
    });
    this.disposables.push(this.stateTransport);
  }

  get isOpen(): boolean {
    return Boolean(this.panel);
  }

  /** True while the editor panel is actually visible (not merely open). */
  isVisible(): boolean {
    return Boolean(this.panel?.visible);
  }

  get visibleView(): WorkbenchPanelView | undefined {
    return this.isOpen ? this.focusedView : undefined;
  }

  async open(view?: unknown): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.onFirstSurfaceOpen?.();
    const target = normalizeWorkbenchPanelView(view) ?? 'coach';
    this.focusedView = target;

    if (!this.panel) {
      const panel = vscode.window.createWebviewPanel(
        WORKBENCH_VIEW_TYPE,
        'Trainer',
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          localResourceRoots: [this.extensionContext.extensionUri],
          retainContextWhenHidden: true,
        },
      );
      this.panel = panel;
      this.ready = false;
      this.pendingFocusView = target;

      panel.onDidDispose(() => {
        if (this.panel === panel) {
          this.panel = undefined;
          this.ready = false;
          this.pendingFocusView = undefined;
        }
        this.stateTransport.reset();
      });

      panel.onDidChangeViewState(() => {
        if (panel.active || panel.visible) {
          void this.syncState();
        }
      });

      panel.webview.onDidReceiveMessage((message: TrainerWebviewMessage) => {
        void this.handleMessage(message);
      });

      this.outputChannel.appendLine('[workbench-panel] opening editor surface');
      try {
        panel.webview.html = await buildWorkbenchHtml(
          this.extensionContext,
          panel.webview,
          this.getState(),
          { surface: 'editor' },
        );
      } catch (error) {
        this.outputChannel.appendLine(
          `[workbench-panel] html build failed: ${sanitizeErrorSurfaceText(error)}`,
        );
      }
      return;
    }

    try {
      this.panel.reveal(vscode.ViewColumn.Active);
    } catch {
      // A panel in the process of being disposed is replaced on the next open.
    }
    await this.focusView(target);
    await this.syncState();
  }

  /** Dispose the editor surface and return to the governed sidebar view. */
  async collapseToSidebar(): Promise<void> {
    this.outputChannel.appendLine('[workbench-panel] collapsing back to the sidebar');
    this.panel?.dispose();
    this.panel = undefined;
    this.ready = false;
    await this.revealSidebar();
  }

  /**
   * Applied receipt for `ui/coachDraftPrefill`: the browser-capture runtime
   * resolves its delivery wait with this callback.
   */
  setDraftPrefillReceiptHandler(handler: ((draftId: string) => void) | undefined): void {
    this.draftPrefillReceiptHandler = handler;
  }

  async syncState(options?: { forceFull?: boolean }): Promise<void> {
    if (this.disposed || !this.panel || !this.ready) {
      return;
    }
    const hostState = this.getState();
    const payload = toBootstrapPayload(hostState) as unknown as Record<string, unknown>;
    await this.stateTransport.publish(
      {
        payload,
        hostState,
        workspaceId: getRuntimeWorkspaceContext({ getHostState: () => hostState }).workspaceId,
        sessionId: hostState.sessionId ?? '',
        runtimeGeneration: payload.runtimeDataGeneration,
      },
      options?.forceFull === true,
    );
  }

  dispose(): void {
    this.disposed = true;
    this.panel?.dispose();
    this.panel = undefined;
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  /**
   * Deliver a host-authored message (ui/restoreView, operation/status,
   * streaming chunks pushed by commands) to the open panel. No-op when the
   * panel is closed or its webview has not reported ready yet — the ready
   * handshake then replaces state with a full snapshot.
   */
  async postHostMessage(message: HostMessage): Promise<boolean> {
    return this.postMessage(message);
  }

  private async focusView(view: WorkbenchPanelView): Promise<void> {
    if (!this.ready) {
      this.pendingFocusView = view;
      return;
    }
    await this.postMessage({ type: 'ui/restoreView', payload: { activeView: view } });
  }

  private async handleMessage(message: TrainerWebviewMessage): Promise<void> {
    if (!this.panel) {
      return;
    }
    try {
      switch (message.type) {
        case 'webview/ready': {
          this.ready = true;
          const pending = this.pendingFocusView ?? this.focusedView;
          this.pendingFocusView = undefined;
          const queuedMessages = this.pendingMessagesBeforeReady;
          this.pendingMessagesBeforeReady = [];
          await this.postMessage({ type: 'ui/restoreView', payload: { activeView: pending } });
          await this.syncState({ forceFull: true });
          for (const queued of queuedMessages) {
            await this.postMessage(queued);
          }
          return;
        }
        case 'state/ack':
          this.stateTransport.acknowledge(message.payload);
          return;
        case 'ui/coachDraftPrefillApplied':
          this.draftPrefillReceiptHandler?.(message.payload.draftId);
          return;
        case 'provider/cancelTest': {
          const { cancelProviderTest } = await import('../commands/providerCommands');
          cancelProviderTest(message.payload.requestId);
          return;
        }
        case 'request/bootstrap':
          await this.syncState({ forceFull: true });
          return;
        case 'ui/collapseToSidebar':
          await this.collapseToSidebar();
          return;
        case 'debug/error':
          this.outputChannel.appendLine(
            `[workbench-panel:${message.payload.source}] ${sanitizeErrorSurfaceText(message.payload.message)}`,
          );
          return;
        case 'debug/visibleFacts':
          return;
        case 'ui/liveFollow':
          return;
        default:
          break;
      }

      const command = resolveWebviewCommand(message);
      if (!command) {
        this.outputChannel.appendLine(
          `[workbench-panel] unknown message: ${sanitizeErrorSurfaceText(message.type)}`,
        );
        return;
      }
      const result = await this.commandRegistry.execute(command.commandId, command.payload);
      await this.syncState();
      await this.onCommandComplete?.();
      if (command.commandId === COMMAND_IDS.remoteCompanionState) {
        const data = (result.data ?? {}) as { state?: CompanionInstallState; remoteName?: string };
        await this.postMessage({
          type: 'remoteCompanion/state',
          payload: {
            state: data.state ?? 'not_installed',
            ...(data.remoteName ? { remoteName: data.remoteName } : {}),
          },
        });
        return;
      }
      const handoff = resourceTrainingHandoffResult(command.commandId, command.payload, result);
      if (handoff) {
        await this.postMessage({ type: 'training/resourceHandoff', payload: handoff });
        return;
      }
      const persistence = trainingPersistenceRequest(command.commandId, command.payload);
      if (persistence) {
        await this.postMessage({ type: 'training/persistenceAck', payload: {
          ...persistence, ok: result.ok && !result.cancelled, data: result.data,
          message: result.message ? sanitizeErrorSurfaceText(result.message) : undefined,
        } });
      }
      if (command.commandId === COMMAND_IDS.providerSpeedTest) {
        await this.postMessage({
          type: 'provider/speedTest',
          payload: (result.data as { results: unknown[] } | undefined) ?? { results: [] },
        });
      }
      if (command.commandId === COMMAND_IDS.listCoachSessions) {
        await this.postMessage({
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
        await this.postMessage({ type: 'browserCapture/installResult', payload: installResult });
      }
      const silentOnSuccess =
        result.ok && SILENT_SUCCESS_COMMAND_IDS.has(command.commandId);
      if (!result.cancelled && !silentOnSuccess) {
        await this.postMessage(
          operationStatusFromCommandResult(command.commandId, command.payload, result),
        );
      }
    } catch (error) {
      const safeMessage = sanitizeErrorSurfaceText(error);
      this.outputChannel.appendLine(`[workbench-panel] message handling failed: ${safeMessage}`);
      await this.postMessage({ type: 'operation/status', payload: { tone: 'error', message: safeMessage } });
    }
  }

  private async deliverStateMessage(message: HostMessage): Promise<boolean> {
    const delivered = await this.postMessage(message);
    if (!delivered) {
      this.outputChannel.appendLine('[workbench-panel] state delivery returned false');
    }
    return delivered;
  }

  private async postMessage(message: HostMessage): Promise<boolean> {
    const panel = this.panel;
    if (!panel) {
      return false;
    }
    if (!this.ready) {
      if (
        message.type === 'ui/restoreView' ||
        message.type === 'ui/coachPrompt' ||
        message.type === 'ui/openReviewQueue' ||
        message.type === 'ui/openResource'
      ) {
        if (this.pendingMessagesBeforeReady.length < 16) {
          this.pendingMessagesBeforeReady.push(message);
        }
      }
      return false;
    }
    try {
      return await panel.webview.postMessage(message);
    } catch (error) {
      this.outputChannel.appendLine(
        `[workbench-panel] postMessage failed: ${sanitizeErrorSurfaceText(error)}`,
      );
      return false;
    }
  }
}
