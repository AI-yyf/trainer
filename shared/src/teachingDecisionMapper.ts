import type { BootstrapData, TeachingDecision } from './models';

const TEACHING_MODES = new Set<NonNullable<BootstrapData['teachingDecision']>['mode']>([
  'onboarding', 'idea_implementation', 'project_idea_mining', 'project_adaptation',
  'planning', 'concept_teaching', 'engineering_challenge', 'review_reflection',
  'project_sourcing', 'principle_explanation', 'guided', 'scaffold', 'balanced',
  'direct_rescue', 'challenge', 'reflection',
]);

const TONE_PROFILES = new Set<NonNullable<BootstrapData['teachingDecision']>['toneProfile']>([
  'steady', 'guided_build', 'proactive_coach', 'steady_migration', 'teaching_clarity', 'review_loop', 'concise_rescue',
]);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value
    .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
    .filter(Boolean);
  return items;
}

function pickMode(value: unknown): NonNullable<BootstrapData['teachingDecision']>['mode'] {
  const text = asString(value);
  return text && TEACHING_MODES.has(text as NonNullable<BootstrapData['teachingDecision']>['mode'])
    ? (text as NonNullable<BootstrapData['teachingDecision']>['mode'])
    : 'guided';
}

function pickToneProfile(value: unknown): NonNullable<BootstrapData['teachingDecision']>['toneProfile'] {
  const text = asString(value);
  return text && TONE_PROFILES.has(text as NonNullable<BootstrapData['teachingDecision']>['toneProfile'])
    ? (text as NonNullable<BootstrapData['teachingDecision']>['toneProfile'])
    : 'steady';
}

/** Map snake_case or camelCase server `teaching_decision` onto `BootstrapData['teachingDecision']`. */
export function mapTeachingDecisionFromSnapshot(
  value: unknown,
  fallback?: BootstrapData['teachingDecision'],
): BootstrapData['teachingDecision'] {
  const record = asRecord(value);
  if (!record) {
    return fallback;
  }
  return {
    mode: pickMode(record.mode),
    reason: asString(record.reason) ?? fallback?.reason ?? '',
    primaryGoal: asString(record.primary_goal ?? record.primaryGoal) ?? fallback?.primaryGoal ?? '',
    lessonShape: asString(record.lesson_shape ?? record.lessonShape) ?? fallback?.lessonShape ?? '',
    exerciseShape: asString(record.exercise_shape ?? record.exerciseShape) ?? fallback?.exerciseShape ?? '',
    teachingStrategy: asString(record.teaching_strategy ?? record.teachingStrategy) ?? fallback?.teachingStrategy ?? '',
    closingMove: asString(record.closing_move ?? record.closingMove) ?? fallback?.closingMove ?? '',
    artifactPriority: asStringArray(record.artifact_priority ?? record.artifactPriority) ?? fallback?.artifactPriority ?? [],
    shouldEndWithQuestion: asBoolean(record.should_end_with_question ?? record.shouldEndWithQuestion) ?? fallback?.shouldEndWithQuestion ?? false,
    shouldGenerateExercise: asBoolean(record.should_generate_exercise ?? record.shouldGenerateExercise) ?? fallback?.shouldGenerateExercise ?? false,
    shouldRevealCode: asBoolean(record.should_reveal_code ?? record.shouldRevealCode) ?? fallback?.shouldRevealCode ?? false,
    shouldProducePlanArtifact: asBoolean(record.should_produce_plan_artifact ?? record.shouldProducePlanArtifact) ?? fallback?.shouldProducePlanArtifact ?? false,
    shouldTriggerDeepAnalysis: asBoolean(record.should_trigger_deep_analysis ?? record.shouldTriggerDeepAnalysis) ?? fallback?.shouldTriggerDeepAnalysis ?? false,
    shouldFocusOnImplementationSteps: asBoolean(record.should_focus_on_implementation_steps ?? record.shouldFocusOnImplementationSteps) ?? fallback?.shouldFocusOnImplementationSteps ?? false,
    toneProfile: pickToneProfile(record.tone_profile ?? record.toneProfile),
    focusArea: asString(record.focus_area ?? record.focusArea) ?? fallback?.focusArea ?? '',
    closedBookAssessment: asBoolean(record.closed_book_assessment ?? record.closedBookAssessment) ?? false,
    assessmentRevealedAnswer: asBoolean(record.assessment_revealed_answer ?? record.assessmentRevealedAnswer) ?? false,
  } satisfies TeachingDecision;
}
