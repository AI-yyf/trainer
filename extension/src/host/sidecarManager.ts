/**
 * Sidecar Manager Host Utilities (Phase 4 / Phase 0 Zero-Dependency Hardening).
 *
 * - Cross-platform grandchild process tree cleanup without external `node_modules`
 *   so packaged VSIX archives activate cleanly with zero runtime `node_modules`.
 * - Non-ready -> ready lifecycle transition detector so rehydration fires
 *   only once per readiness transition (with explicit error handling).
 */

import { execFile } from 'node:child_process';

import type { SidecarStatus } from '../core/types';

function collectPosixDescendants(rootPid: number): Promise<number[]> {
  return new Promise<number[]>((resolve) => {
    execFile('ps', ['-eo', 'pid=,ppid='], { timeout: 3000 }, (error, stdout) => {
      if (error || !stdout) {
        resolve([]);
        return;
      }
      const childrenByParent = new Map<number, number[]>();
      for (const rawLine of stdout.split(/\r?\n/)) {
        const match = rawLine.trim().match(/^(\d+)\s+(\d+)$/);
        if (!match) {
          continue;
        }
        const pid = Number.parseInt(match[1], 10);
        const ppid = Number.parseInt(match[2], 10);
        if (!Number.isInteger(pid) || !Number.isInteger(ppid)) {
          continue;
        }
        const bucket = childrenByParent.get(ppid);
        if (bucket) {
          bucket.push(pid);
        } else {
          childrenByParent.set(ppid, [pid]);
        }
      }
      const ordered: number[] = [];
      const visited = new Set<number>([rootPid]);
      const visit = (parent: number) => {
        for (const child of childrenByParent.get(parent) ?? []) {
          if (visited.has(child)) {
            continue;
          }
          visited.add(child);
          visit(child);
          ordered.push(child);
        }
      };
      visit(rootPid);
      resolve(ordered);
    });
  });
}

function tryKillPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Best-effort: process may already have exited or lack permission.
  }
}

export async function killProcessTree(
  pid: number,
  signal: NodeJS.Signals = 'SIGTERM',
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { timeout: 5000 }, () => {
        resolve();
      });
    });
    return;
  }
  const descendants = await collectPosixDescendants(pid);
  for (const childPid of descendants) {
    tryKillPid(childPid, signal);
  }
  // Also signal the process group when the child owns its own group, then the leader.
  tryKillPid(-pid, signal);
  tryKillPid(pid, signal);
}

export interface ReadinessTransitionWatcher {
  handleStatus(status: SidecarStatus): void;
  reset(): void;
}

export function createReadinessTransitionWatcher(options: {
  onBecameReady: (status: SidecarStatus) => Promise<void>;
  onOtherStatus?: (status: SidecarStatus) => Promise<void> | void;
  onError?: (error: unknown) => void;
}): ReadinessTransitionWatcher {
  let previousLifecycle: SidecarStatus['lifecycle'] | undefined;

  return {
    handleStatus(status: SidecarStatus): void {
      const wasReady = previousLifecycle === 'ready';
      previousLifecycle = status.lifecycle;
      if (status.lifecycle === 'ready' && !wasReady) {
        void Promise.resolve(options.onBecameReady(status)).catch((error) => {
          options.onError?.(error);
        });
        return;
      }
      if (status.lifecycle !== 'ready') {
        void Promise.resolve(options.onOtherStatus?.(status)).catch((error) => {
          options.onError?.(error);
        });
      }
    },
    reset(): void {
      previousLifecycle = undefined;
    },
  };
}
