/**
 * Outbound bookkeeping for the sidebar surface.
 *
 * Two jobs the controller must not lose track of:
 *
 * 1. What it has already posted, for `getDebugSnapshot()` — the last message
 *    type, a bounded ring of recent types, and the last `ui/restoreView` /
 *    `operation/status` / `debug/visibleFacts` payloads.
 * 2. The pre-ready queue: while the page has not acknowledged its lifecycle
 *    yet, a `ui/restoreView`, `ui/coachPrompt`, `ui/openReviewQueue` or
 *    `ui/openResource` frame would be dropped by a store that does not exist,
 *    so it is replayed once `webview/ready` arrives.
 */

import type { HostMessage } from '../core/types';

function cloneDebugValue<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

const RESTORE_UNTIL_READY_TYPES = new Set([
  'ui/restoreView',
  'ui/coachPrompt',
  'ui/coachDraftPrefill',
  'ui/openReviewQueue',
  'ui/openResource',
]);

export class SidebarOutboundLog {
  private static readonly debugMessageLimit = 20;
  private static readonly pendingLimit = 16;

  private lastPostedMessageType?: string;
  private readonly recentOutboundMessageTypes: string[] = [];
  private lastRestorePayload?: unknown;
  private lastOperationStatusPayload?: unknown;
  private lastVisibleFactsPayload?: unknown;
  private pendingMessagesBeforeReady: HostMessage[] = [];

  record(message: unknown): void {
    if (!message || typeof message !== 'object') {
      this.lastPostedMessageType = undefined;
      return;
    }

    const record = message as { type?: unknown; payload?: unknown };
    if (typeof record.type !== 'string') {
      this.lastPostedMessageType = undefined;
      return;
    }

    this.lastPostedMessageType = record.type;
    this.recentOutboundMessageTypes.push(record.type);
    if (this.recentOutboundMessageTypes.length > SidebarOutboundLog.debugMessageLimit) {
      this.recentOutboundMessageTypes.shift();
    }

    if (record.type === 'ui/restoreView') {
      this.lastRestorePayload = cloneDebugValue(record.payload);
    } else if (record.type === 'operation/status') {
      this.lastOperationStatusPayload = cloneDebugValue(record.payload);
    }
  }

  recordVisibleFacts(payload: unknown): void {
    this.lastVisibleFactsPayload = cloneDebugValue(payload);
  }

  /**
   * Hold a navigation frame until the page acknowledges its lifecycle. The
   * caller passes the current `awaitingLifecycleAck` so this module never has
   * to read the render state back.
   */
  queueRestoreUntilReady(message: unknown, awaitingLifecycleAck: boolean): void {
    if (!awaitingLifecycleAck || !message || typeof message !== 'object') {
      return;
    }
    const record = message as { type?: unknown };
    if (typeof record.type === 'string' && RESTORE_UNTIL_READY_TYPES.has(record.type)) {
      if (this.pendingMessagesBeforeReady.length < SidebarOutboundLog.pendingLimit) {
        this.pendingMessagesBeforeReady.push(cloneDebugValue(message as HostMessage));
      }
    }
  }

  /** Hand over everything held for the pre-ready replay, emptying the queue. */
  takePending(): HostMessage[] {
    const pending = this.pendingMessagesBeforeReady;
    this.pendingMessagesBeforeReady = [];
    return pending;
  }

  snapshot(): {
    lastPostedMessageType?: string;
    recentOutboundMessageTypes: string[];
    lastRestorePayload?: unknown;
    lastOperationStatusPayload?: unknown;
    lastVisibleFactsPayload?: unknown;
  } {
    return {
      lastPostedMessageType: this.lastPostedMessageType,
      recentOutboundMessageTypes: [...this.recentOutboundMessageTypes],
      lastRestorePayload: cloneDebugValue(this.lastRestorePayload),
      lastOperationStatusPayload: cloneDebugValue(this.lastOperationStatusPayload),
      lastVisibleFactsPayload: cloneDebugValue(this.lastVisibleFactsPayload),
    };
  }
}
