import { analyzeSendIntent, shouldAttachCurrentFile } from "../../../../../shared/src/sendIntelligence";
import { sidebarControlCommandLabel } from "../../../../../shared/src/sidebarCommands";
import { appUiCopy, PLAN_DRAFT_REPLACEMENT_COPY } from "../../lib/i18n/appUiCopy";
import type { Copy } from "../../lib/i18n/copy";
import type { ComposerLanguage, PersistedWorkbenchState, PlanStage } from "../../lib/types";
import type { WorkbenchBootstrapState } from "../../stores";
import { answerModeLabel, basename } from "./coachDefaultsAndTheme";

export function compactCoachLine(
  label: string,
  value: string | undefined,
  language: ComposerLanguage,
): string | undefined {
  if (!value) {
    return undefined;
  }
  return appUiCopy(language, "{label}：{value}")
    .replace("{label}", () => label)
    .replace("{value}", () => value);
}

function sendContextSummary(
  data: WorkbenchBootstrapState,
  layout: PersistedWorkbenchState,
  t: Copy,
  includeCurrentFile = layout.includeCurrentFile,
): string {
  const parts: string[] = [];

  if (includeCurrentFile && data.liveContext.activeFile) {
    parts.push(basename(data.liveContext.activeFile));
  }
  if (layout.includeSelection && data.liveContext.selectionRange) {
    parts.push(t.selection);
  }
  if (layout.includeRelatedFiles && data.liveContext.relatedFiles.length > 0) {
    parts.push(`${data.liveContext.relatedFiles.length} ${t.relatedFiles}`);
  }
  if (data.resources.length > 0) {
    parts.push(
      appUiCopy(layout.composerLanguage, "{n} 份资料")
        .replace("{n}", String(data.resources.length))
        .replace("{s}", data.resources.length === 1 ? "" : "s"),
    );
  }

  // No announcement when nothing is attached: whether context is needed is
  // the coach's call at turn time, not a composer warning.
  return parts.length > 0 ? parts.join(" · ") : "";
}

export function sendContextShortSummary(
  data: WorkbenchBootstrapState,
  layout: PersistedWorkbenchState,
  t: Copy,
  includeCurrentFile = layout.includeCurrentFile,
): string {
  const activeLabels = [
    includeCurrentFile && data.liveContext.activeFile ? t.file : undefined,
    layout.includeSelection && data.liveContext.selectionRange ? t.selection : undefined,
    layout.includeRelatedFiles && data.liveContext.relatedFiles.length > 0
      ? t.relatedFiles
      : undefined,
    data.resources.length > 0
      ? appUiCopy(layout.composerLanguage, "{n} 份资料")
          .replace("{n}", String(data.resources.length))
          .replace("{s}", data.resources.length === 1 ? "" : "s")
      : undefined,
  ].filter((value): value is string => Boolean(value));

  if (activeLabels.length === 0) {
    return "";
  }
  if (activeLabels.length >= 3) {
    return appUiCopy(layout.composerLanguage, "当前代码线索");
  }
  return activeLabels.join(" · ");
}

export function activeStageObjectiveText(stage: PlanStage | undefined, fallback: string): string {
  return stage?.objective?.trim() || stage?.title?.trim() || fallback;
}

export function sendStatuslineText(
  analysis: ReturnType<typeof analyzeSendIntent>,
  data: WorkbenchBootstrapState,
  layout: PersistedWorkbenchState,
  t: Copy,
): string {
  if (analysis.isEmpty) {
    return "";
  }

  if (analysis.target === "local_command") {
    const commandLabel = analysis.localCommandId
      ? sidebarControlCommandLabel(analysis.localCommandId, layout.composerLanguage)
      : "";
    return commandLabel ? `${t.runLocalCommand} · ${commandLabel}` : t.runLocalCommand;
  }

  const intentLabel =
    analysis.intent === "next_task"
      ? t.nextTask
      : analysis.intent === "review"
        ? t.runReview
        : analysis.intent === "plan"
          ? t.plan
          : analysis.intent === "task"
            ? t.currentTask
            : t.coach;
  const includeCurrentFile =
    layout.includeCurrentFile && shouldAttachCurrentFile(analysis.draftBody ?? "", analysis.intent);
  const contextSummary = sendContextSummary(data, layout, t, includeCurrentFile);
  const answerMode = answerModeLabel(layout.composerAnswerMode, t);
  const resourceSummary =
    data.resources.length > 0
      ? appUiCopy(layout.composerLanguage, "附带 {n} 份资料")
          .replace("{n}", String(data.resources.length))
          .replace("{s}", data.resources.length === 1 ? "" : "s")
      : "";

  return [intentLabel, contextSummary, answerMode, resourceSummary].filter(Boolean).join(" · ");
}

