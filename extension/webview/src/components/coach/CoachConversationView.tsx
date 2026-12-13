import { memo, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { buildSettledStreamingParts } from "../../app/streamingTimelineReducer";
import type { AgentToolActivity, WorkbenchTurnMemoryUpdate } from "../../app/useWorkbenchState";
import { lastTranscriptAssistant, useWorkbenchState } from "../../app/useWorkbenchState";
import { appUiCopy } from "../../lib/i18n/appUiCopy";
import { COACH_WORKING_LABELS } from "../../lib/i18n/segments/coachInlineText";
import { SCROLL_TO_BOTTOM_COPY } from "../../lib/i18n/segments/coachMessageBubbleCopy";
import { currentTrainerStage } from "../../lib/trainerStage";
import type { ComposerLanguage, ConversationMessage, ResourceRecord } from "../../lib/types";
import { AgentActivityStrip } from "./AgentActivityStripSmart";
import type { CoachArtifactBlockData } from "./CoachArtifactBlock";
import { CoachMessageBubble, type CoachMessageAction } from "./CoachMessageBubble";
import { CoachWorkingIndicator } from "./CoachWorkingIndicator";

interface StreamingMessageState {
  body: string;
  author?: string;
  timestamp?: string;
  role?: ConversationMessage["role"];
  roleLabel?: string;
  note?: string;
}

interface CoachConversationViewProps {
  messages: ConversationMessage[];
  className?: string;
  surfaceTone?: "thread" | "quiet";
  eyebrow?: string;
  title?: string;
  subtitle?: string;
  emptyState?: React.ReactNode;
  /** Renders inside the list before every entry (e.g. the in-progress-card resume line). */
  listHead?: React.ReactNode;
  footer?: React.ReactNode;
  openArtifactLabel?: string;
  userLabel?: string;
  assistantLabel?: string;
  systemLabel?: string;
  language?: ComposerLanguage;
  streamingMessage?: StreamingMessageState | null;
  agentActivity?: AgentToolActivity[];
  agentStep?: number;
  onArtifactOpen?: (artifact: CoachArtifactBlockData, message: ConversationMessage) => void;
  onMessageAction?: (action: CoachMessageAction, message: ConversationMessage) => void;
  pendingMessageAction?: string | null;
  /**
   * Turn-level grounding downgrade for the message being rendered (the latest
   * assistant reply / the streaming slot). Applied only to that item.
   */
  turnNextStepRequiresConfirmation?: boolean;
  /**
   * When true the in-flight reply body, agent activity and step live-subscribe
   * inside the streaming bubble slot itself so streaming chunks update O(1)
   * without re-rendering historical bubbles or the workbench shell.
   */
  liveContentFromStore?: boolean;
  /** Current library records for live citation invalidation. */
  resources?: ResourceRecord[];
  /** Ask a side question from this message; the next send goes on a branch of the conversation. */
  onBranch?: (message: ConversationMessage) => void;
  /** Put a sent message back into the composer to be adjusted and asked again. */
  onEdit?: (message: ConversationMessage) => void;
  /** Submit an inline edit of a sent message directly from its bubble. */
  onEditSubmit?: (message: ConversationMessage, nextBody: string) => void;
  /** Anchored message id → the branch opened from it. */
  branchAnchors?: Record<string, string>;
  onOpenBranch?: (sessionId: string) => void;
  /** Optional explicit memory updates for the latest assistant reply (auto-reads store when omitted). */
  memoryUpdates?: WorkbenchTurnMemoryUpdate[];
  onOpenMemorySettings?: () => void;
  onUndoMemoryUpdate?: (id: string) => void;
}

interface CoachConversationItem {
  key: number;
  message: ConversationMessage;
  streaming: boolean;
  isLatestAssistant: boolean;
}

function CoachConversationViewImpl({
  messages,
  className,
  surfaceTone = "thread",
  eyebrow,
  title,
  subtitle,
  emptyState,
  listHead,
  footer,
  userLabel,
  assistantLabel,
  systemLabel,
  language = "en-US",
  streamingMessage,
  agentActivity,
  agentStep,
  onArtifactOpen,
  onMessageAction,
  pendingMessageAction,
  turnNextStepRequiresConfirmation = false,
  liveContentFromStore = false,
  resources,
  onBranch,
  onEdit,
  onEditSubmit,
  branchAnchors,
  onOpenBranch,
  memoryUpdates,
  onOpenMemorySettings,
  onUndoMemoryUpdate,
}: CoachConversationViewProps) {
  // Live chunks update only the active bubble. The list reconciles the final
  // body with the transcript once the stream stops.
  const {
    settledBody, settledReasoning, settledReasoningSegments, settledReasoningDurationMs,
    settledProcessNotes, settledAgentActivity, previousAssistantId, storeCompletionStopReason,
    storeCompletionTruncated, storeStreamMessageId, storeMemoryUpdates, coachScrolledUp, isStoreStreaming,
  } = useWorkbenchState(
    useShallow((state) => {
      const atRest = !state.streaming.isStreaming && liveContentFromStore &&
        !state.streaming.streamMessageId?.startsWith("training_") &&
        (state.streaming.completionStopReason === "cancelled" ||
          (!state.streaming.streamError && state.streaming.reliabilityOutcome === "success"));
      return {
        settledBody: atRest ? state.streaming.streamedContent : "",
        settledReasoning: atRest ? state.streaming.streamedReasoning : undefined,
        settledReasoningSegments: atRest ? state.streaming.reasoningSegments : undefined,
        settledReasoningDurationMs: atRest ? state.streaming.reasoningDurationMs : undefined,
        settledProcessNotes: atRest ? state.streaming.processNotes : undefined,
        settledAgentActivity: atRest ? state.streaming.agentActivity : undefined,
        previousAssistantId: state.streaming.previousAssistantId,
        storeCompletionStopReason: state.streaming.completionStopReason,
        storeCompletionTruncated: state.streaming.completionTruncated === true,
        storeStreamMessageId: state.streaming.streamMessageId,
        storeMemoryUpdates: state.streaming.latestMemoryUpdates,
        coachScrolledUp: state.coachScrolledUp,
        isStoreStreaming: state.streaming.isStreaming,
      };
    }),
  );
  const effectiveMemoryUpdates = memoryUpdates ?? storeMemoryUpdates;
  const scrollToBottomLabel = SCROLL_TO_BOTTOM_COPY[language] ?? SCROLL_TO_BOTTOM_COPY["en-US"];

  const lastAssistant = lastTranscriptAssistant(messages);
  const cancelled = storeCompletionStopReason === "cancelled";
  const settledParts = useMemo(
    () => buildSettledStreamingParts({
      reasoningSegments: settledReasoningSegments, streamedReasoning: settledReasoning,
      reasoningDurationMs: settledReasoningDurationMs, processNotes: settledProcessNotes,
      agentActivity: settledAgentActivity, cancelled,
    }),
    [settledReasoningSegments, settledReasoning, settledReasoningDurationMs, settledProcessNotes, settledAgentActivity, cancelled],
  );
  const confirmedReply = previousAssistantId !== undefined && lastAssistant?.id !== previousAssistantId
    ? lastAssistant : undefined;
  const hasSettledContent = Boolean(settledBody.trim() || settledParts.length > 0);
  const showSettledBody = Boolean(!streamingMessage && hasSettledContent &&
    (cancelled
      ? (previousAssistantId === undefined ? messages[messages.length - 1] : confirmedReply)?.body.trim() !== settledBody.trim() || !settledBody.trim()
      : previousAssistantId !== undefined && !confirmedReply));
  const fillEmptyReply = !streamingMessage && !cancelled && settledBody && confirmedReply &&
    !confirmedReply.body.trim() &&
    !confirmedReply.parts?.some((part) => ["markdown", "code", "diff", "math", "mermaid", "table", "file_preview", "checklist", "alert"].includes(part.type));

  const classes = [
    surfaceTone === "thread" ? "section-block" : "coach-conversation-view--open",
    "coach-conversation-view",
    surfaceTone === "thread" ? "section-block--chat" : "coach-conversation-view--quiet-surface",
    surfaceTone === "thread"
      ? "coach-conversation-view--codex coach-conversation-view--dense"
      : "coach-conversation-view--quiet",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  const showHeader = Boolean(eyebrow || title || subtitle);
  const hasMessages = messages.length > 0 || Boolean(streamingMessage) || showSettledBody;
  const hasListContent = hasMessages || Boolean(footer);

  // One flat, append-only list. Keys are positional so the streaming slot and
  // the server-confirmed assistant message that later lands at the same index
  // share one React instance: the reply finishes in place, with no remount and
  // no entrance-animation replay.
  const items = useMemo<CoachConversationItem[]>(() => {
    const next: CoachConversationItem[] = [];
    messages.forEach((message, index) => {
      next.push({
        key: next.length,
        message:
          fillEmptyReply && message === confirmedReply
            ? {
                ...message,
                body: settledBody,
                ...(!message.parts?.length && settledParts.length > 0 ? { parts: settledParts } : {}),
              }
            : message,
        streaming: false,
        isLatestAssistant: false,
      });
      // Restore a user-stopped partial reply persisted on user turn metadata
      // after reload or session switch without mutating committed assistant rows.
      const nextMessage = messages[index + 1];
      const hasFollowingAssistant = nextMessage?.role === "assistant";
      const isTrailingStopped =
        message.role === "user" &&
        Boolean(message.stoppedPartialReply?.trim()) &&
        !hasFollowingAssistant &&
        !(index === messages.length - 1 && (Boolean(streamingMessage) || showSettledBody));
      if (isTrailingStopped && message.stoppedPartialReply) {
        next.push({
          key: next.length,
          streaming: false,
          isLatestAssistant: false,
          message: {
            id: `stopped-${message.id}`,
            role: "assistant",
            author: assistantLabel ?? "Trainer",
            body: message.stoppedPartialReply,
            timestamp: appUiCopy(language, "已停止"),
            sourceView: message.sourceView,
            truncated: true,
          },
        });
      }
    });
    for (let index = next.length - 1; index >= 0; index--) {
      if (next[index].message.role === "assistant") {
        next[index].isLatestAssistant = true;
        if (storeCompletionTruncated && !next[index].message.truncated && confirmedReply && next[index].message.id === confirmedReply.id) {
          next[index] = {
            ...next[index],
            message: { ...next[index].message, truncated: true },
          };
        }
        break;
      }
    }
    if (streamingMessage) {
      const explicitBody = liveContentFromStore
        ? streamingMessage.body?.trim()
          ? streamingMessage.body
          : ""
        : streamingMessage.body;
      next.push({
        key: next.length,
        streaming: true,
        isLatestAssistant: false,
        message: {
          // Canonical streaming bubble id: the webview-recovery contract and
          // host tooling locate the in-flight reply by it.
          id: "streaming",
          role: streamingMessage.role ?? "assistant",
          author: streamingMessage.author ?? "Trainer",
          body: explicitBody,
          timestamp:
            streamingMessage.timestamp ??
            (COACH_WORKING_LABELS[language] ?? COACH_WORKING_LABELS["en-US"]),
          contextNote: streamingMessage.note,
        },
      });
    } else if (showSettledBody) {
      for (const item of next) item.isLatestAssistant = false;
      next.push({
        key: next.length,
        streaming: false,
        isLatestAssistant: true,
        message: {
          id: cancelled ? `cancelled-${storeStreamMessageId ?? "partial"}` : `pending-${storeStreamMessageId}`,
          role: "assistant",
          author: assistantLabel ?? "Trainer",
          body: settledBody,
          timestamp: cancelled ? appUiCopy(language, "已停止") : "",
          ...(settledParts.length > 0 ? { parts: settledParts } : {}),
          ...(storeCompletionTruncated ? { truncated: true } : {}),
        },
      });
    }
    return next;
  }, [
    messages, streamingMessage, liveContentFromStore, showSettledBody, fillEmptyReply,
    confirmedReply, settledBody, settledParts, cancelled, storeCompletionTruncated,
    storeStreamMessageId, assistantLabel, language,
  ]);

  const explicitStreamingStripVisible = Boolean(
    !liveContentFromStore && streamingMessage && agentActivity && agentActivity.length > 0,
  );
  const explicitTrainerStage = !liveContentFromStore
    ? currentTrainerStage(agentActivity ?? [], language)
    : undefined;

  return (
    <section className={classes} aria-label={title} data-template="Conversation">
      {showHeader ? (
        <div className="section-block__header">
          <div className="coach-conversation-view__heading">
            {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
            {title ? <h2 id="coach-conversation-view-title">{title}</h2> : null}
            {subtitle ? <p className="coach-conversation-view__subtitle">{subtitle}</p> : null}
          </div>
        </div>
      ) : null}

      <div
        className={`message-list coach-conversation-view__list ${
          hasListContent ? "coach-conversation-view__list--active" : "coach-conversation-view__list--empty"
        }`}
      >
        {listHead}
        {!hasMessages && !footer ? emptyState : null}

        {items.map((item) => (
          <div
            key={item.key}
            className={`coach-conversation-view__item coach-conversation-view__item--${
              item.message.role === "user" ? "user" : item.message.role === "system" ? "system" : "assistant"
            }`}
          >
            <div className="coach-conversation-view__message-lane">
              <CoachMessageBubble
                assistantLabel={
                  item.streaming ? streamingMessage?.roleLabel ?? assistantLabel : assistantLabel
                }
                className={item.streaming ? "message-bubble--streaming" : undefined}
                message={item.message}
                systemLabel={systemLabel}
                userLabel={userLabel}
                language={language}
                streaming={item.streaming}
                liveStreamFromStore={item.streaming && liveContentFromStore}
                isLatestAssistant={item.isLatestAssistant}
                onArtifactOpen={onArtifactOpen}
                onMessageAction={showSettledBody && item.isLatestAssistant && !cancelled ? undefined : onMessageAction}
                pendingMessageAction={pendingMessageAction}
                nextStepRequiresConfirmation={
                  item.isLatestAssistant || item.streaming
                    ? turnNextStepRequiresConfirmation
                    : false
                }
                resources={resources}
                onBranch={onBranch}
                onEdit={onEdit}
                onEditSubmit={onEditSubmit}
                branchChildSessionId={branchAnchors?.[item.message.id]}
                onOpenBranch={onOpenBranch}
                memoryUpdates={item.isLatestAssistant && !item.streaming ? effectiveMemoryUpdates : undefined}
                onOpenMemorySettings={onOpenMemorySettings}
                onUndoMemoryUpdate={onUndoMemoryUpdate}
                headNote={
                  !liveContentFromStore && item.streaming && explicitStreamingStripVisible ? (
                    <AgentActivityStrip
                      activities={agentActivity ?? []}
                      step={agentStep}
                      language={language}
                      resources={resources}
                    />
                  ) : undefined
                }
              >
                {!liveContentFromStore && item.streaming && !explicitStreamingStripVisible ? (
                  <CoachWorkingIndicator language={language} messageId={storeStreamMessageId ?? undefined} stage={explicitTrainerStage} />
                ) : null}
              </CoachMessageBubble>
            </div>
          </div>
        ))}
        {footer ? <div className="coach-conversation-view__footer">{footer}</div> : null}
      </div>
      {hasMessages ? (
        <button
          type="button"
          className={`coach-scroll-fab${coachScrolledUp ? " is-visible" : ""}${
            (Boolean(streamingMessage) || isStoreStreaming) && coachScrolledUp ? " is-streaming" : ""
          }`}
          data-testid="coach-scroll-to-bottom"
          aria-label={scrollToBottomLabel}
          title={scrollToBottomLabel}
          aria-hidden={!coachScrolledUp}
          tabIndex={coachScrolledUp ? 0 : -1}
          onClick={() => useWorkbenchState.getState().requestCoachScrollToBottom()}
        >
          {(Boolean(streamingMessage) || isStoreStreaming) && coachScrolledUp ? (
            <span className="coach-scroll-fab__live-dot" aria-hidden="true" />
          ) : null}
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M8 3.25v9.25" />
            <path d="M4.25 8.75 8 12.5l3.75-3.75" />
          </svg>
        </button>
      ) : null}
    </section>
  );
}

export const CoachConversationView = memo(CoachConversationViewImpl);
