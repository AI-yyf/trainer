import type { ReactNode } from "react";

import { sanitizeErrorSurfaceText } from "../../../../../shared/src/errorSurfaceSanitizer";
import type { TrainerOperationMessage } from "../../../../../shared/src/protocol";
import { GOAL_MODE_COPY } from "../../lib/i18n/segments/coachInlineText";
import { isSameLearningFact,type LearningProgressAchievement,type LearningSummary } from "../../lib/learningSummary";
import { operationStatusMessageText,type OperationMessageSurface } from "../../lib/operationMessageGovernance";
import type { ComposerLanguage, ReviewQueueItem } from "../../lib/types";
import { SystemState } from "../common/WorkbenchStateBlocks";
import { templateCopy } from "../../lib/i18n/appUiCopy";
import type {
  LearningDrawerConceptRow,
  LearningDrawerConceptStatus,
} from "./LearningDrawer";
import { LearningDrawerPlanReset, LearningDrawerPracticeReset } from "./LearningResetControls";
import { LearningDrawerDuePreview } from "./LearningDrawerNavAndPreview";

/**
 * The learning drawer's three sections, assembled outside App.
 *
 * App only wires the workbench; the drawer content (which fact belongs to
 * which card, which notice belongs to which section, which action is allowed)
 * lives here so the shell file keeps shrinking instead of growing.
 */

interface LearningDrawerGoalControls {
  /** True when an explicit goal (Goal mode) is active or being typed. */
  active: boolean;
  paused: boolean;
  onPause: () => void;
  onResume: () => void;
  onClear: () => void;
}

interface LearningDrawerReviewItem {
  concept?: string;
  title?: string;
  meta?: string;
  focusArea?: string;
  taskHint?: string;
}

interface LearningDrawerSectionsInput {
  language: ComposerLanguage;
  summary: LearningSummary;
  /** The primary action title already displayed inside Card 1 ("当前目标"). */
  goalActionTitle?: string;
  /** The governed plan card: the goal's own reading surface. */
  planDetail: ReactNode;
  operationMessage?: TrainerOperationMessage;
  operationMessageSurface: OperationMessageSurface;
  goal: LearningDrawerGoalControls;
  reviewItems: LearningDrawerReviewItem[];
  /** Optional concept-level portfolio rows assembled strictly from honest evidence. */
  concepts?: LearningDrawerConceptRow[];
  dueReviews?: ReviewQueueItem[];
  /** The governed review-queue start (recorded by the host). */
  onReviewQueueStart: (payload: {
    concept: string;
    action: "accept" | "start";
    focusArea?: string;
    taskHint?: string;
  }) => void;
  /** Opens the drawer on the practice section (the queue's decisions live there). */
  onOpenReviewQueue: () => void;
}

interface LearningDrawerSections {
  goal: {
    detail: ReactNode;
    notice?: ReactNode;
    controls?: ReactNode;
  };
  practice: {
    dueCount: number;
    cardTitle?: string;
    detail?: ReactNode;
    notice?: ReactNode;
    controls?: ReactNode;
    actionLabel?: string;
    onAction?: () => void;
  };
  progress: {
    rows: LearningSummary["progressRows"];
    concepts?: LearningDrawerConceptRow[];
    evidenceCount: number;
    achievement?: LearningProgressAchievement;
  };
}

function sectionNotice(
  message: TrainerOperationMessage | undefined,
  surface: OperationMessageSurface,
  wanted: OperationMessageSurface,
  language: ComposerLanguage,
): ReactNode {
  if (!message || surface !== wanted) {
    return undefined;
  }
  return (
    <div className="learning-drawer__notice">
      <SystemState
        kind={message.tone === "error" ? "recoverable-error" : message.tone === "success" ? "success" : "information"}
        title={sanitizeErrorSurfaceText(operationStatusMessageText(message, language), language)}
      />
    </div>
  );
}

