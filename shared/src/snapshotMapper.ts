import { normalizeAssistanceLevel } from "./assistanceLevel";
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
import { deriveResourceTrustState } from "./resourcesOrientationGovernance";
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

function toSnakeKey(camel: string): string {
  return camel.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
}

export function pickRawStr(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: string,
  snake = toSnakeKey(camel),
): string | undefined {
  return asRawString(record?.[snake]) ?? asRawString(record?.[camel]) ?? fallback;
}

export function pickRawStrArr(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: string[],
  snake = toSnakeKey(camel),
): string[] | undefined {
  return asRawStringArray(record?.[snake] ?? record?.[camel]) ?? fallback;
}

export function pickRawStrings<K extends string>(
  record: Record<string, unknown> | undefined,
  keys: readonly K[],
  fallback?: Partial<Record<K, string>>,
): Partial<Record<K, string>> {
  const result: Partial<Record<K, string>> = {};
  for (const key of keys) {
    result[key] = pickRawStr(record, key, fallback?.[key]);
  }
  return result;
}

export function pickRawStringArrays<K extends string>(
  record: Record<string, unknown> | undefined,
  keys: readonly K[],
  fallback?: Partial<Record<K, string[]>>,
): Partial<Record<K, string[]>> {
  const result: Partial<Record<K, string[]>> = {};
  for (const key of keys) {
    result[key] = pickRawStrArr(record, key, fallback?.[key]);
  }
  return result;
}

export function pickStr(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: string,
  snake = toSnakeKey(camel),
): string | undefined {
  return asString(record?.[snake]) ?? asString(record?.[camel]) ?? fallback;
}

export function pickBool(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: boolean,
  snake = toSnakeKey(camel),
): boolean | undefined {
  return asBoolean(record?.[snake]) ?? asBoolean(record?.[camel]) ?? fallback;
}

export function pickNum(
  record: Record<string, unknown> | undefined,
  camel: string,
  fallback?: number,
  snake = toSnakeKey(camel),
): number | undefined {
  return asNumber(record?.[snake]) ?? asNumber(record?.[camel]) ?? fallback;
}

export function pickEnum<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback?: T,
): T | undefined {
  return value !== undefined && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function definedProps<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

function hasAnyPopulatedField<T extends object>(value: T, keys: readonly (keyof T)[]): boolean {
  return keys.some((key) => {
    const field = value[key];
    return Array.isArray(field) ? field.length > 0 : Boolean(field);
  });
}

export { normalizeTrainerCustomSkills };

const PERSONAL_MEMORY_KINDS = new Set<PersonalMemoryKind>([
  "preference", "cognitive_habit", "shared_episode", "coach_correction", "teaching_insight",
]);
const PERSONAL_MEMORY_PROVENANCES = new Set<PersonalMemoryProvenance>(["explicit_user", "verified_outcome", "model_inferred"]);
const PERSONAL_MEMORY_STATUSES = new Set<PersonalMemoryStatus>(["active", "superseded", "deleted"]);

export function normalizeGlobalUserProfile(value: unknown): GlobalUserProfile | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return {
    ownerId: pickStr(record, "ownerId") ?? "default",
    name: asRawString(record.name)?.trim() ?? "",
    background: asRawString(record.background)?.trim() ?? "",
    longTermGoals: asStringArray(record.longTermGoals ?? record.long_term_goals) ?? [],
    weeklyHours: pickNum(record, "weeklyHours") ?? 4,
    teachingStyle: normalizeTeachingStyle(pickStr(record, "teachingStyle")),
    answerPolicy: normalizeCoachAnswerMode(pickStr(record, "answerPolicy"), "auto"),
    responseLanguage: pickStr(record, "responseLanguage") ?? "zh-CN",
    learnerInstructions: asRawString(record.learnerInstructions ?? record.learner_instructions)?.trim() ?? "",
    preferredLibraries: asStringArray(record.preferredLibraries ?? record.preferred_libraries) ?? [],
    customSkills: normalizeTrainerCustomSkills(record.customSkills ?? record.custom_skills) ?? [],
    createdAt: pickStr(record, "createdAt"),
    updatedAt: pickStr(record, "updatedAt"),
  };
}

function normalizeProjectProfileOverride(value: unknown): ProjectProfileOverride | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return {
    workspaceId: pickStr(record, "workspaceId"),
    targetProject: pickStr(record, "targetProject"),
    projectContext: pickStr(record, "projectContext"),
    focusAreas: asStringArray(record.focusAreas ?? record.focus_areas),
    preferredRhythm: pickStr(record, "preferredRhythm"),
    preferredLearningMode: pickStr(record, "preferredLearningMode"),
    onboardingRequest: pickStr(record, "onboardingRequest"),
    updatedAt: pickStr(record, "updatedAt"),
  };
}

function normalizeNullableStringPair(
  record: Record<string, unknown>,
  camel: string,
  snake = toSnakeKey(camel),
): string | null | undefined {
  return record[camel] === null || record[snake] === null
    ? null
    : asString(record[camel] ?? record[snake]);
}

function normalizePersonalMemoryItem(value: unknown): PersonalMemoryItem | undefined {
  const record = asRecord(value);
  const id = asString(record?.id);
  const content = asString(record?.content);
  if (!record || !id || !content) return undefined;
  const kind = pickLiteralOr(asString(record.kind), PERSONAL_MEMORY_KINDS, "preference");
  const provenance = pickLiteralOr(asString(record.provenance), PERSONAL_MEMORY_PROVENANCES, "model_inferred");
  const status = pickLiteralOr(asString(record.status), PERSONAL_MEMORY_STATUSES, "active");
  const evidenceSummary = pickStr(record, "evidenceSummary");
  const title = asString(record.title);
  const supersededById = normalizeNullableStringPair(record, "supersededById");
  const supersededBy = normalizeNullableStringPair(record, "supersededBy") ?? supersededById;
  const confirmedByUser =
    pickBool(record, "confirmedByUser") ?? (provenance === "explicit_user" ? true : undefined);
  return {
    id,
    ownerId: pickStr(record, "ownerId"),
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
    sourceSessionId: normalizeNullableStringPair(record, "sourceSessionId"),
    sourceWorkspaceId: normalizeNullableStringPair(record, "sourceWorkspaceId"),
    supersededBy,
    ...(supersededById !== undefined ? { supersededById } : {}),
    supersedes: record.supersedes === null ? null : asString(record.supersedes),
    tags: asStringArray(record.tags),
    createdAt: pickStr(record, "createdAt"),
    updatedAt: pickStr(record, "updatedAt"),
  };
}

export function normalizePersonalMemoryItems(value: unknown): PersonalMemoryItem[] | undefined {
  return Array.isArray(value)
    ? value.map(normalizePersonalMemoryItem).filter((e): e is PersonalMemoryItem => e !== undefined)
    : undefined;
}

function normalizeIdentityFileInfo(value: unknown): UserIdentityFileInfo | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const fileName = asString(record.filename ?? record.name);
  const role = asString(record.role);
  const path = asString(record.path) ?? "";
  if (!fileName && !path) return undefined;
  const resolvedName = fileName ?? (path.split(/[\\/]/).pop() || "SOUL.md");
  const readOnly = pickBool(record, "readOnly") ?? (role ? role === "projected_readonly" : resolvedName !== "SOUL.md");
  const editable = asBoolean(record.editable) ?? (role ? role === "ssot_markdown" : !readOnly);
  return {
    name: resolvedName,
    ...(fileName ? { filename: fileName } : {}),
    ...(role ? { role } : {}),
    path,
    exists: asBoolean(record.exists) ?? Boolean(asRawString(record.content)),
    editable,
    readOnly,
    updatedAt: pickStr(record, "updatedAt"),
    byteSize: pickNum(record, "byteSize"),
    content: asRawString(record.content),
  };
}

export function normalizeIdentityFilesSnapshot(value: unknown): UserIdentityFilesSnapshot | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const filesRecord = asRecord(record.files) ?? record;
  const soul = normalizeIdentityFileInfo(filesRecord.soul ?? filesRecord["SOUL.md"]);
  const user = normalizeIdentityFileInfo(filesRecord.user ?? filesRecord["USER.md"]);
  const memory = normalizeIdentityFileInfo(filesRecord.memory ?? filesRecord["MEMORY.md"]);
  const teaching = normalizeIdentityFileInfo(filesRecord.teaching ?? filesRecord["TEACHING.md"]);
  const identityDir = pickStr(record, "identityDir") ?? "";
  if (!identityDir && !soul && !user && !memory && !teaching) return undefined;
  return { identityDir, ...definedProps({ soul, user, memory, teaching }) };
}

function normalizeCapabilityProfile(value: unknown): Record<string, CapabilityProfileEntry> | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const normalized: Record<string, CapabilityProfileEntry> = {};
  for (const [key, rawEntry] of Object.entries(record)) {
    const entry = asRecord(rawEntry);
    if (!entry) continue;
    const workspaceIds = asStringArray(entry.workspaceIds ?? entry.workspace_ids) ?? [];
    normalized[key] = {
      concept: asString(entry.concept) ?? key,
      verifiedCount: pickNum(entry, "verifiedCount") ?? 0,
      lastOutcome: pickStr(entry, "lastOutcome") ?? "",
      lastVerifiedAt: pickStr(entry, "lastVerifiedAt") ?? "",
      workspaceIds,
      sceneCount: pickNum(entry, "sceneCount") ?? workspaceIds.length,
    };
  }
  return normalized;
}

function normalizeCapabilityGrowthHistory(value: unknown): CapabilityGrowthEvent[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const events: CapabilityGrowthEvent[] = [];
  for (const item of value) {
    const entry = asRecord(item);
    const outcome = asString(entry?.outcome);
    if (!entry || !outcome) continue;
    events.push({
      outcome,
      concepts: asStringArray(entry.concepts) ?? [],
      verifiedAt: pickStr(entry, "verifiedAt") ?? "",
    });
  }
  return events;
}

function extractTeachingInsights(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      if (trimmed) items.push(trimmed);
      continue;
    }
    const record = asRecord(entry);
    if (!record) continue;
    const title = asString(record.title);
    const summary = asString(record.summary ?? record.content);
    const conceptCard = pickStr(record, "conceptCard");
    if (title && summary && title !== summary) items.push(`${title}: ${summary}`);
    else if (summary || title || conceptCard) items.push((summary ?? title ?? conceptCard)!);
  }
  return items;
}

