import {
  normalizeOperationReliabilityOutcome,
  normalizeOperationReliabilityPhase,
} from "../../../../shared/src/operationReliabilityGovernance";
import {
  deriveTrainerStreamingOperationMessage,
  normalizeTurnMemoryUpdates,
  toolResultWasSkipped,
  upsertTrainerToolActivity,
} from "../../../../shared/src/protocol";
import { sanitizeErrorSurfaceText } from "../../../../shared/src/errorSurfaceSanitizer";
import { normalizeLatestTokenUsage } from "../../../../shared/src/snapshotMapper";
import { parseToolCallArguments } from "../../../../shared/src/turnProcessTimeline";
import { isCurrentStreamEvent } from "../../../../shared/src/webviewSync";
import {
  applyStreamProcessNoteToSlice,
  applyStreamReasoningToSlice,
} from "../app/streamingTimelineReducer";
import { appUiCopy } from "../lib/i18n/appUiCopy";
import { trainerStageKindForTool } from "../lib/trainerStage";
import type { HostMessage } from "../lib/types";
import { sanitizeVisibleData, sanitizeVisibleText } from "../lib/visibleText";
import { useCoachStore } from "./coachStore";
import { useSettingsStore } from "./settingsStore";
import {
  appendSafeStreamContent,
  finishSafeStreamContent,
  freshStreamingState,
  lastTranscriptAssistant,
  operationBannerState,
  streamEncodingRecoveryText,
  unreadableVisibleText,
  visibleCompletionText,
} from "./streamingMerge";
import type { StreamingState } from "./types";
import { useWorkspaceStore } from "./workspaceStore";

function asNonNegativeInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.round(value);
}

/**
 * Handles all `stream/*` messages.
 * Invariant: high-frequency events (chunk/reasoning/process_note/tool_call/tool_result/step/stage)
 * mutate ONLY `useCoachStore` (zero notifications on workspace/training/library/settings stores).
 */