export function composerHintText(
  analysis: ReturnType<typeof analyzeSendIntent>,
  data: WorkbenchBootstrapState,
  layout: PersistedWorkbenchState,
  t: Copy,
): string {
  if (analysis.target === "local_command") {
    return sendStatuslineText(analysis, data, layout, t);
  }
  if (analysis.isEmpty) {
    return "";
  }
  const includeCurrentFile =
    layout.includeCurrentFile && shouldAttachCurrentFile(analysis.draftBody ?? "", analysis.intent);
  const contextSummary = sendContextShortSummary(data, layout, t, includeCurrentFile);
  const resourceSummary =
    data.resources.length > 0
      ? appUiCopy(layout.composerLanguage, "{count} 份资料")
          .replace("{count}", String(data.resources.length))
          .replace("{s}", data.resources.length === 1 ? "" : "s")
      : "";
  return [contextSummary, resourceSummary].filter(Boolean).join(" · ");
}

export function composerShortcutHint({
  language,
  hasCommandDeck,
  hasSkillDeck,
  hasContextMenu,
}: {
  language: ComposerLanguage;
  hasCommandDeck: boolean;
  hasSkillDeck: boolean;
  hasContextMenu: boolean;
}): string {
  // Both decks answer the same four keys: the arrows walk the rows, Enter
  // takes the highlighted one, Tab completes it and Escape closes the deck.
  if (hasCommandDeck || hasSkillDeck) {
    return appUiCopy(language, "↑↓ 选择 · Enter 执行 · Tab 补全 · Esc 关闭");
  }

  if (hasContextMenu) {
    return appUiCopy(language, "Enter 发送 · Shift+Enter 换行 · Esc 收起");
  }

  return "";
}

export function focusComposerInput() {
  const element = document.getElementById("coach-composer");
  if (!(element instanceof HTMLTextAreaElement)) {
    return;
  }

  const caret = element.value.length;
  element.focus();
  element.setSelectionRange(caret, caret);
}

/**
 * True while the user is typing into a field other than the coach composer.
 * A host-prefilled draft still lands in the composer (it is visible the moment
 * the user returns to Coach), but it does not pull focus out of the field the
 * user is working in.
 */
export function isEditingAnotherField(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active.id === "coach-composer") {
    return false;
  }
  return (
    active.isContentEditable ||
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active instanceof HTMLSelectElement
  );
}

export function defaultPromptText(
  intent: "coach" | "next_task" | "review" | "plan" | "task",
  language: ComposerLanguage,
  focusArea?: string,
): string {
  const focus = focusArea
    ? appUiCopy(language, "，重点围绕「{a}」。").replace("{a}", () => focusArea)
    : "";
  if (intent === "next_task") {
    return appUiCopy(language, "请给我下一道训练题{focus}").replace("{focus}", () => focus);
  }
  if (intent === "review") {
    return appUiCopy(language, "请评审我当前文件的实现{focus}").replace("{focus}", () => focus);
  }
  if (intent === "plan") {
    return appUiCopy(language, "请刷新并重排我的当前训练计划{focus}").replace("{focus}", () => focus);
  }
  if (intent === "task") {
    return appUiCopy(language, "请把我当前目标转成一个可执行的小任务{focus}").replace("{focus}", () => focus);
  }
  return appUiCopy(language, "请继续引导我实现这个想法{focus}").replace("{focus}", () => focus);
}

export function planComposerDraftReplacementCopy(language: ComposerLanguage, stageTitle: string) {
  const targetTitle = stageTitle.trim() || (appUiCopy(language, "\u5f53\u524d\u9636\u6bb5"));

  const draftCopy = PLAN_DRAFT_REPLACEMENT_COPY[language] ?? PLAN_DRAFT_REPLACEMENT_COPY["en-US"];
  return {
    title: draftCopy.title,
    detail: draftCopy.detail.replace("{t}", () => targetTitle),
    confirmLabel: draftCopy.confirmLabel,
    cancelLabel: draftCopy.cancelLabel,
  };
}
