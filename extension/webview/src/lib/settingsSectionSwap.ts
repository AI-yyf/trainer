import { useEffect, useRef, type RefObject } from "react";

/**
 * Where focus belongs when a list of sections swaps for one section's detail.
 *
 * Both halves of the swap unmount or hide what the learner was standing on:
 * choosing a section unmounts the index, going back hides the detail. Without
 * a hand-off the focused control disappears and focus lands on the document
 * body, which reads as nothing at all to a screen reader and sends the
 * virtual cursor back to the top of the page.
 *
 * The rule is the one a browser applies to a navigation: focus the heading of
 * what just opened, and on the way back focus the entry that opened it.
 */
export function useSettingsSectionSwap({
  indexOpen,
  activeId,
  detailHeadingRef,
  rootRef,
}: {
  /** True while the index page is the surface on screen. */
  indexOpen: boolean;
  /** The section whose detail is open, or whose entry the index shows. */
  activeId: string;
  detailHeadingRef: RefObject<HTMLElement>;
  rootRef: RefObject<HTMLElement>;
}): void {
  const previous = useRef(indexOpen);
  useEffect(() => {
    const wasIndex = previous.current;
    if (wasIndex === indexOpen) {
      return;
    }
    previous.current = indexOpen;
    if (wasIndex) {
      // The detail just replaced the index: its heading is what the learner
      // needs to hear, and it is the only thing that can hold focus there.
      detailHeadingRef.current?.focus();
      return;
    }
    // The index just replaced the detail: hand focus back to the entry the
    // learner came from rather than to the top of the list.
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-settings-category="${activeId}"]`)
      ?.focus();
  }, [activeId, detailHeadingRef, indexOpen, rootRef]);
}
