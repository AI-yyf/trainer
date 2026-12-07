import {
  appendTurnProcessNote,
  appendTurnReasoningSegment,
  type TurnProcessNote,
  type TurnReasoningSegment,
} from "../../../../shared/src/turnProcessTimeline";
import type { TrainerToolActivity } from "../../../../shared/src/protocol";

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
    if (!prev || seg.text.length >= prev.text.length) {
      const mergedDur =
        seg.durationMs !== undefined && prev?.durationMs !== undefined
          ? Math.max(seg.durationMs, prev.durationMs)
          : (seg.durationMs ?? prev?.durationMs);
      byStep.set(seg.step, {
        ...prev,
        ...seg,
        startedAt: seg.startedAt ?? prev?.startedAt,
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
  const now = Date.now();
  const startedAt = streaming.reasoningStartedAt ?? now;
  const explicitDurationMs = asNonNegativeInt(payload.durationMs ?? payload.duration_ms);
  const resolvedStep = asNonNegativeInt(payload.step) ?? streaming.agentStep ?? 0;
  const nextSegments = appendTurnReasoningSegment(streaming.reasoningSegments, {
    step: resolvedStep,
    delta: rawDelta,
    durationMs: explicitDurationMs,
    now,
  });
  return {
    ...streaming,
    ...(adoptedMessageId ? { streamMessageId: adoptedMessageId } : {}),
    streamedReasoning: (streaming.streamedReasoning ?? "") + rawDelta,
    reasoningStartedAt: startedAt,
    reasoningDurationMs: explicitDurationMs ?? Math.max(0, now - startedAt),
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