function normalizeGlobalMemoryProjection(value: unknown): GlobalMemoryProjection | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const mapped = definedProps({
    capabilityProfile: normalizeCapabilityProfile(record.capabilityProfile ?? record.capability_profile),
    growthHistory: normalizeCapabilityGrowthHistory(record.growthHistory ?? record.growth_history),
    teachingInsights: extractTeachingInsights(record.teachingInsights ?? record.teaching_insights),
    preferences: asStringArray(record.preferences),
    longTermGoals: asStringArray(record.longTermGoals ?? record.long_term_goals),
    crossDomainSummary: pickStr(record, "crossDomainSummary"),
  });
  return Object.keys(mapped).length > 0 ? mapped : undefined;
}

export function normalizeCrossDomainCapabilityOverview(value: unknown): CrossDomainCapabilityOverview | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return {
    ownerId: pickStr(record, "ownerId"),
    capabilityProfile: normalizeCapabilityProfile(record.capabilityProfile ?? record.capability_profile) ?? {},
    growthHistory: normalizeCapabilityGrowthHistory(record.growthHistory ?? record.growth_history) ?? [],
    teachingInsights: extractTeachingInsights(record.teachingInsights ?? record.teaching_insights) ?? [],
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

export function coachSurfaceText(value: unknown): string | undefined {
  const text = asRawString(value);
  if (!text) return undefined;
  const normalized = text.trim().replace(/\s+/g, " ");
  return normalized && !looksLikeCoachSurfaceNoise(normalized) ? normalized : undefined;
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

export function pickLiteral<T extends string>(
  value: string | undefined,
  allowed: ReadonlySet<T>,
): T | undefined {
  return value !== undefined && allowed.has(value as T) ? (value as T) : undefined;
}

export function pickLiteralOr<T extends string>(
  value: string | undefined,
  allowed: ReadonlySet<T>,
  fallback: T,
): T {
  return pickLiteral(value, allowed) ?? fallback;
}

const ARTIFACT_KINDS = new Set<ConversationArtifact['kind']>([
  'task', 'plan', 'evaluation', 'idea_implementation', 'project_idea',
  'project_adaptation', 'principle', 'review', 'plan_update', 'next_step',
]);
const REVIEW_SOURCES = new Set<BootstrapData['memory']['dueReviews'][number]['source']>(['mastery', 'reflection', 'plan']);
const REVIEW_SEVERITIES = new Set<BootstrapData['memory']['dueReviews'][number]['severity']>(['high', 'medium']);
const REVIEW_SURFACE_MODES = new Set<NonNullable<BootstrapData['memory']['dueReviews'][number]['surfaceMode']>>(['due', 'ahead', 'digest']);
const COACHING_SCENARIOS = new Set<NonNullable<BootstrapData['coachingState']>['scenario']>([
  'onboarding', 'idea_implementation', 'project_idea', 'project_adaptation',
  'project_sourcing', 'principle', 'review', 'plan', 'task', 'next_task',
]);
const COACHING_MODES = new Set<NonNullable<BootstrapData['coachingState']>['answerMode']>(['balanced', 'direct']);
const TEACHING_MODES = new Set<NonNullable<BootstrapData['teachingDecision']>['mode']>([
  'onboarding', 'idea_implementation', 'project_idea_mining', 'project_adaptation',
  'planning', 'concept_teaching', 'engineering_challenge', 'review_reflection',
  'project_sourcing', 'principle_explanation', 'scaffold', 'balanced',
  'direct_rescue', 'challenge', 'reflection',
]);
const LEARNER_SIGNALS = new Set<NonNullable<BootstrapData['coachingState']>['learnerSignal']>(['blocked', 'uncertain', 'curious']);
const TONE_PROFILES = new Set<NonNullable<BootstrapData['teachingDecision']>['toneProfile']>([
  'guided_build', 'proactive_coach', 'steady_migration', 'teaching_clarity', 'review_loop', 'concise_rescue',
]);
const TONES = new Set<NonNullable<BootstrapData['toneDecision']>['tone']>(['encouraging', 'concise_rescue', 'reflective']);
const VERBOSITY_BIASES = new Set<NonNullable<BootstrapData['toneDecision']>['verbosityBias']>(['short', 'expanded']);
const URGENCY_LEVELS = new Set<NonNullable<BootstrapData['affectState']>['urgencyLevel']>(['low', 'high']);
const PROJECT_IDEA_KINDS = new Set<ProjectIdea['ideaKind']>(['refactor', 'test', 'architecture', 'developer_experience']);
const FOLDER_ROLES = new Set<NonNullable<FirstLookSummary['folderRole']>>([
  'empty_new_project', 'existing_engineering', 'algorithm_model', 'idea_scratchpad', 'learning_materials', 'mixed_uncertain',
]);
const PROJECT_TYPE_GUESSES = new Set<NonNullable<FirstLookSummary['projectTypeGuess']>>([
  'web_app', 'api_service', 'cli_tool', 'library_package', 'ml_model', 'notebook_research',
  'mobile_app', 'desktop_app', 'embedded_iot', 'data_pipeline', 'monorepo', 'documentation',
  'game', 'config_dotfiles', 'unknown',
]);
const SUGGESTED_ACTIONS = new Set<SuggestedAction['action']>(['plan', 'next_task', 'review', 'hint', 'retry_review', 'task']);
const CONTEXT_DETAILS = new Set<'focused' | 'balanced' | 'full'>(['focused', 'balanced', 'full']);
const MEMORY_SCOPES = new Set<'project' | 'personal' | 'session'>(['project', 'personal', 'session']);
const WORKING_SET_MODES = new Set<'focused' | 'balanced' | 'broad'>(['focused', 'balanced', 'broad']);
const REVIEW_CADENCES = new Set<'light' | 'steady' | 'active'>(['light', 'steady', 'active']);
const REVIEW_REMINDER_MODES = new Set<'due' | 'ahead' | 'digest'>(['due', 'ahead', 'digest']);
const RESOURCE_KINDS = new Set<ResourceRecord['kind']>([
  'pdf', 'epub', 'docx', 'pptx', 'html', 'image', 'markdown', 'text', 'code', 'url', 'video',
]);
const RESOURCE_STATUSES = new Set<ResourceRecord['status']>(['ready', 'indexing', 'attention']);
const PREVIEW_TIERS = new Set<NonNullable<ResourceRecord['previewTier']>>(['rich', 'converted', 'metadata']);
const TRAINING_CANDIDATE_TYPES = new Set<NonNullable<TrainingHandoffStateView['candidateType']>>([
  'project_context_candidate', 'resource_import_candidate', 'evidence_candidate', 'flash_candidate',
  'practice_candidate', 'coach_visible_status', 'micro_drill_prompt', 'card_invocation',
]);
const TRAINING_CARD_TYPES = new Set<TrainingCardCandidateStateView['type']>(['practice', 'flash']);
const TRAINING_LEARNING_PHASES = new Set<NonNullable<TrainingHandoffStateView['learningPhase']>>([
  'learn', 'try', 'verify', 'reflect', 'return',
]);
const TRAINING_CONTINUE_INS = new Set<NonNullable<TrainingHandoffStateView['continueIn']>>([
  'chat', 'training', 'plan', 'resources', 'none',
]);
const TRAINING_NEXT_HOP_CANDIDATE_TYPES = new Set<NonNullable<TrainingNextHopStateView['candidateType']>>([
  'evidence_candidate', 'flash_candidate', 'practice_candidate',
]);
const TRAINING_PROJECT_SCOPES = new Set<NonNullable<TrainingNextHopStateView['projectScope']>>([
  'global', 'current_project', 'project_subplan', 'sandbox', 'unknown',
]);
const TRAINING_NEXT_HOP_CONTINUE_INS = new Set<NonNullable<TrainingNextHopStateView['continueIn']>>(['chat', 'training', 'plan']);
const TRAINING_NEXT_HOP_STATUSES = new Set<NonNullable<TrainingNextHopStateView['status']>>([
  'created', 'surfaced', 'accepted', 'continued_in_chat', 'verification_required', 'reflection_required',
  'return_required', 'dismissed', 'deferred', 'blocked', 'expired', 'archived',
]);
const TRAINING_RETURN_MODES = new Set<NonNullable<TrainingHandoffStateView['returnMode']>>([
  'result', 'blocker', 'verification_required', 'reflection_required', 'return_required',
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
    relativePath: pickStr(record, "relativePath", fallback?.relativePath),
    title: asString(record.title) ?? fallback?.title,
    fileKind: pickStr(record, "fileKind", fallback?.fileKind),
    previewTier: pickStr(record, "previewTier", fallback?.previewTier),
    previewKind: pickStr(record, "previewKind", fallback?.previewKind),
    languageHint: pickStr(record, "languageHint", fallback?.languageHint),
    renderedFrom: pickStr(record, "renderedFrom", fallback?.renderedFrom),
    content: asString(record.content) ?? fallback?.content,
    excerpt: asString(record.excerpt) ?? fallback?.excerpt,
    html: asString(record.html) ?? fallback?.html,
    isBinary: pickBool(record, "isBinary", fallback?.isBinary),
    isEditable: pickBool(record, "isEditable", fallback?.isEditable),
    canNativeOpen: pickBool(record, "canNativeOpen", fallback?.canNativeOpen),
    structuredData,
    metadata,
    assetUri: pickStr(record, "assetUri", fallback?.assetUri),
  };
}

export function mapFirstLookSummary(
  value: unknown,
  fallback?: FirstLookSummary,
  options?: { includeSubjectFamily?: boolean },
): FirstLookSummary | undefined {
  const record = asRecord(value);
  if (!record) return fallback;
  const folderRole = pickRawStr(record, "folderRole");
  const projectTypeGuess = pickRawStr(record, "projectTypeGuess");
  const subjectFamily = pickRawStr(record, "subjectFamily");
  const confidence = asNumber(record.confidence);
  const whyThisGuess = pickRawStr(record, "whyThisGuess") ?? "";
  const entryPoints = pickRawStrArr(record, "entryPoints") ?? [];
  const directoryAnchors = pickRawStrArr(record, "directoryAnchors") ?? [];
  const coreModulesOrMaterials = pickRawStrArr(record, "coreModulesOrMaterials") ?? [];
  const riskZones = pickRawStrArr(record, "riskZones") ?? [];
  const trainingOpportunities = pickRawStrArr(record, "trainingOpportunities") ?? [];
  const unknowns = asRawStringArray(record.unknowns) ?? [];
  const recommendedNextStep = pickRawStr(record, "recommendedNextStep") ?? "";
  const classificationMethod = pickRawStr(record, "classificationMethod");
  const classifiedAt = pickRawStr(record, "classifiedAt") ?? "";
  if (
    !folderRole && !projectTypeGuess && (!options?.includeSubjectFamily || !subjectFamily) &&
    confidence === undefined && !whyThisGuess &&
    entryPoints.length === 0 && directoryAnchors.length === 0 &&
    coreModulesOrMaterials.length === 0 && riskZones.length === 0 &&
    trainingOpportunities.length === 0 && unknowns.length === 0 &&
    !recommendedNextStep && !classificationMethod && !classifiedAt
  ) {
    return fallback;
  }
  return {
    folderRole: folderRole ? toFirstLookFolderRole(folderRole) : fallback?.folderRole ?? "mixed_uncertain",
    projectTypeGuess: projectTypeGuess ? toProjectTypeGuess(projectTypeGuess) : fallback?.projectTypeGuess ?? "unknown",
    ...(options?.includeSubjectFamily
      ? {
          subjectFamily:
            subjectFamily === "literature"
              ? "literature"
              : subjectFamily === "code"
                ? "code"
                : fallback?.subjectFamily ?? "code",
        }
      : {}),
    confidence: confidence ?? fallback?.confidence ?? 0,
    whyThisGuess: whyThisGuess || fallback?.whyThisGuess || "",
    entryPoints: entryPoints.length > 0 ? entryPoints : fallback?.entryPoints ?? [],
    directoryAnchors: directoryAnchors.length > 0 ? directoryAnchors : fallback?.directoryAnchors ?? [],
    coreModulesOrMaterials:
      coreModulesOrMaterials.length > 0 ? coreModulesOrMaterials : fallback?.coreModulesOrMaterials ?? [],
    riskZones: riskZones.length > 0 ? riskZones : fallback?.riskZones ?? [],
    trainingOpportunities:
      trainingOpportunities.length > 0 ? trainingOpportunities : fallback?.trainingOpportunities ?? [],
    unknowns: unknowns.length > 0 ? unknowns : fallback?.unknowns ?? [],
    recommendedNextStep: recommendedNextStep || fallback?.recommendedNextStep || "",
    classificationMethod: classificationMethod === "llm_enhanced" ? "llm_enhanced" : "heuristic",
    classifiedAt: classifiedAt || fallback?.classifiedAt || new Date().toISOString(),
  };
}

export function mapWorkspaceUnderstanding(
  raw: unknown,
  fallback?: WorkspaceUnderstandingSnapshot,
  options?: { defaultUpdatedAt?: string; includeSubjectFamily?: boolean },
): WorkspaceUnderstandingSnapshot | undefined {
  const record = asRecord(raw);
  if (!record) return fallback;
  const firstLookSummary = mapFirstLookSummary(
    record.first_look_summary ?? record.firstLookSummary,
    fallback?.firstLookSummary,
    options,
  );
  const repoSummary = pickRawStr(record, "repoSummary") ?? "";
  const resourceBrief = pickRawStr(record, "resourceBrief") ?? "";
  const entryPoints = pickRawStrArr(record, "entryPoints") ?? [];
  const featureLanes = pickRawStrArr(record, "featureLanes") ?? [];
  const riskZones = pickRawStrArr(record, "riskZones") ?? [];
  const trainingOpportunities = pickRawStrArr(record, "trainingOpportunities") ?? [];
  if (
    !repoSummary && !resourceBrief && entryPoints.length === 0 &&
    featureLanes.length === 0 && riskZones.length === 0 &&
    trainingOpportunities.length === 0 && !firstLookSummary
  ) {
    return fallback;
  }
  return {
    repoSummary: repoSummary || fallback?.repoSummary || "",
    entryPoints: entryPoints.length > 0 ? entryPoints : fallback?.entryPoints ?? [],
    featureLanes: featureLanes.length > 0 ? featureLanes : fallback?.featureLanes ?? [],
    riskZones: riskZones.length > 0 ? riskZones : fallback?.riskZones ?? [],
    trainingOpportunities:
      trainingOpportunities.length > 0 ? trainingOpportunities : fallback?.trainingOpportunities ?? [],
    resourceBrief: resourceBrief || fallback?.resourceBrief || "",
    ...(firstLookSummary ? { firstLookSummary } : {}),
    updatedAt: pickRawStr(record, "updatedAt") ?? fallback?.updatedAt ?? options?.defaultUpdatedAt ?? "",
  };
}

export function mapImplementationGuide(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: ImplementationGuide,
  requireIdeaSummary = normalizeText === asRawString && fallback === undefined,
): ImplementationGuide | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const ideaSummary = pickRawStr(record, "ideaSummary");
  if (ideaSummary === undefined && requireIdeaSummary) return undefined;
  return {
    ideaSummary: ideaSummary ?? fallback?.ideaSummary ?? "",
    scopeBoundary: pickRawStr(record, "scopeBoundary", fallback?.scopeBoundary) ?? "",
    mvpDefinition: pickRawStr(record, "mvpDefinition", fallback?.mvpDefinition) ?? "",
    currentStep: normalizeText(record.current_step ?? record.currentStep) ?? fallback?.currentStep ?? "",
    nextSteps: pickRawStrArr(record, "nextSteps", fallback?.nextSteps) ?? [],
    validationStrategy: pickRawStrArr(record, "validationStrategy", fallback?.validationStrategy) ?? [],
    openQuestions: pickRawStrArr(record, "openQuestions", fallback?.openQuestions) ?? [],
    codebaseEntryPoints: pickRawStrArr(record, "codebaseEntryPoints", fallback?.codebaseEntryPoints),
    riskNotes: pickRawStrArr(record, "riskNotes", fallback?.riskNotes),
    teachingGoal: normalizeText(record.teaching_goal ?? record.teachingGoal) ?? fallback?.teachingGoal,
    successSignal: pickRawStr(record, "successSignal", fallback?.successSignal),
    fallbackStep: normalizeText(record.fallback_step ?? record.fallbackStep) ?? fallback?.fallbackStep,
  };
}

export function mapProjectIdeas(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  options?: { defaultTitle?: string; requireTitle?: boolean; emptyAsUndefined?: boolean },
): ProjectIdea[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const defaultTitle = options?.defaultTitle ?? "Project idea";
  const requireTitle = options?.requireTitle ?? (normalizeText === asRawString);
  const emptyAsUndefined = options?.emptyAsUndefined ?? true;
  const ideas = raw
    .map((entry, index): ProjectIdea | undefined => {
      const r = asRecord(entry);
      if (!r) return undefined;
      const title = asRawString(r.title);
      if (!title && requireTitle) return undefined;
      return {
        id: asRawString(r.id) ?? `project-idea-${index + 1}`,
        title: title ?? defaultTitle,
        summary: normalizeText(r.summary) ?? "",
        sourceArea: pickRawStr(r, "sourceArea") ?? "",
        ideaKind: toProjectIdeaKind(pickRawStr(r, "ideaKind")),
        learningValue: pickRawStr(r, "learningValue") ?? "",
        engineeringValue: pickRawStr(r, "engineeringValue") ?? "",
        difficulty: asRawString(r.difficulty) ?? "",
        suggestedScope: pickRawStr(r, "suggestedScope") ?? "",
        firstStep: pickRawStr(r, "firstStep") ?? "",
        acceptanceSignals: pickRawStrArr(r, "acceptanceSignals") ?? [],
        whyNow: normalizeText(r.why_now ?? r.whyNow) ?? "",
      };
    })
    .filter((item): item is ProjectIdea => item !== undefined);
  return ideas.length > 0 || !emptyAsUndefined ? ideas : undefined;
}

export function mapProjectAdaptationGuide(
  raw: unknown,
  fallback?: ProjectAdaptationGuide,
): ProjectAdaptationGuide | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  return {
    targetOutcome: pickRawStr(record, "targetOutcome", fallback?.targetOutcome) ?? "",
    currentConstraints: pickRawStrArr(record, "currentConstraints", fallback?.currentConstraints) ?? [],
    affectedAreas: pickRawStrArr(record, "affectedAreas", fallback?.affectedAreas) ?? [],
    preserveAreas: pickRawStrArr(record, "preserveAreas", fallback?.preserveAreas) ?? [],
    firstMigrationStep: pickRawStr(record, "firstMigrationStep", fallback?.firstMigrationStep) ?? "",
    migrationSequence: pickRawStrArr(record, "migrationSequence", fallback?.migrationSequence) ?? [],
    validationCheckpoints: pickRawStrArr(record, "validationCheckpoints", fallback?.validationCheckpoints) ?? [],
    rollbackNotes: pickRawStrArr(record, "rollbackNotes", fallback?.rollbackNotes) ?? [],
  };
}

