/**
 * The keys a `role="menu"` owns.
 *
 * A menu is one tab stop. It opens on its first row, the arrow keys walk the
 * rows, and Escape or Tab closes it and hands focus back to the control that
 * opened it. Every row is a real button, so without this contract each row
 * would be a tab stop of its own and Tab would walk through the whole menu
 * before it ever left it.
 */
export type MenuKeyAction =
  | { kind: "focus"; index: number }
  | { kind: "dismiss" }
  | { kind: "ignore" };

/**
 * @param key the key that was pressed, with no modifiers taken into account
 * @param currentIndex the row that holds focus, or -1 when none does
 * @param count how many enabled rows the menu holds
 */
export function resolveMenuKey(key: string, currentIndex: number, count: number): MenuKeyAction {
  if (key === "Escape" || key === "Tab") {
    return { kind: "dismiss" };
  }
  if (count <= 0) {
    return { kind: "ignore" };
  }
  const last = count - 1;
  // A row that no longer exists (the menu shrank, or focus is on the trigger)
  // starts the walk from the end the key points at.
  const inside = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex <= last;
  if (key === "Home") {
    return { kind: "focus", index: 0 };
  }
  if (key === "End") {
    return { kind: "focus", index: last };
  }
  if (key === "ArrowDown") {
    return { kind: "focus", index: !inside || currentIndex === last ? 0 : currentIndex + 1 };
  }
  if (key === "ArrowUp") {
    return { kind: "focus", index: !inside || currentIndex === 0 ? last : currentIndex - 1 };
  }
  return { kind: "ignore" };
}
