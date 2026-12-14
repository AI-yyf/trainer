import { useId, useState } from "react";
import { BrowserExtensionWizardCard, browserWizardPromoCopy } from "../BrowserExtensionWizardCard";
import { browserSyncStatusCopy, useBrowserCompanionStatus } from "../useBrowserCompanionStatus";
import {
  ChoiceList,
  SimpleInfoRow,
  SummaryCard
} from "../SettingsControls";
import { TelemetryOptInPanel } from "../TelemetryOptInPanel";

import { LANGUAGE_LABELS, SUPPORTED_LANGUAGES } from "../../../../../../shared/src/types";
import { ActionButton } from "../../common/ActionButton";
import { ReloadIcon } from "../../icons/inline";
import { SettingsSkillsIcon } from "../../icons/navigation/settingsNav";
import { IdentityAndMemoryPanel } from "../IdentityAndMemoryPanel";
import { AnswerStyleRadioGroup } from "./AnswerStyleRadioGroup";
import { isBrowserSidePanelSurface } from "../../../lib/vscode";
import { settingsPhrase } from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { CoachSettingsSheetController } from "../useCoachSettingsSheetController";

export function TeachingSettingsSection({ controller }: { controller: CoachSettingsSheetController }) {
  const {
    answerMode,
    teachingStyle,
    onAnswerModeChange,
    onTeachingStyleChange,
    copy,
    settingsGlobalCopy,
    answerStyle,
    selectAnswerStyle,
    teachingStyleItems,
    coachSettingsAutosaveNode,
    coachBehaviorSummary,
  } = controller;
  return (
    <>
          <header className="settings-section-head">
            <span id="settings-section-teaching-title" className="eyebrow">
              {settingsGlobalCopy.settingsTeachingPrefs}
            </span>
            <span className="settings-section-head__summary">{coachBehaviorSummary}</span>
            {coachSettingsAutosaveNode}
          </header>
          <div className="settings-sheet__minor-body settings-sheet__defaults-body">
              <AnswerStyleRadioGroup
                label={settingsGlobalCopy.settingsAnswerStyle}
                hint={settingsGlobalCopy.settingsAnswerStyleHint}
                value={answerStyle}
                options={[
                  { value: "simple", label: settingsGlobalCopy.answerStyleSimple },
                  { value: "balanced", label: settingsGlobalCopy.answerStyleBalanced },
                  { value: "deep", label: settingsGlobalCopy.answerStyleDeep },
                  { value: "custom", label: settingsGlobalCopy.answerStyleCustom },
                ]}
                onSelect={selectAnswerStyle}
              />

              <div className="settings-grid settings-grid--compact settings-grid--tight">
                <div className="settings-row">
                  <span className="eyebrow">{copy.answerMode}</span>
                  <ChoiceList
                    active={answerMode}
                    label={copy.answerMode}
                    items={[
                      { label: copy.auto, value: "auto" },
                      { label: copy.coachFirst, value: "coach-first" },
                      { label: copy.balanced, value: "balanced" },
                      { label: copy.direct, value: "direct" },
                    ]}
                    onChange={onAnswerModeChange}
                  />
                </div>
                <div className="settings-row">
                  <span className="eyebrow">{copy.teachingStyle}</span>
                  <ChoiceList
                    active={teachingStyle}
                    label={copy.teachingStyle}
                    items={teachingStyleItems}
                    onChange={onTeachingStyleChange}
                  />
                </div>
              </div>

              <IdentityAndMemoryPanel controller={controller} />

          </div>
    </>
  );
}

interface PreferencesSettingsSectionProps {
  controller: CoachSettingsSheetController;
  onInstallBrowserCapture: () => void;
}

