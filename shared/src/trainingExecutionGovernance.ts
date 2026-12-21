import type { ReviewQueueItem } from "./models";

export type TrainingCardCreatedFrom =
  | "conversation"
  | "plan"
  | "resource"
  | "practice_feedback"
  | "dependency_mastery"
  | "review_due"
  | "recovery";

export type TrainingCardTrustState = "trusted" | "fresh" | "unknown" | "stale" | "untrusted";

export type TrainingCardStatus =
  | "candidate"
  | "active"
  | "needs_primer"
  | "answered"
  | "implemented"
  | "completed"
  | "reviewed"
  | "fed_back"
  | "archived"
  | "skipped"
  | "blocked";

export interface TrainingCardScoreFactors {
  planRelevance: number;
  blockingPower: number;
  evidenceGap: number;
  recencyNeed: number;
  resourceTrust: number;
  difficultyFit: number;
  projectFit: number;
  transferValue: number;
  recoveryPriority: number;
  repeatedWeaknessPriority: number;
}

type TrainingComposerPhase = "learn" | "answer" | "try" | "verify" | "reflect" | "return";

export type TrainingLearningPhase = "learn" | "try" | "verify" | "reflect" | "return";

type TrainingReflectReason =
  | "blocked"
  | "skipped"
  | "flash_answered"
  | "reviewed"
  | "verification_passed"
  | "self_reported";

type TrainingVerificationReason =
  | "practice_completed"
  | "flash_answered"
  | "evidence_recorded"
  | "self_reported";

type TrainingVerificationStatus =
  | "not_started"
  | "awaiting_evidence"
  | "passed"
  | "failed"
  | "evidence_missing"
  | "self_reported";

type TrainingVerificationSource =
  | "none"
  | "card_status"
  | "flash_answer"
  | "verified_result"
  | "handoff"
  | "next_hop"
  | "blocker";

interface TrainingVerificationLifecycle {
  status: TrainingVerificationStatus;
  source: TrainingVerificationSource;
  /** True when training evidence has been recorded, including a failed result. */
  evidenceRecorded: boolean;
}

interface DeriveTrainingExecutionStateInput {
  cardType: "practice" | "flash";
  trainingSubmode?: string;
  selectedCardStatus?: string;
  latestTrainingHandoffStatus?: string;
  latestTrainingNextHopStatus?: string;
  latestTrainingBlockedBy?: string;
  latestVerifiedResult?: string;
  latestLearningBlocker?: string;
  /** Persisted handoff trust state, e.g. verified / self_reported. */
  latestTrainingVerificationState?: string;
  /** Persisted Learn→Try→Verify→Reflect→Return phase from card/handoff. */
  learningPhase?: string;
}

export interface TrainingExecutionState {
  selectedStatus: string;
  handoffStatus: string;
  nextHopStatus: string;
  needsPrimer: boolean;
  verification: TrainingVerificationLifecycle;
  verified: boolean;
  verificationPending: boolean;
  /** True when verified training evidence still awaits formal Plan adoption confirmation. */
  pendingPlanConfirmation: boolean;
  verificationReason?: TrainingVerificationReason;
  blocked: boolean;
  skipped: boolean;
  flashAnswered: boolean;
  reflectReason?: TrainingReflectReason;
  composerPhase: TrainingComposerPhase;
}

export function normalizeTrainingStatus(value: string | undefined): string {
  return value?.trim().toLowerCase().replace(/-/g, "_") ?? "";
}

export function normalizeTrainingSubmode(value: string | undefined): string {
  return value?.trim().toLowerCase().replace(/_/g, "-") ?? "";
}

function normalizeTrainingLearningPhase(
  value: string | undefined,
): TrainingLearningPhase | undefined {
  const normalized = value?.trim().toLowerCase().replace(/-/g, "_");
  if (
    normalized === "learn" ||
    normalized === "try" ||
    normalized === "verify" ||
    normalized === "reflect" ||
    normalized === "return"
  ) {
    return normalized;
  }
  return undefined;
}

