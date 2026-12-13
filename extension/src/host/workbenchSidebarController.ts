/**
 * Workbench sidebar surface: the governed single-surface host.
 *
 * This class orchestrates; it does not own the detail. Its collaborators each
 * answer one question:
 *
 * - `./sidebarViewLifecycle` — resolving, revealing and disposing the view.
 * - `./sidebarRenderState` — is the page rendered, and has it acked its
 *   lifecycle since? A page that has not acked has no store yet.
 * - `./sidebarVisibilityRecovery` — becoming visible must cost nothing when
 *   the page is healthy and the host state has not moved.
 * - `./sidebarOperationScope` — every frame a request posts carries the
 *   identity the request was issued against.
 * - `./sidebarOutboundLog` — what has been posted, and what must be replayed
 *   once the page is ready.
 * - `./sidebarCommandDispatch` — what a command result owes the webview.
 *
 * What stays here is the part that is genuinely the surface's own: publishing
 * the ACK-governed state, and rejecting a command whose identity no longer
 * matches the UI scope it claims to come from.
 */

import * as vscode from 'vscode';
import type { WebviewOperationIdentity, WebviewOperationPhase, WebviewSyncCursor } from '../../../shared/src/webviewSync';
import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';

import type { CommandRegistry } from '../core/commandRegistry';
import type { HostMessage, TrainerHostState, TrainerWebviewMessage } from '../core/types';
import { resolveWebviewCommand } from '../core/webviewCommandRouting';
import {
  recordWebviewSync,
  recordWebviewSyncApplied,
  recordWebviewSyncReceipt,
  recordWebviewSyncFailure,
  recordWebviewSyncAttempt,
} from '../core/runtimeMetrics';
import { toBootstrapPayload } from '../core/workbenchData';
import { WebviewStateTransport } from '../core/webviewStateTransport';
import { getRuntimeWorkspaceContext } from '../commands/workspaceContext';
import { outdatedScopeRejectionFrames } from './hostCommandReceipts';
import { SidebarOperationScope } from './sidebarOperationScope';
import { SidebarOutboundLog } from './sidebarOutboundLog';
import { SidebarRenderState } from './sidebarRenderState';
import { SidebarVisibilityRecovery } from './sidebarVisibilityRecovery';
import { dispatchSidebarMessage } from './sidebarCommandDispatch';
import type { SidebarDispatchHost } from './sidebarCommandDispatch';
import {
  isSidebarVisible,
  resolveSidebarView,
  resolveSidebarWebviewUri,
  showSidebar,
} from './sidebarViewLifecycle';
import type { SidebarLifecycleHost } from './sidebarViewLifecycle';

