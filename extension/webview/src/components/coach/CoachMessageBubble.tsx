import { memo,useCallback,useEffect,useId,useRef,useState,type ReactNode } from "react";
import { resolveCopy } from "../../lib/i18n/copy";
import { resolveMenuKey } from "../../lib/menuKeys";
import { viewLabels } from "../../lib/viewLabels";

import { TrainerIconBase } from "../icons/TrainerIconBase";

// Premium action glyphs: 24-grid geometry rendered on the unified
// TrainerIconBase grammar (1.4 currentColor stroke) at optical 15px.
function ActionGlyph({ glyphs }: { glyphs: ReactNode }) {
  return (
    <TrainerIconBase viewBox="0 0 24 24" size={16}>
      {glyphs}
    </TrainerIconBase>
  );
}

/** The rows a menu can move focus to: its menuitems that are not disabled. */
function menuItemButtons(root: HTMLElement | null): HTMLButtonElement[] {
  if (!root) {
    return [];
  }
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
}

const GLYPH_COPY = (
  <>
    <rect x="9" y="9" width="12" height="12" rx="2.2" />
    <path d="M5 15c-1.1 0-2-.9-2-2V5c0-1.1.9-2 2-2h8c1.1 0 2 .9 2 2" />
  </>
);
const GLYPH_SHARE = (
  <>
    <path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
    <path d="m16 6-4-4-4 4" />
    <path d="M12 2v13" />
  </>
);
const GLYPH_LIBRARY = (
  <path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" />
);
const GLYPH_CARD = (
  <>
    <rect x="8" y="2" width="8" height="4" rx="1" />
    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
    <path d="m9 14 2 2 4-4" />
  </>
);
const GLYPH_BRIEF = (
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M9 13h6M9 17h4" />
  </>
);
const GLYPH_FLASH = (
  <>
    <rect x="3" y="4" width="18" height="16" rx="2.4" />
    <path d="M13 8.5 9.5 13H12l-1 3 3.5-4.5H12z" />
  </>
);
const GLYPH_RETRY = (
  <>
    <path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" />
    <path d="M21 3v5h-5" />
  </>
);
const GLYPH_NEXT = <path d="M5 12h14" />;
const GLYPH_BRANCH = (
  <>
    <path d="M7 4v16" />
    <path d="M7 9c4 0 5 5 9 5h3" />
    <path d="M16 11l3 3-3 3" />
  </>
);
const GLYPH_EDIT = (
  <>
    <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z" />
    <path d="M13.5 7.5l3 3" />
  </>
);
const GLYPH_TARGET = (
  <>
    <circle cx="12" cy="12" r="7" />
    <circle cx="12" cy="12" r="3" />
  </>
);
const GLYPH_EXPORT_MD = (
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M12 11v6" />
    <path d="m9.5 14.5 2.5 2.5 2.5-2.5" />
  </>
);
const GLYPH_EXPORT_PDF = (
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M9 15h6" />
    <path d="M9 12h3" />
  </>
);
const GLYPH_MORE = (
  <>
    <circle cx="5" cy="12" r="1.5" />
    <circle cx="12" cy="12" r="1.5" />
    <circle cx="19" cy="12" r="1.5" />
  </>
);

import { trainerCommands } from "../../../../../shared/src/commands";
import { sanitizeErrorSurfaceText } from "../../../../../shared/src/errorSurfaceSanitizer";
import {
  deriveTrainerToolActivity,
  findCoachVisibleStatusPart,
} from "../../../../../shared/src/protocol";
import { resolveToolActivityLabel } from "../../lib/i18n/segments/agentActivityStripCopy";
import { artifactBlockCopy } from "../../lib/i18n/segments/coachArtifactBlockCopy";
import {
  COACH_MESSAGE_ACTION_LABELS,
  INLINE_EDIT_COPY,
  MEMORY_UPDATE_COPY,
  MESSAGE_TOOL_LABELS,
  USER_MESSAGE_ACTIONS_LABEL,
  coachMessageBubbleCopy,
  MORE_ACTIONS_TEXT,
  OPEN_RESEARCH_PREPARATION_TEXT,
  RESEARCH_PREPARATION_TEXT,
} from "../../lib/i18n/segments/coachMessageBubbleCopy";
import {
  nextStepRequiresConfirmationFromArtifacts,
  resolveNextStepConfirmationOwner,
  statusNextStepPartIndex,
} from "../../lib/nextStepConfirmation";
import { useOpenFileReference } from "./MessageRichContent";
import { describeFileReference, fileReferenceTitle, formatTrailDuration, type FileReference } from "../../../../../shared/src/fileReference";
import { branchCopy } from "../../lib/i18n/segments/branchCopy";
import { currentTrainerStage } from "../../lib/trainerStage";
import type { ComposerLanguage,ConversationMessage,ResourceRecord } from "../../lib/types";
import { useShallow } from "zustand/react/shallow";
import {
  useWorkbenchState,
  type WorkbenchTurnMemoryUpdate,
} from "../../app/useWorkbenchState";
import { postMessage } from "../../lib/vscode";
import { AgentActivityStrip, ToolTimelineStatusGlyph } from "./AgentActivityStripSmart";
import { CoachArtifactBlock,type CoachArtifactBlockData } from "./CoachArtifactBlock";
import { CoachMessageParts } from "./CoachMessageParts";
import { CoachThinkingBlock } from "./CoachThinkingBlock";
import {
  resolveCoachToolResultCopy,
  summarizeSafeCoachToolResult,
} from "./coachToolResultCopy";
import { CoachWorkingIndicator } from "./CoachWorkingIndicator";
import { MessageImageGallery,MessageRichContent } from "./MessageRichContent";

export type CoachMessageAction =
  | "copy"
  | "share"
  | "export-markdown"
  | "export-pdf"
  | "save-resource"
  | "save-research-brief"
  | "open-research-brief"
  | "training-card"
  | "flash-card"
  | "set-goal"
  | "retry";

