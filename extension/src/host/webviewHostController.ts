/**
 * Webview host entry point.
 *
 * `WebviewHostController` owns the pre-ready message queue, the lifecycle
 * handshake, duplicate-frame suppression and deterministic dispose cleanup.
 *
 * The surfaces and receipts that used to live here are their own modules now:
 * `./workbenchSidebarController` hosts the governed sidebar view,
 * `./workbenchEditorPanel` hosts the full-width second surface, and
 * `./hostCommandReceipts` decides what a command result owes the webview. All
 * three are re-exported below so existing importers keep one entry point.
 */

import type * as vscode from 'vscode';

export { WorkbenchSidebarController } from './workbenchSidebarController';
export { WorkbenchEditorPanel, normalizeWorkbenchPanelView } from './workbenchEditorPanel';
export {
  SILENT_SUCCESS_COMMAND_IDS,
  operationStatusFromCommandResult,
  resourceTrainingHandoffResult,
  trainingPersistenceRequest,
} from './hostCommandReceipts';

export interface WebviewPostTarget {
  postMessage(message: unknown): Thenable<boolean> | Promise<boolean>;
}

export interface WebviewHostControllerOptions {
  maxQueueSize?: number;
  onError?: (error: unknown) => void;
}

export class WebviewHostController implements vscode.Disposable {
  private ready = false;
  private disposed = false;
  private target?: WebviewPostTarget;
  private readonly pendingQueue: Array<{ key?: string; payload: unknown }> = [];
  private readonly maxQueueSize: number;
  private readonly onError?: (error: unknown) => void;
  private lastPostedSignature = '';

  constructor(options: WebviewHostControllerOptions = {}) {
    this.maxQueueSize = Math.max(1, options.maxQueueSize ?? 64);
    this.onError = options.onError;
  }

  attach(target: WebviewPostTarget): void {
    if (this.disposed) {
      return;
    }
    this.target = target;
    this.ready = false;
    this.lastPostedSignature = '';
  }

  isReady(): boolean {
    return this.ready && !this.disposed && Boolean(this.target);
  }

  async markReady(): Promise<number> {
    if (this.disposed || !this.target) {
      return 0;
    }
    this.ready = true;
    const queued = this.pendingQueue.splice(0, this.pendingQueue.length);
    let flushed = 0;
    for (const item of queued) {
      if (this.disposed || !this.target) {
        break;
      }
      try {
        await this.target.postMessage(item.payload);
        flushed += 1;
      } catch (error) {
        this.onError?.(error);
      }
    }
    return flushed;
  }

  async postMessage(payload: unknown, options: { dedupeKey?: string; dedupeSignature?: string } = {}): Promise<boolean> {
    if (this.disposed) {
      return false;
    }
    if (options.dedupeSignature && options.dedupeSignature === this.lastPostedSignature) {
      return false;
    }
    if (!this.ready || !this.target) {
      if (options.dedupeKey) {
        const existingIndex = this.pendingQueue.findIndex((entry) => entry.key === options.dedupeKey);
        if (existingIndex >= 0) {
          this.pendingQueue[existingIndex] = { key: options.dedupeKey, payload };
          return true;
        }
      }
      if (this.pendingQueue.length >= this.maxQueueSize) {
        this.pendingQueue.shift();
      }
      this.pendingQueue.push({ key: options.dedupeKey, payload });
      return true;
    }

    try {
      const ok = await this.target.postMessage(payload);
      if (options.dedupeSignature) {
        this.lastPostedSignature = options.dedupeSignature;
      }
      return Boolean(ok);
    } catch (error) {
      this.onError?.(error);
      return false;
    }
  }

  pendingCount(): number {
    return this.pendingQueue.length;
  }

  detach(): void {
    this.ready = false;
    this.target = undefined;
    this.pendingQueue.length = 0;
    this.lastPostedSignature = '';
  }

  dispose(): void {
    this.disposed = true;
    this.detach();
  }
}
