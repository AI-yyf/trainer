import { useEffect, useMemo, useState } from "react";
import type { CardRubricPayload } from "../../../../../shared/src/rubricContract";
import type { ComposerLanguage, EvaluationReport } from "../../lib/types";
import { RubricEvaluationBreakdown } from "./RubricEvaluationBreakdown";
import { rubricUiCopy } from "./rubricUiCopy";

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

function readWordTarget(cardConfig?: Record<string, unknown>): { min?: number; max?: number } | undefined {
  if (!cardConfig) return undefined;
  const rawMin = cardConfig.min_words ?? cardConfig.minWords;
  const rawMax = cardConfig.max_words ?? cardConfig.maxWords;
  const min = typeof rawMin === "number" && Number.isFinite(rawMin) ? rawMin : undefined;
  const max = typeof rawMax === "number" && Number.isFinite(rawMax) ? rawMax : undefined;
  return min !== undefined || max !== undefined ? { min, max } : undefined;
}

export function NonCodeRubricSubmissionPanel({
  language,
  cardId,
  rubric,
  evaluation,
  busy,
  onSubmit,
}: {
  language: ComposerLanguage;
  cardId?: string;
  rubric?: CardRubricPayload;
  evaluation?: EvaluationReport;
  busy?: boolean;
  onSubmit?: (submission: string) => void | Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    setDraft("");
    setError(undefined);
  }, [cardId]);
  const copy = rubricUiCopy(language);
  const words = useMemo(() => countWords(draft), [draft]);
  const chars = draft.trim().length;
  const family = (rubric?.subjectFamily ?? "").toLowerCase();
  const cfg = rubric?.cardConfig;
  const wordTarget = readWordTarget(cfg);
  const needsFormula = family === "math_theory" || Boolean(cfg?.require_formula ?? cfg?.requireFormula);
  const needsCitation = family === "research_paper" || Boolean(cfg?.require_citations ?? cfg?.requireCitations);
  // IMPORTANT: Never render `item.anchor` or `rubric.anchorText` to the learner.
  const criteriaItems = (rubric?.rubricItems ?? []).map((item) => ({
    statement: item.statement,
    criteria: item.criteria ?? [],
  }));

  const submit = async () => {
    const cleaned = draft.trim();
    if (!cleaned) {
      setError(copy.emptyWarning);
      return;
    }
    setError(undefined);
    await onSubmit?.(cleaned);
  };

  return (
    <section
      className="rubric-panel"
      data-non-code-rubric-panel="true"
      data-rubric-card-id={cardId}
      aria-label={copy.heading}
    >
      <header className="rubric-panel__header">
        <strong>{copy.heading}</strong>
        <div className="rubric-panel__badges">
          {needsFormula ? <span className="rubric-panel__badge">{copy.formulaGuidance}</span> : null}
          {needsCitation ? <span className="rubric-panel__badge">{copy.citationGuidance}</span> : null}
          {wordTarget ? (
            <span className="rubric-panel__badge">
              {copy.wordTarget
                .replace("{min}", String(wordTarget.min ?? 0))
                .replace("{max}", String(wordTarget.max ?? "∞"))}
            </span>
          ) : null}
        </div>
      </header>

      {criteriaItems.length > 0 ? (
        <details className="rubric-panel__criteria" data-rubric-criteria="true">
          <summary>{copy.criteriaHeading}</summary>
          <ul>
            {criteriaItems.map((item, idx) => (
              <li key={`${idx}-${item.statement}`}>
                <span>{item.statement}</span>
                {item.criteria.length > 0 ? (
                  <ul className="rubric-panel__subcriteria">
                    {item.criteria.map((sub, subIdx) => (
                      <li key={`${subIdx}-${sub}`}>{sub}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <textarea
        className="rubric-panel__input"
        data-non-code-submission-input="true"
        rows={5}
        value={draft}
        placeholder={copy.placeholder}
        onChange={(event) => {
          setDraft(event.target.value);
          if (error) setError(undefined);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit();
          }
        }}
      />
      {error ? <p className="rubric-panel__error" role="alert">{error}</p> : null}

      <footer className="rubric-panel__footer">
        <span className="rubric-panel__meta">
          {`${copy.wordsCount.replace("{n}", String(words))} · ${copy.charsCount.replace("{n}", String(chars))} · ${copy.shortcutHint}`}
        </span>
        <button
          type="button"
          className="button button--accent button--compact"
          data-non-code-submission-submit="true"
          disabled={Boolean(busy) || !onSubmit}
          onClick={() => void submit()}
        >
          {busy ? copy.submitting : copy.submit}
        </button>
      </footer>

      <RubricEvaluationBreakdown language={language} evaluation={evaluation} />
    </section>
  );
}