function isTrainingPrimerLike(input: {
  trainingSubmode?: string;
  selectedCardStatus?: string;
  latestTrainingHandoffStatus?: string;
}): boolean {
  const normalizedSubmode = normalizeTrainingSubmode(input.trainingSubmode);
  const selectedStatus = normalizeTrainingStatus(input.selectedCardStatus);
  const handoffStatus = normalizeTrainingStatus(input.latestTrainingHandoffStatus);
  return (
    normalizedSubmode === "learn-primer" ||
    selectedStatus === "needs_primer" ||
    handoffStatus === "needs_primer"
  );
}

function hasTrainingText(value: string | undefined): boolean {
  return Boolean(value?.trim());
}

function deriveTrainingVerificationLifecycle(
  input: DeriveTrainingExecutionStateInput,
): TrainingVerificationLifecycle {
  const selectedStatus = normalizeTrainingStatus(input.selectedCardStatus);
  const handoffStatus = normalizeTrainingStatus(input.latestTrainingHandoffStatus);
  const nextHopStatus = normalizeTrainingStatus(input.latestTrainingNextHopStatus);
  const verificationState = normalizeTrainingStatus(input.latestTrainingVerificationState);
  const hasLatestBlocker =
    hasTrainingText(input.latestLearningBlocker) || hasTrainingText(input.latestTrainingBlockedBy);
  const hasFailedVerification =
    hasLatestBlocker ||
    selectedStatus === "blocked" ||
    handoffStatus === "needs_revision" ||
    handoffStatus === "blocked" ||
    nextHopStatus === "blocked";

  if (handoffStatus === "unverified" || nextHopStatus === "evidence_unverified") {
    return { status: "evidence_missing", source: "handoff", evidenceRecorded: false };
  }

  if (hasFailedVerification) {
    return {
      status: "failed",
      source: hasLatestBlocker
        ? "blocker"
        : selectedStatus === "blocked"
          ? "card_status"
          : handoffStatus === "needs_revision" || handoffStatus === "blocked"
            ? "handoff"
            : "next_hop",
      evidenceRecorded: true,
    };
  }

  if (verificationState === "self_reported") {
    return { status: "self_reported", source: "handoff", evidenceRecorded: true };
  }

  const trustedHandoffProgress =
    handoffStatus === "needs_reflection" ||
    handoffStatus === "ready_to_return" ||
    nextHopStatus === "reflection_required" ||
    nextHopStatus === "return_required";
  if (trustedHandoffProgress) {
    return { status: "passed", source: "handoff", evidenceRecorded: true };
  }

  const verificationRequired =
    handoffStatus === "needs_verification" || nextHopStatus === "verification_required";
  if (verificationRequired) {
    return {
      status: "awaiting_evidence",
      source: nextHopStatus === "verification_required" ? "next_hop" : "handoff",
      evidenceRecorded: false,
    };
  }

  const returned =
    selectedStatus === "fed_back" ||
    selectedStatus === "archived" ||
    handoffStatus === "resolved" ||
    handoffStatus === "fed_back" ||
    handoffStatus === "self_reported" ||
    nextHopStatus === "continued_in_chat";
  const currentCardIsBeforeVerification =
    selectedStatus === "candidate" ||
    selectedStatus === "active" ||
    selectedStatus === "needs_primer";

  // A current pre-verification card must not inherit an unscoped older result.
  if (!returned && currentCardIsBeforeVerification) {
    return { status: "not_started", source: "none", evidenceRecorded: false };
  }

  if (hasTrainingText(input.latestVerifiedResult)) {
    return { status: "passed", source: "verified_result", evidenceRecorded: true };
  }

  if (handoffStatus === "verified" || handoffStatus === "resolved") {
    return { status: "passed", source: "handoff", evidenceRecorded: true };
  }

  if (nextHopStatus === "continued_in_chat") {
    return { status: "passed", source: "next_hop", evidenceRecorded: true };
  }

  const awaitingEvidence =
    selectedStatus === "implemented" ||
    selectedStatus === "completed" ||
    (input.cardType === "flash" && selectedStatus === "answered");
  if (awaitingEvidence) {
    return {
      status: "awaiting_evidence",
      source:
        input.cardType === "flash" && selectedStatus === "answered"
          ? "flash_answer"
          : "card_status",
      evidenceRecorded: false,
    };
  }

  if (
    selectedStatus === "reviewed" ||
    returned ||
    handoffStatus === "fed_back" ||
    nextHopStatus === "archived"
  ) {
    return {
      status: "evidence_missing",
      source:
        selectedStatus === "reviewed" || selectedStatus === "fed_back" || selectedStatus === "archived"
          ? "card_status"
          : handoffStatus === "fed_back"
            ? "handoff"
            : "next_hop",
      evidenceRecorded: false,
    };
  }

  return { status: "not_started", source: "none", evidenceRecorded: false };
}

