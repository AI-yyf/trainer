import type { FlashRecallRating, NormalizedFlashAnswerMode } from "./interactiveFlashcardCopy";

const FSRS_KEY_RATING: Record<string, FlashRecallRating> = {
  "1": "again",
  "2": "hard",
  "3": "good",
  "4": "easy",
};

export function normalizeFlashAnswerMode(
  rawMode: string | undefined,
  choices: readonly string[],
): NormalizedFlashAnswerMode {
  const normalized = (rawMode ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (
    normalized === "multiple_choice" ||
    normalized === "multi_choice" ||
    normalized === "multi_select" ||
    normalized === "checkbox"
  ) {
    return choices.length > 0 ? "multiple_choice" : "text";
  }
  if (normalized === "true_false" || normalized === "boolean" || normalized === "tf") {
    return choices.length > 0 ? "true_false" : "text";
  }
  if (
    normalized === "single_choice" ||
    normalized === "choice" ||
    normalized === "mcq" ||
    normalized === "single_select"
  ) {
    return choices.length > 0 ? "single_choice" : "text";
  }
  if (
    normalized === "fill_blank" ||
    normalized === "fill_in_blank" ||
    normalized === "fill" ||
    normalized === "cloze"
  ) {
    return "fill_blank";
  }
  if (
    normalized === "sorting" ||
    normalized === "sort" ||
    normalized === "order" ||
    normalized === "ordering"
  ) {
    return choices.length > 1 ? "sorting" : "text";
  }
  if (choices.length > 0) {
    return "single_choice";
  }
  return "text";
}

export function detectBlankCount(promptText: string | undefined): number {
  const text = (promptText ?? "").trim();
  if (!text) return 1;
  // Avoid counting empty call parens like `def foo():` or `asyncio.run()` as blanks.
  const matches = text.match(/_{3,}|\{\d+\}|\[blank\]|（\s*）|(?<![A-Za-z0-9_])\(\s*\)/gi);
  if (!matches || matches.length === 0) return 1;
  return Math.min(6, matches.length);
}

export function choiceLetter(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

export function flashAnswersEquivalent(left?: string, right?: string): boolean {
  const normalize = (value?: string) => (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const a = normalize(left);
  const b = normalize(right);
  return Boolean(a && b && a === b);
}

export function resolveFlashChoiceIndexFromKey(key: string, count: number): number | null {
  if (count <= 0 || key.length !== 1) return null;
  if (key >= "1" && key <= "9") {
    const idx = Number(key) - 1;
    return idx < count ? idx : null;
  }
  const lower = key.toLowerCase();
  if (lower >= "a" && lower <= "i") {
    const idx = lower.charCodeAt(0) - 97;
    return idx < count ? idx : null;
  }
  return null;
}

export function resolveFlashRatingFromKey(key: string): FlashRecallRating | null {
  return FSRS_KEY_RATING[key] ?? null;
}

export function resolveNextRadioIndex(
  key: string,
  currentIndex: number | null,
  count: number,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown" || key === "ArrowRight") {
    return currentIndex === null ? 0 : (currentIndex + 1) % count;
  }
  if (key === "ArrowUp" || key === "ArrowLeft") {
    return currentIndex === null ? count - 1 : (currentIndex - 1 + count) % count;
  }
  return null;
}

export function isEditableKeyTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as { tagName?: string; isContentEditable?: boolean };
  const tag = (el.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}
