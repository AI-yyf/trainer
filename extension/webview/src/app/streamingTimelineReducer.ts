import {
  appendTurnProcessNote,
  appendTurnReasoningSegment,
  type TurnProcessNote,
  type TurnReasoningSegment,
} from "../../../../shared/src/turnProcessTimeline";
import type { TrainerMessagePart, TrainerToolActivity } from "../../../../shared/src/protocol";

export interface TimelineStreamingSlice {
  streamedContent: string;
  pendingVisibleContent?: string;
  streamedReasoning: string;
  reasoningStartedAt?: number;
  reasoningDurationMs?: number;
  reasoningSegments?: TurnReasoningSegment[];
  processNotes?: TurnProcessNote[];
  agentStep?: number;
  liveStageKind?:
    | "starting"
    | "prepare"
    | "think"
    | "reason"
    | "retrieve"
    | "download"
    | "organize"
    | "cards"
    | "finalize";
  streamMessageId?: string;
  agentActivity: TrainerToolActivity[];
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

export function settleRunningToolActivities(
  activities: readonly TrainerToolActivity[],
  outcome: "succeeded" | "skipped" | "failed" = "skipped",
): TrainerToolActivity[] {
  let changed = false;
  const settled = activities.map((item) => {
    if (item.status !== "running") {
      return item;
    }
    changed = true;
    return { ...item, status: outcome };
  });
  return changed ? settled : [...activities];
}

export function mergeTurnReasoningSegments(
  current: TurnReasoningSegment[] | undefined,
  incoming: TurnReasoningSegment[] | undefined,
): TurnReasoningSegment[] | undefined {
  const byStep = new Map<number, TurnReasoningSegment>();
  for (const seg of incoming ?? []) {
    byStep.set(seg.step, { ...seg });
  }
  for (const seg of current ?? []) {
    const prev = byStep.get(seg.step);
    const mergedDur =
      seg.durationMs !== undefined && prev?.durationMs !== undefined
        ? Math.max(seg.durationMs, prev.durationMs)
        : (seg.durationMs ?? prev?.durationMs);
    const mergedStartedAt = seg.startedAt ?? prev?.startedAt;
    if (!prev || seg.text.length >= prev.text.length) {
      byStep.set(seg.step, {
        ...prev,
        ...seg,
        ...(mergedStartedAt !== undefined ? { startedAt: mergedStartedAt } : {}),
        ...(mergedDur !== undefined ? { durationMs: mergedDur } : {}),
      });
    } else {
      byStep.set(seg.step, {
        ...prev,
        ...(mergedStartedAt !== undefined ? { startedAt: mergedStartedAt } : {}),
        ...(mergedDur !== undefined ? { durationMs: mergedDur } : {}),
      });
    }
  }
  const merged = Array.from(byStep.values()).sort((a, b) => a.step - b.step);
  return merged.length > 0 ? merged : undefined;
}

export function mergeTurnProcessNotes(
  current: TurnProcessNote[] | undefined,
  incoming: TurnProcessNote[] | undefined,
): TurnProcessNote[] | undefined {
  const byStep = new Map<number, TurnProcessNote>();
  for (const note of incoming ?? []) {
    byStep.set(note.step, { ...note });
  }
  for (const note of current ?? []) {
    const prev = byStep.get(note.step);
    if (!prev || note.text.length >= prev.text.length) {
      byStep.set(note.step, { ...note });
    }
  }
  const merged = Array.from(byStep.values()).sort((a, b) => a.step - b.step);
  return merged.length > 0 ? merged : undefined;
}

export function applyStreamReasoningToSlice<T extends TimelineStreamingSlice>(
  streaming: T,
  payload: Record<string, unknown>,
  adoptedMessageId: string | undefined,
  now = Date.now(),
): T | undefined {
  if (payload.reset === true) {
    return {
      ...streaming,
      ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
      streamedReasoning: "",
      reasoningStartedAt: undefined,
      reasoningDurationMs: undefined,
      reasoningSegments: undefined,
      processNotes: undefined,
      liveStageKind: "think",
    };
  }
  const rawDelta =
    typeof payload.delta === "string"
      ? payload.delta
      : typeof payload.chunk === "string"
        ? payload.chunk
        : typeof payload.text === "string"
          ? payload.text
          : "";
  if (!rawDelta) {
    return undefined;
  }
  const startedAt = streaming.reasoningStartedAt ?? now;
  const explicitDurationMs = asNonNegativeInt(payload.durationMs ?? payload.duration_ms);
  const resolvedStep = asNonNegativeInt(payload.step) ?? streaming.agentStep ?? 0;
  const nextSegments = appendTurnReasoningSegment(streaming.reasoningSegments, {
    step: resolvedStep,
    delta: rawDelta,
    durationMs: explicitDurationMs,
    now,
  });
  const summedSegmentMs =
    nextSegments.length > 1
      ? nextSegments.reduce((acc, seg) => {
          if (seg.durationMs !== undefined) return acc + seg.durationMs;
          if (seg.step === resolvedStep && seg.startedAt !== undefined) {
            return acc + Math.max(0, now - seg.startedAt);
          }
          return acc;
        }, 0)
      : undefined;
  return {
    ...streaming,
    ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
    streamedReasoning: (streaming.streamedReasoning ?? "") + rawDelta,
    reasoningStartedAt: startedAt,
    reasoningDurationMs: explicitDurationMs ?? summedSegmentMs ?? Math.max(0, now - startedAt),
    reasoningSegments: nextSegments,
    agentStep: Math.max(streaming.agentStep ?? 0, resolvedStep),
    liveStageKind: "reason",
  };
}

export function applyStreamProcessNoteToSlice<T extends TimelineStreamingSlice>(
  streaming: T,
  payload: Record<string, unknown>,
  adoptedMessageId: string | undefined,
): T | undefined {
  const rawText = typeof payload.text === "string" ? payload.text : "";
  if (!rawText.trim()) {
    return undefined;
  }
  const resolvedStep = asNonNegativeInt(payload.step) ?? streaming.agentStep ?? 0;
  const promoted = payload.promotedFromText === true || payload.promoted_from_text === true;
  const nextNotes = appendTurnProcessNote(streaming.processNotes, {
    step: resolvedStep,
    text: rawText,
  });
  return {
    ...streaming,
    ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
    ...(promoted ? { streamedContent: "", pendingVisibleContent: undefined } : {}),
    processNotes: nextNotes,
    agentStep: Math.max(streaming.agentStep ?? 0, resolvedStep),
  };
}

/**
 * Converts a live streaming slice into persisted TrainerMessagePart entries so
 * streaming-to-settled handoff bubbles (and cancelled partial bubbles) keep
 * their TurnProcessTimeline and tool-created cards intact with zero flicker.
 */
export function buildSettledStreamingParts(input: {
  reasoningSegments?: TurnReasoningSegment[];
  streamedReasoning?: string;
  reasoningDurationMs?: number;
  processNotes?: TurnProcessNote[];
  agentActivity?: TrainerToolActivity[];
  cancelled?: boolean;
}): TrainerMessagePart[] {
  const parts: TrainerMessagePart[] = [];
  const segments = (input.reasoningSegments ?? []).filter((seg) => seg.text.trim());
  const rawReasoning = (input.streamedReasoning ?? "").trim();
  if (segments.length > 0 || rawReasoning) {
    parts.push({
      type: "reasoning",
      ...(rawReasoning ? { text: rawReasoning } : {}),
      ...(segments.length > 0 ? { segments } : {}),
      ...(input.reasoningDurationMs !== undefined ? { durationMs: input.reasoningDurationMs } : {}),
    });
  }
  for (const note of input.processNotes ?? []) {
    if (note.text.trim()) {
      parts.push({ type: "process_note", step: note.step, text: note.text.trim() });
    }
  }
  const settledActivities = settleRunningToolActivities(
    input.agentActivity ?? [],
    input.cancelled ? "skipped" : "succeeded",
  );
  for (const activity of settledActivities) {
    if (activity.name === "coach_finalize") continue;
    const partStatus =
      activity.status === "failed"
        ? "failed"
        : activity.status === "skipped"
          ? "cancelled"
          : "completed";
    parts.push({
      type: "tool_call",
      id: activity.id,
      name: activity.name,
      status: partStatus,
      args: activity.args ?? {},
      ...(activity.step !== undefined ? { step: activity.step } : {}),
    });
    if (activity.result !== undefined) {
      parts.push({
        type: "tool_result",
        callId: activity.id,
        name: activity.name,
        status: partStatus,
        result: activity.result,
        ...(activity.step !== undefined ? { step: activity.step } : {}),
        ...(activity.durationMs !== undefined ? { durationMs: activity.durationMs } : {}),
      });
    }
  }
  return parts;
}
