import type { ReviewQueueItem } from "./models";

type ReviewQueueSource = NonNullable<ReviewQueueItem["source"]>;
type ReviewQueueSeverity = NonNullable<ReviewQueueItem["severity"]>;
type ReviewQueueSurfaceMode = NonNullable<ReviewQueueItem["surfaceMode"]>;

export interface SharedReviewQueueItemLike {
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

export interface SharedReviewQueueFocusGroup<T extends SharedReviewQueueItemLike = SharedReviewQueueItemLike> {
  focusArea: string;
  items: T[];
  topItem: T;
  highCount: number;
  dueCount: number;
  weaknessCount: number;
  recoveryScore: number;
}

const SOURCE_PRIORITY: Record<ReviewQueueSource, number> = {
  weakness: 0,
  reflection: 1,
  mastery: 2,
  plan: 3,
};

function itemFocusArea<T extends SharedReviewQueueItemLike>(item: T, fallbackFocusLabel: string): string {
  return item.focusArea?.trim() || item.concept.trim() || fallbackFocusLabel;
}

function surfaceRank(value: ReviewQueueSurfaceMode | undefined): number {
  return value === "due" ? 0 : value === "ahead" ? 1 : 2;
}

function severityRank(value: ReviewQueueSeverity | undefined): number {
  return value === "high" ? 0 : value === "medium" ? 1 : 2;
}

function itemSortKey<T extends SharedReviewQueueItemLike>(
  item: T,
  fallbackFocusLabel: string,
): [number, number, number, number, string, string, string] {
  const masteryScore =
    typeof item.masteryScore === "number" && !Number.isNaN(item.masteryScore)
      ? item.masteryScore
      : 1.1;
  return [
    surfaceRank(item.surfaceMode),
    severityRank(item.severity),
    masteryScore,
    item.source ? SOURCE_PRIORITY[item.source] : SOURCE_PRIORITY.plan + 1,
    item.dueAt?.trim() || "9999-12-31T00:00:00+00:00",
    itemFocusArea(item, fallbackFocusLabel).toLowerCase(),
    item.concept.toLowerCase(),
  ];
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

function groupRecoveryScore<T extends SharedReviewQueueItemLike>(items: readonly T[]): number {
  const topItem = items[0];
  return (
    (topItem.surfaceMode === "due" ? 6 : topItem.surfaceMode === "ahead" ? 3 : 1) +
    (topItem.severity === "high" ? 5 : topItem.severity === "medium" ? 3 : 1) +
    items.filter((item) => item.surfaceMode === "due").length * 2 +
    items.filter((item) => item.severity === "high").length * 2 +
    items.filter((item) => item.source === "weakness").length
  );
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
    .map(([focusArea, groupItems]) => ({
      focusArea,
      items: groupItems,
      topItem: groupItems[0],
      highCount: groupItems.filter((item) => item.severity === "high").length,
      dueCount: groupItems.filter((item) => item.surfaceMode === "due").length,
      weaknessCount: groupItems.filter((item) => item.source === "weakness").length,
      recoveryScore: groupRecoveryScore(groupItems),
    }))
    .sort((left, right) => {
      if (left.recoveryScore !== right.recoveryScore) {
        return right.recoveryScore - left.recoveryScore;
      }
      return compareTuple(
        itemSortKey(left.topItem, fallbackFocusLabel),
        itemSortKey(right.topItem, fallbackFocusLabel),
      );
    });
}
