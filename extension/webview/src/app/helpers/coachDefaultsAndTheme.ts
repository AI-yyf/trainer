import type { TrainerSkillSection } from "../../../../../shared/src/skillCatalog";
import { appUiCopy } from "../../lib/i18n/appUiCopy";
import type { Copy } from "../../lib/i18n/copy";
import type {
  ActiveWorkbenchView,
  CoachAnswerMode,
  ComposerLanguage,
  TeachingStyle,
  ThemePreference,
} from "../../lib/types";

export function skillSectionTargetView(section: TrainerSkillSection): ActiveWorkbenchView {
  switch (section) {
    case "Coach":
      return "coach";
    case "Plan":
      return "plan";
    case "Training":
      return "training";
    case "Resources":
      return "resources";
    case "Workspace":
      return "coach";
    case "Provider":
      return "settings";
  }
}

export function resolveTheme(themePreference: ThemePreference): "light" | "dark" {
  if (themePreference === "light" || themePreference === "dark") {
    return themePreference;
  }

  if (document.body.classList.contains("vscode-light")) {
    return "light";
  }

  return "dark";
}

export function basename(value: string): string {
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] || value;
}

export function effectiveConnectionState(
  connectionState: "starting" | "connected" | "offline",
): "starting" | "connected" | "offline" {
  return connectionState;
}

/** §六: the single blocking surface allowed to own the coach pane. */
type CoachBlockingSurface =
  | "workspace-admission"
  | "provider-setup"
  | "provider-notice"
  | "recovering";

/**
 * §六 coach status arbitration. Explicit precedence so at most one blocking
 * surface is visible at a time:
 * workspace admission > neutral setup takeover > provider send-blocked notice
 * > stream recovery > none.
 */
export function resolveCoachBlockingSurface(input: {
  coachViewActive: boolean;
  workspaceSessionBlocked: boolean;
  neutralSetupTakeover: boolean;
  providerSendBlocked: boolean;
  streamRecovering: boolean;
}): CoachBlockingSurface | null {
  if (!input.coachViewActive) {
    return null;
  }
  if (input.neutralSetupTakeover) {
    return "provider-setup";
  }
  if (input.providerSendBlocked) {
    return "provider-notice";
  }
  if (input.streamRecovering) {
    return "recovering";
  }
  return null;
}

export function contextDetailLabel(value: "focused" | "balanced" | "full", t: Copy): string {
  if (value === "focused") {
    return t.detailFocused;
  }
  if (value === "full") {
    return t.detailFull;
  }
  return t.detailBalanced;
}

export function answerModeLabel(value: CoachAnswerMode, t: Copy): string {
  if (value === "auto") {
    return t.auto;
  }
  if (value === "coach-first") {
    return t.coachFirst;
  }
  if (value === "direct") {
    return t.direct;
  }
  return t.balanced;
}

export function teachingStyleLabel(value: TeachingStyle, t: Copy): string {
  if (value === "auto") {
    return t.auto;
  }
  if (value === "concept-first") {
    return t.teachingConceptFirst;
  }
  if (value === "hands-on") {
    return t.teachingHandsOn;
  }
  if (value === "challenging") {
    return t.teachingChallenging;
  }
  return t.teachingGuided;
}

