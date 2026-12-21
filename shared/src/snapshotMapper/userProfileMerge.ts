import {
  type BootstrapData,
  type GlobalMemoryProjection,
  type GlobalUserProfile,
  normalizeCoachAnswerMode,
  normalizeUserRelationshipMaturity,
  type PersonalMemoryItem,
  type ProjectProfileOverride,
  type UserIdentityFilesSnapshot,
  type UserProfile,
  type UserRelationshipMaturity,
} from "../models";
import {
  asNumber,
  asRawString,
  asRecord,
  asString,
  asStringArray,
  definedProps,
  firstPresentRecordValue,
} from "../snapshotMapperPrimitives";
import {
  normalizeGlobalMemoryProjection,
  normalizeGlobalUserProfile,
  normalizeIdentityFilesSnapshot,
  normalizePersonalMemoryItems,
  normalizeProjectProfileOverride,
} from "./personalMemory";

interface HumanCentricSnapshotState {
  globalUserProfile?: GlobalUserProfile;
  projectProfileOverride?: ProjectProfileOverride;
  personalMemoryItems?: PersonalMemoryItem[];
  userRelationshipMaturity?: UserRelationshipMaturity;
  identityFiles?: UserIdentityFilesSnapshot;
  globalMemory?: GlobalMemoryProjection;
}

export function extractHumanCentricSnapshotState(
  snapshotRecord: Record<string, unknown> | undefined,
  memoryRecord: Record<string, unknown> | undefined,
  fallback?: HumanCentricSnapshotState,
): HumanCentricSnapshotState {
  const pickFirst = (
    primary: Record<string, unknown> | undefined,
    secondary: Record<string, unknown> | undefined,
    keys: readonly string[],
  ) => firstPresentRecordValue(primary, keys) ?? firstPresentRecordValue(secondary, keys);

  return definedProps({
    globalUserProfile:
      normalizeGlobalUserProfile(pickFirst(snapshotRecord, memoryRecord, ["globalUserProfile", "global_user_profile"])) ??
      fallback?.globalUserProfile,
    projectProfileOverride:
      normalizeProjectProfileOverride(
        pickFirst(memoryRecord, snapshotRecord, ["projectProfileOverride", "project_profile_override"]),
      ) ?? fallback?.projectProfileOverride,
    personalMemoryItems:
      normalizePersonalMemoryItems(
        pickFirst(memoryRecord, snapshotRecord, ["personalMemoryItems", "personal_memory_items"]),
      ) ?? fallback?.personalMemoryItems,
    userRelationshipMaturity:
      normalizeUserRelationshipMaturity(
        pickFirst(snapshotRecord, memoryRecord, ["userRelationshipMaturity", "user_relationship_maturity"]),
      ) ?? fallback?.userRelationshipMaturity,
    identityFiles:
      normalizeIdentityFilesSnapshot(pickFirst(memoryRecord, snapshotRecord, ["identityFiles", "identity_files"])) ??
      fallback?.identityFiles,
    globalMemory:
      normalizeGlobalMemoryProjection(pickFirst(memoryRecord, snapshotRecord, ["globalMemory", "global_memory"])) ??
      fallback?.globalMemory,
  });
}

/**
 * Converged UserProfile builder preserving global identity across workspaces:
 * never blanks out learnerName, goals, background, or global coaching style
 * when switching projects or inspecting an un-admitted folder.
 */
