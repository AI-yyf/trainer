import type { ReactNode } from "react";
import { ArrowRightIcon } from "../icons";

export function TrainingCardActionBlock({
  deliverable,
  label,
  disabled,
  onClick,
}: {
  deliverable?: ReactNode;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <div className="training-card__action-block">
      {deliverable ? <div className="training-card__deliverable">{deliverable}</div> : null}
      <button
        type="button"
        className="button button--accent"
        data-primary-action="true"
        disabled={disabled}
        onClick={onClick}
      >
        <span className="button__icon" aria-hidden="true">
          <ArrowRightIcon size={14} />
        </span>
        <span>{label}</span>
      </button>
    </div>
  );
}
