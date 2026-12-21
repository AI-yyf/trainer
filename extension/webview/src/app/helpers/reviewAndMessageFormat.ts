import {
  normalizeTrainingStatus as normalizeSharedTrainingStatus,
} from "../../../../../shared/src/trainingExecutionGovernance";
import type { PlanReviewItem } from "../../components/plan/CoachPlanView";
import { formatReviewDueLabel } from "../../components/settings/useCoachSettingsViewState";
import {
  appUiCopy,
  TRAINING_CARD_STATUS_TEXT,
  TRAINING_HANDOFF_STATUS_TEXT,
} from "../../lib/i18n/appUiCopy";
import type { Copy } from "../../lib/i18n/copy";
import type { ComposerLanguage, ConversationMessage } from "../../lib/types";
import { reviewConceptLabel } from "./browserUploadAndGoals";

function reviewSurfaceModeLabel(
  value: "due" | "ahead" | "digest" | undefined,
  language: ComposerLanguage,
): string | undefined {
  if (value === "ahead") {
    return appUiCopy(language, "提前提醒");
  }
  if (value === "digest") {
    return appUiCopy(language, "合并回看");
  }
  if (value === "due") {
    return appUiCopy(language, "到期回看");
  }
  return undefined;
}

function formatIntervalDays(days: number | undefined, language: ComposerLanguage): string | undefined {
  if (typeof days !== "number" || Number.isNaN(days)) {
    return undefined;
  }
  return appUiCopy(language, "{v} 天间隔").replace("{v}", String(days));
}

// Honest banded capability language — a single score must never surface as a
// fake numeric percent or independent claim without independent verification evidence.
export function formatMasteryScore(
  score: number | undefined,
  language: ComposerLanguage,
  options?: { independentVerified?: boolean },
): string | undefined {
  if (typeof score !== "number" || Number.isNaN(score)) {
    return undefined;
  }
  if (score >= 0.8) {
    return options?.independentVerified
      ? appUiCopy(language, "掌握度：独立完成")
      : appUiCopy(language, "掌握度：有辅助完成");
  }
  if (score >= 0.5) {
    return appUiCopy(language, "掌握度：有辅助完成");
  }
  if (score > 0) {
    return appUiCopy(language, "掌握度：初步接触");
  }
  return appUiCopy(language, "掌握度：待验证");
}

export function toPlanReviewItem(
  item: {
    concept: string;
    reason: string;
    dueAt?: string;
    source?: string;
    surfaceMode?: "due" | "ahead" | "digest";
    taskHint?: string;
    focusArea?: string;
    linkedContext?: string[];
    intervalDays?: number;
    masteryScore?: number;
    independentVerified?: boolean;
  },
  index: number,
  language: ComposerLanguage,
): PlanReviewItem {
  const meta = [
    item.dueAt ? `${appUiCopy(language, "下次回看")}: ${formatReviewDueLabel(item.dueAt, language)}` : null,
    reviewSurfaceModeLabel(item.surfaceMode, language),
    formatIntervalDays(item.intervalDays, language),
    formatMasteryScore(item.masteryScore, language, {
      independentVerified: item.independentVerified,
    }),
  ].filter(Boolean) as string[];
  return {
    id: `${item.source ?? "review"}-${item.concept}-${index}`,
    title: reviewConceptLabel(item.concept),
    detail: item.reason,
    meta: meta.length > 0 ? meta.join(" · ") : undefined,
    surfaceMode: item.surfaceMode,
    taskHint: item.taskHint,
    focusArea: item.focusArea,
    linkedContext: item.linkedContext,
    intervalDays: item.intervalDays,
    masteryScore: item.masteryScore,
  };
}

function localizeAttachmentLabel(label: string, t: Copy): string {
  const normalized = label.trim().toLowerCase();
  if (normalized === "intent") {
    return t.analysisAction;
  }
  if (normalized === "file") {
    return t.file;
  }
  if (normalized === "selection") {
    return t.selection;
  }
  if (normalized === "related") {
    return t.relatedFiles;
  }
  if (normalized === "diagnostics") {
    return t.diagnostics;
  }
  return label;
}

function localizeAttachmentValue(value: string, t: Copy): string {
  const normalized = value.trim().toLowerCase();
  if (normalized === "coach") {
    return t.coach;
  }
  if (normalized === "review") {
    return t.runReview;
  }
  if (normalized === "task") {
    return t.currentTask;
  }
  if (normalized === "plan") {
    return t.plan;
  }
  return value;
}

function localizeContextNote(value: string | undefined, language: ComposerLanguage): string | undefined {
  if (!value) {
    return value;
  }

  if (value === "Attached active code context") {
    return appUiCopy(language, "参考了当前代码上下文");
  }

  if (value === "Attached Python file context") {
    return appUiCopy(language, "参考了 Python 文件上下文");
  }

  return value;
}

export function localizeConversationMessage(
  message: ConversationMessage,
  t: Copy,
  language: ComposerLanguage,
): ConversationMessage {
  return {
    ...message,
    body: message.body,
    author:
      message.role === "user" && message.author.trim().toLowerCase() === "you"
        ? t.you
        : message.role === "assistant" &&
            (message.author.trim().toLowerCase() === "trainer" ||
              message.author.trim().toLowerCase() === "coach")
          ? t.trainer
          : message.role === "system" && message.author.trim().toLowerCase() === "system"
            ? appUiCopy(language, "系统")
            : message.author,
    attachments: message.attachments?.map((attachment) => ({
      label: localizeAttachmentLabel(attachment.label, t),
      value: localizeAttachmentValue(attachment.value, t),
    })),
    contextNote: localizeContextNote(message.contextNote, language),
  };
}

function normalizeTrainingStatus(value: string | undefined): string {
  return normalizeSharedTrainingStatus(value);
}

export function trainingCardStatusLabel(value: string | undefined, language: ComposerLanguage): string | undefined {
  const normalized = normalizeTrainingStatus(value);
  if (!normalized) {
    return undefined;
  }
  return TRAINING_CARD_STATUS_TEXT[normalized]?.[language] ?? value;
}

export function trainingHandoffStatusLabel(value: string | undefined, language: ComposerLanguage): string | undefined {
  const normalized = normalizeTrainingStatus(value);
  if (!normalized) {
    return undefined;
  }
  return TRAINING_HANDOFF_STATUS_TEXT[normalized]?.[language] ?? value;
}