export function deriveTrainingExecutionState(
  input: DeriveTrainingExecutionStateInput,
): TrainingExecutionState {
  const selectedStatus = normalizeTrainingStatus(input.selectedCardStatus);
  const handoffStatus = normalizeTrainingStatus(input.latestTrainingHandoffStatus);
  const nextHopStatus = normalizeTrainingStatus(input.latestTrainingNextHopStatus);
  const needsPrimer = isTrainingPrimerLike({
    trainingSubmode: input.trainingSubmode,
    selectedCardStatus: input.selectedCardStatus,
    latestTrainingHandoffStatus: input.latestTrainingHandoffStatus,
  });
  const verification = deriveTrainingVerificationLifecycle(input);
  const blocked = verification.status === "failed";
  const skipped = selectedStatus === "skipped" || handoffStatus === "skipped";
  const verified = verification.status === "passed";
  const returned =
    selectedStatus === "fed_back" ||
    selectedStatus === "archived" ||
    handoffStatus === "resolved" ||
    handoffStatus === "fed_back" ||
    nextHopStatus === "continued_in_chat";
  const reflectionRequired =
    !returned &&
    (handoffStatus === "needs_reflection" || nextHopStatus === "reflection_required");
  const returnRequired =
    !returned &&
    (handoffStatus === "ready_to_return" ||
      handoffStatus === "unverified" ||
      nextHopStatus === "return_required" ||
      nextHopStatus === "evidence_unverified");
  const flashRetryRequired =
    input.cardType === "flash" && selectedStatus === "needs_primer" && !returned;
  const flashAnswered =
    input.cardType === "flash" && selectedStatus === "answered" && !blocked && !returned;
  const reflectReason = returned
    ? undefined
    : returnRequired
      ? undefined
      : reflectionRequired
        ? verification.status === "self_reported"
          ? "self_reported"
          : "verification_passed"
    : skipped
      ? "skipped"
      : blocked
        ? "blocked"
        : selectedStatus === "reviewed"
          ? "reviewed"
          : verification.status === "passed"
            ? "verification_passed"
          : undefined;
  const verificationReason =
    verification.status === "passed"
      ? "evidence_recorded"
      : verification.status === "self_reported"
        ? "self_reported"
      : verification.status === "awaiting_evidence"
        ? verification.source === "flash_answer"
          ? "flash_answered"
          : "practice_completed"
        : undefined;
  const verificationPending = verification.status === "awaiting_evidence";
  // Training evidence can be verified before Coach explicitly confirms how it changes the formal plan.
  const pendingPlanConfirmation = verified && !returned;

  let composerPhase: TrainingComposerPhase;
  if (returned) {
    composerPhase = "return";
  } else if (returnRequired) {
    composerPhase = "return";
  } else if (reflectionRequired) {
    composerPhase = "reflect";
  } else if (reflectReason) {
    composerPhase = "reflect";
  } else if (flashRetryRequired || (input.cardType === "practice" && needsPrimer)) {
    composerPhase = "learn";
  } else if (verificationPending) {
    composerPhase = "verify";
  } else if (input.cardType === "flash") {
    composerPhase = "answer";
  } else {
    composerPhase = "try";
  }

  const persistedPhase = normalizeTrainingLearningPhase(input.learningPhase);
  // The ledger stores the phase that just completed (Verify or Reflect).
  // Explicit handoff requirements describe what the learner must do next.
  if (persistedPhase && !returned && !returnRequired && !reflectionRequired) {
    composerPhase =
      persistedPhase === "try" && input.cardType === "flash" && !verified && !blocked
        ? (flashAnswered ? "verify" : "answer")
        : persistedPhase;
  }

  return {
    selectedStatus,
    handoffStatus,
    nextHopStatus,
    needsPrimer,
    verification,
    verified,
    verificationPending,
    pendingPlanConfirmation,
    verificationReason,
    blocked,
    skipped,
    flashAnswered,
    reflectReason,
    composerPhase,
  };
}

