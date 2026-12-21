import { createDomainStore } from "./createDomainStore";
import type {
  BootstrapData,
  ConversationMessage,
  GoalSession,
  PersistedWorkbenchState,
} from "../lib/types";
import { inVsCodeWebview } from "../lib/vscode";
import { persistCurrentLayoutSnapshot, persistGoalState, readGoalState } from "./layoutPersistence";
import {
  appendSafeStreamContent,
  finishSafeStreamContent,
  freshStreamingState,
  lastTranscriptAssistant,
} from "./streamingMerge";
import type {
  BranchDraft,
  BranchLink,
  RecordBranchLinksInput,
  StreamingState,
} from "./types";

export interface CoachStoreState {
  conversation: ConversationMessage[];
  streamingState: BootstrapData["streamingState"];
  streaming: StreamingState;
  branchLinks: Record<string, BranchLink>;
  branchDraft: BranchDraft | null;
  rejectedSteers: string[];
  composerDraft: string;
  composerDraftScope?: string;
  composerDrafts?: Record<string, string>;
  composerBrowserSources?: PersistedWorkbenchState["composerBrowserSources"];
  composerResourceRefs?: PersistedWorkbenchState["composerResourceRefs"];
  composerSendPreference: "jump" | "stay";
  activityDrafts?: Record<string, string>;
  coachScrolledUp: boolean;
  coachScrollToBottomNonce: number;
  goal?: GoalSession;
  goalMode: boolean;
  goalText: string;
  goalPaused: boolean;
  goalStartedAt: string | null;
  closedBookOverrideBySession: Record<string, boolean | undefined>;
  beginOptimisticStream: () => void;
  startStream: (messageId: string) => void;
  appendChunk: (chunk: string) => void;
  endStream: () => void;
  resetStream: () => void;
  dismissMemoryUpdates: (id?: string) => void;
  startBranchFrom: (anchor: BranchDraft) => void;
  cancelBranch: () => void;
  recordBranchLinks: (sessions: RecordBranchLinksInput) => void;
  setComposerDraft: (draft: string, scope?: string) => void;
  selectComposerDraftScope: (scope: string) => void;
  clearComposerBrowserSource: (scope: string, id: string) => void;
  writeComposerResourceRefs: (scope: string, ids: string[], mode?: "merge" | "replace") => void;
  setComposerSendPreference: (preference: "jump" | "stay") => void;
  setActivityDraft: (key: string, draft: string) => void;
  setCoachScrolledUp: (scrolledUp: boolean) => void;
  requestCoachScrollToBottom: () => void;
  startGoal: (text: string, sessionId?: string) => void;
  pauseGoal: (sessionId?: string) => void;
  resumeGoal: (sessionId?: string) => void;
  clearGoal: (sessionId?: string) => void;
  restoreGoalForSession: (sessionId: string) => void;
  applyServerGoal: (goal: GoalSession | undefined) => void;
  setClosedBookOverride: (sessionKey: string, value: boolean | undefined) => void;
  reconcileServerClosedBook: (sessionKey: string, serverValue: boolean) => void;
  clearSessionClosedBook: (sessionKey: string) => void;
}

export function createInitialCoachSlice() {
  const fresh = freshStreamingState();
  return {
    conversation: [] as ConversationMessage[],
    streamingState: fresh,
    streaming: fresh,
    branchLinks: {} as Record<string, BranchLink>,
    branchDraft: null as BranchDraft | null,
    rejectedSteers: [] as string[],
    composerDraft: "",
    composerDraftScope: undefined as string | undefined,
    composerDrafts: undefined as Record<string, string> | undefined,
    composerBrowserSources: undefined as PersistedWorkbenchState["composerBrowserSources"],
    composerResourceRefs: undefined as PersistedWorkbenchState["composerResourceRefs"],
    composerSendPreference: "jump" as "jump" | "stay",
    activityDrafts: undefined as Record<string, string> | undefined,
    coachScrolledUp: false,
    coachScrollToBottomNonce: 0,
    goal: undefined as GoalSession | undefined,
    goalMode: false,
    goalText: "",
    goalPaused: false,
    goalStartedAt: null as string | null,
    closedBookOverrideBySession: {} as Record<string, boolean | undefined>,
  };
}

