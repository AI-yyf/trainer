import { normalizeAssistanceLevel } from "./assistanceLevel";
import { trainerCommandCatalog } from "./commands";
import { normalizeCoachOrientationRecord } from "./coachOrientationGovernance";
import { sanitizeErrorSurfaceText } from "./errorSurfaceSanitizer";
import {
  normalizeCoachAnswerMode,
  normalizeTeachingStyle,
  normalizeUserRelationshipMaturity,
  type ActiveThread,
  type ActiveWorkbenchView,  type BootstrapData,
  type CapabilityFlags,
  type CapabilityGrowthEvent,
  type CapabilityProfileEntry,
  type CoachingAdaptationProfile,
  type CoachingState,
  type CoachOrientationView,
  type CoachDefaults,
  type CoachFocusView,
  type CoachTurnSummary,
  type ComposerLanguage,
  type ConversationArtifact,
  type ConversationMessage,
  type CrossDomainCapabilityOverview,
  type FirstLookSummary,
  type GoalActivity,
  type GoalSession,
  type GlobalMemoryProjection,
  type GlobalUserProfile,
  type ImplementationGuide,
  type LatestTokenUsage,
  type PersonalMemoryItem,
  type PersonalMemoryKind,
  type PersonalMemoryProvenance,
  type PersonalMemoryStatus,
  type PlanRuntimeReviewPoint,
  type PlanRuntimeStatus,
  type PlanStage,
  type PrincipleNote,
  type ProjectAdaptationGuide,
  type ProjectIdea,
  type ProjectProfileOverride,
  type ProviderConfigView,
  type ResourceRecord,
  type ResourceSearchState,
  type SandboxPreview,
  type SuggestedAction,
  type TrainerProjectListEntry,
  type TrainerProjectsList,
  type TrainerWorkspaceAdmission,
  type TrainingSkillEvidenceRow,
  type UserIdentityFileInfo,
  type UserIdentityFilesSnapshot,
  type UserProfile,
  type UserRelationshipMaturity,
  type WorkspaceTrainingState,
  type WorkspaceUnderstandingSnapshot,
} from "./models";
import {
  createEmptyTrainerStreamingState,
  normalizeNextStepHint,
  normalizeTrainerMessageParts,
} from "./protocol";
import { normalizeProviderProtocol, providerProtocolFamily } from "./providerProtocols";
import { mapResearchBriefCatalog, mapResearchPreparation } from "./researchBrief";
import { normalizeTrainerCustomSkills } from "./skillCatalog";
import { normalizeTransferSkillStateRecord } from "./transferSkillGovernance";
import { isComposerLanguage } from "./types";
import {
  isCurrentForWorkspace,
  normalizeCoachingAdaptationIdentity,
  normalizePlanRuntimeRecovery,
  normalizePlanRuntimeResumeState,
  normalizeProviderCapabilityRecovery,
  recoverStreamingCheckpointAfterRestart,
  selectPlanRuntimeForScope,
  selectProviderCapabilityForScope,
  selectStreamingCheckpointForScope,
  selectTrainingChromeForScope,
  trainingRecordMatchesWorkspace,
} from "./workspaceRecoveryGovernance";

export interface BrowserTabLiveSummary {
  url: string;
  title: string;
  selection?: string;
  content?: string;
  anchor?: string;
}

export interface RedactedWorkspaceProviderSummary {
  configured?: boolean;
  name?: string;
  model?: string;
  protocol?: string;
  api_key_configured?: boolean;
  apiKeyConfigured?: boolean;
  capabilities?: Record<string, unknown>;
}

export interface MapSidecarSnapshotOptions {
  workspaceId: string;
  workspaceName: string;
  paired: boolean;
  needsPairing?: boolean;
  activeTab?: BrowserTabLiveSummary | null;
  workspaceProvider?: RedactedWorkspaceProviderSummary | null;
  normalizeText?: (value: unknown) => string | undefined;
  previewMode?: boolean;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function asRecordArray(value: unknown): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value
    .map((entry) => asRecord(entry))
    .filter((entry): entry is Record<string, unknown> => entry !== undefined);
  return items;
}

export function firstPresentRecordValue(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): unknown {
  if (!record) {
    return undefined;
  }
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      return record[key];
    }
  }
  return undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function asRawString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function hasOwn(value: unknown, key: PropertyKey): boolean {
  return Boolean(value) && Object.prototype.hasOwnProperty.call(value, key);
}

export function asRawStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : undefined;
}

export function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
}

export { normalizeTrainerCustomSkills };

const PERSONAL_MEMORY_KINDS = new Set<PersonalMemoryKind>([
  "preference",
  "cognitive_habit",
  "shared_episode",
  "coach_correction",
  "teaching_insight",
]);

const PERSONAL_MEMORY_PROVENANCES = new Set<PersonalMemoryProvenance>([
  "explicit_user",
  "verified_outcome",
  "model_inferred",
]);

const PERSONAL_MEMORY_STATUSES = new Set<PersonalMemoryStatus>([
  "active",
  "superseded",
  "deleted",
]);

export function normalizeGlobalUserProfile(value: unknown): GlobalUserProfile | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const customSkills =
    normalizeTrainerCustomSkills(record.customSkills ?? record.custom_skills) ?? [];
  return {
    ownerId: asString(record.ownerId ?? record.owner_id) ?? "default",
    name: asRawString(record.name)?.trim() ?? "",
    background: asRawString(record.background)?.trim() ?? "",
    longTermGoals:
      asStringArray(record.longTermGoals ?? record.long_term_goals) ?? [],
    weeklyHours: asNumber(record.weeklyHours ?? record.weekly_hours) ?? 4,
    teachingStyle: normalizeTeachingStyle(
      asString(record.teachingStyle ?? record.teaching_style),
    ),
    answerPolicy: normalizeCoachAnswerMode(
      asString(record.answerPolicy ?? record.answer_policy),
      "auto",
    ),
    responseLanguage:
      asString(record.responseLanguage ?? record.response_language) ?? "zh-CN",
    learnerInstructions:
      asRawString(record.learnerInstructions ?? record.learner_instructions)?.trim() ?? "",
    preferredLibraries:
      asStringArray(record.preferredLibraries ?? record.preferred_libraries) ?? [],
    customSkills,
    createdAt: asString(record.createdAt ?? record.created_at),
    updatedAt: asString(record.updatedAt ?? record.updated_at),
  };
}

function normalizeProjectProfileOverride(
  value: unknown,
): ProjectProfileOverride | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  return {
    workspaceId: asString(record.workspaceId ?? record.workspace_id),
    targetProject: asString(record.targetProject ?? record.target_project),
    projectContext: asString(record.projectContext ?? record.project_context),
    focusAreas: asStringArray(record.focusAreas ?? record.focus_areas),
    preferredRhythm: asString(record.preferredRhythm ?? record.preferred_rhythm),
    preferredLearningMode: asString(
      record.preferredLearningMode ?? record.preferred_learning_mode,
    ),
    onboardingRequest: asString(record.onboardingRequest ?? record.onboarding_request),
    updatedAt: asString(record.updatedAt ?? record.updated_at),
  };
}

function normalizePersonalMemoryItem(value: unknown): PersonalMemoryItem | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const id = asString(record.id);
  const content = asString(record.content);
  if (!id || !content) {
    return undefined;
  }
  const rawKind = asString(record.kind) ?? "preference";
  const kind: PersonalMemoryKind = PERSONAL_MEMORY_KINDS.has(rawKind as PersonalMemoryKind)
    ? (rawKind as PersonalMemoryKind)
    : "preference";
  const rawProvenance = asString(record.provenance) ?? "model_inferred";
  const provenance: PersonalMemoryProvenance = PERSONAL_MEMORY_PROVENANCES.has(
    rawProvenance as PersonalMemoryProvenance,
  )
    ? (rawProvenance as PersonalMemoryProvenance)
    : "model_inferred";
  const rawStatus = asString(record.status) ?? "active";
  const status: PersonalMemoryStatus = PERSONAL_MEMORY_STATUSES.has(
    rawStatus as PersonalMemoryStatus,
  )
    ? (rawStatus as PersonalMemoryStatus)
    : "active";

  const evidenceSummary = asString(
    record.evidenceSummary ?? record.evidence_summary,
  );
  const title = asString(record.title);
  const supersededById =
    record.supersededById === null || record.superseded_by_id === null
      ? null
      : asString(record.supersededById ?? record.superseded_by_id);
  const supersededBy =
    record.supersededBy === null || record.superseded_by === null
      ? null
      : asString(record.supersededBy ?? record.superseded_by) ?? supersededById;
  const confirmedByUser =
    asBoolean(record.confirmedByUser ?? record.confirmed_by_user) ??
    (provenance === "explicit_user" ? true : undefined);

  return {
    id,
    ownerId: asString(record.ownerId ?? record.owner_id),
    scope: asString(record.scope),
    kind,
    ...(title ? { title } : {}),
    content,
    summary: asString(record.summary) ?? evidenceSummary ?? title,
    ...(evidenceSummary ? { evidenceSummary } : {}),
    provenance,
    status,
    confidence: asNumber(record.confidence),
    confirmedByUser,
    sourceSessionId:
      record.sourceSessionId === null || record.source_session_id === null
        ? null
        : asString(record.sourceSessionId ?? record.source_session_id),
    sourceWorkspaceId:
      record.sourceWorkspaceId === null || record.source_workspace_id === null
        ? null
        : asString(record.sourceWorkspaceId ?? record.source_workspace_id),
    supersededBy,
    ...(supersededById !== undefined ? { supersededById } : {}),
    supersedes:
      record.supersedes === null ? null : asString(record.supersedes),
    tags: asStringArray(record.tags),
    createdAt: asString(record.createdAt ?? record.created_at),
    updatedAt: asString(record.updatedAt ?? record.updated_at),
  };
}

export function normalizePersonalMemoryItems(value: unknown): PersonalMemoryItem[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .map((entry) => normalizePersonalMemoryItem(entry))
    .filter((entry): entry is PersonalMemoryItem => entry !== undefined);
}

function normalizeIdentityFileInfo(value: unknown): UserIdentityFileInfo | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const fileName = asString(record.filename ?? record.name);
  const role = asString(record.role);
  const path = asString(record.path) ?? "";
  if (!fileName && !path) {
    return undefined;
  }
  const resolvedName = fileName ?? (path.split(/[\\/]/).pop() || "SOUL.md");
  const readOnly =
    asBoolean(record.readOnly ?? record.read_only) ??
    (role ? role === "projected_readonly" : resolvedName !== "SOUL.md");
  const editable =
    asBoolean(record.editable) ??
    (role ? role === "ssot_markdown" : !readOnly);
  return {
    name: resolvedName,
    ...(fileName ? { filename: fileName } : {}),
    ...(role ? { role } : {}),
    path,
    exists: asBoolean(record.exists) ?? Boolean(asRawString(record.content)),
    editable,
    readOnly,
    updatedAt: asString(record.updatedAt ?? record.updated_at),
    byteSize: asNumber(record.byteSize ?? record.byte_size),
    content: asRawString(record.content),
  };
}

export function normalizeIdentityFilesSnapshot(
  value: unknown,
): UserIdentityFilesSnapshot | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const filesRecord = asRecord(record.files) ?? record;
  const soul = normalizeIdentityFileInfo(filesRecord.soul ?? filesRecord["SOUL.md"]);
  const user = normalizeIdentityFileInfo(filesRecord.user ?? filesRecord["USER.md"]);
  const memory = normalizeIdentityFileInfo(filesRecord.memory ?? filesRecord["MEMORY.md"]);
  const teaching = normalizeIdentityFileInfo(
    filesRecord.teaching ?? filesRecord["TEACHING.md"],
  );
  const identityDir = asString(record.identityDir ?? record.identity_dir) ?? "";
  if (!identityDir && !soul && !user && !memory && !teaching) {
    return undefined;
  }
  return {
    identityDir,
    ...(soul ? { soul } : {}),
    ...(user ? { user } : {}),
    ...(memory ? { memory } : {}),
    ...(teaching ? { teaching } : {}),
  };
}

function normalizeCapabilityProfile(
  value: unknown,
): Record<string, CapabilityProfileEntry> | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const normalized: Record<string, CapabilityProfileEntry> = {};
  for (const [key, rawEntry] of Object.entries(record)) {
    const entry = asRecord(rawEntry);
    if (!entry) {
      continue;
    }
    const concept = asString(entry.concept) ?? key;
    const workspaceIds =
      asStringArray(entry.workspaceIds ?? entry.workspace_ids) ?? [];
    normalized[key] = {
      concept,
      verifiedCount: asNumber(entry.verifiedCount ?? entry.verified_count) ?? 0,
      lastOutcome: asString(entry.lastOutcome ?? entry.last_outcome) ?? "",
      lastVerifiedAt: asString(entry.lastVerifiedAt ?? entry.last_verified_at) ?? "",
      workspaceIds,
      sceneCount:
        asNumber(entry.sceneCount ?? entry.scene_count) ?? workspaceIds.length,
    };
  }
  return normalized;
}

function normalizeCapabilityGrowthHistory(
  value: unknown,
): CapabilityGrowthEvent[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const events: CapabilityGrowthEvent[] = [];
  for (const item of value) {
    const entry = asRecord(item);
    if (!entry) {
      continue;
    }
    const outcome = asString(entry.outcome);
    if (!outcome) {
      continue;
    }
    events.push({
      outcome,
      concepts: asStringArray(entry.concepts) ?? [],
      verifiedAt: asString(entry.verifiedAt ?? entry.verified_at) ?? "",
    });
  }
  return events;
}

function extractTeachingInsights(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      if (trimmed) {
        items.push(trimmed);
      }
      continue;
    }
    const record = asRecord(entry);
    if (!record) {
      continue;
    }
    const title = asString(record.title);
    const summary = asString(record.summary ?? record.content);
    const conceptCard = asString(record.conceptCard ?? record.concept_card);
    if (title && summary && title !== summary) {
      items.push(`${title}: ${summary}`);
    } else if (summary || title || conceptCard) {
      items.push((summary ?? title ?? conceptCard)!);
    }
  }
  return items;
}

function normalizeGlobalMemoryProjection(
  value: unknown,
): GlobalMemoryProjection | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const capabilityProfile = normalizeCapabilityProfile(
    record.capabilityProfile ?? record.capability_profile,
  );
  const growthHistory = normalizeCapabilityGrowthHistory(
    record.growthHistory ?? record.growth_history,
  );
  const teachingInsights = extractTeachingInsights(
    record.teachingInsights ?? record.teaching_insights,
  );
  const preferences = asStringArray(record.preferences);
  const longTermGoals = asStringArray(record.longTermGoals ?? record.long_term_goals);
  const crossDomainSummary = asString(
    record.crossDomainSummary ?? record.cross_domain_summary,
  );
  if (
    !capabilityProfile &&
    !growthHistory &&
    !teachingInsights &&
    !preferences &&
    !longTermGoals &&
    !crossDomainSummary
  ) {
    return undefined;
  }
  return {
    ...(capabilityProfile ? { capabilityProfile } : {}),
    ...(growthHistory ? { growthHistory } : {}),
    ...(teachingInsights ? { teachingInsights } : {}),
    ...(preferences ? { preferences } : {}),
    ...(longTermGoals ? { longTermGoals } : {}),
    ...(crossDomainSummary ? { crossDomainSummary } : {}),
  };
}

export function normalizeCrossDomainCapabilityOverview(
  value: unknown,
): CrossDomainCapabilityOverview | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  return {
    ownerId: asString(record.ownerId ?? record.owner_id),
    capabilityProfile:
      normalizeCapabilityProfile(record.capabilityProfile ?? record.capability_profile) ?? {},
    growthHistory:
      normalizeCapabilityGrowthHistory(record.growthHistory ?? record.growth_history) ?? [],
    teachingInsights:
      extractTeachingInsights(record.teachingInsights ?? record.teaching_insights) ?? [],
    userRelationshipMaturity: normalizeUserRelationshipMaturity(
      record.userRelationshipMaturity ?? record.user_relationship_maturity,
    ),
    longTermGoals: asStringArray(record.longTermGoals ?? record.long_term_goals) ?? [],
    preferences: asStringArray(record.preferences) ?? [],
  };
}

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
  const globalUserProfile =
    normalizeGlobalUserProfile(
      firstPresentRecordValue(snapshotRecord, ["globalUserProfile", "global_user_profile"]) ??
        firstPresentRecordValue(memoryRecord, ["globalUserProfile", "global_user_profile"]),
    ) ?? fallback?.globalUserProfile;

  const projectProfileOverride =
    normalizeProjectProfileOverride(
      firstPresentRecordValue(memoryRecord, ["projectProfileOverride", "project_profile_override"]) ??
        firstPresentRecordValue(snapshotRecord, ["projectProfileOverride", "project_profile_override"]),
    ) ?? fallback?.projectProfileOverride;

  const personalMemoryRaw =
    firstPresentRecordValue(memoryRecord, ["personalMemoryItems", "personal_memory_items"]) ??
    firstPresentRecordValue(snapshotRecord, ["personalMemoryItems", "personal_memory_items"]);
  const personalMemoryItems =
    normalizePersonalMemoryItems(personalMemoryRaw) ?? fallback?.personalMemoryItems;

  const userRelationshipMaturity =
    normalizeUserRelationshipMaturity(
      firstPresentRecordValue(snapshotRecord, [
        "userRelationshipMaturity",
        "user_relationship_maturity",
      ]) ??
        firstPresentRecordValue(memoryRecord, [
          "userRelationshipMaturity",
          "user_relationship_maturity",
        ]),
    ) ?? fallback?.userRelationshipMaturity;

  const identityFiles =
    normalizeIdentityFilesSnapshot(
      firstPresentRecordValue(memoryRecord, ["identityFiles", "identity_files"]) ??
        firstPresentRecordValue(snapshotRecord, ["identityFiles", "identity_files"]),
    ) ?? fallback?.identityFiles;

  const globalMemory =
    normalizeGlobalMemoryProjection(
      firstPresentRecordValue(memoryRecord, ["globalMemory", "global_memory"]) ??
        firstPresentRecordValue(snapshotRecord, ["globalMemory", "global_memory"]),
    ) ?? fallback?.globalMemory;

  return {
    ...(globalUserProfile ? { globalUserProfile } : {}),
    ...(projectProfileOverride ? { projectProfileOverride } : {}),
    ...(personalMemoryItems ? { personalMemoryItems } : {}),
    ...(userRelationshipMaturity ? { userRelationshipMaturity } : {}),
    ...(identityFiles ? { identityFiles } : {}),
    ...(globalMemory ? { globalMemory } : {}),
  };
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

function mapCapabilities(
  raw: Record<string, unknown> | undefined,
  configured: boolean,
): CapabilityFlags {
  return {
    chat: asBoolean(raw?.chat) ?? configured,
    responses: asBoolean(raw?.responses) ?? false,
    vision: asBoolean(raw?.vision) ?? false,
    embeddings: asBoolean(raw?.embeddings) ?? false,
    tools: asBoolean(raw?.tools) ?? false,
    jsonSchema: asBoolean(raw?.jsonSchema ?? raw?.json_schema) ?? false,
    structuredOutput: asBoolean(raw?.structuredOutput ?? raw?.structured_output) ?? false,
    streaming: asBoolean(raw?.streaming) ?? configured,
    ...(typeof raw?.thinking === "boolean" ? { thinking: raw.thinking } : {}),
  };
}

function formatTabDisplayLabel(tab: BrowserTabLiveSummary | null | undefined): string | undefined {
  if (!tab?.url) {
    return undefined;
  }
  const cleanTitle = tab.title?.trim();
  try {
    const parsed = new URL(tab.url);
    return cleanTitle ? `${cleanTitle} (${parsed.hostname})` : parsed.href;
  } catch {
    return cleanTitle || tab.url;
  }
}


