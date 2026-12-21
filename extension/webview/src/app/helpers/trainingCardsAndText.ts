import { localizeTrainingNextHopLabel } from "../../../../../shared/src/trainingCoachBridge";
import type {
  ComposerLanguage,
  TrainingCardCandidate,
  TrainingLearningFamily,
  WorkspaceTrainingState,
} from "../../lib/types";
import type { TrainingRestoreContext } from "../../stores";
import { isLanguageAlignedUiText, looksLikeChineseMojibake } from "./languageAlignment";

export function compactDefinedValues(values: Array<string | null | undefined>, fallback: string): string {
  const resolved = values.filter(Boolean) as string[];
  return resolved.length > 0 ? resolved.join(" · ") : fallback;
}

export function truncateInlineText(value: string | undefined, limit = 56): string | undefined {
  const normalized = value?.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return undefined;
  }
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

export function isTerminallyTruncatedText(value: string | undefined): boolean {
  return /(?:…|\.{3})\s*$/u.test(value?.trim() ?? "");
}

export function normalizeInlineComparisonText(value: string | undefined): string {
  return value?.replace(/\s+/g, " ").trim().toLowerCase() ?? "";
}

export function pickFirstText(...values: Array<string | undefined | null>): string | undefined {
  // These candidates arrive from the host, so the runtime value can be
  // something other than the declared string. A malformed field must not take
  // the whole workbench down.
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

// Training evidence text (evaluator summaries, handoff templates, card-router
// routing defaults) is localized by the sidecar per the workspace response
// language, so the view uses host text directly via pickFirstText — no
// language-alignment re-picking layer.

export function pickLanguageAlignedTrainingList(
  language: ComposerLanguage,
  values: Array<string | undefined | null>,
): string[] {
  const normalized = values
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  const aligned = normalized.filter((value) => isLanguageAlignedUiText(language, value));
  if (aligned.length > 0) {
    return Array.from(new Set(aligned));
  }
  if (language === "zh-CN") {
    return Array.from(new Set(normalized.filter((value) => !looksLikeChineseMojibake(value))));
  }
  return [];
}

export function joinInlineMeta(values: Array<string | undefined | null>): string | undefined {
  const resolved = values
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  return resolved.length > 0 ? resolved.join(" · ") : undefined;
}

export function trainingExpectedSymbols(...groups: Array<string[] | undefined>): string[] {
  return Array.from(
    new Set(
      groups
        .flatMap((group) => group ?? [])
        .map((symbol) => symbol.trim())
        .filter(Boolean),
    ),
  );
}

type TrainingSubjectCard = {
  learningFamily?: TrainingLearningFamily;
  learningSubtype?: string;
  knowledgeType?: string;
  scenarioPack?: string;
  focusArea?: string;
  targetSkill?: string;
  problemStatement?: string;
  scenario?: string;
  filesToTouch?: string[];
  apiHints?: string[];
  expectedSymbols?: string[];
};

function normalizeTrainingLearningFamily(value: string | undefined): TrainingLearningFamily | undefined {
  return value === "code" || value === "theory" ? value : undefined;
}

export function resolveTrainingLearningSubtype(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => Boolean(value?.trim()))?.trim();
}

