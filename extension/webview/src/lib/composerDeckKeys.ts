import { trainerSkillTriggerToken } from "../../../../shared/src/skillCatalog";

/**
 * What each key does to a composer deck.
 *
 * A deck is one listbox with one highlighted row, and every key acts on that
 * row. The rules live here, as pure functions, because they decide whether a
 * keystroke fills the composer, runs a command or sends the turn — a mistake
 * in them is a message the learner did not mean to send.
 */

/** One row of the "/" deck: a completion for the token, or a local command. */
export type CommandDeckRow<T> =
  | { kind: "suggestion"; command: string }
  | { kind: "local"; command: T };

export function commandDeckRowAt<T>(
  suggestions: readonly string[],
  commands: readonly T[],
  index: number,
): CommandDeckRow<T> | undefined {
  if (!Number.isInteger(index) || index < 0) return undefined;
  if (index < suggestions.length) return { kind: "suggestion", command: suggestions[index] };
  const command = commands[index - suggestions.length];
  return command === undefined ? undefined : { kind: "local", command };
}

/** The row a highlight index names, or -1 when it names none. */
function clampIndex(index: number, rowCount: number): number {
  if (rowCount <= 0 || !Number.isInteger(index)) return -1;
  return Math.min(Math.max(index, 0), rowCount - 1);
}

function movedIndex(index: number, rowCount: number, direction: 1 | -1): number {
  const current = clampIndex(index, rowCount);
  if (current < 0) return -1;
  const next = current + direction;
  return next < 0 ? rowCount - 1 : next >= rowCount ? 0 : next;
}

export type CommandDeckKeyAction<T> =
  /** Not a deck key: let the composer handle it. */
  | { kind: "ignore" }
  /** An arrow key moved the highlight. */
  | { kind: "highlight"; index: number }
  /** Tab: fill the composer with the highlighted row. */
  | { kind: "complete"; row: CommandDeckRow<T> }
  /** Enter on a local command: run it. */
  | { kind: "run"; command: T }
  /** Enter on a completion the draft already is: send the turn. */
  | { kind: "submit" }
  | { kind: "dismiss" };

export function resolveCommandDeckKey<T>({
  key,
  shiftKey = false,
  metaKey = false,
  ctrlKey = false,
  altKey = false,
  suggestions,
  commands,
  activeIndex,
  draft,
}: {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  suggestions: readonly string[];
  commands: readonly T[];
  activeIndex: number;
  /** The trimmed draft that opened the deck. */
  draft: string;
}): CommandDeckKeyAction<T> {
  const rowCount = suggestions.length + commands.length;
  if (rowCount === 0) return { kind: "ignore" };
  const plain = !shiftKey && !metaKey && !ctrlKey && !altKey;

  if (key === "Escape") return { kind: "dismiss" };

  if (key === "ArrowDown" || key === "ArrowUp") {
    // A modified arrow belongs to the caret, not to the deck.
    if (!plain) return { kind: "ignore" };
    const index = movedIndex(activeIndex, rowCount, key === "ArrowDown" ? 1 : -1);
    return index < 0 ? { kind: "ignore" } : { kind: "highlight", index };
  }

  if (key === "Tab") {
    if (!plain) return { kind: "ignore" };
    const row = commandDeckRowAt(suggestions, commands, clampIndex(activeIndex, rowCount));
    return row ? { kind: "complete", row } : { kind: "ignore" };
  }

  if (key === "Enter" && !shiftKey && !metaKey && !ctrlKey) {
    const row = commandDeckRowAt(suggestions, commands, clampIndex(activeIndex, rowCount));
    if (!row) return { kind: "ignore" };
    if (row.kind === "local") return { kind: "run", command: row.command };
    // The draft already is this completion: Enter sends the turn rather than
    // refilling the composer with the text it already holds.
    return draft.toLowerCase() === row.command.toLowerCase()
      ? { kind: "submit" }
      : { kind: "complete", row };
  }

  return { kind: "ignore" };
}

export type SkillDeckKeyAction<T> =
  | { kind: "ignore" }
  | { kind: "highlight"; index: number }
  /** Tab or Enter: resolve the composer to the highlighted skill. */
  | { kind: "select"; skill: T }
  /** Enter on "$skill args": the draft already resolves, so send the turn. */
  | { kind: "submit" }
  | { kind: "dismiss" };

export function resolveSkillDeckKey<T extends { trigger: string }>({
  key,
  shiftKey = false,
  metaKey = false,
  ctrlKey = false,
  altKey = false,
  skills,
  activeIndex,
  draft,
}: {
  key: string;
  shiftKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  skills: readonly T[];
  activeIndex: number;
  /** The trimmed draft that opened the deck. */
  draft: string;
}): SkillDeckKeyAction<T> {
  if (skills.length === 0) return { kind: "ignore" };
  const plain = !shiftKey && !metaKey && !ctrlKey && !altKey;

  if (key === "Escape") return { kind: "dismiss" };

  if (key === "ArrowDown" || key === "ArrowUp") {
    if (!plain) return { kind: "ignore" };
    const index = movedIndex(activeIndex, skills.length, key === "ArrowDown" ? 1 : -1);
    return index < 0 ? { kind: "ignore" } : { kind: "highlight", index };
  }

  const skill = skills[clampIndex(activeIndex, skills.length)];

  if (key === "Tab") {
    if (!plain) return { kind: "ignore" };
    return skill ? { kind: "select", skill } : { kind: "ignore" };
  }

  if (key === "Enter" && !shiftKey && !metaKey && !ctrlKey) {
    if (!skill) return { kind: "ignore" };
    const typedTrigger = trainerSkillTriggerToken(draft);
    const alreadyResolvedWithArgs =
      typedTrigger !== undefined &&
      draft.length > typedTrigger.length &&
      skill.trigger.toLowerCase() === typedTrigger.toLowerCase();
    return alreadyResolvedWithArgs ? { kind: "submit" } : { kind: "select", skill };
  }

  return { kind: "ignore" };
}
