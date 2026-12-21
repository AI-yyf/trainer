import {
  createEmptyTrainerStreamingState,
  deriveTrainerStreamingOperationMessage,
  normalizeTrainerStreamingState,
} from "../../../../shared/src/protocol";
import { mergeAgentActivities } from "./streamingActivityMerge";

export { mergeAgentActivities };
import {
  mergeTurnProcessNotes,
  mergeTurnReasoningSegments,
} from "../app/streamingTimelineReducer";
import {
  resolveOperationMessageSurface,
  type OperationMessageSurface,
} from "../lib/operationMessageGovernance";
import type { ComposerLanguage, ConversationMessage } from "../lib/types";
import { sanitizeVisibleText, splitSafeVisibleStreamText } from "../lib/visibleText";
import type { OperationMessage, StreamingState } from "./types";

export function lastTranscriptAssistant(
  messages: ConversationMessage[],
): ConversationMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === "assistant") return messages[index];
  }
  return undefined;
}

export function freshStreamingState(): StreamingState {
  return {
    ...createEmptyTrainerStreamingState(),
    streamedReasoning: "",
    reasoningStartedAt: undefined,
    reasoningDurationMs: undefined,
    latestMemoryUpdates: undefined,
    latestMemoryUpdatesMessageId: undefined,
  };
}

export function normalizeWorkbenchStreamingState(value: unknown): StreamingState {
  const base = normalizeTrainerStreamingState(value);
  const record =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  const rawReasoning =
    typeof record?.streamedReasoning === "string"
      ? record.streamedReasoning
      : typeof record?.streamed_reasoning === "string"
        ? record.streamed_reasoning
        : "";
  const rawStartedAt = record?.reasoningStartedAt ?? record?.reasoning_started_at;
  const reasoningStartedAt =
    typeof rawStartedAt === "number" && Number.isFinite(rawStartedAt) && rawStartedAt > 0
      ? Math.round(rawStartedAt)
      : base.reasoningStartedAt;
  const rawDuration = record?.reasoningDurationMs ?? record?.reasoning_duration_ms;
  const reasoningDurationMs =
    typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration >= 0
      ? Math.round(rawDuration)
      : undefined;
  return {
    ...base,
    streamedReasoning: rawReasoning,
    reasoningStartedAt,
    reasoningDurationMs,
    latestMemoryUpdates: undefined,
    latestMemoryUpdatesMessageId: undefined,
  };
}

function mergeLiveStreamingStates(
  current: StreamingState,
  incoming: StreamingState,
  retainedMemoryUpdates: Pick<
    StreamingState,
    "latestMemoryUpdates" | "latestMemoryUpdatesMessageId"
  >,
): StreamingState {
  const mergedDuration =
    typeof current.reasoningDurationMs === "number" &&
    typeof incoming.reasoningDurationMs === "number"
      ? Math.max(current.reasoningDurationMs, incoming.reasoningDurationMs)
      : (current.reasoningDurationMs ?? incoming.reasoningDurationMs);
  const mergedStep =
    typeof current.agentStep === "number" && typeof incoming.agentStep === "number"
      ? Math.max(current.agentStep, incoming.agentStep)
      : (current.agentStep ?? incoming.agentStep);
  const mergedStageKind =
    current.liveStageKind &&
    current.liveStageKind !== "starting" &&
    current.liveStageKind !== "prepare" &&
    current.liveStageKind !== "think"
      ? current.liveStageKind
      : (incoming.liveStageKind ?? current.liveStageKind);
  return {
    ...incoming,
    previousAssistantId:
      current.previousAssistantId !== undefined
        ? current.previousAssistantId
        : incoming.previousAssistantId,
    streamedContent:
      current.streamedContent.length >= incoming.streamedContent.length
        ? current.streamedContent
        : incoming.streamedContent,
    streamedReasoning:
      current.streamedReasoning.length >= incoming.streamedReasoning.length
        ? current.streamedReasoning
        : incoming.streamedReasoning,
    reasoningStartedAt: current.reasoningStartedAt ?? incoming.reasoningStartedAt,
    reasoningDurationMs: mergedDuration,
    reasoningSegments: mergeTurnReasoningSegments(current.reasoningSegments, incoming.reasoningSegments),
    processNotes: mergeTurnProcessNotes(current.processNotes, incoming.processNotes),
    agentActivity: mergeAgentActivities(current.agentActivity, incoming.agentActivity),
    agentStep: mergedStep,
    liveStageKind: mergedStageKind,
    pendingVisibleContent: current.pendingVisibleContent,
    hasRejectedVisibleContent: current.hasRejectedVisibleContent,
    completionAppliedMessageId: current.completionAppliedMessageId,
    ...retainedMemoryUpdates,
  };
}