interface CoachMessageBubbleProps {
  message: ConversationMessage;
  className?: string;
  userLabel?: string;
  assistantLabel?: string;
  systemLabel?: string;
  roleLabel?: string;
  openArtifactLabel?: string;
  language?: ComposerLanguage;
  streaming?: boolean;
  /** Read in-flight chunk content & tool activity inside the streaming bubble slot (O(1) per chunk). */
  liveStreamFromStore?: boolean;
  /** Only the latest assistant reply offers regenerate. */
  isLatestAssistant?: boolean;
  /** Optional trailing node (e.g. streaming dots) rendered inside the body. */
  children?: ReactNode;
  /** Live run meta rendered inside the container head when active. */
  headNote?: ReactNode;
  onArtifactOpen?: (artifact: CoachArtifactBlockData, message: ConversationMessage) => void;
  /** Quick actions under an assistant reply: share / save to library / create a training card. */
  onMessageAction?: (action: CoachMessageAction, message: ConversationMessage) => void;
  /** In-flight action key, formatted `${message.id}:${action}`; matching buttons disable. */
  pendingMessageAction?: string | null;
  /** Grounding downgrade for this turn (DESIGN.md §2.5). */
  nextStepRequiresConfirmation?: boolean;
  /** Current library records for live citation invalidation and trail opening. */
  resources?: ResourceRecord[];
  /** Ask a side question from this point: the next send goes on a branch of the conversation. */
  onBranch?: (message: ConversationMessage) => void;
  /** Put a sent message back into the composer to be adjusted and asked again. */
  onEdit?: (message: ConversationMessage) => void;
  /** Submit an inline edit directly from the user message bubble. */
  onEditSubmit?: (message: ConversationMessage, nextBody: string) => void;
  /** The branch opened from this message, if any: the way into it. */
  branchChildSessionId?: string;
  onOpenBranch?: (sessionId: string) => void;
  /** Quiet inline memory updates captured on this turn (dismissible, undoable). */
  memoryUpdates?: WorkbenchTurnMemoryUpdate[];
  onOpenMemorySettings?: () => void;
  onUndoMemoryUpdate?: (id: string) => void;
}

const ROLE_FALLBACK_COPY: Record<ComposerLanguage, { you: string; system: string }> = {
  "zh-CN": { you: "你", system: "系统" },
  "en-US": { you: "You", system: "System" },
  "es-ES": { you: "Tú", system: "Sistema" },
  "fr-FR": { you: "Vous", system: "Système" },
  "de-DE": { you: "Du", system: "System" },
  "ja-JP": { you: "あなた", system: "システム" },
  "ko-KR": { you: "나", system: "시스템" },
  "pt-BR": { you: "Você", system: "Sistema" },
};

function fallbackRoleLabel(message: ConversationMessage, language: ComposerLanguage): string {
  const labels = ROLE_FALLBACK_COPY[language] ?? ROLE_FALLBACK_COPY["en-US"];
  if (message.role === "user") {
    return labels.you;
  }
  if (message.role === "system") {
    return labels.system;
  }
  return "Trainer";
}

function supportDetailLines(
  message: ConversationMessage,
  language: ComposerLanguage,
  resources?: ResourceRecord[],
): string[] {
  if (message.role === "user") {
    const lines = (message.attachments ?? []).map((attachment) =>
      coachMessageBubbleCopy(language, "{label}：{value}")
        .replace("{label}", attachment.label)
        .replace("{value}", attachment.value),
    );
    const sourceNote = message.sourceNote?.trim();
    if (sourceNote) {
      lines.push(sourceNote);
    }
    const resourceIds = message.sourceResourceIds ?? [];
    if (resourceIds.length > 0) {
      const titles = resourceIds.map((id) =>
        resources?.find((resource) => resource.id === id)?.title?.trim() || id,
      );
      lines.push(`${viewLabels[language].resources}: ${titles.join(", ")}`);
    }
    return [...new Set(lines.filter(Boolean))];
  }
  const lines: string[] = [];
  const seen = new Set<string>();
  const push = (value: string | undefined) => {
    const normalized = value?.trim();
    if (!normalized || seen.has(normalized)) {
      return;
    }
    seen.add(normalized);
    lines.push(normalized);
  };

  if (message.support?.lines?.length) {
    for (const line of message.support.lines) {
      push(line);
    }
  }

  if (!message.support?.lines?.length && message.attachments?.length) {
    for (const attachment of message.attachments) {
      push(
        coachMessageBubbleCopy(language, "{label}：{value}")
          .replace("{label}", attachment.label)
          .replace("{value}", attachment.value),
      );
    }
  }

  if (message.contextNote && !message.support?.preview) {
    push(message.contextNote);
  }

  return lines;
}

function compactTimestamp(value: string, language: ComposerLanguage): string {
  const text = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return text;
  const date = new Date(text);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    : text;
}

const HIDDEN_ASSISTANT_PART_TYPES = new Set([
  "coach_visible_status",
  "tool_call",
  "tool_result",
  "training_card",
  "citation",
]);

function extractPersistedReasoning(
  parts: ConversationMessage["parts"],
): { text: string; durationMs?: number } | undefined {
  if (!Array.isArray(parts) || parts.length === 0) {
    return undefined;
  }
  const chunks: string[] = [];
  let totalDuration = 0;
  let hasDuration = false;
  for (const part of parts) {
    if (part.type !== "reasoning") {
      continue;
    }
    const raw = part as unknown as Record<string, unknown>;
    const text = (
      (typeof raw.text === "string" && raw.text.trim()) ||
      (typeof part.detail === "string" && part.detail.trim()) ||
      (typeof part.summary === "string" && part.summary.trim()) ||
      ""
    );
    if (text) {
      chunks.push(text);
    }
    const rawDuration = raw.durationMs ?? raw.duration_ms;
    if (typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration >= 0) {
      totalDuration += rawDuration;
      hasDuration = true;
    }
  }
  if (chunks.length === 0) {
    return undefined;
  }
  return {
    text: chunks.join("\n\n"),
    ...(hasDuration ? { durationMs: totalDuration } : {}),
  };
}

function avatarGlyph(message: ConversationMessage): string {
  if (message.role === "user") {
    return "我";
  }
  if (message.role === "system") {
    return "S";
  }
  return "教";
}

function shouldShowAvatar(message: ConversationMessage): boolean {
  return message.role === "system";
}

const FILE_READ_TOOLS = new Set(["project_read"]);

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;
}

/** The project file a trail row read, as something the learner can open where it was read. */
function activityFileReference(activity: { name: string; args?: Record<string, unknown> }): FileReference | undefined {
  if (!FILE_READ_TOOLS.has(activity.name)) {
    return undefined;
  }
  const path = typeof activity.args?.path === "string" ? activity.args.path.trim() : "";
  if (!path) {
    return undefined;
  }
  const line = positiveInt(activity.args?.start_line ?? activity.args?.startLine);
  const endLine = positiveInt(activity.args?.end_line ?? activity.args?.endLine);
  return {
    path,
    ...(line !== undefined ? { line } : {}),
    ...(line !== undefined && endLine !== undefined && endLine >= line ? { endLine } : {}),
  };
}

function activityResourceId(
  activity: { name?: string; args?: Record<string, unknown> },
  resources?: ResourceRecord[],
): string | undefined {
  const raw = activity.args?.resource_id ?? activity.args?.resourceId;
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim();
  }
  if (activity.name === "library_read" && resources?.length) {
    const candidatePath =
      typeof activity.args?.sandbox_path === "string"
        ? activity.args.sandbox_path.trim()
        : typeof activity.args?.path === "string"
          ? activity.args.path.trim()
          : "";
    if (candidatePath) {
      const normalized = candidatePath.replace(/\\/g, "/").toLowerCase();
      const baseName = normalized.split("/").pop() ?? "";
      const matched = resources.find((resource) => {
        const sandbox = (resource.sandboxPath ?? "").replace(/\\/g, "/").toLowerCase();
        const canonical = (resource.canonicalMarkdownPath ?? "").replace(/\\/g, "/").toLowerCase();
        return (
          resource.id === candidatePath ||
          (sandbox && (sandbox === normalized || sandbox.endsWith(`/${normalized}`) || (baseName && sandbox.endsWith(`/${baseName}`)))) ||
          (canonical && (canonical === normalized || canonical.endsWith(`/${normalized}`) || (baseName && canonical.endsWith(`/${baseName}`))))
        );
      });
      if (matched?.id) {
        return matched.id;
      }
    }
  }
  return undefined;
}

