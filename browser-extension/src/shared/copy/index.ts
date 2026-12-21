import type { CopyDictionary, LocaleCode } from "../../types/capture";
import { COPY_DE, COPY_JA } from "./deJa";
import { COPY_EN, COPY_ZH } from "./enZh";
import { COPY_ES, COPY_FR } from "./esFr";
import { COPY_KO, COPY_PT } from "./koPt";

export const COPY: Record<LocaleCode, CopyDictionary> = {
  zh: COPY_ZH,
  en: COPY_EN,
  es: COPY_ES,
  fr: COPY_FR,
  de: COPY_DE,
  ja: COPY_JA,
  ko: COPY_KO,
  pt: COPY_PT,
};

const LOCALE_TAGS: Record<LocaleCode, string> = {
  zh: "zh-CN",
  en: "en",
  es: "es-ES",
  fr: "fr-FR",
  de: "de-DE",
  ja: "ja-JP",
  ko: "ko-KR",
  pt: "pt-BR",
};

const LOCALE_PREFIXES: LocaleCode[] = ["zh", "en", "es", "fr", "de", "ja", "ko", "pt"];

export function resolveLocale(language?: string): LocaleCode {
  const value = String(language || "").trim().toLowerCase();
  if (!value) {
    return "en";
  }
  for (const prefix of LOCALE_PREFIXES) {
    if (value === prefix || value.indexOf(`${prefix}-`) === 0 || value.indexOf(`${prefix}_`) === 0) {
      return prefix;
    }
  }
  return "en";
}

export function resolveLanguageTag(language?: string): string {
  return LOCALE_TAGS[resolveLocale(language)] || LOCALE_TAGS.en;
}

export function copyFor(language?: string): CopyDictionary {
  const locale = resolveLocale(language);
  if (locale === "en") {
    return Object.assign({}, COPY.en);
  }
  return Object.assign({}, COPY.en, COPY[locale]);
}

export function formatCopy(template: string, values?: Record<string, unknown>): string {
  if (typeof template !== "string") {
    return "";
  }
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    if (
      values &&
      Object.prototype.hasOwnProperty.call(values, key) &&
      values[key] !== null &&
      values[key] !== undefined
    ) {
      return String(values[key]);
    }
    return match;
  });
}

export function extensionVersion(): string {
  try {
    if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getManifest === "function") {
      const manifest = chrome.runtime.getManifest();
      return String((manifest && manifest.version) || "").trim();
    }
  } catch {
    /* unavailable outside extension context */
  }
  return "";
}

export function browserLocale(): string {
  try {
    if (typeof chrome !== "undefined" && chrome.i18n && typeof chrome.i18n.getUILanguage === "function") {
      const value = chrome.i18n.getUILanguage();
      if (value) {
        return value;
      }
    }
  } catch {
    /* fall through to navigator */
  }
  try {
    if (typeof navigator !== "undefined" && navigator.language) {
      return navigator.language;
    }
  } catch {
    /* fall through to English */
  }
  return "en";
}

export function activeCopy(): CopyDictionary {
  return copyFor(browserLocale());
}