export function mergeCanonicalUserProfile(params: {
  snapshotProfile?: unknown;
  globalUserProfile?: GlobalUserProfile;
  projectOverride?: ProjectProfileOverride;
  memoryWorkspace?: BootstrapData["memory"]["workspace"];
  fallback?: UserProfile;
  workspaceChanged?: boolean;
}): UserProfile {
  const {
    snapshotProfile,
    globalUserProfile,
    projectOverride,
    memoryWorkspace,
    fallback,
    workspaceChanged = false,
  } = params;
  const record = asRecord(snapshotProfile);
  const nestedWorkspace = asRecord(record?.workspace);

  const learnerName =
    asString(globalUserProfile?.name) ??
    asString(record?.name) ??
    asString(memoryWorkspace?.learnerName) ??
    asString(nestedWorkspace?.learner_name ?? nestedWorkspace?.learnerName) ??
    fallback?.learnerName ??
    "";

  const goals =
    (globalUserProfile?.longTermGoals?.length ? globalUserProfile.longTermGoals : undefined) ??
    asStringArray(record?.long_term_goals ?? record?.longTermGoals ?? record?.goals) ??
    (asString(record?.long_term_goal) ? [asString(record?.long_term_goal)!] : undefined) ??
    fallback?.goals ??
    [];

  const preferredStyle =
    asString(globalUserProfile?.teachingStyle) ??
    asString(record?.teaching_style ?? record?.teachingStyle ?? record?.preferredStyle) ??
    fallback?.preferredStyle ??
    "";

  const answerPolicy = normalizeCoachAnswerMode(
    asString(
      globalUserProfile?.answerPolicy ??
        record?.answer_policy ??
        record?.answerPolicy,
    ),
    fallback?.answerPolicy ?? "coach-first",
  );

  const focusAreas =
    projectOverride?.focusAreas ??
    (globalUserProfile?.preferredLibraries?.length
      ? globalUserProfile.preferredLibraries
      : undefined) ??
    asStringArray(record?.preferred_libraries ?? record?.preferredLibraries ?? record?.focusAreas) ??
    (workspaceChanged ? [] : fallback?.focusAreas ?? []);

  const projectContext =
    projectOverride?.projectContext ??
    memoryWorkspace?.projectContext ??
    asString(nestedWorkspace?.project_context ?? nestedWorkspace?.projectContext) ??
    (workspaceChanged ? undefined : fallback?.projectContext);

  const targetProject =
    projectOverride?.targetProject ??
    asString(record?.target_project ?? record?.targetProject) ??
    projectContext ??
    (workspaceChanged ? undefined : fallback?.targetProject);

  return {
    learnerName,
    goals,
    weeklyHours:
      globalUserProfile?.weeklyHours ??
      asNumber(record?.weekly_hours ?? record?.weeklyHours) ??
      fallback?.weeklyHours ??
      4,
    preferredStyle,
    answerPolicy,
    focusAreas,
    targetProject,
    preferredRhythm:
      projectOverride?.preferredRhythm ??
      memoryWorkspace?.preferredRhythm ??
      asString(nestedWorkspace?.preferred_rhythm ?? nestedWorkspace?.preferredRhythm) ??
      (workspaceChanged ? undefined : fallback?.preferredRhythm),
    preferredLearningMode:
      projectOverride?.preferredLearningMode ??
      memoryWorkspace?.preferredLearningMode ??
      asString(
        nestedWorkspace?.preferred_learning_mode ?? nestedWorkspace?.preferredLearningMode,
      ) ??
      (workspaceChanged ? undefined : fallback?.preferredLearningMode),
    onboardingRequest:
      projectOverride?.onboardingRequest ??
      memoryWorkspace?.onboardingRequest ??
      asString(nestedWorkspace?.onboarding_request ?? nestedWorkspace?.onboardingRequest) ??
      (workspaceChanged ? undefined : fallback?.onboardingRequest),
    projectContext,
    ...(globalUserProfile?.name || asString(record?.name)
      ? { name: globalUserProfile?.name ?? asString(record?.name) }
      : fallback?.name
        ? { name: fallback.name }
        : {}),
    ...(globalUserProfile?.background !== undefined || asRawString(record?.background) !== undefined
      ? {
          background:
            globalUserProfile?.background ?? asRawString(record?.background)?.trim() ?? "",
        }
      : fallback?.background !== undefined
        ? { background: fallback.background }
        : {}),
    ...(globalUserProfile?.longTermGoals
      ? { longTermGoals: globalUserProfile.longTermGoals }
      : fallback?.longTermGoals
        ? { longTermGoals: fallback.longTermGoals }
        : {}),
    ...(globalUserProfile?.learnerInstructions !== undefined ||
    asRawString(record?.learner_instructions ?? record?.learnerInstructions) !== undefined
      ? {
          learnerInstructions:
            globalUserProfile?.learnerInstructions ??
            asRawString(record?.learner_instructions ?? record?.learnerInstructions)?.trim() ??
            "",
        }
      : fallback?.learnerInstructions !== undefined
        ? { learnerInstructions: fallback.learnerInstructions }
        : {}),
    ...(globalUserProfile?.preferredLibraries
      ? { preferredLibraries: globalUserProfile.preferredLibraries }
      : fallback?.preferredLibraries
        ? { preferredLibraries: fallback.preferredLibraries }
        : {}),
  };
}
