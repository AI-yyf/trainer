import type { CoachSettingsViewSheetProps } from "./coachSettingsHelpers";
import { assembleCoachSettingsCoreState } from "./sheetController/assembleCoreState";
import { useSettingsCoreBase } from "./sheetController/useSettingsCoreBase";
import { useSettingsNavigationAndInsights } from "./sheetController/useSettingsNavigationAndInsights";
import { useProviderHealthAndDefaults } from "./sheetController/useProviderHealthAndDefaults";
import { useProviderTransportReadiness } from "./sheetController/useProviderTransportReadiness";
import { useThinkingState } from "./sheetController/useThinkingState";
import { useModelPickerState } from "./sheetController/useModelPickerState";
import { useProviderLabelsAndCapabilities } from "./sheetController/useProviderLabelsAndCapabilities";
import { useDraftCatalogAndDiscovery } from "./sheetController/useDraftCatalogAndDiscovery";
import { useProviderSetupChecks } from "./sheetController/useProviderSetupChecks";
import { useAvailabilitySetupState } from "./sheetController/useAvailabilitySetupState";
import { useAvailabilityCtaState } from "./sheetController/useAvailabilityCtaState";
import { buildCoachSettingsConnectionNodes } from "./useCoachSettingsConnectionNodes";

function useCoachSettingsCoreState(props: CoachSettingsViewSheetProps) {
  const base = useSettingsCoreBase(props);
  const nav = useSettingsNavigationAndInsights(base);
  const health = useProviderHealthAndDefaults(base, nav);
  const transport = useProviderTransportReadiness(base, health);
  const thinking = useThinkingState(base, transport);
  const modelPicker = useModelPickerState(base, health, transport, thinking);
  const capabilities = useProviderLabelsAndCapabilities(base, health, transport, thinking);
  const discovery = useDraftCatalogAndDiscovery(base, nav, health, transport, thinking, modelPicker, capabilities);
  const setupChecks = useProviderSetupChecks(base, health, transport, thinking, modelPicker, capabilities, discovery);
  const availability = useAvailabilitySetupState(base, nav, health, transport, modelPicker, capabilities, discovery, setupChecks);
  const cta = useAvailabilityCtaState(base, nav, health, transport, modelPicker, capabilities, discovery, setupChecks, availability);
  return assembleCoachSettingsCoreState(base, nav, health, transport, thinking, modelPicker, capabilities, discovery, setupChecks, availability, cta);
}

export type CoachSettingsCoreState = ReturnType<typeof useCoachSettingsCoreState>;

export function useCoachSettingsSheetController(props: CoachSettingsViewSheetProps) {
  const core = useCoachSettingsCoreState(props);
  const nodes = buildCoachSettingsConnectionNodes(core);
  return {
    ...core,
    ...nodes,
  };
}

export type CoachSettingsSheetController = ReturnType<typeof useCoachSettingsSheetController>;
