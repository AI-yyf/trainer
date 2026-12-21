import type {
  BootstrapData,
  ConversationArtifact,
  FirstLookSummary,
  ProjectIdea,
  ResourceRecord,
  SuggestedAction,
} from "../models";
import { asRawString } from "../snapshotMapperPrimitives";
import { pickLiteral, pickLiteralOr } from "./primitives";
import type {
  TrainingCardCandidateStateView,
  TrainingHandoffStateView,
  TrainingNextHopStateView,
} from "./trainingTypes";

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