export function mapPrincipleNote(
  raw: unknown,
  fallback?: PrincipleNote,
  options?: { defaultOptionalToEmpty?: boolean },
): PrincipleNote | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const emptyOpt = options?.defaultOptionalToEmpty ?? true;
  const transferableLesson =
    asRawString(record.transferable_lesson ?? record.transferableLesson ?? record.transfer_lesson) ??
    fallback?.transferableLesson;
  const relatedChecks = pickRawStrArr(record, "relatedChecks", fallback?.relatedChecks);
  const sourceAssetTitle = pickRawStr(record, "sourceAssetTitle", fallback?.sourceAssetTitle);
  return {
    currentPrinciple:
      asRawString(record.current_principle ?? record.currentPrinciple ?? record.principle) ??
      fallback?.currentPrinciple ??
      "",
    whyItMatters:
      asRawString(record.why_it_matters ?? record.whyItMatters ?? record.why_this_approach) ??
      fallback?.whyItMatters ??
      "",
    commonMistake:
      asRawString(record.common_mistake ?? record.commonMistake ?? record.common_wrong_intuition) ??
      fallback?.commonMistake ??
      "",
    applyNow:
      asRawString(record.apply_now ?? record.applyNow ?? record.follow_up_exercise) ??
      fallback?.applyNow ??
      "",
    transferTargets:
      asRawStringArray(record.transfer_targets ?? record.transferTargets ?? record.related_checks) ??
      fallback?.transferTargets ??
      [],
    concreteAnchor: pickRawStr(record, "concreteAnchor", fallback?.concreteAnchor) ?? "",
    transferableLesson: emptyOpt ? transferableLesson ?? "" : transferableLesson,
    relatedChecks: emptyOpt ? relatedChecks ?? [] : relatedChecks,
    sourceAssetTitle: emptyOpt ? sourceAssetTitle ?? "" : sourceAssetTitle,
  };
}

