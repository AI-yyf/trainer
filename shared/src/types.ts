/**
 * Central type definitions shared between extension host, webview, and sidecar.
 * This file should be kept minimal and contain only truly universal types.
 */

// =============================================================================
// Language / i18n
// =============================================================================

export type ComposerLanguage =
  | "zh-CN"
  | "en-US"
  | "es-ES"
  | "fr-FR"
  | "de-DE"
  | "ja-JP"
  | "ko-KR"
  | "pt-BR";

export const SUPPORTED_LANGUAGES: ComposerLanguage[] = [
  "zh-CN",
  "en-US",
  "es-ES",
  "fr-FR",
  "de-DE",
  "ja-JP",
  "ko-KR",
  "pt-BR",
];

export function isComposerLanguage(value: unknown): value is ComposerLanguage {
  return typeof value === "string" && SUPPORTED_LANGUAGES.includes(value as ComposerLanguage);
}

export const LANGUAGE_LABELS: Record<ComposerLanguage, string> = {
  "zh-CN": "简体中文",
  "en-US": "English",
  "es-ES": "Español",
  "fr-FR": "Français",
  "de-DE": "Deutsch",
  "ja-JP": "日本語",
  "ko-KR": "한국어",
  "pt-BR": "Português",
};

export const workbenchTokens = {
  radius: {
    s: "4px",
    m: "6px",
    l: "8px",
  },
  space: {
    1: "4px",
    2: "8px",
    3: "12px",
    4: "16px",
    5: "24px",
    6: "32px",
  },
  type: {
    ui: "var(--vscode-font-family, 'Segoe UI Variable Text', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif), 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC'",
    body: "var(--vscode-font-family, 'Segoe UI Variable Text', 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif), 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Microsoft YaHei', 'Noto Sans CJK SC'",
    mono: "var(--vscode-editor-font-family, 'Cascadia Code', Consolas, monospace), 'Noto Sans Mono CJK SC'",
    sizeSm: "13px",
    sizeMd: "13px",
    sizeLg: "13px",
    lineHeight: "1.5",
  },
} as const;
export type WorkbenchThemeName = "light" | "dark";
