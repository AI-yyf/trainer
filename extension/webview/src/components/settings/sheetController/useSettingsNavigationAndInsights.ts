import type { LocalUsageInsights } from "../../../lib/types";
import { requestLocalUsageInsights } from "../../../lib/vscode";
import { useSettingsStore } from "../../../stores";
import {
  ANSWER_STYLE_PRESETS,
  type AnswerStylePreset,
  deriveAnswerStylePreset,
  prefersReducedMotion,
  readStoredAnswerStyle,
  SETTINGS_SECTION_FLASH_MS,
  writeStoredAnswerStyle,
} from "../coachSettingsHelpers";
import type { SettingsSectionId } from "../SettingsLayout";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import { useEffect, useMemo, useRef, useState } from "react";

export function useSettingsNavigationAndInsights(
  base: UseSettingsCoreBaseResult,
) {
  const {
    contextDetail,
    includeCurrentFile,
    includeDiagnostics,
    includeRelatedFiles,
    includeSelection,
    language,
    onContextDetailChange,
    onIncludeCurrentFileChange,
    onIncludeDiagnosticsChange,
    onIncludeRelatedFilesChange,
    onIncludeSelectionChange,
    providerApiKeyFocusRequest,
    providerDraft,
    sectionRequest,
  } = base;
  const providerDirectoryRef = useRef<HTMLDivElement | null>(null);
  const providerTemplatesRef = useRef<HTMLDivElement | null>(null);
  const [connectionView, setConnectionView] = useState<"auto" | "edit" | "add">("auto");
  const apiKeyInputRef = useRef<HTMLInputElement | null>(null);
  const modelPickerRef = useRef<HTMLDetailsElement | null>(null);

  const modelSearchInputRef = useRef<HTMLInputElement | null>(null);
  const modelSelectRef = useRef<HTMLSelectElement | null>(null);
  const thinkingBudgetInputRef = useRef<HTMLInputElement | null>(null);
  const connectionAnchorRef = useRef<HTMLDivElement | null>(null);
  const teachingPrefsAnchorRef = useRef<HTMLDivElement | null>(null);
  const workspaceAnchorRef = useRef<HTMLDivElement | null>(null);
  const preferencesAnchorRef = useRef<HTMLDivElement | null>(null);
  const sectionFlashTimerRef = useRef<number | null>(null);
  // Open the picker only for a genuinely empty draft. The first render can
  // precede provider hydration (model still ""), so remember whether the open
  // state was auto-derived and collapse it once a saved/injected model arrives;
  // otherwise the summary and the inner select both show the same model.
  const modelPickerAutoOpenRef = useRef(!providerDraft.model.trim());
  const [modelPickerOpen, setModelPickerOpen] = useState(modelPickerAutoOpenRef.current);
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  // A pasted relay blob fills URL + key; the next render fetches that
  // connection's real model catalog automatically instead of asking the
  // learner to find a separate "refresh" button.
  const [autoDiscoverAfterPaste, setAutoDiscoverAfterPaste] = useState(false);
  useEffect(() => {
    if (!modelPickerAutoOpenRef.current || !providerDraft.model.trim()) {
      return;
    }
    modelPickerAutoOpenRef.current = false;
    setModelPickerOpen(false);
  }, [providerDraft.model]);
  type SettingsCategory = SettingsSectionId;
  // Always land on the settings overview; explicit deep links (API-key focus,
  // sectionRequest, settingsCategoryRequest) still open their category.
  const [settingsIndexOpen, setSettingsIndexOpen] = useState(!providerApiKeyFocusRequest);
  const [activeSettingsCategory, setActiveSettingsCategory] =
    useState<SettingsCategory>("connection");
  const openSettingsCategorySection = (id: SettingsCategory) => {
    setSettingsIndexOpen(false);
    setActiveSettingsCategory(id);
  };
  const [advancedContextPinned, setAdvancedContextPinned] = useState<boolean | undefined>();
  // Local usage insights (P1 #12, §6.1): loaded lazily the first time the
  // disclosure opens; the ledger aggregation is read-only and local-only.
  const [usageInsightsPinned, setUsageInsightsPinned] = useState<boolean | undefined>();
  const [usageInsights, setUsageInsights] = useState<LocalUsageInsights | null>(null);
  const [usageInsightsError, setUsageInsightsError] = useState<string | null>(null);
  const [usageInsightsLoading, setUsageInsightsLoading] = useState(false);
  const [usageWindowDays, setUsageWindowDays] = useState<7 | 30>(30);
  const usageInsightsLoadedForRef = useRef<0 | 7 | 30>(0);
  const usageInsightsRequestSeqRef = useRef(0);
  const loadUsageInsights = (windowDays: 7 | 30) => {
    const requestSeq = ++usageInsightsRequestSeqRef.current;
    setUsageInsightsLoading(true);
    setUsageInsightsError(null);
    requestLocalUsageInsights(windowDays, language)
      .then((insights) => {
        if (usageInsightsRequestSeqRef.current !== requestSeq) return;
        setUsageInsights(insights);
        usageInsightsLoadedForRef.current = windowDays;
      })
      .catch((error: unknown) => {
        if (usageInsightsRequestSeqRef.current !== requestSeq) return;
        setUsageInsights(null);
        setUsageInsightsError(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (usageInsightsRequestSeqRef.current === requestSeq) setUsageInsightsLoading(false);
      });
  };
  const handleUsageInsightsToggle = (open: boolean) => {
    setUsageInsightsPinned(open);
    if (open && usageInsightsLoadedForRef.current !== usageWindowDays && !usageInsightsLoading) {
      loadUsageInsights(usageWindowDays);
    }
  };
  const handleUsageWindowChange = (windowDays: 7 | 30) => {
    setUsageWindowDays(windowDays);
    if (usageInsightsPinned) loadUsageInsights(windowDays);
  };
  const [customSkillDraft, setCustomSkillDraft] = useState({
    trigger: "",
    title: "",
    prompt: "",
    detail: "",
  });
  const [customSkillDescription, setCustomSkillDescription] = useState("");
  const [customSkillGenerating, setCustomSkillGenerating] = useState(false);
  // r1-g2-5: the empty state shows ONE "添加技能" primary; the creation form
  // expands on click so the create CTA is reachable in the first screenful.
  const [customSkillFormOpen, setCustomSkillFormOpen] = useState(false);
  const [customSkillSource, setCustomSkillSource] = useState<"model" | "template" | null>(null);
  const [customSkillError, setCustomSkillError] = useState<string | null>(null);
  useEffect(() => {
    if (!sectionRequest) return;
    setSettingsIndexOpen(false);
    setActiveSettingsCategory(sectionRequest.category);
    if (sectionRequest.skillTrigger) setCustomSkillDraft((draft) => ({ ...draft, trigger: sectionRequest.skillTrigger ?? "" }));
  }, [sectionRequest]);
  // Deep-link contract: another surface calls
  // `useSettingsStore.getState().requestSettingsCategory(category)` right
  // before `setActiveView("settings")`. Open the requested section once (the
  // four SettingsSectionId values; anything unknown falls back to the index),
  // then consume the request so it never re-fires.
  const settingsCategoryRequest = useSettingsStore((state) => state.settingsCategoryRequest);
  useEffect(() => {
    if (!settingsCategoryRequest) {
      return;
    }
    const category = settingsCategoryRequest;
    useSettingsStore.getState().consumeSettingsCategoryRequest();
    if (
      category === "connection" ||
      category === "workspace" ||
      category === "teaching" ||
      category === "preferences"
    ) {
      setSettingsIndexOpen(false);
      setActiveSettingsCategory(category);
    } else {
      setSettingsIndexOpen(true);
    }
  }, [settingsCategoryRequest]);
  const [providerApiKeyFocusRequested, setProviderApiKeyFocusRequested] = useState(false);
  const [providerProfilesFocusRequested, setProviderProfilesFocusRequested] = useState(false);
  const [providerTemplatesFocusRequested, setProviderTemplatesFocusRequested] = useState(false);
  const [providerPasteHint, setProviderPasteHint] = useState<string | null>(null);
  const [sectionFlash, setSectionFlash] = useState<SettingsCategory | null>(null);
  const derivedAnswerStyle = useMemo(
    () =>
      deriveAnswerStylePreset({
        contextDetail,
        includeCurrentFile,
        includeSelection,
        includeDiagnostics,
        includeRelatedFiles,
      }),
    [contextDetail, includeCurrentFile, includeSelection, includeDiagnostics, includeRelatedFiles],
  );
  // 自定义 is user-declared: once a knob is hand-tuned (or 自定义 picked) the
  // radio stays on 自定义. Load-time still derives from the knob values so
  // every legacy field combination lands on the right preset.
  const [answerStyleCustomSelected, setAnswerStyleCustomSelected] = useState(
    () =>
      deriveAnswerStylePreset({
        contextDetail,
        includeCurrentFile,
        includeSelection,
        includeDiagnostics,
        includeRelatedFiles,
      }) === "custom" && readStoredAnswerStyle() === "custom",
  );
  const answerStyle: AnswerStylePreset = answerStyleCustomSelected ? "custom" : derivedAnswerStyle;
  useEffect(() => {
    return () => {
      if (sectionFlashTimerRef.current !== null) {
        window.clearTimeout(sectionFlashTimerRef.current);
      }
    };
  }, []);
  /**
   * Status-bar anomaly jump: reveal the target section, smooth-scroll to it,
   * then flash its header once (skipped entirely under reduced motion).
   */
  const revealSettingsSection = (target: SettingsCategory) => {
    setSettingsIndexOpen(false);
    setActiveSettingsCategory(target);
    // The anchor node mounts only after the category pane swaps in, so wait
    // two frames before scrolling/flashing.
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        const node =
          target === "connection"
            ? connectionAnchorRef.current
            : target === "teaching"
              ? teachingPrefsAnchorRef.current
              : target === "workspace"
                ? workspaceAnchorRef.current
                : preferencesAnchorRef.current;
        if (!node) {
          return;
        }
        const reduced = prefersReducedMotion();
        node.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
        if (reduced) {
          return;
        }
        if (sectionFlashTimerRef.current !== null) {
          window.clearTimeout(sectionFlashTimerRef.current);
        }
        setSectionFlash(target);
        sectionFlashTimerRef.current = window.setTimeout(() => {
          setSectionFlash(null);
          sectionFlashTimerRef.current = null;
        }, SETTINGS_SECTION_FLASH_MS);
      });
    });
  };
  const applyAnswerStylePreset = (preset: "simple" | "balanced" | "deep") => {
    const target = ANSWER_STYLE_PRESETS[preset];
    setAnswerStyleCustomSelected(false);
    writeStoredAnswerStyle(preset);
    if (contextDetail !== target.contextDetail) {
      onContextDetailChange?.(target.contextDetail);
    }
    if (includeCurrentFile !== target.includeCurrentFile) {
      onIncludeCurrentFileChange?.(target.includeCurrentFile);
    }
    if (includeSelection !== target.includeSelection) {
      onIncludeSelectionChange?.(target.includeSelection);
    }
    if (includeDiagnostics !== target.includeDiagnostics) {
      onIncludeDiagnosticsChange?.(target.includeDiagnostics);
    }
    if (includeRelatedFiles !== target.includeRelatedFiles) {
      onIncludeRelatedFilesChange?.(target.includeRelatedFiles);
    }
  };
  const selectAnswerStyle = (preset: AnswerStylePreset) => {
    if (preset === "custom") {
      setAnswerStyleCustomSelected(true);
      setAdvancedContextPinned(true);
      writeStoredAnswerStyle("custom");
      return;
    }
    applyAnswerStylePreset(preset);
  };
  /** Manual knob edits under a preset switch the radio to 自定义 without losing values. */
  const tuneAdvancedContextKnob = (apply: () => void) => {
    setAnswerStyleCustomSelected(true);
    writeStoredAnswerStyle("custom");
    apply();
  };
  useEffect(() => {
    if (!providerApiKeyFocusRequest) {
      return;
    }
    setSettingsIndexOpen(false);
    setActiveSettingsCategory("connection");
    setConnectionView("edit");
    setProviderApiKeyFocusRequested(true);
  }, [providerApiKeyFocusRequest]);

  return {
    activeSettingsCategory,
    advancedContextPinned,
    answerStyle,
    apiKeyInputRef,
    apiKeyVisible,
    autoDiscoverAfterPaste,
    connectionAnchorRef,
    connectionView,
    customSkillDescription,
    customSkillDraft,
    customSkillError,
    customSkillFormOpen,
    customSkillGenerating,
    customSkillSource,
    handleUsageInsightsToggle,
    handleUsageWindowChange,
    loadUsageInsights,
    modelPickerAutoOpenRef,
    modelPickerOpen,
    modelPickerRef,
    modelSearchInputRef,
    modelSelectRef,
    openSettingsCategorySection,
    preferencesAnchorRef,
    providerApiKeyFocusRequested,
    providerDirectoryRef,
    providerPasteHint,
    providerProfilesFocusRequested,
    providerTemplatesFocusRequested,
    providerTemplatesRef,
    revealSettingsSection,
    sectionFlash,
    selectAnswerStyle,
    setAdvancedContextPinned,
    setAnswerStyleCustomSelected,
    setApiKeyVisible,
    setAutoDiscoverAfterPaste,
    setConnectionView,
    setCustomSkillDescription,
    setCustomSkillDraft,
    setCustomSkillError,
    setCustomSkillFormOpen,
    setCustomSkillGenerating,
    setCustomSkillSource,
    setModelPickerOpen,
    setProviderApiKeyFocusRequested,
    setProviderPasteHint,
    setProviderProfilesFocusRequested,
    setProviderTemplatesFocusRequested,
    setSettingsIndexOpen,
    settingsIndexOpen,
    teachingPrefsAnchorRef,
    thinkingBudgetInputRef,
    tuneAdvancedContextKnob,
    usageInsights,
    usageInsightsError,
    usageInsightsLoading,
    usageInsightsPinned,
    usageWindowDays,
    workspaceAnchorRef,
  };
}

export type UseSettingsNavigationAndInsightsResult = ReturnType<typeof useSettingsNavigationAndInsights>;