function mapCoachScenarioValue(
  value: unknown,
  strict = false,
): CoachingState["scenario"] {
  const scenario = asRawString(value);
  return !strict &&
    (scenario === "remote_workspace" || scenario === "debug_loop" || scenario === "function_guidance")
    ? scenario
    : toCoachingScenario(scenario);
}

function mapCoachSharedFields(
  record: Record<string, unknown>,
  normalizeText: (v: unknown) => string | undefined,
  fallback?: Partial<Pick<
    CoachingState,
    | "summary" | "nextStep" | "encouragement" | "interventionStrategy" | "teachingGoal"
    | "resumeThread" | "decision" | "blocker" | "teachingNote" | "confidence"
    | "evidence" | "supportStrategy"
  >>,
) {
  return {
    learnerSignal: toLearnerSignal(pickRawStr(record, "learnerSignal")),
    summary: normalizeText(record.summary) ?? fallback?.summary ?? "",
    nextStep: normalizeText(record.next_step ?? record.nextStep) ?? fallback?.nextStep ?? "",
    encouragement: normalizeText(record.encouragement) ?? fallback?.encouragement,
    interventionStrategy:
      normalizeText(record.intervention_strategy ?? record.interventionStrategy) ?? fallback?.interventionStrategy,
    teachingGoal: normalizeText(record.teaching_goal ?? record.teachingGoal) ?? fallback?.teachingGoal,
    resumeThread: normalizeText(record.resume_thread ?? record.resumeThread) ?? fallback?.resumeThread,
    decision: asRawString(record.decision) ?? fallback?.decision,
    blocker: normalizeText(record.blocker) ?? fallback?.blocker,
    teachingNote: normalizeText(record.teaching_note ?? record.teachingNote) ?? fallback?.teachingNote,
    confidence: asRawString(record.confidence) ?? fallback?.confidence,
    evidence: asRawStringArray(record.evidence) ?? fallback?.evidence,
    supportStrategy: normalizeText(record.support_strategy ?? record.supportStrategy) ?? fallback?.supportStrategy,
  };
}

export function mapCoachingState(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: CoachingState,
  options?: { strictScenario?: boolean },
): CoachingState | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const shared = mapCoachSharedFields(record, normalizeText, fallback);
  return {
    ...shared,
    scenario: mapCoachScenarioValue(record.scenario, options?.strictScenario),
    answerMode: toCoachingMode(pickRawStr(record, "answerMode")),
    encouragement: shared.encouragement ?? "",
    updatedAt: pickRawStr(record, "updatedAt", fallback?.updatedAt) ?? new Date().toISOString(),
  };
}

export function mapCoachTurn(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: CoachTurnSummary,
  options?: {
    strictScenario?: boolean;
    requireSummaryOrNextStep?: boolean;
    defaultBackgroundMode?: "embedded";
    defaultEmptyFailingChecks?: boolean;
  },
): CoachTurnSummary | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const requireSummary = options?.requireSummaryOrNextStep ?? (normalizeText === asRawString);
  const rawSummary = normalizeText(record.summary);
  const rawNextStep = normalizeText(record.next_step ?? record.nextStep);
  if (requireSummary && !rawSummary && !rawNextStep) return undefined;
  const shared = mapCoachSharedFields(record, normalizeText, fallback);
  const defaultBg = options && "defaultBackgroundMode" in options ? options.defaultBackgroundMode : "embedded";
  const defaultEmptyFailing = options?.defaultEmptyFailingChecks ?? true;
  const requiresConfirmation = pickBool(record, "requiresConfirmation", fallback?.requiresConfirmation);
  const backgroundMode =
    defaultBg ??
    (pickRawStr(record, "backgroundMode") === "embedded" ? "embedded" : fallback?.backgroundMode);
  return {
    ...shared,
    scenario: mapCoachScenarioValue(record.scenario, options?.strictScenario),
    decisionReason: pickRawStr(record, "decisionReason", fallback?.decisionReason),
    tone: toTone(asRawString(record.tone)),
    verbosityBias: toVerbosityBias(pickRawStr(record, "verbosityBias")),
    activeStage: pickRawStr(record, "activeStage", fallback?.activeStage),
    activeTask: pickRawStr(record, "activeTask", fallback?.activeTask),
    dueReviewCount: pickNum(record, "dueReviewCount", fallback?.dueReviewCount),
    reviewQueueSummary:
      normalizeText(record.review_queue_summary ?? record.reviewQueueSummary) ?? fallback?.reviewQueueSummary,
    failingChecks:
      pickRawStrArr(record, "failingChecks", fallback?.failingChecks) ?? (defaultEmptyFailing ? [] : undefined),
    artifactKinds: mapArtifactKinds(record.artifact_kinds ?? record.artifactKinds) ?? fallback?.artifactKinds,
    suggestedActionTypes:
      mapSuggestedActionTypes(record.suggested_action_types ?? record.suggestedActionTypes) ??
      fallback?.suggestedActionTypes,
    backgroundMode,
    ...(requiresConfirmation !== undefined ? { requiresConfirmation } : {}),
  };
}

export function mapCoachFocus(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: CoachFocusView,
  options?: {
    strictScenario?: boolean;
    defaultEmptyArrays?: boolean;
    includeMintGuards?: boolean;
    unwrapNested?: boolean;
  },
): CoachFocusView | undefined {
  const source = asRecord(value);
  const focus = (options?.unwrapNested ?? true) ? asRecord(source?.coach_focus ?? value) : source;
  if (!focus) return undefined;
  const relStage = pickRawStr(focus, "relationshipStage");
  const defaultEmpty = options?.defaultEmptyArrays ?? true;
  const mintGuard = (snake: string, camel: string, fb: boolean | undefined) =>
    asBoolean(focus[snake]) === true || asBoolean(focus[camel]) === true ? true : fb;
  return {
    currentFocus: normalizeText(focus.current_focus ?? focus.currentFocus) ?? fallback?.currentFocus,
    reviewRhythm: normalizeText(focus.review_rhythm ?? focus.reviewRhythm) ?? fallback?.reviewRhythm,
    nextStep: normalizeText(focus.next_step ?? focus.nextStep) ?? fallback?.nextStep,
    activeStage: pickRawStr(focus, "activeStage", fallback?.activeStage),
    activeTask: pickRawStr(focus, "activeTask", fallback?.activeTask),
    scenario: mapCoachScenarioValue(focus.scenario, options?.strictScenario),
    relationshipStage:
      relStage === "active" || relStage === "intake" ? relStage : fallback?.relationshipStage,
    firstTurnPriority: pickRawStr(focus, "firstTurnPriority", fallback?.firstTurnPriority),
    strategyPreferenceSummary:
      normalizeText(focus.strategy_preference_summary ?? focus.strategyPreferenceSummary) ??
      fallback?.strategyPreferenceSummary,
    continuitySummary:
      normalizeText(focus.continuity_summary ?? focus.continuitySummary) ?? fallback?.continuitySummary,
    recentTeachingSignals:
      pickRawStrArr(focus, "recentTeachingSignals", fallback?.recentTeachingSignals) ??
      (defaultEmpty ? [] : undefined),
    teachingObservations:
      pickRawStrArr(focus, "teachingObservations", fallback?.teachingObservations) ??
      (defaultEmpty ? [] : undefined),
    recentWins:
      pickRawStrArr(focus, "recentWins", fallback?.recentWins) ?? (defaultEmpty ? [] : undefined),
    dueReviewCount: pickNum(focus, "dueReviewCount", fallback?.dueReviewCount),
    language: asRawString(focus.language) ?? fallback?.language,
    ...(options?.includeMintGuards
      ? {
          pressureBlocksLiveObjectMint: mintGuard(
            "pressure_blocks_live_object_mint",
            "pressureBlocksLiveObjectMint",
            fallback?.pressureBlocksLiveObjectMint,
          ),
          streakBlocksLiveObjectMint: mintGuard(
            "streak_blocks_live_object_mint",
            "streakBlocksLiveObjectMint",
            fallback?.streakBlocksLiveObjectMint,
          ),
          closedLoopReturnBlocksTaskMint: mintGuard(
            "closed_loop_return_blocks_task_mint",
            "closedLoopReturnBlocksTaskMint",
            fallback?.closedLoopReturnBlocksTaskMint,
          ),
        }
      : {}),
  };
}

export function mapPlanStage(
  value: unknown,
  index: number,
  options?: {
    defaultTitle?: string;
    defaultObjective?: string;
    includeCompletionSignal?: boolean;
    acceptDoneStatus?: boolean;
    trimStrings?: boolean;
  },
): PlanStage {
  const record = asRecord(value);
  const read = options?.trimStrings ? asString : asRawString;
  const readArr = options?.trimStrings ? asStringArray : asRawStringArray;
  const rawStatus = read(record?.status);
  const resourceIds = readArr(record?.resources ?? record?.resourceIds);
  const isDone = rawStatus === "completed" || (Boolean(options?.acceptDoneStatus) && rawStatus === "done");
  return {
    id: read(record?.id) ?? `stage-${index + 1}`,
    title: read(record?.title) ?? options?.defaultTitle ?? `Stage ${index + 1}`,
    ...(resourceIds?.length ? { resourceIds } : {}),
    objective:
      read(record?.goal) ??
      read(record?.objective) ??
      (options?.includeCompletionSignal ? read(record?.completion_signal) : undefined) ??
      options?.defaultObjective ??
      "",
    status: isDone ? "done" : rawStatus === "active" ? "active" : "queued",
  };
}

export function mapVerifyPlanAdvance(
  value: unknown,
  fallback?: PlanRuntimeStatus["verifyPlanAdvance"],
): PlanRuntimeStatus["verifyPlanAdvance"] {
  const record = asRecord(value);
  if (!record) return fallback;
  const what = asRawString(record.what) ?? "";
  const why = asRawString(record.why) ?? "";
  const next = asRawString(record.next) ?? "";
  if (!what && !why && !next && record.advanced !== true && record.advanced !== false) {
    return fallback;
  }
  return {
    advanced: record.advanced === true,
    what: what || undefined,
    why: why || undefined,
    next: next || undefined,
    planId: pickRawStr(record, "planId") ?? null,
  };
}

