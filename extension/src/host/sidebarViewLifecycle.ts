/**
 * View ownership for the sidebar surface.
 *
 * Resolving the view, revealing it, and the two questions that only the view
 * can answer (is it visible, what URI does a file path map to). Everything
 * else about the surface is the controller's: this module never publishes
 * state and never runs a command.
 *
 * The text-free pane title is re-asserted on every visibility change, not
 * only at resolve: VS Code can re-resolve a visible view with the manifest
 * default title, and a non-empty pane title composes "Trainer: <viewTitle>".
 */

import * as vscode from 'vscode';

import { TRAINER_SIDEBAR_VIEW_ID } from '../core/constants';
import type { TrainerHostState, TrainerWebviewMessage } from '../core/types';
import { formatRuntimeMetrics, recordWebviewVisibilityShow, snapshotRuntimeMetrics } from '../core/runtimeMetrics';
import { syncWebviewLocalResourceRoots, type SidebarRenderState } from './sidebarRenderState';
import type { SidebarVisibilityRecovery } from './sidebarVisibilityRecovery';

export interface SidebarLifecycleHost {
  readonly extensionContext: vscode.ExtensionContext;
  readonly outputChannel: vscode.OutputChannel;
  readonly render: SidebarRenderState;
  readonly visibility: SidebarVisibilityRecovery;
  getState?: () => TrainerHostState;
  setView(view: vscode.WebviewView | undefined): void;
  currentView(): vscode.WebviewView | undefined;
  resetSyncedPayload(): void;
  syncState(options?: { forceFull?: boolean }): Promise<void>;
  handleMessage(message: TrainerWebviewMessage): Promise<void>;
  onFirstSurfaceOpen(): void;
}

/** True while the sidebar webview is visible (drives visibility-gated polling). */
export function isSidebarVisible(host: SidebarLifecycleHost): boolean {
  return host.currentView()?.visible === true;
}

export function resolveSidebarWebviewUri(host: SidebarLifecycleHost, filePath: string): string | undefined {
  const view = host.currentView();
  if (!view) {
    return undefined;
  }
  try {
    if (host.getState) {
      syncWebviewLocalResourceRoots(view.webview, host.extensionContext.extensionUri, host.getState(), filePath);
    }
    return view.webview.asWebviewUri(vscode.Uri.file(filePath)).toString();
  } catch {
    return undefined;
  }
}

export async function showSidebar(host: SidebarLifecycleHost): Promise<void> {
  await vscode.commands.executeCommand('workbench.view.extension.trainer');
  try {
    await vscode.commands.executeCommand(`${TRAINER_SIDEBAR_VIEW_ID}.focus`);
  } catch {
    // Some VS Code builds do not expose the generated focus command consistently.
  }
  const view = host.currentView();
  if (view) {
    try {
      await host.render.ensureRendered(view, 'show()');
      host.outputChannel.appendLine('[webview] show() ensured html');
    } catch (error) {
      host.outputChannel.appendLine(
        `[webview] show() refresh failed: ${
          error instanceof Error ? error.stack ?? error.message : String(error)
        }`,
      );
    }
  }
  await host.syncState();
}

export async function resolveSidebarView(
  host: SidebarLifecycleHost,
  webviewView: vscode.WebviewView,
): Promise<void> {
  host.outputChannel.appendLine('[webview] resolve start');
  try {
    host.setView(webviewView);
    host.render.applyTextFreeViewTitle(webviewView);
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [host.extensionContext.extensionUri],
    };

    webviewView.onDidDispose(() => {
      host.visibility.clear();
      if (host.currentView() === webviewView) {
        host.setView(undefined);
        host.resetSyncedPayload();
      }
    });

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        host.render.applyTextFreeViewTitle(webviewView);
        // Phase-A metric: a show must never fan out into provider, catalog,
        // or engine work. The counters make regressions measurable.
        recordWebviewVisibilityShow();
        host.outputChannel.appendLine(
          `[webview] visible -> rehydrating state ${formatRuntimeMetrics(snapshotRuntimeMetrics())}`,
        );
        void host.visibility.syncVisibleState(webviewView, 'visibility');
        return;
      }
      host.visibility.clear();
    });

    webviewView.webview.onDidReceiveMessage((message: TrainerWebviewMessage) => {
      void host.handleMessage(message);
    });

    await host.render.refreshHtml(webviewView, 'resolve');
    host.outputChannel.appendLine('[webview] html ready');

    await host.syncState({ forceFull: true });
    host.outputChannel.appendLine('[webview] bootstrap posted');
    host.onFirstSurfaceOpen();
  } catch (error) {
    host.outputChannel.appendLine(
      `[webview] resolve failed: ${
        error instanceof Error ? error.stack ?? error.message : String(error)
      }`,
    );
    throw error;
  }
}