function coachDefaultsNoteIntro(
  language: ComposerLanguage,
  saveState: "saved" | "unsaved" | "empty",
): string {
  switch (language) {
    case "zh-CN":
      return saveState === "saved"
        ? "\u8FD9\u4E9B\u9ED8\u8BA4\u503C\u4F1A\u7528\u4E8E\u4E0B\u4E00\u8F6E\u6559\u7EC3\u3002"
        : saveState === "unsaved"
          ? "\u8349\u7A3F\u8FD8\u4E0D\u4F1A\u751F\u6548\u3002"
          : "\u8FD8\u6CA1\u6709\u5199\u5165\u5F53\u524D\u5DE5\u4F5C\u533A\u3002";
    case "es-ES":
      return saveState === "saved"
        ? "Estos valores se aplican al siguiente turno del coach."
        : saveState === "unsaved"
          ? "Los cambios del borrador no se aplican hasta guardar."
          : "Todav\u00EDa no se ha escrito nada en este workspace.";
    case "fr-FR":
      return saveState === "saved"
        ? "Ces valeurs s'appliquent au prochain tour du coach."
        : saveState === "unsaved"
          ? "Le brouillon ne s'applique pas avant l'enregistrement."
          : "Rien n'est encore enregistr\u00E9 dans cet espace de travail.";
    case "de-DE":
      return saveState === "saved"
        ? "Diese Vorgaben gelten ab der n\u00E4chsten Coach-Nachricht."
        : saveState === "unsaved"
          ? "Entwurfs\u00E4nderungen gelten erst nach dem Speichern."
          : "In diesen Workspace wurde noch nichts geschrieben.";
    case "ja-JP":
      return saveState === "saved"
        ? "\u3053\u306E\u65E2\u5B9A\u5024\u306F\u6B21\u306E coach turn \u304B\u3089\u4F7F\u308F\u308C\u307E\u3059\u3002"
        : saveState === "unsaved"
          ? "Draft \u306E\u5909\u66F4\u306F\u4FDD\u5B58\u3059\u308B\u307E\u3067\u53CD\u6620\u3055\u308C\u307E\u305B\u3093\u3002"
          : "\u3053\u306E workspace \u306B\u306F\u307E\u3060\u4FDD\u5B58\u3055\u308C\u3066\u3044\u307E\u305B\u3093\u3002";
    case "ko-KR":
      return saveState === "saved"
        ? "\uC774 \uAE30\uBCF8\uAC12\uC740 \uB2E4\uC74C coach turn\uBD80\uD130 \uC801\uC6A9\uB429\uB2C8\uB2E4."
        : saveState === "unsaved"
          ? "Draft \uBCC0\uACBD\uC740 \uC800\uC7A5 \uC804\uAE4C\uC9C0 \uC801\uC6A9\uB418\uC9C0 \uC54A\uC2B5\uB2C8\uB2E4."
          : "\uC774 workspace\uC5D0\uB294 \uC544\uC9C1 \uC800\uC7A5\uB41C \uB0B4\uC6A9\uC774 \uC5C6\uC2B5\uB2C8\uB2E4.";
    case "pt-BR":
      return saveState === "saved"
        ? "Esses padr\u00F5es valem no pr\u00F3ximo turno do coach."
        : saveState === "unsaved"
          ? "As mudan\u00E7as do rascunho s\u00F3 valem depois de salvar."
          : "Ainda nada foi salvo neste workspace.";
    default:
      return saveState === "saved"
        ? "These defaults apply to the next coach turn."
        : saveState === "unsaved"
          ? "Draft changes stay local until save."
          : "Nothing has been written to this workspace yet.";
  }
}

function autoAnswerModeNote(language: ComposerLanguage, t: Copy): string {
  const balanced = answerModeLabel("balanced", t);
  const direct = answerModeLabel("direct", t);
  switch (language) {
    case "zh-CN":
      return `反馈 Auto 会按场景和学科调整：remote / debug / function guidance 更偏 ${balanced}，数学、语言和书本材料会先稳住结构，明显卡住时更偏 ${direct}。`;
    case "es-ES":
      return `El modo Auto de respuesta se ajusta por escena y materia: remote, debug y function guidance se inclinan por ${balanced}; matem\u00E1ticas, idiomas y libros se mantienen m\u00E1s estructurados; si te bloqueas de verdad, se acerca a ${direct}.`;
    case "fr-FR":
      return `Le mode de r\u00E9ponse Auto s'ajuste selon la sc\u00E8ne et la mati\u00E8re : remote, debug et function guidance penchent vers ${balanced} ; maths, langues et livres restent plus structur\u00E9s ; en blocage clair, il penche vers ${direct}.`;
    case "de-DE":
      return `Der Auto-Antwortmodus passt sich nach Szene und Fach an: remote, debug und function guidance gehen eher zu ${balanced}; Mathe, Sprache und B\u00FCcher bleiben strukturierter; bei klarer Blockade eher zu ${direct}.`;
    case "ja-JP":
      return `Auto の response style は scene と subject ごとに調整されます。remote / debug / function guidance では ${balanced} 寄りになり、数学・言語・書籍では構造を先に保ち、明確に詰まったときは ${direct} 寄りになります。`;
    case "ko-KR":
      return `Auto response style\uB294 scene\uACFC subject\uC5D0 \uB530\uB77C \uC870\uC815\uB429\uB2C8\uB2E4. remote / debug / function guidance\uC5D0\uC11C\uB294 ${balanced} \uCABD, \uC218\uD559\u30FB\uC5B8\uC5B4\u30FB\uCC45 \uC8FC\uC81C\uB294 \uAD6C\uC870\uB97C \uBA3C\uC800 \uC7A1\uACE0, \uBA85\uD655\uD788 \uB9C9\uD790 \uB54C\uB294 ${direct} \uCABD\uC73C\uB85C \uAE30\uC6B8\uC5B4\uC9D1\uB2C8\uB2E4.`;
    case "pt-BR":
      return `O modo Auto de resposta se ajusta por cena e assunto: remote, debug e function guidance tendem a ${balanced}; matem\u00E1tica, idiomas e livros ficam mais estruturados; quando voc\u00EA trava de verdade, ele pende para ${direct}.`;
    default:
      return `Auto answer mode adapts by scene and subject: remote, debug, and function guidance lean ${balanced}; math, language, and book-based turns stay more structured; clearly blocked turns lean ${direct}.`;
  }
}