export function mapPlanRuntimeStatus(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  options?: {
    defaultReviewSeverityLow?: boolean;
    splitLinkedContextPipe?: boolean;
    requireReviewPointConcept?: boolean;
    normalizeJudgmentSummary?: (v: unknown) => string | undefined;
    normalizeInterventionStrategy?: (v: unknown) => string | undefined;
    normalizeNextReviewDue?: (v: unknown) => string | undefined;
  },
): PlanRuntimeStatus | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  const currentStage = asRecord(record.current_stage ?? record.currentStage);
  const currentMainThread = asRecord(record.current_main_thread ?? record.currentMainThread);
  const coachJudgment = asRecord(record.coach_judgment ?? record.coachJudgment);
  const rawReviewPoints = record.review_points ?? record.reviewPoints;
  const requireConcept = options?.requireReviewPointConcept ?? (normalizeText === asRawString);
  const splitPipe = options?.splitLinkedContextPipe ?? true;
  const reviewPoints: PlanRuntimeReviewPoint[] = Array.isArray(rawReviewPoints)
    ? rawReviewPoints
        .map((point): PlanRuntimeReviewPoint | undefined => {
          const r = asRecord(point);
          if (!r) return undefined;
          const concept = asRawString(r.concept);
          if (!concept && requireConcept) return undefined;
          const severityRaw = asRawString(r.severity);
          const severity: "low" | "medium" | "high" | undefined = options?.defaultReviewSeverityLow
            ? toReviewSeverity(severityRaw)
            : severityRaw === "low" || severityRaw === "medium" || severityRaw === "high"
              ? severityRaw
              : undefined;
          return {
            concept: concept ?? "",
            reason: asRawString(r.reason) ?? "",
            severity,
            dueAt: pickRawStr(r, "dueAt"),
            source: asRawString(r.source),
            surfaceMode: toReviewSurfaceMode(pickRawStr(r, "surfaceMode")),
            taskHint: pickRawStr(r, "taskHint"),
            focusArea: pickRawStr(r, "focusArea"),
            linkedContext: toLinkedContext(r.linked_context ?? r.linkedContext, splitPipe),
            intervalDays: pickNum(r, "intervalDays"),
            masteryScore: pickNum(r, "masteryScore"),
          };
        })
        .filter((p): p is PlanRuntimeReviewPoint => p !== undefined)
    : [];
  const normJudgmentSummary = options?.normalizeJudgmentSummary ?? normalizeText;
  const normIntervention = options?.normalizeInterventionStrategy ?? asRawString;
  const normDue = options?.normalizeNextReviewDue ?? normalizeText;
  const verifyPlanAdvance = mapVerifyPlanAdvance(record.verify_plan_advance ?? record.verifyPlanAdvance);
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
            verifyMethod: pickRawStrArr(currentMainThread, "verifyMethod"),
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
            summary: normJudgmentSummary(coachJudgment.summary),
            teachingGoal: normalizeText(coachJudgment.teaching_goal ?? coachJudgment.teachingGoal),
            interventionStrategy: normIntervention(
              coachJudgment.intervention_strategy ?? coachJudgment.interventionStrategy,
            ),
            supportStrategy: normalizeText(coachJudgment.support_strategy ?? coachJudgment.supportStrategy),
            resumeThread: normalizeText(coachJudgment.resume_thread ?? coachJudgment.resumeThread),
          },
        }
      : {}),
    nextStepHint: normalizeNextStepHint(record.next_step_hint ?? record.nextStepHint),
    nextTrainingAction: pickRawStr(record, "nextTrainingAction"),
    reviewQueueSummary: normalizeText(record.review_queue_summary ?? record.reviewQueueSummary),
    nextReviewDue: normDue(record.next_review_due ?? record.nextReviewDue),
    currentStageId: pickRawStr(record, "currentStageId"),
    currentStep:
      normalizeText(record.current_step ?? record.currentStep) ??
      normalizeText(currentMainThread?.current_step ?? currentMainThread?.currentStep),
    whyNow:
      normalizeText(record.why_now ?? record.whyNow) ??
      normalizeText(currentMainThread?.why_now ?? currentMainThread?.whyNow),
    verifyMethod:
      pickRawStrArr(record, "verifyMethod") ?? pickRawStrArr(currentMainThread, "verifyMethod"),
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
    requestId: pickRawStr(record, "requestId"),
    revision: asNumber(record.revision),
    ...(verifyPlanAdvance ? { verifyPlanAdvance } : {}),
  };
}

export function mapActiveThread(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: ActiveThread,
): ActiveThread | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  return {
    scenario: asRawString(record.scenario) ?? fallback?.scenario,
    focusArea: normalizeText(record.focus_area ?? record.focusArea) ?? fallback?.focusArea,
    summary: normalizeText(record.summary) ?? fallback?.summary,
    nextStep: normalizeText(record.next_step ?? record.nextStep) ?? fallback?.nextStep,
    blocker: normalizeText(record.blocker) ?? fallback?.blocker,
    verifiedResult: normalizeText(record.verified_result ?? record.verifiedResult) ?? fallback?.verifiedResult,
    decision: asRawString(record.decision) ?? fallback?.decision,
    teachingNote: normalizeText(record.teaching_note ?? record.teachingNote) ?? fallback?.teachingNote,
    confidence: asRawString(record.confidence) ?? fallback?.confidence,
    evidence: asRawStringArray(record.evidence) ?? fallback?.evidence,
    updatedAt: pickRawStr(record, "updatedAt", fallback?.updatedAt),
  };
}

export function mapMessageImagePreviews(value: unknown): ConversationMessage["imagePreviews"] {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const previews: NonNullable<ConversationMessage["imagePreviews"]> = [];
  for (const item of value) {
    const record = asRecord(item);
    const id = asRawString(record?.id);
    const mimeType = pickRawStr(record, "mimeType");
    const dataUrl = pickRawStr(record, "dataUrl");
    if (!id || !mimeType || !dataUrl) continue;
    if (!/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(dataUrl)) continue;
    const name = asRawString(record?.name);
    previews.push({ id, mimeType, dataUrl, ...(name ? { name } : {}) });
  }
  return previews.length > 0 ? previews : undefined;
}

