import { useEffect,useMemo,useState } from "react";
import type { HighlighterCore, LanguageRegistration, ThemeRegistrationAny } from "shiki/core";

/**
 * Shiki is loaded via `shiki/core` + `shiki/engine/javascript` with a curated
 * lazy map of common study/coding grammars and the two workbench themes only.
 *
 * Importing the full `"shiki"` barrel causes Vite to emit 300+ obscure grammars
 * (e.g. emacs-lisp 771 KB, wasm 607 KB, cobol, abap) and 60+ unused themes into
 * both `extension/webview/dist` and `extension/browser-capture/sidepanel`.
 * Keeping explicit lazy loaders trims >10 MB and ~300 chunk files while still
 * highlighting every core language without WebAssembly (CSP-safe in VS Code).
 */
type ThemeName = "github-dark-default" | "github-light-default";
type LangModule = { default: LanguageRegistration | LanguageRegistration[] };
type ThemeModule = { default: ThemeRegistrationAny };

const SHIKI_THEME_LOADERS: Record<ThemeName, () => Promise<ThemeModule>> = {
  "github-dark-default": () => import("shiki/themes/github-dark-default.mjs"),
  "github-light-default": () => import("shiki/themes/github-light-default.mjs"),
};

const SHIKI_LANG_LOADERS: Record<string, () => Promise<LangModule>> = {
  bash: () => import("shiki/langs/bash.mjs"),
  c: () => import("shiki/langs/c.mjs"),
  cpp: () => import("shiki/langs/cpp.mjs"),
  csharp: () => import("shiki/langs/csharp.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  docker: () => import("shiki/langs/docker.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  kotlin: () => import("shiki/langs/kotlin.mjs"),
  latex: () => import("shiki/langs/latex.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  swift: () => import("shiki/langs/swift.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
};

let coreHighlighterPromise: Promise<HighlighterCore> | undefined;
const loadedThemes = new Set<ThemeName>();
const loadedLanguages = new Set<string>();

async function getHighlighter(themeName: ThemeName): Promise<HighlighterCore> {
  if (!coreHighlighterPromise) {
    coreHighlighterPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, themeMod] = await Promise.all([
        import("shiki/core"),
        import("shiki/engine/javascript"),
        SHIKI_THEME_LOADERS[themeName](),
      ]);
      loadedThemes.add(themeName);
      return createHighlighterCore({
        themes: [themeMod.default],
        langs: [],
        engine: createJavaScriptRegexEngine(),
      });
    })().catch((error) => {
      coreHighlighterPromise = undefined;
      loadedThemes.clear();
      loadedLanguages.clear();
      throw error;
    });
  }
  const highlighter = await coreHighlighterPromise;
  if (!loadedThemes.has(themeName)) {
    const themeMod = await SHIKI_THEME_LOADERS[themeName]();
    await highlighter.loadTheme(themeMod.default);
    loadedThemes.add(themeName);
  }
  return highlighter;
}

const SHIKI_THEME_BY_THEME: Record<string, ThemeName> = {
  dark: "github-dark-default",
  light: "github-light-default",
  system: "github-dark-default",
};

const shikiHtmlCache = new Map<string, string>();
// Streaming re-highlights every intermediate prefix of a growing code block;
// without a cap the cache grows once per delta. Evict the oldest entries.
const SHIKI_HTML_CACHE_LIMIT = 240;

function getWorkbenchThemeName(): ThemeName {
  if (typeof document === "undefined") {
    return "github-dark-default";
  }
  const theme = document.documentElement.dataset.theme ?? "dark";
  return SHIKI_THEME_BY_THEME[theme] ?? "github-dark-default";
}

