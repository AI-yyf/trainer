import { composerDockDraftScope } from "../lib/composerDock";
import { normalizeLearningSection, normalizeSidebarView, type ActiveWorkbenchView } from "../lib/types";
import { composerSessionKeyFor } from "./bootstrapNormalizer";
import { useCoachStore } from "./coachStore";
import { ensureLayoutSnapshotReader } from "./hostMessageDispatcher";
import { persistCurrentLayoutSnapshot, setLiveActiveView } from "./layoutPersistence";
import { applyLayoutToStores } from "./snapshotBridge";
import { useTrainingStore } from "./trainingStore";
import { useWorkspaceStore } from "./workspaceStore";

function moveToPracticeDrawer(): void {
  setLiveActiveView("coach");
  applyLayoutToStores(
    persistCurrentLayoutSnapshot({
      activeView: "coach",
      learningDrawerOpen: true,
      learningSection: "practice",
    }),
  );
}

/**
 * Cross-store view navigation keeping workspace, coach draft scope, and
 * training review-queue flags synchronized without store-to-store imports.
 */
export function navigateWorkbenchView(activeView: ActiveWorkbenchView): void {
  ensureLayoutSnapshotReader();
  const ws = useWorkspaceStore.getState();
  const coach = useCoachStore.getState();
  const training = useTrainingStore.getState();
  const legacySection = normalizeLearningSection(activeView);
  const normalized = normalizeSidebarView(activeView);
  const keepReviewQueue =
    (activeView === "training" || legacySection === "practice") &&
    training.trainingReviewQueueRequested;
  if (training.trainingReviewQueueRequested !== keepReviewQueue) {
    useTrainingStore.setState({ trainingReviewQueueRequested: keepReviewQueue });
  }
  const nextScope = composerDockDraftScope(
    normalized,
    composerSessionKeyFor({
      memory: ws.memory,
      sessionLabel: ws.sessionLabel,
      workspaceName: ws.workspaceName,
    }),
  );
  if (coach.composerDraftScope !== nextScope) {
    coach.selectComposerDraftScope(nextScope);
  }
  ws.setActiveView(activeView);
}

export function openWorkbenchReviewQueue(): void {
  ensureLayoutSnapshotReader();
  useTrainingStore.getState().openTrainingReviewQueue(moveToPracticeDrawer);
}

export function beginWorkbenchReview(): void {
  ensureLayoutSnapshotReader();
  useTrainingStore.getState().beginTrainingReview(moveToPracticeDrawer);
}