export function mapMessageArtifacts(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  options?: { maxBullets?: number; maxVerification?: number; omitEmptyArrays?: boolean },
): ConversationArtifact[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const sliceArr = (arr: string[] | undefined, max?: number) => {
    const out = max !== undefined ? arr?.slice(0, max) : arr;
    return options?.omitEmptyArrays ? out : out ?? [];
  };
  const artifacts: ConversationArtifact[] = value
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      kind: toArtifactKind(asRawString(item.kind)),
      title: asRawString(item.title) ?? "Artifact",
      summary: normalizeText(item.summary),
      content: asRawString(item.content),
      bullets: sliceArr(asRawStringArray(item.bullets), options?.maxBullets),
      teaser: asRawString(item.teaser),
      recommendedAction: toSuggestedAction(pickRawStr(item, "recommendedAction")),
      rationale: asRawString(item.rationale),
      focusArea: normalizeText(item.focus_area ?? item.focusArea),
      verification: sliceArr(asRawStringArray(item.verification), options?.maxVerification),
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

export function canonicalResourceFields(
  record: Record<string, unknown>,
): Partial<ResourceRecord> {
  return definedProps({
    canonicalMarkdownPath: pickStr(record, "canonicalMarkdownPath"),
    canonicalOriginalPath: pickStr(record, "canonicalOriginalPath"),
    parser: asString(record.parser),
    parserVersion: pickStr(record, "parserVersion"),
    pageCount: pickNum(record, "pageCount"),
    slideCount: pickNum(record, "slideCount"),
    versionId: pickStr(record, "versionId"),
    contentHash: pickStr(record, "contentHash"),
  });
}

export interface MapResourceRecordOptions {
  index?: number;
  isSearchHit?: boolean;
  fallbackId?: string;
  fallbackTitle?: string;
  defaultKind?: ResourceRecord["kind"];
  preferNameOverTitle?: boolean;
  trimText?: boolean;
  parseStatusTakesPrecedence?: boolean;
  deriveTrustState?: boolean;
  includeCanonicalFields?: boolean;
  kindFallbackKeys?: readonly string[];
}

export function mapResourceRecord(
  raw: unknown,
  options?: MapResourceRecordOptions,
): ResourceRecord | undefined {
  const item = asRecord(raw);
  const index = options?.index ?? 0;
  const isSearchHit = options?.isSearchHit ?? false;
  const fallbackId = options?.fallbackId ?? `resource-${index + 1}`;
  const fallbackTitle = options?.fallbackTitle ?? "Resource";
  const defaultKind = options?.defaultKind ?? (isSearchHit ? "text" : "url");
  if (!item) {
    return isSearchHit || options?.fallbackId !== undefined
      ? undefined
      : { id: fallbackId, title: fallbackTitle, kind: defaultKind, status: "ready", summary: "" };
  }
  const readStr = options?.trimText ? asString : asRawString;
  const readPair = (camel: string, snake = toSnakeKey(camel)) =>
    readStr(item[snake]) ?? readStr(item[camel]);
  const readPairCamelFirst = (camel: string, snake = toSnakeKey(camel)) =>
    readStr(item[camel]) ?? readStr(item[snake]);
  const readField = options?.trimText ? readPair : readPairCamelFirst;

  const id = readStr(item.id) ?? readStr(item.resource_id) ?? readStr(item.resourceId);
  const title = options?.preferNameOverTitle
    ? readStr(item.name) ?? readStr(item.title) ?? readStr(item.resource_title) ?? readStr(item.resourceTitle)
    : readStr(item.title) ?? readStr(item.name) ?? readStr(item.resource_title) ?? readStr(item.resourceTitle);
  if (isSearchHit && (!id || !title)) return undefined;

  const parseStatus = readPair("parseStatus");
  const indexStatus = readPair("indexStatus") ?? (options?.parseStatusTakesPrecedence ? undefined : readPair("indexState"));
  const explicitStatus = asResourceStatus(readStr(item.status));
  let status: ResourceRecord["status"];
  if (options?.parseStatusTakesPrecedence) {
    status = explicitStatus ?? "ready";
    if (parseStatus === "failed" || indexStatus === "failed") {
      status = "attention";
    } else if (parseStatus || indexStatus) {
      status = parseStatus === "parsed" && indexStatus === "indexed" ? "ready" : "indexing";
    }
  } else {
    status =
      explicitStatus ??
      (parseStatus === "failed" || indexStatus === "failed"
        ? "attention"
        : (parseStatus && parseStatus !== "parsed") || (indexStatus && indexStatus !== "indexed" && indexStatus !== "ready")
          ? "indexing"
          : indexStatus === "indexing" || parseStatus === "parsing"
            ? "indexing"
            : "ready");
  }

  let kind: ResourceRecord["kind"] | undefined = asResourceKind(readStr(item.kind));
  if (!kind && options?.kindFallbackKeys) {
    for (const key of options.kindFallbackKeys) {
      kind = asResourceKind(readStr(item[key]));
      if (kind) break;
    }
  } else if (!kind) {
    kind = asResourceKind(
      readStr(item.resource_kind ?? (isSearchHit ? item.preview_kind ?? item.previewKind : undefined)),
    );
  }

  const freshness = normalizeFreshnessValue(readStr(item.freshness));
  const trustScore = pickNum(item, "trustScore");
  const qualityFlags = pickRawStrArr(item, "qualityFlags");
  const explicitTrustState = readField("trustState");
  const trustState =
    explicitTrustState ??
    (options?.deriveTrustState && (trustScore !== undefined || freshness !== undefined || qualityFlags !== undefined)
      ? deriveResourceTrustState({ trustScore, freshness, qualityFlags })
      : undefined);

  return {
    id: id ?? fallbackId,
    title: title ?? fallbackTitle,
    kind: kind ?? defaultKind,
    status,
    summary:
      readStr(item.summary) ??
      (options?.trimText ? undefined : readStr(item.excerpt)) ??
      readPair("matchSummary") ??
      "",
    source: readStr(item.source) ?? readStr(item.path) ?? (options?.trimText ? undefined : readStr(item.url)),
    collectionPath: readField("collectionPath"),
    collectionRoot: readField("collectionRoot"),
    canonicalSource: readField("canonicalSource"),
    sourceItems: pickRawStrArr(item, "sourceItems"),
    tags: asRawStringArray(item.tags),
    warnings: asRawStringArray(item.warnings),
    sourceType: readField("sourceType"),
    fileType: readField("fileType"),
    projectScope: readField("projectScope"),
    trustState,
    trustScore,
    freshness,
    indexState: options?.parseStatusTakesPrecedence
      ? readField("indexState") ?? indexStatus
      : indexStatus ?? readField("indexState"),
    citationId: readField("citationId"),
    previewTier: asPreviewTier(readField("previewTier")),
    previewKind: readField("previewKind"),
    rankScore: pickNum(item, "rankScore"),
    rankReasons: pickRawStrArr(item, "rankReasons"),
    matchSummary: readField("matchSummary"),
    canInjectTrainingCard: pickBool(item, "canInjectTrainingCard"),
    qualityFlags,
    sandboxPath: readField("sandboxPath"),
    sandboxOrigin: readField("sandboxOrigin"),
    sandboxSyncedAt: readField("sandboxSyncedAt"),
    sandboxDirty: pickBool(item, "sandboxDirty"),
    extractedArtifactPath: readField("extractedArtifactPath"),
    ...(options?.includeCanonicalFields
      ? canonicalResourceFields(item)
      : { versionId: readField("versionId"), contentHash: readField("contentHash") }),
    updatedAt: readField("updatedAt"),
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
    .map((item, idx) => mapResourceRecord(item, { index: idx, isSearchHit: true }))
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
    workspaceId: pickRawStr(record, "workspaceId"),
    query: asRawString(record?.query) ?? fallbackQuery,
    total: asNumber(record?.total) ?? hits.length,
    rankingStrategy: pickRawStr(record, "rankingStrategy") ?? "lexical_first",
    filters,
    hits,
  };
}

export type WorkspaceCoachDefaults = NonNullable<
  NonNullable<BootstrapData["memory"]["workspace"]>["coachDefaults"]
>;

export function mapCoachDefaultsRecord(
  workspaceRecord: Record<string, unknown> | undefined,
  options?: {
    fallback?: WorkspaceCoachDefaults;
    requirePresence?: boolean;
    fillShippedDefaults?: boolean;
    overrideCustomSkills?: WorkspaceCoachDefaults["customSkills"];
  },
): WorkspaceCoachDefaults | undefined {
  const coachDefaultsRaw = asRecord(workspaceRecord?.coach_defaults ?? workspaceRecord?.coachDefaults);
  const togglesRaw = asRecord(
    coachDefaultsRaw?.workspace_memory_toggles ??
      coachDefaultsRaw?.workspaceMemoryToggles ??
      workspaceRecord?.workspace_memory_toggles ??
      workspaceRecord?.workspaceMemoryToggles,
  );
  const readSetting = (camel: string, snake = toSnakeKey(camel)) =>
    asString(coachDefaultsRaw?.[snake] ?? coachDefaultsRaw?.[camel] ?? workspaceRecord?.[snake] ?? workspaceRecord?.[camel]);
  const incomingMemoryScope = readSetting("memoryScope");
  const incomingWorkingSetMode = readSetting("workingSetMode");
  const incomingReviewCadence = readSetting("reviewCadence");
  const incomingReviewReminderMode = readSetting("reviewReminderMode");
  const incomingCustomSkillsRaw =
    coachDefaultsRaw?.custom_skills ??
    coachDefaultsRaw?.customSkills ??
    workspaceRecord?.custom_skills ??
    workspaceRecord?.customSkills;
  if (
    options?.requirePresence &&
    !coachDefaultsRaw &&
    !incomingMemoryScope &&
    !incomingWorkingSetMode &&
    !incomingReviewCadence &&
    !incomingReviewReminderMode &&
    incomingCustomSkillsRaw === undefined
  ) {
    return options.fallback;
  }
  const fb = options?.fallback;
  const fill = Boolean(options?.fillShippedDefaults);
  const normalizedSkills =
    options?.overrideCustomSkills ??
    (incomingCustomSkillsRaw !== undefined ? normalizeTrainerCustomSkills(incomingCustomSkillsRaw) : undefined);
  return {
    memoryScope: toMemoryScope(incomingMemoryScope) ?? fb?.memoryScope ?? (fill ? "personal" : undefined),
    workingSetMode: toWorkingSetMode(incomingWorkingSetMode) ?? fb?.workingSetMode ?? (fill ? "balanced" : undefined),
    reviewCadence: toReviewCadence(incomingReviewCadence) ?? fb?.reviewCadence ?? (fill ? "steady" : undefined),
    reviewReminderMode:
      toReviewReminderMode(incomingReviewReminderMode) ?? fb?.reviewReminderMode ?? (fill ? "due" : undefined),
    workspaceMemoryToggles: togglesRaw
      ? {
          decisions: asBoolean(togglesRaw.decisions) ?? fb?.workspaceMemoryToggles?.decisions ?? (fill ? true : undefined),
          patterns: asBoolean(togglesRaw.patterns) ?? fb?.workspaceMemoryToggles?.patterns ?? (fill ? true : undefined),
          resources: asBoolean(togglesRaw.resources) ?? fb?.workspaceMemoryToggles?.resources ?? (fill ? true : undefined),
        }
      : fb?.workspaceMemoryToggles ?? (fill ? { decisions: true, patterns: true, resources: true } : undefined),
    ...(normalizedSkills !== undefined
      ? { customSkills: normalizedSkills }
      : fb?.customSkills !== undefined
        ? { customSkills: fb.customSkills }
        : {}),
  };
}

function mapMemoryWorkspaceRecord(
  value: unknown,
  humanCentric: ReturnType<typeof extractHumanCentricSnapshotState>,
  options: Pick<MapSidecarSnapshotOptions, "workspaceId" | "workspaceName" | "previewMode">,
): NonNullable<BootstrapData["memory"]["workspace"]> {
  const rec = asRecord(value);
  const rawWorkspaceId = pickRawStr(rec, "workspaceId")?.trim();
  const scopedWorkspaceId = rawWorkspaceId || options.workspaceId;
  const responseLanguage = toComposerLanguage(
    humanCentric.globalUserProfile?.responseLanguage ?? pickStr(rec, "responseLanguage"),
  );
  const coachDefaults = mapCoachDefaultsRecord(rec, {
    requirePresence: Boolean(options.previewMode),
    fillShippedDefaults: true,
    overrideCustomSkills: humanCentric.globalUserProfile?.customSkills,
  });
  const rawPlanRuntime = rec?.latest_plan_runtime ?? rec?.latestPlanRuntime;
  const rawProviderCap = normalizeProviderCapabilityRecovery(
    rec?.latest_provider_capability ?? rec?.latestProviderCapability,
  );
  const rawStreamingCheckpoint = rec?.latest_streaming_checkpoint ?? rec?.latestStreamingCheckpoint;
  const answerModeRaw = pickStr(rec, "answerMode");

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
    ...definedProps({
      responseLanguage,
      answerMode: answerModeRaw ? normalizeCoachAnswerMode(answerModeRaw) : undefined,
      followCurrentFile: pickBool(rec, "followCurrentFile"),
      contextDetail: toContextDetail(pickStr(rec, "contextDetail")),
      includeCurrentFile: pickBool(rec, "includeCurrentFile"),
      includeSelection: pickBool(rec, "includeSelection"),
      includeDiagnostics: pickBool(rec, "includeDiagnostics"),
      includeRelatedFiles: pickBool(rec, "includeRelatedFiles"),
      coachDefaults,
      learnerName: pickStr(rec, "learnerName"),
      projectContext: humanCentric.projectProfileOverride?.projectContext ?? pickStr(rec, "projectContext"),
      preferredRhythm: pickRawStr(rec, "preferredRhythm") || undefined,
      preferredLearningMode: pickRawStr(rec, "preferredLearningMode") || undefined,
      onboardingRequest: pickRawStr(rec, "onboardingRequest") || undefined,
      latestTransferState:
        rec?.latest_transfer_state !== undefined || rec?.latestTransferState !== undefined
          ? normalizeTransferSkillStateRecord(rec?.latest_transfer_state ?? rec?.latestTransferState)
          : undefined,
      latestPlanRuntime:
        rawPlanRuntime !== undefined
          ? rawWorkspaceId
            ? selectPlanRuntimeForScope(rawPlanRuntime, { workspaceId: rawWorkspaceId })
            : normalizePlanRuntimeRecovery(rawPlanRuntime)
          : undefined,
      latestProviderCapability:
        rawProviderCap !== undefined
          ? rawWorkspaceId
            ? selectProviderCapabilityForScope(rawProviderCap, { workspaceId: rawWorkspaceId })
            : rawProviderCap
          : undefined,
      latestStreamingCheckpoint:
        rawStreamingCheckpoint !== undefined
          ? rawWorkspaceId
            ? selectStreamingCheckpointForScope(rawStreamingCheckpoint, { workspaceId: rawWorkspaceId })
            : recoverStreamingCheckpointAfterRestart(rawStreamingCheckpoint)
          : undefined,
    }),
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
    ...pickRawStrings(
      workspaceRecord,
      [
        "latestTrainingSubmode",
        "latestLearningFocusArea",
        "latestLearningFollowup",
        "latestLearningVerifiedResult",
        "latestLearningBlocker",
        "latestLearningAbandonReason",
        "latestLearningPartialProgress",
        "selectedCardId",
        "selectedCardStatus",
      ] as const,
      chromeFallback,
    ),
    selectedCardType:
      toTrainingCardType(pickRawStr(workspaceRecord, "selectedCardType")) ??
      chromeFallback?.selectedCardType,
    selectedCardTitle: titleMismatched
      ? undefined
      : (scopedChrome?.selectedCardTitle ??
        incomingTitle ??
        (sameWorkspace ? fallback?.selectedCardTitle : undefined)),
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
    mapped.latestTrainingSubmode = mapped.selectedCardType;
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
  if (selectedCardChanged) {
    mapped.latestTrainingSubmode = mapped.selectedCardType;
  }

  return mapped;
}

const TRAINING_RELIABILITY_PHASES = [
  "intent", "pending", "executing", "succeeded", "failed", "acked", "cancelled",
] as const;
const TRAINING_RELIABILITY_OUTCOMES = ["success", "failure", "cancelled", "timeout", ""] as const;

function mapTrainingReliability(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingReliability'],
): WorkspaceTrainingStateView['latestTrainingReliability'] {
  const record = asRecord(value);
  const requestId = pickRawStr(record, "requestId", fallback?.requestId);
  if (!record || !requestId) return fallback;
  const rawError = asRawString(record.error) ?? fallback?.error;
  return {
    requestId,
    ...pickRawStrings(
      record,
      [
        "idempotencyKey", "commandId", "cardId", "handoffId", "createdAt",
        "updatedAt", "ackedAt", "timeoutAt", "recoveryAction", "learningPhase",
      ] as const,
      fallback,
    ),
    phase: pickEnum(asRawString(record.phase), TRAINING_RELIABILITY_PHASES, fallback?.phase),
    revision: asNumber(record.revision) ?? fallback?.revision,
    snapshotRevision: pickNum(record, "snapshotRevision", fallback?.snapshotRevision),
    cancelRequested: pickBool(record, "cancelRequested", fallback?.cancelRequested),
    outcome: pickEnum(asRawString(record.outcome), TRAINING_RELIABILITY_OUTCOMES, fallback?.outcome),
    error: rawError ? sanitizeErrorSurfaceText(rawError) : undefined,
    recoverable: asBoolean(record.recoverable) ?? fallback?.recoverable,
  };
}

function mapTrainingHandoff(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingHandoff'],
): WorkspaceTrainingStateView['latestTrainingHandoff'] {
  const record = asRecord(value);
  if (!record) return fallback;
  const incomingHandoffId = pickRawStr(record, "handoffId");
  const incomingCardId = pickRawStr(record, "cardId");
  const incomingCandidateId = pickRawStr(record, "candidateId");
  const sameHandoff = (!incomingHandoffId || incomingHandoffId === fallback?.handoffId) &&
    (!incomingCardId || incomingCardId === fallback?.cardId) &&
    (!incomingCandidateId || incomingCandidateId === fallback?.candidateId);
  const mapped: TrainingHandoffStateView = {
    ...pickRawStrings(
      record,
      [
        "handoffId", "candidateId", "targetKind", "targetId", "acceptedInto",
        "handoffStatus", "handoffSummary", "blockedBy", "cardTitle", "scenarioPack",
        "successSignal", "returnWith", "nextAfterCompletion", "fallbackAction", "returnSummary",
      ] as const,
      fallback,
    ),
    ...pickRawStringArrays(record, ["learnerDeliverables", "verificationSteps", "sourceChain"] as const, fallback),
    cardId: incomingCardId ?? (sameHandoff ? fallback?.cardId : undefined),
    reflection: asRawString(record.reflection) ?? (sameHandoff ? fallback?.reflection : undefined),
    reflectedAt: pickRawStr(record, "reflectedAt", sameHandoff ? fallback?.reflectedAt : undefined),
    learningPhase: toTrainingLearningPhase(pickRawStr(record, "learningPhase")) ?? fallback?.learningPhase,
    candidateType: toTrainingConversationCandidateType(pickRawStr(record, "candidateType")) ?? fallback?.candidateType,
    continueIn: toTrainingContinueIn(pickRawStr(record, "continueIn")) ?? fallback?.continueIn,
    coachOnly: pickBool(record, "coachOnly", fallback?.coachOnly),
    cardType: toTrainingCardType(pickRawStr(record, "cardType")) ?? fallback?.cardType,
    returnMode: toTrainingReturnMode(pickRawStr(record, "returnMode")) ?? fallback?.returnMode,
    verificationState: pickRawStr(record, "verificationState", sameHandoff ? fallback?.verificationState : undefined),
    judgedAt: pickRawStr(record, "judgedAt") ?? pickRawStr(record, "fedBackAt", fallback?.judgedAt),
  };
  return hasTrainingHandoffContent(mapped) ? mapped : undefined;
}

function mapTrainingNextHop(
  value: unknown,
  fallback: WorkspaceTrainingStateView['latestTrainingNextHop'],
): WorkspaceTrainingStateView['latestTrainingNextHop'] {
  const record = asRecord(value);
  if (!record) return fallback;
  const mapped: TrainingNextHopStateView = {
    ...pickRawStrings(
      record,
      [
        "candidateId", "title", "summary", "whyNow", "targetKind", "targetId", "acceptedInto",
        "statusReason", "blockedBy", "handoffStatus", "handoffSummary", "cardTitle", "scenarioPack",
        "returnSummary", "judgedAt", "reviewRecoveryMode", "planEvidenceId", "nextAfterCompletion",
        "fallbackAction",
      ] as const,
      fallback,
    ),
    candidateType: toTrainingNextHopCandidateType(pickRawStr(record, "candidateType")) ?? fallback?.candidateType,
    projectScope: toTrainingProjectScope(pickRawStr(record, "projectScope")) ?? fallback?.projectScope,
    continueIn: toTrainingNextHopContinueIn(pickRawStr(record, "continueIn")) ?? fallback?.continueIn,
    status: toTrainingNextHopStatus(asRawString(record.status)) ?? fallback?.status,
    coachOnly: pickBool(record, "coachOnly", fallback?.coachOnly),
    cardType: toTrainingCardType(pickRawStr(record, "cardType")) ?? fallback?.cardType,
    returnMode: toTrainingReturnMode(pickRawStr(record, "returnMode")) ?? fallback?.returnMode,
    sourceChain: pickRawStrArr(record, "sourceChain", fallback?.sourceChain),
  };
  return hasTrainingNextHopContent(mapped) ? mapped : undefined;
}

function mapTrainingCardCandidates(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingCardCandidates'],
): WorkspaceTrainingStateView['trainingCardCandidates'] {
  if (!Array.isArray(value)) return fallback;
  return value.reduce<TrainingCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = pickRawStr(record, "cardId") ?? asRawString(record?.id);
    const title = asRawString(record?.title);
    const type = toTrainingCardType(pickRawStr(record, "cardType") ?? asRawString(record?.type));
    if (!cardId || !title || !type) return items;
    const reviewState = pickEnum(pickRawStr(record, "reviewState"), ["pending", "deferred", "saved", "rejected"] as const);
    items.push({
      cardId,
      type,
      title,
      whyNow: pickRawStr(record, "whyNow"),
      status: asRawString(record?.status),
      reviewState,
      important: asBoolean(record?.important),
      cardPriority: pickNum(record, "cardPriority"),
      mergedInto: pickRawStr(record, "mergedInto"),
      learningPhase: toTrainingLearningPhase(pickRawStr(record, "learningPhase")),
      ...mapTrainingCardVerificationFields(record),
    });
    return items;
  }, []);
}