function incomingPatchHasTerminalStreamOutcome(
  prevConversation: ConversationMessage[],
  nextConversation: ConversationMessage[],
  prevStreaming: StreamingState,
  incomingStreaming: StreamingState,
): boolean {
  if (!prevStreaming.streamMessageId || incomingStreaming.streamMessageId !== prevStreaming.streamMessageId) {
    return false;
  }
  const lastPrev = prevConversation[prevConversation.length - 1];
  const lastNext = nextConversation[nextConversation.length - 1];
  const appendedAssistantReply =
    nextConversation.length > prevConversation.length &&
    lastNext?.role === "assistant" &&
    lastNext.id !== lastPrev?.id;
  return Boolean(
    incomingStreaming.completionStopReason ||
      incomingStreaming.streamError ||
      incomingStreaming.completionAppliedMessageId === prevStreaming.streamMessageId ||
      appendedAssistantReply,
  );
}

export function resolvePatchedStreamingState(params: {
  prevStreaming: StreamingState;
  incomingStreaming: StreamingState | undefined;
  prevConversation: ConversationMessage[];
  nextConversation: ConversationMessage[];
  streamScopeChanged: boolean;
  resetOnWorkspaceChange?: boolean;
}): StreamingState {
  const {
    prevStreaming,
    incomingStreaming: hostStreaming,
    prevConversation,
    nextConversation,
    streamScopeChanged,
    resetOnWorkspaceChange = false,
  } = params;
  const incomingStreaming = hostStreaming?.isStreaming
    ? {
        ...hostStreaming,
        previousAssistantId:
          lastTranscriptAssistant(streamScopeChanged ? nextConversation : prevConversation)?.id ?? null,
      }
    : hostStreaming;
  const retainedMemoryUpdates = !streamScopeChanged
    ? {
        latestMemoryUpdates: prevStreaming.latestMemoryUpdates,
        latestMemoryUpdatesMessageId: prevStreaming.latestMemoryUpdatesMessageId,
      }
    : {};

  if (resetOnWorkspaceChange) return freshStreamingState();
  if (!incomingStreaming) return streamScopeChanged ? freshStreamingState() : prevStreaming;
  if (streamScopeChanged) return { ...incomingStreaming, ...retainedMemoryUpdates };

  if (prevStreaming.isStreaming) {
    if (incomingStreaming.isStreaming) {
      if (
        !prevStreaming.streamMessageId ||
        !incomingStreaming.streamMessageId ||
        incomingStreaming.streamMessageId === prevStreaming.streamMessageId
      ) {
        return mergeLiveStreamingStates(prevStreaming, incomingStreaming, retainedMemoryUpdates);
      }
      return { ...incomingStreaming, ...retainedMemoryUpdates };
    }
    if (
      incomingPatchHasTerminalStreamOutcome(
        prevConversation,
        nextConversation,
        prevStreaming,
        incomingStreaming,
      )
    ) {
      return mergeLiveStreamingStates(prevStreaming, incomingStreaming, retainedMemoryUpdates);
    }
    if (prevStreaming.streamMessageId && incomingStreaming.streamMessageId === prevStreaming.streamMessageId) {
      return mergeLiveStreamingStates(
        prevStreaming,
        { ...incomingStreaming, isStreaming: true },
        retainedMemoryUpdates,
      );
    }
    return prevStreaming;
  }

  if (
    prevStreaming.completionAppliedMessageId &&
    incomingStreaming.isStreaming &&
    incomingStreaming.streamMessageId === prevStreaming.completionAppliedMessageId
  ) {
    return prevStreaming;
  }
  if (
    prevStreaming.completionAppliedMessageId &&
    prevStreaming.reliabilityOutcome === "success" &&
    prevStreaming.previousAssistantId !== undefined &&
    !incomingStreaming.isStreaming &&
    !incomingStreaming.streamMessageId
  ) {
    const last = lastTranscriptAssistant(nextConversation);
    if (!last || last.id === prevStreaming.previousAssistantId || !last.body.trim()) {
      return prevStreaming;
    }
  }
  if (
    prevStreaming.streamError &&
    !prevStreaming.isStreaming &&
    !incomingStreaming.isStreaming &&
    !incomingStreaming.streamMessageId &&
    !incomingStreaming.streamError
  ) {
    return { ...prevStreaming, ...retainedMemoryUpdates };
  }

  const preserveCancelledPartial = Boolean(
    prevStreaming.completionStopReason === "cancelled" &&
      prevStreaming.streamedContent &&
      !incomingStreaming.isStreaming &&
      incomingStreaming.completionStopReason === "cancelled" &&
      incomingStreaming.streamMessageId === prevStreaming.streamMessageId &&
      incomingStreaming.streamedContent.length < prevStreaming.streamedContent.length,
  );
  if (preserveCancelledPartial) {
    return {
      ...incomingStreaming,
      streamedContent: prevStreaming.streamedContent,
      streamedReasoning: prevStreaming.streamedReasoning,
      reasoningDurationMs: prevStreaming.reasoningDurationMs,
      ...retainedMemoryUpdates,
    };
  }
  if (prevStreaming.streamMessageId && incomingStreaming.streamMessageId === prevStreaming.streamMessageId) {
    return mergeLiveStreamingStates(prevStreaming, incomingStreaming, retainedMemoryUpdates);
  }
  return { ...incomingStreaming, ...retainedMemoryUpdates };
}

