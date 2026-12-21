import {
  type SidebarControlCommandId,
  sidebarControlCommandLabel,
} from "../../../../../shared/src/sidebarCommands";
import type { Copy } from "../../lib/i18n/copy";
import type { CoachAnswerMode, ComposerLanguage, SidebarView } from "../../lib/types";
import type { LocalCommandSuggestion } from "./typesAndConstants";

export function buildLocalCommandSuggestions({
  t,
  language,
  applyView,
  applyLanguage,
  applyAnswerMode,
  applyContextDetail,
  applyAttachmentPreset,
  applySingleAttachment,
  applyLiveFollow,
}: {
  t: Copy;
  language: ComposerLanguage;
  applyView: (view: SidebarView, message: string) => void;
  applyLanguage: (value: ComposerLanguage, message: string) => void;
  applyAnswerMode: (value: CoachAnswerMode, message: string) => void;
  applyContextDetail: (value: "focused" | "balanced" | "full", message: string) => void;
  applyAttachmentPreset: (enabled: boolean, message: string) => void;
  applySingleAttachment: (
    key: "current_file" | "selection" | "diagnostics" | "related",
    enabled: boolean,
    message: string,
  ) => void;
  applyLiveFollow: (enabled: boolean, message: string) => void;
}): LocalCommandSuggestion[] {
  const commandLabel = (id: SidebarControlCommandId) => sidebarControlCommandLabel(id, language);

  return [
    {
      id: "open-coach",
      command: commandLabel("open-coach"),
      title: t.openCoach,
      description: `${t.switchView}: ${t.chat}`,
      run: () => applyView("coach", `${t.opened}: ${t.chat}`),
    },
    {
      id: "open-plan",
      command: commandLabel("open-plan"),
      title: t.openPlan,
      description: `${t.switchView}: ${t.plan}`,
      run: () => applyView("plan", `${t.opened}: ${t.plan}`),
    },
    {
      id: "open-settings",
      command: commandLabel("open-settings"),
      title: t.openSettings,
      description: `${t.switchView}: ${t.settings}`,
      run: () => applyView("settings", `${t.opened}: ${t.settings}`),
    },
    {
      id: "lang-zh",
      command: commandLabel("lang-zh"),
      title: "中文",
      description: `${t.setLanguage}: zh-CN`,
      run: () => applyLanguage("zh-CN", `${t.updated}: ${t.language} · zh-CN`),
    },
    {
      id: "lang-en",
      command: commandLabel("lang-en"),
      title: "English",
      description: `${t.setLanguage}: en-US`,
      run: () => applyLanguage("en-US", `${t.updated}: ${t.language} · en-US`),
    },
    {
      id: "mode-auto",
      command: commandLabel("mode-auto"),
      title: `${t.answerMode}: ${t.auto}`,
      description: `${t.setAnswerMode}: ${t.auto}`,
      run: () => applyAnswerMode("auto", `${t.updated}: ${t.answerMode} · ${t.auto}`),
    },
    {
      id: "mode-coach",
      command: commandLabel("mode-coach"),
      title: `${t.answerMode}: ${t.coachFirst}`,
      description: `${t.setAnswerMode}: ${t.coachFirst}`,
      run: () => applyAnswerMode("coach-first", `${t.updated}: ${t.answerMode} · ${t.coachFirst}`),
    },
    {
      id: "mode-balanced",
      command: commandLabel("mode-balanced"),
      title: `${t.answerMode}: ${t.balanced}`,
      description: `${t.setAnswerMode}: ${t.balanced}`,
      run: () => applyAnswerMode("balanced", `${t.updated}: ${t.answerMode} · ${t.balanced}`),
    },
    {
      id: "mode-direct",
      command: commandLabel("mode-direct"),
      title: `${t.answerMode}: ${t.direct}`,
      description: `${t.setAnswerMode}: ${t.direct}`,
      run: () => applyAnswerMode("direct", `${t.updated}: ${t.answerMode} · ${t.direct}`),
    },
    {
      id: "detail-focused",
      command: commandLabel("detail-focused"),
      title: `${t.contextDetail}: ${t.detailFocused}`,
      description: `${t.setContextDetail}: ${t.detailFocused}`,
      run: () => applyContextDetail("focused", `${t.updated}: ${t.contextDetail} · ${t.detailFocused}`),
    },
    {
      id: "detail-balanced",
      command: commandLabel("detail-balanced"),
      title: `${t.contextDetail}: ${t.detailBalanced}`,
      description: `${t.setContextDetail}: ${t.detailBalanced}`,
      run: () => applyContextDetail("balanced", `${t.updated}: ${t.contextDetail} · ${t.detailBalanced}`),
    },
    {
      id: "detail-full",
      command: commandLabel("detail-full"),
      title: `${t.contextDetail}: ${t.detailFull}`,
      description: `${t.setContextDetail}: ${t.detailFull}`,
      run: () => applyContextDetail("full", `${t.updated}: ${t.contextDetail} · ${t.detailFull}`),
    },
    {
      id: "attach-all",
      command: commandLabel("attach-all"),
      title: `${t.attachments}: ${t.allContext}`,
      description: `${t.setAttachments}: ${t.allContext}`,
      run: () => applyAttachmentPreset(true, `${t.updated}: ${t.attachments} · ${t.allContext}`),
    },
    {
      id: "attach-none",
      command: commandLabel("attach-none"),
      title: `${t.attachments}: ${t.noContext}`,
      description: `${t.setAttachments}: ${t.noContext}`,
      run: () => applyAttachmentPreset(false, `${t.updated}: ${t.attachments} · ${t.noContext}`),
    },
    {
      id: "file-on",
      command: commandLabel("file-on"),
      title: `${t.file}: ${t.on}`,
      description: `${t.setAttachments}: ${t.file} ${t.on}`,
      run: () => applySingleAttachment("current_file", true, `${t.updated}: ${t.file} · ${t.on}`),
    },
    {
      id: "file-off",
      command: commandLabel("file-off"),
      title: `${t.file}: ${t.off}`,
      description: `${t.setAttachments}: ${t.file} ${t.off}`,
      run: () => applySingleAttachment("current_file", false, `${t.updated}: ${t.file} · ${t.off}`),
    },
    {
      id: "selection-on",
      command: commandLabel("selection-on"),
      title: `${t.selection}: ${t.on}`,
      description: `${t.setAttachments}: ${t.selection} ${t.on}`,
      run: () => applySingleAttachment("selection", true, `${t.updated}: ${t.selection} · ${t.on}`),
    },
    {
      id: "selection-off",
      command: commandLabel("selection-off"),
      title: `${t.selection}: ${t.off}`,
      description: `${t.setAttachments}: ${t.selection} ${t.off}`,
      run: () => applySingleAttachment("selection", false, `${t.updated}: ${t.selection} · ${t.off}`),
    },
    {
      id: "diagnostics-on",
      command: commandLabel("diagnostics-on"),
      title: `${t.diagnostics}: ${t.on}`,
      description: `${t.setAttachments}: ${t.diagnostics} ${t.on}`,
      run: () => applySingleAttachment("diagnostics", true, `${t.updated}: ${t.diagnostics} · ${t.on}`),
    },
    {
      id: "diagnostics-off",
      command: commandLabel("diagnostics-off"),
      title: `${t.diagnostics}: ${t.off}`,
      description: `${t.setAttachments}: ${t.diagnostics} ${t.off}`,
      run: () => applySingleAttachment("diagnostics", false, `${t.updated}: ${t.diagnostics} · ${t.off}`),
    },
    {
      id: "related-on",
      command: commandLabel("related-on"),
      title: `${t.relatedFiles}: ${t.on}`,
      description: `${t.setAttachments}: ${t.relatedFiles} ${t.on}`,
      run: () => applySingleAttachment("related", true, `${t.updated}: ${t.relatedFiles} · ${t.on}`),
    },
    {
      id: "related-off",
      command: commandLabel("related-off"),
      title: `${t.relatedFiles}: ${t.off}`,
      description: `${t.setAttachments}: ${t.relatedFiles} ${t.off}`,
      run: () => applySingleAttachment("related", false, `${t.updated}: ${t.relatedFiles} · ${t.off}`),
    },
    {
      id: "follow-on",
      command: commandLabel("follow-on"),
      title: `${t.follow}: ${t.on}`,
      description: `${t.setLiveFollow}: ${t.on}`,
      run: () => applyLiveFollow(true, `${t.updated}: ${t.follow} · ${t.on}`),
    },
    {
      id: "follow-off",
      command: commandLabel("follow-off"),
      title: `${t.follow}: ${t.off}`,
      description: `${t.setLiveFollow}: ${t.off}`,
      run: () => applyLiveFollow(false, `${t.updated}: ${t.follow} · ${t.off}`),
    },
  ];
}