export const useCoachStore = createDomainStore<CoachStoreState>((set) => ({
  ...createInitialCoachSlice(),
  beginOptimisticStream: () =>
    set((state) => {
      if (state.streaming.isStreaming) return {};
      return {
        streaming: {
          ...freshStreamingState(),
          isStreaming: true,
          streamMessageId: undefined,
          previousAssistantId: lastTranscriptAssistant(state.conversation)?.id ?? null,
          reliabilityPhase: "pending",
          liveStageKind: "think",
        },
      };
    }),
  startStream: (messageId) =>
    set((state) => ({
      streaming: {
        ...freshStreamingState(),
        isStreaming: true,
        streamMessageId: messageId,
        previousAssistantId: lastTranscriptAssistant(state.conversation)?.id ?? null,
        reliabilityPhase: "pending",
      },
    })),
  appendChunk: (chunk) =>
    set((state) => ({
      streaming: {
        ...state.streaming,
        ...appendSafeStreamContent(state.streaming, chunk),
      },
    })),
  endStream: () =>
    set((state) => ({
      streaming: {
        ...state.streaming,
        ...finishSafeStreamContent(state.streaming),
        isStreaming: false,
      },
    })),
  resetStream: () => set({ streaming: freshStreamingState() }),
  dismissMemoryUpdates: (id) =>
    set((state) => {
      const current = state.streaming.latestMemoryUpdates;
      if (!current || current.length === 0) return {};
      if (!id) {
        return {
          streaming: {
            ...state.streaming,
            latestMemoryUpdates: undefined,
            latestMemoryUpdatesMessageId: undefined,
          },
        };
      }
      const next = current.filter((item) => item.id !== id);
      return {
        streaming: {
          ...state.streaming,
          latestMemoryUpdates: next.length > 0 ? next : undefined,
          latestMemoryUpdatesMessageId:
            next.length > 0 ? state.streaming.latestMemoryUpdatesMessageId : undefined,
        },
      };
    }),
  startBranchFrom: (anchor) =>
    set({ branchDraft: { anchorMessageId: anchor.anchorMessageId, excerpt: anchor.excerpt } }),
  cancelBranch: () => set({ branchDraft: null }),
  recordBranchLinks: (sessions) =>
    set((state) => {
      let next = state.branchLinks;
      for (const session of sessions) {
        if (!session.parent_session_id) continue;
        const link: BranchLink = {
          parentSessionId: session.parent_session_id,
          ...(session.branch_anchor_message_id
            ? { anchorMessageId: session.branch_anchor_message_id }
            : {}),
        };
        const existing = next[session.session_id];
        if (
          existing &&
          existing.parentSessionId === link.parentSessionId &&
          existing.anchorMessageId === link.anchorMessageId
        ) {
          continue;
        }
        next = { ...next, [session.session_id]: link };
      }
      return next === state.branchLinks ? {} : { branchLinks: next };
    }),
  setComposerDraft: (composerDraft, requestedScope) =>
    set((state) => {
      const selectedScope = state.composerDraftScope;
      const scope = requestedScope ?? selectedScope;
      const nextDraft = scope === selectedScope ? composerDraft : state.composerDraft;
      const nextDrafts = scope
        ? { ...state.composerDrafts, [scope]: composerDraft }
        : state.composerDrafts;
      persistCurrentLayoutSnapshot({ composerDraft: nextDraft, composerDrafts: nextDrafts });
      return { composerDraft: nextDraft, composerDrafts: nextDrafts };
    }),
  selectComposerDraftScope: (scope) =>
    set((state) => {
      if (state.composerDraftScope === scope) return state;
      const previous = state.composerDraftScope;
      const drafts = previous
        ? { ...state.composerDrafts, [previous]: state.composerDraft }
        : state.composerDrafts ?? {};
      const nextDraft = drafts[scope] ?? (previous ? "" : state.composerDraft);
      persistCurrentLayoutSnapshot({
        composerDraftScope: scope,
        composerDrafts: drafts,
        composerDraft: nextDraft,
      });
      return { composerDraftScope: scope, composerDrafts: drafts, composerDraft: nextDraft };
    }),
  clearComposerBrowserSource: (scope, id) =>
    set((state) => {
      if (state.composerBrowserSources?.[scope]?.id !== id) return state;
      const sources = { ...state.composerBrowserSources };
      delete sources[scope];
      persistCurrentLayoutSnapshot({ composerBrowserSources: sources });
      return { composerBrowserSources: sources };
    }),
  writeComposerResourceRefs: (scope, ids, mode = "merge") =>
    set((state) => {
      const references = state.composerResourceRefs ?? {};
      const retained = mode === "merge" ? references[scope] ?? [] : [];
      const scoped = [...new Set([...retained, ...ids])].slice(-12);
      const nextRefs = { ...references, [scope]: scoped };
      persistCurrentLayoutSnapshot({ composerResourceRefs: nextRefs });
      return { composerResourceRefs: nextRefs };
    }),
  setComposerSendPreference: (composerSendPreference) =>
    set(() => {
      persistCurrentLayoutSnapshot({ composerSendPreference });
      return { composerSendPreference };
    }),
  setActivityDraft: (key, draft) =>
    set((state) => {
      const activityDrafts = { ...state.activityDrafts, [key]: draft };
      persistCurrentLayoutSnapshot({ activityDrafts });
      return { activityDrafts };
    }),
  setCoachScrolledUp: (coachScrolledUp) =>
    set((state) => (state.coachScrolledUp === coachScrolledUp ? {} : { coachScrolledUp })),
  requestCoachScrollToBottom: () =>
    set((state) => ({
      coachScrolledUp: false,
      coachScrollToBottomNonce: state.coachScrollToBottomNonce + 1,
    })),
  startGoal: (goalText, sessionId) =>
    set(() => {
      const startedAt = new Date().toISOString();
      if (!inVsCodeWebview()) {
        persistGoalState(sessionId, { goalMode: true, goalText, goalPaused: false });
      }
      return { goalMode: true, goalText, goalPaused: false, goalStartedAt: startedAt };
    }),
  pauseGoal: (sessionId) =>
    set((state) => {
      if (!state.goalMode || state.goalPaused) return {};
      if (!inVsCodeWebview()) {
        persistGoalState(sessionId, { goalMode: true, goalText: state.goalText, goalPaused: true });
      }
      return { goalPaused: true };
    }),
  resumeGoal: (sessionId) =>
    set((state) => {
      if (!state.goalMode || !state.goalPaused) return {};
      if (!inVsCodeWebview()) {
        persistGoalState(sessionId, { goalMode: true, goalText: state.goalText, goalPaused: false });
      }
      return { goalPaused: false };
    }),
  clearGoal: (sessionId) =>
    set(() => {
      if (!inVsCodeWebview()) {
        persistGoalState(sessionId, { goalMode: false, goalText: "", goalPaused: false });
      }
      return { goalMode: false, goalText: "", goalPaused: false, goalStartedAt: null };
    }),
  restoreGoalForSession: (sessionId) =>
    set((state) => {
      if (inVsCodeWebview()) return {};
      const stored = readGoalState(sessionId);
      if (!stored) {
        if (!state.goalMode && !state.goalText) return {};
        return { goalMode: false, goalText: "", goalPaused: false, goalStartedAt: null };
      }
      if (state.goalMode && state.goalText === stored.text && state.goalPaused === stored.paused) {
        return {};
      }
      return { goalMode: true, goalText: stored.text, goalPaused: stored.paused };
    }),
  applyServerGoal: (goal) =>
    set((state) => {
      const activeGoal = goal && goal.status !== "completed" ? goal : undefined;
      const paused = activeGoal?.status === "paused";
      const title = activeGoal?.title ?? "";
      const startedAt = activeGoal?.startedAt ?? null;
      if (
        state.goalMode === Boolean(activeGoal) &&
        state.goalText === title &&
        state.goalPaused === paused &&
        state.goalStartedAt === startedAt
      ) {
        return {};
      }
      return { goalMode: Boolean(activeGoal), goalText: title, goalPaused: paused, goalStartedAt: startedAt };
    }),
  setClosedBookOverride: (sessionKey, value) =>
    set((state) => ({
      closedBookOverrideBySession: { ...state.closedBookOverrideBySession, [sessionKey]: value },
    })),
  reconcileServerClosedBook: (sessionKey, serverValue) =>
    set((state) => {
      const current = state.closedBookOverrideBySession[sessionKey];
      if (current === undefined || current === serverValue) {
        const next = { ...state.closedBookOverrideBySession };
        delete next[sessionKey];
        return { closedBookOverrideBySession: next };
      }
      return state;
    }),
  clearSessionClosedBook: (sessionKey) =>
    set((state) => {
      const next = { ...state.closedBookOverrideBySession };
      delete next[sessionKey];
      return { closedBookOverrideBySession: next };
    }),
}));