type UnknownRecord = Record<string, unknown>;
type WorkspaceTrainingStateView = NonNullable<BootstrapData["workspaceTrainingState"]>;
type TrainingHandoffStateView = NonNullable<WorkspaceTrainingStateView["latestTrainingHandoff"]>;
type TrainingNextHopStateView = NonNullable<WorkspaceTrainingStateView["latestTrainingNextHop"]>;
type TrainingCardCandidateStateView = NonNullable<
  WorkspaceTrainingStateView["trainingCardCandidates"]
>[number];
type ActiveTrainingCardRoutingStateView = NonNullable<
  WorkspaceTrainingStateView["activeTrainingCardRouting"]
>;
type TrainingBlockedCardCandidateStateView = NonNullable<
  ActiveTrainingCardRoutingStateView["blockedCandidates"]
>[number];
type TrainingEventLedgerEntryStateView = NonNullable<
  WorkspaceTrainingStateView["trainingEventLedger"]
>[number];
type ReviewArtifactStateView = NonNullable<WorkspaceTrainingStateView["reviewArtifact"]>;
type ScenarioLabStateView = NonNullable<WorkspaceTrainingStateView["scenarioLab"]>;
type TheoryDrillStateView = NonNullable<WorkspaceTrainingStateView["theoryDrill"]>;
type TheoryDrillQuestionStateView = NonNullable<TheoryDrillStateView["questions"]>[number];

const COACH_SURFACE_NOISE_MARKERS = [
  "\uFFFD",
  "\u9227",
  "\u5053",
  "\u95B8",
  "\u9420",
  "\u5A11",
  "\u7F02",
  "\u6FDE",
  "\u745C",
  "\u7EF1",
  "\u9852",
  "\u9350",
] as const;

export function looksLikeCoachSurfaceNoise(value: string): boolean {
  if (!value) {
    return false;
  }
  if (/[\uE000-\uF8FF]/u.test(value)) {
    return true;
  }
  let markerHits = 0;
  for (const marker of COACH_SURFACE_NOISE_MARKERS) {
    if (value.includes(marker)) {
      markerHits += 1;
      if (markerHits >= 2) {
        return true;
      }
    }
  }
  return false;
}

export function formatTimestamp(value: string | undefined, emptyFallback = "Just now"): string {
  if (!value) {
    return emptyFallback;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function toComposerLanguage(value: string | undefined): ComposerLanguage | undefined {
  return isComposerLanguage(value) ? value : undefined;
}

export function normalizeConversationSourceView(
  value: string | undefined,
): ActiveWorkbenchView | undefined {
  return value === "coach" ||
    value === "plan" ||
    value === "resources" ||
    value === "training" ||
    value === "settings"
    ? value
    : undefined;
}

function pickLiteral<T extends string>(
  value: string | undefined,
  allowed: ReadonlySet<T>,
): T | undefined {
  return value !== undefined && allowed.has(value as T) ? (value as T) : undefined;
}

function pickLiteralOr<T extends string>(
  value: string | undefined,
  allowed: ReadonlySet<T>,
  fallback: T,
): T {
  return pickLiteral(value, allowed) ?? fallback;
}

const ARTIFACT_KINDS = new Set<ConversationArtifact['kind']>([
  'task',
  'plan',
  'evaluation',
  'idea_implementation',
  'project_idea',
  'project_adaptation',
  'principle',
  'review',
  'plan_update',
  'next_step',
]);
const REVIEW_SOURCES = new Set<BootstrapData['memory']['dueReviews'][number]['source']>([
  'mastery',
  'reflection',
  'plan',
]);
const REVIEW_SEVERITIES = new Set<BootstrapData['memory']['dueReviews'][number]['severity']>([
  'high',
  'medium',
]);
const REVIEW_SURFACE_MODES = new Set<NonNullable<BootstrapData['memory']['dueReviews'][number]['surfaceMode']>>([
  'due',
  'ahead',
  'digest',
]);
const COACHING_SCENARIOS = new Set<NonNullable<BootstrapData['coachingState']>['scenario']>([
  'onboarding',
  'idea_implementation',
  'project_idea',
  'project_adaptation',
  'project_sourcing',
  'principle',
  'review',
  'plan',
  'task',
  'next_task',
]);
const COACHING_MODES = new Set<NonNullable<BootstrapData['coachingState']>['answerMode']>([
  'balanced',
  'direct',
]);
const TEACHING_MODES = new Set<NonNullable<BootstrapData['teachingDecision']>['mode']>([
  'onboarding',
  'idea_implementation',
  'project_idea_mining',
  'project_adaptation',
  'planning',
  'concept_teaching',
  'engineering_challenge',
  'review_reflection',
  'project_sourcing',
  'principle_explanation',
  'scaffold',
  'balanced',
  'direct_rescue',
  'challenge',
  'reflection',
]);
const LEARNER_SIGNALS = new Set<NonNullable<BootstrapData['coachingState']>['learnerSignal']>([
  'blocked',
  'uncertain',
  'curious',
]);
const TONE_PROFILES = new Set<NonNullable<BootstrapData['teachingDecision']>['toneProfile']>([
  'guided_build',
  'proactive_coach',
  'steady_migration',
  'teaching_clarity',
  'review_loop',
  'concise_rescue',
]);
const TONES = new Set<NonNullable<BootstrapData['toneDecision']>['tone']>([
  'encouraging',
  'concise_rescue',
  'reflective',
]);
const VERBOSITY_BIASES = new Set<NonNullable<BootstrapData['toneDecision']>['verbosityBias']>([
  'short',
  'expanded',
]);
const URGENCY_LEVELS = new Set<NonNullable<BootstrapData['affectState']>['urgencyLevel']>(['low', 'high']);
const PROJECT_IDEA_KINDS = new Set<ProjectIdea['ideaKind']>([
  'refactor',
  'test',
  'architecture',
  'developer_experience',
]);
const FOLDER_ROLES = new Set<NonNullable<FirstLookSummary['folderRole']>>([
  'empty_new_project',
  'existing_engineering',
  'algorithm_model',
  'idea_scratchpad',
  'learning_materials',
  'mixed_uncertain',
]);
const PROJECT_TYPE_GUESSES = new Set<NonNullable<FirstLookSummary['projectTypeGuess']>>([
  'web_app',
  'api_service',
  'cli_tool',
  'library_package',
  'ml_model',
  'notebook_research',
  'mobile_app',
  'desktop_app',
  'embedded_iot',
  'data_pipeline',
  'monorepo',
  'documentation',
  'game',
  'config_dotfiles',
  'unknown',
]);
const SUGGESTED_ACTIONS = new Set<SuggestedAction['action']>([
  'plan',
  'next_task',
  'review',
  'hint',
  'retry_review',
  'task',
]);
const CONTEXT_DETAILS = new Set<'focused' | 'balanced' | 'full'>(['focused', 'balanced', 'full']);
const MEMORY_SCOPES = new Set<'project' | 'personal' | 'session'>(['project', 'personal', 'session']);
const WORKING_SET_MODES = new Set<'focused' | 'balanced' | 'broad'>(['focused', 'balanced', 'broad']);
const REVIEW_CADENCES = new Set<'light' | 'steady' | 'active'>(['light', 'steady', 'active']);
const REVIEW_REMINDER_MODES = new Set<'due' | 'ahead' | 'digest'>(['due', 'ahead', 'digest']);
const RESOURCE_KINDS = new Set<ResourceRecord['kind']>([
  'pdf',
  'epub',
  'docx',
  'pptx',
  'html',
  'image',
  'markdown',
  'text',
  'code',
  'url',
  'video',
]);
const RESOURCE_STATUSES = new Set<ResourceRecord['status']>(['ready', 'indexing', 'attention']);
const PREVIEW_TIERS = new Set<NonNullable<ResourceRecord['previewTier']>>([
  'rich',
  'converted',
  'metadata',
]);
const TRAINING_CANDIDATE_TYPES = new Set<NonNullable<TrainingHandoffStateView['candidateType']>>([
  'project_context_candidate',
  'resource_import_candidate',
  'evidence_candidate',
  'flash_candidate',
  'practice_candidate',
  'coach_visible_status',
  'micro_drill_prompt',
  'card_invocation',
]);
const TRAINING_CARD_TYPES = new Set<TrainingCardCandidateStateView['type']>(['practice', 'flash']);
const TRAINING_LEARNING_PHASES = new Set<NonNullable<TrainingHandoffStateView['learningPhase']>>([
  'learn',
  'try',
  'verify',
  'reflect',
  'return',
]);
const TRAINING_CONTINUE_INS = new Set<NonNullable<TrainingHandoffStateView['continueIn']>>([
  'chat',
  'training',
  'plan',
  'resources',
  'none',
]);
const TRAINING_NEXT_HOP_CANDIDATE_TYPES = new Set<NonNullable<TrainingNextHopStateView['candidateType']>>([
  'evidence_candidate',
  'flash_candidate',
  'practice_candidate',
]);
const TRAINING_PROJECT_SCOPES = new Set<NonNullable<TrainingNextHopStateView['projectScope']>>([
  'global',
  'current_project',
  'project_subplan',
  'sandbox',
  'unknown',
]);
const TRAINING_NEXT_HOP_CONTINUE_INS = new Set<NonNullable<TrainingNextHopStateView['continueIn']>>([
  'chat',
  'training',
  'plan',
]);
const TRAINING_NEXT_HOP_STATUSES = new Set<NonNullable<TrainingNextHopStateView['status']>>([
  'created',
  'surfaced',
  'accepted',
  'continued_in_chat',
  'verification_required',
  'reflection_required',
  'return_required',
  'dismissed',
  'deferred',
  'blocked',
  'expired',
  'archived',
]);
const TRAINING_RETURN_MODES = new Set<NonNullable<TrainingHandoffStateView['returnMode']>>([
  'result',
  'blocker',
  'verification_required',
  'reflection_required',
  'return_required',
]);

export const toArtifactKind = (v: string | undefined) => pickLiteralOr(v, ARTIFACT_KINDS, 'note');
export const toReviewSource = (v: string | undefined) => pickLiteralOr(v, REVIEW_SOURCES, 'weakness');
export const toReviewSeverity = (v: string | undefined) => pickLiteralOr(v, REVIEW_SEVERITIES, 'low');
export const toReviewSurfaceMode = (v: string | undefined) => pickLiteral(v, REVIEW_SURFACE_MODES);
export const toCoachingScenario = (v: string | undefined) => pickLiteralOr(v, COACHING_SCENARIOS, 'general');
export const toCoachingMode = (v: string | undefined) => pickLiteralOr(v, COACHING_MODES, 'guided');
export const toTeachingMode = (v: string | undefined) => pickLiteralOr(v, TEACHING_MODES, 'guided');
export const toLearnerSignal = (v: string | undefined) => pickLiteralOr(v, LEARNER_SIGNALS, 'steady');
export const toToneProfile = (v: string | undefined) => pickLiteralOr(v, TONE_PROFILES, 'steady');
export const toTone = (v: string | undefined) => pickLiteralOr(v, TONES, 'steady');
export const toVerbosityBias = (v: string | undefined) => pickLiteralOr(v, VERBOSITY_BIASES, 'medium');
export const toUrgencyLevel = (v: string | undefined) => pickLiteralOr(v, URGENCY_LEVELS, 'medium');
export const toProjectIdeaKind = (v: string | undefined) => pickLiteralOr(v, PROJECT_IDEA_KINDS, 'feature');
export const toFirstLookFolderRole = (v: string | undefined) =>
  pickLiteralOr(v, FOLDER_ROLES, 'mixed_uncertain');
export const toProjectTypeGuess = (v: string | undefined) =>
  pickLiteralOr(v, PROJECT_TYPE_GUESSES, 'unknown');
export const toSuggestedAction = (v: string | undefined) => pickLiteral(v, SUGGESTED_ACTIONS);
export const toContextDetail = (v: string | undefined) => pickLiteral(v, CONTEXT_DETAILS);
export const toMemoryScope = (v: string | undefined) => pickLiteral(v, MEMORY_SCOPES);
export const toWorkingSetMode = (v: string | undefined) => pickLiteral(v, WORKING_SET_MODES);
export const toReviewCadence = (v: string | undefined) => pickLiteral(v, REVIEW_CADENCES);
export const toReviewReminderMode = (v: string | undefined) => pickLiteral(v, REVIEW_REMINDER_MODES);
export const asResourceKind = (v: string | undefined) => pickLiteral(v, RESOURCE_KINDS);
export const asResourceStatus = (v: string | undefined) => pickLiteral(v, RESOURCE_STATUSES);
export const asPreviewTier = (v: string | undefined) => pickLiteral(v, PREVIEW_TIERS);
const toTrainingConversationCandidateType = (v: string | undefined) =>
  pickLiteral(v, TRAINING_CANDIDATE_TYPES);
const toTrainingCardType = (v: string | undefined) => pickLiteral(v, TRAINING_CARD_TYPES);
const toTrainingLearningPhase = (v: string | undefined) =>
  pickLiteral(v, TRAINING_LEARNING_PHASES);
const toTrainingContinueIn = (v: string | undefined) => pickLiteral(v, TRAINING_CONTINUE_INS);
const toTrainingNextHopCandidateType = (v: string | undefined) =>
  pickLiteral(v, TRAINING_NEXT_HOP_CANDIDATE_TYPES);
const toTrainingProjectScope = (v: string | undefined) => pickLiteral(v, TRAINING_PROJECT_SCOPES);
const toTrainingNextHopContinueIn = (v: string | undefined) =>
  pickLiteral(v, TRAINING_NEXT_HOP_CONTINUE_INS);
const toTrainingNextHopStatus = (v: string | undefined) =>
  pickLiteral(v, TRAINING_NEXT_HOP_STATUSES);
const toTrainingReturnMode = (v: string | undefined) => pickLiteral(v, TRAINING_RETURN_MODES);



export function toLinkedContext(value: unknown, splitPipe = false): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value
      .map((item) => asRawString(item))
      .filter((item): item is string => Boolean(splitPipe ? item?.trim() : item))
      .map((item) => (splitPipe ? item.trim() : item));
    return items.length > 0 ? items : undefined;
  }
  if (typeof value === "string") {
    if (splitPipe) {
      const trimmed = value.trim();
      if (!trimmed) return undefined;
      return trimmed.split("|").map((p) => p.trim()).filter(Boolean);
    }
    return [value];
  }
  return undefined;
}

export function mapArtifactKinds(value: unknown): ConversationArtifact["kind"][] | undefined {
  return Array.isArray(value)
    ? value.map((item) => toArtifactKind(asRawString(item))).filter(Boolean)
    : undefined;
}

export function mapSuggestedActionTypes(value: unknown): SuggestedAction["action"][] | undefined {
  return Array.isArray(value)
    ? (value.map((item) => toSuggestedAction(asRawString(item))).filter(Boolean) as SuggestedAction["action"][])
    : undefined;
}

export function mapSandboxPreview(
  value: unknown,
  fallback?: SandboxPreview,
  requirePath = false,
): SandboxPreview | undefined {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const path = asString(record.path) ?? fallback?.path ?? (requirePath ? undefined : "");
  if (path === undefined) {
    return fallback;
  }
  const structuredData =
    asRecord(record.structured_data) ??
    asRecord(record.structuredData) ??
    fallback?.structuredData;
  const metadata = asRecord(record.metadata) ?? fallback?.metadata;
  return {
    path,
    relativePath: asString(record.relative_path) ?? asString(record.relativePath) ?? fallback?.relativePath,
    title: asString(record.title) ?? fallback?.title,
    fileKind: asString(record.file_kind) ?? asString(record.fileKind) ?? fallback?.fileKind,
    previewTier: asString(record.preview_tier) ?? asString(record.previewTier) ?? fallback?.previewTier,
    previewKind: asString(record.preview_kind) ?? asString(record.previewKind) ?? fallback?.previewKind,
    languageHint: asString(record.language_hint) ?? asString(record.languageHint) ?? fallback?.languageHint,
    renderedFrom: asString(record.rendered_from) ?? asString(record.renderedFrom) ?? fallback?.renderedFrom,
    content: asString(record.content) ?? fallback?.content,
    excerpt: asString(record.excerpt) ?? fallback?.excerpt,
    html: asString(record.html) ?? fallback?.html,
    isBinary: asBoolean(record.is_binary) ?? asBoolean(record.isBinary) ?? fallback?.isBinary,
    isEditable: asBoolean(record.is_editable) ?? asBoolean(record.isEditable) ?? fallback?.isEditable,
    canNativeOpen: asBoolean(record.can_native_open) ?? asBoolean(record.canNativeOpen) ?? fallback?.canNativeOpen,
    structuredData,
    metadata,
    assetUri: asString(record.asset_uri) ?? asString(record.assetUri) ?? fallback?.assetUri,
  };
}

function mapFirstLookSummary(value: unknown): FirstLookSummary | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const folderRole = asRawString(record.folder_role) ?? asRawString(record.folderRole);
  const projectTypeGuess = asRawString(record.project_type_guess) ?? asRawString(record.projectTypeGuess);
  const confidence = asNumber(record.confidence);
  const whyThisGuess = asRawString(record.why_this_guess) ?? asRawString(record.whyThisGuess) ?? "";
  const entryPoints = asRawStringArray(record.entry_points ?? record.entryPoints) ?? [];
  const directoryAnchors = asRawStringArray(record.directory_anchors ?? record.directoryAnchors) ?? [];
  const coreModulesOrMaterials = asRawStringArray(record.core_modules_or_materials ?? record.coreModulesOrMaterials) ?? [];
  const riskZones = asRawStringArray(record.risk_zones ?? record.riskZones) ?? [];
  const trainingOpportunities = asRawStringArray(record.training_opportunities ?? record.trainingOpportunities) ?? [];
  const unknowns = asRawStringArray(record.unknowns) ?? [];
  const recommendedNextStep = asRawString(record.recommended_next_step) ?? asRawString(record.recommendedNextStep) ?? "";
  const classificationMethod = asRawString(record.classification_method) ?? asRawString(record.classificationMethod);
  const classifiedAt = asRawString(record.classified_at) ?? asRawString(record.classifiedAt) ?? "";
  if (
    !folderRole && !projectTypeGuess && confidence === undefined && !whyThisGuess &&
    entryPoints.length === 0 && directoryAnchors.length === 0 &&
    coreModulesOrMaterials.length === 0 && riskZones.length === 0 &&
    trainingOpportunities.length === 0 && unknowns.length === 0 &&
    !recommendedNextStep && !classificationMethod && !classifiedAt
  ) {
    return undefined;
  }
  return {
    folderRole: toFirstLookFolderRole(folderRole),
    projectTypeGuess: toProjectTypeGuess(projectTypeGuess),
    confidence: confidence ?? 0,
    whyThisGuess,
    entryPoints,
    directoryAnchors,
    coreModulesOrMaterials,
    riskZones,
    trainingOpportunities,
    unknowns,
    recommendedNextStep,
    classificationMethod: classificationMethod === "llm_enhanced" ? "llm_enhanced" : "heuristic",
    classifiedAt: classifiedAt || new Date().toISOString(),
  };
}

export function mapWorkspaceUnderstanding(raw: unknown): WorkspaceUnderstandingSnapshot | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const firstLookSummary = mapFirstLookSummary(record.first_look_summary ?? record.firstLookSummary);
  const repoSummary = asRawString(record.repo_summary ?? record.repoSummary) ?? "";
  const resourceBrief = asRawString(record.resource_brief ?? record.resourceBrief) ?? "";
  const entryPoints = asRawStringArray(record.entry_points ?? record.entryPoints) ?? [];
  const featureLanes = asRawStringArray(record.feature_lanes ?? record.featureLanes) ?? [];
  const riskZones = asRawStringArray(record.risk_zones ?? record.riskZones) ?? [];
  const trainingOpportunities = asRawStringArray(record.training_opportunities ?? record.trainingOpportunities) ?? [];
  if (
    !repoSummary && !resourceBrief && entryPoints.length === 0 &&
    featureLanes.length === 0 && riskZones.length === 0 &&
    trainingOpportunities.length === 0 && !firstLookSummary
  ) {
    return undefined;
  }
  return {
    repoSummary,
    entryPoints,
    featureLanes,
    riskZones,
    trainingOpportunities,
    resourceBrief,
    ...(firstLookSummary ? { firstLookSummary } : {}),
    updatedAt: asRawString(record.updated_at ?? record.updatedAt) ?? "",
  };
}

