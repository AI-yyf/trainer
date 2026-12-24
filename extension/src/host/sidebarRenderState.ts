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

import * as path from 'path';
import * as vscode from 'vscode';

import { buildWorkbenchHtml } from '../core/webviewContent';
import type { TrainerHostState } from '../core/types';

function isPosixAbsoluteOnWin32(value: string): boolean {
  return process.platform === 'win32' && value.startsWith('/') && !value.startsWith('//');
}

function normalizeLocalRootPath(value: string): string {
  return isPosixAbsoluteOnWin32(value) ? path.posix.normalize(value) : path.resolve(value);
}

function localRootKey(value: string): string {
  const normalized = normalizeLocalRootPath(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function addUniqueFileRoot(roots: vscode.Uri[], seen: Set<string>, candidate?: string): void {
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  if (!trimmed || !path.isAbsolute(trimmed) || typeof vscode.Uri?.file !== 'function') {
    return;
  }
  const normalized = normalizeLocalRootPath(trimmed);
  const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  if (seen.has(key)) {
    return;
  }
  seen.add(key);
  roots.push(vscode.Uri.file(normalized));
}

/**
 * Compute every local root a Trainer webview may legitimately load media from:
 * the extension bundle, `<LibraryRoot>` / sandbox roots, managed data folder,
 * active workspace folders, and the parent directory of an explicitly resolved asset.
 */
export function collectWebviewLocalResourceRoots(
  extensionUri: vscode.Uri,
  state: TrainerHostState,
  extraFilePath?: string,
): vscode.Uri[] {
  const roots: vscode.Uri[] = [];
  const seen = new Set<string>();
  const extKey = extensionUri.fsPath ? localRootKey(extensionUri.fsPath) : extensionUri.toString();
  seen.add(extKey);
  roots.push(extensionUri);

  const sandbox = state.bootstrap?.memory?.sandboxState;
  const managed = state.bootstrap?.memory?.workspace?.resourceSandbox;
  const admission = state.bootstrap?.memory?.workspace?.trainerWorkspace;
  const candidates: Array<string | undefined> = [
    sandbox?.rootPath,
    sandbox?.sandboxRootPath,
    sandbox?.sandboxRoot,
    sandbox?.workspaceRootPath,
    sandbox?.activeWorkspaceRoot,
    ...(sandbox?.managedRoots ?? []),
    managed?.effectivePath,
    managed?.configuredPath,
    managed?.userLibraryRoot,
    admission?.rootPath,
    state.workspace?.workspaceFolder,
    state.workspace?.activeWorkspaceRoot,
  ];
  const previewPath = state.bootstrap?.memory?.sandboxPreview?.path;
  if (typeof previewPath === 'string' && path.isAbsolute(previewPath.trim())) {
    const trimmed = previewPath.trim();
    candidates.push(isPosixAbsoluteOnWin32(trimmed) ? path.posix.dirname(trimmed) : path.dirname(trimmed));
  }
  if (typeof extraFilePath === 'string' && path.isAbsolute(extraFilePath.trim())) {
    const trimmed = extraFilePath.trim();
    candidates.push(isPosixAbsoluteOnWin32(trimmed) ? path.posix.dirname(trimmed) : path.dirname(trimmed));
  }
  for (const folder of vscode.workspace?.workspaceFolders ?? []) {
    if (folder?.uri?.scheme === 'file' && folder.uri.fsPath) {
      candidates.push(folder.uri.fsPath);
    }
  }
  for (const candidate of candidates) {
    addUniqueFileRoot(roots, seen, candidate);
  }
  return roots;
}

/** Expand `webview.options.localResourceRoots` whenever new library/workspace roots appear. */
export function syncWebviewLocalResourceRoots(
  webview: vscode.Webview | undefined,
  extensionUri: vscode.Uri,
  state: TrainerHostState,
  extraFilePath?: string,
): void {
  if (!webview) {
    return;
  }
  try {
    const nextRoots = collectWebviewLocalResourceRoots(extensionUri, state, extraFilePath);
    const currentRoots = Array.isArray(webview.options?.localResourceRoots)
      ? webview.options.localResourceRoots
      : [];
    const currentKeys = new Set(
      currentRoots.map((uri) => (uri.fsPath ? localRootKey(uri.fsPath) : uri.toString())),
    );
    const needsUpdate = nextRoots.some((uri) => {
      const key = uri.fsPath ? localRootKey(uri.fsPath) : uri.toString();
      return !currentKeys.has(key);
    });
    if (!needsUpdate) {
      return;
    }
    const merged = [...currentRoots];
    for (const uri of nextRoots) {
      const key = uri.fsPath ? localRootKey(uri.fsPath) : uri.toString();
      if (!currentKeys.has(key)) {
        currentKeys.add(key);
        merged.push(uri);
      }
    }
    webview.options = {
      ...(webview.options ?? {}),
      enableScripts: true,
      localResourceRoots: merged,
    };
  } catch {
    // Minimal test stubs may expose read-only webview.options.
  }
}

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
      syncWebviewLocalResourceRoots(view.webview, this.host.extensionContext.extensionUri, this.host.getState());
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
    syncWebviewLocalResourceRoots(view.webview, this.host.extensionContext.extensionUri, this.host.getState());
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