/** Assemble the drawer's three cards from the live facts. */
export function useLearningDrawerSections(input: LearningDrawerSectionsInput): LearningDrawerSections {
  const { language, summary } = input;
  const goalCopy = GOAL_MODE_COPY[language] ?? GOAL_MODE_COPY["en-US"];
  // The plan's current step and the current practice card are frequently the
  // same card. The drawer says it once: the goal card names the step, so the
  // practice card drops the title — and with it the action that would start
  // the very same card.
  const practiceAddsSomething = Boolean(summary.dueCardTitle) &&
    !isSameLearningFact(summary.dueCardTitle, summary.goalStep) &&
    !isSameLearningFact(summary.dueCardTitle, input.goalActionTitle);

  const goalControls = (
    <>
      {input.goal.active ? (
        <>
          <button
            type="button"
            className="button button--ghost button--compact"
            data-goal-control={input.goal.paused ? "resume" : "pause"}
            onClick={() => {
              if (input.goal.paused) {
                input.goal.onResume();
                return;
              }
              input.goal.onPause();
            }}
          >
            {input.goal.paused ? goalCopy.resume : goalCopy.pause}
          </button>
          <button
            type="button"
            className="button button--ghost button--compact"
            data-goal-control="clear"
            onClick={() => {
              input.goal.onClear();
            }}
          >
            {goalCopy.exit}
          </button>
        </>
      ) : null}
      <LearningDrawerPlanReset language={language} />
    </>
  );

  const practiceControls = <LearningDrawerPracticeReset language={language} dueCount={summary.dueCount} />;

  return {
    goal: {
      detail: input.planDetail,
      notice: sectionNotice(input.operationMessage, input.operationMessageSurface, "plan", language),
      controls: goalControls,
    },
    practice: {
      dueCount: summary.dueCount,
      cardTitle: practiceAddsSomething ? summary.dueCardTitle : undefined,
      detail:
        summary.dueCount > 0 && input.reviewItems.length > 0 ? (
          <LearningDrawerDuePreview
            language={language}
            items={input.reviewItems.map((item, index) => ({
              concept: item.concept ?? input.dueReviews?.[index]?.concept,
              title: item.title ?? item.focusArea ?? "",
              meta: item.meta,
              focusArea: item.focusArea,
              taskHint: item.taskHint,
            }))}
            onStartItem={(item) => {
              const resolvedConcept = item.concept ?? item.title;
              if (resolvedConcept.trim()) {
                input.onReviewQueueStart({
                  concept: resolvedConcept,
                  action: "accept",
                  focusArea: item.focusArea,
                  taskHint: item.taskHint,
                });
              }
              input.onOpenReviewQueue();
            }}
          />
        ) : undefined,
      notice: sectionNotice(input.operationMessage, input.operationMessageSurface, "training", language),
      controls: practiceControls,
      actionLabel: summary.dueCount || practiceAddsSomething
        ? templateCopy[language].startReview
        : undefined,
      onAction: () => {
        // The same governed start the plan card used to own: the host records
        // it and materializes an interactive review card for the concept.
        const first = input.reviewItems[0];
        const firstConcept = first?.concept ?? input.dueReviews?.[0]?.concept ?? first?.title ?? "";
        input.onReviewQueueStart({
          concept: firstConcept,
          action: "accept",
          focusArea: first?.focusArea ?? input.dueReviews?.[0]?.focusArea,
          taskHint: first?.taskHint ?? input.dueReviews?.[0]?.taskHint,
        });
        input.onOpenReviewQueue();
      },
    },
    progress: {
      rows: summary.progressRows,
      concepts: input.concepts?.length ? input.concepts : deriveHonestConceptRows(input.dueReviews),
      evidenceCount: summary.evidenceCount,
      achievement: summary.latestAchievement,
    },
  };
}

function deriveHonestConceptRows(
  dueReviews: ReviewQueueItem[] | undefined,
): LearningDrawerConceptRow[] | undefined {
  if (!dueReviews?.length) {
    return undefined;
  }
  const rows: LearningDrawerConceptRow[] = [];
  const seen = new Set<string>();
  for (const item of dueReviews) {
    const concept = item.concept?.trim();
    if (!concept) {
      continue;
    }
    const key = concept.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    let status: LearningDrawerConceptStatus = "learning";
    if (item.evidenceBasis === "fsrs_recall" && (item.masteryScore ?? 0) >= 0.7) {
      status = "independent_verified";
    } else if (item.evidenceBasis === "fsrs_recall" && (item.masteryScore ?? 0) > 0) {
      status = "guided";
    }
    rows.push({ concept, status });
    if (rows.length >= 6) {
      break;
    }
  }
  return rows.length ? rows : undefined;
}
