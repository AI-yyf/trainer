/**
 * Visibility recovery for the sidebar webview.
 *
 * Becoming visible must cost nothing when the page is healthy and the host
 * state has not moved: the last incremental delivery is still authoritative.
 * Only a missing html, a lifecycle ack that never came, or a dirty host state
 * may fan out into a rebuild or a refresh.
 *
 * Two timers, deliberately different delays: a short one re-syncs a page that
 * is merely stale (260ms), a longer one rebuilds a page that never acked
 * (1200ms). Both are cleared on dispose, on hide, and before each new schedule.
 */

import * as vscode from 'vscode';

import type { SidebarRenderState } from './sidebarRenderState';

interface SidebarVisibilityHost {
  readonly outputChannel: vscode.OutputChannel;
  currentView(): vscode.WebviewView | undefined;
  readonly render: SidebarRenderState;
  isHostStateDirty(): boolean;
  resetSyncedPayload(): void;
  refreshHostAndSync(reason: string): Promise<void>;
}

export class SidebarVisibilityRecovery {
  private recoveryTimer?: ReturnType<typeof setTimeout>;
  private syncTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly host: SidebarVisibilityHost) {}

  clear(): void {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = undefined;
    }
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = undefined;
    }
  }

  schedule(view: vscode.WebviewView, reason: string): void {
    this.clear();
    this.recoveryTimer = setTimeout(() => {
      void this.recoverIfNeeded(view, reason);
    }, 1200);
    this.syncTimer = setTimeout(() => {
      void this.syncIfNeeded(view, reason);
    }, 260);
  }

  async syncVisibleState(
    view: vscode.WebviewView,
    reason: string,
    forceRefresh = false,
  ): Promise<void> {
    const render = this.host.render;
    const htmlPresent = Boolean(view.webview.html?.trim());
    const lifecycleAge =
      render.lastLifecycleAckAt > 0 ? Date.now() - render.lastLifecycleAckAt : Number.POSITIVE_INFINITY;
    const refreshAge =
      render.lastHtmlRefreshedAt > 0 ? Date.now() - render.lastHtmlRefreshedAt : Number.POSITIVE_INFINITY;
    const stalePendingAck =
      render.awaitingLifecycleAck &&
      refreshAge > 1200 &&
      (render.lastLifecycleAckAt === 0 || lifecycleAge > 1200);
    const shouldRefreshHtml = forceRefresh || !htmlPresent || stalePendingAck;

    if (shouldRefreshHtml) {
      await render.refreshHtml(view, reason);
      // A rebuilt page has an empty store: the full payload is mandatory.
      this.host.resetSyncedPayload();
      await this.host.refreshHostAndSync(reason);
      this.schedule(view, reason);
      return;
    }

    // Healthy page + unchanged host state: visibility itself must not cost a derivation.
    if (!this.host.isHostStateDirty()) {
      this.schedule(view, reason);
      return;
    }

    await this.host.refreshHostAndSync(reason);
    this.schedule(view, reason);
  }

  private async recoverIfNeeded(view: vscode.WebviewView, reason: string): Promise<void> {
    this.recoveryTimer = undefined;
    if (this.host.currentView() !== view || !view.visible) {
      return;
    }

    const render = this.host.render;
    if (!render.awaitingLifecycleAck) {
      return;
    }

    const lifecycleAge = Date.now() - render.lastLifecycleAckAt;
    const refreshAge =
      render.lastHtmlRefreshedAt > 0 ? Date.now() - render.lastHtmlRefreshedAt : Number.POSITIVE_INFINITY;
    if ((render.lastLifecycleAckAt > 0 && lifecycleAge < 1000) || refreshAge < 1000) {
      return;
    }

    this.host.outputChannel.appendLine(
      `[webview] visibility recovery triggered (${reason}); last lifecycle ack age=${lifecycleAge}`,
    );
    await render.refreshHtml(view, `${reason}:recovery`);
    await this.host.refreshHostAndSync(`${reason}:recovery`);
  }

  private async syncIfNeeded(view: vscode.WebviewView, reason: string): Promise<void> {
    this.syncTimer = undefined;
    if (this.host.currentView() !== view || !view.visible) {
      return;
    }
    if (!this.host.isHostStateDirty() && !this.host.render.awaitingLifecycleAck) {
      return;
    }

    try {
      await this.host.refreshHostAndSync(`${reason}:sync`);
    } catch (error) {
      this.host.outputChannel.appendLine(
        `[webview] visibility sync failed: ${
          error instanceof Error ? error.stack ?? error.message : String(error)
        }`,
      );
    }
  }
}
