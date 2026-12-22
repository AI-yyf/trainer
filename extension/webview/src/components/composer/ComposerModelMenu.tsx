import { resolveCapability } from "../../../../../shared/src/capabilityResolution";
import { trainerCommands } from "../../../../../shared/src/commands";
import { isNonChatModel } from "../../../../../shared/src/providerModelAdaptation";
import { filterProviderModelOptions } from "../../../../../shared/src/providerModelPolicy";
import { providerBaseUrlIsLocalService, providerHasVisionCapability } from "../../../../../shared/src/providerStatus";
import { selectScopedSettingsLastTest } from "../../../../../shared/src/settingsCapabilityGovernance";
import {
  buildThinkingConfigForPreset,
  classifyProviderThinkingSupport,
  resolveThinkingPreset,
  thinkingProtocolSupportsWire,
  thinkingProtocolUsesBudget,
  type ProviderThinkingConfig,
} from "../../../../../shared/src/providerThinking";
import {
  formatCompactTokenLimit,
  resolveEffectiveTokenBudgetProfile,
} from "../../../../../shared/src/smartTokenBudget";
import type {
  ComposerThinkingConfig,
  ComposerThinkingPreset,
} from "../../app/useComposerProviderController";
import { patchWorkbenchData, useTrainingStore, useWorkspaceStore } from "../../stores";
import { composerPanelAttributes,type ComposerPanelProps } from "../../lib/composerPanel";
import type { ComposerProviderMenuItem } from "../../lib/composerModelHelpers";
import { composerModelPolicyHint } from "../../lib/composerModelHelpers";
import type { Copy } from "../../lib/i18n/copyTypes";
import { THINKING_INTENSITY_COPY } from "../../lib/i18n/segments/coachInlineText";
import type { ComposerLanguage,ProviderConfigView } from "../../lib/types";
import { inVsCodeWebview, postMessage } from "../../lib/vscode";
import { ThinkingIntensitySlider } from "../common/ThinkingIntensitySlider";
import {
  CheckMarkIcon,
  EyeIcon,
  RefreshIcon,
  SearchIcon,
  TerminalIcon,
} from "../icons";
import { ComposerIconButton } from "./ComposerIconButton";

interface ComposerModelMenuProps {
  copy: Copy;
  /** Dialog contract: id, ref and label the opener drives the panel with. */
  panel: ComposerPanelProps;
  /** providerSettingsLocale(layout.composerLanguage) — modelPicker 文案。 */
  providerCopy: {
    modelPicker: {
      currentModel: string;
      onlyCurrentModel: string;
    };
  };
  composerLanguage: ComposerLanguage;
  localize: (language: ComposerLanguage, text: string) => string;
  providerConfig: ProviderConfigView;
  /** buildComposerProviderMenuItems 的完整列表（未过滤）。 */
  menuItems: ComposerProviderMenuItem[];
  /** useComposerModelQuery 过滤后的可见项。 */
  filteredMenuItems: ComposerProviderMenuItem[];
  hasSavedProfiles: boolean;
  modelQuery: string;
  onModelQueryChange: (query: string) => void;
  modelSearchRef: { current: HTMLInputElement | null };
  onRefreshModels: () => void;
  onSwitchModel: (model: string) => void;
  onSwitchProviderModel: (profileId: string, model: string) => void;
  onSetThinking?: (config: ComposerThinkingConfig) => void;
  initialOptionLimit: number;
}

const VISION_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "视觉",
  "en-US": "Vision",
  "es-ES": "Visión",
  "fr-FR": "Vision",
  "de-DE": "Vision",
  "ja-JP": "視覚",
  "ko-KR": "비전",
  "pt-BR": "Visão",
};

/**
 * Composer 的“切换模型”菜单面板。
 *
 * One calm list: provider identity, search, flat model rows across saved
 * providers, and a quick 6-level thinking intensity segmented control.
 */
