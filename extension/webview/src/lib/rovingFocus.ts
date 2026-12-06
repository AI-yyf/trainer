/**
 * Arrow-key movement inside a roving group (radiogroup, tablist, toolbar).
 *
 * Only one item in such a group is in the tab order; the arrow keys move
 * between the items. The arithmetic lives here so every group wraps the same
 * way and a group that has not been focused yet enters from the end the key
 * points at instead of jumping to an arbitrary item.
 */

export type RovingOrientation = "horizontal" | "vertical" | "both";

const FORWARD_KEYS: Record<RovingOrientation, readonly string[]> = {
  horizontal: ["ArrowRight"],
  vertical: ["ArrowDown"],
  both: ["ArrowRight", "ArrowDown"],
};

const BACKWARD_KEYS: Record<RovingOrientation, readonly string[]> = {
  horizontal: ["ArrowLeft"],
  vertical: ["ArrowUp"],
  both: ["ArrowLeft", "ArrowUp"],
};

/**
 * The index an arrow key moves to, or null when the key is not a movement key.
 * Movement wraps at both ends.
 */
export function nextRovingIndex(
  key: string,
  currentIndex: number,
  count: number,
  orientation: RovingOrientation = "horizontal",
): number | null {
  if (count <= 0) {
    return null;
  }
  if (key === "Home") {
    return 0;
  }
  if (key === "End") {
    return count - 1;
  }
  const forward = FORWARD_KEYS[orientation].includes(key);
  const backward = BACKWARD_KEYS[orientation].includes(key);
  if (!forward && !backward) {
    return null;
  }
  if (currentIndex < 0 || currentIndex >= count) {
    return forward ? 0 : count - 1;
  }
  return forward ? (currentIndex + 1) % count : (currentIndex - 1 + count) % count;
}
