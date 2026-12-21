/**
 * Workbench editor panel: the full-width second surface.
 *
 * The same webview bundle, bootstrap payload, command registry, operation
 * scope and ACK-governed state transport as the sidebar view, hosted in an
 * editor tab (`vscode.window.createWebviewPanel`, column Active).
 */

import * as vscode from 'vscode';
import type { WebviewSyncCursor } from '../../../shared/src/webviewSync';
import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';

import { WORKBENCH_VIEW_TYPE } from '../core/constants';
import { buildWorkbenchHtml } from '../core/webviewContent';
import { collectWebviewLocalResourceRoots, syncWebviewLocalResourceRoots } from './sidebarRenderState';
import type { CommandRegistry } from '../core/commandRegistry';
import type {
  HostMessage,
  TrainerHostState,
  TrainerWebviewMessage,
} from '../core/types';
import { toBootstrapPayload } from '../core/workbenchData';
import { WebviewStateTransport } from '../core/webviewStateTransport';
import { getRuntimeWorkspaceContext } from '../commands/workspaceContext';
import { SidebarOperationScope } from './sidebarOperationScope';
import { dispatchSurfaceMessage } from './commandBus';
import type { SurfaceAdapter } from './surfaceAdapter';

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

const PRE_READY_QUEUE_TYPES = new Set<string>([
  'ui/restoreView',
  'ui/coachPrompt',
  'ui/coachDraftPrefill',
  'ui/openReviewQueue',
  'ui/openResource',
]);

export function normalizeWorkbenchPanelView(value: unknown): WorkbenchPanelView | undefined {
  return typeof value === 'string' && (WORKBENCH_PANEL_VIEWS as readonly string[]).includes(value)
    ? (value as WorkbenchPanelView)
    : undefined;
}