export function sameOperationMessage(left?: OperationMessage, right?: OperationMessage): boolean {
  if (!left || !right) return left === right;
  return left.tone === right.tone && left.message === right.message;
}

export function operationBannerState(
  operationMessage: OperationMessage | undefined,
  surface?: OperationMessageSurface,
): { operationMessage: OperationMessage | undefined; operationMessageSurface: OperationMessageSurface } {
  return {
    operationMessage,
    operationMessageSurface: resolveOperationMessageSurface(operationMessage, surface),
  };
}

export function deriveRecoveredStreamingOperationMessage(
  language: ComposerLanguage,
  nextStreaming: StreamingState,
): OperationMessage | undefined {
  return deriveTrainerStreamingOperationMessage(language, nextStreaming);
}

export function adoptRecoveredStreamingOperationMessage(
  language: ComposerLanguage,
  nextStreaming: StreamingState,
  currentOperationMessage?: OperationMessage,
  currentStreaming?: StreamingState,
): OperationMessage | undefined {
  const nextRecovered = deriveRecoveredStreamingOperationMessage(language, nextStreaming);
  if (!currentOperationMessage) return nextRecovered;
  const currentRecovered = deriveRecoveredStreamingOperationMessage(
    language,
    currentStreaming ?? freshStreamingState(),
  );
  return sameOperationMessage(currentOperationMessage, currentRecovered)
    ? nextRecovered
    : currentOperationMessage;
}

export function unreadableVisibleText(language: ComposerLanguage): string {
  return language === "zh-CN"
    ? "\u8fd9\u6bb5\u5185\u5bb9\u6ca1\u6709\u663e\u793a\u6e05\u695a\u3002"
    : "This content could not be shown clearly.";
}

export function streamEncodingRecoveryText(language: ComposerLanguage): string {
  return language === "zh-CN"
    ? "这次回复有一部分显示异常，请重新发送这条消息。"
    : "Part of this reply could not be shown clearly. Please retry this message.";
}

export function appendSafeStreamContent(
  streaming: StreamingState,
  chunk: string,
): Pick<StreamingState, "streamedContent" | "pendingVisibleContent" | "hasRejectedVisibleContent"> {
  if (streaming.hasRejectedVisibleContent) {
    return {
      streamedContent: streaming.streamedContent,
      pendingVisibleContent: undefined,
      hasRejectedVisibleContent: true,
    };
  }
  const split = splitSafeVisibleStreamText(streaming.pendingVisibleContent ?? "", chunk);
  return {
    streamedContent: streaming.streamedContent + split.visible,
    pendingVisibleContent: split.pending || undefined,
    hasRejectedVisibleContent: split.rejected || undefined,
  };
}

export function finishSafeStreamContent(
  streaming: StreamingState,
): Pick<StreamingState, "streamedContent" | "pendingVisibleContent" | "hasRejectedVisibleContent"> {
  return {
    streamedContent:
      streaming.streamedContent + sanitizeVisibleText(streaming.pendingVisibleContent ?? ""),
    pendingVisibleContent: undefined,
    hasRejectedVisibleContent: undefined,
  };
}

export function visibleCompletionText(value: unknown): string | undefined {
  const normalized = sanitizeVisibleText(value).trim();
  return normalized || undefined;
}
