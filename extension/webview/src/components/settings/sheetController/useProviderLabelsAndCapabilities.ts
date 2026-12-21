import { normalizeProviderProtocol } from "../../../../../../shared/src/providerProtocols";
import { describeProviderCapabilityMatrixGroups } from "../../../../../../shared/src/providerStatus";
import {
  settingsCapabilityChipsVisible,
  settingsCapabilitySurfaceStatus,
} from "../../../../../../shared/src/settingsCapabilityGovernance";
import { providerModelCardCopy } from "../../../lib/i18n/segments/providerSettingsCopy";
import { localizedCatalogSavedModelsLabel } from "../../../lib/i18n/segments/settingsInlineText";
import {
  compactSummaryValue,
  describeStreamingVerificationFact,
  describeThinkingVerificationFact,
  describeToolsVerificationFact,
  describeVisionVerificationFact,
  formatDurationSeconds,
  normalizeProviderProfileViews,
  providerConnectionTruthCopy,
  providerDetailLabel,
  settingsPhrase,
  shortenSummary,
  streamingVerificationCopy,
  summarizeProviderRequestDefaults,
  thinkingVerificationCopy,
  toolsVerificationCopy,
  visionVerificationCopy,
} from "../coachSettingsHelpers";
import { settingsText } from "../settingsText";
import type { UseProviderHealthAndDefaultsResult } from "./useProviderHealthAndDefaults";
import type { UseProviderTransportReadinessResult } from "./useProviderTransportReadiness";
import type { UseSettingsCoreBaseResult } from "./useSettingsCoreBase";
import type { UseThinkingStateResult } from "./useThinkingState";
import { useMemo } from "react";