export class WorkbenchEditorPanel implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  private ready = false;
  private liveFollowEnabled = true;
  private pendingFocusView?: WorkbenchPanelView;
  private focusedView: WorkbenchPanelView = 'coach';
  private pendingMessagesBeforeReady: HostMessage[] = [];
  private disposed = false;
  private refreshHandler?: () => Promise<void>;
  private draftPrefillReceiptHandler?: (draftId: string) => void;
  private readonly operationScope = new SidebarOperationScope();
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
          void this.postMessage({ type: 'state/syncStatus', payload: { status, generation } });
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

  reveal(): void {
    if (!this.panel || this.disposed) return;
    try {
      this.panel.reveal(this.panel.viewColumn ?? vscode.ViewColumn.Active);
    } catch {
      // A panel in the process of being disposed is replaced on the next open.
    }
  }

  resolveWebviewUriForPath(filePath: string): string | undefined {
    if (!this.panel) {
      return undefined;
    }
    try {
      syncWebviewLocalResourceRoots(this.panel.webview, this.extensionContext.extensionUri, this.getState(), filePath);
      return this.panel.webview.asWebviewUri(vscode.Uri.file(filePath)).toString();
    } catch {
      return undefined;
    }
  }

  adoptOperationScope(): void {
    this.operationScope.adopt(this.currentScope());
  }

  currentScope(): WebviewSyncCursor {
    const state = this.getState();
    return {
      ...this.stateTransport.scope,
      messageId: '',
      workspaceId: getRuntimeWorkspaceContext({ getHostState: () => state }).workspaceId,
      sessionId: state.sessionId ?? '',
    };
  }

  async open(view?: unknown): Promise<void> {
    if (this.disposed) return;
    this.onFirstSurfaceOpen?.();
    const target = normalizeWorkbenchPanelView(view) ?? 'coach';
    this.focusedView = target;

    if (!this.panel) {
      const panel = vscode.window.createWebviewPanel(WORKBENCH_VIEW_TYPE, 'Trainer', vscode.ViewColumn.Active, {
        enableScripts: true,
        localResourceRoots: collectWebviewLocalResourceRoots(this.extensionContext.extensionUri, this.getState()),
        retainContextWhenHidden: true,
      });
      await this.attachPanel(panel, target, 'opening editor surface');
      return;
    }

    this.reveal();
    await this.focusView(target);
    await this.syncState();
  }

  /** Restore an editor panel serialized across VS Code window reload. */
  async revive(panel: vscode.WebviewPanel, state?: unknown): Promise<void> {
    if (this.disposed) {
      panel.dispose();
      return;
    }
    if (this.panel && this.panel !== panel) {
      this.panel.dispose();
    }
    const rawView = state && typeof state === 'object' ? (state as { activeView?: unknown; view?: unknown }).activeView ?? (state as { view?: unknown }).view : undefined;
    const target = normalizeWorkbenchPanelView(rawView) ?? 'coach';
    this.focusedView = target;
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: collectWebviewLocalResourceRoots(this.extensionContext.extensionUri, this.getState()),
    };
    this.onFirstSurfaceOpen?.();
    await this.attachPanel(panel, target, 'restoring serialized editor surface');
  }

  private async attachPanel(panel: vscode.WebviewPanel, target: WorkbenchPanelView, reason: string): Promise<void> {
    this.panel = panel;
    this.ready = false;
    this.pendingFocusView = target;
    this.pendingMessagesBeforeReady = [];

    panel.onDidDispose(() => {
      if (this.panel === panel) {
        this.panel = undefined;
        this.ready = false;
        this.pendingFocusView = undefined;
        this.pendingMessagesBeforeReady = [];
      }
      this.stateTransport.reset();
    });
    panel.onDidChangeViewState(() => {
      if (panel.active || panel.visible) void this.syncState();
    });
    panel.webview.onDidReceiveMessage((message: TrainerWebviewMessage) => {
      void this.handleMessage(message);
    });
    this.outputChannel.appendLine(`[workbench-panel] ${reason}`);
    try {
      panel.webview.html = await buildWorkbenchHtml(this.extensionContext, panel.webview, this.getState(), { surface: 'editor' });
    } catch (error) {
      this.outputChannel.appendLine(`[workbench-panel] html build failed: ${sanitizeErrorSurfaceText(error)}`);
    }
  }

  setRefreshHandler(handler: (() => Promise<void>) | undefined): void {
    this.refreshHandler = handler;
  }

  /** Dispose the editor surface and return to the governed sidebar view. */
  async collapseToSidebar(): Promise<void> {
    this.outputChannel.appendLine('[workbench-panel] collapsing back to the sidebar');
    this.panel?.dispose();
    this.panel = undefined;
    this.ready = false;
    this.pendingMessagesBeforeReady = [];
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
    syncWebviewLocalResourceRoots(this.panel.webview, this.extensionContext.extensionUri, this.getState());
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

  async syncLiveContext(): Promise<void> {
    if (!this.isVisible() || !this.liveFollowEnabled) {
      return;
    }
    await this.syncState();
  }

  dispose(): void {
    this.disposed = true;
    this.pendingMessagesBeforeReady = [];
    this.panel?.dispose();
    this.panel = undefined;
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  /**
   * Deliver a host-authored message to the open panel. State messages stay on
   * the ACK-governed transport so delta revisions can never drift.
   */
  async postHostMessage(message: HostMessage): Promise<boolean> {
    if (
      message &&
      typeof message === 'object' &&
      'type' in message &&
      (message.type === 'bootstrap' || message.type === 'state/patch')
    ) {
      await this.syncState({ forceFull: message.type === 'bootstrap' });
      return Boolean(this.panel && this.ready);
    }
    return this.postMessage(message);
  }

  private async focusView(view: WorkbenchPanelView): Promise<void> {
    if (!this.ready) {
      this.pendingFocusView = view;
      return;
    }
    await this.postMessage({ type: 'ui/restoreView', payload: { activeView: view } });
  }

  private surfaceAdapter(): SurfaceAdapter {
    return {
      surfaceId: 'editor',
      logPrefix: '[workbench-panel]',
      outputChannel: this.outputChannel,
      commandRegistry: this.commandRegistry,
      operationScope: this.operationScope,
      isAttached: () => Boolean(this.panel),
      onReady: async () => {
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
      },
      acknowledgeState: (payload) => this.stateTransport.acknowledge(payload),
      notifyDraftApplied: (draftId) => this.draftPrefillReceiptHandler?.(draftId),
      setLiveFollow: (enabled) => {
        this.liveFollowEnabled = enabled;
      },
      collapseToSidebar: () => this.collapseToSidebar(),
      currentScope: () => this.currentScope(),
      transportScope: () => this.stateTransport.scope,
      transportMaxRevision: () => this.stateTransport.debug.revision,
      syncState: (options) => this.syncState(options),
      refreshHostAndSync: async (_reason, options) => {
        if (this.refreshHandler) {
          await this.refreshHandler();
        } else {
          await this.onCommandComplete?.();
        }
        await this.syncState(options);
      },
      synchronizeAppliedState: async () => {
        await this.syncState();
        return this.stateTransport.whenApplied();
      },
      onCommandComplete: async () => {
        await this.onCommandComplete?.();
      },
      postMessage: (message) => this.postMessage(message),
      deliverMessage: (message) => this.postMessage(message),
    };
  }

  private async handleMessage(message: TrainerWebviewMessage): Promise<void> {
    await dispatchSurfaceMessage(this.surfaceAdapter(), message);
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
    const record =
      message && typeof message === 'object' ? (message as Record<string, unknown>) : undefined;
    const operation = this.operationScope.current();
    const stateMessage =
      record?.type === 'bootstrap' ||
      record?.type === 'state/patch' ||
      record?.type === 'state/syncStatus';
    const scopedMessage =
      record && !stateMessage && (operation || record.scope)
        ? {
            ...record,
            scope:
              record.scope ??
              (operation ? { ...operation, ...this.currentScope(), messageId: '' } : this.currentScope()),
            ...(operation && !record.operation ? { operation: { ...operation } } : {}),
          }
        : message;
    if (!this.ready) {
      const msgType = typeof record?.type === 'string' ? record.type : '';
      if (PRE_READY_QUEUE_TYPES.has(msgType)) {
        if (this.pendingMessagesBeforeReady.length < 16) {
          this.pendingMessagesBeforeReady.push(scopedMessage as HostMessage);
        }
      }
      return false;
    }
    try {
      return await panel.webview.postMessage(scopedMessage);
    } catch (error) {
      this.outputChannel.appendLine(
        `[workbench-panel] postMessage failed: ${sanitizeErrorSurfaceText(error)}`,
      );
      return false;
    }
  }
}
