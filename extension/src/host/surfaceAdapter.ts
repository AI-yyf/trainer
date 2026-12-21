import type * as vscode from 'vscode';
import type { WebviewSyncCursor } from '../../../shared/src/webviewSync';

import type { CommandRegistry } from '../core/commandRegistry';
import type { HostMessage } from '../core/types';
import type { WebviewStateTransport } from '../core/webviewStateTransport';
import type { SidebarOperationScope } from './sidebarOperationScope';

export type WorkbenchSurfaceId = 'sidebar' | 'editor';

/**
 * Minimal per-surface host adapter consumed by the unified CommandBus.
 * Sidebar and Editor Panel differ only in attachment, readiness replay,
 * collapse, and transport delivery — never in command routing or receipts.
 */
export interface SurfaceAdapter {
  readonly surfaceId: WorkbenchSurfaceId;
  readonly logPrefix: string;
  readonly outputChannel: vscode.OutputChannel;
  readonly commandRegistry: CommandRegistry;
  readonly operationScope: SidebarOperationScope;
  isAttached(): boolean;
  onReady(language?: unknown): Promise<void>;
  acknowledgeState(payload: Parameters<WebviewStateTransport['acknowledge']>[0]): void;
  notifyDraftApplied(draftId: string): void;
  setLiveFollow(enabled: boolean): void;
  recordVisibleFacts?(payload: unknown): void;
  collapseToSidebar?(): Promise<void>;
  currentScope(): WebviewSyncCursor;
  transportScope(): WebviewSyncCursor;
  transportMaxRevision(): number;
  syncState(options?: { forceFull?: boolean }): Promise<void>;
  refreshHostAndSync(reason: string, options?: { forceFull?: boolean }): Promise<void>;
  synchronizeAppliedState(): Promise<boolean>;
  onCommandComplete?(): Promise<void>;
  postMessage(message: HostMessage): Promise<void | boolean>;
  deliverMessage(message: HostMessage): Promise<boolean>;
}
