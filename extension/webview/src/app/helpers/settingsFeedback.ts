import { sanitizeErrorSurfaceText } from "../../../../../shared/src/errorSurfaceSanitizer";
import { describeProviderSendState } from "../../../../../shared/src/providerStatus";
import type { SettingsActionFeedback } from "../../components/settings/CoachSettingsView";
import { appUiCopy } from "../../lib/i18n/appUiCopy";
import type { Copy } from "../../lib/i18n/copy";
import type { ComposerLanguage, ProviderConfigView, TeachingStyle } from "../../lib/types";
import { providerRecoverySummary } from "../providerRecoveryCopy";
import {
  answerModeLabel,
  contextDetailLabel,
  formatToggleValue,
  teachingStyleLabel,
} from "./coachDefaultsAndTheme";
import { providerSettingsLocale } from "./providerSettingsLocale";
import { compactDefinedValues } from "./trainingCardsAndText";
import type {
  OperationMessage,
  SettingsActionState,
  SettingsFeedbackSlot,
  WorkspaceSettingsSnapshot,
} from "./typesAndConstants";

export function formatSparseWorkspaceControlValue(workspace: WorkspaceSettingsSnapshot, t: Copy): string | undefined {
  const values = [
    workspace.followCurrentFile !== undefined
      ? `${t.follow} ${formatToggleValue(workspace.followCurrentFile, t)}`
      : null,
    workspace.contextDetail ? `${t.contextDetail} ${contextDetailLabel(workspace.contextDetail, t)}` : null,
    workspace.includeCurrentFile !== undefined
      ? `${t.file} ${formatToggleValue(workspace.includeCurrentFile, t)}`
      : null,
    workspace.includeSelection !== undefined
      ? `${t.selection} ${formatToggleValue(workspace.includeSelection, t)}`
      : null,
    workspace.includeDiagnostics !== undefined
      ? `${t.diagnostics} ${formatToggleValue(workspace.includeDiagnostics, t)}`
      : null,
    workspace.includeRelatedFiles !== undefined
      ? `${t.relatedFiles} ${formatToggleValue(workspace.includeRelatedFiles, t)}`
      : null,
  ];
  return compactDefinedValues(values, t.noContext);
}

export function formatSparseCoachDefaultsSavedValue(
  workspace: WorkspaceSettingsSnapshot,
  t: Copy,
  teachingStyle: TeachingStyle,
): string | undefined {
  const defaults = workspace.coachDefaults;
  const summaryLanguage = workspace.responseLanguage ?? "en-US";
  const memoryScopeMap = {
    project: appUiCopy(summaryLanguage, "当前项目"),
    personal: appUiCopy(summaryLanguage, "个人通用"),
    session: appUiCopy(summaryLanguage, "仅本次会话"),
  } as const;
  const workingSetMap = {
    focused: appUiCopy(summaryLanguage, "只跟当前任务"),
    balanced: appUiCopy(summaryLanguage, "兼顾邻近文件"),
    broad: appUiCopy(summaryLanguage, "允许更宽引用"),
  } as const;
  const reviewCadenceMap = {
    light: appUiCopy(summaryLanguage, "轻量"),
    steady: appUiCopy(summaryLanguage, "标准"),
    active: appUiCopy(summaryLanguage, "紧凑"),
  } as const;
  const reviewReminderMap = {
    due: appUiCopy(summaryLanguage, "到期"),
    ahead: appUiCopy(summaryLanguage, "提前"),
    digest: appUiCopy(summaryLanguage, "合并"),
  } as const;
  const values = [
    workspace.responseLanguage ? (workspace.responseLanguage === "zh-CN" ? "中文" : "English") : null,
    workspace.answerMode ? answerModeLabel(workspace.answerMode, t) : null,
    teachingStyleLabel(teachingStyle, t),
    defaults?.memoryScope ? memoryScopeMap[defaults.memoryScope] : null,
    defaults?.workingSetMode ? workingSetMap[defaults.workingSetMode] : null,
    defaults?.reviewCadence ? reviewCadenceMap[defaults.reviewCadence] : null,
    defaults?.reviewReminderMode ? reviewReminderMap[defaults.reviewReminderMode] : null,
    defaults?.workspaceMemoryToggles?.decisions !== undefined
      ? `${appUiCopy(summaryLanguage, "架构决策")} ${formatToggleValue(defaults.workspaceMemoryToggles.decisions, t)}`
      : null,
    defaults?.workspaceMemoryToggles?.patterns !== undefined
      ? `${appUiCopy(summaryLanguage, "常用模式")} ${formatToggleValue(defaults.workspaceMemoryToggles.patterns, t)}`
      : null,
    defaults?.workspaceMemoryToggles?.resources !== undefined
      ? `${appUiCopy(summaryLanguage, "参考资料")} ${formatToggleValue(defaults.workspaceMemoryToggles.resources, t)}`
      : null,
  ];
  const result = values.filter(Boolean) as string[];
  return result.length > 0 ? result.join(" · ") : undefined;
}

