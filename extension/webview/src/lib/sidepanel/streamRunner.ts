import {
  buildStreamRequestBody,
  consumeSseFrames,
  nonEmptyString,
  omitUndefined,
  resolveCurrentLanguage,
} from "../chromeSidePanelHelpers";
import { sanitizeImageAttachments } from "../imageAttachments";
import { parseSidecarHttpError } from "../sidePanelStreamHelpers";
import type { BootstrapData, SessionMessageRequest, StreamMessageRequest } from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import type { SidePanelPageContextManager } from "./pageContextManager";
import { dispatchStreamFrame, type StreamTurnState } from "./streamFrameDispatcher";
import type { BrowserPairedAuth, SidePanelCoreServices, SidePanelMutableState } from "./types";

export interface SidePanelStreamRunner {
  forkBrowserSession: (
    auth: BrowserPairedAuth,
    branchFrom: { anchorMessageId?: string },
  ) => Promise<boolean>;
  handleStreamingSend: (request: StreamMessageRequest | SessionMessageRequest) => Promise<void>;
  handleCancelStream: (messageId?: string) => Promise<void>;
  handleSteerStream: (text: string) => Promise<void>;
}

export function createStreamRunner(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
  pageContext: SidePanelPageContextManager,
  deps: {
    fetchBootstrapSnapshot: (
      requestedSessionId?: string,
      optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
    ) => Promise<BootstrapData | undefined>;
    syncHumanCentricUserData: (auth: BrowserPairedAuth) => Promise<void>;
  },
): SidePanelStreamRunner {
  const forkBrowserSession = async (
    auth: BrowserPairedAuth,
    branchFrom: { anchorMessageId?: string },
  ): Promise<boolean> => {
    const parentSessionId = state.activeSessionId;
    if (!parentSessionId) return false;
    state.sessionSwitchEpoch += 1;
    const forkEpoch = state.sessionSwitchEpoch;
    const forked = await authClient.fetchSidecarJson<{ session_id?: unknown }>(
      auth,
      "/v1/coach/sessions/fork",
      {
        method: "POST",
        cache: "no-store",
        body: omitUndefined({
          session_id: parentSessionId,
          anchor_message_id: branchFrom.anchorMessageId,
        }),
      },
    );
    if (state.sessionSwitchEpoch !== forkEpoch) return false;
    const branchSessionId = String(forked?.session_id ?? "").trim();
    if (!branchSessionId) return false;
    await deps.fetchBootstrapSnapshot(branchSessionId, { follow: false });
    const postBootstrapEpoch = state.sessionSwitchEpoch;
    await authClient.saveStoredSessionId(branchSessionId);
    if (state.sessionSwitchEpoch !== postBootstrapEpoch) return false;
    services.emitHostMessage({
      type: "ui/sessionForked",
      payload: {
        sessionId: branchSessionId,
        parentSessionId,
        ...(branchFrom.anchorMessageId ? { anchorMessageId: branchFrom.anchorMessageId } : {}),
      },
    });
    return true;
  };

  const handleStreamingSend = async (
    request: StreamMessageRequest | SessionMessageRequest,
  ): Promise<void> => {
    const auth = await authClient.requirePairedAuth(() =>
      services.emitOperationStatus("error", services.activeBridgeCopy().connectInVsCode),
    );
    if (!auth) return;

    if (request.branchFrom && !(await forkBrowserSession(auth, request.branchFrom))) {
      services.emitOperationStatus("error", services.activeBridgeCopy().branchUnavailable);
      return;
    }

    if (auth.workspaceId && (!state.activeWorkspaceId || state.activeWorkspaceId === "browser-workspace")) {
      state.activeWorkspaceId = auth.workspaceId;
    }
    const messageId = `browser-stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const streamWorkspaceId = auth.workspaceId;
    const streamSessionId = state.activeSessionId;
    const streamGeneration = state.syncGeneration;
    const streamSessionEpoch = state.sessionSwitchEpoch;
    const sentPrompt = String(request.text ?? "").trim();
    const baselineHadBootstrap = Boolean(state.latestBootstrap);
    const baselineConversation = state.latestBootstrap?.conversation ?? [];
    const baselineAssistants = baselineConversation.filter((msg) => msg.role === "assistant");
    const baselineAssistantCount = baselineAssistants.length;
    const baselineLastAssistantId = baselineAssistants.at(-1)?.id ?? "";
    const baselineLastAssistantBody = baselineAssistants.at(-1)?.body ?? "";

    state.activeStreamId = messageId;
    state.activeStreamAbort?.abort();
    const abortController = new AbortController();
    state.activeStreamAbort = abortController;

    const isStreamStillCurrent = (): boolean => {
      if (abortController.signal.aborted) return false;
      if (state.activeStreamAbort !== abortController) return false;
      if (state.syncGeneration !== streamGeneration) return false;
      if (state.sessionSwitchEpoch !== streamSessionEpoch) return false;
      if (state.activeWorkspaceId && state.activeWorkspaceId !== streamWorkspaceId) return false;
      if (streamSessionId && state.activeSessionId && state.activeSessionId !== streamSessionId) return false;
      return true;
    };

    services.emitHostMessage({ type: "stream/start", payload: { messageId } });

    const allowPage = request.includeCurrentFile !== false;
    const allowSel = request.includeSelection !== false;
    const carriedSelection = nonEmptyString(request.pageContext?.selection);
    const carried = carriedSelection
      ? { selection: carriedSelection, url: request.pageContext?.url, title: request.pageContext?.title }
      : allowSel
        ? pageContext.effectiveSelection()
        : null;
    const extracted = allowPage ? await pageContext.extractTabContextOnDemand() : undefined;
    if (!isStreamStillCurrent()) return;
    const pageCtx =
      carried || extracted
        ? omitUndefined({
            url: carried?.url ?? extracted?.url ?? state.activeTabMeta?.url,
            title: carried?.title ?? extracted?.title ?? state.activeTabMeta?.title,
            kind: extracted?.kind,
            page: extracted?.page,
            selection: carried?.selection ?? (allowSel ? extracted?.selection : undefined),
            content: allowPage ? extracted?.content : undefined,
            anchor: extracted?.anchor,
          })
        : undefined;
    if (carried) {
      state.stagedSelection = null;
      state.liveSelection = null;
      pageContext.emitPageContext();
    }

    const cleanRequest = request.attachments?.length
      ? { ...request, attachments: sanitizeImageAttachments(request.attachments) }
      : request;
    const body = buildStreamRequestBody(cleanRequest, messageId, pageCtx as Record<string, unknown> | undefined);

    try {
      const response = await authClient.fetchSidecarRaw(auth, "/v1/coach/messages/stream", {
        method: "POST",
        accept: "text/event-stream",
        body,
        includeSession: true,
        cache: "no-store",
        signal: abortController.signal,
      });
      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => "");
        if (!isStreamStillCurrent()) return;
        const httpErr = parseSidecarHttpError(detail, response.status, services.activeBridgeCopy().streamFailed);
        services.emitHostMessage({
          type: "stream/error",
          payload: { messageId, ...httpErr, retryable: response.status >= 500 || response.status === 429 },
        });
        return;
      }

      const turnState: StreamTurnState = { settledInlineSnapshot: false, sawTerminalFrame: false };
      await consumeSseFrames(
        response.body,
        (frame) =>
          dispatchStreamFrame(frame, {
            auth,
            messageId,
            isStreamStillCurrent,
            turnState,
            state,
            services,
            pageContext,
            syncHumanCentricUserData: deps.syncHumanCentricUserData,
          }),
        abortController.signal,
      );

      if (!isStreamStillCurrent()) return;
      if (turnState.sawTerminalFrame) {
        if (!turnState.settledInlineSnapshot) {
          await deps.fetchBootstrapSnapshot(streamSessionId || state.activeSessionId);
        }
      } else {
        // SSE closed without a terminal `complete` or `error` frame: verify persisted server
        // turn state rather than fabricating `stopReason: "completed"`.
        const refreshed = turnState.settledInlineSnapshot
          ? state.latestBootstrap
          : await deps.fetchBootstrapSnapshot(streamSessionId || state.activeSessionId);
        if (!isStreamStillCurrent()) return;
        const refreshedConversation = refreshed?.conversation ?? [];
        const refreshedAssistants = refreshedConversation.filter((msg) => msg.role === "assistant");
        const lastMessage = refreshedConversation.at(-1);
        const prevMessage = refreshedConversation.length >= 2 ? refreshedConversation.at(-2) : undefined;
        const endsWithAssistantReply =
          lastMessage?.role === "assistant" && Boolean(lastMessage.body?.trim());
        const promptAligned =
          !sentPrompt || prevMessage?.role !== "user" || prevMessage.body.trim() === sentPrompt;
        const hasNewAssistantTurn = baselineHadBootstrap
          ? refreshedAssistants.length > baselineAssistantCount ||
            (refreshedConversation.length > baselineConversation.length &&
              ((Boolean(lastMessage?.id) && lastMessage?.id !== baselineLastAssistantId) ||
                (Boolean(lastMessage?.body) && lastMessage?.body !== baselineLastAssistantBody)))
          : refreshedConversation.length >= 2 &&
            prevMessage?.role === "user" &&
            (!sentPrompt || prevMessage.body.trim() === sentPrompt);
        if (Boolean(refreshed) && endsWithAssistantReply && promptAligned && hasNewAssistantTurn) {
          services.emitHostMessage({
            type: "stream/complete",
            payload: { messageId, tokens: 0, stopReason: "completed" },
          });
        } else {
          services.emitHostMessage({
            type: "stream/error",
            payload: {
              messageId,
              error: services.activeBridgeCopy().streamInterrupted,
              retryable: true,
            },
          });
        }
      }
    } catch (error) {
      if (abortController.signal.aborted || !isStreamStillCurrent()) return;
      services.emitHostMessage({
        type: "stream/error",
        payload: { messageId, error: error instanceof Error ? error.message : String(error), retryable: true },
      });
    } finally {
      if (state.activeStreamAbort === abortController) {
        state.activeStreamAbort = null;
        state.activeStreamId = "";
        if (state.deferredWorkspaceEventRefresh) {
          state.deferredWorkspaceEventRefresh = false;
          void deps.fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
        }
      }
    }
  };

  const handleCancelStream = async (messageId?: string): Promise<void> => {
    const streamToCancel = messageId || state.activeStreamId;
    const abortToStop = state.activeStreamAbort;
    state.activeStreamAbort = null;
    state.activeStreamId = "";
    if (state.currentAuth && streamToCancel) {
      await Promise.race([
        authClient.fetchSidecar(state.currentAuth, "/v1/coach/stream/control", {
          method: "POST",
          includeSession: true,
          body: { op: "cancel", stream_id: streamToCancel },
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ]);
    }
    abortToStop?.abort();
    services.emitHostMessage({
      type: "stream/cancelled",
      payload: { ...(streamToCancel ? { messageId: streamToCancel } : {}) },
    });
  };

  const handleSteerStream = async (text: string): Promise<void> => {
    const streamId = state.activeStreamId;
    const queued =
      state.currentAuth && streamId
        ? await authClient.fetchSidecarJson<{ queued?: unknown; reason?: unknown }>(
            state.currentAuth,
            "/v1/coach/stream/control",
            {
              method: "POST",
              includeSession: true,
              body: { op: "steer", stream_id: streamId, message: text },
            },
          )
        : undefined;
    if (queued?.queued === true) return;
    if (state.activeStreamAbort) {
      const reason = typeof queued?.reason === "string" ? queued.reason : undefined;
      services.emitHostMessage({
        type: "stream/steerRejected",
        payload: { text, ...(reason ? { reason } : {}) },
      });
      return;
    }
    await handleStreamingSend({ text, responseLanguage: resolveCurrentLanguage(state.persistedState) });
  };

  return {
    forkBrowserSession,
    handleStreamingSend,
    handleCancelStream,
    handleSteerStream,
  };
}