function autoTeachingStyleNote(language: ComposerLanguage, t: Copy): string {
  const handsOn = teachingStyleLabel("hands-on", t);
  const conceptFirst = teachingStyleLabel("concept-first", t);
  const challenging = teachingStyleLabel("challenging", t);
  switch (language) {
    case "zh-CN":
      return `教学 Auto 也会按场景和学科调整：remote / debug 更偏 ${handsOn}，function guidance 更偏 ${conceptFirst}，数学、语言和书本材料会先讲结构再练，卡住时回到 ${handsOn}；你想先自己试时也会切到 ${challenging}。`;
    case "es-ES":
      return `El estilo Auto de ense\u00F1anza tambi\u00E9n se ajusta por escena y materia: remote y debug se inclinan por ${handsOn}, function guidance por ${conceptFirst}, y matem\u00E1ticas, idiomas y libros explican primero la estructura antes de practicar. Si te bloqueas vuelve a ${handsOn}; si quieres probar primero, cambia a ${challenging}.`;
    case "fr-FR":
      return `Le style Auto d'enseignement s'ajuste aussi selon la sc\u00E8ne et la mati\u00E8re : remote et debug penchent vers ${handsOn}, function guidance vers ${conceptFirst}, et maths, langues et livres posent d'abord la structure avant la pratique. En blocage, retour \u00E0 ${handsOn} ; si tu veux essayer d'abord, passage possible vers ${challenging}.`;
    case "de-DE":
      return `Der Auto-Lehrstil passt sich ebenfalls nach Szene und Fach an: remote und debug gehen eher zu ${handsOn}, function guidance eher zu ${conceptFirst}, und Mathe, Sprache sowie B\u00FCcher kl\u00E4ren erst die Struktur vor der \u00Dcbung. Bei Blockade zur\u00FCck zu ${handsOn}; wenn du erst selbst probieren willst, auch ${challenging}.`;
    case "ja-JP":
      return `Auto の teaching style も scene と subject ごとに調整されます。remote / debug では ${handsOn} 寄り、function guidance では ${conceptFirst} 寄り、数学・言語・書籍では構造を先に整えてから練習に入ります。詰まった turn では ${handsOn} に戻り、先に自分で試したいときは ${challenging} にも切り替わります。`;
    case "ko-KR":
      return `Auto teaching style\uB3C4 scene\uACFC subject\uC5D0 \uB530\uB77C \uC870\uC815\uB429\uB2C8\uB2E4. remote / debug\uB294 ${handsOn}, function guidance\uB294 ${conceptFirst} \uCABD\uC73C\uB85C \uAE30\uC6B8\uACE0, \uC218\uD559\u30FB\uC5B8\uC5B4\u30FB\uCC45 \uC8FC\uC81C\uB294 \uAD6C\uC870\uB97C \uBA3C\uC800 \uC7A1\uACE0 \uC5F0\uC2B5\uD569\uB2C8\uB2E4. \uB9C9\uD788\uBA74 ${handsOn}\uC73C\uB85C \uB3CC\uC544\uAC00\uACE0, \uBA3C\uC800 \uD574\uBCF4\uACE0 \uC2F6\uC73C\uBA74 ${challenging}\uB85C \uBC14\uB014 \uC218\uB3C4 \uC788\uC2B5\uB2C8\uB2E4.`;
    case "pt-BR":
      return `O estilo Auto de ensino tamb\u00E9m se ajusta por cena e assunto: remote e debug tendem a ${handsOn}, function guidance a ${conceptFirst}, e matem\u00E1tica, idiomas e livros explicam primeiro a estrutura antes da pr\u00E1tica. Se travar, volta para ${handsOn}; se quiser tentar primeiro, pode mudar para ${challenging}.`;
    default:
      return `Auto teaching style also adapts by scene and subject: remote and debug lean ${handsOn}, function guidance leans ${conceptFirst}, and math, language, and book-based study explain structure before practice. Blocked turns return to ${handsOn}; try-first turns can switch to ${challenging}.`;
  }
}