export function mapImplementationGuide(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
): ImplementationGuide | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const ideaSummary = asRawString(record.idea_summary ?? record.ideaSummary);
  if (ideaSummary === undefined && normalizeText === asRawString) {
    return undefined;
  }
  return {
    ideaSummary: ideaSummary ?? "",
    scopeBoundary: asRawString(record.scope_boundary ?? record.scopeBoundary) ?? "",
    mvpDefinition: asRawString(record.mvp_definition ?? record.mvpDefinition) ?? "",
    currentStep: normalizeText(record.current_step ?? record.currentStep) ?? "",
    nextSteps: asRawStringArray(record.next_steps ?? record.nextSteps) ?? [],
    validationStrategy: asRawStringArray(record.validation_strategy ?? record.validationStrategy) ?? [],
    openQuestions: asRawStringArray(record.open_questions ?? record.openQuestions) ?? [],
    codebaseEntryPoints: asRawStringArray(record.codebase_entry_points ?? record.codebaseEntryPoints),
    riskNotes: asRawStringArray(record.risk_notes ?? record.riskNotes),
    teachingGoal: normalizeText(record.teaching_goal ?? record.teachingGoal),
    successSignal: asRawString(record.success_signal ?? record.successSignal),
    fallbackStep: normalizeText(record.fallback_step ?? record.fallbackStep),
  };
}

export function mapProjectIdeas(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
): ProjectIdea[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ideas = raw
    .map((entry, index): ProjectIdea | undefined => {
      const r = asRecord(entry);
      if (!r) return undefined;
      const title = asRawString(r.title);
      if (!title && normalizeText === asRawString) return undefined;
      return {
        id: asRawString(r.id) ?? `project-idea-${index + 1}`,
        title: title ?? "Project idea",
        summary: normalizeText(r.summary) ?? "",
        sourceArea: asRawString(r.source_area ?? r.sourceArea) ?? "",
        ideaKind: toProjectIdeaKind(asRawString(r.idea_kind ?? r.ideaKind)),
        learningValue: asRawString(r.learning_value ?? r.learningValue) ?? "",
        engineeringValue: asRawString(r.engineering_value ?? r.engineeringValue) ?? "",
        difficulty: asRawString(r.difficulty) ?? "",
        suggestedScope: asRawString(r.suggested_scope ?? r.suggestedScope) ?? "",
        firstStep: asRawString(r.first_step ?? r.firstStep) ?? "",
        acceptanceSignals: asRawStringArray(r.acceptance_signals ?? r.acceptanceSignals) ?? [],
        whyNow: normalizeText(r.why_now ?? r.whyNow) ?? "",
      };
    })
    .filter((item): item is ProjectIdea => item !== undefined);
  return ideas.length > 0 ? ideas : undefined;
}

export function mapProjectAdaptationGuide(raw: unknown): ProjectAdaptationGuide | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  return {
    targetOutcome: asRawString(record.target_outcome ?? record.targetOutcome) ?? "",
    currentConstraints: asRawStringArray(record.current_constraints ?? record.currentConstraints) ?? [],
    affectedAreas: asRawStringArray(record.affected_areas ?? record.affectedAreas) ?? [],
    preserveAreas: asRawStringArray(record.preserve_areas ?? record.preserveAreas) ?? [],
    firstMigrationStep: asRawString(record.first_migration_step ?? record.firstMigrationStep) ?? "",
    migrationSequence: asRawStringArray(record.migration_sequence ?? record.migrationSequence) ?? [],
    validationCheckpoints: asRawStringArray(record.validation_checkpoints ?? record.validationCheckpoints) ?? [],
    rollbackNotes: asRawStringArray(record.rollback_notes ?? record.rollbackNotes) ?? [],
  };
}

export function mapPrincipleNote(raw: unknown): PrincipleNote | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  return {
    currentPrinciple: asRawString(record.current_principle ?? record.currentPrinciple ?? record.principle) ?? "",
    whyItMatters: asRawString(record.why_it_matters ?? record.whyItMatters ?? record.why_this_approach) ?? "",
    commonMistake: asRawString(record.common_mistake ?? record.commonMistake ?? record.common_wrong_intuition) ?? "",
    applyNow: asRawString(record.apply_now ?? record.applyNow ?? record.follow_up_exercise) ?? "",
    transferTargets: asRawStringArray(record.transfer_targets ?? record.transferTargets ?? record.related_checks) ?? [],
    concreteAnchor: asRawString(record.concrete_anchor ?? record.concreteAnchor) ?? "",
    transferableLesson: asRawString(record.transferable_lesson ?? record.transferableLesson ?? record.transfer_lesson) ?? "",
    relatedChecks: asRawStringArray(record.related_checks ?? record.relatedChecks) ?? [],
    sourceAssetTitle: asRawString(record.source_asset_title ?? record.sourceAssetTitle) ?? "",
  };
}

export function mapCoachingState(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
): CoachingState | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const scenario = asRawString(record.scenario);
  return {
    scenario:
      scenario === "remote_workspace" || scenario === "debug_loop" || scenario === "function_guidance"
        ? scenario
        : toCoachingScenario(scenario),
    answerMode: toCoachingMode(asRawString(record.answer_mode ?? record.answerMode)),
    learnerSignal: toLearnerSignal(asRawString(record.learner_signal ?? record.learnerSignal)),
    summary: normalizeText(record.summary) ?? "",
    nextStep: normalizeText(record.next_step ?? record.nextStep) ?? "",
    encouragement: normalizeText(record.encouragement) ?? "",
    interventionStrategy: normalizeText(record.intervention_strategy ?? record.interventionStrategy),
    teachingGoal: normalizeText(record.teaching_goal ?? record.teachingGoal),
    resumeThread: normalizeText(record.resume_thread ?? record.resumeThread),
    decision: asRawString(record.decision),
    blocker: normalizeText(record.blocker),
    teachingNote: normalizeText(record.teaching_note ?? record.teachingNote),
    confidence: asRawString(record.confidence),
    evidence: asRawStringArray(record.evidence),
    supportStrategy: normalizeText(record.support_strategy ?? record.supportStrategy),
    updatedAt: asRawString(record.updated_at ?? record.updatedAt) ?? new Date().toISOString(),
  };
}

export function mapCoachTurn(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
): CoachTurnSummary | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const summary = normalizeText(record.summary);
  const nextStep = normalizeText(record.next_step ?? record.nextStep);
  if (normalizeText === asRawString && !summary && !nextStep) return undefined;
  const scenario = asRawString(record.scenario);
  return {
    scenario:
      scenario === "remote_workspace" || scenario === "debug_loop" || scenario === "function_guidance"
        ? scenario
        : toCoachingScenario(scenario),
    learnerSignal: toLearnerSignal(asRawString(record.learner_signal ?? record.learnerSignal)),
    summary: summary ?? "",
    nextStep: nextStep ?? "",
    encouragement: normalizeText(record.encouragement),
    interventionStrategy: normalizeText(record.intervention_strategy ?? record.interventionStrategy),
    teachingGoal: normalizeText(record.teaching_goal ?? record.teachingGoal),
    resumeThread: normalizeText(record.resume_thread ?? record.resumeThread),
    decision: asRawString(record.decision),
    blocker: normalizeText(record.blocker),
    teachingNote: normalizeText(record.teaching_note ?? record.teachingNote),
    confidence: asRawString(record.confidence),
    evidence: asRawStringArray(record.evidence),
    supportStrategy: normalizeText(record.support_strategy ?? record.supportStrategy),
    decisionReason: asRawString(record.decision_reason ?? record.decisionReason),
    tone: toTone(asRawString(record.tone)),
    verbosityBias: toVerbosityBias(asRawString(record.verbosity_bias ?? record.verbosityBias)),
    activeStage: asRawString(record.active_stage ?? record.activeStage),
    activeTask: asRawString(record.active_task ?? record.activeTask),
    dueReviewCount: asNumber(record.due_review_count ?? record.dueReviewCount),
    reviewQueueSummary: normalizeText(record.review_queue_summary ?? record.reviewQueueSummary),
    failingChecks: asRawStringArray(record.failing_checks ?? record.failingChecks) ?? [],
    artifactKinds: mapArtifactKinds(record.artifact_kinds ?? record.artifactKinds),
    suggestedActionTypes: mapSuggestedActionTypes(record.suggested_action_types ?? record.suggestedActionTypes),
    backgroundMode: "embedded",
    ...(typeof (record.requires_confirmation ?? record.requiresConfirmation) === "boolean"
      ? { requiresConfirmation: Boolean(record.requires_confirmation ?? record.requiresConfirmation) }
      : {}),
  };
}

export function mapCoachFocus(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
): CoachFocusView | undefined {
  const source = asRecord(value);
  const focus = asRecord(source?.coach_focus ?? value);
  if (!focus) return undefined;
  const scenario = asRawString(focus.scenario);
  const relStage = asRawString(focus.relationship_stage ?? focus.relationshipStage);
  return {
    currentFocus: normalizeText(focus.current_focus ?? focus.currentFocus),
    reviewRhythm: normalizeText(focus.review_rhythm ?? focus.reviewRhythm),
    nextStep: normalizeText(focus.next_step ?? focus.nextStep),
    activeStage: asRawString(focus.active_stage ?? focus.activeStage),
    activeTask: asRawString(focus.active_task ?? focus.activeTask),
    scenario:
      scenario === "remote_workspace" || scenario === "debug_loop" || scenario === "function_guidance"
        ? scenario
        : toCoachingScenario(scenario),
    relationshipStage: relStage === "active" || relStage === "intake" ? relStage : undefined,
    firstTurnPriority: asRawString(focus.first_turn_priority ?? focus.firstTurnPriority),
    strategyPreferenceSummary: normalizeText(focus.strategy_preference_summary ?? focus.strategyPreferenceSummary),
    continuitySummary: normalizeText(focus.continuity_summary ?? focus.continuitySummary),
    recentTeachingSignals: asRawStringArray(focus.recent_teaching_signals ?? focus.recentTeachingSignals) ?? [],
    teachingObservations: asRawStringArray(focus.teaching_observations ?? focus.teachingObservations) ?? [],
    recentWins: asRawStringArray(focus.recent_wins ?? focus.recentWins) ?? [],
    dueReviewCount: asNumber(focus.due_review_count ?? focus.dueReviewCount),
    language: asRawString(focus.language),
  };
}

export function mapPlanRuntimeStatus(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
): PlanRuntimeStatus | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const currentStage = asRecord(record.current_stage ?? record.currentStage);
  const currentMainThread = asRecord(record.current_main_thread ?? record.currentMainThread);
  const coachJudgment = asRecord(record.coach_judgment ?? record.coachJudgment);
  const rawReviewPoints = record.review_points ?? record.reviewPoints;
  const reviewPoints: PlanRuntimeReviewPoint[] = Array.isArray(rawReviewPoints)
    ? rawReviewPoints
        .map((point): PlanRuntimeReviewPoint | undefined => {
          const r = asRecord(point);
          if (!r) return undefined;
          const concept = asRawString(r.concept);
          if (!concept && normalizeText === asRawString) return undefined;
          const severityRaw = asRawString(r.severity);
          const severity: "low" | "medium" | "high" | undefined =
            severityRaw === "low" || severityRaw === "medium" || severityRaw === "high"
              ? severityRaw
              : undefined;
          return {
            concept: concept ?? "",
            reason: asRawString(r.reason) ?? "",
            severity,
            dueAt: asRawString(r.due_at ?? r.dueAt),
            source: asRawString(r.source),
            surfaceMode: toReviewSurfaceMode(asRawString(r.surface_mode ?? r.surfaceMode)),
            taskHint: asRawString(r.task_hint ?? r.taskHint),
            focusArea: asRawString(r.focus_area ?? r.focusArea),
            linkedContext: toLinkedContext(r.linked_context ?? r.linkedContext, true),
            intervalDays: asNumber(r.interval_days ?? r.intervalDays),
            masteryScore: asNumber(r.mastery_score ?? r.masteryScore),
          };
        })
        .filter((p): p is PlanRuntimeReviewPoint => p !== undefined)
    : [];
  return {
    ...(currentStage
      ? {
          currentStage: {
            id: asRawString(currentStage.id),
            title: asRawString(currentStage.title),
            goal: asRawString(currentStage.goal),
            status: asRawString(currentStage.status),
          },
        }
      : {}),
    ...(currentMainThread
      ? {
          currentMainThread: {
            scenario: asRawString(currentMainThread.scenario),
            focusArea: normalizeText(currentMainThread.focus_area ?? currentMainThread.focusArea),
            summary: normalizeText(currentMainThread.summary),
            nextStep: normalizeText(currentMainThread.next_step ?? currentMainThread.nextStep),
            blocker: normalizeText(currentMainThread.blocker),
            currentStep: normalizeText(currentMainThread.current_step ?? currentMainThread.currentStep),
            whyNow: normalizeText(currentMainThread.why_now ?? currentMainThread.whyNow),
            verifyMethod: asRawStringArray(currentMainThread.verify_method ?? currentMainThread.verifyMethod),
            blockedReason:
              normalizeText(currentMainThread.blocked_reason ?? currentMainThread.blockedReason) ??
              normalizeText(currentMainThread.blocker),
            nextAfterCurrent: normalizeText(currentMainThread.next_after_current ?? currentMainThread.nextAfterCurrent),
            verifiedResult: normalizeText(currentMainThread.verified_result ?? currentMainThread.verifiedResult),
          },
        }
      : {}),
    reviewPoints,
    ...(coachJudgment
      ? {
          coachJudgment: {
            summary: normalizeText(coachJudgment.summary),
            teachingGoal: normalizeText(coachJudgment.teaching_goal ?? coachJudgment.teachingGoal),
            interventionStrategy: asRawString(coachJudgment.intervention_strategy ?? coachJudgment.interventionStrategy),
            supportStrategy: normalizeText(coachJudgment.support_strategy ?? coachJudgment.supportStrategy),
            resumeThread: normalizeText(coachJudgment.resume_thread ?? coachJudgment.resumeThread),
          },
        }
      : {}),
    nextStepHint: normalizeNextStepHint(record.next_step_hint ?? record.nextStepHint),
    nextTrainingAction: asRawString(record.next_training_action ?? record.nextTrainingAction),
    reviewQueueSummary: normalizeText(record.review_queue_summary ?? record.reviewQueueSummary),
    nextReviewDue: normalizeText(record.next_review_due ?? record.nextReviewDue),
    currentStageId: asRawString(record.current_stage_id ?? record.currentStageId),
    currentStep:
      normalizeText(record.current_step ?? record.currentStep) ??
      normalizeText(currentMainThread?.current_step ?? currentMainThread?.currentStep),
    whyNow:
      normalizeText(record.why_now ?? record.whyNow) ??
      normalizeText(currentMainThread?.why_now ?? currentMainThread?.whyNow),
    verifyMethod:
      asRawStringArray(record.verify_method ?? record.verifyMethod) ??
      asRawStringArray(currentMainThread?.verify_method ?? currentMainThread?.verifyMethod),
    blockedReason:
      normalizeText(record.blocked_reason ?? record.blockedReason) ??
      normalizeText(currentMainThread?.blocked_reason ?? currentMainThread?.blockedReason) ??
      normalizeText(currentMainThread?.blocker),
    nextAfterCurrent:
      normalizeText(record.next_after_current ?? record.nextAfterCurrent) ??
      normalizeText(currentMainThread?.next_after_current ?? currentMainThread?.nextAfterCurrent),
    recovered: asBoolean(record.recovered),
    resumeState:
      normalizePlanRuntimeResumeState(record.resume_state ?? record.resumeState) ??
      (record.recovered === true ? "interrupted" : undefined),
    requestId: asRawString(record.request_id ?? record.requestId),
    revision: asNumber(record.revision),
  };
}

export function mapActiveThread(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
): ActiveThread | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  return {
    scenario: asRawString(record.scenario),
    focusArea: normalizeText(record.focus_area ?? record.focusArea),
    summary: normalizeText(record.summary),
    nextStep: normalizeText(record.next_step ?? record.nextStep),
    blocker: normalizeText(record.blocker),
    verifiedResult: normalizeText(record.verified_result ?? record.verifiedResult),
    decision: asRawString(record.decision),
    teachingNote: normalizeText(record.teaching_note ?? record.teachingNote),
    confidence: asRawString(record.confidence),
    evidence: asRawStringArray(record.evidence),
    updatedAt: asRawString(record.updated_at ?? record.updatedAt),
  };
}

function mapMessageImagePreviews(value: unknown): ConversationMessage["imagePreviews"] {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const previews: NonNullable<ConversationMessage["imagePreviews"]> = [];
  for (const item of value) {
    const record = asRecord(item);
    const id = asRawString(record?.id);
    const mimeType = asRawString(record?.mime_type ?? record?.mimeType);
    const dataUrl = asRawString(record?.data_url ?? record?.dataUrl);
    if (!id || !mimeType || !dataUrl) continue;
    if (!/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(dataUrl)) continue;
    const name = asRawString(record?.name);
    previews.push({ id, mimeType, dataUrl, ...(name ? { name } : {}) });
  }
  return previews.length > 0 ? previews : undefined;
}

function mapMessageArtifacts(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined,
): ConversationArtifact[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const artifacts: ConversationArtifact[] = value
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      kind: toArtifactKind(asRawString(item.kind)),
      title: asRawString(item.title) ?? "Artifact",
      summary: normalizeText(item.summary),
      content: asRawString(item.content),
      bullets: asRawStringArray(item.bullets) ?? [],
      teaser: asRawString(item.teaser),
      recommendedAction: toSuggestedAction(asRawString(item.recommended_action ?? item.recommendedAction)),
      rationale: asRawString(item.rationale),
      focusArea: normalizeText(item.focus_area ?? item.focusArea),
      verification: asRawStringArray(item.verification) ?? [],
      metadata: asRecord(item.metadata),
    }));
  return artifacts.length > 0 ? artifacts : undefined;
}

function buildMessageSupport(
  metadata: Record<string, unknown> | undefined,
  normalizeText: (v: unknown) => string | undefined,
): ConversationMessage["support"] {
  if (!metadata) return undefined;
  const coachFocus = asRecord(metadata.coach_focus);
  if (!coachFocus) return undefined;
  const lines = [
    normalizeText(coachFocus.current_focus) ? `Current focus: ${normalizeText(coachFocus.current_focus)}` : undefined,
    normalizeText(coachFocus.next_step) ? `Next step: ${normalizeText(coachFocus.next_step)}` : undefined,
    normalizeText(coachFocus.review_rhythm) ? `Review rhythm: ${normalizeText(coachFocus.review_rhythm)}` : undefined,
  ].filter((line): line is string => Boolean(line));
  return lines.length > 0 ? { preview: lines[0], lines } : undefined;
}

