import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from "react";
import type { ActiveWorkbenchView } from "../lib/types";
import { getSurfaceScrollElement, resolveCoachBottomScrollTop } from "./useSurfaceScroll";
import { useWorkbenchState } from "./useWorkbenchState";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** Auto-follow owns live turns; saved reading positions belong to useSurfaceScroll. */
export function useCoachAutoScroll({
  viewContentRef, activeView, scope, conversationLength, lastMessageRole,
  optimisticLength, isStreaming, coachAutoScrollPinnedRef, restoringSavedPosition,
}: {
  viewContentRef: RefObject<HTMLElement>;
  activeView: ActiveWorkbenchView;
  scope: string;
  conversationLength: number;
  lastMessageRole?: string;
  optimisticLength: number;
  isStreaming: boolean;
  coachAutoScrollPinnedRef: MutableRefObject<boolean>;
  restoringSavedPosition: RefObject<boolean>;
}) {
  const coachWasStreamingRef = useRef(false);
  const coachViewIdentityRef = useRef<string | null>(null);
  const coachConversationLengthRef = useRef(0);
  const coachOptimisticLengthRef = useRef(0);
  // The imperative streaming subscription below reads the active view without
  // re-subscribing; keep the latest value in a ref.
  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;

  const smoothScrollToBottom = useCallback(() => {
    const container =
      viewContentRef.current && getSurfaceScrollElement(viewContentRef.current, "coach");
    if (!container) {
      return;
    }
    coachAutoScrollPinnedRef.current = true;
    useWorkbenchState.getState().setCoachScrolledUp(false);
    const targetTop = resolveCoachBottomScrollTop(container);
    if (typeof container.scrollTo === "function") {
      container.scrollTo({
        top: targetTop,
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    } else {
      container.scrollTop = targetTop;
    }
  }, [coachAutoScrollPinnedRef, viewContentRef]);

  useEffect(() => {
    const viewChanged =
      coachViewIdentityRef.current !== null && coachViewIdentityRef.current !== activeView;
    coachViewIdentityRef.current = activeView;
    if (activeView !== "coach") {
      useWorkbenchState.getState().setCoachScrolledUp(false);
      return;
    }

    const container = viewContentRef.current && getSurfaceScrollElement(viewContentRef.current, "coach");
    if (!container) {
      return;
    }

    // Stick-to-bottom only while the reader is already at (or near) the
    // bottom; scrolling up during a stream must stay respected.
    const distanceFromBottom = () =>
      Math.max(0, resolveCoachBottomScrollTop(container) - container.scrollTop);
    const isPinnedToBottom = () => distanceFromBottom() < 120;
    const syncScrolledUp = () => {
      const scrollable = container.scrollHeight - container.clientHeight > 140;
      useWorkbenchState.getState().setCoachScrolledUp(scrollable && distanceFromBottom() > 140);
    };

    let lastScrollTop = container.scrollTop;
    const handleScroll = () => {
      if (restoringSavedPosition.current) return;
      const currentScrollTop = container.scrollTop;
      const bottomEdgeDistance = distanceFromBottom();
      // Ignore tiny macOS trackpad rubber-band rebounds near the bottom edge
      // so elastic overscroll never detaches live streaming auto-follow.
      const scrolledUp = currentScrollTop < lastScrollTop - 18 && bottomEdgeDistance > 48;
      lastScrollTop = currentScrollTop;
      if (scrolledUp) {
        coachAutoScrollPinnedRef.current = false;
      } else if (isPinnedToBottom()) {
        coachAutoScrollPinnedRef.current = true;
      }
      syncScrolledUp();
    };
    container.addEventListener("scroll", handleScroll, { passive: true });

    // A send always reveals the turn the learner just started, even when they
    // were reading older messages. Once streaming is running, the pin follows
    // their scroll position again so browsing history stays respected.
    const streamingStarted = isStreaming && !coachWasStreamingRef.current;
    const streamingEnded = !isStreaming && coachWasStreamingRef.current;
    coachWasStreamingRef.current = isStreaming;
    // The learner's own turn must always be visible, even when the streaming
    // edge was already consumed (a restored stream, or a mount that happened
    // mid-turn). Otherwise the reply lands below the fold and the thread looks
    // stuck.
    const serverConversationGrew = conversationLength > coachConversationLengthRef.current;
    const optimisticGrew = optimisticLength > coachOptimisticLengthRef.current;
    coachConversationLengthRef.current = conversationLength;
    coachOptimisticLengthRef.current = optimisticLength;
    const conversationGrew = serverConversationGrew || optimisticGrew;
    const learnerTurn =
      optimisticGrew ||
      (serverConversationGrew &&
        lastMessageRole === "user");
    const previouslyPinned = coachAutoScrollPinnedRef.current;
    coachAutoScrollPinnedRef.current =
      (streamingStarted && !viewChanged) ||
      learnerTurn ||
      ((conversationGrew || streamingEnded) && !viewChanged && previouslyPinned) ||
      isPinnedToBottom();
    if (restoringSavedPosition.current && !streamingStarted && !optimisticGrew) {
      coachAutoScrollPinnedRef.current = false;
    }
    const scrollToBottom = (smooth = false) => {
      if (restoringSavedPosition.current) return;
      const targetTop = resolveCoachBottomScrollTop(container);
      if (smooth && typeof container.scrollTo === "function" && !prefersReducedMotion()) {
        container.scrollTo({ top: targetTop, behavior: "smooth" });
      } else {
        container.scrollTop = targetTop;
      }
      lastScrollTop = container.scrollTop;
      useWorkbenchState.getState().setCoachScrolledUp(false);
    };
    if (coachAutoScrollPinnedRef.current && (streamingStarted || learnerTurn || conversationGrew || streamingEnded)) {
      scrollToBottom(learnerTurn && !previouslyPinned);
    } else {
      syncScrolledUp();
    }
    const handle = window.requestAnimationFrame(() => {
      if (coachAutoScrollPinnedRef.current) {
        scrollToBottom(false);
      } else {
        syncScrolledUp();
      }
    });
    const settle =
      streamingStarted || conversationGrew || streamingEnded
        ? window.setTimeout(() => {
            if (coachAutoScrollPinnedRef.current) {
              scrollToBottom(false);
            } else {
              syncScrolledUp();
            }
          }, 90)
        : undefined;

    return () => {
      window.cancelAnimationFrame(handle);
      if (settle !== undefined) {
        window.clearTimeout(settle);
      }
      container.removeEventListener("scroll", handleScroll);
    };
  }, [activeView, conversationLength, optimisticLength, isStreaming, lastMessageRole, scope, viewContentRef, coachAutoScrollPinnedRef, restoringSavedPosition]);

  // Per-chunk content, reasoning, and agent stages are not part of App's subscription;
  // the stick-to-bottom pin follows the store directly so every live stage
  // transition, tool call, thinking chunk, and reply chunk re-sticks without an App re-render.
  useEffect(() => {
    let rafHandle: number | undefined;
    const unsubscribe = useWorkbenchState.subscribe((state, previous) => {
      if (state.coachScrollToBottomNonce !== previous.coachScrollToBottomNonce) {
        if (activeViewRef.current === "coach") {
          smoothScrollToBottom();
        }
        return;
      }
      const streamProgressed =
        state.streaming.streamedContent !== previous.streaming.streamedContent ||
        state.streaming.streamedReasoning !== previous.streaming.streamedReasoning ||
        state.streaming.agentActivity.length !== previous.streaming.agentActivity.length ||
        state.streaming.liveStageKind !== previous.streaming.liveStageKind ||
        (state.streaming.isStreaming && !previous.streaming.isStreaming);
      if (!streamProgressed) {
        return;
      }
      if (activeViewRef.current !== "coach" || restoringSavedPosition.current) {
        return;
      }
      const container =
        viewContentRef.current && getSurfaceScrollElement(viewContentRef.current, "coach");
      if (!container) {
        return;
      }
      if (!coachAutoScrollPinnedRef.current) {
        const dist = Math.max(0, resolveCoachBottomScrollTop(container) - container.scrollTop);
        if (dist > 140) {
          useWorkbenchState.getState().setCoachScrolledUp(true);
        }
        return;
      }
      // Coalesce streaming scroll updates into a single post-commit animation frame
      // and skip no-op writes so rapid reasoning/tool frames never thrash layout.
      if (rafHandle !== undefined) {
        return;
      }
      rafHandle = window.requestAnimationFrame(() => {
        rafHandle = undefined;
        if (activeViewRef.current !== "coach" || !coachAutoScrollPinnedRef.current || restoringSavedPosition.current) {
          return;
        }
        const targetTop = resolveCoachBottomScrollTop(container);
        if (Math.abs(container.scrollTop - targetTop) >= 1) {
          container.scrollTop = targetTop;
        }
      });
    });
    return () => {
      if (rafHandle !== undefined) {
        window.cancelAnimationFrame(rafHandle);
      }
      unsubscribe();
    };
  }, [coachAutoScrollPinnedRef, restoringSavedPosition, smoothScrollToBottom, viewContentRef]);

  return {
    scrollToBottom: smoothScrollToBottom,
  };
}
