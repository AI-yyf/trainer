import { type LocalCommandSuggestion } from "../../app/appHelpers";

/**
 * The "/" deck: completions for the token being typed, then the local commands
 * that match it, in one listbox.
 *
 * The input that drives the deck names this listbox with `aria-controls` and
 * the highlighted row with `aria-activedescendant`, so the listbox owns
 * options and nothing else — the header sits outside it — and no row is a tab
 * stop: focus stays in the input, which is where the arrow keys are handled.
 *
 * Rows are one space: a completion is index 0..n-1 and a command continues
 * from there, so the highlight the input announces is the row every key acts
 * on. `resolveCommandDeckKey` decides what those keys do.
 */
export function CommandDeck({
  id,
  label,
  hint,
  suggestions,
  commands,
  activeIndex,
  onHighlight,
  onPickSuggestion,
  onRunCommand,
  containerRef,
}: {
  /** Id of the listbox, and the root of every option id. */
  id: string;
  label: string;
  hint: string;
  /** Completions for the token being typed. */
  suggestions: string[];
  commands: LocalCommandSuggestion[];
  /** Index into the whole row list, or -1 when no row is active. */
  activeIndex: number;
  onHighlight: (index: number) => void;
  onPickSuggestion: (command: string) => void;
  onRunCommand: (command: LocalCommandSuggestion) => void;
  containerRef?: { current: HTMLDivElement | null };
}) {
  return (
    <div ref={containerRef} className="command-deck">
      <div className="command-deck__header">
        <strong>{label}</strong>
        <span className="command-deck__hint">{hint}</span>
      </div>
      <div className="command-deck__list" id={id} role="listbox" aria-label={label}>
        {suggestions.map((command, index) => (
          <button
            key={command}
            id={`${id}-option-${index}`}
            type="button"
            role="option"
            aria-selected={index === activeIndex}
            // Focus stays in the input that opened the deck, so a click must
            // not pull it onto a row that is about to unmount.
            tabIndex={-1}
            className={`command-deck__item${index === activeIndex ? " is-active" : ""}`}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => onHighlight(index)}
            onClick={() => onPickSuggestion(command)}
          >
            <span className="command-deck__command">{command}</span>
          </button>
        ))}
        {commands.map((command, index) => {
          const rowIndex = suggestions.length + index;
          return (
            <button
              key={command.command}
              id={`${id}-option-${rowIndex}`}
              className={`command-deck__item${rowIndex === activeIndex ? " is-active" : ""}`}
              type="button"
              role="option"
              aria-selected={rowIndex === activeIndex}
              tabIndex={-1}
              aria-label={`${command.command}: ${command.title}`}
              title={[command.command, command.title, command.description].filter(Boolean).join(" · ")}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onHighlight(rowIndex)}
              onClick={() => onRunCommand(command)}
            >
              <span className="command-deck__command">{command.command}</span>
              <span className="command-deck__body">
                <strong>{command.title}</strong>
                <span>{command.description}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