export function mapConversationMessage(
  raw: unknown,
  index: number,
  options?: { previewMode?: boolean; normalizeText?: (v: unknown) => string | undefined },
): ConversationMessage {
  const record = asRecord(raw);
  const metadata = asRecord(record?.metadata);
  const roleRaw = asString(record?.role);
  const role: ConversationMessage["role"] =
    roleRaw === "user" || roleRaw === "system" ? roleRaw : "assistant";
  const body =
    (typeof record?.body === "string" ? record.body : undefined) ??
    asRawString(record?.content) ??
    "";
  const normalizeText = options?.normalizeText ?? asRawString;
  const createdAt = asRawString(record?.created_at);
  const rawTimestamp = asString(record?.timestamp);
  const timestamp = options?.previewMode
    ? formatTimestamp(createdAt ?? rawTimestamp)
    : rawTimestamp ?? createdAt ?? "";
  const sourceView = normalizeConversationSourceView(asRawString(metadata?.active_view));
  const durationMs = asNumber(metadata?.duration_ms ?? metadata?.durationMs);
  const parts = metadata ? normalizeTrainerMessageParts(metadata.parts) : undefined;
  const artifacts = mapMessageArtifacts(metadata?.artifacts, normalizeText);
  const imagePreviews = mapMessageImagePreviews(metadata?.image_previews);
  const researchPreparation = mapResearchPreparation(metadata?.research_preparation);
  const support = buildMessageSupport(metadata, normalizeText);
  return {
    id: asString(record?.id) ?? asString(record?.message_id) ?? `${options?.previewMode ? "message" : "msg"}-${index + 1}`,
    role,
    author:
      asString(record?.author) ??
      (role === "user" ? (options?.previewMode ? "" : "You") : role === "system" ? "System" : "Trainer"),
    body,
    timestamp,
    ...(sourceView ? { sourceView } : {}),
    sourceResourceIds: asStringArray(
      record?.sourceResourceIds ?? record?.source_resource_ids ?? metadata?.resource_ids,
    ),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(researchPreparation ? { researchPreparation } : {}),
    ...(parts ? { parts } : {}),
    ...(imagePreviews ? { imagePreviews } : {}),
    ...(artifacts ? { artifacts } : {}),
    contextNote: asString(record?.contextNote ?? record?.context_note ?? metadata?.context_note),
    sourceNote: asString(record?.sourceNote ?? record?.source_note ?? metadata?.source_note),
    ...(support ? { support } : {}),
  };
}

function normalizeFreshnessValue(value: string | undefined): ResourceRecord["freshness"] {
  return value === "fresh" || value === "stale" || value === "unknown" ? value : undefined;
}

function mapResourceRecord(raw: unknown, index: number, isSearchHit = false): ResourceRecord | undefined {
  const item = asRecord(raw);
  if (!item) {
    return isSearchHit
      ? undefined
      : { id: `resource-${index + 1}`, title: "Resource", kind: "url", status: "ready", summary: "" };
  }
  const id = asRawString(item.id ?? item.resource_id ?? item.resourceId);
  const title = asRawString(item.title ?? item.name ?? item.resource_title ?? item.resourceTitle);
  if (isSearchHit && (!id || !title)) return undefined;
  const parseStatus = asRawString(item.parse_status ?? item.parseStatus);
  const indexStatus = asRawString(item.index_status ?? item.indexStatus ?? item.index_state ?? item.indexState);
  const explicitStatus = asResourceStatus(asRawString(item.status));
  const status: ResourceRecord["status"] =
    explicitStatus ??
    (parseStatus === "failed" || indexStatus === "failed"
      ? "attention"
      : (parseStatus && parseStatus !== "parsed") || (indexStatus && indexStatus !== "indexed" && indexStatus !== "ready")
        ? "indexing"
        : indexStatus === "indexing" || parseStatus === "parsing"
          ? "indexing"
          : "ready");
  const kindRaw = asRawString(item.kind ?? item.resource_kind ?? (isSearchHit ? item.preview_kind ?? item.previewKind : undefined));
  const kind = asResourceKind(kindRaw) ?? (isSearchHit ? "text" : "url");
  return {
    id: id ?? `resource-${index + 1}`,
    title: title ?? "Resource",
    kind,
    status,
    summary: asRawString(item.summary ?? item.excerpt ?? item.match_summary ?? item.matchSummary) ?? "",
    source: asRawString(item.source ?? item.path ?? item.url),
    canonicalSource: asRawString(item.canonicalSource ?? item.canonical_source),
    collectionPath: asRawString(item.collectionPath ?? item.collection_path),
    collectionRoot: asRawString(item.collectionRoot ?? item.collection_root),
    sourceType: asRawString(item.sourceType ?? item.source_type),
    fileType: asRawString(item.fileType ?? item.file_type),
    projectScope: asRawString(item.projectScope ?? item.project_scope),
    sandboxPath: asRawString(item.sandboxPath ?? item.sandbox_path),
    sandboxOrigin: asRawString(item.sandboxOrigin ?? item.sandbox_origin),
    sandboxSyncedAt: asRawString(item.sandboxSyncedAt ?? item.sandbox_synced_at),
    sandboxDirty: asBoolean(item.sandboxDirty ?? item.sandbox_dirty),
    trustState: asRawString(item.trustState ?? item.trust_state),
    trustScore: asNumber(item.trustScore ?? item.trust_score),
    freshness: normalizeFreshnessValue(asRawString(item.freshness)),
    indexState: indexStatus ?? asRawString(item.indexState ?? item.index_state),
    citationId: asRawString(item.citationId ?? item.citation_id),
    versionId: asRawString(item.versionId ?? item.version_id),
    contentHash: asRawString(item.contentHash ?? item.content_hash),
    previewTier: asPreviewTier(asRawString(item.previewTier ?? item.preview_tier)),
    previewKind: asRawString(item.previewKind ?? item.preview_kind),
    rankScore: asNumber(item.rankScore ?? item.rank_score),
    rankReasons: asRawStringArray(item.rankReasons ?? item.rank_reasons),
    matchSummary: asRawString(item.matchSummary ?? item.match_summary),
    canInjectTrainingCard: asBoolean(item.canInjectTrainingCard ?? item.can_inject_training_card),
    qualityFlags: asRawStringArray(item.qualityFlags ?? item.quality_flags),
    tags: asRawStringArray(item.tags),
    warnings: asRawStringArray(item.warnings),
    sourceItems: asRawStringArray(item.sourceItems ?? item.source_items),
    extractedArtifactPath: asRawString(item.extractedArtifactPath ?? item.extracted_artifact_path),
    updatedAt: asRawString(item.updatedAt ?? item.updated_at),
  };
}

export function mapResourceSearchResult(
  value: unknown,
  fallbackQuery: string,
  requestId?: string,
): ResourceSearchState {
  const record = asRecord(value);
  const rawHits = Array.isArray(record?.hits)
    ? record.hits
    : Array.isArray(record?.results)
      ? record.results
      : [];
  const hits = rawHits
    .map((item, idx) => mapResourceRecord(item, idx, true))
    .filter((item): item is ResourceRecord => Boolean(item));
  const filters: Record<string, string> = {};
  const rawFilters = asRecord(record?.filters);
  if (rawFilters) {
    for (const [key, rawValue] of Object.entries(rawFilters)) {
      if (typeof rawValue === "string" && rawValue.trim()) {
        filters[key] = rawValue.trim();
      }
    }
  }
  return {
    ...(requestId ? { requestId } : {}),
    workspaceId: asRawString(record?.workspace_id ?? record?.workspaceId),
    query: asRawString(record?.query) ?? fallbackQuery,
    total: asNumber(record?.total) ?? hits.length,
    rankingStrategy: asRawString(record?.ranking_strategy ?? record?.rankingStrategy) ?? "lexical_first",
    filters,
    hits,
  };
}

function mapMemoryWorkspaceRecord(
  value: unknown,
  humanCentric: ReturnType<typeof extractHumanCentricSnapshotState>,
  options: Pick<MapSidecarSnapshotOptions, "workspaceId" | "workspaceName" | "previewMode">,
): NonNullable<BootstrapData["memory"]["workspace"]> {
  const memoryWorkspaceRaw = asRecord(value);
  const rawWorkspaceId = asRawString(memoryWorkspaceRaw?.workspace_id ?? memoryWorkspaceRaw?.workspaceId)?.trim();
  const scopedWorkspaceId = rawWorkspaceId || options.workspaceId;
  const responseLanguage = toComposerLanguage(
    humanCentric.globalUserProfile?.responseLanguage ??
      asString(memoryWorkspaceRaw?.response_language ?? memoryWorkspaceRaw?.responseLanguage),
  );
  const coachDefaultsRaw = asRecord(memoryWorkspaceRaw?.coach_defaults ?? memoryWorkspaceRaw?.coachDefaults);
  const hasFlatDefaults =
    !options.previewMode ||
    Boolean(
      coachDefaultsRaw ||
        memoryWorkspaceRaw?.memory_scope ||
        memoryWorkspaceRaw?.working_set_mode ||
        memoryWorkspaceRaw?.review_cadence ||
        memoryWorkspaceRaw?.review_reminder_mode,
    );
  const togglesRaw = asRecord(
    coachDefaultsRaw?.workspace_memory_toggles ??
      coachDefaultsRaw?.workspaceMemoryToggles ??
      memoryWorkspaceRaw?.workspace_memory_toggles,
  );
  const customSkillsFromWorkspace = normalizeTrainerCustomSkills(
    coachDefaultsRaw?.custom_skills ?? coachDefaultsRaw?.customSkills,
  );
  const mergedCustomSkills = humanCentric.globalUserProfile?.customSkills ?? customSkillsFromWorkspace;
  const coachDefaults: CoachDefaults | undefined = hasFlatDefaults
    ? {
        memoryScope:
          toMemoryScope(
            asString(
              coachDefaultsRaw?.memory_scope ??
                coachDefaultsRaw?.memoryScope ??
                memoryWorkspaceRaw?.memory_scope,
            ),
          ) ?? "personal",
        workingSetMode:
          toWorkingSetMode(
            asString(
              coachDefaultsRaw?.working_set_mode ??
                coachDefaultsRaw?.workingSetMode ??
                memoryWorkspaceRaw?.working_set_mode,
            ),
          ) ?? "balanced",
        reviewCadence:
          toReviewCadence(
            asString(
              coachDefaultsRaw?.review_cadence ??
                coachDefaultsRaw?.reviewCadence ??
                memoryWorkspaceRaw?.review_cadence,
            ),
          ) ?? "steady",
        reviewReminderMode:
          toReviewReminderMode(
            asString(
              coachDefaultsRaw?.review_reminder_mode ??
                coachDefaultsRaw?.reviewReminderMode ??
                memoryWorkspaceRaw?.review_reminder_mode,
            ),
          ) ?? "due",
        workspaceMemoryToggles: togglesRaw
          ? {
              decisions: asBoolean(togglesRaw.decisions) ?? true,
              patterns: asBoolean(togglesRaw.patterns) ?? true,
              resources: asBoolean(togglesRaw.resources) ?? true,
            }
          : { decisions: true, patterns: true, resources: true },
        ...(mergedCustomSkills !== undefined ? { customSkills: mergedCustomSkills } : {}),
      }
    : undefined;

  const rawPlanRuntime = memoryWorkspaceRaw?.latest_plan_runtime ?? memoryWorkspaceRaw?.latestPlanRuntime;
  const rawProviderCap = normalizeProviderCapabilityRecovery(
    memoryWorkspaceRaw?.latest_provider_capability ?? memoryWorkspaceRaw?.latestProviderCapability,
  );
  const rawStreamingCheckpoint =
    memoryWorkspaceRaw?.latest_streaming_checkpoint ?? memoryWorkspaceRaw?.latestStreamingCheckpoint;
  const answerModeRaw = asString(memoryWorkspaceRaw?.answer_mode ?? memoryWorkspaceRaw?.answerMode);

  return {
    workspaceId: scopedWorkspaceId,
    ...(!options.previewMode
      ? {
          windowTrusted: true,
          trainerWorkspace: {
            status: "managed" as const,
            projectId: scopedWorkspaceId,
            projectName: options.workspaceName,
          },
        }
      : {}),
    ...(responseLanguage ? { responseLanguage } : {}),
    ...(answerModeRaw ? { answerMode: normalizeCoachAnswerMode(answerModeRaw) } : {}),
    ...(asBoolean(memoryWorkspaceRaw?.follow_current_file) !== undefined
      ? { followCurrentFile: asBoolean(memoryWorkspaceRaw?.follow_current_file) }
      : {}),
    ...(toContextDetail(asString(memoryWorkspaceRaw?.context_detail))
      ? { contextDetail: toContextDetail(asString(memoryWorkspaceRaw?.context_detail)) }
      : {}),
    ...(asBoolean(memoryWorkspaceRaw?.include_current_file) !== undefined
      ? { includeCurrentFile: asBoolean(memoryWorkspaceRaw?.include_current_file) }
      : {}),
    ...(asBoolean(memoryWorkspaceRaw?.include_selection) !== undefined
      ? { includeSelection: asBoolean(memoryWorkspaceRaw?.include_selection) }
      : {}),
    ...(asBoolean(memoryWorkspaceRaw?.include_diagnostics) !== undefined
      ? { includeDiagnostics: asBoolean(memoryWorkspaceRaw?.include_diagnostics) }
      : {}),
    ...(asBoolean(memoryWorkspaceRaw?.include_related_files) !== undefined
      ? { includeRelatedFiles: asBoolean(memoryWorkspaceRaw?.include_related_files) }
      : {}),
    ...(coachDefaults ? { coachDefaults } : {}),
    ...(asString(memoryWorkspaceRaw?.learner_name ?? memoryWorkspaceRaw?.learnerName)
      ? { learnerName: asString(memoryWorkspaceRaw?.learner_name ?? memoryWorkspaceRaw?.learnerName) }
      : {}),
    ...(humanCentric.projectProfileOverride?.projectContext ||
    asString(memoryWorkspaceRaw?.project_context ?? memoryWorkspaceRaw?.projectContext)
      ? {
          projectContext:
            humanCentric.projectProfileOverride?.projectContext ??
            asString(memoryWorkspaceRaw?.project_context ?? memoryWorkspaceRaw?.projectContext),
        }
      : {}),
    ...(asRawString(memoryWorkspaceRaw?.preferred_rhythm ?? memoryWorkspaceRaw?.preferredRhythm)
      ? { preferredRhythm: asRawString(memoryWorkspaceRaw?.preferred_rhythm ?? memoryWorkspaceRaw?.preferredRhythm) }
      : {}),
    ...(asRawString(memoryWorkspaceRaw?.preferred_learning_mode ?? memoryWorkspaceRaw?.preferredLearningMode)
      ? { preferredLearningMode: asRawString(memoryWorkspaceRaw?.preferred_learning_mode ?? memoryWorkspaceRaw?.preferredLearningMode) }
      : {}),
    ...(asRawString(memoryWorkspaceRaw?.onboarding_request ?? memoryWorkspaceRaw?.onboardingRequest)
      ? { onboardingRequest: asRawString(memoryWorkspaceRaw?.onboarding_request ?? memoryWorkspaceRaw?.onboardingRequest) }
      : {}),
    ...(memoryWorkspaceRaw?.latest_transfer_state !== undefined || memoryWorkspaceRaw?.latestTransferState !== undefined
      ? {
          latestTransferState: normalizeTransferSkillStateRecord(
            memoryWorkspaceRaw?.latest_transfer_state ?? memoryWorkspaceRaw?.latestTransferState,
          ),
        }
      : {}),
    ...(rawPlanRuntime !== undefined
      ? {
          latestPlanRuntime: rawWorkspaceId
            ? selectPlanRuntimeForScope(rawPlanRuntime, { workspaceId: rawWorkspaceId })
            : normalizePlanRuntimeRecovery(rawPlanRuntime),
        }
      : {}),
    ...(rawProviderCap !== undefined
      ? {
          latestProviderCapability: rawWorkspaceId
            ? selectProviderCapabilityForScope(rawProviderCap, { workspaceId: rawWorkspaceId })
            : rawProviderCap,
        }
      : {}),
    ...(rawStreamingCheckpoint !== undefined
      ? {
          latestStreamingCheckpoint: rawWorkspaceId
            ? selectStreamingCheckpointForScope(rawStreamingCheckpoint, { workspaceId: rawWorkspaceId })
            : recoverStreamingCheckpointAfterRestart(rawStreamingCheckpoint),
        }
      : {}),
  } as NonNullable<BootstrapData["memory"]["workspace"]>;
}

export function scopedTrainingSubmodeValue(
  value: unknown,
  incomingWorkspaceId: string | undefined,
  sameWorkspace: boolean,
): unknown {
  if (value === undefined || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    if (!incomingWorkspaceId) {
      return value;
    }
    return value.filter((item) => {
      const record = asRecord(item);
      if (!record) {
        return false;
      }
      if (!sameWorkspace) {
        const stamp = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
        if (!stamp) {
          return Boolean(
            asRawString(record.title) ||
              asRawString(record.card_id) ||
              asRawString(record.cardId) ||
              asRawString(record.event_id) ||
              asRawString(record.eventId) ||
              asRawString(record.selected_card_id) ||
              asRawString(record.selectedCardId) ||
              asRawString(record.selected_card_title) ||
              asRawString(record.selectedCardTitle) ||
              asRawString(record.why_this_card) ||
              asRawString(record.whyThisCard) ||
              asRawString(record.card_candidate_id) ||
              asRawString(record.cardCandidateId),
          );
        }
        return isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId);
      }
      return trainingRecordMatchesWorkspace(record, incomingWorkspaceId);
    });
  }
  const record = asRecord(value);
  if (!record || !incomingWorkspaceId) {
    return value;
  }
  if (!sameWorkspace) {
    const stamp = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
    if (!stamp) {
      return value;
    }
    return isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId) ? value : undefined;
  }
  return trainingRecordMatchesWorkspace(record, incomingWorkspaceId) ? value : undefined;
}

export function scopedLatestTransferState(
  value: unknown,
  incomingWorkspaceId: string | undefined,
  sameWorkspace: boolean,
): ReturnType<typeof normalizeTransferSkillStateRecord> {
  const incoming = normalizeTransferSkillStateRecord(value);
  if (!incoming) {
    return undefined;
  }
  if (incoming.workspaceIds.length === 0 && incoming.state === 'transferable') {
    return undefined;
  }
  if (!incomingWorkspaceId) {
    return sameWorkspace ? incoming : undefined;
  }
  if (sameWorkspace) {
    return incoming;
  }
  if (incoming.workspaceIds.length === 0) {
    return undefined;
  }
  return incoming.workspaceIds.includes(incomingWorkspaceId) ? incoming : undefined;
}

const SKILL_DIMENSION_KEYS = [
  'comprehension',
  'implementation',
  'debugging',
  'expression',
  'appreciation',
  'transfer',
  'delayed_recall',
] as const;

const SKILL_STATE_VALUES = new Set([
  'not_verified',
  'assisted',
  'independent',
  'repeat_verified',
  'needs_review',
]);

