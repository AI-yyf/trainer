import { trainerCommandCatalog } from "./commands";
import { normalizeCoachOrientationRecord } from "./coachOrientationGovernance";
import {
  normalizeCoachAnswerMode,
  normalizeTeachingStyle,
  normalizeUserRelationshipMaturity,
  type ActiveThread,
  type BootstrapData,
  type CapabilityFlags,
  type CapabilityGrowthEvent,
  type CapabilityProfileEntry,
  type CoachingAdaptationProfile,
  type CoachingState,
  type CoachMemoryScope,
  type CoachOrientationView,
  type CoachTurnSummary,
  type ComposerLanguage,
  type ConversationMessage,
  type CrossDomainCapabilityOverview,
  type GlobalMemoryProjection,
  type GlobalUserProfile,
  type ImplementationGuide,
  type PersonalMemoryItem,
  type PersonalMemoryKind,
  type PersonalMemoryProvenance,
  type PersonalMemoryStatus,
  type PlanRuntimeStatus,
  type PlanStage,
  type ProjectIdea,
  type ProjectProfileOverride,
  type ProviderConfigView,
  type ResourceRecord,
  type ReviewCadence,
  type ReviewQueueItem,
  type ReviewReminderMode,
  type UserIdentityFileInfo,
  type UserIdentityFilesSnapshot,
  type UserProfile,
  type UserRelationshipMaturity,
  type WorkingSetMode,
  type WorkspaceTrainingState,
  type WorkspaceUnderstandingSnapshot,
} from "./models";
import { createEmptyTrainerStreamingState } from "./protocol";
import { normalizeProviderProtocol, providerProtocolFamily } from "./providerProtocols";
import { normalizeTrainerCustomSkills } from "./skillCatalog";
import { normalizeCoachingAdaptationIdentity } from "./workspaceRecoveryGovernance";

