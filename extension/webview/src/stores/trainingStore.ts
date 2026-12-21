import { createDomainStore } from "./createDomainStore";
import { trainerCommands } from "../../../../shared/src/commands";
import { createNeutralBootstrapData } from "../lib/neutralBootstrap";
import type { BootstrapData, StageMaterialItem } from "../lib/types";
import { postMessage } from "../lib/vscode";
import { clearStageMaterialGenerating, mergeStageMaterials } from "./bootstrapNormalizer";
import type { TrainingRestoreContext } from "./types";

export interface TrainingStoreState {
  plan: BootstrapData["plan"];
  hasFormalPlan: boolean;
  globalPlan?: BootstrapData["globalPlan"];
  projectPlanLink?: BootstrapData["projectPlanLink"];
  task: BootstrapData["task"];
  evaluation: BootstrapData["evaluation"];
  workspaceTrainingState?: BootstrapData["workspaceTrainingState"];
  planRuntimeStatus?: BootstrapData["planRuntimeStatus"];
  reviewQueueSummary: string;
  nextReviewDue?: string;
  stageMaterials: Record<string, StageMaterialItem[]>;
  stageMaterialGenerating: Record<string, boolean>;
  trainingReviewQueueRequested: boolean;
  trainingRestoreContext?: TrainingRestoreContext;
  requestedTrainingCardId: string | null;
  openTrainingReviewQueue: (onMoveToPractice?: () => void) => void;
  beginTrainingReview: (onMoveToPractice?: () => void) => void;
  requestStageMaterialGeneration: (planId: string, stageId: string, workspaceId?: string) => void;
  applyStageMaterials: (stageId: string, materials: StageMaterialItem[]) => void;
  setStageMaterialGenerating: (stageId: string, busy: boolean) => void;
}

export function createInitialTrainingSlice() {
  const neutral = createNeutralBootstrapData("offline");
  return {
    plan: neutral.plan,
    hasFormalPlan: false,
    globalPlan: neutral.globalPlan,
    projectPlanLink: neutral.projectPlanLink,
    task: neutral.task,
    evaluation: neutral.evaluation,
    workspaceTrainingState: neutral.workspaceTrainingState,
    planRuntimeStatus: neutral.planRuntimeStatus,
    reviewQueueSummary: neutral.reviewQueueSummary,
    nextReviewDue: neutral.nextReviewDue,
    stageMaterials: (neutral.stageMaterials ?? {}) as Record<string, StageMaterialItem[]>,
    stageMaterialGenerating: {} as Record<string, boolean>,
    trainingReviewQueueRequested: false,
    trainingRestoreContext: undefined as TrainingRestoreContext | undefined,
    requestedTrainingCardId: null as string | null,
  };
}

export const useTrainingStore = createDomainStore<TrainingStoreState>((set, get) => ({
  ...createInitialTrainingSlice(),
  openTrainingReviewQueue: (onMoveToPractice) => {
    onMoveToPractice?.();
    set({ trainingReviewQueueRequested: true });
  },
  beginTrainingReview: (onMoveToPractice) => {
    onMoveToPractice?.();
    set({ trainingReviewQueueRequested: false, trainingRestoreContext: undefined });
  },
  requestStageMaterialGeneration: (planId, stageId, workspaceId) => {
    const normalizedStageId = stageId.trim();
    if (!normalizedStageId || get().stageMaterialGenerating[normalizedStageId]) {
      return;
    }
    set((state) => ({
      stageMaterialGenerating: { ...state.stageMaterialGenerating, [normalizedStageId]: true },
    }));
    postMessage({
      type: "command/execute",
      payload: {
        commandId: trainerCommands.stageMaterialGenerate,
        payload: {
          planId,
          stageId: normalizedStageId,
          ...(workspaceId ? { workspaceId } : {}),
        },
      },
    });
  },
  applyStageMaterials: (stageId, materials) =>
    set((state) => ({
      stageMaterials: mergeStageMaterials(state.stageMaterials, { [stageId]: materials }),
      stageMaterialGenerating: clearStageMaterialGenerating(
        state.stageMaterialGenerating,
        new Set([stageId]),
      ),
    })),
  setStageMaterialGenerating: (stageId, busy) =>
    set((state) => ({
      stageMaterialGenerating: busy
        ? { ...state.stageMaterialGenerating, [stageId]: true }
        : clearStageMaterialGenerating(state.stageMaterialGenerating, new Set([stageId])),
    })),
}));
