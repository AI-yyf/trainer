import { useCallback,useEffect,useMemo,useRef,useState,type Dispatch,type SetStateAction } from "react";

import { trainerCommands } from "../../../../shared/src/commands";
import type { CoachSessionSummary } from "../lib/types";
import { postMessage } from "../lib/vscode";
import type { ContextMenu } from "./composerHooks";
import type { OperationMessageSurface } from "../lib/operationMessageGovernance";
import { useWorkbenchState } from "./useWorkbenchState";

type CoachHistoryStatus = "idle" | "loading" | "ready" | "error";

type ComposerContextMenu = ContextMenu;

interface CoachSessionListPayload {
  sessions: CoachSessionSummary[];
  ok?: boolean;
  message?: string;
}

const HISTORY_CACHE_PREFIX = "trainer.coachHistory.v1.";
const LIVE_SESSION_ID = "__live__";

function historyCacheKey(cacheScope: string): string {
  return `${HISTORY_CACHE_PREFIX}${cacheScope.trim() || "default"}`;
}

function readCachedSessions(cacheScope: string): CoachSessionSummary[] {
  try {
    const raw = window.localStorage.getItem(historyCacheKey(cacheScope));
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as { sessions?: unknown };
    return Array.isArray(parsed?.sessions) ? (parsed.sessions as CoachSessionSummary[]) : [];
  } catch {
    return [];
  }
}

function writeCachedSessions(cacheScope: string, sessions: CoachSessionSummary[]): void {
  try {
    window.localStorage.setItem(
      historyCacheKey(cacheScope),
      JSON.stringify({ savedAt: Date.now(), sessions }),
    );
  } catch {
    // Cache write failure only costs first-open latency, never correctness.
  }
}

/** Pure: the live conversation is a history entry before the network answers. */
function buildLiveSessionEntry(input: {
  zh: boolean;
  conversationCount: number;
}): CoachSessionSummary {
  return {
    session_id: LIVE_SESSION_ID,
    summary: input.zh ? "当前会话" : "Current conversation",
    message_count: input.conversationCount,
    updated_at: new Date().toISOString(),
    is_active: true,
  };
}

/** Pure: the synthetic entry the browser preview shows for the live chat. */
function buildPreviewSessionEntry(input: {
  previewSessionId: string | undefined;
  zh: boolean;
  conversationCount: number;
}): CoachSessionSummary {
  return {
    session_id: input.previewSessionId || "preview-session",
    summary: input.zh ? "当前会话" : "Current conversation",
    message_count: input.conversationCount,
    updated_at: new Date().toISOString(),
    is_active: true,
  };
}

/** Pure: reduce a host "session/list" message into the list state. */
function applySessionListPayload(
  payload: CoachSessionListPayload | undefined,
): {
  sessions: CoachSessionSummary[];
  status: CoachHistoryStatus;
  message: string | undefined;
} {
  const payloadRecord = payload && typeof payload === "object" ? payload : undefined;
  return {
    sessions: Array.isArray(payloadRecord?.sessions) ? payloadRecord.sessions : [],
    status: payloadRecord?.ok ? "ready" : "error",
    message: payloadRecord?.message,
  };
}

interface UseCoachHistoryInput {
  isBrowserPreview: boolean;
  composerLanguage: "zh-CN" | string;
  previewSessionId: string | undefined;
  conversationCount: number;
  /** Cache scope: the workspace name, so another window never sees foreign sessions. */
  cacheScope: string;
  setOpenMenu: Dispatch<SetStateAction<ComposerContextMenu | undefined>>;
  setOperationMessage: (
    message: {
      tone: "info" | "error";
      message: string;
    },
    surface?: OperationMessageSurface,
  ) => void;
  /** Invoked at the click, before the host replaces the session snapshot. */
  onNewChatStart?: () => void;
}

interface CoachHistoryController {
  coachSessions: CoachSessionSummary[];
  coachSessionsStatus: CoachHistoryStatus;
  coachSessionsMessage: string | undefined;
  applySessionList: (payload: unknown) => void;
  requestCoachSessions: () => void;
  toggleComposerHistoryMenu: () => void;
  activateCoachSession: (sessionId: string) => void;
  startNewCoachChat: () => void;
}

/**
 * §六十三/§14: session-history state and actions. Extracted from App.tsx so
 * the mega-file stops growing; behavior is identical to the inlined version.
 */