export class WorkbenchSidebarController
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private view?: vscode.WebviewView;
  private liveFollowEnabled = true;
  private refreshHandler?: () => Promise<void>;
  private draftPrefillReceiptHandler?: (draftId: string) => void;
  /**
   * Incremental sync bookkeeping: the host state as last delivered to the
   * webview. Unchanged top-level keys are never re-sent, so a sync after a
   * tiny state change ships a small `state/patch` instead of the full
   * bootstrap.
   */
  private lastSeenHostState?: TrainerHostState;
  private readonly stateTransport: WebviewStateTransport;
  private readonly operationScope = new SidebarOperationScope();
  private readonly outboundLog = new SidebarOutboundLog();
  private readonly render: SidebarRenderState;
  private readonly visibility: SidebarVisibilityRecovery;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionContext: vscode.ExtensionContext,
    private readonly commandRegistry: CommandRegistry,
    private readonly getState: () => TrainerHostState,
    private readonly outputChannel: vscode.OutputChannel,
    private readonly onFirstSurfaceOpen?: () => void,
  ) {
    this.render = new SidebarRenderState({
      extensionContext: this.extensionContext,
      outputChannel: this.outputChannel,
      getState: () => this.getState(),
      currentView: () => this.view,
      onFreshPage: () => this.resetSyncedPayload(),
    });
    this.visibility = new SidebarVisibilityRecovery({
      outputChannel: this.outputChannel,
      currentView: () => this.view,
      render: this.render,
      isHostStateDirty: () => this.isHostStateDirty(),
      resetSyncedPayload: () => this.resetSyncedPayload(),
      refreshHostAndSync: (reason) => this.refreshHostAndSync(reason),
    });
    this.stateTransport = new WebviewStateTransport({
      send: async (message) => {
        recordWebviewSync({ full: message.sync.baseRevision === 0, bytes: JSON.stringify(message).length });
        // The state transport is deliberately schema-agnostic: it diffs generic
        // record payloads, so its delivery is typed at this hand-off.
        const delivered = await this.deliverMessage(message as HostMessage);
        if (!delivered) recordWebviewSyncFailure();
        return delivered;
      },
      received: recordWebviewSyncReceipt,
      attempt: recordWebviewSyncAttempt,
      acknowledged: (hostState, elapsedMs) => {
        this.lastSeenHostState = hostState as TrainerHostState;
        if (elapsedMs >= 0) recordWebviewSyncApplied(elapsedMs);
      },
      status: (status, generation) => {
        if (status === 'stale') {
          this.outputChannel.appendLine('[webview] state apply acknowledgement exhausted; waiting for recovery');
          void this.deliverMessage({ type: 'state/syncStatus', payload: { status, generation } });
        }
      },
    });
  }

  // --- collaborator-facing surface -------------------------------------------------

  /**
   * The narrow view of this controller the dispatcher is allowed to see. Built
   * per message so a handler installed later (draft receipt, refresh handler)
   * is never captured stale.
   */
  private dispatchHost(): SidebarDispatchHost {
    return {
      outputChannel: this.outputChannel,
      commandRegistry: this.commandRegistry,
      render: this.render,
      outboundLog: this.outboundLog,
      operationScope: this.operationScope,
      draftPrefillReceiptHandler: this.draftPrefillReceiptHandler,
      hasView: () => Boolean(this.view),
      setLiveFollow: (enabled) => { this.liveFollowEnabled = enabled; },
      resolveCommand: (message) => this.resolveCommand(message),
      currentScope: () => this.currentScope(),
      acknowledgeState: (payload) => this.stateTransport.acknowledge(payload),
      syncState: (options) => this.syncState(options),
      refreshHostAndSync: (reason, options) => this.refreshHostAndSync(reason, options),
      synchronizeAppliedState: () => this.synchronizeAppliedState(),
      postMessage: (message) => this.postMessage(message),
      deliverMessage: (message) => this.deliverMessage(message),
    };
  }

  /** The narrow view the view-lifecycle module is allowed to see. */
  private lifecycleHost(): SidebarLifecycleHost {
    return {
      extensionContext: this.extensionContext,
      outputChannel: this.outputChannel,
      render: this.render,
      visibility: this.visibility,
      setView: (view) => { this.view = view; },
      currentView: () => this.view,
      resetSyncedPayload: () => this.resetSyncedPayload(),
      syncState: (options) => this.syncState(options),
      handleMessage: (message) => this.handleMessage(message),
      onFirstSurfaceOpen: () => { this.onFirstSurfaceOpen?.(); },
    };
  }

  private resolveCommand(
    message: TrainerWebviewMessage,
  ): { commandId: string; payload?: unknown } | undefined {
    return resolveWebviewCommand(message);
  }

  // --- public surface --------------------------------------------------------------

  /** True while the sidebar webview is visible (drives visibility-gated polling). */
  isVisible(): boolean {
    return isSidebarVisible(this.lifecycleHost());
  }

  async show(): Promise<void> {
    await showSidebar(this.lifecycleHost());
  }

  async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    await resolveSidebarView(this.lifecycleHost(), webviewView);
  }

  resolveWebviewUriForPath(filePath: string): string | undefined {
    return resolveSidebarWebviewUri(this.lifecycleHost(), filePath);
  }

  async syncState(options?: { forceFull?: boolean }): Promise<void> {
    if (!this.view) {
      return;
    }

    await this.render.ensureRendered(this.view, 'syncState');
    await this.postIncrementalPatch(options);
  }

  async syncLiveContext(): Promise<void> {
    if (!this.view || !this.liveFollowEnabled) {
      return;
    }

    await this.postIncrementalPatch();
  }

  /**
   * Ship only the top-level bootstrap keys that actually changed since the
   * last successful delivery. Reference equality gives an O(1) fast path per
   * key (host state is rebuilt immutably); a serialized fingerprint guards
   * against equal-content rebuilds.
   */
  private async postIncrementalPatch(options?: { forceFull?: boolean }): Promise<void> {
    const hostState = this.getState();
    const payload = toBootstrapPayload(hostState) as unknown as Record<string, unknown>;
    await this.stateTransport.publish({
      payload,
      hostState,
      workspaceId: getRuntimeWorkspaceContext({ getHostState: () => hostState }).workspaceId,
      sessionId: hostState.sessionId ?? '',
      runtimeGeneration: payload.runtimeDataGeneration,
    }, options?.forceFull === true);
  }

  private resetSyncedPayload(): void {
    this.stateTransport.reset();
    this.lastSeenHostState = undefined;
  }

  private isHostStateDirty(): boolean {
    return this.lastSeenHostState !== this.getState();
  }

  async postMessage(message: HostMessage): Promise<void> {
    // All state publications use the ACK-governed transport, including callers
    // that formerly posted unversioned patches directly through CommandContext.
    if (message && typeof message === 'object' && 'type' in message &&
        (message.type === 'bootstrap' || message.type === 'state/patch')) {
      await this.syncState({ forceFull: message.type === 'bootstrap' });
      return;
    }
    await this.deliverMessage(message);
  }

  async deliverMessage(message: HostMessage): Promise<boolean> {
    const view = this.view;
    if (!view) return false;
    try {
      await this.render.ensureRendered(view, 'postMessage');
      if (this.view !== view) return false;
      const record = message && typeof message === 'object' ? message as Record<string, unknown> : undefined;
      const operation = this.operationScope.current();
      const stateMessage = record?.type === 'bootstrap' || record?.type === 'state/patch' || record?.type === 'state/syncStatus';
      // The identity is copied: a request may move to another conversation
      // mid-flight (adoptOperationScope), and frames already posted, or queued
      // until the webview is ready, keep the identity they were posted with.
      const scopedMessage = record && !stateMessage && (operation || record.scope) ? { ...record,
        scope: record.scope ?? (operation ? { ...operation, ...this.currentScope(), messageId: '' } : this.currentScope()),
        ...(operation && !record.operation ? { operation: { ...operation } } : {}),
      } : message;
      this.outboundLog.queueRestoreUntilReady(scopedMessage, this.render.awaitingLifecycleAck);
      this.outboundLog.record(scopedMessage);
      const delivered = await view.webview.postMessage(scopedMessage);
      if (!delivered) this.outputChannel.appendLine('[webview] postMessage returned false');
      return delivered;
    } catch (error) {
      this.outputChannel.appendLine(`[webview] postMessage failed: ${sanitizeErrorSurfaceText(error)}`);
      return false;
    }
  }

  dispose(): void {
    this.visibility.clear();
    this.stateTransport.dispose();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.view = undefined;
  }

  setRefreshHandler(handler: (() => Promise<void>) | undefined): void {
    this.refreshHandler = handler;
  }

  /**
   * Applied receipt for `ui/coachDraftPrefill`: the browser-capture runtime
   * resolves its delivery wait with this callback.
   */
  setDraftPrefillReceiptHandler(handler: ((draftId: string) => void) | undefined): void {
    this.draftPrefillReceiptHandler = handler;
  }

  getDebugSnapshot(): {
    bootstrapNonce: number;
    awaitingLifecycleAck: boolean;
    lastLifecycleAckAt: number;
    liveFollowEnabled: boolean;
    viewVisible: boolean;
    lastPostedMessageType?: string;
    recentOutboundMessageTypes: string[];
    lastRestorePayload?: unknown;
    lastOperationStatusPayload?: unknown;
    lastVisibleFactsPayload?: unknown;
    stateSync: WebviewStateTransport['debug'];
  } {
    return {
      stateSync: this.stateTransport.debug,
      bootstrapNonce: this.render.bootstrapNonce,
      awaitingLifecycleAck: this.render.awaitingLifecycleAck,
      lastLifecycleAckAt: this.render.lastLifecycleAckAt,
      liveFollowEnabled: this.liveFollowEnabled,
      viewVisible: this.view?.visible === true,
      ...this.outboundLog.snapshot(),
    };
  }

  currentScope(): WebviewSyncCursor {
    const state = this.getState();
    return { ...this.stateTransport.scope, messageId: '',
      workspaceId: getRuntimeWorkspaceContext({ getHostState: () => state }).workspaceId,
      sessionId: state.sessionId ?? '',
    };
  }

  adoptOperationScope(): void {
    this.operationScope.adopt(this.currentScope());
  }

  private async handleMessage(message: TrainerWebviewMessage): Promise<void> {
    const command = this.resolveCommand(message);
    const identity = message.operation && command ? { ...message.operation, commandId: command.commandId } : undefined;
    if (!identity) { await dispatchSidebarMessage(this.dispatchHost(), message); return; }
    const transportScope = this.stateTransport.scope;
    const scope =
      transportScope.generation > 0
        ? transportScope
        : this.currentScope();
    if (!/^[a-z0-9-]{1,128}$/i.test(identity.requestId)) return;
    const maxKnownRevision = Math.max(scope.revision, this.stateTransport.debug.revision);
    if (identity.generation !== scope.generation ||
        identity.workspaceId !== scope.workspaceId || identity.sessionId !== scope.sessionId ||
        identity.revision > maxKnownRevision) {
      this.outputChannel.appendLine('[webview] ignored command from an outdated UI scope');
      // Rejecting before execution still needs a terminal response for the
      // originating UI. Keep its old identity so a newer session cannot
      // mistake this rejection for one of its own operation outcomes.
      await this.postOperationPhase(identity, 'interrupted');
      for (const frame of outdatedScopeRejectionFrames(identity, command)) {
        await this.deliverMessage(frame);
      }
      await this.syncState({ forceFull: true });
      return;
    }
    if (this.operationScope.has(identity.requestId)) return;
    await this.operationScope.run(identity, async () => {
      await this.postOperationPhase(identity, 'pending');
      await this.postOperationPhase(identity, 'running');
      await dispatchSidebarMessage(this.dispatchHost(), message);
      if (this.operationScope.isUnsettled(identity.requestId)) {
        await this.postOperationPhase(identity, 'succeeded');
      }
    });
  }

  private postOperationPhase(identity: WebviewOperationIdentity, phase: WebviewOperationPhase): Promise<void> {
    return this.operationScope.postPhase(identity, phase, (frame) => this.postMessage(frame));
  }

  private async synchronizeAppliedState(): Promise<boolean> {
    await this.syncState();
    return this.stateTransport.whenApplied();
  }

  private async refreshHostAndSync(
    reason: string,
    options?: { forceFull?: boolean },
  ): Promise<void> {
    if (!this.view) {
      return;
    }
    await this.render.ensureRendered(this.view, reason);
    if (this.refreshHandler) {
      try {
        await this.refreshHandler();
      } catch (error) {
        this.outputChannel.appendLine(
          `[webview] refresh handler failed (${reason}): ${
            error instanceof Error ? error.stack ?? error.message : String(error)
          }`,
        );
      }
    }
    // A refresh re-derives host state and ships one incremental patch; the
    // full payload is reserved for fresh webviews and explicit repair
    // requests (request/bootstrap).
    await this.syncState(options);
  }
}