type ReviewQueueSource = NonNullable<ReviewQueueItem["source"]>;
type ReviewQueueSeverity = NonNullable<ReviewQueueItem["severity"]>;
type ReviewQueueSurfaceMode = NonNullable<ReviewQueueItem["surfaceMode"]>;

interface SharedReviewQueueItemLike {
  concept: string;
  reason: string;
  dueAt?: string;
  source?: ReviewQueueSource;
  severity?: ReviewQueueSeverity;
  surfaceMode?: ReviewQueueSurfaceMode;
  taskHint?: string;
  focusArea?: string;
  linkedContext?: string[];
  intervalDays?: number;
  masteryScore?: number;
  stability?: number;
  difficulty?: number;
  retrievability?: number;
  fsrsState?: string;
}

interface SharedReviewQueueFocusGroup<T extends SharedReviewQueueItemLike = SharedReviewQueueItemLike> {
  focusArea: string;
  items: T[];
  topItem: T;
  highCount: number;
  dueCount: number;
  weaknessCount: number;
  recoveryScore: number;
}

const REVIEW_SOURCE_PRIORITY: Record<ReviewQueueSource, number> = {
  weakness: 0,
  reflection: 1,
  mastery: 2,
  plan: 3,
};

function itemFocusArea<T extends SharedReviewQueueItemLike>(item: T, fallbackFocusLabel: string): string {
  return item.focusArea?.trim() || item.concept.trim() || fallbackFocusLabel;
}

function compareTuple(left: readonly (number | string)[], right: readonly (number | string)[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const leftValue = left[index];
    const rightValue = right[index];
    if (leftValue === rightValue) continue;
    if (typeof leftValue === "number" && typeof rightValue === "number") {
      return leftValue - rightValue;
    }
    return String(leftValue ?? "").localeCompare(String(rightValue ?? ""));
  }
  return 0;
}

export function groupReviewQueueByFocusArea<T extends SharedReviewQueueItemLike>(
  items: readonly T[],
  fallbackFocusLabel = "Ungrouped",
): SharedReviewQueueFocusGroup<T>[] {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const focusArea = itemFocusArea(item, fallbackFocusLabel);
    const current = grouped.get(focusArea) ?? [];
    current.push(item);
    grouped.set(focusArea, current);
  }

  return [...grouped.entries()]
    .map(([focusArea, groupItems]) => {
      const top = groupItems[0];
      const highCount = groupItems.filter((item) => item.severity === "high").length;
      const dueCount = groupItems.filter((item) => item.surfaceMode === "due").length;
      const weaknessCount = groupItems.filter((item) => item.source === "weakness").length;
      return {
        focusArea,
        items: groupItems,
        topItem: top,
        highCount,
        dueCount,
        weaknessCount,
        recoveryScore:
          (top.surfaceMode === "due" ? 6 : top.surfaceMode === "ahead" ? 3 : 1) +
          (top.severity === "high" ? 5 : top.severity === "medium" ? 3 : 1) +
          dueCount * 2 +
          highCount * 2 +
          weaknessCount,
      };
    })
    .sort((left, right) => {
      if (left.recoveryScore !== right.recoveryScore) {
        return right.recoveryScore - left.recoveryScore;
      }
      const key = (item: T): [number, number, number, number, string, string, string] => [
        item.surfaceMode === "due" ? 0 : item.surfaceMode === "ahead" ? 1 : 2,
        item.severity === "high" ? 0 : item.severity === "medium" ? 1 : 2,
        typeof item.masteryScore === "number" && !Number.isNaN(item.masteryScore) ? item.masteryScore : 1.1,
        item.source ? REVIEW_SOURCE_PRIORITY[item.source] : REVIEW_SOURCE_PRIORITY.plan + 1,
        item.dueAt?.trim() || "9999-12-31T00:00:00+00:00",
        itemFocusArea(item, fallbackFocusLabel).toLowerCase(),
        item.concept.toLowerCase(),
      ];
      return compareTuple(key(left.topItem), key(right.topItem));
    });
}
