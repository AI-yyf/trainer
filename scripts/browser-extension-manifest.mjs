import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

/**
 * Single source of truth for Trainer Capture browser extension shipping roots,
 * excluded junk patterns, manifest reference discovery, locale integrity, and
 * JS syntax checks. Consumed by:
 *   - scripts/package-browser-extension.mjs
 *   - extension/scripts/bundle-browser-capture.mjs
 *   - scripts/verify-browser-extension.mjs
 */

export const BROWSER_EXTENSION_EXCLUDED_PATTERNS = [
  /^(browser-home|bootstrap-pair)\.json$/,
  /^src$/,
  /^tsconfig\.json$/,
  /^\.DS_Store$/,
  /^\._/,
  /\.map$/,
  /\.zip$/,
  /\.tmp$/,
  /~$/,
];

export const BROWSER_EXTENSION_STATIC_ROOTS = [
  "manifest.json",
  "shared.js",
  "popup",
  "sidepanel",
  "icons",
  "_locales",
  "README.md",
];

/**
 * Generated subtrees and compiled MV3 bundles under browser-extension/
 * produced by `npm run build` (`scripts/sync-browser-sidepanel.mjs` and
 * `scripts/build-browser-extension.mjs`) and gitignored in clean checkouts.
 */
export const BROWSER_EXTENSION_GENERATED_ROOTS = [
  "sidepanel",
  "shared.js",
  "background.js",
  "content-selection.js",
  "pdf-float.js",
  "popup/popup.js",
];

export function isGeneratedBrowserExtensionEntry(relativePath) {
  const normalized = normalizeRelativeEntry(relativePath);
  return BROWSER_EXTENSION_GENERATED_ROOTS.some(
    (root) => normalized === root || normalized.startsWith(`${root}/`),
  );
}

export const BROWSER_EXTENSION_FALLBACK_REQUIRED_ENTRIES = [
  "manifest.json",
  "background.js",
  "shared.js",
  "content-selection.js",
  "pdf-float.js",
  "popup/popup.html",
  "sidepanel/sidepanel.html",
  "README.md",
];

function normalizeRelativeEntry(raw) {
  return String(raw ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .trim();
}

export function isExcludedBrowserExtensionEntry(name) {
  return BROWSER_EXTENSION_EXCLUDED_PATTERNS.some((pattern) => pattern.test(name));
}

export function readBrowserExtensionManifest(sourceDir) {
  const manifestPath = path.join(sourceDir, "manifest.json");
  const raw = fs.readFileSync(manifestPath, "utf8");
  return JSON.parse(raw);
}

export function collectManifestReferencedFiles(manifest) {
  if (!manifest || typeof manifest !== "object") {
    return [];
  }
  const contentScriptFiles = Array.isArray(manifest.content_scripts)
    ? manifest.content_scripts.flatMap((entry) => [
        ...(Array.isArray(entry?.js) ? entry.js : []),
        ...(Array.isArray(entry?.css) ? entry.css : []),
      ])
    : [];
  const rawList = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.side_panel?.default_path,
    ...contentScriptFiles,
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {}),
  ];
  const unique = new Set();
  for (const item of rawList) {
    if (typeof item === "string") {
      const normalized = normalizeRelativeEntry(item);
      if (normalized) {
        unique.add(normalized);
      }
    }
  }
  return [...unique].sort();
}

export function resolveBrowserExtensionIncludeRoots(manifest) {
  const roots = new Set(BROWSER_EXTENSION_STATIC_ROOTS);
  for (const ref of collectManifestReferencedFiles(manifest)) {
    const topSegment = ref.split("/")[0];
    if (topSegment) {
      roots.add(topSegment);
    }
  }
  return [...roots];
}

export function resolveBrowserExtensionRequiredEntries(sourceDir) {
  if (!sourceDir || !fs.existsSync(path.join(sourceDir, "manifest.json"))) {
    return [...BROWSER_EXTENSION_FALLBACK_REQUIRED_ENTRIES];
  }
  try {
    const manifest = readBrowserExtensionManifest(sourceDir);
    const entries = new Set([
      "manifest.json",
      "shared.js",
      "README.md",
      ...collectManifestReferencedFiles(manifest),
    ]);
    return [...entries].sort();
  } catch {
    return [...BROWSER_EXTENSION_FALLBACK_REQUIRED_ENTRIES];
  }
}

export function collectManifestMessageKeys(manifest) {
  const serialized = JSON.stringify(manifest ?? {});
  const keys = new Set();
  for (const match of serialized.matchAll(/__MSG_([A-Za-z0-9_@]+)__/g)) {
    keys.add(match[1]);
  }
  return [...keys].sort();
}

export function collectBrowserExtensionSourceScripts(sourceDir, manifest, { requireBuiltArtifacts = true } = {}) {
  const scripts = new Set(["shared.js"]);
  for (const ref of collectManifestReferencedFiles(manifest)) {
    if (ref.endsWith(".js") && !ref.startsWith("sidepanel/assets/")) {
      scripts.add(ref);
    }
  }
  if (
    requireBuiltArtifacts &&
    (manifest?.action?.default_popup === "popup/popup.html" ||
      fs.existsSync(path.join(sourceDir, "src", "popup", "index.ts")))
  ) {
    scripts.add("popup/popup.js");
  }
  for (const subDir of ["popup", "background"]) {
    const absSubDir = path.join(sourceDir, subDir);
    if (fs.existsSync(absSubDir)) {
      for (const name of fs.readdirSync(absSubDir).sort()) {
        if (name.endsWith(".js") && !isExcludedBrowserExtensionEntry(name)) {
          scripts.add(`${subDir}/${name}`);
        }
      }
    }
  }
  return [...scripts].sort();
}

