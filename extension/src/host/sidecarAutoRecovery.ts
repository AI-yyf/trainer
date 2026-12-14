import * as vscode from 'vscode';

import { STORAGE_KEYS } from '../core/constants';
import type { SidecarStatus } from '../core/types';
import type { WorkspaceTrustGuard } from '../core/workspaceTrust';

const RECOVERY_BACKOFF_MS = [1_000, 2_500, 5_000] as const;
const RECOVERY_WINDOW_MS = 60_000;
const MAX_RECOVERY_ATTEMPTS_PER_WINDOW = 3;

export interface UnexpectedSidecarExitRecoveryOptions {
  isTrusted: () => boolean;
  isSurfaceVisible: () => boolean;
  ensureRunning: () => Promise<SidecarStatus>;
  onLog?: (line: string) => void;
  backoffMs?: readonly number[];
  windowMs?: number;
  maxAttemptsPerWindow?: number;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeoutFn?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface UnexpectedSidecarExitRecovery {
  handleStatus(status: Pick<SidecarStatus, 'lifecycle' | 'detailCode' | 'canStart'>): void;
  dispose(): void;
}

/**
 * Bounded auto-recovery when the sidecar exits unexpectedly (external kill,
 * sleep/wake crash) while a Trainer surface is visible and trusted. Never
 * triggers after an intentional Stop (`detailCode === 'stopped'`).
 */
export function createUnexpectedSidecarExitRecovery(
  options: UnexpectedSidecarExitRecoveryOptions,
): UnexpectedSidecarExitRecovery {
  const backoff = options.backoffMs ?? RECOVERY_BACKOFF_MS;
  const windowMs = options.windowMs ?? RECOVERY_WINDOW_MS;
  const maxAttempts = options.maxAttemptsPerWindow ?? MAX_RECOVERY_ATTEMPTS_PER_WINDOW;
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = options.clearTimeoutFn ?? ((t) => clearTimeout(t));

  let disposed = false;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let attemptTimestamps: number[] = [];

  const cancelPending = (): void => {
    if (pendingTimer !== undefined) {
      clearTimer(pendingTimer);
      pendingTimer = undefined;
    }
  };

  const pruneAttempts = (ts: number): void => {
    attemptTimestamps = attemptTimestamps.filter((stamp) => ts - stamp < windowMs);
  };

  return {
    handleStatus(status) {
      if (disposed) {
        return;
      }
      if (status.lifecycle === 'ready') {
        cancelPending();
        attemptTimestamps = [];
        return;
      }
      if (status.lifecycle === 'starting') {
        return;
      }
      const isUnexpectedExit =
        status.detailCode === 'exited' &&
        status.canStart !== false &&
        (status.lifecycle === 'stopped' || status.lifecycle === 'error');
      if (!isUnexpectedExit) {
        cancelPending();
        return;
      }
      if (pendingTimer !== undefined) {
        return;
      }
      if (!options.isTrusted() || !options.isSurfaceVisible()) {
        return;
      }
      const currentTime = now();
      pruneAttempts(currentTime);
      if (attemptTimestamps.length >= maxAttempts) {
        options.onLog?.('[sidecar] auto-recovery paused after repeated unexpected exits');
        return;
      }
      const attemptIndex = attemptTimestamps.length;
      const delayMs = backoff[Math.min(attemptIndex, backoff.length - 1)] ?? 1_000;
      attemptTimestamps.push(currentTime);
      options.onLog?.(
        `[sidecar] unexpected exit detected; scheduling auto-recovery #${attemptIndex + 1} in ${delayMs}ms`,
      );
      pendingTimer = setTimer(() => {
        pendingTimer = undefined;
        if (disposed || !options.isTrusted() || !options.isSurfaceVisible()) {
          return;
        }
        void options.ensureRunning().catch((error: unknown) => {
          const detail = error instanceof Error ? error.message : String(error);
          options.onLog?.(`[sidecar] auto-recovery attempt failed: ${detail}`);
        });
      }, delayMs);
    },
    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}

/**
 * Lightweight OS-level PID liveness check so an externally killed sidecar
 * process (`kill -9`) is detected immediately inside `healthCheckTtlMs`.
 */
export function isOsPidAlive(pid: number | undefined): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EPERM';
  }
}

