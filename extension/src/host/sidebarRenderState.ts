/**
 * Render and lifecycle-ack state for the sidebar webview.
 *
 * Owns the one piece of state that decides whether a page is healthy: the
 * html it was last given, and whether it has acknowledged its lifecycle since.
 * A page that has not acked is a page whose store does not exist yet, so a
 * rebuild is mandatory before any incremental sync can land.
 *
 * The host supplies the current view and the "a fresh page needs a full
 * payload" hook, so this module never reaches back into the controller.
 */

import * as vscode from 'vscode';

import { buildWorkbenchHtml } from '../core/webviewContent';
import type { TrainerHostState } from '../core/types';

interface SidebarRenderHost {
  readonly extensionContext: vscode.ExtensionContext;
  readonly outputChannel: vscode.OutputChannel;
  getState(): TrainerHostState;
  currentView(): vscode.WebviewView | undefined;
  /** A rebuilt page starts with an empty store: force the full payload. */
  onFreshPage(): void;
}

export class SidebarRenderState {
  bootstrapNonce = 0;
  awaitingLifecycleAck = false;
  lastLifecycleAckAt = 0;
  lastHtmlRefreshedAt = 0;

  private lastRenderedHtml?: string;
  private htmlRefreshPromise?: Promise<void>;
  private htmlRefreshView?: vscode.WebviewView;

  constructor(private readonly host: SidebarRenderHost) {}

  /**
   * The sidebar pane header IS the VS Code-native "Trainer" identity: the
   * container title in package.json carries it, and a runtime pane title of
   * '' keeps VS Code rendering the container title alone (a non-empty pane
   * title would compose "Trainer: <viewTitle>").
   *
   * VS Code mechanics (verified against the shipped workbench bundle):
   * - The visible sidebar header is the view container title
   *   (`viewsContainers.activitybar[0].title`); the sidebar CSS uppercases it.
   * - For a single-view extension container VS Code merges the view into the
   *   container and composes the header from the pane title:
   *   an empty pane title shows the container title alone; a non-empty pane
   *   title would render "container: viewTitle".
   * - `WebviewView.title` set to `''` is honored exactly: VS Code only falls
   *   back to the manifest view name for non-string values, and it does not
   *   trim the value.
   */
  applyTextFreeViewTitle(webviewView: vscode.WebviewView): void {
    if (webviewView.title !== '') {
      webviewView.title = '';
    }
  }

  /** The page acked its lifecycle: it is live and its store exists. */
  markLifecycleAcked(): void {
    this.lastLifecycleAckAt = Date.now();
    this.awaitingLifecycleAck = false;
  }

  private async buildHtml(view: vscode.WebviewView): Promise<string> {
    this.bootstrapNonce += 1;
    return buildWorkbenchHtml(this.host.extensionContext, view.webview, this.host.getState());
  }

  async refreshHtml(view: vscode.WebviewView, reason: string): Promise<void> {
    if (this.host.currentView() !== view) {
      return;
    }
    if (this.htmlRefreshPromise && this.htmlRefreshView === view) {
      await this.htmlRefreshPromise;
      return;
    }

    const refresh = (async () => {
      const html = await this.buildHtml(view);
      if (this.host.currentView() !== view) {
        return;
      }
      this.lastRenderedHtml = html;
      this.lastLifecycleAckAt = 0;
      this.lastHtmlRefreshedAt = Date.now();
      this.awaitingLifecycleAck = true;
      this.host.onFreshPage();
      view.webview.html = html;
      this.host.outputChannel.appendLine(`[webview] html refreshed (${reason})`);
    })();
    this.htmlRefreshPromise = refresh;
    this.htmlRefreshView = view;
    try {
      await refresh;
    } finally {
      if (this.htmlRefreshPromise === refresh) {
        this.htmlRefreshPromise = undefined;
        this.htmlRefreshView = undefined;
      }
    }
  }

  async ensureRendered(view: vscode.WebviewView, reason: string): Promise<void> {
    const currentHtml = view.webview.html?.trim();
    if (currentHtml) {
      return;
    }
    if (this.lastRenderedHtml?.trim()) {
      await this.refreshHtml(view, `${reason}:cached`);
      this.host.outputChannel.appendLine(`[webview] restored cached html (${reason})`);
      return;
    }
    await this.refreshHtml(view, reason);
  }
}
