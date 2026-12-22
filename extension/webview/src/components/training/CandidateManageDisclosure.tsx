import {
  trainingWorkbenchTextCopy,
  type TrainingWorkbenchTextKey,
} from "../../lib/i18n/segments/trainingInlineText";
import type { ComposerLanguage, TrainingCardCandidate } from "../../lib/types";

const PRIORITY_OPTIONS = [5, 4, 3, 2, 1, 0, -1, -2, -3, -4, -5] as const;

function label(language: ComposerLanguage, key: TrainingWorkbenchTextKey): string {
  return trainingWorkbenchTextCopy[language]?.[key] ?? trainingWorkbenchTextCopy["en-US"][key];
}

function priorityOptionLabel(language: ComposerLanguage, value: number): string {
  const base =
    value > 0
      ? label(language, "candidatePriorityHigh")
      : value < 0
        ? label(language, "candidatePriorityLow")
        : label(language, "candidatePriorityNormal");
  return value === 0 ? base : `${base} (${value > 0 ? `+${value}` : value})`;
}

export function CandidateManageDisclosure({
  language,
  cardId,
  cardImportant,
  cardPriorityValue,
  siblingCandidates,
  onMarkImportant,
  onSetPriority,
  onMergeDuplicates,
}: {
  language: ComposerLanguage;
  cardId: string;
  cardImportant?: boolean;
  cardPriorityValue?: number;
  siblingCandidates?: TrainingCardCandidate[];
  onMarkImportant?: (cardId: string, important: boolean) => void;
  onSetPriority?: (cardId: string, priority: number) => void;
  onMergeDuplicates?: (cardId: string, duplicateIds: string[]) => void;
}) {
  return (
    <details className="training-candidate-manage" data-candidate-management="true">
      <summary>{label(language, "candidateManage")}</summary>
      <div className="training-candidate-manage__body">
        {onMarkImportant ? (
          <button
            type="button"
            className="training-candidate-manage__action"
            data-candidate-action="important"
            data-candidate-important={cardImportant ? "true" : "false"}
            onClick={() => onMarkImportant(cardId, !cardImportant)}
          >
            {label(language, cardImportant ? "candidateUnmarkImportant" : "candidateMarkImportant")}
          </button>
        ) : null}
        {onSetPriority ? (
          <label className="training-candidate-manage__priority" data-candidate-priority="true">
            <span>{label(language, "candidatePriorityLabel")}</span>
            <select
              value={String(Math.max(-5, Math.min(5, Math.round(cardPriorityValue ?? 0))))}
              onChange={(event) => onSetPriority(cardId, Number(event.target.value))}
            >
              {PRIORITY_OPTIONS.map((value) => (
                <option key={value} value={String(value)}>
                  {priorityOptionLabel(language, value)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {onMergeDuplicates && (siblingCandidates?.length ?? 0) > 0 ? (
          <ul className="training-candidate-manage__duplicates" data-candidate-duplicates="true">
            {siblingCandidates!.map((sibling) => (
              <li key={sibling.cardId}>
                <span className="training-candidate-manage__duplicate-title">{sibling.title}</span>
                <button
                  type="button"
                  className="training-candidate-manage__action"
                  data-candidate-merge={sibling.cardId}
                  onClick={() => onMergeDuplicates(cardId, [sibling.cardId])}
                >
                  {label(language, "candidateMergeInto")}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}
