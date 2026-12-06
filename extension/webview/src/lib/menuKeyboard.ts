/**
 * Keyboard handling for the popup menus (`role="menu"` + `role="menuitem"`).
 *
 * A menu that opens without taking focus is not reachable: its items sit at
 * the end of the document, so a keyboard user would have to tab past every
 * control in between to get to them. These helpers move focus into the menu
 * when it opens, walk the items with the arrow keys, and hand focus back to
 * the control that opened the menu when it closes without anything else
 * claiming focus.
 */

const MENU_ITEM_SELECTOR = '[role="menuitem"]';

/** The items a keyboard user can land on, in document order. */
export function menuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
    (item) => !item.hasAttribute("disabled") && item.getAttribute("aria-hidden") !== "true",
  );
}

/** Focuses the first enabled item. Returns true when something took focus. */
export function focusFirstMenuItem(menu: HTMLElement | null): boolean {
  const first = menu ? menuItems(menu)[0] : undefined;
  first?.focus();
  return Boolean(first);
}

/**
 * Moves focus within the menu. Returns true when the key was handled, so the
 * caller knows whether to stop the browser's own arrow behaviour.
 */
export function moveMenuItemFocus(menu: HTMLElement, key: string): boolean {
  const items = menuItems(menu);
  if (items.length === 0) {
    return false;
  }
  const active = menu.ownerDocument.activeElement;
  const index = active ? items.indexOf(active as HTMLElement) : -1;
  let next: number;
  switch (key) {
    case "ArrowDown":
      next = index < 0 ? 0 : (index + 1) % items.length;
      break;
    case "ArrowUp":
      next = index <= 0 ? items.length - 1 : index - 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = items.length - 1;
      break;
    default:
      return false;
  }
  items[next]?.focus();
  return true;
}

/**
 * The control focus returns to when a menu closes: whatever holds focus when
 * the menu opens, falling back to the element the event came from for the
 * hosts that do not move focus on a click.
 */
export function resolveMenuTrigger(active: Element | null, fallback: HTMLElement): HTMLElement {
  return active instanceof HTMLElement && active !== active.ownerDocument.body ? active : fallback;
}

/**
 * Gives focus back to the control that opened the menu — unless the action the
 * learner picked already moved focus somewhere (a confirmation dialog, an
 * inline editor). Stealing focus back from a control that just appeared would
 * undo the hand-off that control exists to make.
 */
export function restoreMenuTriggerFocus(
  trigger: HTMLElement | null,
  closingMenu?: HTMLElement | null,
): void {
  if (!trigger || !trigger.isConnected) {
    return;
  }
  const doc = trigger.ownerDocument;
  const active = doc.activeElement;
  const claimedElsewhere =
    Boolean(active) &&
    active !== doc.body &&
    doc.contains(active) &&
    !closingMenu?.contains(active as Node);
  if (claimedElsewhere) {
    return;
  }
  trigger.focus();
}
