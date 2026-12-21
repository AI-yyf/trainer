/**
 * Dual-surface routing (Sidebar + Editor Panel) and serialized host-state
 * derivation coalescing for the VS Code extension host.
 */

import type { WorkbenchHost } from '../core/commandContext';
import type { HostMessage } from '../core/types';

/**
 * Interactive single-consumer messages that trigger a prompt submission,
 * composer prefill, or direct navigation. Fanning these out to BOTH the
 * retained sidebar webview and an open editor panel causes duplicate LLM
 * submissions and duplicate prefill receipts.
 */
const SINGLE_SURFACE_MESSAGE_TYPES = new Set<string>([
  'ui/coachPrompt',
  'ui/coachDraftPrefill',
  'ui/openReviewQueue',
  'ui/openResource',
]);

export interface ComposedSidebarSurface {
  show(): Promise<void>;
  syncState(options?: { forceFull?: boolean }): Promise<void>;
  postMessage(message: HostMessage): Promise<void>;
  setRefreshHandler(handler: (() => Promise<void>) | undefined): void;
  adoptOperationScope(): void;
  resolveWebviewUriForPath(filePath: string): string | undefined;
  isVisible(): boolean;
}

export interface ComposedEditorPanelSurface {
  readonly isOpen: boolean;
  open(view?: unknown): Promise<void>;
  reveal(): void;
  collapseToSidebar(): Promise<void>;
  syncState(options?: { forceFull?: boolean }): Promise<void>;
  postHostMessage(message: HostMessage): Promise<boolean>;
  setRefreshHandler?: (handler: (() => Promise<void>) | undefined) => void;
  adoptOperationScope(): void;
  resolveWebviewUriForPath(filePath: string): string | undefined;
  isVisible(): boolean;
}

function preferEditorPanelSurface(
  workbench: ComposedSidebarSurface,
  editorPanel: ComposedEditorPanelSurface,
): boolean {
  return editorPanel.isVisible() || (editorPanel.isOpen && !workbench.isVisible());
}

/**
 * Compose sidebar + editor panel into one `WorkbenchHost` facade that keeps
 * state & stream updates synchronized while routing single-consumer prompts
 * and reveals to the active surface.
 */
export function createComposedWorkbenchHost(
  workbench: ComposedSidebarSurface,
  editorPanel: ComposedEditorPanelSurface,
): WorkbenchHost {
  return {
    show: () => workbench.show(),
    revealActiveSurface: async () => {
      if (preferEditorPanelSurface(workbench, editorPanel)) {
        editorPanel.reveal();
        return;
      }
      await workbench.show();
    },
    syncState: async () => {
      await workbench.syncState();
      await editorPanel.syncState();
    },
    postMessage: async (message) => {
      const msgType =
        message && typeof message === 'object' && 'type' in message
          ? String((message as { type?: unknown }).type ?? '')
          : '';
      if (SINGLE_SURFACE_MESSAGE_TYPES.has(msgType)) {
        if (preferEditorPanelSurface(workbench, editorPanel)) {
          await editorPanel.postHostMessage(message);
        } else {
          await workbench.postMessage(message);
        }
        return;
      }
      await workbench.postMessage(message);
      await editorPanel.postHostMessage(message);
    },
    setRefreshHandler: (handler) => {
      workbench.setRefreshHandler(handler);
      editorPanel.setRefreshHandler?.(handler);
    },
    adoptOperationScope: () => {
      workbench.adoptOperationScope();
      editorPanel.adoptOperationScope();
    },
    resolveWebviewUriForPath: (filePath) =>
      preferEditorPanelSurface(workbench, editorPanel)
        ? editorPanel.resolveWebviewUriForPath(filePath) ?? workbench.resolveWebviewUriForPath(filePath)
        : workbench.resolveWebviewUriForPath(filePath) ?? editorPanel.resolveWebviewUriForPath(filePath),
    openInEditor: (view) => editorPanel.open(view),
    collapseToSidebar: () => editorPanel.collapseToSidebar(),
    isVisible: () => workbench.isVisible() || editorPanel.isVisible(),
  };
}

/**
 * Serialize and coalesce overlapping async host-state derivations so an older
 * in-flight call can never finish later and clobber newer `streamingState`,
 * `sessionId`, or `bootstrap` patches.
 */
export function createSerializedAsyncUpdater(task: () => Promise<void>): () => Promise<void> {
  let activeRun: Promise<void> | undefined;
  let queuedRun: Promise<void> | undefined;

  const startRun = (): Promise<void> => {
    let run: Promise<void> | undefined;
    run = (async () => {
      try {
        await task();
      } finally {
        if (activeRun === run) {
          activeRun = undefined;
        }
      }
    })();
    activeRun = run;
    return run;
  };

  return () => {
    if (!activeRun) {
      return startRun();
    }
    if (!queuedRun) {
      const followUp = activeRun
        .catch(() => undefined)
        .then(() => {
          queuedRun = undefined;
          return startRun();
        });
      queuedRun = followUp;
    }
    return queuedRun;
  };
}