/**
 * Restore and persist `preferredWorkspaceProject` across VS Code reloads in
 * folderless windows (e.g. Study Projects `study://...` or chosen empty-window
 * projects) without overriding a normal opened workspace folder.
 */
export function attachPreferredWorkspaceProjectPersistence(
  extensionContext: vscode.ExtensionContext,
  trustGuard: WorkspaceTrustGuard,
): void {
  const hasWorkspaceFolders = (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
  if (!hasWorkspaceFolders) {
    const stored = extensionContext.workspaceState?.get<string>(STORAGE_KEYS.preferredWorkspaceProject);
    if (typeof stored === 'string' && stored.trim()) {
      trustGuard.setPreferredWorkspaceProject(stored.trim(), { silent: true });
    }
  }
  trustGuard.onPreferredWorkspaceProjectChange((nextProject) => {
    const hasFoldersNow = (vscode.workspace.workspaceFolders?.length ?? 0) > 0;
    const toStore = hasFoldersNow && !nextProject?.startsWith('study://') ? undefined : nextProject;
    void extensionContext.workspaceState?.update(STORAGE_KEYS.preferredWorkspaceProject, toStore);
  });
}

/**
 * Resolve a stable workspaceState key for persisting `sessionId` in BOTH normal
 * foldered windows (exact historical key) and empty-window / folderless Study
 * Projects (`study://...` or `workspace-default`).
 */
export function resolvePersistedSessionStorageKey(
  workspaceFolder: string | undefined,
  fallbackWorkspaceId: string | undefined,
): string | undefined {
  const scope = workspaceFolder?.trim() || fallbackWorkspaceId?.trim();
  return scope ? `${STORAGE_KEYS.sessionByWorkspacePrefix}:${scope}` : undefined;
}

/**
 * Subscribe to document close, file delete, and file rename events so closed,
 * deleted, or renamed files never linger in `liveContext` or `recentFiles`.
 */
export function createDocumentLifecycleDisposables(
  trustGuard: WorkspaceTrustGuard,
  syncLiveContextSnapshot: () => void,
): vscode.Disposable[] {
  const disposables: vscode.Disposable[] = [];
  if (vscode.workspace.onDidCloseTextDocument) {
    disposables.push(
      vscode.workspace.onDidCloseTextDocument((document) => {
        trustGuard.forgetClosedDocument(document);
        syncLiveContextSnapshot();
      }),
    );
  }
  if (vscode.workspace.onDidDeleteFiles) {
    disposables.push(
      vscode.workspace.onDidDeleteFiles((event) => {
        const deletedPaths = (event.files ?? [])
          .map((uri) => uri?.fsPath)
          .filter((value): value is string => typeof value === 'string' && value.length > 0);
        if (deletedPaths.length > 0) {
          trustGuard.forgetDeletedPaths(deletedPaths);
          syncLiveContextSnapshot();
        }
      }),
    );
  }
  if (vscode.workspace.onDidRenameFiles) {
    disposables.push(
      vscode.workspace.onDidRenameFiles((event) => {
        const renamed = (event.files ?? [])
          .filter((entry) => Boolean(entry?.oldUri?.fsPath && entry?.newUri?.fsPath))
          .map((entry) => ({
            oldPath: entry.oldUri.fsPath,
            newPath: entry.newUri.fsPath,
          }));
        if (renamed.length > 0) {
          trustGuard.renameTrackedPaths(renamed);
          syncLiveContextSnapshot();
        }
      }),
    );
  }
  return disposables;
}
