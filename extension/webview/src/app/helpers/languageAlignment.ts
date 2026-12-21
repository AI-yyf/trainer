import type { ComposerLanguage } from "../../lib/types";
import {
  coachViewLabel,
  planViewLabel,
  resourcesViewLabel,
  settingsViewLabel,
  trainingViewLabel,
} from "../../lib/viewLabels";

export function localizeUiViewReferences(
  value: string | undefined,
  language: ComposerLanguage,
): string | undefined {
  if (!value) {
    return value;
  }

  const localized = value
    .replace(/\bCoach\b/g, coachViewLabel(language))
    .replace(/\bPlan\b/g, planViewLabel(language))
    .replace(/\bResources\b/g, resourcesViewLabel(language))
    .replace(/\bTraining\b/g, trainingViewLabel(language))
    .replace(/\bSettings\b/g, settingsViewLabel(language));

  return language === "zh-CN"
    ? localized
        .replace(/(?<=[\u4e00-\u9fff])\s+(对话|计划|资料|训练|设置)/gu, "$1")
        .replace(/(对话|计划|资料|训练|设置)\s+(?=[\u4e00-\u9fff])/gu, "$1")
    : localized;
}




function containsChineseText(value: string | undefined): boolean {
  return /[\u4e00-\u9fff]/u.test(value ?? "");
}

function containsJapaneseText(value: string | undefined): boolean {
  return /[\u3040-\u30ff]/u.test(value ?? "");
}

function containsKoreanText(value: string | undefined): boolean {
  return /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/u.test(value ?? "");
}

export function looksLikeChineseMojibake(value: string | undefined): boolean {
  return /(?:[ãäåçèéïð][\u0080-\u00BF]{1,3}){2,}/u.test(value ?? "");
}

const SHORT_ZH_TECHNICAL_ENGLISH_TOKENS = new Set([
  "api",
  "apis",
  "protocol",
  "protocols",
  "provider",
  "providers",
  "model",
  "models",
  "remote",
  "debug",
  "function",
  "functions",
  "signature",
  "hover",
  "definition",
  "call",
  "site",
  "callsite",
  "workspace",
  "workspaces",
  "file",
  "files",
  "path",
  "paths",
  "coach",
  "plan",
  "training",
  "resources",
  "settings",
  "flash",
  "practice",
  "scenario",
  "pack",
  "verify",
  "return",
  "learn",
  "try",
  "reflect",
  "ide",
  "vscode",
  "ssh",
  "tunnel",
  "tunnels",
  "wsl",
  "json",
  "http",
  "https",
  "python",
  "typescript",
  "javascript",
  "node",
  "terminal",
  "breakpoint",
  "trace",
  "prompt",
  "truth",
  "thread",
  "mini",
  "minimax",
  "openai",
  "anthropic",
  "gemini",
  "kimi",
]);

function tokenizeAsciiWords(value: string): string[] {
  return value.toLowerCase().match(/[a-z]+(?:[/-][a-z0-9]+)*/g) ?? [];
}

function isShortTechnicalEnglishText(value: string): boolean {
  const normalized = value.trim();
  if (!normalized || normalized.length > 48) {
    return false;
  }
  if (containsChineseText(normalized) || looksLikeChineseMojibake(normalized)) {
    return false;
  }
  if (/^[A-Za-z0-9_.:/\\#@()[\]-]+$/.test(normalized)) {
    return true;
  }
  if (/[.!?][)"'\]]*$/.test(normalized)) {
    return false;
  }
  const words = tokenizeAsciiWords(normalized);
  if (words.length === 0 || words.length > 6) {
    return false;
  }
  return words.every((word) => SHORT_ZH_TECHNICAL_ENGLISH_TOKENS.has(word) || /\d/.test(word));
}

function hasExcessiveEnglishProseForChinese(value: string): boolean {
  // Code identifiers are part of the exercise, not foreign-language prose.
  // Rejecting any unknown English token hid real Chinese questions containing
  // names such as `pair[0].append(4)`.
  const prose = value.replace(/```[\s\S]*?```|`[^`]*`/g, "");
  const words = tokenizeAsciiWords(prose);
  if (words.length === 0) {
    return false;
  }
  const unfamiliar = words.filter(
    (word) => !SHORT_ZH_TECHNICAL_ENGLISH_TOKENS.has(word) && !/\d/.test(word),
  );
  const chineseLength = (prose.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return unfamiliar.length >= 8 && unfamiliar.join("").length > chineseLength * 2;
}

export function isLanguageAlignedUiText(language: ComposerLanguage, value: string | undefined): boolean {
  const normalized = value?.trim();
  if (!normalized) {
    return false;
  }
  if (looksLikeChineseMojibake(normalized)) {
    return false;
  }
  if (language === "zh-CN") {
    return (
      (!containsJapaneseText(normalized) &&
        !containsKoreanText(normalized) &&
        containsChineseText(normalized) &&
        !hasExcessiveEnglishProseForChinese(normalized)) ||
      isShortTechnicalEnglishText(normalized)
    );
  }
  if (language === "ja-JP") {
    return containsJapaneseText(normalized) || isShortTechnicalEnglishText(normalized);
  }
  if (language === "ko-KR") {
    return containsKoreanText(normalized) || isShortTechnicalEnglishText(normalized);
  }
  return (
    !containsChineseText(normalized) &&
    !containsJapaneseText(normalized) &&
    !containsKoreanText(normalized)
  );
}
