/**
 * Whether a composer deck is on screen.
 *
 * One predicate decides both what renders and what the keyboard acts on, so
 * the deck a learner sees can never be the deck the arrow keys ignore. It used
 * to live inside the composer hook, where nothing could test it — and the
 * shortcut hint in the composer chrome re-derived its own, narrower version of
 * the command rule, so the hint could claim a deck that was not there and stay
 * silent about one that was.
 */

export type DismissedComposerDeck = "command" | "skill" | null | undefined;

export function isSkillDeckVisible({
  dismissedDeck,
  draft,
}: {
  dismissedDeck: DismissedComposerDeck;
  /** The draft the skill trigger reads: the coach draft outside a training flow. */
  draft: string;
}): boolean {
  return dismissedDeck !== "skill" && draft.startsWith("$");
}

export function isCommandDeckVisible({
  dismissedDeck,
  draft,
  usesTrainingFlow,
  suggestionCount,
  localCommandCount,
}: {
  dismissedDeck: DismissedComposerDeck;
  /** The draft the command trigger reads: the activity draft inside a training flow. */
  draft: string;
  usesTrainingFlow: boolean;
  /** Unified completions, which the deck offers in either flow. */
  suggestionCount: number;
  /** Sidebar control commands, which only the coach composer offers. */
  localCommandCount: number;
}): boolean {
  if (dismissedDeck === "command") {
    return false;
  }
  if (!draft.trim().startsWith("/")) {
    return false;
  }
  return suggestionCount > 0 || (!usesTrainingFlow && localCommandCount > 0);
}
