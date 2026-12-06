import { formatTimestamp as formatSharedTimestamp } from '../../../../shared/src/snapshotMapper';
import type { BootstrapData, SuggestedActionView } from '../types';

export { normalizeCoachAnswerMode as toAnswerPolicy } from '../../../../shared/src/models';
export {
  asBoolean,
  asNumber,
  asPreviewTier,
  asRawString as asString,
  asRawStringArray as asStringArray,
  asRecord,
  asRecordArray,
  asResourceKind,
  asResourceStatus,
  asString as asText,
  coachSurfaceText,
  firstPresentRecordValue,
  mapArtifactKinds,
  mapSuggestedActionTypes,
  normalizeConversationSourceView,
  pickBool,
  pickEnum,
  pickNum,
  pickRawStr,
  pickRawStrArr,
  pickStr,
  toArtifactKind,
  toCoachingMode,
  toCoachingScenario,
  toComposerLanguage,
  toContextDetail,
  toFirstLookFolderRole,
  toLearnerSignal,
  toLinkedContext,
  toMemoryScope,
  toProjectIdeaKind,
  toProjectTypeGuess,
  toReviewCadence,
  toReviewReminderMode,
  toReviewSeverity,
  toReviewSource,
  toReviewSurfaceMode,
  toSuggestedAction,
  toTeachingMode,
  toTone,
  toToneProfile,
  toUrgencyLevel,
  toVerbosityBias,
  toWorkingSetMode,
} from '../../../../shared/src/snapshotMapper';

export type UnknownRecord = Record<string, unknown>;
export type SandboxAuthorityView = NonNullable<BootstrapData['memory']['sandboxState']>['authority'];
type WorkspaceUnderstandingView = NonNullable<BootstrapData['memory']['workspaceUnderstanding']>;
export type FirstLookSummaryView = NonNullable<WorkspaceUnderstandingView['firstLookSummary']>;

export function inferSuggestedAction(label: string): SuggestedActionView['action'] {
  const normalized = label.toLowerCase();
  if (normalized.includes('plan') || normalized.includes('计划')) return 'plan';
  if (normalized.includes('next task') || normalized.includes('下一题')) return 'next_task';
  if (normalized.includes('review') || normalized.includes('评审')) {
    return normalized.includes('again') || normalized.includes('重新') ? 'retry_review' : 'review';
  }
  if (normalized.includes('hint') || normalized.includes('提示')) return 'hint';
  if (normalized.includes('修') || normalized.includes('fix')) return 'review';
  return 'task';
}

export function formatTimestamp(value: string | undefined): string {
  return formatSharedTimestamp(value, '刚刚');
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
