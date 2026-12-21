import { useCallback,useEffect,useRef,useState } from "react";

import type { ActiveWorkbenchView,ConversationMessage } from "../lib/types";

/**
 * Coach-conversation controller (DESIGN.md §3, round 3).
 *
 * Owns the conversation domain's local interaction state so App only
 * assembles: optimistic user echoes, the one-at-a-time reply action with its
 * 30s guard, the browser-preview session id, the view that produced the last
 * turn, and the context-transition signature.
 */

const PENDING_MESSAGE_ACTION_TIMEOUT_MS = 30_000;
const CARD_GENERATION_ACTION_TIMEOUT_MS = 135_000;
const OPTIMISTIC_TURN_TTL_MS = 120_000;

interface OptimisticTurn {
  id: string;
  body: string;
  imagePreviews?: ConversationMessage["imagePreviews"];
  baseLength: number;
  sourceView: ActiveWorkbenchView;
  createdAt: number;
  /**
   * An interjection the running reply took. The transcript gets it only when
   * the reply reads it, and the snapshot reaches this webview only when the
   * reply ends — a slow model can take minutes — so it is not let go by the
   * ordinary echo lifetime, which would make it vanish and come back.
   */
  untilReplyEnds?: boolean;
}

interface CoachContextTransition {
  signature: string;
  conversationLength: number;
}

