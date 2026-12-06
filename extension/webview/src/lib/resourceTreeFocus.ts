/**
 * Which element inside a resource-tree node takes focus.
 *
 * A folder node renders as a `role="group"` container that wraps a
 * CollapseSection. The control a keyboard user needs is the collapse header
 * button — it owns `aria-expanded`/`aria-controls`, and Enter and Space
 * toggle it — while the container only carries the folder's name and its
 * descendant count. Focusing the container hands a screen reader a group with
 * no state and leaves the learner one keystroke away from the control they
 * actually moved to.
 *
 * Leaf rows are their own focus target, so they come back unchanged.
 */
export function resolveTreeFocusTarget(node: HTMLElement): HTMLElement {
  if (node.getAttribute("role") !== "group") {
    return node;
  }
  for (const child of Array.from(node.children)) {
    if (!child.classList.contains("collapse-section")) {
      continue;
    }
    const header = child.querySelector<HTMLElement>(".collapse-section__header");
    if (header) {
      return header;
    }
  }
  return node;
}
