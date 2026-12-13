/**
 * Serialized Multi-Root Switching & Workspace Trust Auto-Wake (Phase 4).
 *
 * Eliminates two race conditions:
 * 1. Multi-root editor/folder switches running concurrently and overwriting
 *    each other's persisted `sessionId`.
 * 2. Untrusted workspace -> switch away -> grant trust -> switch back leaving
 *    the sidecar permanently `idle`.
 */

export class WorkspaceTrustAndRootsCoordinator {
  private queue: Promise<void> = Promise.resolve();
  private switchEpoch = 0;
  private surfaceEverOpened = false;

  markSurfaceOpened(): void {
    this.surfaceEverOpened = true;
  }

  shouldWakeSidecarOnTrustGrant(options: {
    isVisible: boolean;
    sidecarLifecycle: string;
  }): boolean {
    if (options.isVisible) {
      return true;
    }
    if (options.sidecarLifecycle === 'ready' || options.sidecarLifecycle === 'starting') {
      return true;
    }
    return this.surfaceEverOpened && options.sidecarLifecycle === 'idle';
  }

  /**
   * Run a workspace/root switch strictly sequentially. If a newer switch is
   * enqueued before this one finishes, `isStale()` returns true so the older
   * switch will not overwrite `sessionId` or host state.
   */
  enqueueRootSwitch<T>(
    task: (ctx: { epoch: number; isStale: () => boolean }) => Promise<T>,
  ): Promise<T> {
    const epoch = ++this.switchEpoch;
    const isStale = (): boolean => epoch !== this.switchEpoch;
    const run = this.queue.then(() => task({ epoch, isStale }));
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  currentEpoch(): number {
    return this.switchEpoch;
  }
}
