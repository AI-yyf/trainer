import { useCallback,useMemo,type Dispatch,type SetStateAction } from "react";

import { trainerCommands } from "../../../../shared/src/commands";
import type { TrainerOperationMessage } from "../../../../shared/src/protocol";
import { evaluateProviderModelPolicy } from "../../../../shared/src/providerModelPolicy";
import {
  hasSavedProviderProfiles,
  providerBaseUrlIsLocalService,
} from "../../../../shared/src/providerStatus";
import {
  buildComposerProviderMenuItems,
  compactComposerModelLabel,
  composerModelPolicyHint,
} from "../lib/composerModelHelpers";
import { appUiCopy } from "../lib/i18n/appUiCopy";
import {
  recoverableFailureMessage,
  type OperationMessageSurface,
} from "../lib/operationMessageGovernance";
import type {
  ActiveWorkbenchView,
  ComposerLanguage,
  HostMessage,
  ProviderConfigView,
} from "../lib/types";
import { postMessage } from "../lib/vscode";
import { providerSettingsLocale,requireBrowserPreviewAdapter } from "./appHelpers";
import { type ContextMenu, useComposerModelQuery } from "./composerHooks";
import { useWorkbenchState } from "./useWorkbenchState";

export type ComposerThinkingEffort = "low" | "medium" | "high" | "xhigh";
export type ComposerThinkingPreset = "auto" | "disabled" | ComposerThinkingEffort;

export interface ComposerThinkingConfig {
  mode: "auto" | "disabled" | "enabled";
  reasoningEffort?: ComposerThinkingEffort;
  budgetTokens?: number | "auto";
}

interface UseComposerProviderControllerParams {
  providerConfig: ProviderConfigView;
  composerLanguage: ComposerLanguage;
  composerModelActionDensity: "compact" | "default";
  isBrowserPreview: boolean;
  previewSessionId: string | undefined;
  setPreviewSessionId: (sessionId?: string) => void;
  applyPreviewHostMessages: (messages: HostMessage[], isProviderAction?: boolean) => void;
  setActiveView: (view: ActiveWorkbenchView) => void;
  setOpenMenu: Dispatch<SetStateAction<ContextMenu>>;
  setOperationMessage: (
    message?: TrainerOperationMessage,
    surface?: OperationMessageSurface,
  ) => void;
}

