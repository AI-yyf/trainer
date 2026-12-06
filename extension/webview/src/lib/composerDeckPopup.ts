/**
 * What a composer deck tells the input that drives it.
 *
 * A deck is a listbox popup: the input keeps focus and names the highlighted
 * row with `aria-activedescendant`. The highlight can point past the end of
 * the list for a render — the rows shrink on the very keystroke that filtered
 * them — and a name that resolves to nothing is worse than no name at all, so
 * the index is clamped here instead of being trusted from the caller.
 */
export function activeDeckIndex(index: number, rowCount: number): number {
  if (rowCount <= 0) return -1;
  return Math.min(Math.max(index, 0), rowCount - 1);
}

/** The option id the input names, or undefined while no row is active. */
export function activeDeckOptionId(
  listboxId: string,
  index: number,
  rowCount: number,
): string | undefined {
  const active = activeDeckIndex(index, rowCount);
  return active >= 0 ? `${listboxId}-option-${active}` : undefined;
}