export function handleStreamHostMessage(message: HostMessage): boolean {
  const coach = useCoachStore.getState();
  const streaming = coach.streaming;

  if (message.type === "stream/start") {
    if (streaming.isStreaming && streaming.streamMessageId && streaming.streamMessageId !== message.payload.messageId) {
      return true;
    }
    if (streaming.isStreaming && streaming.streamMessageId === message.payload.messageId) {
      useCoachStore.setState({
        streaming: {
          ...streaming,
          liveStageKind: streaming.liveStageKind === "starting" ? "prepare" : streaming.liveStageKind,
          reliabilityPhase: streaming.reliabilityPhase ?? "pending",
        },
      });
    } else {
      useCoachStore.setState({
        streaming: {
          ...freshStreamingState(),
          isStreaming: true,
          streamMessageId: message.payload.messageId,
          previousAssistantId:
            streaming.isStreaming && streaming.previousAssistantId !== undefined
              ? streaming.previousAssistantId
              : lastTranscriptAssistant(coach.conversation)?.id ?? null,
          reliabilityPhase: "pending",
        },
      });
    }
    useWorkspaceStore.setState(operationBannerState(undefined));
    return true;
  }

  const rawStreamMessage = message as { type: string; payload?: Record<string, unknown> };
  if (rawStreamMessage.type === "stream/reasoning") {
    const payload = rawStreamMessage.payload ?? {};
    const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
    if (!isCurrentStreamEvent(streaming, messageId)) return true;
    const adoptedMessageId = streaming.streamMessageId ?? (messageId?.trim() ? messageId : undefined);
    const nextStreaming = applyStreamReasoningToSlice(streaming, payload, adoptedMessageId);
    if (nextStreaming) useCoachStore.setState({ streaming: nextStreaming });
    return true;
  }

  if (rawStreamMessage.type === "stream/process_note") {
    const payload = rawStreamMessage.payload ?? {};
    const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
    if (!isCurrentStreamEvent(streaming, messageId)) return true;
    const adoptedMessageId = streaming.streamMessageId ?? (messageId?.trim() ? messageId : undefined);
    const nextStreaming = applyStreamProcessNoteToSlice(streaming, payload, adoptedMessageId);
    if (nextStreaming) useCoachStore.setState({ streaming: nextStreaming });
    return true;
  }

  if (message.type === "stream/chunk") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const adoptedMessageId =
      streaming.streamMessageId ?? (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
    const hadVisibleBody = streaming.streamedContent.trim().length > 0;
    const safeContent = appendSafeStreamContent(streaming, message.payload.chunk);
    const nowHasVisibleBody = safeContent.streamedContent.trim().length > 0;
    const settledReasoningDurationMs =
      !hadVisibleBody && nowHasVisibleBody && streaming.reasoningStartedAt !== undefined
        ? Math.max(streaming.reasoningDurationMs ?? 0, Date.now() - streaming.reasoningStartedAt)
        : streaming.reasoningDurationMs;
    const hasNewEncodingIssue = Boolean(
      safeContent.hasRejectedVisibleContent && !streaming.hasRejectedVisibleContent,
    );
    const recoveryMessage = hasNewEncodingIssue
      ? streamEncodingRecoveryText(useSettingsStore.getState().composerLanguage)
      : undefined;
    const nextLiveStageKind =
      !hadVisibleBody &&
      nowHasVisibleBody &&
      (!streaming.liveStageKind ||
        streaming.liveStageKind === "starting" ||
        streaming.liveStageKind === "prepare" ||
        streaming.liveStageKind === "think" ||
        streaming.liveStageKind === "reason")
        ? "finalize"
        : streaming.liveStageKind;
    useCoachStore.setState({
      streaming: {
        ...streaming,
        ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
        ...safeContent,
        liveStageKind: nextLiveStageKind,
        reasoningDurationMs: settledReasoningDurationMs,
        streamError: recoveryMessage ?? streaming.streamError,
      },
    });
    if (recoveryMessage) {
      useWorkspaceStore.setState(operationBannerState({ tone: "error", message: recoveryMessage }));
    }
    return true;
  }

  if (message.type === "stream/tool_call") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const adoptedMessageId =
      streaming.streamMessageId ?? (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
    const language = useSettingsStore.getState().composerLanguage;
    const safeToolName = sanitizeVisibleText(message.payload.name).trim() || appUiCopy(language, "工具操作");
    const parsedArgs = parseToolCallArguments(message.payload.arguments);
    const safeArgs = parsedArgs ? sanitizeVisibleData(parsedArgs) : undefined;
    const next = upsertTrainerToolActivity(streaming.agentActivity, {
      id: message.payload.id,
      name: safeToolName,
      status: "running",
      args: safeArgs,
      step: message.payload.step,
      startedAt: Date.now(),
    });
    useCoachStore.setState({
      streaming: {
        ...streaming,
        ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
        agentActivity: next,
        liveStageKind: trainerStageKindForTool(safeToolName, safeArgs),
      },
    });
    return true;
  }

  if (message.type === "stream/tool_result") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const adoptedMessageId =
      streaming.streamMessageId ?? (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
    const language = useSettingsStore.getState().composerLanguage;
    const safeToolName = sanitizeVisibleText(message.payload.name).trim() || appUiCopy(language, "工具操作");
    const existingActivity = streaming.agentActivity.find((item) => item.id === message.payload.id);
    const resolvedDurationMs =
      asNonNegativeInt(message.payload.durationMs) ??
      (existingActivity?.startedAt !== undefined ? Math.max(0, Date.now() - existingActivity.startedAt) : undefined);
    const next = upsertTrainerToolActivity(streaming.agentActivity, {
      id: message.payload.id,
      name: safeToolName,
      status: message.payload.ok
        ? "succeeded"
        : toolResultWasSkipped(message.payload.result)
          ? "skipped"
          : "failed",
      result: sanitizeVisibleData(message.payload.result),
      step: message.payload.step,
      ...(resolvedDurationMs !== undefined ? { durationMs: resolvedDurationMs } : {}),
    });
    const hasRemainingRunning = next.some((activity) => activity.status === "running");
    useCoachStore.setState({
      streaming: {
        ...streaming,
        ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
        agentActivity: next,
        ...(!hasRemainingRunning ? { liveStageKind: "finalize" } : {}),
      },
    });
    return true;
  }

  if (message.type === "stream/step") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const adoptedMessageId =
      streaming.streamMessageId ?? (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
    useCoachStore.setState({
      streaming: {
        ...streaming,
        ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
        agentStep: message.payload.index,
      },
    });
    return true;
  }

  if (message.type === "stream/stage") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const adoptedMessageId =
      streaming.streamMessageId ?? (message.payload.messageId?.trim() ? message.payload.messageId : undefined);
    const liveStageKind = message.payload.toolName
      ? trainerStageKindForTool(message.payload.toolName)
      : (message.payload.kind ?? streaming.liveStageKind);
    useCoachStore.setState({
      streaming: {
        ...streaming,
        ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
        liveStageKind,
        ...(message.payload.agentic ? { agentic: true } : {}),
      },
    });
    return true;
  }

  if (message.type === "stream/complete") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const resolvedCompleteMessageId = message.payload.messageId ?? streaming.streamMessageId;
    if (resolvedCompleteMessageId && streaming.completionAppliedMessageId === resolvedCompleteMessageId) {
      return true;
    }
    const language = useSettingsStore.getState().composerLanguage;
    const hadEncodingIssue = Boolean(streaming.hasRejectedVisibleContent);
    const completedContent = finishSafeStreamContent(streaming);
    const rawCompletePayload = message.payload as unknown as Record<string, unknown>;
    const completeTokenUsage = normalizeLatestTokenUsage(
      rawCompletePayload.latestTokenUsage ?? rawCompletePayload.latest_token_usage,
    );
    const completeMemoryUpdates = normalizeTurnMemoryUpdates(
      rawCompletePayload.memoryUpdates ?? rawCompletePayload.memory_updates,
      { defaultKind: "fact", allowGeneratedId: true, sanitizeText: sanitizeVisibleText },
    );
    const completeReasoningDurationMs =
      asNonNegativeInt(rawCompletePayload.reasoningDurationMs ?? rawCompletePayload.reasoning_duration_ms) ??
      streaming.reasoningDurationMs ??
      (streaming.reasoningStartedAt !== undefined ? Math.max(0, Date.now() - streaming.reasoningStartedAt) : undefined);
    const nextStreaming: StreamingState = {
      ...streaming,
      ...completedContent,
      isStreaming: false,
      agentActivity: streaming.agentActivity.map((item) => item.status === "running" ? { ...item, status: "skipped" } : item),
      reasoningDurationMs: completeReasoningDurationMs,
      latestMemoryUpdates: completeMemoryUpdates,
      latestMemoryUpdatesMessageId: completeMemoryUpdates ? resolvedCompleteMessageId : undefined,
      completionAppliedMessageId: resolvedCompleteMessageId,
      completionSummary: visibleCompletionText(message.payload.summary),
      completionNextStep: visibleCompletionText(message.payload.nextStep),
      completionNextStepRequiresConfirmation:
        message.payload.nextStepRequiresConfirmation === true ? true : undefined,
      completionTruncated: message.payload.truncated === true ? true : undefined,
      completionStopReason: visibleCompletionText(message.payload.stopReason),
      toolCount:
        typeof message.payload.toolCount === "number"
          ? message.payload.toolCount
          : streaming.agentActivity.length > 0
            ? streaming.agentActivity.length
            : undefined,
      agentic: message.payload.agentic,
      streamError: hadEncodingIssue ? streamEncodingRecoveryText(language) : streaming.streamError,
      reliabilityPhase: normalizeOperationReliabilityPhase(message.payload.reliabilityPhase) ?? "acked",
      reliabilityOutcome:
        normalizeOperationReliabilityOutcome(message.payload.reliabilityOutcome) ??
        (hadEncodingIssue ? "failure" : "success"),
    };
    const ws = useWorkspaceStore.getState();
    const dockStaySurface = ws.dockStaySendSurface;
    const dockNoticePatch =
      dockStaySurface && nextStreaming.completionStopReason !== "cancelled"
        ? { dockReturnNotice: dockStaySurface, dockStaySendSurface: null }
        : dockStaySurface
          ? { dockStaySendSurface: null }
          : {};
    useCoachStore.setState({ streaming: nextStreaming });
    useWorkspaceStore.setState({
      ...(completeTokenUsage ? { latestTokenUsage: completeTokenUsage } : {}),
      ...dockNoticePatch,
      ...operationBannerState(
        hadEncodingIssue
          ? { tone: "error", message: streamEncodingRecoveryText(language) }
          : deriveTrainerStreamingOperationMessage(language, nextStreaming, {
              completionTokens: message.payload.tokens,
            }),
      ),
    });
    return true;
  }

  if (message.type === "stream/error") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const language = useSettingsStore.getState().composerLanguage;
    const nextStreaming: StreamingState = {
      ...streaming,
      isStreaming: false,
      agentActivity: streaming.agentActivity.map((item) => item.status === "running" ? { ...item, status: "skipped" } : item),
      pendingVisibleContent: undefined,
      streamError: sanitizeErrorSurfaceText(
        sanitizeVisibleText(message.payload.error, unreadableVisibleText(language)),
        language,
      ),
      reliabilityPhase: normalizeOperationReliabilityPhase(message.payload.reliabilityPhase) ?? "acked",
      reliabilityOutcome:
        normalizeOperationReliabilityOutcome(message.payload.reliabilityOutcome) ?? "failure",
    };
    useCoachStore.setState({ streaming: nextStreaming });
    useWorkspaceStore.setState({
      dockStaySendSurface: null,
      ...operationBannerState(
        deriveTrainerStreamingOperationMessage(language, nextStreaming, {
          errorCategory: message.payload.category,
        }),
      ),
    });
    return true;
  }

  if (message.type === "stream/cancelled") {
    if (!isCurrentStreamEvent(streaming, message.payload.messageId)) return true;
    const language = useSettingsStore.getState().composerLanguage;
    const flushedContent = finishSafeStreamContent(streaming);
    const incomingPartial = sanitizeVisibleText(message.payload.partialContent ?? "");
    const preservedContent =
      flushedContent.streamedContent.length >= incomingPartial.length
        ? flushedContent.streamedContent
        : incomingPartial;
    useCoachStore.setState({
      streaming: {
        ...streaming,
        ...flushedContent,
        streamedContent: preservedContent,
        isStreaming: false,
        agentActivity: streaming.agentActivity.map((item) => item.status === "running" ? { ...item, status: "skipped" } : item),
        pendingVisibleContent: undefined,
        streamError: undefined,
        completionStopReason: "cancelled",
        reliabilityPhase: "acked",
        reliabilityOutcome: "failure",
      },
    });
    useWorkspaceStore.setState({
      dockStaySendSurface: null,
      ...operationBannerState({
        tone: "info",
        message: appUiCopy(language, "已取消本轮回复，已保留已生成内容。"),
      }),
    });
    return true;
  }

  if (message.type === "stream/steerRejected") {
    const text = message.payload.text.trim();
    if (text) {
      useCoachStore.setState({ rejectedSteers: [...coach.rejectedSteers, text] });
    }
    return true;
  }

  return false;
}