const TRAINING_CARD_VERIFICATION_STRING_KEYS = [
  "question", "answerMode", "expectedAnswer", "learnerAnswer", "learningSubtype",
  "knowledgeType", "focusArea", "targetSkill", "scenarioPack", "scenario",
  "problemStatement", "suggestedWorkspaceAction", "deliverable", "expectedAnswerShape",
  "validationMethod", "verificationMethod", "successSignal", "returnWith",
  "nextAfterCompletion", "trainerReviewInput", "stuckRecovery", "reflectionPrompt",
] as const;

const TRAINING_CARD_VERIFICATION_ARRAY_KEYS = [
  "apiHints", "constraints", "selfCheck", "filesToTouch", "learnerDeliverables",
  "verificationSteps", "acceptanceCriteria", "expectedSymbols", "hintLadder", "commonMistakes",
] as const;

type TrainingCardVerificationFields = Pick<
  TrainingCardCandidateStateView,
  | "learningPhase" | "choices" | "learningFamily"
  | (typeof TRAINING_CARD_VERIFICATION_STRING_KEYS)[number]
  | (typeof TRAINING_CARD_VERIFICATION_ARRAY_KEYS)[number]
>;

function mapTrainingCardVerificationFields(
  record: Record<string, unknown> | undefined,
  fallback?: Partial<TrainingCardVerificationFields>,
): Partial<TrainingCardVerificationFields> {
  if (!record) return fallback ?? {};
  return {
    ...pickRawStrings(record, TRAINING_CARD_VERIFICATION_STRING_KEYS, fallback),
    ...pickRawStringArrays(record, TRAINING_CARD_VERIFICATION_ARRAY_KEYS, fallback),
    learningPhase: toTrainingLearningPhase(pickRawStr(record, "learningPhase")) ?? fallback?.learningPhase,
    choices: asRawStringArray(record.choices ?? record.options) ?? fallback?.choices,
    learningFamily: pickEnum(pickRawStr(record, "learningFamily"), ["code", "theory"] as const, fallback?.learningFamily),
  };
}