function mapTrainingSkillProjection(
  value: unknown,
  fallback: WorkspaceTrainingStateView['skillProjection'],
  incomingWorkspaceId: string | undefined,
): WorkspaceTrainingStateView['skillProjection'] {
  const record = asRecord(value);
  const dimensionsRecord = asRecord(record?.dimensions);
  if (!record || !dimensionsRecord) {
    return fallback;
  }
  // Workspace scoping: a projection recorded under another workspace must
  // never leak into this workspace's view (same contract as training handoffs).
  const projectionWorkspaceId = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
  if (incomingWorkspaceId && projectionWorkspaceId && projectionWorkspaceId !== incomingWorkspaceId) {
    return undefined;
  }
  const dimensions: NonNullable<WorkspaceTrainingStateView['skillProjection']>['dimensions'] = {};
  let hasDimension = false;
  for (const dimension of SKILL_DIMENSION_KEYS) {
    const raw = asRecord(dimensionsRecord[dimension]);
    if (!raw) {
      continue;
    }
    const state = asRawString(raw.state);
    if (!state || !SKILL_STATE_VALUES.has(state)) {
      continue;
    }
    const evidenceRows: TrainingSkillEvidenceRow[] = [];
    const rawEvidence = Array.isArray(raw.evidence) ? raw.evidence : [];
    for (const row of rawEvidence) {
      const rowRecord = asRecord(row);
      if (!rowRecord) {
        continue;
      }
      evidenceRows.push({
        evidenceId: asRawString(rowRecord.evidence_id) ?? asRawString(rowRecord.evidenceId),
        attemptId: asRawString(rowRecord.attempt_id) ?? asRawString(rowRecord.attemptId),
        timestamp: asRawString(rowRecord.timestamp),
        result: asRawString(rowRecord.result),
        assistanceLevel: normalizeAssistanceLevel(
          asRawString(rowRecord.assistance_level) ?? asRawString(rowRecord.assistanceLevel),
        ),
        trustLevel: asRawString(rowRecord.trust_level) ?? asRawString(rowRecord.trustLevel),
        evidenceKind: asRawString(rowRecord.evidence_kind) ?? asRawString(rowRecord.evidenceKind),
        scenario: asRawString(rowRecord.scenario),
        recallDelayDays:
          typeof rowRecord.recall_delay_days === 'number'
            ? rowRecord.recall_delay_days
            : undefined,
        recallRating: asRawString(rowRecord.recall_rating) ?? asRawString(rowRecord.recallRating),
        delayedRecallQualified:
          typeof rowRecord.delayed_recall_qualified === 'boolean'
            ? rowRecord.delayed_recall_qualified
            : undefined,
      });
    }
    const rawIndependentAttempts =
      typeof raw.independent_attempt_count === 'number'
        ? raw.independent_attempt_count
        : typeof raw.independentAttemptCount === 'number'
          ? raw.independentAttemptCount
          : undefined;
    const rawIndependentEvidence =
      typeof raw.independent_evidence_count === 'number'
        ? raw.independent_evidence_count
        : typeof raw.independentEvidenceCount === 'number'
          ? raw.independentEvidenceCount
          : undefined;
    const dimensionView: NonNullable<
      WorkspaceTrainingStateView['skillProjection']
    >['dimensions'][typeof dimension] = {
      state: state as 'not_verified' | 'assisted' | 'independent' | 'repeat_verified' | 'needs_review',
      score: typeof raw.score === 'number' ? raw.score : undefined,
      verifiedCount: typeof raw.verified_count === 'number' ? raw.verified_count : undefined,
      independentAttemptCount: rawIndependentAttempts,
      independentEvidenceCount: rawIndependentEvidence,
      cognitiveStage: asRawString(raw.cognitive_stage) ?? asRawString(raw.cognitiveStage),
      cardId: asRawString(raw.card_id),
      evidence: evidenceRows,
    };
    hasDimension = true;
    dimensions[dimension] = dimensionView;
  }
  if (!hasDimension) {
    const incomingWorkspaceId = asRawString(record.workspace_id) ?? asRawString(record.workspaceId);
    const fallbackWorkspaceId = fallback?.workspaceId;
    if (
      fallback &&
      incomingWorkspaceId &&
      fallbackWorkspaceId &&
      incomingWorkspaceId === fallbackWorkspaceId
    ) {
      return fallback;
    }
    return undefined;
  }
  return {
    workspaceId: asRawString(record.workspace_id) ?? asRawString(record.workspaceId),
    attemptId: asRawString(record.attempt_id) ?? asRawString(record.attemptId),
    cardId: asRawString(record.card_id) ?? asRawString(record.cardId),
    subjectFamily: asRawString(record.subject_family) ?? asRawString(record.subjectFamily),
    updatedAt: asRawString(record.updated_at) ?? asRawString(record.updatedAt),
    dimensions,
  };
}