function collectHtmlRelativeAssetRefs(htmlPath) {
  const html = fs.readFileSync(htmlPath, "utf8");
  const refs = new Set();
  for (const match of html.matchAll(/(?:src|href)=["'](\.\/assets\/[^"'?#]+)["']/g)) {
    const normalized = normalizeRelativeEntry(match[1]);
    if (normalized) {
      refs.add(normalized);
    }
  }
  return [...refs].sort();
}

/**
 * Validate browser-extension integrity:
 * - manifest.json parses and references files covered by INCLUDE_ROOTS
 * - all non-generated manifest-referenced source files exist
 * - when `requireBuiltArtifacts` is true (default), all generated manifest assets
 *   (e.g. `sidepanel/sidepanel.html` and its `./assets/*` references) must also exist
 * - all __MSG_*__ manifest placeholders exist in every _locales/<lang>/messages.json
 * - every source JS script parses cleanly with zero SyntaxError
 */
export function verifyBrowserExtensionSource({ sourceDir, requireBuiltArtifacts = true }) {
  const errors = [];
  const manifestPath = path.join(sourceDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    return {
      ok: false,
      sourceDir,
      requireBuiltArtifacts,
      manifest: null,
      includeRoots: [],
      referencedFiles: [],
      generatedFiles: [],
      checkedScripts: [],
      checkedLocales: [],
      errors: [`Missing browser extension manifest: ${manifestPath}`],
    };
  }

  let manifest;
  try {
    manifest = readBrowserExtensionManifest(sourceDir);
  } catch (error) {
    return {
      ok: false,
      sourceDir,
      requireBuiltArtifacts,
      manifest: null,
      includeRoots: [],
      referencedFiles: [],
      generatedFiles: [],
      checkedScripts: [],
      checkedLocales: [],
      errors: [`Invalid JSON in manifest.json: ${error instanceof Error ? error.message : String(error)}`],
    };
  }

  const referencedFiles = collectManifestReferencedFiles(manifest);
  const generatedFiles = referencedFiles.filter((ref) => isGeneratedBrowserExtensionEntry(ref));
  const includeRoots = resolveBrowserExtensionIncludeRoots(manifest);

  for (const ref of referencedFiles) {
    const covered = includeRoots.some((root) => ref === root || ref.startsWith(`${root}/`));
    if (!covered) {
      errors.push(`manifest.json references file excluded from include roots: ${ref}`);
    }
    const isGenerated = isGeneratedBrowserExtensionEntry(ref);
    if (isGenerated && !requireBuiltArtifacts) {
      continue;
    }
    const absolute = path.join(sourceDir, ref);
    let isFile = false;
    try {
      isFile = fs.statSync(absolute).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) {
      errors.push(`manifest.json references missing file: ${ref}`);
      continue;
    }
    if (isGenerated && ref.endsWith(".html")) {
      const htmlDir = path.dirname(absolute);
      for (const assetRef of collectHtmlRelativeAssetRefs(absolute)) {
        const assetAbsolute = path.join(htmlDir, assetRef);
        let assetExists = false;
        try {
          assetExists = fs.statSync(assetAbsolute).isFile();
        } catch {
          assetExists = false;
        }
        if (!assetExists) {
          errors.push(`${ref} references missing built asset: ${assetRef}`);
        }
      }
    }
  }

  // Validate _locales JSON and __MSG_*__ placeholders referenced by manifest.json.
  const msgKeys = collectManifestMessageKeys(manifest);
  const localesDir = path.join(sourceDir, "_locales");
  const checkedLocales = [];
  if (msgKeys.length > 0) {
    if (!fs.existsSync(localesDir)) {
      errors.push("manifest.json uses __MSG_*__ placeholders but _locales/ directory is missing.");
    } else {
      for (const locale of fs.readdirSync(localesDir).sort()) {
        const msgPath = path.join(localesDir, locale, "messages.json");
        if (!fs.existsSync(msgPath)) {
          continue;
        }
        checkedLocales.push(locale);
        try {
          const catalog = JSON.parse(fs.readFileSync(msgPath, "utf8"));
          for (const key of msgKeys) {
            const entry = catalog?.[key];
            if (!entry || typeof entry.message !== "string" || !entry.message.trim()) {
              errors.push(`_locales/${locale}/messages.json is missing required manifest key: ${key}`);
            }
          }
        } catch (error) {
          errors.push(
            `_locales/${locale}/messages.json failed JSON parse: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      if (checkedLocales.length === 0) {
        errors.push("_locales/ contains no messages.json files.");
      }
    }
  }

  // Syntax-check every browser-extension source JS file (guards against broken comments/syntax).
  // Generated MV3 bundles are deferred to `--artifacts` so clean checkouts pass `--source`.
  const checkedScripts = collectBrowserExtensionSourceScripts(sourceDir, manifest, {
    requireBuiltArtifacts,
  }).filter((relScript) => requireBuiltArtifacts || !isGeneratedBrowserExtensionEntry(relScript));
  for (const relScript of checkedScripts) {
    const absScript = path.join(sourceDir, relScript);
    if (!fs.existsSync(absScript)) {
      errors.push(`Expected browser extension script is missing: ${relScript}`);
      continue;
    }
    try {
      const code = fs.readFileSync(absScript, "utf8");
      new vm.Script(code, { filename: `browser-extension/${relScript}` });
    } catch (error) {
      errors.push(
        `JavaScript syntax error in browser-extension/${relScript}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    sourceDir,
    requireBuiltArtifacts,
    manifest,
    includeRoots,
    referencedFiles,
    generatedFiles,
    checkedScripts,
    checkedLocales,
    errors,
  };
}

export function verifyBrowserExtensionArtifacts({ sourceDir }) {
  return verifyBrowserExtensionSource({ sourceDir, requireBuiltArtifacts: true });
}