export function mapTrainerWorkspaceAdmission(
  value: unknown,
  fallback: TrainerWorkspaceAdmission | undefined,
): TrainerWorkspaceAdmission | undefined {
  const record = asRecord(value);
  const status = pickEnum(asRawString(record?.status), [
    "root-missing", "project-found", "managed", "browse", "ignored",
  ] as const);
  if (!record || !status) return fallback;
  const reconciliation = asRecord(record.reconciliation);
  const recState = pickEnum(asRawString(reconciliation?.state), ["waiting", "retry-required"] as const);
  return {
    status,
    ...pickRawStrings(record, ["rootPath", "projectId", "projectName", "projectPath", "updatedAt"] as const, fallback),
    reconciliation: reconciliation && recState
      ? {
          reason: asRawString(reconciliation.reason) ?? "Workspace admission needs reconciliation.",
          jobId: pickRawStr(reconciliation, "jobId"),
          updatedAt: pickRawStr(reconciliation, "updatedAt") ?? new Date(0).toISOString(),
          state: recState,
          availableActions: Array.isArray(reconciliation.available_actions)
            ? reconciliation.available_actions.filter(
                (action): action is "continue-waiting" | "retry" | "abandon" =>
                  action === "continue-waiting" || action === "retry" || action === "abandon",
              )
            : [],
        }
      : fallback?.reconciliation,
  };
}

export function mapTrainerProjectsList(
  value: unknown,
  fallback: TrainerProjectsList | undefined,
): TrainerProjectsList | undefined {
  const record = asRecord(value);
  if (!record) return fallback;
  const rawProjects = Array.isArray(record.projects) ? record.projects : [];
  const projects = rawProjects
    .map((entry) => {
      const project = asRecord(entry);
      const projectPath = pickRawStr(project, "projectPath");
      if (!project || !projectPath?.trim()) return undefined;
      return {
        projectPath,
        projectName: pickRawStr(project, "projectName") ?? projectPath,
        adoptionMode: (pickEnum(pickRawStr(project, "adoptionMode"), ["managed", "browse", "ignored"] as const) ??
          "managed") as TrainerProjectListEntry["adoptionMode"],
        identityStatus: pickEnum(
          pickRawStr(project, "identityStatus"),
          ["pending", "verified", "reconcile-required"] as const,
        ) as TrainerProjectListEntry["identityStatus"],
        isCurrent: pickBool(project, "isCurrent") ?? false,
        updatedAt: pickRawStr(project, "updatedAt"),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  const rootPath = pickRawStr(record, "rootPath");
  if (projects.length === 0 && !rootPath) return fallback;
  return {
    rootPath: rootPath ?? fallback?.rootPath,
    projects: projects.length > 0 ? projects : fallback?.projects ?? [],
  };
}

function mapActiveTrainingCardRouting(
  value: unknown,
  fallback: WorkspaceTrainingStateView['activeTrainingCardRouting'],
): WorkspaceTrainingStateView['activeTrainingCardRouting'] {
  const record = asRecord(value);
  if (!record) return fallback;
  const selectedCard = asRecord(record.selected_card ?? record.selectedCard);
  const mapped: ActiveTrainingCardRoutingStateView = {
    ...pickRawStrings(record, ["selectedCardId", "whyThisCard", "nextAfterCompletion", "fallbackAction"] as const, fallback),
    selectedCard: selectedCard
      ? {
          cardId: pickRawStr(selectedCard, "cardId", fallback?.selectedCard?.cardId),
          title: asRawString(selectedCard.title) ?? fallback?.selectedCard?.title,
          type: toTrainingCardType(asRawString(selectedCard.type) ?? asRawString(selectedCard.card_type)) ?? fallback?.selectedCard?.type,
          ...mapTrainingCardVerificationFields(selectedCard, fallback?.selectedCard),
        }
      : fallback?.selectedCard,
    blockedCandidates: mapTrainingBlockedCandidates(record.blocked_candidates ?? record.blockedCandidates, fallback?.blockedCandidates),
    candidateCount: pickNum(record, "candidateCount", fallback?.candidateCount),
    eligibleCount: pickNum(record, "eligibleCount", fallback?.eligibleCount),
  };
  return hasActiveTrainingCardRoutingContent(mapped) ? mapped : undefined;
}

function mapTrainingBlockedCandidates(
  value: unknown,
  fallback: ActiveTrainingCardRoutingStateView['blockedCandidates'],
): ActiveTrainingCardRoutingStateView['blockedCandidates'] {
  if (!Array.isArray(value)) return fallback;
  return value.reduce<TrainingBlockedCardCandidateStateView[]>((items, entry) => {
    const record = asRecord(entry);
    const cardId = pickRawStr(record, "cardId");
    const title = asRawString(record?.title);
    const type = toTrainingCardType(asRawString(record?.type) ?? asRawString(record?.card_type));
    if (!cardId || !title || !type) return items;
    items.push({ cardId, type, title, reasons: asRawStringArray(record?.reasons) ?? [] });
    return items;
  }, []);
}

function mapTrainingEventLedger(
  value: unknown,
  fallback: WorkspaceTrainingStateView['trainingEventLedger'],
): WorkspaceTrainingStateView['trainingEventLedger'] {
  if (!Array.isArray(value)) return fallback;
  return value.reduce<TrainingEventLedgerEntryStateView[]>((items, entry) => {
    const record = asRecord(entry);
    if (!record) return items;
    const mapped: TrainingEventLedgerEntryStateView = {
      ...pickRawStrings(record, [
        "eventId", "eventType", "candidateId", "candidateStatus", "candidateStatusReason",
        "selectedCardId", "selectedCardTitle", "cardCandidateId", "cardCandidateTitle",
        "whyThisCard", "successSignal", "returnWith", "nextAfterCompletion", "fallbackAction",
        "planEvidenceId", "reviewRecoveryMode", "judgedAt", "returnSummary", "candidateTargetKind",
        "candidateTargetId", "candidateBlockedBy", "candidateAcceptedInto", "candidateWhyNow",
        "candidateTitle", "statusSummary", "statusDetail", "statusKind", "createdAt",
      ] as const),
      ...pickRawStringArrays(record, [
        "learnerDeliverables", "verificationSteps", "expectedSymbols", "filesToTouch", "sourceChain",
      ] as const),
      candidateContinueIn: toTrainingContinueIn(pickRawStr(record, "candidateContinueIn")),
      candidateType: toTrainingConversationCandidateType(pickRawStr(record, "candidateType")),
      selectedCardType: toTrainingCardType(pickRawStr(record, "selectedCardType")),
      cardCandidateType: toTrainingCardType(pickRawStr(record, "cardCandidateType")),
      returnMode: toTrainingReturnMode(pickRawStr(record, "returnMode")),
      candidateProjectScope: toTrainingProjectScope(pickRawStr(record, "candidateProjectScope")),
      blockedCandidates: mapTrainingBlockedCandidates(record.blocked_candidates ?? record.blockedCandidates, undefined),
    };
    if (hasTrainingEventLedgerEntryContent(mapped)) items.push(mapped);
    return items;
  }, []);
}

function hasWorkspaceTrainingStateContent(value: WorkspaceTrainingStateView): boolean {
  return hasAnyPopulatedField(value, [
    "workspaceId", "latestConversationHandoff", "latestTrainingHandoff", "latestTrainingReliability",
    "latestTrainingNextHop", "latestTrainingSubmode", "latestLearningFocusArea",
    "latestLearningFollowup", "latestLearningVerifiedResult", "latestLearningBlocker",
    "latestLearningAbandonReason", "latestLearningPartialProgress", "selectedCardId",
    "selectedCardTitle", "selectedCardStatus", "trainingCardCandidates",
    "activeTrainingCardRouting", "trainingEventLedger", "dueReviews", "skillProjection",
  ]);
}

function hasTrainingHandoffContent(value: TrainingHandoffStateView): boolean {
  return hasAnyPopulatedField(value, [
    "candidateId", "candidateType", "targetKind", "targetId", "continueIn", "acceptedInto",
    "handoffStatus", "handoffSummary", "blockedBy", "cardType", "cardTitle", "scenarioPack",
    "learnerDeliverables", "verificationSteps", "successSignal", "returnWith",
    "nextAfterCompletion", "fallbackAction", "returnMode", "returnSummary", "judgedAt",
    "sourceChain", "coachOnly", "learningPhase", "handoffId",
  ]);
}

function hasTrainingNextHopContent(value: TrainingNextHopStateView): boolean {
  return hasAnyPopulatedField(value, [
    "candidateId", "candidateType", "title", "summary", "whyNow", "projectScope", "continueIn",
    "targetKind", "targetId", "acceptedInto", "status", "statusReason", "blockedBy",
    "handoffStatus", "handoffSummary", "cardType", "cardTitle", "scenarioPack", "returnMode",
    "returnSummary", "judgedAt", "reviewRecoveryMode", "planEvidenceId", "nextAfterCompletion",
    "fallbackAction", "sourceChain", "coachOnly",
  ]);
}

function hasActiveTrainingCardRoutingContent(value: ActiveTrainingCardRoutingStateView): boolean {
  return (
    hasAnyPopulatedField(value, [
      "selectedCardId", "whyThisCard", "nextAfterCompletion", "blockedCandidates",
      "fallbackAction", "candidateCount", "eligibleCount",
    ]) ||
    (value.selectedCard !== undefined &&
      hasAnyPopulatedField(value.selectedCard, [
        "title", "type", "scenarioPack", "nextAfterCompletion", "expectedSymbols",
        "apiHints", "learnerDeliverables", "verificationSteps", "successSignal",
      ]))
  );
}

function hasTrainingEventLedgerEntryContent(value: TrainingEventLedgerEntryStateView): boolean {
  return hasAnyPopulatedField(value, [
    "eventId", "eventType", "candidateId", "candidateStatus", "selectedCardId",
    "cardCandidateId", "whyThisCard", "learnerDeliverables", "verificationSteps",
    "successSignal", "expectedSymbols", "filesToTouch", "returnWith", "nextAfterCompletion",
    "fallbackAction", "planEvidenceId", "statusSummary", "statusDetail", "createdAt",
  ]);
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
  const mappedStages: PlanStage[] = planStagesRaw.map((stageItem, idx) =>
    mapPlanStage(stageItem, idx, { acceptDoneStatus: true, trimStrings: true }),
  );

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
      nextActionLabel: asString(currentTask?.next_action_label ?? currentTask?.nextActionLabel) ?? baseline.task.nextActionLabel,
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
    resources: rawResources.map((item, idx) => mapResourceRecord(item, { index: idx })!),
    conversation: rawMessages.map((item, idx) =>
      mapConversationMessage(item, idx, { previewMode: options.previewMode, normalizeText }),
    ),
    suggestedActions: [],
  };
}