export function useComposerProviderController({
  providerConfig,
  composerLanguage,
  composerModelActionDensity,
  isBrowserPreview,
  previewSessionId,
  setPreviewSessionId,
  applyPreviewHostMessages,
  setActiveView,
  setOpenMenu,
  setOperationMessage,
}: UseComposerProviderControllerParams) {
  const composerOwnerSurface = useCallback((): OperationMessageSurface => {
    const view = useWorkbenchState.getState().layout.activeView;
    if (view === "resources" || view === "settings" || view === "plan" || view === "training") {
      return view;
    }
    return "coach";
  }, []);
  const composerHasSavedProfiles = useMemo(
    () => hasSavedProviderProfiles(providerConfig),
    [providerConfig.profileCount, providerConfig.providerProfiles],
  );
  const composerProviderProfileLabel = useMemo(
    () =>
      providerConfig.configured ? providerConfig.profileLabel?.trim() || undefined : undefined,
    [providerConfig.configured, providerConfig.profileLabel],
  );

  const composerProviderCopy = providerSettingsLocale(composerLanguage);
  const composerModelButtonLabel = useMemo(() => {
    if (!providerConfig.configured) {
      return composerHasSavedProfiles
        ? composerProviderCopy.menu.chooseModel
        : composerProviderCopy.menu.model;
    }

    const resolvedModel = providerConfig.resolvedModel?.trim();
    if (resolvedModel) {
      return resolvedModel;
    }

    const configuredModel = providerConfig.model.trim();
    if (configuredModel) {
      return configuredModel;
    }

    if (composerProviderProfileLabel) {
      return composerProviderProfileLabel;
    }

    return composerProviderCopy.menu.model;
  }, [
    composerHasSavedProfiles,
    composerProviderCopy,
    composerProviderProfileLabel,
    providerConfig.configured,
    providerConfig.model,
    providerConfig.resolvedModel,
  ]);

  const composerModelButtonDisplayLabel =
    composerModelActionDensity === "compact"
      ? compactComposerModelLabel(
          composerModelButtonLabel,
          composerProviderProfileLabel ?? providerConfig.name,
          composerLanguage,
        )
      : composerModelButtonLabel;

  const composerActiveModelPolicy = useMemo(() => {
    const resolvedModel = providerConfig.resolvedModel?.trim() ?? "";
    const configuredModel = providerConfig.model.trim();
    return evaluateProviderModelPolicy(
      providerConfig.configured ? resolvedModel || configuredModel : "",
      {
        allowedModels: providerConfig.allowedModels,
        deniedModels: providerConfig.deniedModels,
      },
    );
  }, [
    providerConfig.allowedModels,
    providerConfig.configured,
    providerConfig.deniedModels,
    providerConfig.model,
    providerConfig.resolvedModel,
  ]);

  const composerActiveModelPolicyHint = composerModelPolicyHint(
    composerLanguage,
    composerActiveModelPolicy.reason,
  );
  const composerModelButtonTitle = !providerConfig.configured
    ? composerProviderCopy.menu.manageModels
    : composerActiveModelPolicyHint ??
      (composerProviderProfileLabel && composerProviderProfileLabel !== composerModelButtonLabel
        ? composerProviderCopy.menu.switchModelWithConnection
            .replace("{model}", composerModelButtonLabel)
            .replace("{connection}", composerProviderProfileLabel)
        : composerProviderCopy.menu.switchModel.replace("{model}", composerModelButtonLabel));

  const composerProviderMenuItems = useMemo(
    () => buildComposerProviderMenuItems(providerConfig, composerLanguage),
    [providerConfig, composerLanguage],
  );

  const {
    query: composerModelQuery,
    setQuery: setComposerModelQuery,
    filtered: filteredComposerProviderMenuItems,
  } = useComposerModelQuery(composerProviderMenuItems);

  const openComposerModelSettings = useCallback(() => {
    setOpenMenu(undefined);
    setComposerModelQuery("");
    useWorkbenchState.getState().requestSettingsCategory("connection");
    setActiveView("settings");
  }, [setActiveView, setComposerModelQuery, setOpenMenu]);

  const toggleComposerModelMenu = useCallback(() => {
    if (!providerConfig.configured && !composerHasSavedProfiles) {
      openComposerModelSettings();
      return;
    }

    setOpenMenu((current) => (current === "model" ? undefined : "model"));
  }, [composerHasSavedProfiles, openComposerModelSettings, providerConfig.configured, setOpenMenu]);

  const refreshComposerProviderModels = useCallback(() => {
    if (!providerConfig.configured) {
      setOperationMessage({
        tone: "info",
        message: appUiCopy(composerLanguage, "先保存连接，再更新模型列表。"),
      }, composerOwnerSurface());
      return;
    }

    if (
      !providerConfig.apiKeyConfigured &&
      !providerBaseUrlIsLocalService(providerConfig.baseUrl)
    ) {
      setOperationMessage({
        tone: "info",
        message: appUiCopy(composerLanguage, "先填写访问密钥，再更新模型列表。"),
      }, composerOwnerSurface());
      return;
    }

    if (isBrowserPreview) {
      void requireBrowserPreviewAdapter()
        .then((browserPreview) =>
          browserPreview.refreshBrowserPreviewProviderModels(previewSessionId),
        )
        .then(({ sessionId, messages }) => {
          setPreviewSessionId(sessionId);
          applyPreviewHostMessages(messages, true);
        })
        .catch(() => {
          setOperationMessage({
            tone: "error",
            message: recoverableFailureMessage("provider", composerLanguage),
          }, composerOwnerSurface());
        });
      return;
    }

    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.refreshProviderModels,
      },
    });
  }, [
    applyPreviewHostMessages,
    composerLanguage,
    isBrowserPreview,
    previewSessionId,
    providerConfig.apiKeyConfigured,
    providerConfig.baseUrl,
    providerConfig.configured,
    setOperationMessage,
    setPreviewSessionId,
  ]);

  const switchComposerProviderModel = useCallback(
    (model: string) => {
      const modelPolicy = evaluateProviderModelPolicy(model, {
        allowedModels: providerConfig.allowedModels,
        deniedModels: providerConfig.deniedModels,
      });
      if (!modelPolicy.allowed) {
        setOperationMessage({
          tone: "info",
          message:
            composerModelPolicyHint(composerLanguage, modelPolicy.reason) ??
            appUiCopy(composerLanguage, "\u8bf7\u5148\u9009\u62e9\u4e00\u4e2a\u53ef\u4ee5\u4f7f\u7528\u7684\u6a21\u578b\u3002"),
        }, composerOwnerSurface());
        return;
      }

      setOpenMenu(undefined);
      setComposerModelQuery("");

      if (isBrowserPreview) {
        void requireBrowserPreviewAdapter()
          .then((browserPreview) =>
            browserPreview.switchBrowserPreviewProviderModel(modelPolicy.model, previewSessionId),
          )
          .then(({ sessionId, messages }) => {
            setPreviewSessionId(sessionId);
            applyPreviewHostMessages(messages, true);
          })
          .catch(() => {
            setOperationMessage({
              tone: "error",
              message: recoverableFailureMessage("provider", composerLanguage),
            }, composerOwnerSurface());
          });
        return;
      }

      postMessage({
        type: "command/execute",
        payload: {
          commandId: trainerCommands.switchProviderModel,
          payload: {
            model: modelPolicy.model,
            reason: "composer_model_switch",
          },
        },
      });
    },
    [
      applyPreviewHostMessages,
      composerLanguage,
      isBrowserPreview,
      previewSessionId,
      providerConfig.allowedModels,
      providerConfig.deniedModels,
      setComposerModelQuery,
      setOpenMenu,
      setOperationMessage,
      setPreviewSessionId,
    ],
  );

  const switchComposerProviderModelForProfile = useCallback(
    (profileId: string, model: string) => {
      const normalizedProfileId = profileId.trim();
      if (
        !normalizedProfileId ||
        normalizedProfileId === providerConfig.profileId?.trim()
      ) {
        switchComposerProviderModel(model);
        return;
      }

      setOpenMenu(undefined);
      setComposerModelQuery("");

      if (isBrowserPreview) {
        void requireBrowserPreviewAdapter()
          .then(async (browserPreview) => {
            const switched = await browserPreview.switchBrowserPreviewProviderProfile(
              normalizedProfileId,
              previewSessionId,
            );
            applyPreviewHostMessages(switched.messages, true);
            setPreviewSessionId(switched.sessionId);
            return browserPreview.switchBrowserPreviewProviderModel(model, switched.sessionId);
          })
          .then(({ sessionId, messages }) => {
            setPreviewSessionId(sessionId);
            applyPreviewHostMessages(messages, true);
          })
          .catch(() => {
            setOperationMessage({
              tone: "error",
              message: recoverableFailureMessage("provider", composerLanguage),
            }, composerOwnerSurface());
          });
        return;
      }

      postMessage({
        type: "command/execute",
        payload: {
          commandId: trainerCommands.switchProviderModel,
          payload: {
            profileId: normalizedProfileId,
            model,
            reason: "composer_model_switch",
          },
        },
      });
    },
    [
      applyPreviewHostMessages,
      composerLanguage,
      isBrowserPreview,
      previewSessionId,
      providerConfig.profileId,
      setComposerModelQuery,
      setOpenMenu,
      setOperationMessage,
      setPreviewSessionId,
      switchComposerProviderModel,
    ],
  );

  const setComposerProviderThinking = useCallback(
    (config: ComposerThinkingConfig) => {
      if (isBrowserPreview) {
        void requireBrowserPreviewAdapter()
          .then((browserPreview) => {
            const candidate = (
              browserPreview as unknown as {
                setBrowserPreviewProviderThinking?: (
                  thinking: ComposerThinkingConfig,
                  sessionId?: string,
                ) => Promise<{ sessionId: string; messages: HostMessage[] }>;
              }
            ).setBrowserPreviewProviderThinking;
            if (typeof candidate === "function") {
              return candidate(config, previewSessionId).then(({ sessionId, messages }) => {
                setPreviewSessionId(sessionId);
                applyPreviewHostMessages(messages, true);
              });
            }
            useWorkbenchState.getState().patchData({
              providerConfig: {
                ...providerConfig,
                thinkingConfig: config as ProviderConfigView["thinkingConfig"],
              },
            });
            return undefined;
          })
          .catch(() => {
            setOperationMessage({
              tone: "error",
              message: recoverableFailureMessage("provider", composerLanguage),
            }, composerOwnerSurface());
          });
        return;
      }

      postMessage({
        type: "command/execute",
        payload: {
          commandId: trainerCommands.setProviderThinking,
          payload: config,
        },
      });
    },
    [
      applyPreviewHostMessages,
      composerLanguage,
      isBrowserPreview,
      previewSessionId,
      providerConfig,
      setOperationMessage,
      setPreviewSessionId,
    ],
  );

  return {
    composerHasSavedProfiles,
    composerProviderProfileLabel,
    composerProviderCopy,
    composerModelButtonLabel,
    composerModelButtonDisplayLabel,
    composerActiveModelPolicy,
    composerActiveModelPolicyHint,
    composerModelButtonTitle,
    composerProviderMenuItems,
    composerModelQuery,
    setComposerModelQuery,
    filteredComposerProviderMenuItems,
    openComposerModelSettings,
    toggleComposerModelMenu,
    refreshComposerProviderModels,
    switchComposerProviderModel,
    switchComposerProviderModelForProfile,
    setComposerProviderThinking,
  };
}