export function ComposerModelMenu({
  copy,
  panel,
  providerCopy,
  composerLanguage,
  localize,
  providerConfig,
  menuItems,
  filteredMenuItems,
  hasSavedProfiles,
  modelQuery,
  onModelQueryChange,
  modelSearchRef,
  onRefreshModels,
  onSwitchModel,
  onSwitchProviderModel,
  onSetThinking,
  initialOptionLimit,
}: ComposerModelMenuProps) {
  const providerApplied = providerConfig.configured;
  const visibleModels = filteredMenuItems.filter(
    (profile) => profile.selectionKind === "model",
  );
  const hasModelQuery = modelQuery.trim().length > 0;
  const activeModelItem = menuItems.find(
    (item) => item.selectionKind === "model" && item.isActive,
  );
  const activeModelPolicyHint = composerModelPolicyHint(
    composerLanguage,
    activeModelItem?.policyReason,
  );
  const retainedBlockedActiveModel =
    activeModelItem && activeModelPolicyHint ? activeModelItem : undefined;
  const defaultVisibleModels = menuItems
    .filter((profile) => profile.selectionKind === "model" && !profile.isActive)
    .slice(0, initialOptionLimit);
  const activeModelPinned =
    activeModelItem && activeModelItem.id !== retainedBlockedActiveModel?.id
      ? [activeModelItem]
      : [];
  const nonActiveModelCount = menuItems.filter(
    (item) => item.selectionKind === "model" && !item.isActive,
  ).length;
  // Multiple providers: every saved profile becomes its own model group.
  // Selecting a row from another group sends the profile half of the
  // {profileId, modelId} identity with the model, so the host switches both
  // atomically instead of switching the provider and then racing the model.
  const activeProfileId = providerConfig.profileId?.trim() ?? "";
  const providerRecords = Array.isArray(providerConfig.providerProfiles)
    ? providerConfig.providerProfiles
    : [];
  const otherProviderGroups = providerRecords.flatMap((record) => {
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      return [];
    }
    const raw = record as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || id === activeProfileId) {
      return [];
    }
    const label =
      (typeof raw.label === "string" && raw.label.trim()) ||
      (typeof raw.name === "string" && raw.name.trim()) ||
      id;
    const defaultModel = typeof raw.model === "string" ? raw.model.trim() : "";
    const availableModels = Array.isArray(raw.availableModels)
      ? raw.availableModels.filter((value): value is string => typeof value === "string")
      : [];
    const catalogModels = Array.isArray(raw.catalogModels)
      ? raw.catalogModels.filter((value): value is string => typeof value === "string")
      : [];
    const allowedModels = Array.isArray(raw.allowedModels)
      ? raw.allowedModels.filter((value): value is string => typeof value === "string")
      : [];
    const deniedModels = Array.isArray(raw.deniedModels)
      ? raw.deniedModels.filter((value): value is string => typeof value === "string")
      : [];
    const rawModels = Array.from(
      new Set(
        [defaultModel, ...availableModels, ...catalogModels]
          .map((value) => value.trim())
          .filter(Boolean),
      ),
    );
    const models = filterProviderModelOptions(
      rawModels,
      { allowedModels, deniedModels },
      { retainModels: defaultModel ? [defaultModel] : [] },
    ).filter((model) => model === defaultModel || !isNonChatModel(model));
    if (models.length === 0) {
      return [];
    }
    const rawCapabilities =
      raw.capabilities && typeof raw.capabilities === "object" && !Array.isArray(raw.capabilities)
        ? (raw.capabilities as Record<string, unknown>)
        : {};
    const rawModelCapabilities =
      raw.modelCapabilities && typeof raw.modelCapabilities === "object"
        ? (raw.modelCapabilities as Record<string, unknown>)
        : {};
    const visionModels = new Set(
      models.filter((model) => {
        const modelCapability = rawModelCapabilities[model];
        if (
          modelCapability &&
          typeof modelCapability === "object" &&
          !Array.isArray(modelCapability) &&
          typeof (modelCapability as Record<string, unknown>).vision === "boolean"
        ) {
          return (modelCapability as Record<string, unknown>).vision === true;
        }
        if (model === defaultModel) {
          return rawCapabilities.vision === true;
        }
        return resolveCapability({ model, capability: "vision", catalogCapability: (rawModelCapabilities[model] as Record<string, unknown> | undefined)?.vision === true }).enabled;
      }),
    );
    return [{ id, label, models, visionModels }];
  });
  const queryKey = modelQuery.trim().toLowerCase();
  const visibleOtherGroups = otherProviderGroups
    .map((group) => {
      if (!hasModelQuery) {
        return { ...group, models: group.models.slice(0, initialOptionLimit) };
      }
      const labelMatches = group.label.toLowerCase().includes(queryKey);
      const matchingModels = group.models.filter((model) =>
        model.toLowerCase().includes(queryKey),
      );
      return {
        ...group,
        models: matchingModels.length > 0 ? matchingModels : labelMatches ? group.models : [],
      };
    })
    .filter((group) => group.models.length > 0);
  const hasQueryMatch = visibleModels.length > 0 || visibleOtherGroups.length > 0;
  const displayedModels = hasModelQuery
    ? hasQueryMatch
      ? [
          ...(retainedBlockedActiveModel ? [retainedBlockedActiveModel] : []),
          ...activeModelPinned,
          ...visibleModels.filter(
            (item) =>
              item.id !== retainedBlockedActiveModel?.id && item.id !== activeModelItem?.id,
          ),
        ]
      : []
    : [
        ...(retainedBlockedActiveModel ? [retainedBlockedActiveModel] : []),
        ...activeModelPinned,
        ...defaultVisibleModels.filter((item) => item.id !== activeModelItem?.id),
      ];
  const hasOnlyCurrentModel =
    Boolean(activeModelItem) &&
    nonActiveModelCount === 0 &&
    otherProviderGroups.length === 0;
  const showModelSection =
    hasModelQuery ||
    defaultVisibleModels.length > 0 ||
    Boolean(activeModelItem) ||
    otherProviderGroups.length > 0;
  const searchLabel = localize(composerLanguage, "搜索模型或已保存连接");
  const emptyStateLabel = hasModelQuery
    ? localize(composerLanguage, "没有匹配的模型或已保存连接。")
    : hasOnlyCurrentModel
      ? providerCopy.modelPicker.onlyCurrentModel
      : hasSavedProfiles
        ? localize(composerLanguage, "可从下方展开已保存连接。")
        : localize(composerLanguage, "还没有可切换的模型。请到“设置”保存连接。");

  const visibleSelectionCount =
    displayedModels.length +
    visibleOtherGroups.reduce((count, group) => count + group.models.length, 0);
  const modelSectionLabel = hasModelQuery
    ? localize(composerLanguage, "匹配的模型")
    : localize(composerLanguage, "可切换模型");
  const providerIsLocalService = providerBaseUrlIsLocalService(providerConfig.baseUrl);
  const refreshModelsDisabled =
    !providerApplied ||
    (!providerConfig.apiKeyConfigured && !providerIsLocalService) ||
    providerConfig.modelListStatus === "loading";
  const refreshModelsLabel = localize(composerLanguage, "刷新模型");
  const refreshModelsTitle = !providerApplied
    ? localize(composerLanguage, "先保存连接，再更新模型列表")
    : !providerConfig.apiKeyConfigured && !providerIsLocalService
      ? localize(composerLanguage, "先在“设置”填写访问密钥，再更新模型列表")
      : providerConfig.modelListStatus === "loading"
        ? localize(composerLanguage, "正在更新模型列表")
        : localize(composerLanguage, "更新模型列表");
  const providerLabel =
    providerConfig.profileLabel?.trim() ||
    providerConfig.name?.trim() ||
    copy.chatModel;
  const visionLabel = VISION_LABEL[composerLanguage];
  const activeModelName = (providerConfig.resolvedModel || providerConfig.model || "").trim();
  const scopedLastTest = selectScopedSettingsLastTest(providerConfig.lastTestResult, {
    workspaceId: useWorkspaceStore.getState().memory.workspace?.workspaceId ?? useTrainingStore.getState().workspaceTrainingState?.workspaceId ?? providerConfig.lastTestResult?.workspaceId,
    providerProfileId: providerConfig.profileId, baseUrl: providerConfig.baseUrl, protocol: providerConfig.protocol,
  });
  const modelHasVision = (model: string): boolean => {
    if (isNonChatModel(model)) return false;
    const isActive = model.trim().toLowerCase() === activeModelName.toLowerCase();
    return resolveCapability({
      model, capability: "vision",
      override: isActive ? providerConfig.capabilities?.visionOverride : undefined,
      observedState: isActive && providerHasVisionCapability({ model: activeModelName, capabilities: providerConfig.capabilities, lastTestResult: scopedLastTest }) ? "verified" : undefined,
      catalogCapability: providerConfig.modelCapabilities?.[model]?.vision,
    }).enabled;
  };
  const thinkingSupport = classifyProviderThinkingSupport({
    protocol: providerConfig.protocol,
    model: activeModelName,
    providerName: providerConfig.name,
    baseUrl: providerConfig.baseUrl,
    capabilityEvidence: providerConfig.lastTestResult?.capabilityEvidence,
    modelCapabilities: activeModelName
      ? providerConfig.modelCapabilities?.[activeModelName]
      : undefined,
    profileCapabilities: providerConfig.capabilities,
  });
  const showThinkingControl =
    providerApplied &&
    thinkingProtocolSupportsWire(providerConfig.protocol) &&
    thinkingSupport !== "unsupported";
  const usesBudgetThinking = thinkingProtocolUsesBudget(providerConfig.protocol);
  const thinkingBudgetMax = showThinkingControl
    ? resolveEffectiveTokenBudgetProfile({
        model: activeModelName || undefined,
        protocol: providerConfig.protocol,
        baseUrl: providerConfig.baseUrl,
        providerName: providerConfig.name,
        configuredContextWindowTokens:
          (activeModelName
            ? providerConfig.modelTokenLimits?.[activeModelName]?.contextWindowTokens
            : undefined) ?? providerConfig.contextWindowTokens,
        configuredMaxOutputTokens:
          (activeModelName
            ? providerConfig.modelTokenLimits?.[activeModelName]?.maxOutputTokens
            : undefined) ?? providerConfig.maxOutputTokens,
      }).thinkingBudget.max
    : undefined;
  const currentThinkingConfig = providerConfig.thinkingConfig as ProviderThinkingConfig | undefined;
  const activeThinkingPreset = resolveThinkingPreset(
    currentThinkingConfig,
    providerConfig.protocol,
    thinkingBudgetMax,
  );
  const thinkingCopy =
    THINKING_INTENSITY_COPY[composerLanguage] ?? THINKING_INTENSITY_COPY["en-US"];
  const handleSelectThinkingPreset = (preset: ComposerThinkingPreset) => {
    const nextConfig = buildThinkingConfigForPreset(
      preset,
      providerConfig.protocol,
      thinkingBudgetMax,
    );
    if (onSetThinking) {
      onSetThinking(nextConfig);
      return;
    }
    if (inVsCodeWebview()) {
      postMessage({
        type: "command/execute",
        payload: {
          commandId: trainerCommands.setProviderThinking,
          payload: nextConfig,
        },
      });
    } else {
      patchWorkbenchData({
        providerConfig: {
          ...providerConfig,
          thinkingConfig: nextConfig as ProviderConfigView["thinkingConfig"],
        },
      });
    }
  };

  return (
    <section className="composer-menu-panel composer-menu-panel--provider composer-model-menu" {...composerPanelAttributes(panel)}>
      <header className="composer-model-menu__provider">
        <span className="composer-model-menu__provider-icon" aria-hidden="true">
          <TerminalIcon size={14} />
        </span>
        <span className="composer-model-menu__provider-name" title={providerLabel}>
          {providerLabel}
        </span>
        <span
          className="composer-model-menu__provider-pill"
          title={providerConfig.protocol || "API"}
        >
          API
        </span>
        <ComposerIconButton
          icon={<RefreshIcon size={14} />}
          label={refreshModelsLabel}
          ariaLabel={refreshModelsLabel}
          title={refreshModelsTitle}
          active={providerConfig.modelListStatus === "loading"}
          disabled={refreshModelsDisabled}
          onClick={onRefreshModels}
        />
      </header>

      <label className="composer-model-menu__search">
        <SearchIcon size={14} />
        <span className="sr-only">{searchLabel}</span>
        <input
          ref={modelSearchRef}
          type="search"
          value={modelQuery}
          onChange={(event) => onModelQueryChange(event.target.value)}
          placeholder={searchLabel}
        />
      </label>

      <div className="composer-model-menu__scroll">
        {showModelSection ? (
          visibleSelectionCount > 0 ? (
            <div className="composer-provider-groups">
              {displayedModels.length > 0 ? (
                <div
                  className="composer-provider-list"
                  role="group"
                  aria-label={modelSectionLabel}
                >
                  {displayedModels.map((profile) => {
                    const policyHint = composerModelPolicyHint(
                      composerLanguage,
                      profile.policyReason,
                    );
                    const modelDisabled = profile.isActive || profile.isSelectable === false;
                    const explicitModelContextTokens =
                      providerConfig.modelTokenLimits?.[profile.model]
                        ?.contextWindowTokens ?? providerConfig.contextWindowTokens;
                    const modelContextTokens =
                      explicitModelContextTokens ??
                      resolveEffectiveTokenBudgetProfile({
                        model: profile.model,
                        protocol: providerConfig.protocol,
                        baseUrl: providerConfig.baseUrl,
                        providerName: providerConfig.name,
                      }).effectiveContextWindowTokens;
                    const modelContextHint = modelContextTokens
                      ? localize(composerLanguage, "上下文 {n}").replace(
                          "{n}",
                          formatCompactTokenLimit(modelContextTokens) || String(modelContextTokens),
                        )
                      : undefined;
                    const vision = modelHasVision(profile.model);
                    return (
                      <button
                        key={profile.id}
                        className={`composer-provider-list__item ${profile.isActive ? "is-active" : ""}`}
                        type="button"
                        disabled={modelDisabled}
                        aria-current={profile.isActive ? "true" : undefined}
                        title={
                          [modelContextHint, policyHint].filter(Boolean).join(" · ") ||
                          profile.model
                        }
                        onClick={() => onSwitchModel(profile.model)}
                      >
                        <span className="composer-model-menu__row">
                          <span className="composer-provider-list__model">{profile.model}</span>
                          {vision ? (
                            <span className="composer-model-menu__vision">
                              <EyeIcon size={12} />
                              {visionLabel}
                            </span>
                          ) : null}
                          {profile.isActive ? (
                            <span className="composer-provider-list__state">
                              <CheckMarkIcon size={14} />
                              <span className="sr-only">{providerCopy.modelPicker.currentModel}</span>
                            </span>
                          ) : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {visibleOtherGroups.map((group) => (
                <section
                  key={group.id}
                  className="composer-model-menu__provider-group"
                  aria-label={group.label}
                >
                  <div className="composer-model-menu__group-header">
                    <span className="composer-model-menu__group-icon" aria-hidden="true">
                      <TerminalIcon size={12} />
                    </span>
                    <span className="composer-model-menu__group-name">{group.label}</span>
                    <span className="composer-model-menu__provider-pill">API</span>
                  </div>
                  <div
                    className="composer-provider-list"
                    role="group"
                    aria-label={group.label}
                  >
                    {group.models.map((model) => (
                      <button
                        key={`${group.id}:${model}`}
                        className="composer-provider-list__item"
                        type="button"
                        title={model}
                        onClick={() => onSwitchProviderModel(group.id, model)}
                      >
                        <span className="composer-model-menu__row">
                          <span className="composer-provider-list__model">{model}</span>
                          {group.visionModels.has(model) ? (
                            <span className="composer-model-menu__vision">
                              <EyeIcon size={12} />
                              {visionLabel}
                            </span>
                          ) : null}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <p className="composer-menu-panel__hint">{emptyStateLabel}</p>
          )
        ) : null}
      </div>

      {showThinkingControl ? (
        <div
          className="composer-model-menu__thinking"
          role="group"
          aria-label={thinkingCopy.heading}
        >
          <ThinkingIntensitySlider
            variant="composer"
            value={activeThinkingPreset}
            onChange={handleSelectThinkingPreset}
            language={composerLanguage}
            usesBudget={usesBudgetThinking}
            budgetMax={thinkingBudgetMax}
          />
        </div>
      ) : null}
    </section>
  );
}