export function useCoachHistory(input: UseCoachHistoryInput): CoachHistoryController {
  const {
    isBrowserPreview,
    composerLanguage,
    previewSessionId,
    conversationCount,
    cacheScope,
    setOpenMenu,
    setOperationMessage,
    onNewChatStart,
  } = input;
  const zh = composerLanguage === "zh-CN";

  // The cached list hydrates synchronously: the first click renders instantly,
  // and the refresh below silently replaces it with the authoritative list.
  const [coachSessions, setCoachSessions] = useState<CoachSessionSummary[]>(() =>
    readCachedSessions(cacheScope),
  );
  const [coachSessionsStatus, setCoachSessionsStatus] = useState<CoachHistoryStatus>(() =>
    coachSessions.length > 0 ? "ready" : "idle",
  );
  const [coachSessionsMessage, setCoachSessionsMessage] = useState<string>();
  const prefetchedRef = useRef(false);
  const previousCacheScopeRef = useRef(cacheScope);
  const requestInFlightRef = useRef(false);
  const requestTimerRef = useRef<number | undefined>(undefined);

  const markRequestStarted = useCallback(() => {
    requestInFlightRef.current = true;
    if (requestTimerRef.current !== undefined) {
      window.clearTimeout(requestTimerRef.current);
    }
    // A host reply can be lost when a window closes mid-request. Do not let
    // one lost ack block every manual refresh for the rest of the session.
    requestTimerRef.current = window.setTimeout(() => {
      requestInFlightRef.current = false;
      requestTimerRef.current = undefined;
    }, 6000);
  }, []);

  const markRequestSettled = useCallback(() => {
    requestInFlightRef.current = false;
    if (requestTimerRef.current !== undefined) {
      window.clearTimeout(requestTimerRef.current);
      requestTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => () => {
    if (requestTimerRef.current !== undefined) {
      window.clearTimeout(requestTimerRef.current);
    }
  }, []);

  const applySessionList = useCallback(
    (payload: unknown) => {
      markRequestSettled();
      const next = applySessionListPayload(payload as CoachSessionListPayload);
      setCoachSessions(next.sessions);
      setCoachSessionsStatus(next.status);
      setCoachSessionsMessage(next.message);
      if (next.status === "ready" && next.sessions.length > 0) {
        writeCachedSessions(cacheScope, next.sessions);
      }
    },
    [cacheScope, markRequestSettled],
  );

  const requestCoachSessions = useCallback(() => {
    // With a hydrated cache the refresh stays quiet: the list remains on
    // screen while the authoritative fetch runs, so the click never waits.
    setCoachSessionsStatus((current) =>
      current === "ready" || current === "loading" ? current : "loading",
    );
    setCoachSessionsMessage(undefined);
    if (isBrowserPreview) {
      setCoachSessions([
        buildPreviewSessionEntry({
          previewSessionId,
          zh,
          conversationCount,
        }),
      ]);
      setCoachSessionsStatus("ready");
      return;
    }
    // The mount prefetch and the panel open can race. Keep one request in
    // flight; the current conversation renders immediately meanwhile.
    if (requestInFlightRef.current) {
      return;
    }
    markRequestStarted();
    postMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.listCoachSessions },
    });
  }, [conversationCount, isBrowserPreview, markRequestStarted, previewSessionId, zh]);

  // The list is the record of which main line each branch was asked from, so
  // the thread can say where a branch came from and the main line can point at it.
  useEffect(() => {
    useWorkbenchState.getState().recordBranchLinks(coachSessions);
  }, [coachSessions]);

  // Reset hydrated cache and prefetch guard whenever the active workspace scope
  // changes so history never leaks sessions from a previous workspace.
  useEffect(() => {
    if (previousCacheScopeRef.current === cacheScope) {
      return;
    }
    previousCacheScopeRef.current = cacheScope;
    markRequestSettled();
    prefetchedRef.current = false;
    const cached = readCachedSessions(cacheScope);
    setCoachSessions(cached);
    setCoachSessionsStatus(cached.length > 0 ? "ready" : "idle");
    setCoachSessionsMessage(undefined);
  }, [cacheScope, markRequestSettled]);

  // Prefetch once per workspace scope: the cache warms (and the sidecar starts
  // warming) long before the first history click.
  useEffect(() => {
    if (prefetchedRef.current || isBrowserPreview) {
      return;
    }
    prefetchedRef.current = true;
    setCoachSessionsStatus((current) => (current === "ready" ? current : "loading"));
    setCoachSessionsMessage(undefined);
    markRequestStarted();
    postMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.listCoachSessions },
    });
  }, [cacheScope, isBrowserPreview, markRequestStarted]);

  const toggleComposerHistoryMenu = useCallback(() => {
    setOpenMenu((current: ComposerContextMenu) => {
      const next = current === "history" ? undefined : "history";
      if (next === "history") {
        requestCoachSessions();
      }
      return next;
    });
  }, [requestCoachSessions, setOpenMenu]);

  const liveSession = useMemo(() => {
    if (conversationCount <= 0 || coachSessions.some((session) => session.is_active === true)) {
      return undefined;
    }
    return buildLiveSessionEntry({ zh, conversationCount });
  }, [coachSessions, conversationCount, zh]);
  const visibleCoachSessions = liveSession ? [liveSession, ...coachSessions] : coachSessions;

  const activateCoachSession = useCallback(
    (sessionId: string) => {
      const trimmed = sessionId.trim();
      if (!trimmed) {
        return;
      }
      setOpenMenu(undefined);
      const liveStream = useWorkbenchState.getState().streaming;
      if (!isBrowserPreview && liveStream.isStreaming) {
        postMessage({
          type: "session/cancelStreamMessage",
          payload: liveStream.streamMessageId ? { messageId: liveStream.streamMessageId } : undefined,
        });
      }
      useWorkbenchState.getState().resetStream();
      if (isBrowserPreview) {
        return;
      }
      postMessage({
        type: "command/execute",
        payload: {
          commandId: trainerCommands.activateCoachSession,
          payload: { sessionId: trimmed },
        },
      });
    },
    [isBrowserPreview, setOpenMenu],
  );

  const startNewCoachChat = useCallback(() => {
    setOpenMenu(undefined);
    const liveStream = useWorkbenchState.getState().streaming;
    if (!isBrowserPreview && liveStream.isStreaming) {
      postMessage({
        type: "session/cancelStreamMessage",
        payload: liveStream.streamMessageId ? { messageId: liveStream.streamMessageId } : undefined,
      });
    }
    onNewChatStart?.();
    if (isBrowserPreview) {
      setOperationMessage({
        tone: "info",
        message: zh
          ? "预览模式不会创建新会话。"
          : "Preview mode does not create new conversations.",
      }, "coach");
      return;
    }
    postMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.newCoachSession },
    });
  }, [isBrowserPreview, onNewChatStart, setOpenMenu, zh]);

  return {
    coachSessions: visibleCoachSessions,
    coachSessionsStatus,
    coachSessionsMessage,
    applySessionList,
    requestCoachSessions,
    toggleComposerHistoryMenu,
    activateCoachSession,
    startNewCoachChat,
  };
}
