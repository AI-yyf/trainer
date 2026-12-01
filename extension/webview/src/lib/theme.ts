import { workbenchTokens,type WorkbenchThemeName } from "../../../../shared/src/tokens";

/**
 * Trainer follows the host theme unless the learner explicitly chooses Light
 * or Dark.
 *
 * With no explicit choice the colour tokens resolve from the host's
 * `--vscode-*` variables. An explicit choice sets `data-theme-explicit` so the
 * base stylesheet swaps those tokens for the calibrated neutral palette, which
 * also backs the Browser Side Panel and standalone preview surfaces. This
 * module never writes colour values inline on DOM elements.
 */
const rootVariableEntries = [
  ["--radius-s", workbenchTokens.radius.s],
  ["--radius-m", workbenchTokens.radius.m],
  ["--radius-l", workbenchTokens.radius.l],
  ["--space-1", workbenchTokens.space[1]],
  ["--space-2", workbenchTokens.space[2]],
  ["--space-3", workbenchTokens.space[3]],
  ["--space-4", workbenchTokens.space[4]],
  ["--space-5", workbenchTokens.space[5]],
  ["--space-6", workbenchTokens.space[6]],
  ["--line-height-body", workbenchTokens.type.lineHeight],
] as const;

let activeFallbackTheme: WorkbenchThemeName = "dark";
let followHostTheme = true;

function setStyleProperty(
  style: CSSStyleDeclaration | Record<string, unknown> | undefined,
  name: string,
  value: string,
): void {
  if (!style) {
    return;
  }
  if (typeof (style as CSSStyleDeclaration).setProperty === "function") {
    (style as CSSStyleDeclaration).setProperty(name, value);
    return;
  }
  (style as Record<string, unknown>)[name] = value;
}

function isBrowserSidePanelHost(): boolean {
  const root = document.documentElement;
  if (root.dataset?.trainerSurface === "browser-sidepanel") {
    return true;
  }
  if (typeof window !== "undefined") {
    const win = window as Window & { __TRAINER_SURFACE__?: string };
    if (win.__TRAINER_SURFACE__ === "browser-sidepanel") {
      return true;
    }
  }
  return false;
}

function resolveHostThemeName(fallbackTheme: WorkbenchThemeName): WorkbenchThemeName {
  const root = document.documentElement;
  const body = document.body;
  const classNames = [root.getAttribute("class"), body?.getAttribute("class")]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLowerCase();
  const themeKinds = [
    root.getAttribute("data-vscode-theme-kind"),
    body?.getAttribute("data-vscode-theme-kind"),
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .toLowerCase();

  if (
    classNames.includes("vscode-high-contrast-light") ||
    classNames.includes("high-contrast-light") ||
    classNames.includes("vscode-hc-light") ||
    classNames.includes("vscode-light") ||
    themeKinds.includes("light")
  ) {
    return "light";
  }
  if (
    classNames.includes("vscode-high-contrast") ||
    classNames.includes("vscode-hc-black") ||
    classNames.includes("vscode-dark") ||
    themeKinds.includes("dark") ||
    themeKinds.includes("high-contrast")
  ) {
    return "dark";
  }
  if (isBrowserSidePanelHost() && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    const lightQuery = window.matchMedia("(prefers-color-scheme: light)");
    if (lightQuery?.matches) {
      return "light";
    }
    const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
    if (darkQuery?.matches) {
      return "dark";
    }
  }
  return fallbackTheme;
}

function syncHostTheme(): void {
  const resolvedTheme = followHostTheme
    ? resolveHostThemeName(activeFallbackTheme)
    : activeFallbackTheme;
  const root = document.documentElement;

  root.dataset.theme = resolvedTheme;
  if (followHostTheme) {
    root.removeAttribute("data-theme-explicit");
  } else {
    root.setAttribute("data-theme-explicit", "true");
  }
  // `color-scheme` aligns native scrollbars, form controls, and CSS fallbacks
  // across VS Code webviews, Browser Side Panel, and standalone preview.
  root.style.colorScheme = resolvedTheme;
}

export function applyWorkbenchTheme(themeName: WorkbenchThemeName, followHost = true): void {
  const root = document.documentElement;

  activeFallbackTheme = themeName;
  followHostTheme = followHost;
  for (const [name, value] of rootVariableEntries) {
    setStyleProperty(root.style, name, value);
  }
  syncHostTheme();
}

export function installWorkbenchHostThemeBridge(): () => void {
  const sync = () => syncHostTheme();
  const root = document.documentElement;
  const observer = new MutationObserver(sync);
  const attributes = ["class", "data-vscode-theme-kind", "data-trainer-surface"];

  observer.observe(root, { attributes: true, attributeFilter: attributes });
  if (document.body) {
    observer.observe(document.body, { attributes: true, attributeFilter: attributes });
  }

  const mediaQuery =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-color-scheme: light)")
      : undefined;
  if (mediaQuery && typeof mediaQuery.addEventListener === "function") {
    mediaQuery.addEventListener("change", sync);
  }

  sync();

  return () => {
    observer.disconnect();
    if (mediaQuery && typeof mediaQuery.removeEventListener === "function") {
      mediaQuery.removeEventListener("change", sync);
    }
  };
}
