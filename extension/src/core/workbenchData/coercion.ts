import { normalizeCoachAnswerMode } from '../../../../shared/src/models';
import {
  asBoolean,
  asNumber,
  asRawString,
  asRecord,
  asRecordArray,
  asString as asText,
  firstPresentRecordValue,
} from '../../../../shared/src/snapshotMapper';
import { isComposerLanguage, type ComposerLanguage } from '../../../../shared/src/types';
import type {
  BootstrapData,
  ConversationArtifactView,
  ProjectIdeaView,
  ResourceDetailRecordView,
  SuggestedActionView,
  UserProfileView,
} from '../types';
import type {
  FirstLookSummaryView,
  TrainingCardCandidateStateView,
  TrainingHandoffStateView,
  TrainingNextHopStateView,
} from './types';

export {
  asBoolean,
  asNumber,
  asRawString as asString,
  asRecord,
  asRecordArray,
  asText,
  firstPresentRecordValue,
};

export function asStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;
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

const ARTIFACT_KINDS = new Set<ConversationArtifactView['kind']>([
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
const PROJECT_IDEA_KINDS = new Set<ProjectIdeaView['ideaKind']>([
  'refactor',
  'test',
  'architecture',
  'developer_experience',
]);
const FOLDER_ROLES = new Set<NonNullable<FirstLookSummaryView['folderRole']>>([
  'empty_new_project',
  'existing_engineering',
  'algorithm_model',
  'idea_scratchpad',
  'learning_materials',
  'mixed_uncertain',
]);
const PROJECT_TYPE_GUESSES = new Set<NonNullable<FirstLookSummaryView['projectTypeGuess']>>([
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
const SUGGESTED_ACTIONS = new Set<SuggestedActionView['action']>([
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
const RESOURCE_KINDS = new Set<ResourceDetailRecordView['kind']>([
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
const RESOURCE_STATUSES = new Set<ResourceDetailRecordView['status']>(['ready', 'indexing', 'attention']);
const PREVIEW_TIERS = new Set<NonNullable<ResourceDetailRecordView['previewTier']>>([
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
export const toTrainingConversationCandidateType = (v: string | undefined) =>
  pickLiteral(v, TRAINING_CANDIDATE_TYPES);
export const toTrainingCardType = (v: string | undefined) => pickLiteral(v, TRAINING_CARD_TYPES);
export const toTrainingLearningPhase = (v: string | undefined) =>
  pickLiteral(v, TRAINING_LEARNING_PHASES);
export const toTrainingContinueIn = (v: string | undefined) => pickLiteral(v, TRAINING_CONTINUE_INS);
export const toTrainingNextHopCandidateType = (v: string | undefined) =>
  pickLiteral(v, TRAINING_NEXT_HOP_CANDIDATE_TYPES);
export const toTrainingProjectScope = (v: string | undefined) => pickLiteral(v, TRAINING_PROJECT_SCOPES);
export const toTrainingNextHopContinueIn = (v: string | undefined) =>
  pickLiteral(v, TRAINING_NEXT_HOP_CONTINUE_INS);
export const toTrainingNextHopStatus = (v: string | undefined) =>
  pickLiteral(v, TRAINING_NEXT_HOP_STATUSES);
export const toTrainingReturnMode = (v: string | undefined) => pickLiteral(v, TRAINING_RETURN_MODES);

export function toLinkedContext(value: unknown): string[] | undefined {
  const items = Array.isArray(value)
    ? value.map((item) => asRawString(item)).filter((item): item is string => Boolean(item))
    : typeof value === 'string'
      ? [value]
      : [];
  return items.length > 0 ? items : undefined;
}

export function inferSuggestedAction(label: string): SuggestedActionView['action'] {
  const normalized = label.toLowerCase();
  if (normalized.includes('plan') || normalized.includes('计划')) {
    return 'plan';
  }
  if (normalized.includes('next task') || normalized.includes('下一题')) {
    return 'next_task';
  }
  if (normalized.includes('review') || normalized.includes('评审')) {
    return normalized.includes('again') || normalized.includes('重新') ? 'retry_review' : 'review';
  }
  if (normalized.includes('hint') || normalized.includes('提示')) {
    return 'hint';
  }
  if (normalized.includes('修') || normalized.includes('fix')) {
    return 'review';
  }
  return 'task';
}

export function toAnswerPolicy(
  value: string | undefined,
  fallback?: UserProfileView['answerPolicy'],
): UserProfileView['answerPolicy'] {
  return normalizeCoachAnswerMode(value, fallback);
}

export function toComposerLanguage(value: string | undefined): ComposerLanguage | undefined {
  return isComposerLanguage(value) ? value : undefined;
}

export function formatTimestamp(value: string | undefined): string {
  if (!value) {
    return '刚刚';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function truncateText(value: string | undefined, maxLength = 160): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength - 1)}…`;
}

export function canonicalResourceFields(
  record: Record<string, unknown>,
): Partial<ResourceDetailRecordView> {
  const fields: Partial<ResourceDetailRecordView> = {};
  const markdownPath =
    asText(record.canonical_markdown_path) ?? asText(record.canonicalMarkdownPath);
  const originalPath =
    asText(record.canonical_original_path) ?? asText(record.canonicalOriginalPath);
  const parser = asText(record.parser);
  const parserVersion = asText(record.parser_version) ?? asText(record.parserVersion);
  const pageCount = asNumber(record.page_count) ?? asNumber(record.pageCount);
  const slideCount = asNumber(record.slide_count) ?? asNumber(record.slideCount);
  const versionId = asText(record.version_id) ?? asText(record.versionId);
  const contentHash = asText(record.content_hash) ?? asText(record.contentHash);
  if (markdownPath) fields.canonicalMarkdownPath = markdownPath;
  if (originalPath) fields.canonicalOriginalPath = originalPath;
  if (parser) fields.parser = parser;
  if (parserVersion) fields.parserVersion = parserVersion;
  if (pageCount !== undefined) fields.pageCount = pageCount;
  if (slideCount !== undefined) fields.slideCount = slideCount;
  if (versionId) fields.versionId = versionId;
  if (contentHash) fields.contentHash = contentHash;
  return fields;
}

export function mapArtifactKinds(value: unknown): ConversationArtifactView['kind'][] | undefined {
  return Array.isArray(value)
    ? value.map((item) => toArtifactKind(asRawString(item))).filter(Boolean)
    : undefined;
}

export function mapSuggestedActionTypes(value: unknown): SuggestedActionView['action'][] | undefined {
  return Array.isArray(value)
    ? (value.map((item) => toSuggestedAction(asRawString(item))).filter(Boolean) as SuggestedActionView['action'][])
    : undefined;
}

