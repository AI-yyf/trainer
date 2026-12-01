import { normalizeCoachAnswerMode } from '../../../../shared/src/models';
import {
  asBoolean,
  asNumber,
  asPreviewTier,
  asRawString,
  asRawStringArray as asStringArray,
  asRecord,
  asRecordArray,
  asResourceKind,
  asResourceStatus,
  asString as asText,
  firstPresentRecordValue,
  formatTimestamp as formatSharedTimestamp,
  mapArtifactKinds,
  mapSuggestedActionTypes,
  toArtifactKind,
  toCoachingMode,
  toCoachingScenario,
  toComposerLanguage,
  toContextDetail,
  toFirstLookFolderRole,
  toLearnerSignal,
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
import type {
  BootstrapData,
  ResourceDetailRecordView,
  SuggestedActionView,
  UserProfileView,
} from '../types';

export type UnknownRecord = Record<string, unknown>;
export type SandboxAuthorityView = NonNullable<BootstrapData['memory']['sandboxState']>['authority'];
type WorkspaceUnderstandingView = NonNullable<BootstrapData['memory']['workspaceUnderstanding']>;
export type FirstLookSummaryView = NonNullable<WorkspaceUnderstandingView['firstLookSummary']>;

export {
  asBoolean,
  asNumber,
  asPreviewTier,
  asRawString as asString,
  asRecord,
  asRecordArray,
  asResourceKind,
  asResourceStatus,
  asStringArray,
  asText,
  firstPresentRecordValue,
  mapArtifactKinds,
  mapSuggestedActionTypes,
  toArtifactKind,
  toCoachingMode,
  toCoachingScenario,
  toComposerLanguage,
  toContextDetail,
  toFirstLookFolderRole,
  toLearnerSignal,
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
};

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

