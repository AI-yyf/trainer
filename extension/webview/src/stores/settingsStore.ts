import { createDomainStore } from "./createDomainStore";
import { createNeutralBootstrapData } from "../lib/neutralBootstrap";
import type {
  BootstrapData,
  CoachDefaults,
  ComposerLanguage,
  PersistedWorkbenchState,
  TeachingStyle,
  ThemePreference,
} from "../lib/types";
import { persistCurrentLayoutSnapshot } from "./layoutPersistence";

export interface SettingsStoreState {
  providerConfig: BootstrapData["providerConfig"];
  previewProviderConfig?: PersistedWorkbenchState["previewProviderConfig"];
  composerLanguage: ComposerLanguage;
  pendingComposerLanguage?: ComposerLanguage;
  composerAnswerMode: PersistedWorkbenchState["composerAnswerMode"];
  teachingStyle: TeachingStyle;
  themePreference: ThemePreference;
  contextDetail: PersistedWorkbenchState["contextDetail"];
  includeCurrentFile: boolean;
  includeSelection: boolean;
  includeDiagnostics: boolean;
  includeRelatedFiles: boolean;
  followCurrentFile: boolean;
  coachDefaults: CoachDefaults;
  settingsCategoryRequest: string | null;
  setThemePreference: (theme: ThemePreference) => void;
  setComposerLanguage: (language: ComposerLanguage) => void;
  setComposerAnswerMode: (mode: PersistedWorkbenchState["composerAnswerMode"]) => void;
  setTeachingStyle: (style: TeachingStyle) => void;
  setIncludeCurrentFile: (enabled: boolean) => void;
  setIncludeSelection: (enabled: boolean) => void;
  setIncludeDiagnostics: (enabled: boolean) => void;
  setIncludeRelatedFiles: (enabled: boolean) => void;
  setContextDetail: (detail: PersistedWorkbenchState["contextDetail"]) => void;
  setFollowCurrentFile: (enabled: boolean) => void;
  setCoachDefaults: (defaults: Partial<CoachDefaults>) => void;
  requestSettingsCategory: (category: string) => void;
  consumeSettingsCategoryRequest: () => void;
}

export function createInitialSettingsSlice() {
  const neutral = createNeutralBootstrapData("offline");
  return {
    providerConfig: neutral.providerConfig,
    previewProviderConfig: undefined as PersistedWorkbenchState["previewProviderConfig"],
    composerLanguage: "en-US" as ComposerLanguage,
    pendingComposerLanguage: undefined as ComposerLanguage | undefined,
    composerAnswerMode: "auto" as PersistedWorkbenchState["composerAnswerMode"],
    teachingStyle: "auto" as TeachingStyle,
    themePreference: "system" as ThemePreference,
    contextDetail: "balanced" as PersistedWorkbenchState["contextDetail"],
    includeCurrentFile: true,
    includeSelection: true,
    includeDiagnostics: true,
    includeRelatedFiles: true,
    followCurrentFile: true,
    coachDefaults: {
      memoryScope: "personal" as const,
      workingSetMode: "balanced" as const,
      reviewCadence: "steady" as const,
      reviewReminderMode: "due" as const,
      workspaceMemoryToggles: {
        decisions: true,
        patterns: true,
        resources: true,
      },
    },
    settingsCategoryRequest: null as string | null,
  };
}

export const useSettingsStore = createDomainStore<SettingsStoreState>((set) => ({
  ...createInitialSettingsSlice(),
  setThemePreference: (themePreference) =>
    set(() => {
      persistCurrentLayoutSnapshot({ themePreference });
      return { themePreference };
    }),
  setComposerLanguage: (composerLanguage) =>
    set(() => {
      persistCurrentLayoutSnapshot({ composerLanguage });
      return { composerLanguage, pendingComposerLanguage: composerLanguage };
    }),
  setComposerAnswerMode: (composerAnswerMode) =>
    set(() => {
      persistCurrentLayoutSnapshot({ composerAnswerMode });
      return { composerAnswerMode };
    }),
  setTeachingStyle: (teachingStyle) =>
    set(() => {
      persistCurrentLayoutSnapshot({ teachingStyle });
      return { teachingStyle };
    }),
  setIncludeCurrentFile: (includeCurrentFile) =>
    set(() => {
      persistCurrentLayoutSnapshot({ includeCurrentFile });
      return { includeCurrentFile };
    }),
  setIncludeSelection: (includeSelection) =>
    set(() => {
      persistCurrentLayoutSnapshot({ includeSelection });
      return { includeSelection };
    }),
  setIncludeDiagnostics: (includeDiagnostics) =>
    set(() => {
      persistCurrentLayoutSnapshot({ includeDiagnostics });
      return { includeDiagnostics };
    }),
  setIncludeRelatedFiles: (includeRelatedFiles) =>
    set(() => {
      persistCurrentLayoutSnapshot({ includeRelatedFiles });
      return { includeRelatedFiles };
    }),
  setContextDetail: (contextDetail) =>
    set(() => {
      persistCurrentLayoutSnapshot({ contextDetail });
      return { contextDetail };
    }),
  setFollowCurrentFile: (followCurrentFile) =>
    set(() => {
      persistCurrentLayoutSnapshot({ followCurrentFile });
      return { followCurrentFile };
    }),
  setCoachDefaults: (coachDefaults) =>
    set((state) => {
      const nextDefaults: CoachDefaults = {
        ...state.coachDefaults,
        ...coachDefaults,
        workspaceMemoryToggles: coachDefaults.workspaceMemoryToggles
          ? {
              ...state.coachDefaults.workspaceMemoryToggles,
              ...coachDefaults.workspaceMemoryToggles,
            }
          : state.coachDefaults.workspaceMemoryToggles,
      };
      persistCurrentLayoutSnapshot({ coachDefaults: nextDefaults });
      return { coachDefaults: nextDefaults };
    }),
  requestSettingsCategory: (category) => set({ settingsCategoryRequest: category }),
  consumeSettingsCategoryRequest: () => set({ settingsCategoryRequest: null }),
}));
