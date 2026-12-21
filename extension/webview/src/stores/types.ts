import type {
  BootstrapData,
  CoachSessionSummary,
  GoalSession,
  PersistedWorkbenchState,
} from "../lib/types";
import type { OperationMessageSurface } from "../lib/operationMessageGovernance";
import type {
  TrainerOperationMessage,
  TrainerToolActivity,
  normalizeTrainerStreamingState,
} from "../../../../shared/src/protocol";

export interface WorkbenchLatestTokenUsage {
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  totalTokens: number;
  model?: string;
  updatedAt?: string;
}

export interface WorkbenchTurnMemoryUpdate {
  id: string;
  kind: string;
  content: string;
  action: "added" | "updated";
}

export type WorkbenchMemoryState = BootstrapData["memory"] & {
  memoryEvidence: string[];
};

export type WorkbenchBootstrapState = Omit<BootstrapData, "memory"> & {
  memory: WorkbenchMemoryState;
  hasFormalPlan: boolean;
  latestTokenUsage?: WorkbenchLatestTokenUsage;
};

export type WorkbenchBootstrapInput = Omit<Partial<BootstrapData>, "plan"> & {
  hasFormalPlan?: boolean;
  plan?: BootstrapData["plan"] | null;
  latestTokenUsage?: WorkbenchLatestTokenUsage | null;
  latest_token_usage?: unknown;
};

export type AgentToolActivity = TrainerToolActivity;

export type StreamingState = ReturnType<typeof normalizeTrainerStreamingState> & {
  streamedReasoning: string;
  reasoningStartedAt?: number;
  reasoningDurationMs?: number;
  latestMemoryUpdates?: WorkbenchTurnMemoryUpdate[];
  latestMemoryUpdatesMessageId?: string;
  pendingVisibleContent?: string;
  hasRejectedVisibleContent?: boolean;
  completionNextStepRequiresConfirmation?: boolean;
  completionTruncated?: boolean;
  completionAppliedMessageId?: string;
  previousAssistantId?: string | null;
};

export type OperationMessage = TrainerOperationMessage;

export interface ResourceRestoreContext {
  surface: "detail" | "sandbox";
  resourceId?: string;
  focusArea?: string;
  sandboxPath?: string;
  previewPath?: string;
  summary?: string;
}

export interface TrainingRestoreContext {
  target?: "next_hop";
}

export interface PageContextState {
  selection?: string;
  title?: string;
  url?: string;
  includePage: boolean;
}

export interface BranchLink {
  parentSessionId: string;
  anchorMessageId?: string;
}

export interface BranchDraft {
  anchorMessageId: string;
  excerpt: string;
}

export interface PersistedGoal {
  text: string;
  paused: boolean;
}

export type PersistLayoutSnapshotFn = (override?: Partial<PersistedWorkbenchState>) => PersistedWorkbenchState;
export type RecordBranchLinksInput = CoachSessionSummary[];
export type ServerGoalInput = GoalSession | undefined;
export type ApplyHostMessageOptions = { operationSurface?: OperationMessageSurface };