function activityLibraryFileReference(activity: { name: string; args?: Record<string, unknown> }): FileReference | undefined {
  if (activity.name !== "library_read") {
    return undefined;
  }
  const rawPath =
    typeof activity.args?.sandbox_path === "string" && activity.args.sandbox_path.trim()
      ? activity.args.sandbox_path.trim()
      : typeof activity.args?.path === "string" && activity.args.path.trim()
        ? activity.args.path.trim()
        : "";
  if (!rawPath) {
    return undefined;
  }
  const line = positiveInt(activity.args?.start_line ?? activity.args?.startLine);
  const endLine = positiveInt(activity.args?.end_line ?? activity.args?.endLine);
  return {
    path: rawPath,
    ...(line !== undefined ? { line } : {}),
    ...(line !== undefined && endLine !== undefined && endLine >= line ? { endLine } : {}),
  };
}

function activityUrl(activity: { args?: Record<string, unknown> }): string | undefined {
  const raw = activity.args?.url;
  return typeof raw === "string" && /^https?:\/\//i.test(raw.trim()) ? raw.trim() : undefined;
}

/** Quiet one-line summary for the post-run tool trail. */
function toolTrailSummary(
  activities: Array<{ name: string; status: string; args?: Record<string, unknown> }>,
  language: ComposerLanguage,
  durationMs?: number,
): string {
  const failed = activities.filter(
    (activity) => activity.status === "failed" || activity.status === "running",
  ).length;
  const filesRead = new Set(
    activities.map((activity) => activityFileReference(activity)?.path).filter(Boolean),
  ).size;
  const fileReads = activities.filter((activity) => activityFileReference(activity)).length;
  const others = activities.length - fileReads;
  let base = filesRead > 0
    ? coachMessageBubbleCopy(language, "已查阅 {n} 个文件")
      .replace("{n}", String(filesRead))
      .replace("{s}", filesRead === 1 ? "" : "s")
    : coachMessageBubbleCopy(language, "已核对 {n} 项上下文")
      .replace("{n}", String(activities.length))
      .replace("{s}", activities.length === 1 ? "" : "s");
  if (filesRead > 0 && others > 0) {
    base += coachMessageBubbleCopy(language, "，另核对 {k} 项上下文")
      .replace("{k}", String(others))
      .replace("{s}", others === 1 ? "" : "s");
  }
  if (failed > 0) {
    base +=
      coachMessageBubbleCopy(language, "，其中 {f} 步需要重试")
        .replace("{f}", String(failed))
        .replace("{s}", failed === 1 ? "s" : "");
  }
  if (durationMs !== undefined && durationMs >= 500) {
    base += ` · ${formatTrailDuration(durationMs)}`;
  }
  return base;
}

function humanizeToolName(name: string): string {
  const normalized = name.replace(/_/g, " ").trim();
  return normalized.length > 0 ? normalized : name;
}

function toolTrailLabel(
  activity: { name: string; args?: Record<string, unknown>; result?: unknown },
  language: ComposerLanguage,
): string {
  return (
    resolveToolActivityLabel(activity.name, language, activity.args, activity.result) ??
    humanizeToolName(activity.name)
  );
}

function toolTrailTarget(activity: { args?: Record<string, unknown> }): string {
  const args = activity.args;
  if (!args || typeof args !== "object") {
    return "";
  }
  const candidate =
    args.path ??
    args.sandbox_path ??
    args.new_path ??
    args.folder_path ??
    args.directory ??
    args.query ??
    args.pattern ??
    args.url ??
    args.symbol ??
    args.name ??
    args.skill_id ??
    args.skill_name ??
    args.module ??
    args.topic ??
    args.focus_area ??
    args.title ??
    args.folder ??
    args.natural_language_goal ??
    args.goal ??
    args.command;
  if (typeof candidate === "string") {
    let cleaned = candidate.replace(/\s+/g, " ").trim();
    if (/^https?:\/\//i.test(cleaned)) {
      try {
        const parsed = new URL(cleaned);
        const pathPart = parsed.pathname === "/" ? "" : parsed.pathname;
        cleaned = `${parsed.hostname}${pathPart}`.replace(/\/+$/, "");
      } catch {
        // Keep raw trimmed string if URL parsing fails
      }
    }
    return cleaned.length > 48 ? `${cleaned.slice(0, 47)}…` : cleaned;
  }
  if (Array.isArray(args.paths) && args.paths.length > 0) {
    return `${String(args.paths[0]).trim()} (+${args.paths.length - 1})`;
  }
  return "";
}

function toolTrailHint(
  activity: { status: string; result?: unknown },
  language: ComposerLanguage,
): string {
  const copy = resolveCoachToolResultCopy(language);
  if (activity.status === "skipped") {
    return copy.notRun;
  }
  if (activity.status === "failed") {
    return copy.needsRetry;
  }
  if (activity.status === "running") {
    return copy.needsRetry;
  }
  return summarizeSafeCoachToolResult(activity.result, language) ?? copy.completed;
}

function isLiveReasoningActive(params: {
  liveStageKind?: string;
  hasStreamedBody: boolean;
  agentActivity: { status: string }[];
}): boolean {
  const hasRunningTool = params.agentActivity.some((activity) => activity.status === "running");
  if (hasRunningTool) {
    return false;
  }
  return (
    params.liveStageKind === "reason" ||
    (!params.hasStreamedBody && params.agentActivity.length === 0)
  );
}

const LiveStreamingHeadNote = memo(function LiveStreamingHeadNote({
  language,
  resources,
}: {
  language: ComposerLanguage;
  resources?: ResourceRecord[];
}) {
  const {
    agentActivity,
    agentStep,
    streamedReasoning,
    reasoningStartedAt,
    reasoningDurationMs,
    liveStageKind,
    hasStreamedBody,
  } = useWorkbenchState(
    useShallow((state) => ({
      agentActivity: state.streaming.agentActivity,
      agentStep: state.streaming.agentStep,
      streamedReasoning: state.streaming.streamedReasoning,
      reasoningStartedAt: state.streaming.reasoningStartedAt,
      reasoningDurationMs: state.streaming.reasoningDurationMs,
      liveStageKind: state.streaming.liveStageKind,
      hasStreamedBody: state.streaming.streamedContent.trim().length > 0,
    })),
  );
  const hasReasoning = streamedReasoning.trim().length > 0;
  const hasTools = agentActivity.length > 0;
  if (!hasReasoning && !hasTools) {
    return null;
  }
  const activelyReasoning = isLiveReasoningActive({
    liveStageKind,
    hasStreamedBody,
    agentActivity,
  });
  return (
    <div className="message-bubble__assistant-rail message-bubble__assistant-rail--stacked">
      {hasReasoning ? (
        <CoachThinkingBlock
          text={streamedReasoning}
          language={language}
          liveThinking={activelyReasoning}
          startedAt={reasoningStartedAt}
          durationMs={reasoningDurationMs}
        />
      ) : null}
      {hasTools ? (
        <AgentActivityStrip
          activities={agentActivity}
          step={agentStep}
          language={language}
          resources={resources}
          replyStarted={hasStreamedBody}
        />
      ) : null}
    </div>
  );
});