export function providerModelRuntimeNote(provider: ProviderConfigView, language: ComposerLanguage): string {
  if (!provider.configured) {
    return providerRecoverySummary(provider, language).detail;
  }

  if (!provider.apiKeyConfigured) {
    return providerRecoverySummary(provider, language).detail;
  }

  const modelCount = provider.availableModels.length;

  if (provider.modelListStatus === "error") {
    return providerRecoverySummary(provider, language).detail;
  }

  if (modelCount > 0) {
    return appUiCopy(language, "当前连接已可用，可选 {v} 个模型。").replace("{v}", String(modelCount));
  }

  if (provider.modelListStatus === "loading") {
    return appUiCopy(language, "正在更新可选模型。");
  }

  return appUiCopy(language, "当前连接已保存。可以测试连接或更新模型列表。");
}

export function providerHasVerifiedToolsProbe(
  provider: Pick<ProviderConfigView, "lastTestResult">,
): boolean {
  const lastTest = provider.lastTestResult;
  const toolsEvidence = lastTest?.capabilityEvidence?.find(
    (entry) => entry.name.trim().toLowerCase() === "tools",
  );

  return (
    lastTest?.ok === true &&
    lastTest.toolsReady === true &&
    lastTest.toolProbeStatus === "verified" &&
    toolsEvidence?.state === "verified" &&
    toolsEvidence.observed === true
  );
}

export function buildSettingsFeedback(
  action: SettingsActionState | undefined,
  message: OperationMessage | undefined,
  language: ComposerLanguage,
  slot: SettingsFeedbackSlot,
): SettingsActionFeedback | undefined {
  if (!action || !message || message.tone === "info" || !action.targets.includes(slot)) {
    return undefined;
  }

  const normalized = message.message.toLowerCase();
  const isError = message.tone === "error";
  const copy = providerSettingsLocale(language);

  if (action.baselineMessageKey && normalized === action.baselineMessageKey) {
    return undefined;
  }

  if (action.kind === "save-provider") {
    // The host saves the connection even when the follow-up verification
    // fails. The structured outcome — not the message text — decides between
    // a clean pass and an honest "saved, but not verified yet" state.
    if (!isError && message.providerTest?.ok === false) {
      return {
        actionKind: action.kind,
        tone: "pending",
        title: copy.feedback.test.needsSetup,
        detail: sanitizeErrorSurfaceText(message.message, language),
      };
    }
    return {
      tone: isError ? "fail" : "pass",
      title: isError ? copy.feedback.save.failure : copy.feedback.save.success,
      detail: sanitizeErrorSurfaceText(message.message, language),
    };
  }

  if (action.kind === "refresh-provider-models") {
    return {
      tone: isError ? "fail" : "pass",
      title: isError ? copy.feedback.refresh.failure : copy.feedback.refresh.success,
      detail: sanitizeErrorSurfaceText(message.message, language),
    };
  }

  if (action.kind === "test-provider") {
    // A verifiably connected result must never read as "still pending", even when the
    // provider display name itself happens to contain setup-like words (e.g. the
    // "未配置模型服务" fallback name appears inside every success message).
    // The structured host outcome is authoritative; legacy string signals
    // remain as a fallback for older payloads.
    const connectedSignal =
      message.providerTest?.ok === true ||
      normalized.includes("is connected") ||
      normalized.includes("connected and ready") ||
      normalized.includes("provider reachable") ||
      normalized.includes("已连通") ||
      normalized.includes("连通成功") ||
      normalized.includes("服务已就绪");
    const pendingLike =
      !isError &&
      !connectedSignal &&
      message.providerTest?.ok === undefined &&
      (normalized.includes("skip") ||
        normalized.includes("skipped") ||
        normalized.includes("scaffold") ||
        normalized.includes("not configured") ||
        normalized.includes("未配置") ||
        normalized.includes("sidecar"));
    return {
      actionKind: action.kind,
      tone: isError ? "fail" : pendingLike ? "pending" : "pass",
      title: isError
        ? copy.feedback.test.failure
        : pendingLike
          ? copy.feedback.test.needsSetup
          : copy.feedback.test.success,
      detail: sanitizeErrorSurfaceText(message.message, language),
    };
  }

  if (action.kind === "clear-provider") {
    return {
      tone: isError ? "fail" : "pass",
      title: isError ? copy.feedback.clear.failure : copy.feedback.clear.success,
      detail: sanitizeErrorSurfaceText(message.message, language),
    };
  }

  if (action.kind === "open-config") {
    return {
      tone: isError ? "fail" : "pass",
      title: isError ? copy.feedback.open.failure : copy.feedback.open.success,
      detail: sanitizeErrorSurfaceText(message.message, language),
    };
  }

  if (action.kind === "save-coach" || action.kind === "reset-defaults") {
    return {
      tone: isError ? "fail" : "pass",
      title: isError
        ? copy.feedback.coach.failure
        : action.kind === "reset-defaults"
          ? copy.feedback.coach.restored
          : copy.feedback.coach.success,
      detail: sanitizeErrorSurfaceText(message.message, language),
    };
  }

  return undefined;
}
export function providerBlockingReason(
  provider: ProviderConfigView,
  language: ComposerLanguage,
  connectionState?: "starting" | "connected" | "offline",
): string | undefined {
  const sendState = describeProviderSendState(provider, language);
  // Sidecar connection state is informational only: the host lazy-starts and
  // retries per request, so it must never block composing or sending. A
  // missing streaming probe is likewise not a gate — the stream path already
  // degrades gracefully at runtime.
  if (sendState.blocked) {
    return providerRecoverySummary(provider, language, connectionState).detail;
  }
  return undefined;
}
