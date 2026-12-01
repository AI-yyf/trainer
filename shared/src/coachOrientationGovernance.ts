import {
  normalizeTopicThreadState,
  normalizeUserRelationshipMaturity,
  type TopicThreadState,
  type UserRelationshipMaturity,
} from "./models";

export const ORIENTATION_LOCALES = [
  "zh-CN",
  "en-US",
  "es-ES",
  "fr-FR",
  "de-DE",
  "ja-JP",
  "ko-KR",
  "pt-BR",
] as const;

export type OrientationLocale = (typeof ORIENTATION_LOCALES)[number];

export function resolveOrientationLocale(language?: string): OrientationLocale {
  for (const locale of ORIENTATION_LOCALES) {
    if (locale === language) {
      return locale;
    }
  }
  return "en-US";
}

type CoachOrientationObject =
  | "provider"
  | "workspace"
  | "conversation"
  | "plan"
  | "training";

export type CoachOrientationState =
  | "needs_setup"
  | "waiting"
  | "working"
  | "blocked"
  | "ready"
  | "interrupted";

type CoachOrientationAction =
  | "open_settings"
  | "open_plan"
  | "open_training"
  | "compose"
  | "wait"
  | "retry"
  | "resume_checkpoint";

interface CoachOrientationRecord {
  objectKind: CoachOrientationObject;
  objectLabel: string;
  state: CoachOrientationState;
  why: string;
  primaryAction: CoachOrientationAction;
  primaryActionLabel: string;
  nextStep: string;
  advancedWhere: string;
  source: "snapshot";
  revision: number;
  userRelationshipMaturity?: UserRelationshipMaturity;
  topicThreadState?: TopicThreadState;
}

const OBJECTS = new Set<CoachOrientationObject>(["provider", "workspace", "conversation", "plan", "training"]);
const STATES = new Set<CoachOrientationState>(["needs_setup", "waiting", "working", "blocked", "ready", "interrupted"]);
const ACTIONS = new Set<CoachOrientationAction>(["open_settings", "open_plan", "open_training", "compose", "wait", "retry", "resume_checkpoint"]);

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeCoachOrientationRecord(value: unknown): CoachOrientationRecord | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const objectKind = str(record.objectKind ?? record.object_kind);
  const state = str(record.state);
  const primaryAction = str(record.primaryAction ?? record.primary_action);
  if (
    !OBJECTS.has(objectKind as CoachOrientationObject) ||
    !STATES.has(state as CoachOrientationState) ||
    !ACTIONS.has(primaryAction as CoachOrientationAction)
  ) {
    return undefined;
  }
  const objectLabel = str(record.objectLabel ?? record.object_label);
  const why = str(record.why);
  const nextStep = str(record.nextStep ?? record.next_step);
  if (!objectLabel || !why || !nextStep) return undefined;
  const userRelationshipMaturity = normalizeUserRelationshipMaturity(
    record.userRelationshipMaturity ?? record.user_relationship_maturity,
  );
  const topicThreadState = normalizeTopicThreadState(record.topicThreadState ?? record.topic_thread_state);
  return {
    objectKind: objectKind as CoachOrientationObject,
    objectLabel,
    state: state as CoachOrientationState,
    why,
    primaryAction: primaryAction as CoachOrientationAction,
    primaryActionLabel: str(record.primaryActionLabel ?? record.primary_action_label),
    nextStep,
    advancedWhere: str(record.advancedWhere ?? record.advanced_where),
    source: "snapshot",
    revision: typeof record.revision === "number" && Number.isFinite(record.revision) ? record.revision : 1,
    ...(userRelationshipMaturity ? { userRelationshipMaturity } : {}),
    ...(topicThreadState ? { topicThreadState } : {}),
  };
}

export function coachOrientationTone(state: CoachOrientationState): "blocker" | "activity" | "context" {
  if (state === "blocked" || state === "needs_setup" || state === "interrupted") return "blocker";
  if (state === "working" || state === "waiting") return "activity";
  return "context";
}