const ReplyBody = memo(function ReplyBody({
  live,
  streaming,
  language,
  explicitBody,
  explicitChildren,
  explicitHeadNote,
}: {
  live: boolean;
  streaming: boolean;
  language: ComposerLanguage;
  explicitBody: string;
  explicitChildren?: ReactNode;
  explicitHeadNote?: ReactNode;
}) {
  const liveState = useWorkbenchState((state) => live ? state.streaming : undefined);
  const body = liveState && !explicitBody.trim()
    ? liveState.streamMessageId?.startsWith("training_") ? "" : liveState.streamedContent
    : explicitBody;
  if (body.trim()) {
    return (
      <>
        <MessageRichContent body={body} language={language} streaming={streaming} />
        {live && explicitChildren}
        {live && <span className="coach-cursor" aria-hidden="true" />}
      </>
    );
  }
  if (!liveState) return null;
  const { streamedReasoning, streamMessageId, agentActivity, liveStageKind } = liveState;
  if (explicitChildren) {
    return <>{explicitChildren}</>;
  }
  const hasRunningTool = agentActivity.some((activity) => activity.status === "running");
  if (hasRunningTool) {
    return null;
  }
  const hasReasoning = streamedReasoning.trim().length > 0;
  const activelyReasoning = isLiveReasoningActive({
    liveStageKind,
    hasStreamedBody: false,
    agentActivity,
  });
  if (agentActivity.length > 0) {
    // Tools settled and visible body hasn't arrived yet: keep a sleek stage
    // indicator + shimmer skeleton below the Tool Timeline until tokens arrive.
    return (
      <CoachWorkingIndicator
        language={language}
        className="coach-working--post-tools"
        messageId={streamMessageId ?? undefined}
        stage={currentTrainerStage([], language, liveStageKind ?? "finalize")}
        showSkeleton={!activelyReasoning}
      />
    );
  }
  if (explicitHeadNote || (hasReasoning && activelyReasoning)) {
    return null;
  }
  return (
    <CoachWorkingIndicator
      language={language}
      messageId={streamMessageId ?? undefined}
      stage={currentTrainerStage([], language, liveStageKind)}
      showSkeleton
    />
  );
});

