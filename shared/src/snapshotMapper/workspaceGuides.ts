import type {
  FirstLookSummary,
  ImplementationGuide,
  PrincipleNote,
  ProjectAdaptationGuide,
  ProjectIdea,
  SandboxPreview,
  WorkspaceUnderstandingSnapshot,
} from "../models";
import {
  asNumber,
  asRawString,
  asRawStringArray,
  asRecord,
  asString,
  pickBool,
  pickRawStr,
  pickRawStrArr,
  pickStr,
} from "../snapshotMapperPrimitives";
import { toFirstLookFolderRole, toProjectIdeaKind, toProjectTypeGuess } from "./literals";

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
