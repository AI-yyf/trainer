import {
  type BootstrapData,
  normalizeCoachAnswerMode,
  type ResourceRecord,
  type ResourceSearchState,
} from "../models";
import { deriveResourceTrustState } from "../resourcesOrientationGovernance";
import { normalizeTrainerCustomSkills } from "../skillCatalog";
import {
  asBoolean,
  asNumber,
  asRawString,
  asRawStringArray,
  asRecord,
  asString,
  definedProps,
  type MapSidecarSnapshotOptions,
  pickBool,
  pickNum,
  pickRawStr,
  pickRawStrArr,
  pickStr,
  toSnakeKey,
} from "../snapshotMapperPrimitives";
import { normalizeTransferSkillStateRecord } from "../transferSkillGovernance";
import {
  normalizePlanRuntimeRecovery,
  normalizeProviderCapabilityRecovery,
  recoverStreamingCheckpointAfterRestart,
  selectPlanRuntimeForScope,
  selectProviderCapabilityForScope,
  selectStreamingCheckpointForScope,
} from "../workspaceRecoveryGovernance";
import {
  asPreviewTier,
  asResourceKind,
  asResourceStatus,
  toContextDetail,
  toMemoryScope,
  toReviewCadence,
  toReviewReminderMode,
  toWorkingSetMode,
} from "./literals";
import { toComposerLanguage } from "./primitives";
import { extractHumanCentricSnapshotState } from "./userProfileMerge";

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

export function mapMemoryWorkspaceRecord(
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
