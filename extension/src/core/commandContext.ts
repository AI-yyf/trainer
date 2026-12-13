import type * as vscode from 'vscode';

import type { ProviderConfigStore } from '../provider/providerConfigStore';
import type { TrainerTestController } from '../testing/testController';
import type { SidecarHttpClient } from './httpClient';
import type { SidecarProcessManager } from './sidecarProcessManager';
import type { BootstrapData, HostMessage, TrainerHostState } from './types';
import type { WorkspaceTrustGuard } from './workspaceTrust';
import type { TrainerWorkspaceService } from './trainerWorkspaceService';
import type { TrainerStreamingState } from '../../../shared/src/protocol';
import type { WorkspaceGateway } from '../workspace/workspaceGateway';
import type { BrowserCaptureRuntime } from '../browserCapture/runtime';

export interface TrainerRuntimeWorkspaceContext {
  workspaceId: string;
  canonicalProjectPath?: string;
  rootId?: string;
  projectId?: string;
  contextId?: string;
  legacyWorkspaceId?: string;
}

export interface WorkbenchHost {
  show(): Promise<void>;
  /** Reveal whichever workbench surface is already active (editor panel if open/visible, else sidebar). */
  revealActiveSurface?(): Promise<void>;
  syncState(): Promise<void>;
  postMessage(message: HostMessage): Promise<void>;
  setRefreshHandler(handler: (() => Promise<void>) | undefined): void;
  resolveWebviewUriForPath?(filePath: string): string | undefined;
  /** Open a workbench view full width in an editor tab (trainer.view.openInEditor). */
  openInEditor?(view: string): Promise<void>;
  /** Dispose the editor panel and reveal the sidebar view again. */
  collapseToSidebar?(): Promise<void>;
  /** True while any workbench surface (sidebar or editor panel) is visible. */
  isVisible?(): boolean;
  /**
   * Call right after this request moved the UI to another conversation
   * (restore, new chat, branch): what it posts from then on is stamped with
   * the conversation it moved to, so the webview does not drop it as outdated.
   */
  adoptOperationScope?(): void;
}

export interface CommandContext {
  extensionContext: vscode.ExtensionContext;
  outputChannel: vscode.OutputChannel;
  providerStore: ProviderConfigStore;
  sidecarClient: SidecarHttpClient;
  sidecarManager: SidecarProcessManager;
  trustGuard: WorkspaceTrustGuard;
  trainerWorkspace: TrainerWorkspaceService;
  workspaceGateway: WorkspaceGateway;
  tests: TrainerTestController;
  workbench: WorkbenchHost;
  getHostState(): TrainerHostState;
  patchWorkbenchData(patch: Partial<BootstrapData>): Promise<void>;
  getStreamingState(): TrainerStreamingState;
  setStreamingState(streamingState: TrainerStreamingState): Promise<void>;
  getSessionId(): string | undefined;
  setSessionId(sessionId: string | undefined): Promise<void>;
  /** Drop the stale-while-revalidate snapshot for this workspace. */
  clearBootstrapCache?(): Promise<void>;
  /**
   * Browser-capture runtime (pairing ledger, pending-draft poller, deep-link
   * handler). Present once the extension host has wired it; commands fall back
   * to a per-context session when it is absent.
   */
  browserCapture?: BrowserCaptureRuntime;
}