export function useCoachConversationController({
  conversation,
  replyInFlight = false,
  onOptimisticTurnAppended,
}: {
  conversation: ConversationMessage[];
  /** A reply is streaming: echoes bound to it stay for as long as it runs. */
  replyInFlight?: boolean;
  /** App keeps its own scroll pin; an echo re-pins the conversation. */
  onOptimisticTurnAppended?: () => void;
}) {
  const [optimisticTurns, setOptimisticTurns] = useState<OptimisticTurn[]>([]);
  // The echo records the conversation length at send time; keep the latest
  // value in a ref so the callback stays stable across renders.
  const conversationLengthRef = useRef(conversation.length);
  conversationLengthRef.current = conversation.length;
  const appendOptimisticTurn = useCallback((
    body: string,
    sourceView: ActiveWorkbenchView = "coach",
    imagePreviews?: ConversationMessage["imagePreviews"],
    options?: { untilReplyEnds?: boolean },
  ) => {
    const trimmed = body.trim();
    const previews = imagePreviews?.length ? imagePreviews : undefined;
    if (!trimmed && !previews) {
      return;
    }
    setOptimisticTurns((current) => [
      ...current,
      {
        id: `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        body: trimmed,
        sourceView,
        ...(previews ? { imagePreviews: previews } : {}),
        baseLength: conversationLengthRef.current,
        createdAt: Date.now(),
        ...(options?.untilReplyEnds ? { untilReplyEnds: true } : {}),
      },
    ]);
    onOptimisticTurnAppended?.();
  }, [onOptimisticTurnAppended]);

  const clearOptimisticTurns = useCallback(() => {
    setOptimisticTurns([]);
  }, []);

  /** Drop the echo of one message: an interjection the reply could not take never reaches the transcript. */
  const dropOptimisticTurn = useCallback((body: string) => {
    const trimmed = body.trim();
    if (!trimmed) {
      return;
    }
    setOptimisticTurns((current) => {
      for (let i = current.length - 1; i >= 0; i -= 1) {
        if (current[i].body.trim() === trimmed) {
          return [...current.slice(0, i), ...current.slice(i + 1)];
        }
      }
      return current;
    });
  }, []);

  // Drop echoes once the server-confirmed turn lands at the same position (or
  // they outlive their TTL, or the conversation switches to a shorter session).
  useEffect(() => {
    setOptimisticTurns((current) => {
      if (current.length === 0) {
        return current;
      }
      const now = Date.now();
      const next = current.filter((entry) => {
        if (!entry.untilReplyEnds && now - entry.createdAt > OPTIMISTIC_TURN_TTL_MS) {
          return false;
        }
        if (conversation.length < entry.baseLength) {
          return false;
        }
        if (entry.baseLength === conversation.length) {
          return true;
        }
        const tail = conversation.slice(entry.baseLength);
        const entryText = entry.body.trim();
        return !tail.some((item) => {
          if (item.role !== "user") return false;
          if (entryText) return item.body.trim() === entryText;
          if (entry.imagePreviews?.length) {
            return (
              item.body.trim() === "" ||
              Boolean(item.imagePreviews?.length) ||
              Boolean(item.attachments?.length)
            );
          }
          return item.body.trim() === "";
        });
      });
      return next.length === current.length ? current : next;
    });
  }, [conversation]);

  // Expire orphaned optimistic echoes on a real timer even when no subsequent
  // conversation update arrives (e.g., dropped host response or silent abort).
  useEffect(() => {
    if (optimisticTurns.length === 0) {
      return;
    }
    const now = Date.now();
    let earliestExpiry = Number.POSITIVE_INFINITY;
    for (const entry of optimisticTurns) {
      if (entry.untilReplyEnds) {
        continue;
      }
      const expiresAt = entry.createdAt + OPTIMISTIC_TURN_TTL_MS;
      if (expiresAt < earliestExpiry) {
        earliestExpiry = expiresAt;
      }
    }
    if (!Number.isFinite(earliestExpiry)) {
      return;
    }
    const delayMs = Math.max(0, earliestExpiry - now + 50);
    const timer = window.setTimeout(() => {
      const cutoff = Date.now();
      setOptimisticTurns((current) => {
        const next = current.filter(
          (entry) => entry.untilReplyEnds || cutoff - entry.createdAt <= OPTIMISTIC_TURN_TTL_MS,
        );
        return next.length === current.length ? current : next;
      });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [optimisticTurns]);

  // The reply that took an interjection has ended: its snapshot has reached
  // this webview, so the interjection is in the conversation now, or was never
  // taken (a rejected one was dropped on the spot). The echo goes back to the
  // ordinary rule, which lets it go at once in the first case.
  const replyWasInFlight = useRef(false);
  useEffect(() => {
    if (replyInFlight) {
      replyWasInFlight.current = true;
      return;
    }
    if (!replyWasInFlight.current) {
      return;
    }
    replyWasInFlight.current = false;
    setOptimisticTurns((current) => {
      if (!current.some((entry) => entry.untilReplyEnds)) {
        return current;
      }
      const now = Date.now();
      return current.map((entry) =>
        entry.untilReplyEnds ? { ...entry, untilReplyEnds: false, createdAt: now } : entry,
      );
    });
  }, [replyInFlight]);

  const [pendingMessageAction, setPendingMessageAction] = useState<string | null>(null);
  const pendingMessageActionRef = useRef<string | null>(null);
  const pendingMessageActionTimeoutRef = useRef<number | undefined>(undefined);

  /**
   * Arms the one-at-a-time reply action. Returns false when another action is
   * still pending (the caller must not start a second one). Save-to-resource
   * settles through its own upload ack, so it skips the 30s guard.
   */
  const beginPendingMessageAction = useCallback((key: string) => {
    if (pendingMessageActionRef.current) {
      return false;
    }
    pendingMessageActionRef.current = key;
    setPendingMessageAction(key);
    if (pendingMessageActionTimeoutRef.current !== undefined) {
      window.clearTimeout(pendingMessageActionTimeoutRef.current);
    }
    if (!key.endsWith(":save-resource")) {
      const timeoutMs =
        key.endsWith(":training-card") || key.endsWith(":flash-card")
          ? CARD_GENERATION_ACTION_TIMEOUT_MS
          : PENDING_MESSAGE_ACTION_TIMEOUT_MS;
      pendingMessageActionTimeoutRef.current = window.setTimeout(() => {
        pendingMessageActionRef.current = null;
        setPendingMessageAction(null);
        pendingMessageActionTimeoutRef.current = undefined;
      }, timeoutMs);
    }
    return true;
  }, []);

  const finishPendingMessageAction = useCallback(() => {
    if (pendingMessageActionTimeoutRef.current !== undefined) {
      window.clearTimeout(pendingMessageActionTimeoutRef.current);
      pendingMessageActionTimeoutRef.current = undefined;
    }
    pendingMessageActionRef.current = null;
    setPendingMessageAction(null);
  }, []);

  /**
   * An unrelated status (or a new stream) settles a stale action — except the
   * save-to-resource upload and the research-brief preparation, which wait for
   * their own request-id acks.
   */
  const clearPendingMessageActionUnless = useCallback((keepSuffixes: string | string[]) => {
    const suffixes = Array.isArray(keepSuffixes) ? keepSuffixes : [keepSuffixes];
    if (suffixes.some((suffix) => pendingMessageActionRef.current?.endsWith(suffix))) {
      return;
    }
    if (pendingMessageActionTimeoutRef.current !== undefined) {
      window.clearTimeout(pendingMessageActionTimeoutRef.current);
      pendingMessageActionTimeoutRef.current = undefined;
    }
    pendingMessageActionRef.current = null;
    setPendingMessageAction(null);
  }, []);

  const [previewSessionId, setPreviewSessionId] = useState<string>();
  const [lastTurnView, setLastTurnView] = useState<ActiveWorkbenchView>();
  const [coachContextTransition, setCoachContextTransition] = useState<CoachContextTransition>();

  useEffect(() => {
    return () => {
      if (pendingMessageActionTimeoutRef.current !== undefined) {
        window.clearTimeout(pendingMessageActionTimeoutRef.current);
        pendingMessageActionTimeoutRef.current = undefined;
      }
    };
  }, []);

  return {
    optimisticTurns,
    clearOptimisticTurns,
    dropOptimisticTurn,
    appendOptimisticTurn,
    pendingMessageAction,
    beginPendingMessageAction,
    finishPendingMessageAction,
    clearPendingMessageActionUnless,
    previewSessionId,
    setPreviewSessionId,
    lastTurnView,
    setLastTurnView,
    coachContextTransition,
    setCoachContextTransition,
  };
}