export function coachDefaultsStatusNote(input: {
  language: ComposerLanguage;
  saveState: "saved" | "unsaved" | "empty";
  answerMode: CoachAnswerMode;
  teachingStyle: TeachingStyle;
  t: Copy;
}): string {
  const details: string[] = [];
  if (input.answerMode === "auto") {
    details.push(autoAnswerModeNote(input.language, input.t));
  }
  if (input.teachingStyle === "auto") {
    details.push(autoTeachingStyleNote(input.language, input.t));
  }
  const intro = coachDefaultsNoteIntro(input.language, input.saveState);
  return details.length > 0 ? [intro, ...details].join(" ") : intro;
}

export function formatToggleValue(enabled: boolean, t: Copy): string {
  return enabled ? t.on : t.off;
}

export function formatContextBundleValue(
  config: {
    followCurrentFile: boolean;
    contextDetail: "focused" | "balanced" | "full";
    includeCurrentFile: boolean;
    includeSelection: boolean;
    includeDiagnostics: boolean;
    includeRelatedFiles: boolean;
  },
  t: Copy,
): string {
  const enabledAttachments = [
    config.includeCurrentFile ? t.file : null,
    config.includeSelection ? t.selection : null,
    config.includeDiagnostics ? t.diagnostics : null,
    config.includeRelatedFiles ? t.relatedFiles : null,
  ].filter(Boolean) as string[];
  const attachmentLabel = enabledAttachments.length > 0 ? enabledAttachments.join(" / ") : t.off;
  return [
    `${t.follow} ${formatToggleValue(config.followCurrentFile, t)}`,
    `${t.contextDetail} ${contextDetailLabel(config.contextDetail, t)}`,
    attachmentLabel,
  ].join(" · ");
}

/**
 * Endonym display for the reply language: a language's own name stays native
 * in every UI language. The zh-CN entry keeps the shipped "中文" wording.
 */
export const LANGUAGE_ENDONYMS: Record<ComposerLanguage, string> = {
  "zh-CN": "中文",
  "en-US": "English",
  "es-ES": "Español",
  "fr-FR": "Français",
  "de-DE": "Deutsch",
  "ja-JP": "日本語",
  "ko-KR": "한국어",
  "pt-BR": "Português",
};

export function formatCoachDefaultsValue(
  config: {
    language: ComposerLanguage;
    answerMode: CoachAnswerMode;
    teachingStyle: TeachingStyle;
    memoryScope: "project" | "personal" | "session";
    workingSetMode: "focused" | "balanced" | "broad";
    reviewCadence: "light" | "steady" | "active";
    reviewReminderMode: "due" | "ahead" | "digest";
  },
  t: Copy,
): string {
  // Endonym display: a language's own name stays native in every UI language.
  const languageLabel = LANGUAGE_ENDONYMS[config.language] ?? LANGUAGE_ENDONYMS["en-US"];
  const summaryLanguage = config.language;
  const memoryScopeMap = {
    project: appUiCopy(summaryLanguage, "当前项目"),
    personal: appUiCopy(summaryLanguage, "个人通用"),
    session: appUiCopy(summaryLanguage, "仅本次会话"),
  } as const;
  const workingSetMap = {
    focused: appUiCopy(summaryLanguage, "只跟当前任务"),
    balanced: appUiCopy(summaryLanguage, "兼顾邻近文件"),
    broad: appUiCopy(summaryLanguage, "允许更宽引用"),
  } as const;
  const reviewCadenceMap = {
    light: appUiCopy(summaryLanguage, "轻量"),
    steady: appUiCopy(summaryLanguage, "标准"),
    active: appUiCopy(summaryLanguage, "紧凑"),
  } as const;
  const reviewReminderMap = {
    due: appUiCopy(summaryLanguage, "到期"),
    ahead: appUiCopy(summaryLanguage, "提前"),
    digest: appUiCopy(summaryLanguage, "合并"),
  } as const;

  return [
    languageLabel,
    answerModeLabel(config.answerMode, t),
    teachingStyleLabel(config.teachingStyle, t),
    memoryScopeMap[config.memoryScope],
    workingSetMap[config.workingSetMode],
    reviewCadenceMap[config.reviewCadence],
    reviewReminderMap[config.reviewReminderMode],
  ].join(" · ");
}