function normalizeLanguage(languageId: string): string {
  const normalized = languageId.trim().toLowerCase();
  if (!normalized) {
    return "text";
  }
  const aliases: Record<string, string> = {
    js: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    ts: "typescript",
    mts: "typescript",
    cts: "typescript",
    py: "python",
    rs: "rust",
    "c++": "cpp",
    cc: "cpp",
    cxx: "cpp",
    hpp: "cpp",
    h: "c",
    cs: "csharp",
    "c#": "csharp",
    kt: "kotlin",
    md: "markdown",
    yml: "yaml",
    sh: "bash",
    shell: "bash",
    zsh: "bash",
    dockerfile: "docker",
    tex: "latex",
    jsonc: "json",
  };
  return aliases[normalized] ?? normalized;
}

async function highlightCode(code: string, languageId: string, themeName: ThemeName): Promise<string> {
  const loader = SHIKI_LANG_LOADERS[languageId];
  if (!loader) {
    throw new Error(`Unsupported Shiki language: ${languageId}`);
  }
  const key = `${themeName}::${languageId}::${code}`;
  const cached = shikiHtmlCache.get(key);
  if (cached) {
    return cached;
  }

  const highlighter = await getHighlighter(themeName);
  if (!loadedLanguages.has(languageId)) {
    const langMod = await loader();
    await highlighter.loadLanguage(langMod.default);
    loadedLanguages.add(languageId);
  }
  const html = highlighter.codeToHtml(code, {
    lang: languageId,
    theme: themeName,
  });
  shikiHtmlCache.set(key, html);
  while (shikiHtmlCache.size > SHIKI_HTML_CACHE_LIMIT) {
    const oldest = shikiHtmlCache.keys().next();
    if (oldest.done) {
      break;
    }
    shikiHtmlCache.delete(oldest.value);
  }
  return html;
}

interface ShikiCodeBlockProps {
  code: string;
  languageId?: string;
  /** Live tail of a streaming reply: skip re-highlighting long growing code. */
  streaming?: boolean;
}

// Async Shiki highlighting of a code block that grows every frame is quadratic
// over the stream; long live code renders plain and highlights once it closes.
const STREAMING_HIGHLIGHT_LIMIT = 1200;

export function ShikiCodeBlock({ code, languageId = "text", streaming = false }: ShikiCodeBlockProps) {
  const [html, setHtml] = useState<string>();
  const [themeName, setThemeName] = useState<ThemeName>(() => getWorkbenchThemeName());

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setThemeName(getWorkbenchThemeName());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "data-vscode-theme-kind"],
    });
    return () => observer.disconnect();
  }, []);
  const normalizedLanguageId = useMemo(() => normalizeLanguage(languageId), [languageId]);

  const codeKey = useMemo(
    () => `${themeName}::${normalizedLanguageId}::${code}`,
    [code, normalizedLanguageId, themeName],
  );

  useEffect(() => {
    if (streaming && code.length > STREAMING_HIGHLIGHT_LIMIT) {
      setHtml(undefined);
      return;
    }
    let cancelled = false;

    const cached = shikiHtmlCache.get(codeKey);
    if (cached) {
      setHtml(cached);
      return () => {
        cancelled = true;
      };
    }

    void highlightCode(code, normalizedLanguageId, themeName)
      .then((nextHtml) => {
        if (!cancelled) {
          setHtml(nextHtml);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHtml(undefined);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, codeKey, normalizedLanguageId, streaming, themeName]);

  if (!html) {
    return (
      <pre className="message-markdown__code-block">
        <code>{code}</code>
      </pre>
    );
  }

  const renderedHtml = html.replace(
    /^<pre class="([^"]+)"/,
    (_match, classList: string) => {
      const nextClassList = [
        "message-markdown__code-block",
        "message-markdown__code-block--shiki",
        ...classList.split(/\s+/),
      ]
        .filter(Boolean)
        .join(" ");
      return `<pre class="${nextClassList}"`;
    },
  );

  // Trusted local output: Shiki escapes the code and owns the markup. Running
  // the model-HTML sanitizer here strips every inline token color, which is
  // why the thread previously showed plain code blocks.
  return <div dangerouslySetInnerHTML={{ __html: renderedHtml }} />;
}
