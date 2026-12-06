import type { ReactNode } from "react";

interface ComposerIconButtonProps {
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  className?: string;
  title?: string;
  ariaLabel?: string;
  /** Set when the control opens a panel rather than toggling a state. */
  ariaHasPopup?: "dialog" | "menu" | "listbox";
  ariaExpanded?: boolean;
  ariaControls?: string;
  onClick?: () => void;
}

export function ComposerIconButton({
  label,
  icon,
  active = false,
  disabled = false,
  className,
  title,
  ariaLabel,
  ariaHasPopup,
  ariaExpanded,
  ariaControls,
  onClick,
}: ComposerIconButtonProps) {
  const classes = ["icon-button", active ? "is-active" : "", className].filter(Boolean).join(" ");

  return (
    <button
      aria-label={ariaLabel ?? label}
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      // A disclosure says "open or closed"; a toggle button says "pressed or
      // not". A control that opens a panel is the first kind, so it must not
      // also claim to be pressed.
      aria-pressed={ariaExpanded === undefined ? active : undefined}
      className={classes}
      disabled={disabled}
      // Custom CSS tooltip (data-tip) instead of the native title: it lets
      // us apply the first-hover delay + adjacent-instant pattern from the
      // design-engineering skill set. aria-label stays the a11y name.
      data-tip={title ?? label}
      type="button"
      onClick={onClick}
    >
      <span className="icon-button__glyph" aria-hidden="true">
        {icon}
      </span>
    </button>
  );
}
