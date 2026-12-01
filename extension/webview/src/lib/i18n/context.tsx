import { createContext, useCallback, useContext, useLayoutEffect, useMemo } from "react";
import type { ComposerLanguage } from "../types";
import { resolveCopy, type CopyKey } from "./copy";

export type TextDirection = "ltr" | "rtl";

const RTL_LANGUAGE_CODES = new Set([
  "ar",
  "arc",
  "ckb",
  "dv",
  "fa",
  "he",
  "ku",
  "ps",
  "sd",
  "ug",
  "ur",
  "yi",
]);

/**
 * Keeps direction independent from the currently translated language list.
 * Unknown locale tags deliberately remain LTR until their language is known.
 */
export function resolveTextDirection(language: string | null | undefined): TextDirection {
  const normalized = language?.trim().toLowerCase().replace(/_/g, "-");
  const primary = normalized ? normalized.split("-", 1)[0] || undefined : undefined;
  return primary && RTL_LANGUAGE_CODES.has(primary) ? "rtl" : "ltr";
}

export function isRtlLanguage(language: string | null | undefined): boolean {
  return resolveTextDirection(language) === "rtl";
}

interface I18nContextValue {
  language: ComposerLanguage;
  direction: TextDirection;
}

const I18nContext = createContext<I18nContextValue | undefined>(undefined);

function useI18nContext(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18nContext must be used within I18nProvider");
  }
  return ctx;
}

export function useTranslation() {
  const { language, direction } = useI18nContext();

  const t = useCallback(
    (key: string) => {
      const value = resolveCopy(language)[key as CopyKey];
      return value && value.trim() ? value : String(key);
    },
    [language],
  );

  return { t, language, direction };
}

export function I18nProvider({
  language,
  direction: directionOverride,
  children,
}: {
  language: ComposerLanguage;
  direction?: TextDirection;
  children: React.ReactNode;
}) {
  const direction = directionOverride ?? resolveTextDirection(language);
  const value = useMemo(() => ({ language, direction }), [language, direction]);

  useLayoutEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    document.documentElement.setAttribute("lang", language);
    document.documentElement.setAttribute("dir", direction);
    document.body?.setAttribute("dir", direction);
  }, [direction, language]);

  return (
    <I18nContext.Provider value={value}>
      {children}
    </I18nContext.Provider>
  );
}
