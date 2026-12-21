import {
  type CapabilityGrowthEvent,
  type CapabilityProfileEntry,
  type CrossDomainCapabilityOverview,
  type GlobalMemoryProjection,
  type GlobalUserProfile,
  normalizeCoachAnswerMode,
  normalizeTeachingStyle,
  normalizeUserRelationshipMaturity,
  type PersonalMemoryItem,
  type PersonalMemoryKind,
  type PersonalMemoryProvenance,
  type PersonalMemoryStatus,
  type ProjectProfileOverride,
  type UserIdentityFileInfo,
  type UserIdentityFilesSnapshot,
} from "../models";
import { normalizeTrainerCustomSkills } from "../skillCatalog";
import {
  asBoolean,
  asNumber,
  asRawString,
  asRecord,
  asString,
  asStringArray,
  definedProps,
  pickBool,
  pickNum,
  pickStr,
  toSnakeKey,
} from "../snapshotMapperPrimitives";
import { pickLiteralOr } from "./primitives";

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

export function normalizeProjectProfileOverride(value: unknown): ProjectProfileOverride | undefined {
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

export function normalizeGlobalMemoryProjection(value: unknown): GlobalMemoryProjection | undefined {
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