export interface BrowserTabLiveSummary {
  url: string;
  title: string;
  selection?: string;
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

export function normalizeProjectProfileOverride(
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

export function normalizePersonalMemoryItem(value: unknown): PersonalMemoryItem | undefined {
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

export function normalizeIdentityFileInfo(value: unknown): UserIdentityFileInfo | undefined {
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

export function normalizeCapabilityProfile(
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

export function normalizeCapabilityGrowthHistory(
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

export function normalizeGlobalMemoryProjection(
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

export interface HumanCentricSnapshotState {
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

function toCoachMemoryScope(value: string | undefined): CoachMemoryScope | undefined {
  if (value === "personal" || value === "project" || value === "session") {
    return value;
  }
  return undefined;
}

function toWorkingSetMode(value: string | undefined): WorkingSetMode | undefined {
  if (value === "focused" || value === "balanced" || value === "broad") {
    return value;
  }
  return undefined;
}

function toReviewCadence(value: string | undefined): ReviewCadence | undefined {
  if (value === "light" || value === "steady" || value === "active") {
    return value;
  }
  return undefined;
}

function toReviewReminderMode(value: string | undefined): ReviewReminderMode | undefined {
  if (value === "due" || value === "ahead" || value === "digest") {
    return value;
  }
  return undefined;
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

function mapConversationMessage(raw: unknown, index: number): ConversationMessage {
  const record = asRecord(raw);
  const roleRaw = asString(record?.role);
  const role: ConversationMessage["role"] =
    roleRaw === "user" || roleRaw === "system" ? roleRaw : "assistant";
  const body =
    (typeof record?.body === "string" ? record.body : undefined) ??
    (typeof record?.content === "string" ? record.content : undefined) ??
    "";
  return {
    id: asString(record?.id) ?? asString(record?.message_id) ?? `msg-${index + 1}`,
    role,
    author:
      asString(record?.author) ??
      (role === "user" ? "You" : role === "system" ? "System" : "Trainer"),
    body,
    timestamp: asString(record?.timestamp) ?? asString(record?.created_at) ?? "",
    sourceResourceIds: asStringArray(
      record?.sourceResourceIds ?? record?.source_resource_ids,
    ),
    contextNote: asString(record?.contextNote ?? record?.context_note),
    sourceNote: asString(record?.sourceNote ?? record?.source_note),
  };
}

function mapResourceRecord(raw: unknown, index: number): ResourceRecord {
  const record = asRecord(raw);
  const kindRaw = asString(record?.kind ?? record?.resource_kind) ?? "url";
  const allowedKinds = new Set([
    "pdf",
    "epub",
    "docx",
    "pptx",
    "html",
    "image",
    "markdown",
    "text",
    "code",
    "url",
    "video",
  ]);
  const kind = (allowedKinds.has(kindRaw) ? kindRaw : "url") as ResourceRecord["kind"];
  const statusRaw = asString(record?.status);
  const status: ResourceRecord["status"] =
    statusRaw === "indexing" || statusRaw === "attention" ? statusRaw : "ready";

  return {
    id: asString(record?.id ?? record?.resource_id) ?? `resource-${index + 1}`,
    title: asString(record?.title ?? record?.name) ?? "Resource",
    kind,
    status,
    summary: asString(record?.summary ?? record?.excerpt) ?? "",
    source: asString(record?.source ?? record?.url),
    canonicalSource: asString(record?.canonicalSource ?? record?.canonical_source),
    collectionPath: asString(record?.collectionPath ?? record?.collection_path),
    tags: asStringArray(record?.tags),
    trustState: asString(record?.trustState ?? record?.trust_state),
    indexState: asString(record?.indexState ?? record?.index_state),
    updatedAt: asString(record?.updatedAt ?? record?.updated_at),
  };
}

function mapDueReviews(raw: unknown): ReviewQueueItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const items: ReviewQueueItem[] = [];
  for (const entry of raw) {
    const record = asRecord(entry);
    const concept = asString(record?.concept);
    if (!concept) {
      continue;
    }
    const sourceRaw = asString(record?.source);
    const source: ReviewQueueItem["source"] =
      sourceRaw === "mastery" || sourceRaw === "reflection" || sourceRaw === "plan"
        ? sourceRaw
        : "weakness";
    const severityRaw = asString(record?.severity);
    const severity: ReviewQueueItem["severity"] =
      severityRaw === "low" || severityRaw === "high" ? severityRaw : "medium";
    const surfaceRaw = asString(record?.surfaceMode ?? record?.surface_mode);
    const surfaceMode =
      surfaceRaw === "due" || surfaceRaw === "ahead" || surfaceRaw === "digest"
        ? surfaceRaw
        : undefined;
    items.push({
      concept,
      reason: asString(record?.reason) ?? "",
      dueAt: asString(record?.dueAt ?? record?.due_at),
      source,
      severity,
      ...(surfaceMode ? { surfaceMode } : {}),
      focusArea: asString(record?.focusArea ?? record?.focus_area),
      intervalDays: asNumber(record?.intervalDays ?? record?.interval_days),
      masteryScore: asNumber(record?.masteryScore ?? record?.master_score ?? record?.mastery_score),
    });
  }
  return items;
}

function mapPlanRuntimeStatusSimple(raw: unknown): PlanRuntimeStatus | undefined {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const reviewPoints = Array.isArray(record.review_points ?? record.reviewPoints)
    ? ((record.review_points ?? record.reviewPoints) as unknown[])
        .map((point) => {
          const r = asRecord(point);
          const concept = asString(r?.concept);
          const reason = asString(r?.reason) ?? "";
          if (!concept) {
            return undefined;
          }
          const severityRaw = asString(r?.severity);
          const severity: "low" | "medium" | "high" | undefined =
            severityRaw === "low" || severityRaw === "medium" || severityRaw === "high"
              ? severityRaw
              : undefined;
          return {
            concept,
            reason,
            severity,
            dueAt: asString(r?.due_at ?? r?.dueAt),
            source: asString(r?.source),
          };
        })
        .filter((p): p is NonNullable<typeof p> => p !== undefined)
    : [];
  const currentStage = asRecord(record.current_stage ?? record.currentStage);
  return {
    ...(currentStage
      ? {
          currentStage: {
            id: asString(currentStage.id),
            title: asString(currentStage.title),
            goal: asString(currentStage.goal),
            status: asString(currentStage.status),
          },
        }
      : {}),
    reviewPoints,
    currentStageId: asString(record.current_stage_id ?? record.currentStageId),
    currentStep: asString(record.current_step ?? record.currentStep),
    whyNow: asString(record.why_now ?? record.whyNow),
    verifyMethod: asStringArray(record.verify_method ?? record.verifyMethod),
    blockedReason: asString(record.blocked_reason ?? record.blockedReason),
    nextAfterCurrent: asString(record.next_after_current ?? record.nextAfterCurrent),
    recovered: asBoolean(record.recovered),
    revision: asNumber(record.revision),
  };
}

function mapCoachTurnSimple(raw: unknown): CoachTurnSummary | undefined {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const summary = asString(record.summary);
  const nextStep = asString(record.next_step ?? record.nextStep);
  if (!summary && !nextStep) {
    return undefined;
  }
  const signalRaw = asString(record.learner_signal ?? record.learnerSignal);
  const learnerSignal: CoachTurnSummary["learnerSignal"] =
    signalRaw === "blocked" || signalRaw === "uncertain" || signalRaw === "curious"
      ? signalRaw
      : "steady";
  return {
    scenario: (asString(record.scenario) ?? "general") as CoachTurnSummary["scenario"],
    learnerSignal,
    summary: summary ?? "",
    nextStep: nextStep ?? "",
    encouragement: asString(record.encouragement),
    activeStage: asString(record.active_stage ?? record.activeStage),
    activeTask: asString(record.active_task ?? record.activeTask),
    dueReviewCount: asNumber(record.due_review_count ?? record.dueReviewCount),
    requiresConfirmation: asBoolean(
      record.requires_confirmation ?? record.requiresConfirmation,
    ),
  };
}

function mapWorkspaceUnderstandingSimple(
  raw: unknown,
): WorkspaceUnderstandingSnapshot | undefined {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const repoSummary = asString(record.repo_summary ?? record.repoSummary);
  const resourceBrief = asString(record.resource_brief ?? record.resourceBrief);
  const entryPoints = asStringArray(record.entry_points ?? record.entryPoints) ?? [];
  const featureLanes = asStringArray(record.feature_lanes ?? record.featureLanes) ?? [];
  const riskZones = asStringArray(record.risk_zones ?? record.riskZones) ?? [];
  const trainingOpportunities =
    asStringArray(record.training_opportunities ?? record.trainingOpportunities) ?? [];
  if (
    !repoSummary &&
    !resourceBrief &&
    entryPoints.length === 0 &&
    featureLanes.length === 0
  ) {
    return undefined;
  }
  return {
    repoSummary: repoSummary ?? "",
    entryPoints,
    featureLanes,
    riskZones,
    trainingOpportunities,
    resourceBrief: resourceBrief ?? "",
    updatedAt: asString(record.updated_at ?? record.updatedAt) ?? "",
  };
}

function mapImplementationGuideSimple(raw: unknown): ImplementationGuide | undefined {
  const record = asRecord(raw);
  if (!record) {
    return undefined;
  }
  const ideaSummary = asString(record.idea_summary ?? record.ideaSummary);
  if (!ideaSummary) {
    return undefined;
  }
  return {
    ideaSummary,
    scopeBoundary: asString(record.scope_boundary ?? record.scopeBoundary) ?? "",
    mvpDefinition: asString(record.mvp_definition ?? record.mvpDefinition) ?? "",
    currentStep: asString(record.current_step ?? record.currentStep) ?? "",
    nextSteps: asStringArray(record.next_steps ?? record.nextSteps) ?? [],
    validationStrategy:
      asStringArray(record.validation_strategy ?? record.validationStrategy) ?? [],
    openQuestions: asStringArray(record.open_questions ?? record.openQuestions) ?? [],
    teachingGoal: asString(record.teaching_goal ?? record.teachingGoal),
    successSignal: asString(record.success_signal ?? record.successSignal),
    fallbackStep: asString(record.fallback_step ?? record.fallbackStep),
  };
}

function mapProjectIdeasSimple(raw: unknown): ProjectIdea[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const ideas = raw
    .map((entry, index): ProjectIdea | undefined => {
      const r = asRecord(entry);
      const title = asString(r?.title);
      if (!r || !title) {
        return undefined;
      }
      return {
        id: asString(r.id) ?? `idea-${index + 1}`,
        title,
        summary: asString(r.summary) ?? "",
        sourceArea: asString(r.source_area ?? r.sourceArea) ?? "",
        ideaKind: (asString(r.idea_kind ?? r.ideaKind) ?? "feature") as ProjectIdea["ideaKind"],
        learningValue: asString(r.learning_value ?? r.learningValue) ?? "",
        engineeringValue: asString(r.engineering_value ?? r.engineeringValue) ?? "",
        difficulty: asString(r.difficulty) ?? "medium",
        suggestedScope: asString(r.suggested_scope ?? r.suggestedScope) ?? "",
        firstStep: asString(r.first_step ?? r.firstStep) ?? "",
        acceptanceSignals:
          asStringArray(r.acceptance_signals ?? r.acceptanceSignals) ?? [],
        whyNow: asString(r.why_now ?? r.whyNow) ?? "",
      };
    })
    .filter((item): item is ProjectIdea => item !== undefined);
  return ideas.length > 0 ? ideas : undefined;
}

/**
 * Canonical Sidecar snapshot -> BootstrapData mapper used by Browser Side Panel
 * (and aligned with VS Code host `workbenchData.ts`).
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
  const snapshotProvider = asRecord(record?.workspace_provider ?? record?.provider);
  const providerSummary =
    options.workspaceProvider ??
    (snapshotProvider as RedactedWorkspaceProviderSummary | undefined);

  const workspaceId =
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
      (providerSummary?.api_key_configured ?? providerSummary?.apiKeyConfigured ?? true),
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

  const memoryWorkspaceRaw = asRecord(memory?.workspace);
  const humanCentric = extractHumanCentricSnapshotState(record, memory);

  const responseLanguageRaw =
    humanCentric.globalUserProfile?.responseLanguage ??
    asString(memoryWorkspaceRaw?.response_language ?? memoryWorkspaceRaw?.responseLanguage);
  const responseLanguage = responseLanguageRaw as ComposerLanguage | undefined;

  const coachDefaultsRaw = asRecord(
    memoryWorkspaceRaw?.coach_defaults ?? memoryWorkspaceRaw?.coachDefaults,
  );
  const togglesRaw = asRecord(
    coachDefaultsRaw?.workspace_memory_toggles ??
      coachDefaultsRaw?.workspaceMemoryToggles ??
      memoryWorkspaceRaw?.workspace_memory_toggles,
  );
  const customSkillsFromWorkspace = normalizeTrainerCustomSkills(
    coachDefaultsRaw?.custom_skills ?? coachDefaultsRaw?.customSkills,
  );
  const mergedCustomSkills =
    humanCentric.globalUserProfile?.customSkills ?? customSkillsFromWorkspace;

  const coachDefaults: NonNullable<BootstrapData["memory"]["workspace"]>["coachDefaults"] = {
    memoryScope:
      toCoachMemoryScope(
        asString(
          coachDefaultsRaw?.memory_scope ??
            coachDefaultsRaw?.memoryScope ??
            memoryWorkspaceRaw?.memory_scope,
        ),
      ) ?? "personal",
    workingSetMode:
      toWorkingSetMode(
        asString(
          coachDefaultsRaw?.working_set_mode ?? coachDefaultsRaw?.workingSetMode,
        ),
      ) ?? "balanced",
    reviewCadence:
      toReviewCadence(
        asString(coachDefaultsRaw?.review_cadence ?? coachDefaultsRaw?.reviewCadence),
      ) ?? "steady",
    reviewReminderMode:
      toReviewReminderMode(
        asString(
          coachDefaultsRaw?.review_reminder_mode ??
            coachDefaultsRaw?.reviewReminderMode,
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
  };

  const memoryWorkspace: NonNullable<BootstrapData["memory"]["workspace"]> = {
    workspaceId,
    windowTrusted: true,
    ...(responseLanguage ? { responseLanguage } : {}),
    ...(asString(memoryWorkspaceRaw?.answer_mode ?? memoryWorkspaceRaw?.answerMode)
      ? {
          answerMode: normalizeCoachAnswerMode(
            asString(memoryWorkspaceRaw?.answer_mode ?? memoryWorkspaceRaw?.answerMode),
          ),
        }
      : {}),
    trainerWorkspace: {
      status: "managed",
      projectId: workspaceId,
      projectName: workspaceName,
    },
    coachDefaults,
    ...(asString(memoryWorkspaceRaw?.learner_name ?? memoryWorkspaceRaw?.learnerName)
      ? {
          learnerName: asString(
            memoryWorkspaceRaw?.learner_name ?? memoryWorkspaceRaw?.learnerName,
          ),
        }
      : {}),
    ...(humanCentric.projectProfileOverride?.projectContext ||
    asString(memoryWorkspaceRaw?.project_context ?? memoryWorkspaceRaw?.projectContext)
      ? {
          projectContext:
            humanCentric.projectProfileOverride?.projectContext ??
            asString(memoryWorkspaceRaw?.project_context ?? memoryWorkspaceRaw?.projectContext),
        }
      : {}),
  } as NonNullable<BootstrapData["memory"]["workspace"]>;

  const mergedProfile = mergeCanonicalUserProfile({
    snapshotProfile: profile,
    globalUserProfile: humanCentric.globalUserProfile,
    projectOverride: humanCentric.projectProfileOverride,
    memoryWorkspace,
    fallback: baseline.profile,
  });

  const activeThreadRaw = asRecord(memory?.active_thread ?? memory?.activeThread);
  const activeThread: ActiveThread | undefined = activeThreadRaw
    ? {
        scenario: asString(activeThreadRaw.scenario),
        focusArea: asString(activeThreadRaw.focus_area ?? activeThreadRaw.focusArea),
        summary: asString(activeThreadRaw.summary),
        nextStep: asString(activeThreadRaw.next_step ?? activeThreadRaw.nextStep),
        blocker: asString(activeThreadRaw.blocker),
      }
    : undefined;

  const trainingRaw = asRecord(
    record?.workspace_training_state ??
      record?.workspaceTrainingState ??
      memory?.training_state ??
      memory?.workspaceTrainingState,
  );
  const workspaceTrainingState: WorkspaceTrainingState | undefined = trainingRaw
    ? ({
        ...(trainingRaw as unknown as WorkspaceTrainingState),
        workspaceId,
      })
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

  return {
    ...baseline,
    sessionHistoryRestored: rawMessages.length > 0,
    workspaceName,
    sessionLabel: asString(record?.session_id ?? record?.sessionId) ?? "",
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
      id: asString(plan?.id ?? plan?.plan_id) ?? "",
      title: asString(plan?.title) ?? "",
      frozen: asBoolean(plan?.frozen) ?? false,
      cadence: asString(plan?.cadence) ?? "",
      summary: asString(plan?.summary) ?? "",
      currentStageId: asString(plan?.current_stage_id ?? plan?.currentStageId),
      currentStep: asString(plan?.current_step ?? plan?.currentStep),
      whyNow: asString(plan?.why_now ?? plan?.whyNow),
      verifyMethod: asStringArray(plan?.verify_method ?? plan?.verifyMethod),
      blockedReason: asString(plan?.blocked_reason ?? plan?.blockedReason),
      nextAfterCurrent: asString(plan?.next_after_current ?? plan?.nextAfterCurrent),
      revision: asNumber(plan?._plan_revision ?? plan?.revision),
      stages: mappedStages,
    },
    task: {
      id: asString(currentTask?.id) ?? "",
      title: asString(currentTask?.title) ?? "",
      description:
        asString(currentTask?.natural_language_goal ?? currentTask?.description) ?? "",
      constraints: asStringArray(currentTask?.constraints) ?? [],
      acceptanceCriteria:
        asStringArray(currentTask?.verification_strategy ?? currentTask?.acceptanceCriteria) ??
        [],
      nextActionLabel: "Continue",
    },
    evaluation: {
      headline: asString(evaluation?.summary ?? evaluation?.headline) ?? "",
      summary: asString(evaluation?.summary) ?? "",
      passRate: asNumber(evaluation?.pass_rate ?? evaluation?.passRate) ?? 0,
      updatedAt: asString(evaluation?.updated_at ?? evaluation?.updatedAt) ?? "",
      checks: [],
      nextStep: asString(evaluation?.next_step ?? evaluation?.nextStep) ?? "",
    },
    memory: {
      currentFocus: asString(memory?.current_focus ?? memory?.recent_summary) ?? "",
      weakSpots: asStringArray(memory?.weaknesses ?? memory?.weakSpots) ?? [],
      recentWins: asStringArray(memory?.recent_wins ?? memory?.recentWins) ?? [],
      reviewSummary: asString(memory?.review_rhythm ?? memory?.reviewSummary) ?? "",
      reviewRhythm: asString(memory?.review_rhythm ?? memory?.reviewRhythm) ?? "",
      dueReviews: mapDueReviews(memory?.due_reviews ?? memory?.dueReviews),
      teachingObservations:
        asStringArray(memory?.teaching_observations ?? memory?.teachingObservations) ?? [],
      ...(coachingAdaptation ? { coachingAdaptation } : {}),
      dueReviewCount: asNumber(memory?.due_review_count ?? memory?.dueReviewCount) ?? 0,
      activeThread,
      memoryEvidence:
        asStringArray(memory?.memory_evidence ?? memory?.memoryEvidence) ?? [],
      workspaceUnderstanding: mapWorkspaceUnderstandingSimple(
        memory?.workspace_understanding ?? memory?.workspaceUnderstanding,
      ),
      ...humanCentric,
      sandboxState: {
        ready: options.paired,
        rootPath: sandboxRoot,
        sandboxRootPath: sandboxRoot,
        activeWorkspaceRoot: sandboxRoot,
        authority: {
          authoritySource: "browser_sidepanel",
          authorityMode: "trainer_sandbox",
          authorityScope: "trainer_sandbox",
          resourceWriteAllowed: options.paired,
          resourceWriteEvidence: {
            operation: "write",
            scope: "trainer_sandbox",
            targetRoot: sandboxRoot,
            allowed: options.paired,
            reason: options.paired ? "paired_browser_sidepanel" : "unpaired_browser_sidepanel",
          },
          permissionLevel: "workspace",
          allowedOperations: options.paired ? ["read", "write"] : ["read"],
          nextSafeAction: "continue",
        },
      },
      workspace: memoryWorkspace,
    },
    workspaceTrainingState,
    coachingState: asRecord(record?.coaching_state) as CoachingState | undefined,
    coachTurn: mapCoachTurnSimple(record?.coach_turn ?? record?.coachTurn),
    coachOrientation,
    planRuntimeStatus: mapPlanRuntimeStatusSimple(
      record?.plan_runtime_status ?? record?.planRuntimeStatus,
    ),
    implementationGuide: mapImplementationGuideSimple(
      record?.implementation_guide ?? record?.implementationGuide,
    ),
    projectIdeas: mapProjectIdeasSimple(record?.project_ideas ?? record?.projectIdeas),
    reviewQueueSummary: asString(record?.review_queue_summary) ?? "",
    nextReviewDue: asString(record?.next_review_due),
    streamingState: createEmptyTrainerStreamingState(),
    resources: rawResources.map((item, idx) => mapResourceRecord(item, idx)),
    conversation: rawMessages.map((item, idx) => mapConversationMessage(item, idx)),
    suggestedActions: [],
    commands: trainerCommandCatalog.map((command) => ({ ...command })),
  };
}
