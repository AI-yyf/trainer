import { CheckMarkIcon } from "../../components/icons";
import { nextRovingIndex } from "../../lib/rovingFocus";
import { forwardRef, type KeyboardEvent, useId, useRef } from "react";

export function MenuList({
  items,
  label,
}: {
  items: Array<{ label: string; active: boolean; onClick: () => void }>;
  /** What the rows choose between; the group is named by it. */
  label: string;
}) {
  const rowRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focusedIndex = rowRefs.current.findIndex((node) => node === document.activeElement);
    const next = nextRovingIndex(event.key, focusedIndex, items.length, "vertical");
    if (next === null) {
      return;
    }
    const item = items[next];
    if (!item) {
      return;
    }
    event.preventDefault();
    item.onClick();
    rowRefs.current[next]?.focus();
  };

  return (
    // One row of this set is chosen, so the rows are radios rather than three
    // independent switches. Every row stays a tab stop: the panel's focus trap
    // hands a Tab in the middle of a surface to the browser, so a row that
    // left the tab order would let Tab walk out of the panel. The arrow keys
    // still move between the rows, selecting as they go.
    <div className="menu-list is-compact" role="radiogroup" aria-label={label} onKeyDown={handleKeyDown}>
      {items.map((item, index) => (
        <button
          key={item.label}
          ref={(node) => {
            rowRefs.current[index] = node;
          }}
          className={`menu-list__item ${item.active ? "is-active" : ""}`}
          type="button"
          role="radio"
          aria-label={item.label}
          // The chosen row used to be a tint plus an aria-hidden check mark;
          // the state has to live in the accessibility tree itself.
          aria-checked={item.active}
          title={item.label}
          onClick={item.onClick}
        >
          <span className="menu-list__body">
            <strong>{item.label}</strong>
          </span>
          <span className="menu-list__state" aria-hidden="true">
            {item.active ? <CheckMarkIcon size={12} /> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

export function MenuToggleRow({
  label,
  value,
  active,
  onClick,
}: {
  label: string;
  value: string;
  active: boolean;
  onClick: () => void;
}) {
  const valueId = useId();
  return (
    <button
      className={`menu-row ${active ? "is-active" : ""}`}
      type="button"
      // A name that changes with the state is not a name: the row is named by
      // its label, the state is `aria-pressed`, and the value it shows is
      // described rather than folded into the name.
      aria-label={label}
      aria-pressed={active}
      aria-describedby={valueId}
      title={`${label}: ${value}`}
      onClick={onClick}
    >
      <span className="menu-row__body">
        <span>{label}</span>
      </span>
      <span className="menu-row__state" id={valueId}>
        <strong>{value}</strong>
        {active ? <CheckMarkIcon size={12} aria-hidden="true" /> : null}
      </span>
    </button>
  );
}

type DirectoryInputProps = React.InputHTMLAttributes<HTMLInputElement> & {
  webkitdirectory?: string;
};

export const DirectoryInput = forwardRef<HTMLInputElement, DirectoryInputProps>(function DirectoryInput(
  props,
  ref,
) {
  return <input ref={ref} {...props} />;
});