export function mapWorkspaceTrainingState(
  value: unknown,
  fallback: BootstrapData['workspaceTrainingState'],
): BootstrapData['workspaceTrainingState'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const workspaceRecord = asRecord(record.workspace);
  const incomingWorkspaceId =
    asRawString(workspaceRecord?.workspace_id) ?? asRawString(workspaceRecord?.workspaceId);
  const fallbackWorkspaceId = fallback?.workspaceId;
  const sameWorkspace =
    Boolean(incomingWorkspaceId) &&
    Boolean(fallbackWorkspaceId) &&
    incomingWorkspaceId === fallbackWorkspaceId;
  const incomingSelectedCardId =
    asRawString(workspaceRecord?.selected_card_id) ?? asRawString(workspaceRecord?.selectedCardId);
  const hasIncomingSelectedCardId = Boolean(
    workspaceRecord &&
      (Object.prototype.hasOwnProperty.call(workspaceRecord, "selected_card_id") ||
        Object.prototype.hasOwnProperty.call(workspaceRecord, "selectedCardId")),
  );
  // An explicitly empty selected_card_id is a server release (skip/archive),
  // not "no information". It must not inherit the previous card chrome.
  const selectionExplicitlyCleared =
    hasIncomingSelectedCardId && !incomingSelectedCardId;
  const sameSelectedCard = !incomingSelectedCardId || incomingSelectedCardId === fallback?.selectedCardId;
  const chromeFallback = sameWorkspace && sameSelectedCard && !selectionExplicitlyCleared
    ? fallback
    : undefined;
  const rawHandoff = workspaceRecord?.latest_training_handoff ?? workspaceRecord?.latestTrainingHandoff;
  const rawNextHop = workspaceRecord?.latest_training_next_hop ?? workspaceRecord?.latestTrainingNextHop;
  const scopedHandoff =
    !incomingWorkspaceId || trainingRecordMatchesWorkspace(rawHandoff, incomingWorkspaceId ?? "")
      ? rawHandoff
      : undefined;
  const scopedNextHop =
    !incomingWorkspaceId || trainingRecordMatchesWorkspace(rawNextHop, incomingWorkspaceId ?? "")
      ? rawNextHop
      : undefined;
  const incomingTitle =
    asRawString(workspaceRecord?.selected_card_title) ?? asRawString(workspaceRecord?.selectedCardTitle);
  const chromeSource =
    workspaceRecord?.latest_training_chrome ??
    workspaceRecord?.latestTrainingChrome ?? {
      workspaceId:
        asRawString(asRecord(scopedHandoff)?.workspace_id) ??
        asRawString(asRecord(scopedHandoff)?.workspaceId) ??
        asRawString(asRecord(scopedNextHop)?.workspace_id) ??
        asRawString(asRecord(scopedNextHop)?.workspaceId),
      selectedCardTitle: incomingTitle,
    };
  const scopedChrome = incomingWorkspaceId
    ? selectTrainingChromeForScope(chromeSource, { workspaceId: incomingWorkspaceId })
    : undefined;
  const titleMismatched =
    Boolean(incomingWorkspaceId) &&
    !trainingRecordMatchesWorkspace(chromeSource, incomingWorkspaceId ?? "");
  const mapped: WorkspaceTrainingStateView = {
    workspaceId: incomingWorkspaceId ?? (sameWorkspace ? fallbackWorkspaceId : undefined),
    latestConversationHandoff: mapTrainingHandoff(
      workspaceRecord?.latest_conversation_handoff ?? workspaceRecord?.latestConversationHandoff,
      chromeFallback?.latestConversationHandoff,
    ),
    latestTrainingHandoff: mapTrainingHandoff(
      scopedHandoff,
      chromeFallback?.latestTrainingHandoff,
    ),
    latestTrainingReliability: mapTrainingReliability(
      scopedTrainingSubmodeValue(
        workspaceRecord?.latest_training_reliability ?? workspaceRecord?.latestTrainingReliability,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.latestTrainingReliability,
    ),
    latestTransferState:
      scopedLatestTransferState(
        workspaceRecord?.latest_transfer_state ?? workspaceRecord?.latestTransferState,
        incomingWorkspaceId,
        sameWorkspace,
      ) ?? chromeFallback?.latestTransferState,
    latestTrainingNextHop: mapTrainingNextHop(
      scopedNextHop,
      chromeFallback?.latestTrainingNextHop,
    ),
    latestTrainingSubmode:
      asRawString(workspaceRecord?.latest_training_submode) ??
      asRawString(workspaceRecord?.latestTrainingSubmode) ??
      chromeFallback?.latestTrainingSubmode,
    latestLearningFocusArea:
      asRawString(workspaceRecord?.latest_learning_focus_area) ??
      asRawString(workspaceRecord?.latestLearningFocusArea) ??
      chromeFallback?.latestLearningFocusArea,
    latestLearningFollowup:
      asRawString(workspaceRecord?.latest_learning_followup) ??
      asRawString(workspaceRecord?.latestLearningFollowup) ??
      chromeFallback?.latestLearningFollowup,
    latestLearningVerifiedResult:
      asRawString(workspaceRecord?.latest_learning_verified_result) ??
      asRawString(workspaceRecord?.latestLearningVerifiedResult) ??
      chromeFallback?.latestLearningVerifiedResult,
    latestLearningBlocker:
      asRawString(workspaceRecord?.latest_learning_blocker) ??
      asRawString(workspaceRecord?.latestLearningBlocker) ??
      chromeFallback?.latestLearningBlocker,
    latestLearningAbandonReason:
      asRawString(workspaceRecord?.latest_learning_abandon_reason) ??
      asRawString(workspaceRecord?.latestLearningAbandonReason) ??
      chromeFallback?.latestLearningAbandonReason,
    latestLearningPartialProgress:
      asRawString(workspaceRecord?.latest_learning_partial_progress) ??
      asRawString(workspaceRecord?.latestLearningPartialProgress) ??
      chromeFallback?.latestLearningPartialProgress,
    selectedCardId:
      asRawString(workspaceRecord?.selected_card_id) ??
      asRawString(workspaceRecord?.selectedCardId) ??
      chromeFallback?.selectedCardId,
    selectedCardType:
      toTrainingCardType(asRawString(workspaceRecord?.selected_card_type) ?? asRawString(workspaceRecord?.selectedCardType)) ??
      chromeFallback?.selectedCardType,
    selectedCardTitle: titleMismatched
      ? undefined
      : (scopedChrome?.selectedCardTitle ??
        incomingTitle ??
        (sameWorkspace ? fallback?.selectedCardTitle : undefined)),
    selectedCardStatus:
      asRawString(workspaceRecord?.selected_card_status) ??
      asRawString(workspaceRecord?.selectedCardStatus) ??
      chromeFallback?.selectedCardStatus,
    trainingCardCandidates: mapTrainingCardCandidates(
      scopedTrainingSubmodeValue(
        record.training_card_candidates ?? record.trainingCardCandidates,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.trainingCardCandidates,
    ),
    activeTrainingCardRouting: mapActiveTrainingCardRouting(
      scopedTrainingSubmodeValue(
        record.active_training_card_routing ?? record.activeTrainingCardRouting,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.activeTrainingCardRouting,
    ),
    trainingEventLedger: mapTrainingEventLedger(
      scopedTrainingSubmodeValue(
        record.training_event_ledger ?? record.trainingEventLedger,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.trainingEventLedger,
    ),
    reviewArtifact: mapReviewArtifact(
      scopedTrainingSubmodeValue(
        record.review_artifact ?? record.reviewArtifact,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.reviewArtifact,
    ),
    scenarioLab: mapScenarioLab(
      scopedTrainingSubmodeValue(
        record.scenario_lab ?? record.scenarioLab,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.scenarioLab,
    ),
    theoryDrill: mapTheoryDrill(
      scopedTrainingSubmodeValue(
        record.theory_drill ?? record.theoryDrill,
        incomingWorkspaceId,
        sameWorkspace,
      ),
      chromeFallback?.theoryDrill,
    ),
    dueReviews:
      record.due_reviews === undefined && record.dueReviews === undefined
        ? chromeFallback?.dueReviews ?? []
        : mapDueReviews(
            record.due_reviews ?? record.dueReviews,
            incomingWorkspaceId,
            !sameWorkspace,
          ),
    skillProjection: mapTrainingSkillProjection(
      workspaceRecord?.training_skill_projection ?? workspaceRecord?.trainingSkillProjection,
      sameWorkspace ? fallback?.skillProjection : undefined,
      incomingWorkspaceId,
    ),
  };

  if (!hasWorkspaceTrainingStateContent(mapped)) {
    return fallback;
  }

  const selectedCardId = mapped.selectedCardId?.trim();
  const handoffCardId = mapped.latestTrainingHandoff?.cardId?.trim();
  const selectedCard = mapped.trainingCardCandidates?.find(card => card.cardId === selectedCardId) ??
    (mapped.activeTrainingCardRouting?.selectedCard?.cardId === selectedCardId
      ? mapped.activeTrainingCardRouting?.selectedCard : undefined);
  const handoffMismatched = Boolean(handoffCardId) && (
    (Boolean(selectedCardId) && selectedCardId !== handoffCardId) ||
    selectionExplicitlyCleared
  );
  if (handoffMismatched) {
    // Stored handoffs remain historical facts. They cannot supply completion,
    // proof, or a Return action for a different newly selected card, and an
    // explicitly released selection (skip/archive) must not be resurrected by
    // a stale handoff fallback.
    mapped.latestTrainingHandoff = undefined;
    mapped.latestTrainingNextHop = undefined;
    mapped.latestLearningVerifiedResult = undefined;
    mapped.latestLearningFollowup = undefined;
    mapped.latestLearningBlocker = undefined;
    mapped.latestLearningPartialProgress = undefined;
    mapped.latestLearningAbandonReason = undefined;
    mapped.latestTrainingSubmode = mapped.reviewArtifact?.id === selectedCardId
      ? mapped.latestTrainingSubmode : mapped.selectedCardType;
    mapped.selectedCardTitle = selectedCard?.title;
  }
  if (selectionExplicitlyCleared) {
    // The server released the selection (skip/archive). Keep candidates and
    // the event ledger as history, but never let stale fallbacks resurrect an
    // unactionable Training card.
    mapped.latestTrainingHandoff = undefined;
    mapped.latestTrainingNextHop = undefined;
    mapped.activeTrainingCardRouting = undefined;
    mapped.selectedCardTitle = undefined;
    mapped.selectedCardStatus = undefined;
    mapped.latestTrainingSubmode = undefined;
  }
  const selectedCardChanged = Boolean(
    sameWorkspace && fallback?.selectedCardId && incomingSelectedCardId && !sameSelectedCard,
  );
  if (selectedCardChanged && mapped.reviewArtifact?.id !== selectedCardId) {
    mapped.latestTrainingSubmode = mapped.selectedCardType;
  }

  return mapped;
}

function toTrainingReliabilityPhase(
  value: string | undefined,
): NonNullable<WorkspaceTrainingStateView['latestTrainingReliability']>['phase'] {
  if (
    value === "intent" ||
    value === "pending" ||
    value === "executing" ||
    value === "succeeded" ||
    value === "failed" ||
    value === "acked" ||
    value === "cancelled"
  ) {
    return value;
  }
  return undefined;
}

function toTrainingReliabilityOutcome(
  value: string | undefined,
): NonNullable<WorkspaceTrainingStateView['latestTrainingReliability']>['outcome'] {
  if (
    value === "success" ||
    value === "failure" ||
    value === "cancelled" ||
    value === "timeout" ||
    value === ""
  ) {
    return value;
  }
  return undefined;
}

function mapTrainingReliability(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingReliability'],
): WorkspaceTrainingStateView['latestTrainingReliability'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const requestId =
    asRawString(record.request_id) ?? asRawString(record.requestId) ?? fallback?.requestId;
  if (!requestId) {
    return fallback;
  }
  return {
    requestId,
    idempotencyKey:
      asRawString(record.idempotency_key) ?? asRawString(record.idempotencyKey) ?? fallback?.idempotencyKey,
    commandId: asRawString(record.command_id) ?? asRawString(record.commandId) ?? fallback?.commandId,
    cardId: asRawString(record.card_id) ?? asRawString(record.cardId) ?? fallback?.cardId,
    handoffId: asRawString(record.handoff_id) ?? asRawString(record.handoffId) ?? fallback?.handoffId,
    phase:
      toTrainingReliabilityPhase(asRawString(record.phase)) ?? fallback?.phase,
    revision: asNumber(record.revision) ?? fallback?.revision,
    snapshotRevision:
      asNumber(record.snapshot_revision) ?? asNumber(record.snapshotRevision) ?? fallback?.snapshotRevision,
    createdAt: asRawString(record.created_at) ?? asRawString(record.createdAt) ?? fallback?.createdAt,
    updatedAt: asRawString(record.updated_at) ?? asRawString(record.updatedAt) ?? fallback?.updatedAt,
    ackedAt: asRawString(record.acked_at) ?? asRawString(record.ackedAt) ?? fallback?.ackedAt,
    timeoutAt: asRawString(record.timeout_at) ?? asRawString(record.timeoutAt) ?? fallback?.timeoutAt,
    cancelRequested:
      asBoolean(record.cancel_requested) ?? asBoolean(record.cancelRequested) ?? fallback?.cancelRequested,
    outcome:
      toTrainingReliabilityOutcome(asRawString(record.outcome)) ?? fallback?.outcome,
    error: (() => {
      const rawError = asRawString(record.error) ?? fallback?.error;
      return rawError ? sanitizeErrorSurfaceText(rawError) : undefined;
    })(),
    recoverable: asBoolean(record.recoverable) ?? fallback?.recoverable,
    recoveryAction:
      asRawString(record.recovery_action) ?? asRawString(record.recoveryAction) ?? fallback?.recoveryAction,
    learningPhase:
      asRawString(record.learning_phase) ?? asRawString(record.learningPhase) ?? fallback?.learningPhase,
  };
}

function mapTrainingHandoff(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingHandoff'],
): WorkspaceTrainingStateView['latestTrainingHandoff'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const incomingHandoffId = asRawString(record.handoff_id) ?? asRawString(record.handoffId);
  const incomingCardId = asRawString(record.card_id) ?? asRawString(record.cardId);
  const incomingCandidateId = asRawString(record.candidate_id) ?? asRawString(record.candidateId);
  const sameHandoff = (!incomingHandoffId || incomingHandoffId === fallback?.handoffId) &&
    (!incomingCardId || incomingCardId === fallback?.cardId) &&
    (!incomingCandidateId || incomingCandidateId === fallback?.candidateId);
  const mapped: TrainingHandoffStateView = {
    cardId: incomingCardId ?? (sameHandoff ? fallback?.cardId : undefined),
    reflection: asRawString(record.reflection) ?? (sameHandoff ? fallback?.reflection : undefined),
    reflectedAt:
      asRawString(record.reflected_at) ?? asRawString(record.reflectedAt) ??
      (sameHandoff ? fallback?.reflectedAt : undefined),
    handoffId:
      asRawString(record.handoff_id) ??
      asRawString(record.handoffId) ??
      fallback?.handoffId,
    learningPhase:
      toTrainingLearningPhase(asRawString(record.learning_phase) ?? asRawString(record.learningPhase)) ??
      fallback?.learningPhase,
    candidateId: asRawString(record.candidate_id) ?? asRawString(record.candidateId) ?? fallback?.candidateId,
    candidateType:
      toTrainingConversationCandidateType(
        asRawString(record.candidate_type) ?? asRawString(record.candidateType),
      ) ?? fallback?.candidateType,
    targetKind: asRawString(record.target_kind) ?? asRawString(record.targetKind) ?? fallback?.targetKind,
    targetId: asRawString(record.target_id) ?? asRawString(record.targetId) ?? fallback?.targetId,
    continueIn:
      toTrainingContinueIn(asRawString(record.continue_in) ?? asRawString(record.continueIn)) ??
      fallback?.continueIn,
    acceptedInto:
      asRawString(record.accepted_into) ?? asRawString(record.acceptedInto) ?? fallback?.acceptedInto,
    handoffStatus:
      asRawString(record.handoff_status) ?? asRawString(record.handoffStatus) ?? fallback?.handoffStatus,
    handoffSummary:
      asRawString(record.handoff_summary) ?? asRawString(record.handoffSummary) ?? fallback?.handoffSummary,
    blockedBy: asRawString(record.blocked_by) ?? asRawString(record.blockedBy) ?? fallback?.blockedBy,
    coachOnly: asBoolean(record.coach_only) ?? asBoolean(record.coachOnly) ?? fallback?.coachOnly,
    cardType:
      toTrainingCardType(asRawString(record.card_type) ?? asRawString(record.cardType)) ??
      fallback?.cardType,
    cardTitle: asRawString(record.card_title) ?? asRawString(record.cardTitle) ?? fallback?.cardTitle,
    scenarioPack:
      asRawString(record.scenario_pack) ?? asRawString(record.scenarioPack) ?? fallback?.scenarioPack,
    learnerDeliverables:
      asRawStringArray(record.learner_deliverables ?? record.learnerDeliverables) ??
      fallback?.learnerDeliverables,
    verificationSteps:
      asRawStringArray(record.verification_steps ?? record.verificationSteps) ??
      fallback?.verificationSteps,
    successSignal:
      asRawString(record.success_signal) ?? asRawString(record.successSignal) ?? fallback?.successSignal,
    returnWith: asRawString(record.return_with) ?? asRawString(record.returnWith) ?? fallback?.returnWith,
    nextAfterCompletion:
      asRawString(record.next_after_completion) ??
      asRawString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    fallbackAction:
      asRawString(record.fallback_action) ?? asRawString(record.fallbackAction) ?? fallback?.fallbackAction,
    returnMode:
      toTrainingReturnMode(asRawString(record.return_mode) ?? asRawString(record.returnMode)) ??
      fallback?.returnMode,
    returnSummary:
      asRawString(record.return_summary) ?? asRawString(record.returnSummary) ?? fallback?.returnSummary,
    verificationState:
      asRawString(record.verification_state) ??
      asRawString(record.verificationState) ??
      (sameHandoff ? fallback?.verificationState : undefined),
    judgedAt:
      asRawString(record.judged_at) ??
      asRawString(record.judgedAt) ??
      asRawString(record.fed_back_at) ??
      asRawString(record.fedBackAt) ??
      fallback?.judgedAt,
    sourceChain:
      asRawStringArray(record.source_chain ?? record.sourceChain) ?? fallback?.sourceChain,
  };

  return hasTrainingHandoffContent(mapped) ? mapped : undefined;
}

function mapTrainingNextHop(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingNextHop'],
): WorkspaceTrainingStateView['latestTrainingNextHop'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const mapped: TrainingNextHopStateView = {
    candidateId: asRawString(record.candidate_id) ?? asRawString(record.candidateId) ?? fallback?.candidateId,
    candidateType:
      toTrainingNextHopCandidateType(
        asRawString(record.candidate_type) ?? asRawString(record.candidateType),
      ) ?? fallback?.candidateType,
    title: asRawString(record.title) ?? fallback?.title,
    summary: asRawString(record.summary) ?? fallback?.summary,
    whyNow: asRawString(record.why_now) ?? asRawString(record.whyNow) ?? fallback?.whyNow,
    projectScope:
      toTrainingProjectScope(asRawString(record.project_scope) ?? asRawString(record.projectScope)) ??
      fallback?.projectScope,
    continueIn:
      toTrainingNextHopContinueIn(asRawString(record.continue_in) ?? asRawString(record.continueIn)) ??
      fallback?.continueIn,
    targetKind: asRawString(record.target_kind) ?? asRawString(record.targetKind) ?? fallback?.targetKind,
    targetId: asRawString(record.target_id) ?? asRawString(record.targetId) ?? fallback?.targetId,
    acceptedInto:
      asRawString(record.accepted_into) ?? asRawString(record.acceptedInto) ?? fallback?.acceptedInto,
    status:
      toTrainingNextHopStatus(asRawString(record.status)) ??
      fallback?.status,
    statusReason:
      asRawString(record.status_reason) ?? asRawString(record.statusReason) ?? fallback?.statusReason,
    blockedBy: asRawString(record.blocked_by) ?? asRawString(record.blockedBy) ?? fallback?.blockedBy,
    handoffStatus:
      asRawString(record.handoff_status) ?? asRawString(record.handoffStatus) ?? fallback?.handoffStatus,
    handoffSummary:
      asRawString(record.handoff_summary) ?? asRawString(record.handoffSummary) ?? fallback?.handoffSummary,
    coachOnly: asBoolean(record.coach_only) ?? asBoolean(record.coachOnly) ?? fallback?.coachOnly,
    cardType:
      toTrainingCardType(asRawString(record.card_type) ?? asRawString(record.cardType)) ??
      fallback?.cardType,
    cardTitle: asRawString(record.card_title) ?? asRawString(record.cardTitle) ?? fallback?.cardTitle,
    scenarioPack:
      asRawString(record.scenario_pack) ?? asRawString(record.scenarioPack) ?? fallback?.scenarioPack,
    returnMode:
      toTrainingReturnMode(asRawString(record.return_mode) ?? asRawString(record.returnMode)) ??
      fallback?.returnMode,
    returnSummary:
      asRawString(record.return_summary) ?? asRawString(record.returnSummary) ?? fallback?.returnSummary,
    judgedAt:
      asRawString(record.judged_at) ?? asRawString(record.judgedAt) ?? fallback?.judgedAt,
    reviewArtifactId:
      asRawString(record.review_artifact_id) ??
      asRawString(record.reviewArtifactId) ??
      fallback?.reviewArtifactId,
    reviewArtifactStatus:
      asRawString(record.review_artifact_status) ??
      asRawString(record.reviewArtifactStatus) ??
      fallback?.reviewArtifactStatus,
    reviewRecoveryMode:
      asRawString(record.review_recovery_mode) ??
      asRawString(record.reviewRecoveryMode) ??
      fallback?.reviewRecoveryMode,
    planEvidenceId:
      asRawString(record.plan_evidence_id) ?? asRawString(record.planEvidenceId) ?? fallback?.planEvidenceId,
    nextAfterCompletion:
      asRawString(record.next_after_completion) ??
      asRawString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    fallbackAction:
      asRawString(record.fallback_action) ?? asRawString(record.fallbackAction) ?? fallback?.fallbackAction,
    sourceChain:
      asRawStringArray(record.source_chain ?? record.sourceChain) ?? fallback?.sourceChain,
  };

  return hasTrainingNextHopContent(mapped) ? mapped : undefined;
}

function mapTrainingCardCandidates(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingCardCandidates'],
): WorkspaceTrainingStateView['trainingCardCandidates'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TrainingCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = asRawString(record?.card_id) ?? asRawString(record?.cardId) ?? asRawString(record?.id);
    const title = asRawString(record?.title);
    const type = toTrainingCardType(asRawString(record?.card_type) ?? asRawString(record?.cardType) ?? asRawString(record?.type));
    if (!cardId || !title || !type) {
      return items;
    }
    const reviewState = record?.review_state ?? record?.reviewState;
    items.push({
      cardId,
      type,
      title,
      whyNow: asRawString(record?.why_now) ?? asRawString(record?.whyNow) ?? undefined,
      status: asRawString(record?.status) ?? undefined,
      reviewState: reviewState === "pending" || reviewState === "deferred" ||
        reviewState === "saved" || reviewState === "rejected" ? reviewState : undefined,
      important: asBoolean(record?.important),
      cardPriority: asNumber(record?.card_priority ?? record?.cardPriority) ?? undefined,
      mergedInto: asRawString(record?.merged_into ?? record?.mergedInto) ?? undefined,
      learningPhase:
        toTrainingLearningPhase(
          asRawString(record?.learning_phase) ?? asRawString(record?.learningPhase),
        ) ?? undefined,
      ...mapTrainingCardVerificationFields(record),
    });
    return items;
  }, []);
}

type TrainingCardVerificationFields = Pick<
  TrainingCardCandidateStateView,
  | 'learningPhase'
  | 'question'
  | 'choices'
  | 'answerMode'
  | 'expectedAnswer'
  | 'learnerAnswer'
  | 'learningFamily'
  | 'learningSubtype'
  | 'knowledgeType'
  | 'focusArea'
  | 'targetSkill'
  | 'scenarioPack'
  | 'scenario'
  | 'problemStatement'
  | 'suggestedWorkspaceAction'
  | 'apiHints'
  | 'constraints'
  | 'deliverable'
  | 'selfCheck'
  | 'expectedAnswerShape'
  | 'validationMethod'
  | 'verificationMethod'
  | 'filesToTouch'
  | 'learnerDeliverables'
  | 'verificationSteps'
  | 'acceptanceCriteria'
  | 'successSignal'
  | 'expectedSymbols'
  | 'returnWith'
  | 'nextAfterCompletion'
  | 'trainerReviewInput'
  | 'stuckRecovery'
  | 'reflectionPrompt'
  | 'hintLadder'
  | 'commonMistakes'
>;

function mapTrainingCardVerificationFields(
  record: Record<string, unknown> | undefined,
  fallback?: Partial<TrainingCardVerificationFields>,
): Partial<TrainingCardVerificationFields> {
  if (!record) {
    return fallback ?? {};
  }
  return {
    learningPhase:
      toTrainingLearningPhase(
        asRawString(record.learning_phase) ?? asRawString(record.learningPhase),
      ) ?? fallback?.learningPhase,
    question: asRawString(record.question) ?? fallback?.question,
    choices: asRawStringArray(record.choices ?? record.options) ?? fallback?.choices,
    answerMode:
      asRawString(record.answer_mode) ??
      asRawString(record.answerMode) ??
      fallback?.answerMode,
    expectedAnswer:
      asRawString(record.expected_answer) ??
      asRawString(record.expectedAnswer) ??
      fallback?.expectedAnswer,
    learnerAnswer:
      asRawString(record.learner_answer) ?? asRawString(record.learnerAnswer) ?? fallback?.learnerAnswer,
    learningFamily:
      (asRawString(record.learning_family) ?? asRawString(record.learningFamily)) === 'code'
        ? 'code'
        : (asRawString(record.learning_family) ?? asRawString(record.learningFamily)) === 'theory'
          ? 'theory'
          : fallback?.learningFamily,
    learningSubtype:
      asRawString(record.learning_subtype) ?? asRawString(record.learningSubtype) ?? fallback?.learningSubtype,
    knowledgeType:
      asRawString(record.knowledge_type) ?? asRawString(record.knowledgeType) ?? fallback?.knowledgeType,
    focusArea: asRawString(record.focus_area) ?? asRawString(record.focusArea) ?? fallback?.focusArea,
    targetSkill: asRawString(record.target_skill) ?? asRawString(record.targetSkill) ?? fallback?.targetSkill,
    scenarioPack:
      asRawString(record.scenario_pack) ?? asRawString(record.scenarioPack) ?? fallback?.scenarioPack,
    scenario: asRawString(record.scenario) ?? fallback?.scenario,
    problemStatement:
      asRawString(record.problem_statement) ?? asRawString(record.problemStatement) ?? fallback?.problemStatement,
    suggestedWorkspaceAction:
      asRawString(record.suggested_workspace_action) ??
      asRawString(record.suggestedWorkspaceAction) ??
      fallback?.suggestedWorkspaceAction,
    apiHints: asRawStringArray(record.api_hints ?? record.apiHints) ?? fallback?.apiHints,
    constraints: asRawStringArray(record.constraints) ?? fallback?.constraints,
    deliverable: asRawString(record.deliverable) ?? fallback?.deliverable,
    selfCheck: asRawStringArray(record.self_check ?? record.selfCheck) ?? fallback?.selfCheck,
    expectedAnswerShape:
      asRawString(record.expected_answer_shape) ??
      asRawString(record.expectedAnswerShape) ??
      fallback?.expectedAnswerShape,
    validationMethod:
      asRawString(record.validation_method) ??
      asRawString(record.validationMethod) ??
      fallback?.validationMethod,
    verificationMethod:
      asRawString(record.verification_method) ??
      asRawString(record.verificationMethod) ??
      fallback?.verificationMethod,
    filesToTouch:
      asRawStringArray(record.files_to_touch ?? record.filesToTouch) ?? fallback?.filesToTouch,
    learnerDeliverables:
      asRawStringArray(record.learner_deliverables ?? record.learnerDeliverables) ??
      fallback?.learnerDeliverables,
    verificationSteps:
      asRawStringArray(record.verification_steps ?? record.verificationSteps) ??
      fallback?.verificationSteps,
    acceptanceCriteria:
      asRawStringArray(record.acceptance_criteria ?? record.acceptanceCriteria) ??
      fallback?.acceptanceCriteria,
    successSignal:
      asRawString(record.success_signal) ?? asRawString(record.successSignal) ?? fallback?.successSignal,
    expectedSymbols:
      asRawStringArray(record.expected_symbols ?? record.expectedSymbols) ?? fallback?.expectedSymbols,
    returnWith:
      asRawString(record.return_with) ?? asRawString(record.returnWith) ?? fallback?.returnWith,
    nextAfterCompletion:
      asRawString(record.next_after_completion) ??
      asRawString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    trainerReviewInput:
      asRawString(record.trainer_review_input) ??
      asRawString(record.trainerReviewInput) ??
      fallback?.trainerReviewInput,
    stuckRecovery:
      asRawString(record.stuck_recovery) ?? asRawString(record.stuckRecovery) ?? fallback?.stuckRecovery,
    reflectionPrompt:
      asRawString(record.reflection_prompt) ??
      asRawString(record.reflectionPrompt) ??
      fallback?.reflectionPrompt,
    hintLadder:
      asRawStringArray(record.hint_ladder ?? record.hintLadder) ?? fallback?.hintLadder,
    commonMistakes:
      asRawStringArray(record.common_mistakes ?? record.commonMistakes) ?? fallback?.commonMistakes,
  };
}

export function mapTrainerWorkspaceAdmission(
  value: unknown,
  fallback: TrainerWorkspaceAdmission | undefined,
): TrainerWorkspaceAdmission | undefined {  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const status = asRawString(record.status);
  if (
    status !== 'root-missing' &&
    status !== 'project-found' &&
    status !== 'managed' &&
    status !== 'browse' &&
    status !== 'ignored'
  ) {
    return fallback;
  }

  return {
    status,
    rootPath: asRawString(record.root_path) ?? asRawString(record.rootPath) ?? fallback?.rootPath,
    projectId: asRawString(record.project_id) ?? asRawString(record.projectId) ?? fallback?.projectId,
    projectName: asRawString(record.project_name) ?? asRawString(record.projectName) ?? fallback?.projectName,
    projectPath: asRawString(record.project_path) ?? asRawString(record.projectPath) ?? fallback?.projectPath,
    updatedAt: asRawString(record.updated_at) ?? asRawString(record.updatedAt) ?? fallback?.updatedAt,
    reconciliation: (() => {
      const reconciliation = asRecord(record.reconciliation);
      const state = asRawString(reconciliation?.state);
      if (!reconciliation || (state !== 'waiting' && state !== 'retry-required')) return fallback?.reconciliation;
      return {
        reason: asRawString(reconciliation.reason) ?? 'Workspace admission needs reconciliation.',
        jobId: asRawString(reconciliation.job_id) ?? asRawString(reconciliation.jobId),
        updatedAt: asRawString(reconciliation.updated_at) ?? asRawString(reconciliation.updatedAt) ?? new Date(0).toISOString(),
        state,
        availableActions: Array.isArray(reconciliation.available_actions)
          ? reconciliation.available_actions.filter((action): action is 'continue-waiting' | 'retry' | 'abandon' => action === 'continue-waiting' || action === 'retry' || action === 'abandon')
          : [],
      };
    })(),
  };
}

export function mapTrainerProjectsList(
  value: unknown,
  fallback: TrainerProjectsList | undefined,
): TrainerProjectsList | undefined {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  const rawProjects = Array.isArray(record.projects) ? record.projects : [];
  const projects = rawProjects
    .map((entry) => {
      const project = asRecord(entry);
      if (!project) {
        return undefined;
      }
      const projectPath =
        asRawString(project.project_path) ?? asRawString(project.projectPath) ?? undefined;
      if (!projectPath?.trim()) {
        return undefined;
      }
      const adoptionMode =
        asRawString(project.adoption_mode) ?? asRawString(project.adoptionMode) ?? undefined;
      const identityStatus =
        asRawString(project.identity_status) ?? asRawString(project.identityStatus) ?? undefined;
      const normalizedAdoptionMode: TrainerProjectListEntry['adoptionMode'] =
        adoptionMode === 'managed' || adoptionMode === 'browse' || adoptionMode === 'ignored'
          ? adoptionMode
          : 'managed';
      const normalizedIdentityStatus: TrainerProjectListEntry['identityStatus'] =
        identityStatus === 'pending' ||
        identityStatus === 'verified' ||
        identityStatus === 'reconcile-required'
          ? identityStatus
          : undefined;
      return {
        projectPath,
        projectName:
          asRawString(project.project_name) ?? asRawString(project.projectName) ?? projectPath,
        adoptionMode: normalizedAdoptionMode,
        identityStatus: normalizedIdentityStatus,
        isCurrent: asBoolean(project.is_current) ?? asBoolean(project.isCurrent) ?? false,
        updatedAt: asRawString(project.updated_at) ?? asRawString(project.updatedAt) ?? undefined,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  if (projects.length === 0 && !asRawString(record.root_path) && !asRawString(record.rootPath)) {
    return fallback;
  }
  return {
    rootPath: asRawString(record.root_path) ?? asRawString(record.rootPath) ?? fallback?.rootPath,
    projects: projects.length > 0 ? projects : fallback?.projects ?? [],
  };
}

function mapActiveTrainingCardRouting(
  value: unknown,
  fallback: WorkspaceTrainingStateView['activeTrainingCardRouting'],
): WorkspaceTrainingStateView['activeTrainingCardRouting'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const selectedCard = asRecord(record.selected_card ?? record.selectedCard);
  const mapped: ActiveTrainingCardRoutingStateView = {
    selectedCardId:
      asRawString(record.selected_card_id) ?? asRawString(record.selectedCardId) ?? fallback?.selectedCardId,
    selectedCard: selectedCard
      ? {
          cardId:
            asRawString(selectedCard.card_id) ??
            asRawString(selectedCard.cardId) ??
            fallback?.selectedCard?.cardId,
          title: asRawString(selectedCard.title) ?? fallback?.selectedCard?.title,
          type:
            toTrainingCardType(asRawString(selectedCard.type) ?? asRawString(selectedCard.card_type)) ??
            fallback?.selectedCard?.type,
          ...mapTrainingCardVerificationFields(selectedCard, fallback?.selectedCard),
        }
      : fallback?.selectedCard,
    whyThisCard:
      asRawString(record.why_this_card) ?? asRawString(record.whyThisCard) ?? fallback?.whyThisCard,
    nextAfterCompletion:
      asRawString(record.next_after_completion) ??
      asRawString(record.nextAfterCompletion) ??
      fallback?.nextAfterCompletion,
    blockedCandidates: mapTrainingBlockedCandidates(
      record.blocked_candidates ?? record.blockedCandidates,
      fallback?.blockedCandidates,
    ),
    fallbackAction:
      asRawString(record.fallback_action) ?? asRawString(record.fallbackAction) ?? fallback?.fallbackAction,
    candidateCount:
      asNumber(record.candidate_count) ?? asNumber(record.candidateCount) ?? fallback?.candidateCount,
    eligibleCount:
      asNumber(record.eligible_count) ?? asNumber(record.eligibleCount) ?? fallback?.eligibleCount,
  };

  return hasActiveTrainingCardRoutingContent(mapped) ? mapped : undefined;
}

function mapTrainingBlockedCandidates(
  value: unknown,
  fallback: ActiveTrainingCardRoutingStateView['blockedCandidates'],
): ActiveTrainingCardRoutingStateView['blockedCandidates'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TrainingBlockedCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = asRawString(record?.card_id) ?? asRawString(record?.cardId);
    const title = asRawString(record?.title);
    const type = toTrainingCardType(asRawString(record?.type) ?? asRawString(record?.card_type));
    if (!cardId || !title || !type) {
      return items;
    }
    items.push({
      cardId,
      type,
      title,
      reasons: asRawStringArray(record?.reasons) ?? [],
    });
    return items;
  }, []);
}

function mapTrainingEventLedger(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingEventLedger'],
): WorkspaceTrainingStateView['trainingEventLedger'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TrainingEventLedgerEntryStateView[]>((items, entry) => {
    const record = asRecord(entry);
    if (!record) {
      return items;
    }
    const mapped: TrainingEventLedgerEntryStateView = {
      eventId: asRawString(record.event_id) ?? asRawString(record.eventId) ?? undefined,
      eventType: asRawString(record.event_type) ?? asRawString(record.eventType) ?? undefined,
      candidateId: asRawString(record.candidate_id) ?? asRawString(record.candidateId) ?? undefined,
      candidateStatus:
        asRawString(record.candidate_status) ?? asRawString(record.candidateStatus) ?? undefined,
      candidateStatusReason:
        asRawString(record.candidate_status_reason) ??
        asRawString(record.candidateStatusReason) ??
        undefined,
      candidateContinueIn:
        toTrainingContinueIn(
          asRawString(record.candidate_continue_in) ?? asRawString(record.candidateContinueIn),
        ) ?? undefined,
      candidateType:
        toTrainingConversationCandidateType(
          asRawString(record.candidate_type) ?? asRawString(record.candidateType),
        ) ?? undefined,
      selectedCardId:
        asRawString(record.selected_card_id) ?? asRawString(record.selectedCardId) ?? undefined,
      selectedCardType:
        toTrainingCardType(asRawString(record.selected_card_type) ?? asRawString(record.selectedCardType)) ??
        undefined,
      selectedCardTitle:
        asRawString(record.selected_card_title) ?? asRawString(record.selectedCardTitle) ?? undefined,
      cardCandidateId:
        asRawString(record.card_candidate_id) ?? asRawString(record.cardCandidateId) ?? undefined,
      cardCandidateType:
        toTrainingCardType(asRawString(record.card_candidate_type) ?? asRawString(record.cardCandidateType)) ??
        undefined,
      cardCandidateTitle:
        asRawString(record.card_candidate_title) ?? asRawString(record.cardCandidateTitle) ?? undefined,
      whyThisCard:
        asRawString(record.why_this_card) ?? asRawString(record.whyThisCard) ?? undefined,
      learnerDeliverables:
        asRawStringArray(record.learner_deliverables ?? record.learnerDeliverables) ?? undefined,
      verificationSteps:
        asRawStringArray(record.verification_steps ?? record.verificationSteps) ?? undefined,
      successSignal:
        asRawString(record.success_signal) ?? asRawString(record.successSignal) ?? undefined,
      expectedSymbols:
        asRawStringArray(record.expected_symbols ?? record.expectedSymbols) ?? undefined,
      filesToTouch:
        asRawStringArray(record.files_to_touch ?? record.filesToTouch) ?? undefined,
      returnWith:
        asRawString(record.return_with) ?? asRawString(record.returnWith) ?? undefined,
      nextAfterCompletion:
        asRawString(record.next_after_completion) ??
        asRawString(record.nextAfterCompletion) ??
        undefined,
      fallbackAction:
        asRawString(record.fallback_action) ?? asRawString(record.fallbackAction) ?? undefined,
      planEvidenceId:
        asRawString(record.plan_evidence_id) ?? asRawString(record.planEvidenceId) ?? undefined,
      reviewArtifactId:
        asRawString(record.review_artifact_id) ?? asRawString(record.reviewArtifactId) ?? undefined,
      reviewArtifactStatus:
        asRawString(record.review_artifact_status) ??
        asRawString(record.reviewArtifactStatus) ??
        undefined,
      reviewRecoveryMode:
        asRawString(record.review_recovery_mode) ??
        asRawString(record.reviewRecoveryMode) ??
        undefined,
      judgedAt: asRawString(record.judged_at) ?? asRawString(record.judgedAt) ?? undefined,
      sourceChain:
        asRawStringArray(record.source_chain ?? record.sourceChain) ?? undefined,
      returnMode:
        toTrainingReturnMode(asRawString(record.return_mode) ?? asRawString(record.returnMode)) ??
        undefined,
      returnSummary:
        asRawString(record.return_summary) ?? asRawString(record.returnSummary) ?? undefined,
      candidateTargetKind:
        asRawString(record.candidate_target_kind) ?? asRawString(record.candidateTargetKind) ?? undefined,
      candidateTargetId:
        asRawString(record.candidate_target_id) ?? asRawString(record.candidateTargetId) ?? undefined,
      candidateProjectScope:
        toTrainingProjectScope(
          asRawString(record.candidate_project_scope) ?? asRawString(record.candidateProjectScope),
        ) ?? undefined,
      candidateBlockedBy:
        asRawString(record.candidate_blocked_by) ?? asRawString(record.candidateBlockedBy) ?? undefined,
      candidateAcceptedInto:
        asRawString(record.candidate_accepted_into) ??
        asRawString(record.candidateAcceptedInto) ??
        undefined,
      candidateWhyNow:
        asRawString(record.candidate_why_now) ?? asRawString(record.candidateWhyNow) ?? undefined,
      candidateTitle:
        asRawString(record.candidate_title) ?? asRawString(record.candidateTitle) ?? undefined,
      statusSummary:
        asRawString(record.status_summary) ?? asRawString(record.statusSummary) ?? undefined,
      statusDetail:
        asRawString(record.status_detail) ?? asRawString(record.statusDetail) ?? undefined,
      statusKind:
        asRawString(record.status_kind) ?? asRawString(record.statusKind) ?? undefined,
      blockedCandidates: mapTrainingBlockedCandidates(
        record.blocked_candidates ?? record.blockedCandidates,
        undefined,
      ),
      createdAt: asRawString(record.created_at) ?? asRawString(record.createdAt) ?? undefined,
    };

    if (hasTrainingEventLedgerEntryContent(mapped)) {
      items.push(mapped);
    }
    return items;
  }, []);
}

function mapReviewArtifact(
  value: unknown,
  fallback: WorkspaceTrainingStateView['reviewArtifact'],
): WorkspaceTrainingStateView['reviewArtifact'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const mapped: ReviewArtifactStateView = {
    id: asRawString(record.id) ?? fallback?.id,
    title: asRawString(record.title) ?? fallback?.title,
    focusArea: asRawString(record.focus_area) ?? asRawString(record.focusArea) ?? fallback?.focusArea,
    source: asRawString(record.source) ?? fallback?.source,
    status: asRawString(record.status) ?? fallback?.status,
    summary: asRawString(record.summary) ?? fallback?.summary,
    rootCause: asRawString(record.root_cause) ?? asRawString(record.rootCause) ?? fallback?.rootCause,
    guardrail: asRawString(record.guardrail) ?? fallback?.guardrail,
    nextSelfImplementationRule:
      asRawString(record.next_self_implementation_rule) ??
      asRawString(record.nextSelfImplementationRule) ??
      fallback?.nextSelfImplementationRule,
    recommendedRecoveryMode:
      asRawString(record.recommended_recovery_mode) ??
      asRawString(record.recommendedRecoveryMode) ??
      fallback?.recommendedRecoveryMode,
    recommendedActions:
      asRawStringArray(record.recommended_actions ?? record.recommendedActions) ??
      fallback?.recommendedActions,
    verifiedResult:
      asRawString(record.verified_result) ?? asRawString(record.verifiedResult) ?? fallback?.verifiedResult,
    blockedReason:
      asRawString(record.blocked_reason) ?? asRawString(record.blockedReason) ?? fallback?.blockedReason,
    partialProgress:
      asRawString(record.partial_progress) ??
      asRawString(record.partialProgress) ??
      fallback?.partialProgress,
    lastAction:
      asRawString(record.last_action) ?? asRawString(record.lastAction) ?? fallback?.lastAction,
    updatedAt:
      asRawString(record.updated_at) ?? asRawString(record.updatedAt) ?? fallback?.updatedAt,
  };

  return hasReviewArtifactContent(mapped) ? mapped : undefined;
}

function mapScenarioLab(
  value: unknown,
  fallback: WorkspaceTrainingStateView['scenarioLab'],
): WorkspaceTrainingStateView['scenarioLab'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const incomingId = asRawString(record.id);
  // Partial refreshes may retain facts only for the same scenario. An explicit
  // new identity must never inherit the previous task's authored content.
  const inherited = incomingId === undefined || incomingId === fallback?.id ? fallback : undefined;

  const mapped: ScenarioLabStateView = {
    id: incomingId ?? inherited?.id,
    title: asRawString(record.title) ?? inherited?.title,
    summary: asRawString(record.summary) ?? inherited?.summary,
    focusArea: asRawString(record.focus_area) ?? asRawString(record.focusArea) ?? inherited?.focusArea,
    status: asRawString(record.status) ?? inherited?.status,
    successSignal:
      asRawString(record.success_signal) ?? asRawString(record.successSignal) ?? inherited?.successSignal,
    reviewOutcome:
      asRawString(record.review_outcome) ?? asRawString(record.reviewOutcome) ?? inherited?.reviewOutcome,
    learnerDeliverables:
      asRawStringArray(record.learner_deliverables ?? record.learnerDeliverables) ??
      inherited?.learnerDeliverables,
    verificationSteps:
      asRawStringArray(record.verification_steps ?? record.verificationSteps) ??
      inherited?.verificationSteps,
    migrateBackGuidance:
      asRawStringArray(record.migrate_back_guidance ?? record.migrateBackGuidance) ??
      inherited?.migrateBackGuidance,
    dependencyKeys:
      asRawStringArray(record.dependency_keys ?? record.dependencyKeys) ?? inherited?.dependencyKeys,
    relatedApis:
      asRawStringArray(record.related_apis ?? record.relatedApis) ?? inherited?.relatedApis,
    lastAction:
      asRawString(record.last_action) ?? asRawString(record.lastAction) ?? inherited?.lastAction,
    updatedAt:
      asRawString(record.updated_at) ?? asRawString(record.updatedAt) ?? inherited?.updatedAt,
  };

  return hasScenarioLabContent(mapped) ? mapped : undefined;
}

function mapTheoryDrill(
  value: unknown,
  fallback: WorkspaceTrainingStateView['theoryDrill'],
): WorkspaceTrainingStateView['theoryDrill'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }

  const mapped: TheoryDrillStateView = {
    id: asRawString(record.id) ?? fallback?.id,
    title: asRawString(record.title) ?? fallback?.title,
    focusArea: asRawString(record.focus_area) ?? asRawString(record.focusArea) ?? fallback?.focusArea,
    status: asRawString(record.status) ?? fallback?.status,
    summary: asRawString(record.summary) ?? fallback?.summary,
    successSignal:
      asRawString(record.success_signal) ?? asRawString(record.successSignal) ?? fallback?.successSignal,
    returnWith:
      asRawString(record.return_with) ?? asRawString(record.returnWith) ?? fallback?.returnWith,
    questions: mapTheoryDrillQuestions(record.questions, fallback?.questions),
    lastAction:
      asRawString(record.last_action) ?? asRawString(record.lastAction) ?? fallback?.lastAction,
    updatedAt:
      asRawString(record.updated_at) ?? asRawString(record.updatedAt) ?? fallback?.updatedAt,
  };

  return hasTheoryDrillContent(mapped) ? mapped : undefined;
}

function mapTheoryDrillQuestions(
  value: unknown,
  fallback: TheoryDrillStateView['questions'],
): TheoryDrillStateView['questions'] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    return fallback;
  }

  return value.reduce<TheoryDrillQuestionStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const prompt = asRawString(record?.prompt);
    if (!prompt) {
      return items;
    }
    items.push({
      id: asRawString(record?.question_id) ?? asRawString(record?.questionId) ?? asRawString(record?.id),
      prompt,
      choices: asRawStringArray(record?.choices) ?? asRawStringArray(record?.options) ?? undefined,
      answer: asRawString(record?.answer) ?? undefined,
      explanation: asRawString(record?.explanation) ?? undefined,
    });
    return items;
  }, []);
}