export function PreferencesSettingsSection({
  controller,
  onInstallBrowserCapture,
}: PreferencesSettingsSectionProps) {
  const {
    nextReviewDue,
    onResetDefaults,
    backendConnectionState,
    telemetryOptIn,
    themePreference,
    learningSurfaceAlignment,
    language,
    onThemePreferenceChange,
    onLearningSurfaceAlignmentChange,
    onLanguageChange,
    onCoachDefaultsChange,
    onTelemetryOptInChange,
    onTelemetryStatusRefresh,
    onRefreshMemory,
    copy,
    settingsGlobalCopy,
    browserCaptureCopy,
    surfaceAlignmentCopy,
    memoryScope,
    workingSetMode,
    reviewCadence,
    reviewReminderMode,
    workspaceMemoryToggles,
    localizedCoachStateText,
    memoryScopeRuntimeSummary,
    reviewCadenceItems,
    reviewReminderItems,
    updateWorkspaceMemoryToggles,
    advancedSummaryText,
    runtimeSummaryText,
    coachStateSummaryText,
    coachSettingsAutosaveNode,
    rememberedRows,
  } = controller;
  const [browserWizardOpen, setBrowserWizardOpen] = useState(false);
  const browserWizardPanelId = useId();
  const browserPromo = browserWizardPromoCopy(language);
  const inSidePanel = isBrowserSidePanelSurface();
  const browserCompanionStatus = useBrowserCompanionStatus();
  const browserSyncCopy = browserSyncStatusCopy(language);
  return (
    <>
          <span id="settings-section-preferences-title" hidden>
            {settingsGlobalCopy.settingsPreferences}
          </span>
          {advancedSummaryText || coachSettingsAutosaveNode ? (
            <header className="settings-section-head">
              {advancedSummaryText ? (
                <span className="settings-section-head__summary">{advancedSummaryText}</span>
              ) : null}
              {coachSettingsAutosaveNode}
            </header>
          ) : null}
          <div className="settings-sheet__minor-body settings-sheet__defaults-body">
              <div className="settings-grid settings-grid--compact settings-grid--tight">
                <div className="settings-row" data-settings-language="true">
                  <span className="eyebrow">{copy.language}</span>
                  <ChoiceList
                    active={language}
                    label={copy.language}
                    items={SUPPORTED_LANGUAGES.map((value) => ({
                      label: LANGUAGE_LABELS[value],
                      value,
                    }))}
                    onChange={onLanguageChange}
                  />
                </div>
              </div>
            <div className="settings-subsection" data-settings-subsection="appearance">
              <span className="eyebrow settings-subsection__title">{settingsGlobalCopy.settingsAppearance}</span>
              <div className="settings-grid settings-grid--compact settings-grid--tight">
                <div className="settings-row">
                  <span className="eyebrow">{copy.theme}</span>
                  <ChoiceList
                    active={themePreference}
                    label={copy.theme}
                    items={[
                      { label: copy.system, value: "system" },
                      { label: copy.light, value: "light" },
                      { label: copy.dark, value: "dark" },
                    ]}
                    onChange={onThemePreferenceChange}
                  />
                </div>
                {!inSidePanel ? (
                <div className="settings-row">
                  <span className="eyebrow">{surfaceAlignmentCopy.label}</span>
                  <ChoiceList
                    active={learningSurfaceAlignment}
                    label={surfaceAlignmentCopy.label}
                    items={[
                      { label: surfaceAlignmentCopy.left, value: "left" },
                      { label: surfaceAlignmentCopy.right, value: "right" },
                    ]}
                    onChange={onLearningSurfaceAlignmentChange}
                  />
                </div>
                ) : null}
              </div>
            </div>

            {!inSidePanel ? (
            <div className="settings-subsection" data-settings-subsection="browser-capture">
              <div className="settings-browser-disclosure__head">
                <div className="settings-browser-disclosure__meta">
                  <span className="eyebrow settings-subsection__title">{browserCaptureCopy.title}</span>
                  <span className="settings-browser-disclosure__summary">
                    {browserCompanionStatus.paired
                      ? `● ${browserSyncCopy.connectedAutoSync}${browserCompanionStatus.version ? ` · v${browserCompanionStatus.version}` : ""}`
                      : browserPromo.subtitle}
                  </span>
                </div>
                <button
                  type="button"
                  className="button button--ghost button--compact settings-browser-disclosure__toggle"
                  data-testid="settings-preferences-browser-wizard-toggle"
                  aria-expanded={browserWizardOpen}
                  aria-controls={browserWizardPanelId}
                  onClick={() => setBrowserWizardOpen((prev) => !prev)}
                >
                  {browserWizardOpen ? browserPromo.close : browserCompanionStatus.paired ? browserSyncCopy.manage : browserPromo.action}
                </button>
              </div>
              <div
                id={browserWizardPanelId}
                className="settings-browser-disclosure__body"
                hidden={!browserWizardOpen}
              >
                <BrowserExtensionWizardCard
                  language={language}
                  compact
                  hideBrowsersLine
                  onInstallBrowserCapture={onInstallBrowserCapture}
                />
              </div>
            </div>
            ) : null}

            <div className="settings-subsection" data-settings-subsection="memory">
              <span className="eyebrow settings-subsection__title">{settingsGlobalCopy.settingsMemoryPrivacy}</span>
              <div className="settings-grid settings-grid--compact settings-grid--tight">
                <div className="settings-row">
                  <span className="eyebrow">{copy.memoryScope}</span>
                  <ChoiceList
                    active={memoryScope}
                    label={copy.memoryScope}
                    items={[
                      { label: copy.memoryScopeProject, value: "project" },
                      { label: copy.memoryScopePersonal, value: "personal" },
                      { label: copy.memoryScopeSession, value: "session" },
                    ]}
                    onChange={(value) => onCoachDefaultsChange?.({ memoryScope: value })}
                  />
                </div>
                <div className="settings-row">
                  <span className="eyebrow">{copy.workingSet}</span>
                  <ChoiceList
                    active={workingSetMode}
                    label={copy.workingSet}
                    items={[
                      { label: copy.workingSetFocused, value: "focused" },
                      { label: copy.workingSetBalanced, value: "balanced" },
                      { label: copy.workingSetBroad, value: "broad" },
                    ]}
                    onChange={(value) => onCoachDefaultsChange?.({ workingSetMode: value })}
                  />
                </div>
              </div>
          {rememberedRows.length ? (
            <div className="settings-sheet__remembered-panel">
              <div className="settings-sheet__remembered-summary">
                <span className="eyebrow">
                  {settingsPhrase(language, "trainerRemembers")}
                </span>
              </div>
              <div className="settings-sheet__simple-list" role="list" aria-label={settingsPhrase(language, "trainerRemembers")}>
                {rememberedRows.map((row) => (
                  <SimpleInfoRow key={row.label} label={row.label} value={row.value} />
                ))}
              </div>
            </div>
          ) : null}

          <div className="settings-sheet__utility-grid">
            <section className="settings-sheet__workspace-card">
              <span className="eyebrow">{copy.memoryStrategy}</span>
              <div className="settings-sheet__status settings-sheet__status--dense">
                <button
                  className={`context-chip ${workspaceMemoryToggles.decisions ? "is-enabled" : ""}`}
                  type="button"
                  onClick={() =>
                    updateWorkspaceMemoryToggles({ decisions: !workspaceMemoryToggles.decisions })
                  }
                >
                  <span>{copy.rememberDecisions}</span>
                  <strong>{workspaceMemoryToggles.decisions ? copy.on : copy.off}</strong>
                </button>
                <button
                  className={`context-chip ${workspaceMemoryToggles.patterns ? "is-enabled" : ""}`}
                  type="button"
                  onClick={() =>
                    updateWorkspaceMemoryToggles({ patterns: !workspaceMemoryToggles.patterns })
                  }
                >
                  <span>{copy.rememberPatterns}</span>
                  <strong>{workspaceMemoryToggles.patterns ? copy.on : copy.off}</strong>
                </button>
                <button
                  className={`context-chip ${workspaceMemoryToggles.resources ? "is-enabled" : ""}`}
                  type="button"
                  onClick={() =>
                    updateWorkspaceMemoryToggles({ resources: !workspaceMemoryToggles.resources })
                  }
                >
                  <span>{copy.rememberResources}</span>
                  <strong>{workspaceMemoryToggles.resources ? copy.on : copy.off}</strong>
                </button>
              </div>
            </section>
          </div>

          <TelemetryOptInPanel
            language={language}
            connectionState={backendConnectionState}
            telemetryOptIn={telemetryOptIn}
            onTelemetryOptInChange={inSidePanel ? undefined : onTelemetryOptInChange}
            onTelemetryStatusRefresh={onTelemetryStatusRefresh}
          />
            </div>

            <div className="settings-subsection" data-settings-subsection="review">
              <div className="settings-sheet__utility-grid">
                <section className="settings-sheet__workspace-card">
                  <span className="eyebrow settings-subsection__title">{copy.reviewStrategy}</span>
                  <div className="settings-sheet__stack">
                    <div className="settings-sheet__compact-row">
                      <span>{copy.reviewRhythmPace}</span>
                      <ChoiceList
                        active={reviewCadence}
                        label={copy.reviewRhythmPace}
                        items={reviewCadenceItems}
                        onChange={(value) => onCoachDefaultsChange?.({ reviewCadence: value })}
                      />
                    </div>
                    <div className="settings-sheet__compact-row">
                      <span>{copy.reviewRhythmReminder}</span>
                      <ChoiceList
                        active={reviewReminderMode}
                        label={copy.reviewRhythmReminder}
                        items={reviewReminderItems}
                        onChange={(value) => onCoachDefaultsChange?.({ reviewReminderMode: value })}
                      />
                    </div>
                  </div>
                </section>
              </div>
            </div>

            <details className="settings-sheet__workspace-card settings-preferences-maintenance" data-settings-subsection="maintenance">
              <summary>{copy.systemActions}</summary>
              <div className="settings-sheet__stack settings-sheet__stack--tight">
                <div className="settings-actions settings-actions--compact">
                  <ActionButton
                    fullWidth={false}
                    icon={<ReloadIcon size={14} />}
                    label={copy.refreshMemory}
                    detail={settingsText(language, "重建摘要", "Rebuild summary")}
                    onClick={onRefreshMemory}
                  />
                  <ActionButton
                    fullWidth={false}
                    icon={<SettingsSkillsIcon size={14} />}
                    label={copy.resetDefaults}
                    detail={settingsText(language, "推荐值", "Recommended")}
                    onClick={onResetDefaults}
                  />
                </div>
                <div className="settings-sheet__summary-grid">
                  <SummaryCard
                    label={copy.runtimeSection}
                    value={runtimeSummaryText}
                    detail={memoryScopeRuntimeSummary}
                  />
                  {localizedCoachStateText ? (
                    <SummaryCard
                      label={copy.coachState}
                      value={<span title={localizedCoachStateText}>{coachStateSummaryText}</span>}
                    />
                  ) : null}
                  {nextReviewDue ? <SummaryCard label={copy.nextReview} value={nextReviewDue} /> : null}
                </div>
              </div>
            </details>
          </div>
    </>
  );
}
