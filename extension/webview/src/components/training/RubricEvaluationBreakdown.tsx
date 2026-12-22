import type { ComposerLanguage, EvaluationReport } from "../../lib/types";
import { rubricUiCopy } from "./rubricUiCopy";

export function RubricEvaluationBreakdown({
  language,
  evaluation,
}: {
  language: ComposerLanguage;
  evaluation?: EvaluationReport;
}) {
  if (!evaluation) return null;
  const checks = evaluation.checks ?? [];
  const hasSummary = Boolean(evaluation.summary?.trim() || evaluation.headline?.trim());
  if (checks.length === 0 && !hasSummary) return null;

  const copy = rubricUiCopy(language);
  const passed = checks.filter((c) => c.status === "pass").length;
  const total = checks.length;
  const allPassed = total > 0 && passed === total;
  const statusLabel = (status: string): string => {
    if (status === "pass") return copy.statusPass;
    if (status === "fail") return copy.statusFail;
    if (status === "warn") return copy.statusWarn;
    return copy.statusPending;
  };

  return (
    <section
      className="rubric-breakdown"
      data-rubric-breakdown="true"
      aria-label={copy.breakdownHeading}
    >
      <header className="rubric-breakdown__header">
        <strong>{copy.breakdownHeading}</strong>
        {total > 0 ? (
          <span className={`rubric-breakdown__count${allPassed ? " is-pass" : " is-fail"}`}>
            {(allPassed ? copy.passedSummary : copy.failedSummary)
              .replace("{p}", String(passed))
              .replace("{t}", String(total))}
          </span>
        ) : null}
      </header>
      {hasSummary ? (
        <p className="rubric-breakdown__summary">
          {evaluation.summary?.trim() || evaluation.headline?.trim()}
        </p>
      ) : null}
      {checks.length > 0 ? (
        <ul className="rubric-breakdown__list">
          {checks.map((check) => (
            <li
              key={check.id}
              className={`rubric-breakdown__row is-${check.status}`}
              data-rubric-check-id={check.id}
              data-rubric-check-status={check.status}
            >
              <span className="rubric-breakdown__status">
                <span className="rubric-breakdown__dot" aria-hidden="true" />
                <span>{statusLabel(check.status)}</span>
              </span>
              <div className="rubric-breakdown__body">
                <span className="rubric-breakdown__label">{check.label}</span>
                {check.detail?.trim() ? (
                  <p className="rubric-breakdown__detail">
                    {check.status === "fail" ? `${copy.missingLabel}: ` : ""}
                    {check.detail.trim()}
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