export function useProviderLabelsAndCapabilities(
  base: UseSettingsCoreBaseResult,
  health: UseProviderHealthAndDefaultsResult,
  transport: UseProviderTransportReadinessResult,
  thinking: UseThinkingStateResult,
) {
  const { coachDefaults, language, onSaveProviderProfile, provider, providerDraft, workspaceId } = base;
  const { lastTest, providerSaved, providerTestReadiness } = health;
  const { localizedSelectedProtocolLabel, providerHasDraftChanges } = transport;
  const { availableModels } = thinking;
  const providerProfiles = useMemo(() => normalizeProviderProfileViews(provider), [provider]);
  const customSkills = coachDefaults.customSkills ?? [];

  const liveProtocol = normalizeProviderProtocol(provider.protocol);
  const providerTruthCopy = providerConnectionTruthCopy(language);
  const toolsCopy = toolsVerificationCopy(language);
  const settingsCapabilityScope = {
    workspaceId,
    providerProfileId: provider.profileId,
  };
  const capabilitySurfaceStatus = settingsCapabilitySurfaceStatus(
    lastTest,
    settingsCapabilityScope,
    liveProtocol ?? lastTest?.protocol,
  );
  const capabilityChipsAllowed =
    !providerHasDraftChanges &&
    settingsCapabilityChipsVisible(
      lastTest,
      settingsCapabilityScope,
      liveProtocol ?? lastTest?.protocol,
    );
  const capabilityHonestyStatus =
    providerHasDraftChanges
      ? providerTruthCopy.capabilityDraftDetail(localizedSelectedProtocolLabel)
      : capabilitySurfaceStatus === "failed"
        ? providerTruthCopy.capabilityTestFailed
        : capabilitySurfaceStatus === "unknown_protocol"
          ? providerTruthCopy.capabilityUnknownProtocol
          : capabilitySurfaceStatus === "never_tested"
            ? providerTruthCopy.capabilityNeverTested
            : providerTruthCopy.capabilityLiveDetail(availableModels.length);
  const toolsVerificationFact = describeToolsVerificationFact({
    language,
    configured: providerSaved,
    draftChanged: providerHasDraftChanges,
    testReady: providerTestReadiness.ready,
    lastTest,
  });
  const streamingCopy = streamingVerificationCopy(language);
  const streamingVerificationFact = describeStreamingVerificationFact({
    language,
    configured: providerSaved,
    draftChanged: providerHasDraftChanges,
    testReady: providerTestReadiness.ready,
    lastTest,
  });
  const thinkingCopy = thinkingVerificationCopy(language);
  const thinkingVerificationFact = describeThinkingVerificationFact({
    language,
    configured: providerSaved,
    draftChanged: providerHasDraftChanges,
    testReady: providerTestReadiness.ready,
    lastTest,
  });
  const visionCopy = visionVerificationCopy(language);
  const visionVerificationFact = describeVisionVerificationFact({
    language,
    configured: providerSaved,
    draftChanged: providerHasDraftChanges,
    testReady: providerTestReadiness.ready,
    lastTest,
  });
  const profileDraftReady = Boolean(
    providerDraft.name.trim() && providerDraft.baseUrl.trim() && providerDraft.model.trim(),
  );
  const canSaveProviderProfile = Boolean(
    onSaveProviderProfile && profileDraftReady && (providerHasDraftChanges || !provider.profileId),
  );
  const localizedProviderProfilesLabel = providerDetailLabel(language, "savedProfiles");
  const localizedProviderDirectoryLabel = settingsPhrase(language, "providerDirectoryLabel");
  const localizedRefreshProfilesLabel = providerDetailLabel(language, "refreshProfiles");
  const localizedSaveProfileLabel = providerDetailLabel(language, "saveProfile");
  const localizedSaveProfileDetail = providerDetailLabel(language, "saveProfileDetail");
  const localizedPerModelLimitsLabel = providerDetailLabel(language, "perModelLimits");
  const localizedPerModelLimitsDetail =
    settingsText(language, "Trainer \u4F1A\u6309 model \u8BB0\u4F4F Context window \u548C Max output\u3002\u5207\u5230\u67D0\u4E2A model \u65F6\uFF0C\u4F1A\u81EA\u52A8\u5E26\u56DE\u5B83\u81EA\u5DF1\u7684 limits\u3002", "Trainer keeps Context window and Max output per model and restores them when you switch models.");
  const localizedUseModelLabel =
    settingsText(language, "\u7528\u8FD9\u4E2A model", "Use model");
  const localizedCurrentModelLabel =
    settingsText(language, "\u5F53\u524D", "Current");
  const localizedModelLimitEmpty =
    settingsText(language, "\u5148\u62C9\u53D6\u6A21\u578B\u5217\u8868\uFF0C\u6216\u8005\u76F4\u63A5\u8F93\u5165\u4E00\u4E2A model\u3002", "Fetch models first, or type a model name directly.");
  const localizedCatalogPanelLabel = providerDetailLabel(language, "modelCatalog");
  const localizedCatalogPanelDetail =
    settingsText(language, "Trainer \u4F1A\u6309\u8FD9\u4E9B\u5DF2\u4FDD\u5B58\u7684 model \u7EC6\u8282\u6765\u505A\u81EA\u52A8\u5207\u6362\u3001profile \u5207\u6362\u548C live refresh\u3002", "Trainer uses these saved model details when it switches models, swaps profiles, and refreshes live catalogs.");
  const localizedCatalogAliasesLabel =
    settingsText(language, "模型别名", "Model aliases");
  const localizedCatalogTaskBindingsLabel =
    settingsText(language, "任务绑定", "Task bindings");
  const localizedCatalogAllowedModelsLabel =
    settingsText(language, "允许的模型", "Allowed models");
  const localizedCatalogDeniedModelsLabel =
    settingsText(language, "禁用的模型", "Blocked models");
  const localizedCatalogEmbeddingModelLabel =
    settingsText(language, "向量模型", "Embedding model");
  const localizedCatalogRequestDefaultsLabel =
    settingsText(language, "请求默认参数", "Request defaults");
  const localizedCatalogSourceLabel =
    settingsText(language, "目录来源", "Catalog source");
  const localizedCatalogCacheTtlLabel =
    settingsText(language, "缓存有效期", "Cache TTL");
  const localizedAdvancedRoutingLabel =
    settingsText(language, "\u8DEF\u7531\u89C4\u5219", "Routing rules");
  const localizedAdvancedRoutingDetail =
    settingsText(language, "这里放会影响 provider profile 行为的高级字段。默认收起，不抢首屏。", "These fields shape provider profile behavior. They stay collapsed by default so Settings keeps its first screen calm.");
  const localizedCredentialModeLabel =
    settingsText(language, "凭据模式", "Credential mode");
  const localizedCredentialModeUiProxy =
    settingsText(language, "本地宿主转发", "Local host relay");
  const localizedCredentialModeWorkspaceSecret =
    settingsText(language, "工作区密钥", "Workspace secret");
  const localizedAllowedModelsInputDetail =
    settingsText(language, "用逗号或换行分隔。留空表示不限制。", "Separate models with commas or new lines. Leave blank to allow any model.");
  const localizedDeniedModelsInputDetail =
    settingsText(language, "这些 model 会被 profile 直接挡住。", "These models stay blocked for this profile.");
  const localizedEmbeddingModelPlaceholder =
    settingsText(language, "可选，例如 text-embedding-3-small", "Optional, for example text-embedding-3-small");
  const localizedCacheTtlDetail =
    settingsText(language, "单位是秒。", "Measured in seconds.");
  const localizedManualModelLabel =
    settingsText(language, "手动加入 model", "Add model manually");
  const localizedManualModelPlaceholder =
    settingsText(language, "例如 kimi-k3", "For example kimi-k3");
  const localizedManualModelButton =
    settingsText(language, "加入当前 catalog", "Add to current catalog");
  const localizedManualModelHint =
    settingsText(language, "即使 provider 还没列出它，也可以先把 model 放进当前 catalog。至少填一个 limit 后，它就会被记住。", "You can stage a model here even before the provider lists it. Save at least one limit to keep it in the catalog.");
  const localizedRequestDefaultsInputDetail =
    settingsText(language, "\u7528 JSON object \u7ec6\u5316 provider \u8bf7\u6c42\u3002Trainer \u4f1a\u5728\u53d1\u9001\u65f6\u5408\u5e76\u8fd9\u4e9b\u9ed8\u8ba4\u503c\u3002", "Use a JSON object to refine provider requests. Trainer merges these defaults into outgoing requests.");
  const localizedRequestDefaultsInputHint =
    settingsText(language, "\u4fdd\u6301\u4e3a\u4e00\u4e2a JSON object\u3002\u9002\u5408\u8bbe\u7f6e reasoning\u3001temperature \u6216\u5176\u4ed6 provider \u5b57\u6bb5\u3002", "Keep this as a JSON object. Use it for reasoning, temperature, or provider-specific request fields.");
  const localizedRequestDefaultsInvalidJson =
    settingsText(language, "Request defaults \u5fc5\u987b\u662f\u53ef\u89e3\u6790\u7684 JSON\u3002", "Request defaults must be valid JSON.");
  const localizedRequestDefaultsInvalidShape =
    settingsText(language, "Request defaults \u5fc5\u987b\u662f JSON object\uff0c\u4e0d\u80fd\u662f array \u6216 string\u3002", "Request defaults must stay a JSON object, not an array or string.");
  const modelCardCopy = providerModelCardCopy(language);
  const localizedModelOriginLive = modelCardCopy.live;
  const localizedModelOriginManual = modelCardCopy.manual;
  const localizedClearModelLimitsLabel =
    settingsText(language, "清除 limits", "Clear limits");
  const providerCapabilityGroups = describeProviderCapabilityMatrixGroups(
    {
      modelAliases: provider.modelAliases,
      taskBindings: provider.taskBindings as
        | Record<
            string,
            {
              alias?: string;
              fallbackAliases?: string[];
              requiredCapabilities?: string[];
            }
          >
        | undefined,
      modelCapabilities: provider.modelCapabilities,
      capabilityFlags: provider.capabilities,
    },
    language,
  );
  const requestDefaultsSummary = summarizeProviderRequestDefaults(provider.requestDefaults);
  const cacheTtlSummary = formatDurationSeconds(provider.cacheTtlSeconds);
  const allowedModelsSummary =
    provider.allowedModels && provider.allowedModels.length > 0
      ? compactSummaryValue(provider.allowedModels.slice(0, 4), String(provider.allowedModels.length))
      : undefined;
  const deniedModelsSummary =
    provider.deniedModels && provider.deniedModels.length > 0
      ? compactSummaryValue(provider.deniedModels.slice(0, 4), String(provider.deniedModels.length))
      : undefined;
  const catalogModelsSummary =
    provider.catalogModels && provider.catalogModels.length > 0
      ? compactSummaryValue(provider.catalogModels.slice(0, 4), String(provider.catalogModels.length))
      : undefined;
  const localizedCatalogSourceValue =
    provider.catalogSource === "manual"
      ? modelCardCopy.manual
      : provider.catalogSource === "cached"
        ? modelCardCopy.cached
        : provider.catalogSource === "provider_live"
          ? modelCardCopy.liveFetch
          : provider.catalogSource;
  const providerCatalogRows = [
    localizedCatalogSourceValue
      ? {
          label: localizedCatalogSourceLabel,
          value: localizedCatalogSourceValue,
        }
      : null,
    cacheTtlSummary
      ? {
          label: localizedCatalogCacheTtlLabel,
          value: cacheTtlSummary,
        }
      : null,
    provider.embeddingModel
      ? {
          label: localizedCatalogEmbeddingModelLabel,
          value: provider.embeddingModel,
        }
      : null,
    requestDefaultsSummary
      ? {
          label: localizedCatalogRequestDefaultsLabel,
          value: shortenSummary(requestDefaultsSummary, 80),
        }
      : null,
    providerCapabilityGroups.aliases.length > 0
      ? {
          label: localizedCatalogAliasesLabel,
          value: shortenSummary(
            compactSummaryValue(
              providerCapabilityGroups.aliases
                .slice(0, 3)
                .map((entry) => `${entry.label}->${entry.detail}`),
              String(providerCapabilityGroups.aliases.length),
            ),
            80,
          ),
        }
      : null,
    providerCapabilityGroups.taskBindings.length > 0
      ? {
          label: localizedCatalogTaskBindingsLabel,
          value: shortenSummary(
            compactSummaryValue(
              providerCapabilityGroups.taskBindings
                .slice(0, 3)
                .map((entry) => `${entry.label}->${entry.detail}`),
              String(providerCapabilityGroups.taskBindings.length),
            ),
            80,
          ),
        }
      : null,
    allowedModelsSummary
      ? {
          label: localizedCatalogAllowedModelsLabel,
          value: shortenSummary(allowedModelsSummary, 80),
        }
      : null,
    deniedModelsSummary
      ? {
          label: localizedCatalogDeniedModelsLabel,
          value: shortenSummary(deniedModelsSummary, 80),
        }
      : null,
    catalogModelsSummary
      ? {
          label: localizedCatalogSavedModelsLabel[language],
          value: shortenSummary(catalogModelsSummary, 80),
        }
      : null,
  ].filter(
    (
      row,
    ): row is {
      label: string;
      value: string;
    } => Boolean(row),
  );
  const providerCatalogSummary = compactSummaryValue(
    [
      provider.catalogModels && provider.catalogModels.length > 0
        ? `${provider.catalogModels.length} ${localizedCatalogSavedModelsLabel[language]}`
        : undefined,
      providerCapabilityGroups.aliases.length > 0
        ? `${providerCapabilityGroups.aliases.length} ${localizedCatalogAliasesLabel}`
        : undefined,
      providerCapabilityGroups.taskBindings.length > 0
        ? `${providerCapabilityGroups.taskBindings.length} ${localizedCatalogTaskBindingsLabel}`
        : undefined,
      cacheTtlSummary ? `${localizedCatalogCacheTtlLabel} ${cacheTtlSummary}` : undefined,
    ].filter(Boolean) as string[],
    localizedCatalogPanelLabel,
  );

  return {
    canSaveProviderProfile,
    capabilityChipsAllowed,
    capabilityHonestyStatus,
    capabilitySurfaceStatus,
    customSkills,
    localizedAdvancedRoutingDetail,
    localizedAdvancedRoutingLabel,
    localizedAllowedModelsInputDetail,
    localizedCacheTtlDetail,
    localizedCatalogAllowedModelsLabel,
    localizedCatalogCacheTtlLabel,
    localizedCatalogDeniedModelsLabel,
    localizedCatalogEmbeddingModelLabel,
    localizedCatalogPanelDetail,
    localizedCatalogPanelLabel,
    localizedCatalogRequestDefaultsLabel,
    localizedCatalogSourceLabel,
    localizedClearModelLimitsLabel,
    localizedCredentialModeLabel,
    localizedCredentialModeUiProxy,
    localizedCredentialModeWorkspaceSecret,
    localizedCurrentModelLabel,
    localizedDeniedModelsInputDetail,
    localizedEmbeddingModelPlaceholder,
    localizedManualModelButton,
    localizedManualModelHint,
    localizedManualModelLabel,
    localizedManualModelPlaceholder,
    localizedModelLimitEmpty,
    localizedModelOriginLive,
    localizedModelOriginManual,
    localizedPerModelLimitsDetail,
    localizedPerModelLimitsLabel,
    localizedProviderDirectoryLabel,
    localizedProviderProfilesLabel,
    localizedRefreshProfilesLabel,
    localizedRequestDefaultsInputDetail,
    localizedRequestDefaultsInputHint,
    localizedRequestDefaultsInvalidJson,
    localizedRequestDefaultsInvalidShape,
    localizedSaveProfileDetail,
    localizedSaveProfileLabel,
    localizedUseModelLabel,
    modelCardCopy,
    providerCatalogRows,
    providerCatalogSummary,
    providerProfiles,
    providerTruthCopy,
    streamingCopy,
    streamingVerificationFact,
    thinkingCopy,
    thinkingVerificationFact,
    toolsCopy,
    toolsVerificationFact,
    visionCopy,
    visionVerificationFact,
  };
}

export type UseProviderLabelsAndCapabilitiesResult = ReturnType<typeof useProviderLabelsAndCapabilities>;