function CoachMessageBubbleImpl({
  message,
  children,
  className,
  userLabel,
  assistantLabel,
  systemLabel,
  roleLabel,
  language = "en-US",
  streaming = false,
  liveStreamFromStore = false,
  isLatestAssistant = false,
  headNote,
  onArtifactOpen,
  onMessageAction,
  pendingMessageAction,
  nextStepRequiresConfirmation = false,
  resources,
  onBranch,
  onEdit,
  onEditSubmit,
  branchChildSessionId,
  onOpenBranch,
  memoryUpdates,
  onOpenMemorySettings,
  onUndoMemoryUpdate,
}: CoachMessageBubbleProps) {
  const openFile = useOpenFileReference();
  const resolvedRoleLabel =
    roleLabel ??
    (message.role === "user" ? userLabel : message.role === "system" ? systemLabel : assistantLabel) ??
    fallbackRoleLabel(message, language);

  const variant = message.role === "user" ? "user" : message.role === "system" ? "system" : "assistant";
  const classes = [
    `message-bubble`,
    `message-bubble--${variant}`,
    "coach-msg-enter",
    streaming ? "coach-msg-streaming" : "",
    isLatestAssistant ? "is-latest-assistant" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  const attachmentCount = message.attachments?.length ?? 0;
  const artifactCount = message.artifacts?.length ?? 0;
  const showAuthor = message.role !== "assistant" && message.author.trim() !== resolvedRoleLabel.trim();
  const timestamp = compactTimestamp(message.timestamp, language);
  const showTimestampInline = !streaming && message.role !== "assistant" && timestamp.length > 0;
  const supportDetails = supportDetailLines(message, language, resources);
  const hasSupportDetails =
    supportDetails.length > 0 || Boolean(message.support?.preview);
  const detailBlocks: ReactNode[] = [];
  const messageHasArtifacts = artifactCount > 0;
  const visibleBody = message.body;
  const hasBody = visibleBody.trim().length > 0;
  const hasImagePreviews = (message.imagePreviews?.length ?? 0) > 0;

  const primaryArtifact = message.artifacts?.find((artifact) => Boolean(artifact.recommendedAction));
  const persistedReasoning =
    message.role === "assistant" && !streaming ? extractPersistedReasoning(message.parts) : undefined;
  const visibleParts =
    message.role === "assistant" && message.parts?.length
      ? message.parts.filter(
          (part) =>
            part.type !== "reasoning" &&
            !HIDDEN_ASSISTANT_PART_TYPES.has(part.type) &&
            !(hasBody && ["training_card", "plan_update", "test_result"].includes(part.type)),
        )
      : message.parts;
  const turnRequiresConfirmation =
    nextStepRequiresConfirmation || nextStepRequiresConfirmationFromArtifacts(message.artifacts);
  const confirmationOwner = resolveNextStepConfirmationOwner({
    requiresConfirmation: turnRequiresConfirmation,
    hasStatusNextStep: statusNextStepPartIndex(visibleParts) >= 0,
    hasArtifactNextStep: Boolean(primaryArtifact),
  });
  const artifactOwnsConfirmation = confirmationOwner === "artifact";
  const [nextActionRevealed, setNextActionRevealed] = useState(false);
  const [trailOpen, setTrailOpen] = useState(false);
  const trailRegionId = useId();
  const moreMenuId = useId();
  const [memoryPillDismissed, setMemoryPillDismissed] = useState(false);
  const [isEditingInline, setIsEditingInline] = useState(false);
  const [editDraft, setEditDraft] = useState(message.body);
  const editTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const editButtonRef = useRef<HTMLButtonElement | null>(null);
  // Leaving the editor unmounts the textarea and the toolbar it lives in, so
  // focus has to be handed back to the control that opened it — otherwise it
  // falls to the document body and a screen reader starts over at the top.
  const closeInlineEdit = useCallback((restoreFocus: boolean) => {
    setIsEditingInline(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => editButtonRef.current?.focus());
    }
  }, []);
  const inlineEditCopy = INLINE_EDIT_COPY[language] ?? INLINE_EDIT_COPY["en-US"];
  useEffect(() => {
    setIsEditingInline(false);
    setEditDraft(message.body);
  }, [message.id, message.body]);
  useEffect(() => {
    if (!isEditingInline) {
      return;
    }
    const textarea = editTextareaRef.current;
    if (textarea) {
      textarea.focus();
      const length = textarea.value.length;
      textarea.setSelectionRange?.(length, length);
    }
  }, [isEditingInline]);
  const memoryUpdatesKey = (memoryUpdates ?? []).map((item) => item.id).join(",");
  useEffect(() => {
    setMemoryPillDismissed(false);
  }, [memoryUpdatesKey]);
  const [moreOpen, setMoreOpen] = useState(false);
  const [morePlacement, setMorePlacement] = useState<"below" | "above">("below");
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const moreTriggerRef = useRef<HTMLButtonElement | null>(null);
  const closeMoreMenu = useCallback((restoreFocus: boolean) => {
    setMoreOpen(false);
    if (restoreFocus) {
      moreTriggerRef.current?.focus();
    }
  }, []);
  useEffect(() => {
    if (!moreOpen) {
      return undefined;
    }
    // Opening a menu moves focus onto its first row: the menu is one tab stop,
    // and the arrow keys walk it from there.
    menuItemButtons(moreMenuRef.current)[0]?.focus();
    const handlePointerDown = (event: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(event.target as Node)) {
        // A click outside is heading somewhere of its own; it keeps the focus.
        setMoreOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeMoreMenu(true);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [closeMoreMenu, moreOpen]);
  const moreLabel = MORE_ACTIONS_TEXT[language] ?? MORE_ACTIONS_TEXT["en-US"];
  const primaryNextAction = primaryArtifact && onArtifactOpen && !streaming && isLatestAssistant ? (
    <CoachArtifactBlock
      artifact={primaryArtifact}
      compact
      slim
      language={language}
      nextStepConfirmation={false}
      onOpen={(artifact) => onArtifactOpen(artifact, message)}
    />
  ) : null;

  if (supportDetails.length > 0 && message.role !== "assistant") {
    detailBlocks.push(
      <div key="support" className="message-support-list message-support-list--compact">
        {supportDetails.map((line) => (
          <p key={line} className="message-support-line">
            {line}
          </p>
        ))}
      </div>,
    );
  }

  const hasSupplementMaterial = message.role !== "assistant" && supportDetails.length > 0;
  const showSystemMeta = message.role === "system";
  const showUserMeta = false;
  const showAssistantMetaLine = message.role === "assistant" && !streaming && timestamp.length > 0;
  const showAssistantRail = message.role === "assistant" && (Boolean(headNote) || showAssistantMetaLine);
  const pendingAssistantAction = pendingMessageAction?.startsWith(`${message.id}:`)
    ? (pendingMessageAction.slice(message.id.length + 1) as CoachMessageAction)
    : null;
  const showAssistantActions =
    message.role === "assistant" &&
    !streaming &&
    Boolean(onMessageAction) &&
    (hasBody || messageHasArtifacts || isLatestAssistant);
  const messageActionLabels = COACH_MESSAGE_ACTION_LABELS[language] ?? COACH_MESSAGE_ACTION_LABELS["en-US"];
  const toolLabels = MESSAGE_TOOL_LABELS[language] ?? MESSAGE_TOOL_LABELS["en-US"];
  const showUserActions = message.role === "user" && !streaming && Boolean(onMessageAction);
  const shouldShowUserContextInline =
    message.role === "user" && !messageHasArtifacts && supportDetails.length === 1 && attachmentCount <= 1;
  const hasParts = (visibleParts?.length ?? 0) > 0;
  const hasRunningActivities =
    message.role === "assistant" &&
    (message.parts ?? []).some(
      (part) =>
        (part.type === "tool_call" || part.type === "tool_result") && part.status === "running",
    );
  const toolTrailActivities =
    message.role === "assistant" && !streaming
      ? deriveTrainerToolActivity(message.parts).filter(
          (activity) => activity.name !== "coach_finalize",
        )
      : [];
  const fallbackStatusSummary =
    message.role === "assistant" && !hasBody && !hasParts && !hasRunningActivities
      ? findCoachVisibleStatusPart(message.parts)?.summary?.trim()
      : undefined;
  const emptyReplyFallback =
    message.role === "assistant" &&
    !streaming &&
    !hasBody &&
    !hasParts &&
    !persistedReasoning &&
    !hasRunningActivities &&
    !fallbackStatusSummary &&
    !children;
  const activeMemoryUpdates =
    !streaming &&
    message.role === "assistant" &&
    !memoryPillDismissed &&
    memoryUpdates &&
    memoryUpdates.length > 0
      ? memoryUpdates
      : undefined;
  const memoryCopy = MEMORY_UPDATE_COPY[language] ?? MEMORY_UPDATE_COPY["en-US"];
  const handleViewMemory = () => {
    if (onOpenMemorySettings) {
      onOpenMemorySettings();
      return;
    }
    const store = useWorkbenchState.getState();
    store.requestSettingsCategory("teaching");
    store.setActiveView("settings");
  };
  const handleUndoMemory = (id: string) => {
    if (onUndoMemoryUpdate) {
      onUndoMemoryUpdate(id);
    } else {
      postMessage({
        type: "command/execute",
        payload: { commandId: trainerCommands.userMemoryDelete, payload: { id } },
      });
    }
    useWorkbenchState.getState().dismissMemoryUpdates(id);
    if ((activeMemoryUpdates?.length ?? 0) <= 1) {
      setMemoryPillDismissed(true);
    }
  };
  const handleDismissMemory = () => {
    setMemoryPillDismissed(true);
    useWorkbenchState.getState().dismissMemoryUpdates();
  };

  return (
    <article
      className={classes}
      data-message-id={message.id}
      data-role={message.role}
      data-has-artifacts={messageHasArtifacts ? "true" : "false"}
      data-has-support={hasSupportDetails ? "true" : "false"}
      title={message.role === "user" && message.timestamp ? message.timestamp : undefined}
    >
      {showSystemMeta || showUserMeta ? (
        <div className="message-bubble__meta coach-meta-nums">
          <div className="message-bubble__identity">
            {shouldShowAvatar(message) ? (
              <span className="message-bubble__avatar" aria-hidden="true">{avatarGlyph(message)}</span>
            ) : null}
            {showSystemMeta ? <span className="message-bubble__role">{resolvedRoleLabel}</span> : null}
            {showAuthor ? <strong>{message.author}</strong> : null}
            {showTimestampInline ? <span className="message-bubble__timestamp">{timestamp}</span> : null}
          </div>
        </div>
      ) : null}

      <div data-template="CoachReply">
        {message.role === "user" ? (
          <>
            <div className={`message-bubble__user-surface${isEditingInline ? " is-editing" : ""}`}>
              {hasImagePreviews ? (
                <MessageImageGallery previews={message.imagePreviews} language={language} />
              ) : null}
              {isEditingInline ? (
                <div className="message-bubble__inline-edit" data-testid="message-inline-editor">
                  <textarea
                    ref={editTextareaRef}
                    className="message-bubble__edit-input"
                    data-testid="message-edit-textarea"
                    aria-label={inlineEditCopy.inputLabel}
                    value={editDraft}
                    rows={Math.max(2, Math.min(8, editDraft.split("\n").length))}
                    onChange={(event) => setEditDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setEditDraft(message.body);
                        closeInlineEdit(true);
                        return;
                      }
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                        event.preventDefault();
                        const nextText = editDraft.trim();
                        if (nextText) {
                          closeInlineEdit(true);
                          onEditSubmit?.(message, nextText);
                        }
                      }
                    }}
                  />
                  <div className="message-bubble__edit-actions">
                    <button
                      type="button"
                      className="message-bubble__edit-btn message-bubble__edit-btn--cancel"
                      data-testid="message-edit-cancel"
                      onClick={() => {
                        setEditDraft(message.body);
                        closeInlineEdit(true);
                      }}
                    >
                      {inlineEditCopy.cancel}
                    </button>
                    <button
                      type="button"
                      className="message-bubble__edit-btn message-bubble__edit-btn--save"
                      data-testid="message-edit-save"
                      disabled={!editDraft.trim()}
                      onClick={() => {
                        const nextText = editDraft.trim();
                        if (!nextText) {
                          return;
                        }
                        closeInlineEdit(true);
                        onEditSubmit?.(message, nextText);
                      }}
                    >
                      {inlineEditCopy.save}
                    </button>
                  </div>
                </div>
              ) : hasBody ? (
                <div className="message-bubble__body">
                  <MessageRichContent body={visibleBody} language={language} streaming={streaming} />
                </div>
              ) : null}
              {hasSupplementMaterial ? (
                shouldShowUserContextInline ? (
                  <p className="message-bubble__context message-bubble__context--user">
                    {supportDetails[0]}
                  </p>
                ) : (
                  <div className="message-bubble__details">
                    <div className="message-bubble__details-body">{detailBlocks}</div>
                  </div>
                )
              ) : null}
            </div>
            {showUserActions && !isEditingInline ? (
              <div className="message-bubble__tools message-bubble__tools--user">
                <div className="message-bubble__quick-tools" role="group" aria-label={USER_MESSAGE_ACTIONS_LABEL[language] ?? USER_MESSAGE_ACTIONS_LABEL["en-US"]}>
                  <button
                    type="button"
                    className="message-bubble__icon-action"
                    data-message-quick-action="copy"
                    data-action-label={messageActionLabels.copy}
                    aria-label={messageActionLabels.copy}
                    onClick={() => onMessageAction?.("copy", message)}
                  >
                    <ActionGlyph glyphs={GLYPH_COPY} />
                  </button>
                  {onEditSubmit || onEdit ? (
                    <button
                      type="button"
                      className="message-bubble__icon-action"
                      data-message-quick-action="edit"
                      data-testid="message-edit-action"
                      ref={editButtonRef}
                      data-action-label={toolLabels.edit}
                      aria-label={toolLabels.edit}
                      onClick={() => {
                        if (onEditSubmit) {
                          setEditDraft(message.body);
                          setIsEditingInline(true);
                        } else {
                          onEdit?.(message);
                        }
                      }}
                    >
                      <ActionGlyph glyphs={GLYPH_EDIT} />
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </>
        ) : (
          <>
            {(
              <div className="message-bubble__body">
        {liveStreamFromStore && streaming && message.role === "assistant" ? (
          headNote ? (
            <div className="message-bubble__assistant-rail message-bubble__assistant-rail--with-activity">
              {headNote}
            </div>
          ) : (
            <LiveStreamingHeadNote language={language} resources={resources} />
          )
        ) : showAssistantRail ? (
          <div
            className={`message-bubble__assistant-rail${headNote ? " message-bubble__assistant-rail--stacked message-bubble__assistant-rail--with-activity" : ""}`}
          >
            {showAssistantMetaLine ? (
              <div className="message-bubble__meta-main">
                <span className="message-bubble__assistant-label">{resolvedRoleLabel}</span>
                <span className="message-bubble__assistant-time">{timestamp}</span>
              </div>
            ) : null}
            {headNote}
          </div>
        ) : null}
        {persistedReasoning ? (
          <CoachThinkingBlock
            text={persistedReasoning.text}
            durationMs={persistedReasoning.durationMs}
            language={language}
          />
        ) : null}
        {hasRunningActivities && !children && !liveStreamFromStore ? (
          <CoachWorkingIndicator language={language} messageId={message.id} stage={currentTrainerStage(toolTrailActivities, language)} />
        ) : null}
        {!streaming && toolTrailActivities.length > 0 ? (
          <div className={`coach-work-trail${trailOpen ? " is-open" : ""}`} data-open={trailOpen ? "true" : "false"}>
            <button
              type="button"
              className="coach-work-trail__summary"
              data-testid="coach-work-trail-summary"
              aria-expanded={trailOpen}
              aria-controls={trailRegionId}
              onClick={() => setTrailOpen((open) => !open)}
            >
              <span>{toolTrailSummary(toolTrailActivities, language, message.durationMs)}</span>
              <svg
                className="coach-work-trail__chevron"
                viewBox="0 0 12 12"
                width="11"
                height="11"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M4.5 2.75 7.75 6 4.5 9.25" />
              </svg>
            </button>
            <div className="coach-work-trail__collapse" id={trailRegionId} aria-hidden={!trailOpen}>
              <div className="coach-work-trail__collapse-inner">
                <ul className="coach-work-trail__rows">
                  {toolTrailActivities.map((activity, index) => {
                    const target = toolTrailTarget(activity);
                    const projectFileRef = activityFileReference(activity);
                    const libraryFileRef = activityLibraryFileReference(activity);
                    const fileReference = projectFileRef ?? libraryFileRef;
                    const resourceId = activityResourceId(activity, resources);
                    const url = activityUrl(activity);
                    const openResource = resourceId
                      ? () => postMessage({ type: "resource/open", payload: { resourceId } })
                      : undefined;
                    const openFileReference =
                      fileReference && openFile ? () => openFile(fileReference) : undefined;
                    const open = openResource ?? openFileReference;
                    const content = (
                      <>
                        <span>{toolTrailLabel(activity, language)}</span>
                        {target ? (
                          <code className="coach-work-trail__target" data-file-target={fileReference ? describeFileReference(fileReference) : undefined}>
                            {target}
                          </code>
                        ) : null}
                      </>
                    );
                    return (
                      <li
                        key={activity.id}
                        className="coach-work-trail__row"
                        style={{ "--step-index": index } as React.CSSProperties}
                      >
                        <span className="coach-work-trail__step-lead">
                          <ToolTimelineStatusGlyph status={activity.status} />
                          {open ? (
                            <button
                              type="button"
                              className="coach-work-trail__jump"
                              title={fileReference ? fileReferenceTitle(language, fileReference) : undefined}
                              onClick={open}
                            >
                              {content}
                            </button>
                          ) : url ? (
                            <a className="coach-work-trail__jump" href={url} target="_blank" rel="noopener noreferrer">
                              {content}
                            </a>
                          ) : (
                            <span className="coach-work-trail__static">{content}</span>
                          )}
                        </span>
                        <span className="coach-work-trail__hint">
                          {toolTrailHint(activity, language)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </div>
        ) : null}
        {!hasBody && !liveStreamFromStore && fallbackStatusSummary ? (
          <p className="message-bubble__agent-status-summary">
            {sanitizeErrorSurfaceText(fallbackStatusSummary, language)}
          </p>
        ) : null}
        {emptyReplyFallback && !hasImagePreviews ? (
          <p className="message-bubble__agent-status-summary" data-empty-reply-fallback="true">
            {coachMessageBubbleCopy(
              language,
              "这一轮没有返回可显示的回复。可以重试或换一种问法。",
            )}
          </p>
        ) : null}
        {hasImagePreviews ? (
          <MessageImageGallery previews={message.imagePreviews} language={language} />
        ) : null}
        <ReplyBody
          live={liveStreamFromStore && streaming && message.role === "assistant"}
          streaming={streaming}
          language={language}
          explicitBody={visibleBody}
          explicitChildren={children}
          explicitHeadNote={headNote}
        />
        {!(liveStreamFromStore && streaming && message.role === "assistant") && (
          <>
            {hasParts ? (
              <CoachMessageParts
                parts={visibleParts ?? []}
                language={language}
                nextStepRequiresConfirmation={confirmationOwner === "status-line"}
                resources={resources}
              />
            ) : null}
            {!streaming && message.researchPreparation ? (
              message.researchPreparation.status === "saved" && onMessageAction ? (
                <button type="button" className="template-back" data-research-preparation="saved"
                  onClick={() => onMessageAction("open-research-brief", message)}>
                  {OPEN_RESEARCH_PREPARATION_TEXT[language]}
                </button>
              ) : (
                <p className="template-metadata" data-research-preparation={message.researchPreparation.status}>
                  {RESEARCH_PREPARATION_TEXT[language][message.researchPreparation.status]}
                </p>
              )
            ) : null}
            {artifactOwnsConfirmation && !streaming ? (
              <p
                className="message-part__confirm-note"
                data-next-step-confirm-note="true"
                data-next-step-requires-confirmation="true"
              >
                {resolveCopy(language).nextStepConfirmNote}
              </p>
            ) : null}
            {children}
            {streaming ? (
              hasBody || hasParts ? (
                <span className="coach-cursor" aria-hidden="true" />
              ) : children || headNote ? null : (
                <div className="coach-msg-pending" aria-hidden="true">
                  <div className="skeleton coach-msg-pending__line coach-msg-pending__line--long" />
                  <div className="skeleton coach-msg-pending__line coach-msg-pending__line--mid" />
                  <div className="skeleton coach-msg-pending__line coach-msg-pending__line--short" />
                </div>
              )
            ) : null}
          </>
        )}
      </div>
        )}
        {hasSupplementMaterial ? (
        shouldShowUserContextInline ? (
          <p className="message-bubble__context">
            {supportDetails[0]}
          </p>
        ) : (
          <div className="message-bubble__details">
            <div className="message-bubble__details-body">{detailBlocks}</div>
          </div>
        )
      ) : null}
        {activeMemoryUpdates ? (() => {
          const primary = activeMemoryUpdates[0];
          const excerpt =
            primary.content.length > 42
              ? `${primary.content.slice(0, 41)}…`
              : primary.content;
          const summaryLabel =
            activeMemoryUpdates.length > 1
              ? memoryCopy.rememberedMany
                  .replace("{n}", String(activeMemoryUpdates.length))
                  .replace("{text}", excerpt)
              : memoryCopy.remembered.replace("{text}", excerpt);
          return (
            <div className="coach-memory-pill" role="status" data-testid="coach-memory-pill">
              <span className="coach-memory-pill__icon" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M8 2.2 9.3 6.2 13.3 7.5 9.3 8.8 8 12.8 6.7 8.8 2.7 7.5 6.7 6.2Z" />
                </svg>
              </span>
              <span className="coach-memory-pill__text" title={activeMemoryUpdates.map((item) => item.content).join(" · ")}>
                {summaryLabel}
              </span>
              <span className="coach-memory-pill__actions">
                <button
                  type="button"
                  className="coach-memory-pill__action"
                  data-testid="coach-memory-view"
                  onClick={handleViewMemory}
                >
                  {memoryCopy.view}
                </button>
                <span className="coach-memory-pill__sep" aria-hidden="true">·</span>
                <button
                  type="button"
                  className="coach-memory-pill__action"
                  data-testid="coach-memory-undo"
                  onClick={() => handleUndoMemory(primary.id)}
                >
                  {memoryCopy.undo}
                </button>
                <button
                  type="button"
                  className="coach-memory-pill__dismiss"
                  data-testid="coach-memory-dismiss"
                  aria-label={memoryCopy.dismiss}
                  title={memoryCopy.dismiss}
                  onClick={handleDismissMemory}
                >
                  ×
                </button>
              </span>
            </div>
          );
        })() : null}
        {isLatestAssistant ? null : primaryNextAction}
        {showAssistantActions ? (
          <div className={`message-bubble__tools${moreOpen ? " is-menu-open" : ""}`}>
            <div className="message-bubble__quick-tools" role="group" aria-label={coachMessageBubbleCopy(language, "这条回复的快捷操作")}>
              <button
                type="button"
                className="message-bubble__icon-action"
                data-message-quick-action="copy"
                data-action-label={messageActionLabels.copy}
                aria-label={messageActionLabels.copy}
                disabled={Boolean(pendingAssistantAction)}
                onClick={() => onMessageAction?.("copy", message)}
              >
                <ActionGlyph glyphs={GLYPH_COPY} />
              </button>
              {isLatestAssistant ? (
                <button
                  type="button"
                  className="message-bubble__icon-action"
                  data-message-quick-action="retry"
                  data-action-label={messageActionLabels.retry}
                  aria-label={messageActionLabels.retry}
                  disabled={Boolean(pendingAssistantAction)}
                  onClick={() => onMessageAction?.("retry", message)}
                >
                  <ActionGlyph glyphs={GLYPH_RETRY} />
                </button>
              ) : null}
              {onBranch ? (
                <button
                  type="button"
                  className="message-bubble__icon-action"
                  data-message-quick-action="branch"
                  data-testid="message-branch-action"
                  data-action-label={toolLabels.branch}
                  aria-label={toolLabels.branch}
                  onClick={() => onBranch(message)}
                >
                  <ActionGlyph glyphs={GLYPH_BRANCH} />
                </button>
              ) : null}
              <div className="message-bubble__more-wrap" ref={moreMenuRef}>
                <button
                  type="button"
                  className="message-bubble__icon-action"
                  data-message-quick-action="more"
                  data-action-label={moreLabel}
                  aria-label={moreLabel}
                  aria-haspopup="menu"
                  aria-expanded={moreOpen}
                  aria-controls={moreOpen ? moreMenuId : undefined}
                  disabled={Boolean(pendingAssistantAction)}
                  ref={moreTriggerRef}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    const viewportHeight =
                      typeof window !== "undefined" ? window.innerHeight : 800;
                    setMorePlacement(rect.bottom + 240 > viewportHeight ? "above" : "below");
                    setMoreOpen((open) => !open);
                  }}
                >
                  <ActionGlyph glyphs={GLYPH_MORE} />
                </button>
                {moreOpen ? (
                  <div
                    className="message-bubble__more-menu"
                    id={moreMenuId}
                    data-menu-placement={morePlacement}
                    role="menu"
                    aria-label={moreLabel}
                    onKeyDown={(event) => {
                      const items = menuItemButtons(event.currentTarget);
                      const currentIndex = items.findIndex((item) => item === document.activeElement);
                      const action = resolveMenuKey(event.key, currentIndex, items.length);
                      if (action.kind === "ignore") {
                        return;
                      }
                      event.preventDefault();
                      if (action.kind === "dismiss") {
                        closeMoreMenu(true);
                        return;
                      }
                      items[action.index]?.focus();
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      // The menu is one tab stop: the arrow keys walk its rows.
                      tabIndex={-1}
                      className="message-bubble__more-item"
                      data-message-quick-action="training-card"
                      disabled={Boolean(pendingAssistantAction)}
                      onClick={() => { closeMoreMenu(true); onMessageAction?.("training-card", message); }}
                    >
                      <ActionGlyph glyphs={GLYPH_CARD} />
                      <span>{messageActionLabels["training-card"]}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      // The menu is one tab stop: the arrow keys walk its rows.
                      tabIndex={-1}
                      className="message-bubble__more-item"
                      data-message-quick-action="flash-card"
                      disabled={Boolean(pendingAssistantAction)}
                      onClick={() => { closeMoreMenu(true); onMessageAction?.("flash-card", message); }}
                    >
                      <ActionGlyph glyphs={GLYPH_FLASH} />
                      <span>{messageActionLabels["flash-card"]}</span>
                    </button>
                    {isLatestAssistant ? (
                      <button
                        type="button"
                        role="menuitem"
                        // The menu is one tab stop: the arrow keys walk its rows.
                        tabIndex={-1}
                        className="message-bubble__more-item"
                        data-message-quick-action="set-goal"
                        disabled={Boolean(pendingAssistantAction)}
                        onClick={() => { closeMoreMenu(true); onMessageAction?.("set-goal", message); }}
                      >
                        <ActionGlyph glyphs={GLYPH_TARGET} />
                        <span>{messageActionLabels["set-goal"]}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      // The menu is one tab stop: the arrow keys walk its rows.
                      tabIndex={-1}
                      className="message-bubble__more-item"
                      data-message-quick-action="save-resource"
                      disabled={Boolean(pendingAssistantAction)}
                      onClick={() => { closeMoreMenu(true); onMessageAction?.("save-resource", message); }}
                    >
                      <ActionGlyph glyphs={GLYPH_LIBRARY} />
                      <span>{messageActionLabels["save-resource"]}</span>
                    </button>
                    {message.researchPreparation?.status !== "saved" ? (
                      <button
                        type="button"
                        role="menuitem"
                        // The menu is one tab stop: the arrow keys walk its rows.
                        tabIndex={-1}
                        className="message-bubble__more-item"
                        data-message-quick-action="save-research-brief"
                        disabled={Boolean(pendingAssistantAction)}
                        onClick={() => { closeMoreMenu(true); onMessageAction?.("save-research-brief", message); }}
                      >
                        <ActionGlyph glyphs={GLYPH_BRIEF} />
                        <span>{messageActionLabels["save-research-brief"]}</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      role="menuitem"
                      // The menu is one tab stop: the arrow keys walk its rows.
                      tabIndex={-1}
                      className="message-bubble__more-item"
                      data-message-quick-action="share"
                      disabled={Boolean(pendingAssistantAction)}
                      onClick={() => { closeMoreMenu(true); onMessageAction?.("share", message); }}
                    >
                      <ActionGlyph glyphs={GLYPH_SHARE} />
                      <span>{messageActionLabels.share}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      // The menu is one tab stop: the arrow keys walk its rows.
                      tabIndex={-1}
                      className="message-bubble__more-item"
                      data-message-quick-action="export-markdown"
                      disabled={Boolean(pendingAssistantAction)}
                      onClick={() => { closeMoreMenu(true); onMessageAction?.("export-markdown", message); }}
                    >
                      <ActionGlyph glyphs={GLYPH_EXPORT_MD} />
                      <span>{messageActionLabels["export-markdown"]}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      // The menu is one tab stop: the arrow keys walk its rows.
                      tabIndex={-1}
                      className="message-bubble__more-item"
                      data-message-quick-action="export-pdf"
                      disabled={Boolean(pendingAssistantAction)}
                      onClick={() => { closeMoreMenu(true); onMessageAction?.("export-pdf", message); }}
                    >
                      <ActionGlyph glyphs={GLYPH_EXPORT_PDF} />
                      <span>{messageActionLabels["export-pdf"]}</span>
                    </button>
                    {isLatestAssistant && primaryNextAction ? (
                      <button
                        type="button"
                        role="menuitem"
                        // The menu is one tab stop: the arrow keys walk its rows.
                        tabIndex={-1}
                        className="message-bubble__more-item"
                        data-message-quick-action="next-action"
                        aria-pressed={nextActionRevealed}
                        onClick={() => { closeMoreMenu(true); setNextActionRevealed((value) => !value); }}
                      >
                        <ActionGlyph glyphs={GLYPH_NEXT} />
                        <span>{artifactBlockCopy(language, "下一步")}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
            {isLatestAssistant && nextActionRevealed && primaryNextAction ? primaryNextAction : null}
          </div>
        ) : null}
          </>
        )}
      </div>
      {!streaming && branchChildSessionId ? (
        <div className="message-bubble__branch" data-testid="message-branch">
          <button
            type="button"
            className="message-bubble__branch-link"
            data-testid="message-branch-link"
            onClick={() => onOpenBranch?.(branchChildSessionId)}
          >
            <ActionGlyph glyphs={GLYPH_BRANCH} />
            <span>{branchCopy(language, "marker")}</span>
          </button>
        </div>
      ) : null}
    </article>
  );
}

export const CoachMessageBubble = memo(CoachMessageBubbleImpl);