function hasWorkspaceTrainingStateContent(value: WorkspaceTrainingStateView): boolean {
  return Boolean(
    value.workspaceId ||
      value.latestConversationHandoff ||
      value.latestTrainingHandoff ||
      value.latestTrainingReliability ||
      value.latestTrainingNextHop ||
      value.latestTrainingSubmode ||
      value.latestLearningFocusArea ||
      value.latestLearningFollowup ||
      value.latestLearningVerifiedResult ||
      value.latestLearningBlocker ||
      value.latestLearningAbandonReason ||
      value.latestLearningPartialProgress ||
      value.selectedCardId ||
      value.selectedCardTitle ||
      value.selectedCardStatus ||
      value.trainingCardCandidates?.length ||
      value.activeTrainingCardRouting ||
      value.trainingEventLedger?.length ||
      value.reviewArtifact ||
      value.scenarioLab ||
      value.theoryDrill ||
      value.dueReviews?.length ||
      value.skillProjection,
  );
}

function hasTrainingHandoffContent(value: TrainingHandoffStateView): boolean {
  return Boolean(
    value.candidateId ||
      value.candidateType ||
      value.targetKind ||
      value.targetId ||
      value.continueIn ||
      value.acceptedInto ||
      value.handoffStatus ||
      value.handoffSummary ||
      value.blockedBy ||
      value.cardType ||
      value.cardTitle ||
      value.scenarioPack ||
      value.learnerDeliverables?.length ||
      value.verificationSteps?.length ||
      value.successSignal ||
      value.returnWith ||
      value.nextAfterCompletion ||
      value.fallbackAction ||
      value.returnMode ||
      value.returnSummary ||
      value.judgedAt ||
      value.sourceChain?.length ||
      value.coachOnly ||
      value.learningPhase ||
      value.handoffId,
  );
}

function hasTrainingNextHopContent(value: TrainingNextHopStateView): boolean {
  return Boolean(
    value.candidateId ||
      value.candidateType ||
      value.title ||
      value.summary ||
      value.whyNow ||
      value.projectScope ||
      value.continueIn ||
      value.targetKind ||
      value.targetId ||
      value.acceptedInto ||
      value.status ||
      value.statusReason ||
      value.blockedBy ||
      value.handoffStatus ||
      value.handoffSummary ||
      value.cardType ||
      value.cardTitle ||
      value.scenarioPack ||
      value.returnMode ||
      value.returnSummary ||
      value.judgedAt ||
      value.reviewArtifactId ||
      value.reviewArtifactStatus ||
      value.reviewRecoveryMode ||
      value.planEvidenceId ||
      value.nextAfterCompletion ||
      value.fallbackAction ||
      value.sourceChain?.length ||
      value.coachOnly,
  );
}

function hasActiveTrainingCardRoutingContent(value: ActiveTrainingCardRoutingStateView): boolean {
  return Boolean(
      value.selectedCardId ||
      value.selectedCard?.title ||
      value.selectedCard?.type ||
      value.selectedCard?.scenarioPack ||
      value.selectedCard?.nextAfterCompletion ||
      value.selectedCard?.expectedSymbols?.length ||
      value.selectedCard?.apiHints?.length ||
      value.selectedCard?.learnerDeliverables?.length ||
      value.selectedCard?.verificationSteps?.length ||
      value.selectedCard?.successSignal ||
      value.whyThisCard ||
      value.nextAfterCompletion ||
      value.blockedCandidates?.length ||
      value.fallbackAction ||
      value.candidateCount ||
      value.eligibleCount,
  );
}

function hasTrainingEventLedgerEntryContent(value: TrainingEventLedgerEntryStateView): boolean {
  return Boolean(
    value.eventId ||
      value.eventType ||
      value.candidateId ||
      value.candidateStatus ||
      value.selectedCardId ||
      value.cardCandidateId ||
      value.whyThisCard ||
      value.learnerDeliverables?.length ||
      value.verificationSteps?.length ||
      value.successSignal ||
      value.expectedSymbols?.length ||
      value.filesToTouch?.length ||
      value.returnWith ||
      value.nextAfterCompletion ||
      value.fallbackAction ||
      value.reviewArtifactId ||
      value.planEvidenceId ||
      value.statusSummary ||
      value.statusDetail ||
      value.createdAt,
  );
}

function hasReviewArtifactContent(value: ReviewArtifactStateView): boolean {
  return Boolean(
    value.id ||
      value.title ||
      value.focusArea ||
      value.source ||
      value.status ||
      value.summary ||
      value.rootCause ||
      value.guardrail ||
      value.nextSelfImplementationRule ||
      value.recommendedRecoveryMode ||
      value.recommendedActions?.length ||
      value.verifiedResult ||
      value.blockedReason ||
      value.partialProgress ||
      value.lastAction ||
      value.updatedAt,
  );
}

function hasScenarioLabContent(value: ScenarioLabStateView): boolean {
  return Boolean(
    value.id ||
      value.title ||
      value.summary ||
      value.focusArea ||
      value.status ||
      value.successSignal ||
      value.reviewOutcome ||
      value.learnerDeliverables?.length ||
      value.verificationSteps?.length ||
      value.migrateBackGuidance?.length ||
      value.dependencyKeys?.length ||
      value.relatedApis?.length ||
      value.lastAction ||
      value.updatedAt,
  );
}

function hasTheoryDrillContent(value: TheoryDrillStateView): boolean {
  return Boolean(
    value.id ||
      value.title ||
      value.focusArea ||
      value.status ||
      value.summary ||
      value.successSignal ||
      value.returnWith ||
      value.questions?.length ||
      value.lastAction ||
      value.updatedAt,
  );
}

export function mapDueReviews(
  value: unknown,
  incomingWorkspaceId?: string,
  workspaceChanged = false,
  defaultConcept = '复习项',
): BootstrapData['memory']['dueReviews'] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => asRecord(item))
    .filter((item): item is UnknownRecord => Boolean(item))
    .filter((item) => {
      if (!incomingWorkspaceId) {
        return true;
      }
      if (workspaceChanged) {
        const stamp = asRawString(item.workspace_id) ?? asRawString(item.workspaceId);
        if (!stamp) {
          return Boolean(asRawString(item.concept) || asRawString(item.reason));
        }
        return isCurrentForWorkspace({ workspaceId: stamp }, incomingWorkspaceId);
      }
      return trainingRecordMatchesWorkspace(item, incomingWorkspaceId);
    })
    .map((item) => ({
      concept: asRawString(item.concept) ?? defaultConcept,
      reason: asRawString(item.reason) ?? '',
      dueAt: asRawString(item.due_at ?? item.dueAt),
      source: toReviewSource(asRawString(item.source)),
      severity: toReviewSeverity(asRawString(item.severity)),
      surfaceMode: toReviewSurfaceMode(asRawString(item.surface_mode ?? item.surfaceMode)),
      taskHint: asRawString(item.task_hint ?? item.taskHint) ?? undefined,
      focusArea: asRawString(item.focus_area ?? item.focusArea) ?? undefined,
      linkedContext: toLinkedContext(item.linked_context ?? item.linkedContext),
      intervalDays: asNumber(item.interval_days ?? item.intervalDays) ?? undefined,
      masteryScore: asNumber(item.mastery_score ?? item.master_score ?? item.masteryScore) ?? undefined,
    }));
}

function normalizeGoalActivity(value: unknown): GoalActivity | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const activityId = asRawString(record.activity_id) ?? asRawString(record.activityId);
  if (!activityId?.trim()) return undefined;
  const kindValue = asRawString(record.kind)?.trim();
  const kind: GoalActivity['kind'] =
    kindValue === 'training_attempt' || kindValue === 'verification' || kindValue === 'review'
      ? kindValue
      : 'evaluation';
  const resultValue = asRawString(record.result)?.trim();
  const result: GoalActivity['result'] =
    resultValue === 'passed' ||
    resultValue === 'failed' ||
    resultValue === 'pending' ||
    resultValue === 'completed'
      ? resultValue
      : 'unknown';
  return {
    activityId,
    kind,
    summary: asRawString(record.summary) ?? '',
    result,
    concept: asRawString(record.concept) ?? '',
    occurredAt: asRawString(record.occurred_at) ?? asRawString(record.occurredAt) ?? '',
    evidenceRefs: asRawStringArray(record.evidence_refs ?? record.evidenceRefs) ?? [],
    ...(asRawString(record.event_key ?? record.eventKey)
      ? { eventKey: asRawString(record.event_key ?? record.eventKey) }
      : {}),
  };
}

