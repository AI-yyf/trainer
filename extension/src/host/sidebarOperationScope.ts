/**
 * Operation scope for the sidebar surface.
 *
 * One request from the webview carries an identity (generation, revision,
 * workspace, session, requestId). Everything it posts afterwards must carry
 * that identity, so a frame from a request the UI has already moved past is
 * dropped instead of landing in the wrong conversation.
 *
 * Two pieces of state:
 * - the `AsyncLocalStorage` that stamps every frame a request posts, so the
 *   delivery path never has to be told which request it belongs to;
 * - the per-request phase map, which both prevents a duplicate request from
 *   running twice and tells the runner whether the request already settled.
 *
 * `adopt` is the one deliberate escape hatch: a request that moved the UI to
 * another conversation itself must re-stamp its own identity, or the webview
 * drops the reply to the side question along with everything else.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { WebviewOperationIdentity, WebviewOperationPhase, WebviewSyncCursor } from '../../../shared/src/webviewSync';

import type { HostMessage } from '../core/types';

const SETTLED_PHASES = new Set<WebviewOperationPhase>(['succeeded', 'failed', 'cancelled', 'interrupted']);
const MAX_TRACKED_REQUESTS = 128;

export class SidebarOperationScope {
  private readonly context = new AsyncLocalStorage<WebviewOperationIdentity>();
  private readonly requests = new Map<string, WebviewOperationPhase>();

  current(): WebviewOperationIdentity | undefined {
    return this.context.getStore();
  }

  run<T>(identity: WebviewOperationIdentity, body: () => Promise<T>): Promise<T> {
    return this.context.run(identity, body);
  }

  has(requestId: string): boolean {
    return this.requests.has(requestId);
  }

  /** True while the request is still in flight and owes a terminal phase. */
  isUnsettled(requestId: string): boolean {
    const phase = this.requests.get(requestId);
    return phase === 'pending' || phase === 'running';
  }

  /**
   * The running request moved the UI to another conversation itself (a
   * restored or branched one). Every frame it posts from here on belongs to
   * the conversation it moved to: left stamped with the one the request was
   * issued against, the webview drops them all as outdated — the reply to a
   * side question, its errors, and the request's own end.
   */
  adopt(scope: WebviewSyncCursor): void {
    const operation = this.context.getStore();
    if (!operation) return;
    operation.generation = scope.generation;
    operation.revision = scope.revision;
    operation.workspaceId = scope.workspaceId;
    operation.sessionId = scope.sessionId;
  }

  async postPhase(
    identity: WebviewOperationIdentity,
    phase: WebviewOperationPhase,
    post: (message: HostMessage) => Promise<void>,
  ): Promise<void> {
    this.requests.set(identity.requestId, phase);
    if (this.requests.size > MAX_TRACKED_REQUESTS) {
      for (const [requestId, value] of this.requests) {
        if (SETTLED_PHASES.has(value)) {
          this.requests.delete(requestId);
          break;
        }
      }
    }
    await post({ type: 'operation/lifecycle', payload: { identity, phase } });
  }
}
