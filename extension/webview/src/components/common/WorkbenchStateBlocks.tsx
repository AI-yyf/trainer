import type { ReactNode } from "react";
import { templateCopy } from "../../lib/i18n/appUiCopy";
import type { ComposerLanguage, EvaluationCheck } from "../../lib/types";
import { ArrowRightIcon, CollapsePanelIcon, ExpandPanelIcon } from "../icons";
import { DoneIcon } from "../icons/inline";

interface TemplateAction {
  id?: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}

export interface NextActionProps {
  label?: string;
  title?: string;
  detail?: ReactNode;
  action: TemplateAction;
}

/**
 * A next step always has one title, one completion/reason, and one action.
 * The detail renders in full so completion criteria never collapse.
 */
export function NextAction({ label, title, detail, action }: NextActionProps) {
  const ariaLabel = label?.trim() || title?.trim() || action.label;
  return (
    <section className="template-next-action" data-template="NextAction" aria-label={ariaLabel}>
      {label?.trim() ? <p className="template-metadata">{label}</p> : null}
      {title?.trim() ? <h3>{title}</h3> : null}
      {detail ? <div className="template-next-action__detail">{detail}</div> : null}
      <button
        type="button"
        className="button button--accent"
        data-primary-action="true"
        data-action-intent={action.id}
        disabled={action.disabled || action.busy}
        aria-busy={action.busy || undefined}
        onClick={action.onClick}
      >
        <span className="button__icon" aria-hidden="true"><ArrowRightIcon size={14} /></span>
        <span>{action.label}</span>
      </button>
    </section>
  );
}

export type SystemStateKind =
  | "information"
  | "loading"
  | "empty"
  | "processing"
  | "success"
  | "error"
  | "recoverable-error"
  | "disconnected"
  | "provider-required"
  | "workspace-required"
  | "permission-required"
  | "read-only"
  | "remote-unavailable";

interface SystemStateProps {
  kind: SystemStateKind;
  title: string;
  detail?: ReactNode;
  action?: TemplateAction;
  /** Visual weight of the action: solid accent (default) or quiet ghost. */
  actionTone?: "accent" | "ghost";
  children?: ReactNode;
}

/** States share information order and a single recovery action. */
export function SystemState({ kind, title, detail, action, actionTone = "accent", children }: SystemStateProps) {
  const pending = kind === "loading" || kind === "processing";
  return (
    <section
      className={`template-system-state template-system-state--${kind}`}
      data-template="SystemState"
      data-system-state={kind}
      role={kind === "error" || kind === "recoverable-error" ? "alert" : "status"}
      aria-live={kind === "error" || kind === "recoverable-error" ? "assertive" : "polite"}
      aria-busy={pending || undefined}
    >
      {kind === "loading" ? <span className="skeleton template-system-state__skeleton" aria-hidden="true" /> : null}
      {kind === "processing" ? <span className="trainer-spinner" aria-hidden="true" /> : null}
      <h3>{title}</h3>
      {detail ? <div className="template-system-state__detail">{detail}</div> : null}
      {children}
      {action ? (
        <button
          type="button"
          className={`button ${actionTone === "ghost" ? "button--ghost" : "button--accent"}`}
          data-primary-action={actionTone === "ghost" ? undefined : "true"}
          data-action-intent={action.id ?? undefined}
          disabled={action.disabled || action.busy}
          aria-busy={action.busy || undefined}
          onClick={action.onClick}
        >
          {action.label}
        </button>
      ) : null}
    </section>
  );
}

type VerificationVerdict = "passed" | "failed" | "unknown";

const VERIFICATION_LABELS: Record<ComposerLanguage, Record<VerificationVerdict, string>> = {
  "zh-CN": { passed: "验证通过", failed: "需要再改一处", unknown: "验证结果待确认" },
  "en-US": { passed: "Verification passed", failed: "One more change needed", unknown: "Verification outcome unknown" },
  "es-ES": { passed: "Verificación superada", failed: "Hace falta otro cambio", unknown: "Resultado de verificación desconocido" },
  "fr-FR": { passed: "Vérification réussie", failed: "Encore une correction", unknown: "Résultat de vérification inconnu" },
  "de-DE": { passed: "Prüfung bestanden", failed: "Eine weitere Änderung nötig", unknown: "Prüfergebnis unbekannt" },
  "ja-JP": { passed: "検証に合格", failed: "もう一か所修正が必要", unknown: "検証結果は未確定" },
  "ko-KR": { passed: "검증 통과", failed: "한 곳 더 수정 필요", unknown: "검증 결과 미확인" },
  "pt-BR": { passed: "Verificação aprovada", failed: "Mais uma correção necessária", unknown: "Resultado da verificação desconhecido" },
};

/** Counts are derived only from actual supplied checks; absent facts stay absent. */
export function VerificationResult({
  language,
  verdict,
  summary,
  checks,
  details,
}: {
  language: ComposerLanguage;
  verdict: VerificationVerdict;
  summary?: string;
  checks?: EvaluationCheck[];
  details?: ReactNode;
}) {
  const passed = checks?.filter((check) => check.status === "pass").length;
  return (
    <section className="template-verification" data-template="VerificationResult" data-verdict={verdict} role="status">
      <h3>{verdict === "passed" ? <DoneIcon size={14} /> : null}{VERIFICATION_LABELS[language][verdict]}</h3>
      {checks?.length ? <p className="template-metadata">{passed} / {checks.length}</p> : null}
      {summary ? <p>{summary}</p> : null}
      {checks?.length ? (
        <ul>
          {checks.map((check) => (
            <li key={check.id} data-check-status={check.status}>
              {check.label}
              {check.status === "fail" && check.detail ? <p>{check.detail}</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {details ? <details className="template-disclosure"><summary>{templateCopy[language].evidence}</summary><div>{details}</div></details> : null}
    </section>
  );
}

export function StatusPill({
  tone,
  children,
}: {
  tone: "pass" | "fail" | "warn" | "pending" | "connected" | "starting" | "offline";
  children: ReactNode;
}) {
  return <span className={`status-pill status-pill--${tone}`}>{children}</span>;
}

export function TrainerSpinner({
  size = "md",
  label,
  children,
}: {
  size?: "sm" | "md" | "lg";
  label: string;
  children?: ReactNode;
}) {
  return (
    <span className="trainer-spinner-status" role="status" aria-label={label}>
      <span aria-hidden="true" className={`trainer-spinner trainer-spinner--${size}`} />
      {children ? <span className="trainer-spinner-status__label">{children}</span> : null}
    </span>
  );
}

export function WorkbenchSurfaceButton({
  mode,
  label,
  onClick,
}: {
  mode: "expand" | "collapse";
  label: string;
  onClick: () => void;
}) {
  const Icon = mode === "expand" ? ExpandPanelIcon : CollapsePanelIcon;
  return (
    <button
      type="button"
      className="button button--quiet button--micro workbench-surface-button workbench-surface-button--icon"
      data-workbench-surface-action={mode}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <span className="button__icon" aria-hidden="true">
        <Icon size={16} />
      </span>
    </button>
  );
}