/**
 * Normalize the server-owned GoalSession from either alias shape:
 * `/session/start` emits camelCase, `/snapshot` emits snake_case.
 */
export function normalizeGoalSession(value: unknown): GoalSession | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const goalId = (asRawString(record.goal_id) ?? asRawString(record.goalId))?.trim();
  const title = asRawString(record.title)?.trim();
  if (!goalId || !title) return undefined;
  const statusValue = asRawString(record.status)?.trim();
  const status: GoalSession['status'] =
    statusValue === 'paused' || statusValue === 'completed' ? statusValue : 'active';
  const sourceValue = asRawString(record.source)?.trim();
  const source: GoalSession['source'] =
    sourceValue === 'coach_detected' || sourceValue === 'plan_stage' ? sourceValue : 'user_explicit';
  const activities = (asRecordArray(record.activities) ?? [])
    .map(normalizeGoalActivity)
    .filter((item): item is GoalActivity => Boolean(item));
  const latestValue = record.latest_activity ?? record.latestActivity;
  const latestActivity = latestValue === null ? undefined : normalizeGoalActivity(latestValue);
  const planId = asRawString(record.plan_id) ?? asRawString(record.planId);
  const stageId = asRawString(record.stage_id) ?? asRawString(record.stageId);
  const sessionId = asRawString(record.session_id) ?? asRawString(record.sessionId);
  const lastActivityAt = asRawString(record.last_activity_at) ?? asRawString(record.lastActivityAt);
  const completedAt = asRawString(record.completed_at) ?? asRawString(record.completedAt);
  return {
    goalId,
    workspaceId: asRawString(record.workspace_id) ?? asRawString(record.workspaceId) ?? '',
    sessionId: sessionId ?? null,
    title,
    concept: asRawString(record.concept) ?? '',
    capability: asRawString(record.capability) ?? '',
    planId: planId ?? null,
    stageId: stageId ?? null,
    status,
    source,
    currentPosition: asRawString(record.current_position) ?? asRawString(record.currentPosition) ?? '',
    latestActivity,
    activities,
    activityCount: asNumber(record.activity_count ?? record.activityCount) ?? activities.length,
    evidenceCount: asNumber(record.evidence_count ?? record.evidenceCount) ?? 0,
    startedAt: asRawString(record.started_at) ?? asRawString(record.startedAt) ?? '',
    updatedAt: asRawString(record.updated_at) ?? asRawString(record.updatedAt) ?? '',
    lastActivityAt: lastActivityAt ?? null,
    completedAt: completedAt ?? null,
  };
}


export function normalizeLatestTokenUsage(value: unknown): LatestTokenUsage | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }
  const readCount = (...candidates: unknown[]): number | undefined => {
    for (const candidate of candidates) {
      const numeric = asNumber(candidate);
      if (numeric !== undefined && numeric >= 0) {
        return Math.floor(numeric);
      }
    }
    return undefined;
  };
  const promptTokens = readCount(
    record.promptTokens,
    record.prompt_tokens,
    record.inputTokens,
    record.input_tokens,
  );
  const completionTokens = readCount(
    record.completionTokens,
    record.completion_tokens,
    record.outputTokens,
    record.output_tokens,
  );
  const cachedTokens =
    readCount(
      record.cachedTokens,
      record.cached_tokens,
      record.cacheReadInputTokens,
      record.cache_read_input_tokens,
    ) ?? 0;
  const explicitTotal = readCount(record.totalTokens, record.total_tokens);
  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    explicitTotal === undefined
  ) {
    return undefined;
  }
  const totalTokens =
    explicitTotal ?? (promptTokens ?? 0) + (completionTokens ?? 0);
  if (totalTokens <= 0 && (promptTokens ?? 0) <= 0 && (completionTokens ?? 0) <= 0) {
    return undefined;
  }
  const model = asString(record.model);
  const updatedAt = asString(record.updatedAt ?? record.updated_at);
  return {
    promptTokens: promptTokens ?? 0,
    completionTokens: completionTokens ?? 0,
    cachedTokens,
    totalTokens,
    ...(model ? { model } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

/**
 * Canonical Sidecar snapshot -> BootstrapData mapper used by Browser Side Panel
 * and Browser Preview (and aligned with VS Code host workbenchData.ts).
 */
export function mapCanonicalSidecarSnapshotToBootstrapData(
  snapshot: unknown,
  baseline: BootstrapData,
  options: MapSidecarSnapshotOptions,
): BootstrapData {
  const record = asRecord(snapshot);
  const memory = asRecord(record?.memory);
  const profile = asRecord(record?.profile);
  const plan = asRecord(record?.plan);
  const currentTask = asRecord(record?.current_task ?? record?.task);
  const evaluation = asRecord(record?.evaluation);
  const normalizeText = options.normalizeText ?? asRawString;
  const snapshotProvider = asRecord(record?.workspace_provider ?? record?.provider);
  const providerSummary =
    options.workspaceProvider ??
    (snapshotProvider as RedactedWorkspaceProviderSummary | undefined);

  const memoryWorkspaceRaw = asRecord(memory?.workspace);
  const workspaceId =
    asString(memoryWorkspaceRaw?.workspace_id ?? memoryWorkspaceRaw?.workspaceId) ??
    asString(record?.workspace_id ?? record?.workspaceId) ??
    options.workspaceId ??
    "browser-workspace";
  const workspaceName =
    options.workspaceName ||
    asString(record?.workspace_name ?? record?.workspaceName) ||
    workspaceId;

  const providerConfigured = Boolean(
    options.paired &&
      (providerSummary?.configured === true || Boolean(asString(providerSummary?.model))),
  );
  const protocol = normalizeProviderProtocol(
    asString(providerSummary?.protocol) ?? "openai_chat_completions_compatible",
  );
  const capabilities = mapCapabilities(
    asRecord(providerSummary?.capabilities),
    providerConfigured,
  );
  const modelName = asString(providerSummary?.model) ?? "";
  const providerName =
    asString(providerSummary?.name) ?? (providerConfigured ? "Trainer Host" : "");
  const checkedAt = new Date().toISOString();

  const providerConfig: ProviderConfigView = {
    configured: providerConfigured,
    name: providerName,
    baseUrl: providerConfigured ? "loopback://trainer-sidecar" : "",
    model: modelName,
    apiKeyConfigured:
      providerConfigured &&
      Boolean(providerSummary?.api_key_configured ?? providerSummary?.apiKeyConfigured ?? true),
    capabilities,
    availableModels: modelName ? [modelName] : [],
    resolvedModel: modelName || undefined,
    modelListStatus: providerConfigured ? "ready" : "idle",
    protocol,
    protocolFamily: providerProtocolFamily(protocol),
    credentialMode: "ui_proxy",
    ...(providerConfigured
      ? {
          lastTestResult: {
            ok: true,
            status: "connected",
            detail: "Paired with local Trainer workspace",
            checkedAt,
            workspaceId,
            providerName,
            baseUrl: "loopback://trainer-sidecar",
            model: modelName,
            protocol,
            protocolFamily: providerProtocolFamily(protocol),
            toolsReady: capabilities.tools,
            toolProbeStatus: capabilities.tools ? "verified" : "unverified",
            streamingReady: capabilities.streaming,
            streamProbeStatus: capabilities.streaming ? "verified" : "unverified",
            capabilityEvidence: [
              {
                name: "tools",
                declared: capabilities.tools,
                observed: capabilities.tools ? true : null,
                state: capabilities.tools ? "verified" : "unverified",
              },
            ],
          },
        }
      : {}),
  };

  const planStagesRaw = Array.isArray(plan?.stages) ? plan.stages : [];
  const mappedStages: PlanStage[] = planStagesRaw.map((stageItem, idx) => {
    const stage = asRecord(stageItem);
    const statusRaw = asString(stage?.status);
    const resourceIds = asStringArray(stage?.resources ?? stage?.resourceIds);
    return {
      id: asString(stage?.id) ?? `stage-${idx + 1}`,
      title: asString(stage?.title) ?? `Stage ${idx + 1}`,
      objective: asString(stage?.goal ?? stage?.objective) ?? "",
      status:
        statusRaw === "active"
          ? "active"
          : statusRaw === "completed" || statusRaw === "done"
            ? "done"
            : "queued",
      ...(resourceIds?.length ? { resourceIds } : {}),
    };
  });

  const rawMessages = Array.isArray(record?.messages)
    ? record.messages
    : Array.isArray(record?.conversation)
      ? record.conversation
      : [];
  const rawResources = Array.isArray(memory?.resources)
    ? memory.resources
    : Array.isArray(record?.resources)
      ? record.resources
      : [];

  const humanCentric = extractHumanCentricSnapshotState(record, memory);
  const memoryWorkspace = mapMemoryWorkspaceRecord(memoryWorkspaceRaw, humanCentric, {
    workspaceId,
    workspaceName,
    previewMode: options.previewMode,
  });

  const mergedProfile = mergeCanonicalUserProfile({
    snapshotProfile: profile,
    globalUserProfile: humanCentric.globalUserProfile,
    projectOverride: humanCentric.projectProfileOverride,
    memoryWorkspace,
    fallback: baseline.profile,
  });

  const activeThread = mapActiveThread(memory?.active_thread ?? memory?.activeThread, normalizeText);
  const mappedMemoryTraining = mapWorkspaceTrainingState(memory, undefined);
  const trainingRaw = asRecord(
    record?.workspace_training_state ??
      record?.workspaceTrainingState ??
      memory?.training_state ??
      memory?.workspaceTrainingState,
  );
  const workspaceTrainingState: WorkspaceTrainingState = mappedMemoryTraining
    ? {
        ...mappedMemoryTraining,
        workspaceId: mappedMemoryTraining.workspaceId ?? workspaceId,
      }
    : trainingRaw
      ? { ...(trainingRaw as unknown as WorkspaceTrainingState), workspaceId }
      : { workspaceId };

  const coachOrientation =
    (normalizeCoachOrientationRecord(
      record?.coach_orientation ?? record?.coachOrientation,
    ) as CoachOrientationView | undefined) ??
    (normalizeCoachOrientationRecord(
      memoryWorkspaceRaw?.latest_coach_orientation ??
        memoryWorkspaceRaw?.latestCoachOrientation,
    ) as CoachOrientationView | undefined);

  const coachingAdaptation = normalizeCoachingAdaptationIdentity(
    memory?.coaching_adaptation ?? memory?.coachingAdaptation,
  ) as CoachingAdaptationProfile | undefined;

  const sandboxRoot = `sandbox:/${workspaceId}`;
  const activeTabLabel = formatTabDisplayLabel(options.activeTab);
  const researchBriefs = mapResearchBriefCatalog(memory?.asset_catalog ?? memory?.assetCatalog);
  const sandboxPreview = mapSandboxPreview(memory?.sandbox_preview ?? memory?.sandboxPreview);
  const authoritySource = options.previewMode ? "browser_preview" : "browser_sidepanel";
  const authorityReason = options.previewMode
    ? "browser_preview"
    : options.paired
      ? "paired_browser_sidepanel"
      : "unpaired_browser_sidepanel";
  const sandboxReady = options.previewMode ? true : options.paired;

  const latestTokenUsage = normalizeLatestTokenUsage(
    record?.latest_token_usage ??
      record?.latestTokenUsage ??
      memory?.latest_token_usage ??
      memory?.latestTokenUsage,
  );
  const hasGoalField = Boolean(record && hasOwn(record, "goal"));
  const normalizedGoal = hasGoalField ? normalizeGoalSession(record?.goal) : baseline.goal;

  return {
    ...baseline,
    ...(hasGoalField ? { goal: normalizedGoal } : {}),
    ...(latestTokenUsage ? { latestTokenUsage } : {}),
    sessionHistoryRestored: options.previewMode ? baseline.sessionHistoryRestored : rawMessages.length > 0,
    workspaceName,
    sessionLabel: asString(record?.session_id ?? record?.sessionId) ?? baseline.sessionLabel,
    connection: {
      state: options.paired ? "connected" : "offline",
      provider: {
        name: providerName,
        model: modelName,
        capabilities,
        protocol,
        protocolFamily: providerProtocolFamily(protocol),
      },
    },
    providerConfig,
    liveContext: {
      activeFile: activeTabLabel,
      activeLanguageId: options.activeTab?.url ? "markdown" : undefined,
      selectionRange: options.activeTab?.selection
        ? `${options.activeTab.selection.length} chars`
        : undefined,
      selectionPreview: options.activeTab?.selection || undefined,
      diagnosticsSummary: "",
      recentFiles: options.activeTab?.url ? [options.activeTab.url] : [],
      recentEditedFiles: [],
      relatedFiles: [],
    },
    profile: mergedProfile,
    ...(humanCentric.globalUserProfile
      ? { globalUserProfile: humanCentric.globalUserProfile }
      : {}),
    ...(humanCentric.userRelationshipMaturity
      ? { userRelationshipMaturity: humanCentric.userRelationshipMaturity }
      : {}),
    plan: {
      id: asString(plan?.id ?? plan?.plan_id) ?? baseline.plan.id,
      title: asString(plan?.title) ?? baseline.plan.title,
      frozen: asBoolean(plan?.frozen) ?? false,
      cadence: asString(plan?.cadence) ?? "",
      summary: normalizeText(plan?.summary) ?? "",
      currentStageId: asString(plan?.current_stage_id ?? plan?.currentStageId),
      currentStep: normalizeText(plan?.current_step ?? plan?.currentStep),
      whyNow: normalizeText(plan?.why_now ?? plan?.whyNow),
      verifyMethod: asStringArray(plan?.verify_method ?? plan?.verifyMethod),
      blockedReason: normalizeText(plan?.blocked_reason ?? plan?.blockedReason),
      nextAfterCurrent: normalizeText(plan?.next_after_current ?? plan?.nextAfterCurrent),
      revision: asNumber(plan?._plan_revision ?? plan?.revision),
      stages: mappedStages,
    },
    task: {
      id: asString(currentTask?.id) ?? baseline.task.id,
      title: asString(currentTask?.title) ?? "",
      description:
        asString(currentTask?.natural_language_goal ?? currentTask?.description) ?? "",
      constraints: asStringArray(currentTask?.constraints) ?? [],
      acceptanceCriteria:
        asStringArray(currentTask?.verification_strategy ?? currentTask?.outputs ?? currentTask?.acceptanceCriteria) ??
        [],
      nextActionLabel: "Continue",
    },
    evaluation: {
      headline: asString(evaluation?.summary ?? evaluation?.headline) ?? "",
      summary: asString(evaluation?.summary) ?? "",
      passRate: asNumber(evaluation?.pass_rate ?? evaluation?.passRate) ?? 0,
      updatedAt: asString(evaluation?.updated_at ?? evaluation?.updatedAt) ?? baseline.evaluation.updatedAt,
      checks: [],
      nextStep: asString(evaluation?.next_step ?? evaluation?.nextStep) ?? "",
    },
    memory: {
      ...(researchBriefs?.length || options.previewMode ? { researchBriefs: researchBriefs ?? [] } : {}),
      currentFocus:
        normalizeText(memory?.current_focus ?? memory?.recent_summary) ?? "",
      weakSpots: asStringArray(memory?.weaknesses ?? memory?.weakSpots) ?? [],
      recentWins: asStringArray(memory?.recent_wins ?? memory?.recentWins) ?? [],
      reviewSummary: normalizeText(memory?.review_rhythm ?? memory?.reviewSummary) ?? "",
      reviewRhythm: normalizeText(memory?.review_rhythm ?? memory?.reviewRhythm) ?? "",
      dueReviews: mapDueReviews(memory?.due_reviews ?? memory?.dueReviews, undefined, false, options.previewMode ? "review" : "复习项"),
      teachingObservations:
        asStringArray(memory?.teaching_observations ?? memory?.teachingObservations) ?? [],
      ...(asRawString(memory?.coach_anchor) ? { coachAnchor: asRawString(memory?.coach_anchor) } : {}),
      ...(asRawString(memory?.top_weakness) ? { topWeakness: asRawString(memory?.top_weakness) } : {}),
      ...(asRawStringArray(memory?.lowest_mastery_concepts)
        ? { lowestMasteryConcepts: asRawStringArray(memory?.lowest_mastery_concepts) }
        : options.previewMode
          ? { lowestMasteryConcepts: [] }
          : {}),
      ...(coachingAdaptation ? { coachingAdaptation } : {}),
      dueReviewCount: asNumber(memory?.due_review_count ?? memory?.dueReviewCount) ?? 0,
      ...(asRawString(memory?.pace_signal) ? { paceSignal: asRawString(memory?.pace_signal) } : {}),
      activeThread,
      memoryEvidence:
        asStringArray(memory?.memory_evidence ?? memory?.memoryEvidence) ?? [],
      workspaceUnderstanding: mapWorkspaceUnderstanding(
        memory?.workspace_understanding ?? memory?.workspaceUnderstanding,
      ),
      ...humanCentric,
      sandboxState: {
        ready: sandboxReady,
        rootPath: sandboxRoot,
        sandboxRootPath: sandboxRoot,
        activeWorkspaceRoot: sandboxRoot,
        authority: {
          authoritySource,
          authorityMode: "trainer_sandbox",
          authorityScope: "trainer_sandbox",
          resourceWriteAllowed: sandboxReady,
          resourceWriteEvidence: {
            operation: "write",
            scope: "trainer_sandbox",
            targetRoot: sandboxRoot,
            allowed: sandboxReady,
            reason: authorityReason,
          },
          permissionLevel: "workspace",
          allowedOperations: sandboxReady ? ["read", "write"] : ["read"],
          nextSafeAction: "continue",
        },
      },
      ...(sandboxPreview ? { sandboxPreview } : {}),
      workspace: memoryWorkspace,
    },
    workspaceTrainingState,
    coachingState: mapCoachingState(record?.coaching_state, normalizeText),
    coachTurn: mapCoachTurn(record?.coach_turn ?? record?.coachTurn, normalizeText),
    coachFocus: mapCoachFocus(record?.coach_context ?? record?.coachFocus, normalizeText),
    coachOrientation,
    planRuntimeStatus: mapPlanRuntimeStatus(
      record?.plan_runtime_status ?? record?.planRuntimeStatus,
      normalizeText,
    ),
    implementationGuide: mapImplementationGuide(
      record?.implementation_guide ?? record?.implementationGuide,
      normalizeText,
    ),
    projectIdeas: mapProjectIdeas(record?.project_ideas ?? record?.projectIdeas, normalizeText) ?? (options.previewMode ? [] : undefined),
    projectAdaptationGuide: mapProjectAdaptationGuide(
      record?.project_adaptation_guide ?? record?.adaptation_guide ?? record?.projectAdaptationGuide,
    ),
    principleNotes: mapPrincipleNote(
      record?.principle_notes ?? record?.principle_note ?? record?.principleNotes,
    ),
    reviewQueueSummary: normalizeText(record?.review_queue_summary) ?? "",
    nextReviewDue: asString(record?.next_review_due),
    streamingState: createEmptyTrainerStreamingState(),
    resources: rawResources.map((item, idx) => mapResourceRecord(item, idx)!),
    conversation: rawMessages.map((item, idx) =>
      mapConversationMessage(item, idx, { previewMode: options.previewMode, normalizeText }),
    ),
    suggestedActions: [],
    commands: options.previewMode ? [] : trainerCommandCatalog.map((command) => ({ ...command })),
  };
}
