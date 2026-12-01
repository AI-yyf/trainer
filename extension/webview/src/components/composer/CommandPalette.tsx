import { useEffect, useRef, useState, type ReactNode } from "react";

interface PaletteEntry {
  id: string;
  trigger: string;
  title: string;
  detail?: string;
  icon?: ReactNode;
  tag?: string;
  onSelect: () => void;
}

/**
 * Search is owned by the invoking input; this component owns option order,
 * whole-row height snapping, and focus/scroll indicators.
 */
export function CommandPalette({
  label,
  hint,
  groupLabel,
  entries,
  selectedIndex,
  onHighlight,
  empty,
  footer,
  containerRef,
  moreLabel,
}: {
  label: string;
  hint?: string;
  groupLabel?: string;
  entries: PaletteEntry[];
  selectedIndex: number;
  onHighlight: (index: number) => void;
  empty: string;
  footer?: ReactNode;
  containerRef?: { current: HTMLDivElement | null };
  /** "{n}" slot replaced with the number of rows still below the fold. */
  moreLabel?: string;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [fold, setFold] = useState<{ scrollable: boolean; hidden: number }>({ scrollable: false, hidden: 0 });

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const entry = scroller.querySelector<HTMLElement>(".template-command-palette__entry");
    scroller.style.maxHeight = "";
    const styles = window.getComputedStyle(scroller);
    const cssCap = Number.parseFloat(styles.maxHeight);
    if (entry && Number.isFinite(cssCap) && cssCap > 0) {
      const row = entry.offsetHeight;
      const rowGap = Number.parseFloat(styles.rowGap) || 0;
      const padY = Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom);
      let leadingChrome = 0;
      for (const child of Array.from(scroller.children)) {
        if (child === entry) break;
        if (child instanceof HTMLElement) leadingChrome += child.offsetHeight;
      }
      if (row > 0) {
        const usable = Math.max(cssCap - padY - leadingChrome + rowGap, row);
        const rows = Math.max(Math.floor(usable / (row + rowGap)), 1);
        scroller.style.maxHeight = `${Math.min(rows * row + (rows - 1) * rowGap + padY + leadingChrome, cssCap)}px`;
      }
    }
    const measure = () => {
      const belowFold = Array.from(
        scroller.querySelectorAll<HTMLElement>(".template-command-palette__entry"),
      ).filter((row) => row.offsetTop + row.offsetHeight > scroller.scrollTop + scroller.clientHeight).length;
      setFold({
        scrollable: scroller.scrollHeight > scroller.clientHeight + 1,
        hidden: belowFold,
      });
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [entries.length]);

  return (
    <div ref={containerRef} className={`template-command-palette${fold.scrollable ? " is-scrollable" : ""}`} data-template="CommandPalette" role="listbox" aria-label={label}>
      <div className="template-command-palette__scroll" ref={scrollRef}>
        {hint ? <p className="template-metadata">{hint}</p> : null}
        {groupLabel ? <p className="template-command-palette__group">{groupLabel}</p> : null}
        {entries.length ? entries.map((entry, index) => (
          <button
            key={entry.id}
            type="button"
            role="option"
            aria-selected={selectedIndex === index}
            className={`template-command-palette__entry${selectedIndex === index ? " is-active" : ""}`}
            aria-label={`${entry.trigger}: ${entry.title}`}
            title={`${entry.trigger} · ${entry.title}`}
            onMouseEnter={() => onHighlight(index)}
            onClick={entry.onSelect}
          >
            {entry.icon ? <span className="template-command-palette__icon" aria-hidden="true">{entry.icon}</span> : null}
            <span className="template-command-palette__copy">
              <strong>{entry.title}</strong>
              {entry.detail ? <span className="template-command-palette__detail">{entry.detail}</span> : null}
            </span>
            {entry.tag ? <span className="template-command-palette__tag">{entry.tag}</span> : null}
          </button>
        )) : <p>{empty}</p>}
        {footer ? <div className="template-command-palette__footer">{footer}</div> : null}
      </div>
      {fold.scrollable && fold.hidden > 0 && moreLabel ? (
        <p className="template-command-palette__more" aria-hidden="true">
          {moreLabel.replace("{n}", String(fold.hidden))}
        </p>
      ) : null}
    </div>
  );
}
