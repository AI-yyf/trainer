import { useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { trainerCommands } from "../../../../../shared/src/commands";
import { useWorkbenchState } from "../../app/useWorkbenchState";
import type {
  PersonalMemoryItem,
  PersonalMemoryKind,
  UserIdentityFileInfo,
} from "../../lib/types";
import { postMessage } from "../../lib/vscode";
import { ReloadIcon } from "../icons/inline";
import { IDENTITY_MEMORY_COPY } from "./identityMemoryCopy";
import type { CoachSettingsSheetController } from "./useCoachSettingsSheetController";

const MEMORY_KIND_ORDER: PersonalMemoryKind[] = [
  "preference",
  "cognitive_habit",
  "coach_correction",
  "shared_episode",
  "teaching_insight",
];

const EMPTY_PERSONAL_MEMORIES: PersonalMemoryItem[] = [];

type IdentityFileKey = "soul" | "user" | "memory" | "teaching";

function splitListInput(text: string): string[] {
  return text
    .split(/[\n,，]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function IdentityAndMemoryPanel({
  controller,
}: {
  controller: CoachSettingsSheetController;
}) {
  const { language, answerMode, teachingStyle } = controller;
  const copy = IDENTITY_MEMORY_COPY[language] ?? IDENTITY_MEMORY_COPY["en-US"];

  const {
    profileData,
    globalProfile,
    maturity,
    personalMemories,
    identityFiles,
    globalMemory,
  } = useWorkbenchState(
    useShallow((state) => ({
      profileData: state.data.profile,
      globalProfile: state.data.memory.globalUserProfile ?? state.data.globalUserProfile,
      maturity: state.data.memory.userRelationshipMaturity ?? state.data.userRelationshipMaturity,
      personalMemories: state.data.memory.personalMemoryItems ?? EMPTY_PERSONAL_MEMORIES,
      identityFiles: state.data.memory.identityFiles,
      globalMemory: state.data.memory.globalMemory,
    })),
  );

  // Profile editor state
  const [name, setName] = useState("");
  const [background, setBackground] = useState("");
  const [goalsText, setGoalsText] = useState("");
  const [instructions, setInstructions] = useState("");
  const [weeklyHours, setWeeklyHours] = useState("4");
  const [librariesText, setLibrariesText] = useState("");
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileSaveStatus, setProfileSaveStatus] = useState<"idle" | "saving" | "saved">("idle");

  // Memory add/edit state
  const [newMemoryKind, setNewMemoryKind] = useState<PersonalMemoryKind>("preference");
  const [newMemoryText, setNewMemoryText] = useState("");
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editingMemoryContent, setEditingMemoryContent] = useState("");
  const [editingMemoryKind, setEditingMemoryKind] = useState<PersonalMemoryKind>("preference");

  // Identity files tab state
  const [activeFileTab, setActiveFileTab] = useState<IdentityFileKey>("soul");
  const [soulDraft, setSoulDraft] = useState("");
  const [soulDirty, setSoulDirty] = useState(false);
  const [soulSaveStatus, setSoulSaveStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (profileDirty) {
      return;
    }
    setName(globalProfile?.name ?? profileData.name ?? profileData.learnerName ?? "");
    setBackground(globalProfile?.background ?? profileData.background ?? "");
    const goals = globalProfile?.longTermGoals ?? profileData.longTermGoals ?? profileData.goals;
    setGoalsText((goals ?? []).join("\n"));
    setInstructions(
      globalProfile?.learnerInstructions ?? profileData.learnerInstructions ?? "",
    );
    setWeeklyHours(String(globalProfile?.weeklyHours ?? profileData.weeklyHours ?? 4));
    const libs =
      globalProfile?.preferredLibraries ??
      profileData.preferredLibraries ??
      profileData.focusAreas;
    setLibrariesText((libs ?? []).join(", "));
  }, [
    profileData,
    globalProfile,
    profileDirty,
  ]);

  useEffect(() => {
    if (soulDirty) {
      return;
    }
    setSoulDraft(identityFiles?.soul?.content ?? "");
  }, [identityFiles?.soul?.content, soulDirty]);

  const activeMemories = useMemo(
    () => personalMemories.filter((item) => item.status !== "deleted" && item.status !== "superseded"),
    [personalMemories],
  );

  const groupedMemories = useMemo(() => {
    const groups = new Map<PersonalMemoryKind, PersonalMemoryItem[]>();
    for (const kind of MEMORY_KIND_ORDER) {
      groups.set(kind, []);
    }
    for (const item of activeMemories) {
      const list = groups.get(item.kind) ?? [];
      list.push(item);
      groups.set(item.kind, list);
    }
    return MEMORY_KIND_ORDER.map((kind) => ({
      kind,
      items: groups.get(kind) ?? [],
    })).filter((group) => group.items.length > 0);
  }, [activeMemories]);

  const capabilityRows = useMemo(() => {
    const entries = Object.values(globalMemory?.capabilityProfile ?? {});
    return entries.sort((a, b) => b.verifiedCount - a.verifiedCount).slice(0, 12);
  }, [globalMemory?.capabilityProfile]);

  const growthRows = useMemo(
    () => (globalMemory?.growthHistory ?? []).slice(-6).reverse(),
    [globalMemory?.growthHistory],
  );

  const handleRefreshIdentity = () => {
    setRefreshing(true);
    postMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.userIdentityRefresh },
    });
    window.setTimeout(() => setRefreshing(false), 900);
  };

  const handleSaveProfile = () => {
    const parsedHours = Number.parseFloat(weeklyHours);
    const clampedWeeklyHours = Number.isFinite(parsedHours)
      ? Math.round(Math.min(168, Math.max(0, parsedHours)))
      : 4;
    setWeeklyHours(String(clampedWeeklyHours));
    setProfileSaveStatus("saving");
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.userProfileSave,
        payload: {
          name: name.trim(),
          background: background.trim(),
          longTermGoals: splitListInput(goalsText),
          learnerInstructions: instructions.trim(),
          weeklyHours: clampedWeeklyHours,
          preferredLibraries: splitListInput(librariesText),
          teachingStyle,
          answerPolicy: answerMode,
          responseLanguage: language,
        },
      },
    });
    setProfileDirty(false);
    setProfileSaveStatus("saved");
    window.setTimeout(() => setProfileSaveStatus("idle"), 1600);
  };

  const handleAddMemory = () => {
    const content = newMemoryText.trim();
    if (!content) {
      return;
    }
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.userMemoryCreate,
        payload: {
          kind: newMemoryKind,
          content,
          provenance: "explicit_user",
        },
      },
    });
    setNewMemoryText("");
  };

  const handleConfirmMemory = (item: PersonalMemoryItem) => {
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.userMemoryConfirm,
        payload: { id: item.id },
      },
    });
  };

  const handleBeginEditMemory = (item: PersonalMemoryItem) => {
    setEditingMemoryId(item.id);
    setEditingMemoryContent(item.content);
    setEditingMemoryKind(item.kind);
  };

  const handleSaveEditMemory = (id: string) => {
    const content = editingMemoryContent.trim();
    if (!content) {
      return;
    }
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.userMemoryUpdate,
        payload: {
          id,
          kind: editingMemoryKind,
          content,
        },
      },
    });
    setEditingMemoryId(null);
  };

  const handleDeleteMemory = (id: string) => {
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.userMemoryDelete,
        payload: { id },
      },
    });
    if (editingMemoryId === id) {
      setEditingMemoryId(null);
    }
  };

  const handleSaveSoul = () => {
    if (!soulDraft.trim()) {
      return;
    }
    setSoulSaveStatus("saving");
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.userSoulSave,
        payload: { content: soulDraft },
      },
    });
    setSoulDirty(false);
    setSoulSaveStatus("saved");
    window.setTimeout(() => setSoulSaveStatus("idle"), 1600);
  };

  const activeFileInfo: UserIdentityFileInfo | undefined = identityFiles?.[activeFileTab];
  const fileTabs: Array<{ key: IdentityFileKey; label: string; editable: boolean }> = [
    { key: "soul", label: "SOUL.md", editable: true },
    { key: "user", label: "USER.md", editable: false },
    { key: "memory", label: "MEMORY.md", editable: false },
    { key: "teaching", label: "TEACHING.md", editable: false },
  ];

  return (
    <div className="settings-identity-panel" data-settings-identity-panel="true">
      <div className="settings-identity__header">
        <div className="settings-identity__title-block">
          <span className="eyebrow">{copy.panelTitle}</span>
          <p className="settings-sheet__note settings-sheet__note--compact">
            {copy.panelSubtitle}
          </p>
        </div>
        <button
          type="button"
          className="toolbar-button"
          data-identity-refresh="true"
          onClick={handleRefreshIdentity}
          disabled={refreshing}
        >
          <ReloadIcon size={12} />
          <span>{refreshing ? copy.refreshing : copy.refresh}</span>
        </button>
      </div>

      {maturity ? (
        <div className="settings-identity__maturity" data-relationship-tier={maturity.tier}>
          <span className="settings-identity__maturity-badge">
            {copy.maturityLabel}: {copy.maturityTiers[maturity.tier]}
          </span>
          <span className="settings-identity__maturity-stats">
            {copy.maturityStats(
              maturity.activeMemoryCount,
              maturity.sessionCount,
              maturity.workspaceCount,
            )}
          </span>
        </div>
      ) : null}

      {/* Editable Global User Profile */}
      <section className="settings-sheet__workspace-card settings-identity__card">
        <span className="eyebrow">{copy.profileHeading}</span>
        <div className="settings-identity__form">
          <div className="settings-identity__row-split">
            <label className="settings-field settings-field--dense">
              <span>{copy.nameLabel}</span>
              <input
                type="text"
                value={name}
                placeholder={copy.namePlaceholder}
                data-identity-field="name"
                onChange={(e) => {
                  setName(e.target.value);
                  setProfileDirty(true);
                }}
              />
            </label>
            <label className="settings-field settings-field--dense">
              <span>{copy.weeklyHoursLabel}</span>
              <input
                type="number"
                min={1}
                max={80}
                value={weeklyHours}
                data-identity-field="weeklyHours"
                onChange={(e) => {
                  setWeeklyHours(e.target.value);
                  setProfileDirty(true);
                }}
              />
            </label>
          </div>
          <label className="settings-field settings-field--dense">
            <span>{copy.backgroundLabel}</span>
            <input
              type="text"
              value={background}
              placeholder={copy.backgroundPlaceholder}
              data-identity-field="background"
              onChange={(e) => {
                setBackground(e.target.value);
                setProfileDirty(true);
              }}
            />
          </label>
          <label className="settings-field settings-field--dense">
            <span>{copy.goalsLabel}</span>
            <textarea
              rows={2}
              value={goalsText}
              placeholder={copy.goalsPlaceholder}
              data-identity-field="goals"
              onChange={(e) => {
                setGoalsText(e.target.value);
                setProfileDirty(true);
              }}
            />
          </label>
          <label className="settings-field settings-field--dense">
            <span>{copy.instructionsLabel}</span>
            <textarea
              rows={2}
              value={instructions}
              placeholder={copy.instructionsPlaceholder}
              data-identity-field="instructions"
              onChange={(e) => {
                setInstructions(e.target.value);
                setProfileDirty(true);
              }}
            />
          </label>
          <label className="settings-field settings-field--dense">
            <span>{copy.focusTopicsLabel}</span>
            <input
              type="text"
              value={librariesText}
              placeholder={copy.focusTopicsPlaceholder}
              data-identity-field="focusTopics"
              onChange={(e) => {
                setLibrariesText(e.target.value);
                setProfileDirty(true);
              }}
            />
          </label>
          <div className="settings-actions settings-actions--compact">
            <button
              type="button"
              className="button button--accent button--compact"
              data-identity-save-profile="true"
              onClick={handleSaveProfile}
              disabled={profileSaveStatus === "saving"}
            >
              {profileSaveStatus === "saving"
                ? copy.saving
                : profileSaveStatus === "saved"
                  ? copy.saved
                  : copy.saveProfile}
            </button>
          </div>
        </div>
      </section>

      {/* Personal Memory Items + Provenance Badges */}
      <section className="settings-sheet__workspace-card settings-identity__card">
        <span className="eyebrow">{copy.memoryHeading}</span>
        <div className="settings-identity__memory-add">
          <select
            className="settings-identity__select"
            aria-label={copy.memoryHeading}
            value={newMemoryKind}
            onChange={(e) => setNewMemoryKind(e.target.value as PersonalMemoryKind)}
          >
            {MEMORY_KIND_ORDER.map((kind) => (
              <option key={kind} value={kind}>
                {copy.kinds[kind]}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={newMemoryText}
            placeholder={copy.addMemoryPlaceholder}
            data-identity-add-memory-input="true"
            onChange={(e) => setNewMemoryText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                handleAddMemory();
              }
            }}
          />
          <button
            type="button"
            className="button button--compact"
            data-identity-add-memory-btn="true"
            disabled={!newMemoryText.trim()}
            onClick={handleAddMemory}
          >
            {copy.addMemoryAction}
          </button>
        </div>

        {groupedMemories.length === 0 ? (
          <p className="settings-sheet__note settings-sheet__note--compact">
            {copy.memoryEmpty}
          </p>
        ) : (
          <div className="settings-identity__memory-groups">
            {groupedMemories.map((group) => (
              <div
                key={group.kind}
                className="settings-identity__memory-group"
                data-memory-kind={group.kind}
              >
                <span className="settings-identity__group-title">
                  {copy.kinds[group.kind]}
                </span>
                <ul className="settings-identity__memory-list">
                  {group.items.map((item) => {
                    const isEditing = editingMemoryId === item.id;
                    const needsConfirm =
                      item.provenance === "model_inferred" && !item.confirmedByUser;
                    return (
                      <li
                        key={item.id}
                        className="settings-identity__memory-item"
                        data-memory-item-id={item.id}
                        data-memory-provenance={item.provenance}
                      >
                        <div className="settings-identity__memory-meta">
                          <span
                            className={`settings-identity__provenance settings-identity__provenance--${item.provenance}`}
                          >
                            {copy.provenances[item.provenance]}
                          </span>
                          {item.confirmedByUser && item.provenance === "model_inferred" ? (
                            <span className="settings-identity__confirmed">
                              {copy.confirmedBadge}
                            </span>
                          ) : null}
                        </div>
                        {isEditing ? (
                          <div className="settings-identity__memory-edit">
                            <select
                              className="settings-identity__select"
                              value={editingMemoryKind}
                              onChange={(e) =>
                                setEditingMemoryKind(e.target.value as PersonalMemoryKind)
                              }
                            >
                              {MEMORY_KIND_ORDER.map((kind) => (
                                <option key={kind} value={kind}>
                                  {copy.kinds[kind]}
                                </option>
                              ))}
                            </select>
                            <textarea
                              rows={2}
                              value={editingMemoryContent}
                              onChange={(e) => setEditingMemoryContent(e.target.value)}
                            />
                            <div className="settings-actions settings-actions--compact">
                              <button
                                type="button"
                                className="button button--accent button--compact"
                                onClick={() => handleSaveEditMemory(item.id)}
                              >
                                {copy.saveAction}
                              </button>
                              <button
                                type="button"
                                className="button button--ghost button--compact"
                                onClick={() => setEditingMemoryId(null)}
                              >
                                {copy.cancelAction}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <p className="settings-identity__memory-content">{item.content}</p>
                            <div className="settings-identity__memory-actions">
                              {needsConfirm ? (
                                <button
                                  type="button"
                                  className="button button--ghost button--compact"
                                  data-memory-confirm={item.id}
                                  onClick={() => handleConfirmMemory(item)}
                                >
                                  {copy.confirmAction}
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="button button--ghost button--compact"
                                data-memory-edit={item.id}
                                onClick={() => handleBeginEditMemory(item)}
                              >
                                {copy.editAction}
                              </button>
                              <button
                                type="button"
                                className="button button--ghost button--compact"
                                data-memory-delete={item.id}
                                onClick={() => handleDeleteMemory(item.id)}
                              >
                                {copy.deleteAction}
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Identity Files (SOUL.md editable + USER.md/MEMORY.md/TEACHING.md read-only) */}
      <section className="settings-sheet__workspace-card settings-identity__card">
        <span className="eyebrow">{copy.identityFilesHeading}</span>
        <div className="settings-identity__file-tabs" role="tablist">
          {fileTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeFileTab === tab.key}
              className={`toolbar-button settings-sheet__choice-pill${
                activeFileTab === tab.key ? " is-active" : ""
              }`}
              data-identity-file-tab={tab.key}
              onClick={() => setActiveFileTab(tab.key)}
            >
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
        <div className="settings-identity__file-meta">
          <span>
            {activeFileTab === "soul" ? copy.editableTag : copy.readOnlyTag}
          </span>
          {activeFileInfo?.path ? (
            <code className="settings-identity__file-path">{activeFileInfo.path}</code>
          ) : null}
        </div>
        {activeFileTab === "soul" ? (
          <div className="settings-identity__soul-editor">
            <textarea
              rows={6}
              value={soulDraft}
              data-identity-soul-editor="true"
              onChange={(e) => {
                setSoulDraft(e.target.value);
                setSoulDirty(true);
              }}
            />
            <div className="settings-actions settings-actions--compact">
              <button
                type="button"
                className="button button--accent button--compact"
                data-identity-save-soul="true"
                onClick={handleSaveSoul}
                disabled={soulSaveStatus === "saving" || !soulDraft.trim()}
              >
                {soulSaveStatus === "saving"
                  ? copy.saving
                  : soulSaveStatus === "saved"
                    ? copy.saved
                    : copy.saveSoul}
              </button>
            </div>
          </div>
        ) : (
          <pre
            className="settings-identity__file-preview"
            data-identity-readonly-file={activeFileTab}
          >
            {activeFileInfo?.content?.trim() || copy.fileEmpty}
          </pre>
        )}
      </section>

      {/* Cross-Domain Capability Overview */}
      <section className="settings-sheet__workspace-card settings-identity__card">
        <span className="eyebrow">{copy.capabilityHeading}</span>
        {capabilityRows.length === 0 ? (
          <p className="settings-sheet__note settings-sheet__note--compact">
            {copy.capabilityEmpty}
          </p>
        ) : (
          <ul className="settings-identity__capability-list">
            {capabilityRows.map((entry) => (
              <li key={entry.concept} className="settings-identity__capability-row">
                <strong>{entry.concept}</strong>
                <span>
                  {copy.verifiedCount(entry.verifiedCount)}
                  {entry.sceneCount > 0 ? ` · ${copy.sceneCount(entry.sceneCount)}` : ""}
                  {entry.lastOutcome ? ` · ${entry.lastOutcome}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        {growthRows.length > 0 ? (
          <div className="settings-identity__growth">
            <span className="settings-identity__group-title">
              {copy.recentGrowthHeading}
            </span>
            <ul className="settings-identity__growth-list">
              {growthRows.map((event, idx) => (
                <li key={`${event.verifiedAt}-${idx}`}>
                  <span>{event.concepts.join(", ") || event.outcome}</span>
                  <small>{event.outcome}</small>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
    </div>
  );
}
