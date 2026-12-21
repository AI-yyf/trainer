import { useLayoutEffect,useRef,type RefObject } from "react";
import type { ActiveWorkbenchView } from "../lib/types";
import { getPersistedSurfaceScrollPositions,useWorkbenchState } from "./useWorkbenchState";

const READING_SURFACES: Record<ActiveWorkbenchView, string> = {
  coach: ".coach-conversation-view__list",
  plan: ".plan-view",
  resources: ".resources-knowledge",
  training: ".training-pane",
  progress: ".progress-view-section",
  settings: ".settings-pane",
};

/** Locate the actual reading pane, rather than its non-scrolling shell. */
export function getSurfaceScrollElement(root: HTMLElement, view: ActiveWorkbenchView) {
  return root.querySelector<HTMLElement>(`[data-surface="${view}"] ${READING_SURFACES[view]}`);
}

/**
 * Scroll target for Coach auto-follow: keep the latest message visible even when
 * inline learning/practice footer cards sit beneath the thread.
 */
export function resolveCoachBottomScrollTop(container: HTMLElement): number {
  const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
  if (!container.querySelector(".coach-conversation-view__footer")) {
    return maxScrollTop;
  }
  const items = container.querySelectorAll<HTMLElement>(".coach-conversation-view__item");
  const lastItem = items.length > 0 ? items[items.length - 1] : undefined;
  if (!lastItem) {
    return maxScrollTop;
  }
  const containerRect = container.getBoundingClientRect();
  const itemRect = lastItem.getBoundingClientRect();
  const itemBottom = container.scrollTop + (itemRect.bottom - containerRect.top);
  let target = Math.max(0, Math.min(maxScrollTop, itemBottom - container.clientHeight + 16));

  // Prevent the inline practice toggle header from being sliced horizontally by
  // the bottom edge of the scroll list directly above the composer.
  const practiceHeader =
    container.querySelector<HTMLElement>(".inline-practice-slot__header") ??
    container.querySelector<HTMLElement>('[data-inline-practice-toggle="true"]');
  if (practiceHeader && container.clientHeight > 0) {
    const headerRect = practiceHeader.getBoundingClientRect();
    if (headerRect.height > 0) {
      const headerTop = container.scrollTop + (headerRect.top - containerRect.top);
      const headerBottom = headerTop + headerRect.height;
      const visibleBottom = target + container.clientHeight;
      if (headerTop < visibleBottom && headerBottom > visibleBottom) {
        const revealTarget = Math.min(maxScrollTop, Math.ceil(headerBottom - container.clientHeight + 10));
        const hideTarget = Math.max(0, Math.floor(headerTop - container.clientHeight - 4));
        const keepsMessageVisible =
          itemBottom - revealTarget >= Math.min(itemRect.height, container.clientHeight * 0.4);
        if (target === 0 || (keepsMessageVisible && revealTarget <= maxScrollTop)) {
          target = revealTarget;
        } else {
          target = hideTarget;
        }
      }
    }
  }
  return target;
}

/** Preserve reading positions by real workspace/session identity, including reload. */
export function useSurfaceScroll(containerRef: RefObject<HTMLElement>, activeView: ActiveWorkbenchView, scope: string) {
  const positions = useRef(new Map(Object.entries(getPersistedSurfaceScrollPositions())));
  const restoringSavedPosition = useRef(false);
  useLayoutEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const key = `${scope}\u0000${activeView}`;
    const saved = positions.current.get(key) ?? getPersistedSurfaceScrollPositions()[key];
    restoringSavedPosition.current = saved !== undefined;
    let pane: HTMLElement | null = null;
    let restoring = true;
    let timeout: number | undefined;
    let previousOverflowAnchor = "";
    const remember = () => { if (pane && !restoring) positions.current.set(key, pane.scrollTop); };
    const persist = () => {
      if (pane) useWorkbenchState.getState().rememberSurfaceScroll(key, positions.current.get(key) ?? pane.scrollTop);
    };
    const finishRestore = () => {
      if (!restoring) return;
      restoring = false;
      restoringSavedPosition.current = false;
      resize.disconnect();
      if (pane) pane.style.overflowAnchor = previousOverflowAnchor;
      remember();
    };
    const restore = () => {
      if (!pane || !restoring) return;
      if (activeView === "coach" && useWorkbenchState.getState().streaming.isStreaming) {
        finishRestore();
        return;
      }
      pane.scrollTop = saved ?? (activeView === "coach" ? resolveCoachBottomScrollTop(pane) : 0);
    };
    const resize = new ResizeObserver(restore);
    const connect = () => {
      if (pane) return;
      pane = getSurfaceScrollElement(root, activeView);
      if (!pane) return;
      // Offscreen content-visibility estimates settle after showing the pane.
      // Browser anchoring must not subtract their height changes from the
      // explicitly restored reading offset.
      previousOverflowAnchor = pane.style.overflowAnchor;
      pane.style.overflowAnchor = "none";
      mutations.disconnect();
      restore();
      resize.observe(pane);
      if (pane.firstElementChild) resize.observe(pane.firstElementChild);
      pane.addEventListener("scroll", remember, { passive: true });
      pane.addEventListener("wheel", finishRestore, { passive: true });
      pane.addEventListener("pointerdown", finishRestore, { passive: true });
      pane.addEventListener("keydown", finishRestore);
      timeout = window.setTimeout(finishRestore, saved !== undefined ? 1000 : 250);
    };
    // A lazy surface may mount after the shell's layout effect.
    const mutations = new MutationObserver(connect);
    mutations.observe(root, { childList: true, subtree: true });
    connect();
    const frame = window.requestAnimationFrame(restore);
    const unsubscribeStore = useWorkbenchState.subscribe((state, previous) => {
      if (activeView === "coach" && state.streaming.isStreaming && !previous.streaming.isStreaming) {
        finishRestore();
      }
    });
    const onPageHide = () => { remember(); persist(); };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      unsubscribeStore();
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      mutations.disconnect();
      resize.disconnect();
      if (pane) pane.style.overflowAnchor = previousOverflowAnchor;
      pane?.removeEventListener("scroll", remember);
      pane?.removeEventListener("wheel", finishRestore);
      pane?.removeEventListener("pointerdown", finishRestore);
      pane?.removeEventListener("keydown", finishRestore);
      window.removeEventListener("pagehide", onPageHide);
      persist();
    };
  }, [activeView, containerRef, scope]);
  return restoringSavedPosition;
}
