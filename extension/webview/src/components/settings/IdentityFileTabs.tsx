import { useId, useRef, type KeyboardEvent } from "react";

import { nextRovingIndex } from "../../lib/rovingFocus";

export type IdentityFileKey = "soul" | "user" | "memory" | "teaching";

export interface IdentityFileTab {
  key: IdentityFileKey;
  label: string;
  editable: boolean;
}

/**
 * Identity-file tabs (SOUL.md is editable, the rest are read-only).
 *
 * Each tab owns a panel, so a tab names the panel it controls and a panel
 * names the tab it belongs to. The arrow keys move between tabs and activate
 * the one they land on; Tab leaves the strip for the panel.
 */
export function IdentityFileTabs({
  label,
  tabs,
  activeKey,
  onSelect,
  editableTag,
  readOnlyTag,
  path,
  soulDraft,
  onSoulDraftChange,
  soulSaveStatus,
  onSaveSoul,
  savingLabel,
  savedLabel,
  saveLabel,
  fileContentOf,
  emptyLabel,
}: {
  label: string;
  tabs: ReadonlyArray<IdentityFileTab>;
  activeKey: IdentityFileKey;
  onSelect: (key: IdentityFileKey) => void;
  editableTag: string;
  readOnlyTag: string;
  path?: string;
  soulDraft: string;
  onSoulDraftChange: (value: string) => void;
  soulSaveStatus: "idle" | "saving" | "saved";
  onSaveSoul: () => void;
  savingLabel: string;
  savedLabel: string;
  saveLabel: string;
  fileContentOf: (key: IdentityFileKey) => string | undefined;
  emptyLabel: string;
}) {
  const baseId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const tabId = (key: IdentityFileKey) => `${baseId}-tab-${key}`;
  const panelId = (key: IdentityFileKey) => `${baseId}-panel-${key}`;
  const selectedIndex = tabs.findIndex((tab) => tab.key === activeKey);
  const tabStopIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const focusedIndex = tabRefs.current.findIndex((node) => node === document.activeElement);
    const next = nextRovingIndex(
      event.key,
      focusedIndex >= 0 ? focusedIndex : tabStopIndex,
      tabs.length,
      "horizontal",
    );
    if (next === null) {
      return;
    }
    const tab = tabs[next];
    if (!tab) {
      return;
    }
    event.preventDefault();
    onSelect(tab.key);
    tabRefs.current[next]?.focus();
  };

  return (
    <>
      <div
        className="settings-identity__file-tabs"
        role="tablist"
        aria-label={label}
        onKeyDown={handleKeyDown}
      >
        {tabs.map((tab, index) => (
          <button
            key={tab.key}
            ref={(node) => {
              tabRefs.current[index] = node;
            }}
            id={tabId(tab.key)}
            type="button"
            role="tab"
            aria-selected={tab.key === activeKey}
            aria-controls={panelId(tab.key)}
            tabIndex={index === tabStopIndex ? 0 : -1}
            className={`toolbar-button settings-sheet__choice-pill${
              tab.key === activeKey ? " is-active" : ""
            }`}
            data-identity-file-tab={tab.key}
            onClick={() => onSelect(tab.key)}
          >
            <span>{tab.label}</span>
          </button>
        ))}
      </div>
      <div className="settings-identity__file-meta">
        <span>{tabs[selectedIndex]?.editable ? editableTag : readOnlyTag}</span>
        {path ? <code className="settings-identity__file-path">{path}</code> : null}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.key}
          role="tabpanel"
          id={panelId(tab.key)}
          aria-labelledby={tabId(tab.key)}
          hidden={tab.key !== activeKey}
          // A panel with no focusable content of its own must be reachable.
          tabIndex={tab.editable ? undefined : 0}
        >
          {tab.editable ? (
            <div className="settings-identity__soul-editor">
              <textarea
                rows={6}
                value={soulDraft}
                data-identity-soul-editor="true"
                // The panel is named by its tab, but the field inside it is
                // not: a screen reader would announce an unnamed editor.
                aria-label={tab.label}
                onChange={(event) => onSoulDraftChange(event.target.value)}
              />
              <div className="settings-actions settings-actions--compact">
                <button
                  className="button button--accent button--compact"
                  data-identity-save-soul="true"
                  onClick={onSaveSoul}
                  disabled={soulSaveStatus === "saving" || !soulDraft.trim()}
                >
                  {soulSaveStatus === "saving"
                    ? savingLabel
                    : soulSaveStatus === "saved"
                      ? savedLabel
                      : saveLabel}
                </button>
              </div>
            </div>
          ) : (
            <pre className="settings-identity__file-preview" data-identity-readonly-file={tab.key}>
              {fileContentOf(tab.key)?.trim() || emptyLabel}
            </pre>
          )}
        </div>
      ))}
    </>
  );
}
