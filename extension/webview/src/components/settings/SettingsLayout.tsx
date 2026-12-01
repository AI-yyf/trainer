import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "../icons";

export type SettingsSectionId = "connection" | "teaching" | "workspace" | "preferences";

interface SettingsIndexItem {
  id: SettingsSectionId;
  label: string;
  summary?: string;
  summaryTitle?: string;
  icon?: ReactNode;
  dirty?: boolean;
  action?: { label: string; onClick: () => void; icon?: ReactNode };
}

/**
 * Settings are destinations with factual summaries, not horizontal tabs.
 * `variant="rail"` drops summaries and inline actions for wide-screen split view.
 */
export function SettingsIndex({
  title,
  items,
  onSelect,
  variant = "page",
  activeId,
}: {
  title: string;
  items: SettingsIndexItem[];
  onSelect: (id: SettingsSectionId) => void;
  variant?: "page" | "rail";
  activeId?: SettingsSectionId;
}) {
  const rail = variant === "rail";
  return (
    <section
      className={`template-settings-index${rail ? " template-settings-index--rail" : ""}`}
      data-template="SettingsIndex"
      data-settings-variant={variant}
      aria-label={title}
    >
      {rail ? null : <h2>{title}</h2>}
      <ul>
        {items.map((item) => {
          const active = rail && item.id === activeId;
          return (
            <li key={item.id}>
              <div className="template-settings-index__row">
                <button
                  type="button"
                  data-settings-category={rail ? undefined : item.id}
                  data-settings-rail-category={rail ? item.id : undefined}
                  data-settings-active={active ? "true" : undefined}
                  aria-current={active ? "page" : undefined}
                  onClick={() => onSelect(item.id)}
                >
                  {item.icon ? <span className="template-settings-index__icon" aria-hidden="true">{item.icon}</span> : null}
                  <span>
                    <strong>{item.label}{item.dirty ? " ·" : ""}</strong>
                    {!rail && item.summary ? <small title={item.summaryTitle ?? item.summary}>{item.summary}</small> : null}
                  </span>
                  {rail ? null : (
                    <span className="template-settings-index__chevron" aria-hidden="true">
                      <ChevronRightIcon size={14} />
                    </span>
                  )}
                </button>
                {!rail && item.action ? (
                  <button type="button" className="template-settings-index__action" onClick={item.action.onClick}>
                    {item.action.icon ? <span className="template-settings-index__action-icon" aria-hidden="true">{item.action.icon}</span> : null}
                    {item.action.label}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function SettingsDetail({
  parent,
  title,
  section,
  onBack,
  nav,
  children,
}: {
  parent: string;
  title: string;
  section?: string;
  onBack: () => void;
  nav?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      data-template="SettingsDetail"
      data-settings-detail={section}
      className={`template-settings-detail${nav ? " template-settings-detail--split" : ""}`}
    >
      {nav ? (
        <aside className="template-settings-detail__nav" aria-label={parent}>
          {nav}
        </aside>
      ) : null}
      <div className="template-settings-detail__content">
        <header className="template-activity-header">
          <button type="button" className="template-back" onClick={onBack}>
            <ChevronLeftIcon size={14} />
            <span>{parent}</span>
          </button>
          <h2>{title}</h2>
        </header>
        {children}
      </div>
    </section>
  );
}