export function resolveTrainingLearningFamily(...cards: Array<TrainingSubjectCard | undefined>): TrainingLearningFamily {
  for (const card of cards) {
    const explicit = normalizeTrainingLearningFamily(card?.learningFamily);
    if (explicit) {
      return explicit;
    }
    const subtype = card?.learningSubtype?.trim().toLowerCase();
    if (subtype && ["remote", "debug", "function", "implementation"].includes(subtype)) {
      return "code";
    }
    if (subtype && ["derivation", "writing", "memorization", "reading", "concept"].includes(subtype)) {
      return "theory";
    }
  }

  const scenarioPack = cards
    .map((card) => card?.scenarioPack?.trim().toLowerCase())
    .find(Boolean);
  if (
    scenarioPack &&
    [
      "remote_workspace",
      "remote_boundary",
      "debug_loop",
      "minimal_debug_loop",
      "function_guidance",
      "function_contract_recovery",
    ].includes(scenarioPack)
  ) {
    return "code";
  }

  if (
    cards.some(
      (card) =>
        Boolean(card?.filesToTouch?.length) ||
        Boolean(card?.apiHints?.length) ||
        Boolean(card?.expectedSymbols?.length),
    )
  ) {
    return "code";
  }

  const blob = cards
    .flatMap((card) => [
      card?.knowledgeType,
      card?.scenarioPack,
      card?.learningSubtype,
      card?.focusArea,
      card?.targetSkill,
      card?.problemStatement,
      card?.scenario,
    ])
    .filter((value): value is string => Boolean(value?.trim()))
    .join(" ")
    .toLowerCase();

  if (
    /(remote|debug|breakpoint|launch\.json|signature help|call site|hover|definition|workspace|repo|repository|api|protocol|endpoint|patch|refactor|test|diagnostic|ssh|wsl|dev container|code|function)/u.test(
      blob,
    )
  ) {
    return "code";
  }

  if (
    /(math|deriv|proof|equation|calculus|reading|passage|essay|sentence|grammar|translation|memor|recall|flash|book|novel|medicine|politics|history|concept)/u.test(
      blob,
    )
  ) {
    return "theory";
  }

  return "theory";
}

export function resolveTrainingPracticeVerificationMode(input: {
  cardType: "practice" | "flash";
  learningFamily: TrainingLearningFamily;
  learningSubtype?: string;
  filesToTouch?: readonly string[];
  apiHints?: readonly string[];
  expectedSymbols?: readonly string[];
}): "file" | "manual" {
  if (input.cardType !== "practice") {
    return "manual";
  }
  const subtype = (input.learningSubtype ?? "").trim().toLowerCase();
  if (["reading", "writing", "derivation", "memorization", "orientation", "project_orientation"].includes(subtype)) {
    return "manual";
  }
  // A code-family card that carries no file/API/symbol artifact is a manual
  // orientation/reading task, not a file edit. Do not force "verify current
  // file" merely because the workspace is a code project.
  // apiHints/expectedSymbols are guidance for reading and commands; only an
  // actual file to touch binds the card to file verification.
  const hasCodeArtifacts = (input.filesToTouch?.length ?? 0) > 0;
  if (!hasCodeArtifacts) {
    return "manual";
  }
  return input.learningFamily === "code" ? "file" : "manual";
}

export function restoredTrainingCard(
  trainingState: WorkspaceTrainingState | undefined,
  restoreContext: TrainingRestoreContext | undefined,
  language: ComposerLanguage,
): TrainingCardCandidate | undefined {
  const target = restoreContext?.target;
  const nextHop = trainingState?.latestTrainingNextHop;
  const nextHopTargetsTrainingCard =
    nextHop?.targetKind === "training_card" ||
    Boolean(nextHop?.cardType);
  const nextHopCard =
    nextHop &&
    (!nextHopTargetsTrainingCard || Boolean(trainingState?.selectedCardId)) &&
    (nextHop.targetId || nextHop.candidateId || nextHop.title || nextHop.cardTitle)
      ? {
          cardId: nextHop.targetId ?? nextHop.candidateId ?? "next-hop",
          type: nextHop.cardType ?? "practice",
          title:
            nextHop.cardTitle ??
            nextHop.title ??
            localizeTrainingNextHopLabel(language, "target_kind", "next_hop") ??
            localizeTrainingNextHopLabel(language, "fallback_title"),
          focusArea: trainingState?.latestLearningFocusArea,
          targetSkill: trainingState?.latestLearningFocusArea,
          scenario: nextHop.summary,
          problemStatement: nextHop.summary,
          whyNow: nextHop.whyNow,
          nextAfterCompletion: nextHop.nextAfterCompletion,
          stuckRecovery: nextHop.fallbackAction,
        }
      : undefined;

  if (target && target !== "next_hop") {
    return undefined;
  }

  return nextHopCard;
}
