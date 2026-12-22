#!/usr/bin/env node
/**
 * Hard 8-language i18n completeness and script-integrity regression gate.
 *
 * Verifies:
 *   1. Every literal `appUiCopy(lang, "...")` call across `extension/webview/src`
 *      has all 7 non-Chinese locales (`en-US`, `es-ES`, `fr-FR`, `de-DE`,
 *      `ja-JP`, `ko-KR`, `pt-BR`) defined and non-empty in `APP_UI_TEXT`.
 *   2. Every literal `settingsText(lang, zh, en)` call (including multiline and
 *      single-quoted calls) across `extension/webview/src` has a matching
 *      `${zh}\u0000${en}` entry in `SETTINGS_TEXT` with all 7 non-Chinese
 *      locales defined and non-empty.
 *   3. No cross-script corruption in `appUiCopy.ts` or `settingsText.ts`
 *      (e.g. Hangul leaked into `ja-JP`, or CJK/Kana/Hangul leaked into Latin
 *      locales `en-US`, `es-ES`, `fr-FR`, `de-DE`, `pt-BR`).
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const WEBVIEW_SRC = path.join(ROOT, "extension", "webview", "src");
const EXTENSION_SRC = path.join(ROOT, "extension", "src");
const COMMANDS_SRC = path.join(EXTENSION_SRC, "commands");
const APP_UI_COPY_PATH = path.join(WEBVIEW_SRC, "lib", "i18n", "appUiCopy.ts");
const SETTINGS_TEXT_PATH = path.join(WEBVIEW_SRC, "components", "settings", "settingsText.ts");
const HOST_COMMAND_COPY_PATH = path.join(COMMANDS_SRC, "hostCommandCopy.ts");
const PROVIDER_HOST_COPY_PATH = path.join(COMMANDS_SRC, "providerHostCopy.ts");
const WORKSPACE_ADMISSION_PATH = path.join(COMMANDS_SRC, "workspaceAdmissionCommands.ts");
const REMOTE_VERIFICATION_PATH = path.join(COMMANDS_SRC, "remoteVerificationCommands.ts");
const COACH_STATUS_BAR_PATH = path.join(COMMANDS_SRC, "..", "core", "coachStatusBar.ts");
const EDITOR_SELECTION_PATH = path.join(COMMANDS_SRC, "editorSelectionCommands.ts");
const WORKSPACE_FILE_PATH = path.join(COMMANDS_SRC, "workspaceFileCommands.ts");
// Host copy tables shaped like HOST_COMMAND_COPY (stable key → eight locales).
// Each one used to be invisible to this gate, so deleting a locale went
// unnoticed; they are verified for all eight locales and for cross-script leaks.
const TRAINING_HOST_COPY_PATH = path.join(COMMANDS_SRC, "trainingHostCopy.ts");
const SESSION_HOST_COPY_PATH = path.join(COMMANDS_SRC, "session", "sessionHostCopy.ts");
const PROVIDER_MEMORY_HOST_COPY_PATH = path.join(COMMANDS_SRC, "providerMemoryHostCopy.ts");
const DEFAULT_BOOTSTRAP_COPY_PATH = path.join(
  ROOT, "extension", "src", "core", "workbenchData", "defaultBootstrapCopy.ts",
);
const SIDECAR_STATUS_COPY_PATH = path.join(ROOT, "extension", "src", "core", "sidecarStatusCopy.ts");
const KEY_TO_LOCALE_TABLES = [
  [TRAINING_HOST_COPY_PATH, "TRAINING_HOST_COPY"],
  [SESSION_HOST_COPY_PATH, "SESSION_HOST_COPY"],
  [PROVIDER_MEMORY_HOST_COPY_PATH, "PROVIDER_MEMORY_HOST_COPY"],
  [DEFAULT_BOOTSTRAP_COPY_PATH, "DEFAULT_BOOTSTRAP_COPY"],
  [SIDECAR_STATUS_COPY_PATH, "SIDECAR_STATUS_COPY"],
];

// Locale-keyed tables that live outside the two host copy files: each is
// verified for all eight locales and checked for cross-script leaks. A new
// table in any of these files is a one-line addition here, not a new gate.
const SHARED_ROOT = path.join(ROOT, "shared", "src");
const LOCALE_KEYED_TABLES = [
  // Host command copy beside the command that shows it.
  [COACH_STATUS_BAR_PATH, "COACH_STATUS_BAR_COPY"],
  [EDITOR_SELECTION_PATH, "EDITOR_SELECTION_COPY"],
  [WORKSPACE_FILE_PATH, "WORKSPACE_FILE_COPY"],
  // Webview copy that the two call-site tables above do not cover.
  [path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "branchCopy.ts"), "BRANCH_COPY"],
  [path.join(WEBVIEW_SRC, "components", "settings", "officialProfileCopy.ts"), "OFFICIAL_PROFILE_COPY"],
  [path.join(WEBVIEW_SRC, "components", "common", "SidePanelProjectChip.tsx"), "PROJECT_CHIP_COPY"],
  [path.join(WEBVIEW_SRC, "lib", "continueInVsCode.ts"), "CONTINUE_IN_VS_CODE_COPY"],
  [path.join(WEBVIEW_SRC, "components", "composer", "ComposerPageContextTray.tsx"), "PAGE_TRAY_COPY"],
  [path.join(EXTENSION_SRC, "features", "screenshot", "captureHostScreenshot.ts"), "SCREENSHOT_HOST_COPY"],
  [path.join(WEBVIEW_SRC, "components", "composer", "CoachComposer.tsx"), "COMPOSER_CLOSED_BOOK_COPY"],
  [path.join(WEBVIEW_SRC, "components", "composer", "CoachComposer.tsx"), "COMPOSER_STEER_HINT_COPY"],
  [path.join(WEBVIEW_SRC, "lib", "sidepanel", "bridgeCopy.ts"), "SIDEPANEL_BRIDGE_COPY"],
  [path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "errorBoundaryCopy.ts"), "ERROR_BOUNDARY_COPY"],
  [path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "coachMessageBubbleCopy.ts"), "MESSAGE_TOOL_LABELS"],
  // Rich-content and resource-operation copy tables.
  [path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "messageRichContentCopy.ts"), "CALLOUT_LABELS"],
  [
    path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "resourceOperationCopy.ts"),
    "RESOURCE_OPERATION_FAILURE_COPY",
  ],
  [
    path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "resourceOperationCopy.ts"),
    "PARTIAL_RESOURCE_DELETION_COPY",
  ],
  // The DOCX preview status line and failure hint, which used to be hardcoded
  // English inside the component where no gate could see a locale go missing.
  [path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "docxPreviewCopy.ts"), "DOCX_PREVIEW_COPY"],
  // Pending-work copy that used to be local to app/appHelpers.tsx, where no
  // gate could see a locale go missing.
  [
    path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "pendingWorkCopy.ts"),
    "LIVE_PLAN_TASK_MINT_PENDING_COPY",
  ],
  [
    path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "pendingWorkCopy.ts"),
    "LIVE_PLAN_UPDATE_PENDING_COPY",
  ],
  [
    path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "pendingWorkCopy.ts"),
    "TRAINING_GENERATE_CARD_PENDING_COPY",
  ],
  // A flat locale → string record, checked by name below.
  [path.join(WEBVIEW_SRC, "lib", "i18n", "segments", "coachMessageBubbleCopy.ts"), "USER_MESSAGE_ACTIONS_LABEL"],
  [path.join(SHARED_ROOT, "fileReference.ts"), "OPEN_TITLES"],
  // The workspace-trust prompt, which used to be a private const in a file no gate
  // watched: a deleted locale block would not have been caught.
  [path.join(COMMANDS_SRC, "..", "core", "workspaceTrust.ts"), "WORKSPACE_TRUST_COPY"],
];
// Tables that map a locale to a string directly (not to a record of keys).
const FLAT_LOCALE_RECORDS = new Set(
  LOCALE_KEYED_TABLES.filter(
    ([, name]) =>
      name === "OPEN_TITLES" ||
      name === "COMPOSER_STEER_HINT_COPY" ||
      name === "USER_MESSAGE_ACTIONS_LABEL" ||
      name === "LIVE_PLAN_TASK_MINT_PENDING_COPY" ||
      name === "LIVE_PLAN_UPDATE_PENDING_COPY" ||
      name === "TRAINING_GENERATE_CARD_PENDING_COPY",
  ).map(
    ([file, name]) => `${file}#${name}`,
  ),
);

const REQUIRED_NON_ZH_LOCALES = [
  "en-US",
  "es-ES",
  "fr-FR",
  "de-DE",
  "ja-JP",
  "ko-KR",
  "pt-BR",
];
const LATIN_LOCALES = new Set(["en-US", "es-ES", "fr-FR", "de-DE", "pt-BR"]);

function decodeJsString(raw) {
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\\\/g, "\\");
}

function walkTsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function parseLocaleRecord(source, exportName) {
  const startIdx = source.indexOf(`export const ${exportName}`);
  if (startIdx < 0) {
    throw new Error(`Could not find export ${exportName}`);
  }
  const openBrace = source.indexOf("{", source.indexOf("=", startIdx));
  let depth = 0;
  let endIdx = -1;
  let inStr = null;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      if (ch === "\\") {
        i++;
      } else if (ch === inStr) {
        inStr = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        endIdx = i + 1;
        break;
      }
    }
  }
  const block = source.slice(openBrace, endIdx);
  const entries = new Map();
  const entryRe = /^\s*(?:"((?:[^"\\]|\\.)+)"|([A-Za-z_$][\w$]*))\s*:\s*\{([\s\S]*?)^\s*\},?/gm;
  let match;
  while ((match = entryRe.exec(block)) !== null) {
    const key = decodeJsString(match[1] ?? match[2] ?? "");
    const body = match[3];
    const locales = new Map();
    const locRe = /"(zh-CN|en-US|es-ES|fr-FR|de-DE|ja-JP|ko-KR|pt-BR)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let lm;
    while ((lm = locRe.exec(body)) !== null) {
      locales.set(lm[1], decodeJsString(lm[2]));
    }
    entries.set(key, locales);
  }
  return entries;
}

const errors = [];

const appUiSource = fs.readFileSync(APP_UI_COPY_PATH, "utf8");
const settingsTextSource = fs.readFileSync(SETTINGS_TEXT_PATH, "utf8");

const appUiEntries = parseLocaleRecord(appUiSource, "APP_UI_TEXT");
const settingsEntries = parseLocaleRecord(settingsTextSource, "SETTINGS_TEXT");

// 1. Scan all literal appUiCopy and settingsText call sites across webview/src.
const strLit = `(?:"((?:[^"\\\\]|\\\\.)*)"|'((?:[^'\\\\]|\\\\.)*)')`;
const appCallRe = new RegExp(`appUiCopy\\(\\s*[^,]+,\\s*${strLit}\\s*,?\\s*\\)`, "gs");
const settingsCallRe = new RegExp(
  `settingsText\\(\\s*[^,]+,\\s*${strLit}\\s*,\\s*${strLit}\\s*,?\\s*\\)`,
  "gs",
);

const allFiles = walkTsFiles(WEBVIEW_SRC);
const checkedAppKeys = new Set();
const checkedSettingsKeys = new Set();

for (const file of allFiles) {
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, "utf8");

  if (file !== APP_UI_COPY_PATH) {
    appCallRe.lastIndex = 0;
    let m;
    while ((m = appCallRe.exec(src)) !== null) {
      const key = decodeJsString(m[1] ?? m[2] ?? "");
      if (!key || checkedAppKeys.has(key)) continue;
      checkedAppKeys.add(key);
      const locales = appUiEntries.get(key);
      if (!locales) {
        errors.push(`[appUiCopy] Missing entry for ${JSON.stringify(key)} (used in ${rel})`);
        continue;
      }
      const missing = REQUIRED_NON_ZH_LOCALES.filter((loc) => !(locales.get(loc) || "").trim());
      if (missing.length > 0) {
        errors.push(
          `[appUiCopy] Incomplete locales (${missing.join(", ")}) for ${JSON.stringify(key)} (used in ${rel})`,
        );
      }
    }
  }

  if (file !== SETTINGS_TEXT_PATH) {
    settingsCallRe.lastIndex = 0;
    let m;
    while ((m = settingsCallRe.exec(src)) !== null) {
      const zh = decodeJsString(m[1] ?? m[2] ?? "");
      const en = decodeJsString(m[3] ?? m[4] ?? "");
      const pair = `${zh}\u0000${en}`;
      if (checkedSettingsKeys.has(pair)) continue;
      checkedSettingsKeys.add(pair);
      const locales = settingsEntries.get(pair) ?? settingsEntries.get(zh);
      if (!locales) {
        errors.push(
          `[settingsText] Missing entry for ${JSON.stringify(zh)} | ${JSON.stringify(en)} (used in ${rel})`,
        );
        continue;
      }
      const missing = REQUIRED_NON_ZH_LOCALES.filter((loc) => !(locales.get(loc) || "").trim());
      if (missing.length > 0) {
        errors.push(
          `[settingsText] Incomplete locales (${missing.join(", ")}) for ${JSON.stringify(zh)} (used in ${rel})`,
        );
      }
    }
  }
}

// 2. Check cross-script integrity across every parsed record entry.
function checkScriptIntegrity(tableName, entries) {
  for (const [key, locales] of entries.entries()) {
    for (const [loc, value] of locales.entries()) {
      if (loc === "ja-JP" && /[\uac00-\ud7af]/.test(value)) {
        errors.push(`[${tableName}] Hangul leaked into ja-JP for ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      }
      if (LATIN_LOCALES.has(loc) && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(value)) {
        errors.push(`[${tableName}] CJK/Kana/Hangul leaked into ${loc} for ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      }
    }
  }
}

checkScriptIntegrity("appUiCopy", appUiEntries);
checkScriptIntegrity("settingsText", settingsEntries);

// 3. Verify the `@vscode/l10n` host bundles: one JSON file per trainer
// language, identical key sets, every value a non-empty string, no cross-script
// leaks. `extension/src/commands/hostCommandCopy.ts` imports these directly
// (it cannot use `l10n.t()`, which follows the editor display language rather
// than the learner's `responseLanguage`), so this gate is the only thing that
// notices a locale that silently lost or gained a key.
const HOST_BUNDLE_DIR = path.join(ROOT, "extension", "l10n");
const HOST_BUNDLE_FILES = new Map([
  ["en-US", "bundle.l10n.json"],
  ["zh-CN", "bundle.l10n.zh-cn.json"],
  ["es-ES", "bundle.l10n.es.json"],
  ["fr-FR", "bundle.l10n.fr.json"],
  ["de-DE", "bundle.l10n.de.json"],
  ["ja-JP", "bundle.l10n.ja.json"],
  ["ko-KR", "bundle.l10n.ko.json"],
  ["pt-BR", "bundle.l10n.pt-br.json"],
]);
const hostCopyEntries = new Map();
const hostBundleKeys = new Map();
let hostBundleCount = 0;
for (const [locale, fileName] of HOST_BUNDLE_FILES) {
  const bundlePath = path.join(HOST_BUNDLE_DIR, fileName);
  const rel = path.relative(ROOT, bundlePath);
  if (!fs.existsSync(bundlePath)) {
    errors.push(`[hostCommandCopy] Missing bundle ${rel}.`);
    continue;
  }
  let bundle;
  try {
    bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
  } catch (error) {
    errors.push(`[hostCommandCopy] Could not parse ${rel}: ${error.message}`);
    continue;
  }
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    errors.push(`[hostCommandCopy] ${rel} is not a key → string object.`);
    continue;
  }
  hostBundleCount += 1;
  const keys = new Set();
  hostBundleKeys.set(locale, keys);
  for (const [key, value] of Object.entries(bundle)) {
    keys.add(key);
    if (typeof value !== "string") {
      errors.push(`[hostCommandCopy] Non-string value for key ${JSON.stringify(key)} in ${rel}.`);
      continue;
    }
    let locales = hostCopyEntries.get(key);
    if (!locales) {
      locales = new Map();
      hostCopyEntries.set(key, locales);
    }
    locales.set(locale, value);
  }
}
if (hostBundleCount !== HOST_BUNDLE_FILES.size) {
  errors.push(
    `[hostCommandCopy] Parsed ${hostBundleCount}/${HOST_BUNDLE_FILES.size} bundles.`,
  );
}
if (hostCopyEntries.size === 0) {
  errors.push("[hostCommandCopy] Failed to parse any host bundle entries.");
}
// A key that only exists outside en-US would never reach a learner: the loader
// types every bundle against the English one, and en-US is the fallback.
const referenceKeys = hostBundleKeys.get("en-US");
if (referenceKeys) {
  for (const [locale, keys] of hostBundleKeys.entries()) {
    if (locale === "en-US") continue;
    for (const key of keys) {
      if (!referenceKeys.has(key)) {
        errors.push(
          `[hostCommandCopy] Key ${JSON.stringify(key)} exists in ${locale} but not in bundle.l10n.json.`,
        );
      }
    }
  }
}
// A bundle file on disk that the loader never imports is dead weight, and a new
// language added without teaching this gate about it would ship unverified.
for (const fileName of fs.existsSync(HOST_BUNDLE_DIR) ? fs.readdirSync(HOST_BUNDLE_DIR) : []) {
  if (!/^bundle\.l10n(\.[\w-]+)?\.json$/.test(fileName)) continue;
  if (![...HOST_BUNDLE_FILES.values()].includes(fileName)) {
    errors.push(
      `[hostCommandCopy] Unregistered bundle ${path.join("extension", "l10n", fileName)}: ` +
        `add it to HOST_BUNDLE_FILES or delete it.`,
    );
  }
}
const allLocales = ["zh-CN", ...REQUIRED_NON_ZH_LOCALES];
for (const [key, locales] of hostCopyEntries.entries()) {
  const missing = allLocales.filter((loc) => !(locales.get(loc) || "").trim());
  if (missing.length > 0) {
    errors.push(`[hostCommandCopy] Missing/empty locales (${missing.join(", ")}) for key ${JSON.stringify(key)}`);
  }
}
checkScriptIntegrity("hostCommandCopy", hostCopyEntries);

// 3b. Every other host copy table shaped like HOST_COMMAND_COPY: all eight
// locales present and non-empty, no cross-script leaks, file must exist.
let keyToLocaleTableCount = 0;
for (const [file, name] of KEY_TO_LOCALE_TABLES) {
  const rel = path.relative(ROOT, file);
  if (!fs.existsSync(file)) {
    errors.push(`[${name}] Missing file ${rel}.`);
    continue;
  }
  try {
    const entries = parseLocaleRecord(fs.readFileSync(file, "utf8"), name);
    if (entries.size === 0) {
      errors.push(`[${name}] Failed to parse ${name} entries in ${rel}.`);
      continue;
    }
    keyToLocaleTableCount += 1;
    for (const [key, locales] of entries.entries()) {
      const missing = allLocales.filter((loc) => !(locales.get(loc) || "").trim());
      if (missing.length > 0) {
        errors.push(`[${name}] Missing/empty locales (${missing.join(", ")}) for key ${JSON.stringify(key)}`);
      }
    }
    checkScriptIntegrity(name, entries);
  } catch (error) {
    errors.push(`[${name}] Could not read the table in ${rel}: ${error.message}`);
  }
}

const checkedHostKeys = new Set();
const hostKeyTokenRe = new RegExp(strLit, "g");
// Every host call site, not just the ones under `commands/`: the registry, the
// workbench panels, the workspace gateway and the provider store all render
// host copy too, and a key that only exists there used to be invisible.
for (const file of walkTsFiles(EXTENSION_SRC)) {
  if (file === HOST_COMMAND_COPY_PATH) continue;
  const rel = path.relative(ROOT, file);
  const src = fs.readFileSync(file, "utf8");
  const idxRe = /\bhostCommandCopy\s*\(/g;
  let im;
  while ((im = idxRe.exec(src)) !== null) {
    // Extract the second argument expression (up to top-level ',' or ')').
    let i = im.index + im[0].length;
    let depth = 1;
    let inStr = null;
    let argIndex = 0;
    let secondStart = -1;
    let secondEnd = -1;
    for (; i < src.length && depth > 0; i++) {
      const ch = src[i];
      if (inStr) {
        if (ch === "\\") {
          i++;
        } else if (ch === inStr) {
          inStr = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inStr = ch;
        continue;
      }
      if (ch === "(" || ch === "{" || ch === "[") {
        depth++;
      } else if (ch === ")" || ch === "}" || ch === "]") {
        depth--;
        if (depth === 0 && argIndex === 1 && secondEnd === -1) {
          secondEnd = i;
        }
      } else if (ch === "," && depth === 1) {
        argIndex++;
        if (argIndex === 1) {
          secondStart = i + 1;
        } else if (argIndex === 2 && secondEnd === -1) {
          secondEnd = i;
          break;
        }
      }
    }
    if (secondStart >= 0 && secondEnd > secondStart) {
      const argExpr = src
        .slice(secondStart, secondEnd)
        // Strip equality comparison operands like `kind === 'file'` before extracting key literals.
        .replace(/[=!]==?\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, " ");
      hostKeyTokenRe.lastIndex = 0;
      let km;
      while ((km = hostKeyTokenRe.exec(argExpr)) !== null) {
        const key = decodeJsString(km[1] ?? km[2] ?? "");
        if (!key) continue;
        checkedHostKeys.add(key);
        if (!hostCopyEntries.has(key)) {
          errors.push(`[hostCommandCopy] Missing table entry for key ${JSON.stringify(key)} (used in ${rel})`);
        }
      }
    }
  }
}

// 4. Verify locale-keyed object tables (providerHostCopyTable, ADMISSION_HOST_COPY, REMOTE_VERIFICATION_SUMMARY_COPY).
function extractObjectLiteralBlock(source, varName) {
  const declRe = new RegExp(`(?:export\\s+)?const\\s+${varName}\\b`);
  const m = declRe.exec(source);
  if (!m) {
    throw new Error(`Could not find const ${varName}`);
  }
  const eqIdx = source.indexOf("=", m.index);
  const openBrace = source.indexOf("{", eqIdx);
  let depth = 0;
  let inStr = null;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      if (ch === "\\") {
        i++;
      } else if (ch === inStr) {
        inStr = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = ch;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return source.slice(openBrace, i + 1);
      }
    }
  }
  throw new Error(`Unclosed object literal for ${varName}`);
}

function parseLocaleKeyedTable(source, varName) {
  const block = extractObjectLiteralBlock(source, varName);
  const byLocale = new Map();
  const locHeaderRe = /['"](zh-CN|en-US|es-ES|fr-FR|de-DE|ja-JP|ko-KR|pt-BR)['"]\s*:\s*\{/g;
  let lm;
  while ((lm = locHeaderRe.exec(block)) !== null) {
    const locale = lm[1];
    const open = lm.index + lm[0].length - 1;
    let depth = 0;
    let inStr = null;
    let end = -1;
    for (let i = open; i < block.length; i++) {
      const ch = block[i];
      if (inStr) {
        if (ch === "\\") {
          i++;
        } else if (ch === inStr) {
          inStr = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inStr = ch;
      } else if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    const locBody = block.slice(open + 1, end - 1);
    const kvMap = new Map();
    const kvRe = /^\s*([a-zA-Z0-9_]+)\s*:\s*(?:\([^)]*\)\s*=>\s*)?(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)\s*,?/gm;
    let km;
    while ((km = kvRe.exec(locBody)) !== null) {
      const k = km[1];
      const v = decodeJsString(km[2] ?? km[3] ?? km[4] ?? "");
      kvMap.set(k, v);
    }
    byLocale.set(locale, kvMap);
  }
  return byLocale;
}

function verifyLocaleKeyedTable(tableName, byLocale) {
  const zhMap = byLocale.get("zh-CN");
  if (!zhMap || zhMap.size === 0) {
    errors.push(`[${tableName}] Missing zh-CN entries.`);
    return;
  }
  for (const loc of allLocales) {
    const locMap = byLocale.get(loc);
    if (!locMap) {
      errors.push(`[${tableName}] Missing locale block ${loc}.`);
      continue;
    }
    for (const key of zhMap.keys()) {
      const value = locMap.get(key);
      if (typeof value !== "string" || !value.trim()) {
        errors.push(`[${tableName}] Missing/empty ${loc} value for key ${JSON.stringify(key)}`);
        continue;
      }
      if (loc === "ja-JP" && /[\uac00-\ud7af]/.test(value)) {
        errors.push(`[${tableName}] Hangul leaked into ja-JP for ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      }
      if (LATIN_LOCALES.has(loc) && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(value)) {
        errors.push(`[${tableName}] CJK/Kana/Hangul leaked into ${loc} for ${JSON.stringify(key)}: ${JSON.stringify(value)}`);
      }
    }
  }
}

const providerHostSource = fs.readFileSync(PROVIDER_HOST_COPY_PATH, "utf8");
const providerHostTable = parseLocaleKeyedTable(providerHostSource, "providerHostCopyTable");
verifyLocaleKeyedTable("providerHostCopyTable", providerHostTable);

const admissionSource = fs.readFileSync(WORKSPACE_ADMISSION_PATH, "utf8");
const admissionTable = parseLocaleKeyedTable(admissionSource, "ADMISSION_HOST_COPY");
verifyLocaleKeyedTable("ADMISSION_HOST_COPY", admissionTable);

const remoteVerifySource = fs.readFileSync(REMOTE_VERIFICATION_PATH, "utf8");
const remoteVerifyTable = parseLocaleKeyedTable(remoteVerifySource, "REMOTE_VERIFICATION_SUMMARY_COPY");
verifyLocaleKeyedTable("REMOTE_VERIFICATION_SUMMARY_COPY", remoteVerifyTable);

// 4b. Script integrity for locale-keyed tables, and every registered table in
// all eight locales. A table that only carries zh/en used to pass this gate
// unnoticed when it lived outside the files listed above.
function checkLocaleKeyedScriptIntegrity(tableName, byLocale) {
  for (const [loc, kvMap] of byLocale.entries()) {
    for (const [key, value] of kvMap.entries()) {
      if (loc === "ja-JP" && /[\uac00-\ud7af]/.test(value)) {
        errors.push(`[${tableName}] Hangul leaked into ja-JP for ${key}: ${JSON.stringify(value)}`);
      }
      if (LATIN_LOCALES.has(loc) && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(value)) {
        errors.push(`[${tableName}] CJK/Kana/Hangul leaked into ${loc} for ${key}: ${JSON.stringify(value)}`);
      }
    }
  }
}

checkLocaleKeyedScriptIntegrity("providerHostCopyTable", providerHostTable);
checkLocaleKeyedScriptIntegrity("ADMISSION_HOST_COPY", admissionTable);
checkLocaleKeyedScriptIntegrity("REMOTE_VERIFICATION_SUMMARY_COPY", remoteVerifyTable);

/** A `const NAME = { "zh-CN": "…", … }` record: a string per locale. */
function parseFlatLocaleRecord(source, varName) {
  const block = extractObjectLiteralBlock(source, varName);
  const entries = new Map();
  const pairRe = /"(zh-CN|en-US|es-ES|fr-FR|de-DE|ja-JP|ko-KR|pt-BR)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  let match;
  while ((match = pairRe.exec(block)) !== null) {
    entries.set(match[1], decodeJsString(match[2]));
  }
  return entries;
}

function verifyFlatLocaleRecord(tableName, entries, rel) {
  if (entries.size === 0) {
    errors.push(`[${tableName}] No locale entries found in ${rel}.`);
    return;
  }
  for (const loc of allLocales) {
    const value = entries.get(loc);
    if (typeof value !== "string" || !value.trim()) {
      errors.push(`[${tableName}] Missing/empty ${loc} value in ${rel}.`);
      continue;
    }
    if (loc === "ja-JP" && /[\uac00-\ud7af]/.test(value)) {
      errors.push(`[${tableName}] Hangul leaked into ja-JP: ${JSON.stringify(value)}`);
    }
    if (LATIN_LOCALES.has(loc) && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(value)) {
      errors.push(`[${tableName}] CJK/Kana/Hangul leaked into ${loc}: ${JSON.stringify(value)}`);
    }
  }
}

for (const [file, name] of LOCALE_KEYED_TABLES) {
  const rel = path.relative(ROOT, file);
  if (!fs.existsSync(file)) {
    errors.push(`[${name}] Missing file ${rel}.`);
    continue;
  }
  const source = fs.readFileSync(file, "utf8");
  if (FLAT_LOCALE_RECORDS.has(`${file}#${name}`)) {
    verifyFlatLocaleRecord(name, parseFlatLocaleRecord(source, name), rel);
    continue;
  }
  try {
    const table = parseLocaleKeyedTable(source, name);
    verifyLocaleKeyedTable(name, table);
    checkLocaleKeyedScriptIntegrity(name, table);
  } catch (error) {
    errors.push(`[${name}] Could not read the table in ${rel}: ${error.message}`);
  }
}

// 5. Guard the whole extension host against stray hardcoded learner-visible
// literals.
//
// The file scope is every `.ts` under `extension/src`, not a curated list: a
// list silently stops covering new command modules, which is how 161 hardcoded
// English strings escaped this gate in the first place.
//
// Positions checked: the object keys and call forms that put text in front of a
// learner (notification/dialog/quick-pick/input-box/status fields).
//
// Deliberately NOT checked, because position alone cannot tell them apart from
// copy: output-channel diagnostics (`appendLine`, `setStatusBarMessage`) are
// developer-facing English by design, and `text:` is used for both status-bar
// text and model prompt bodies.
const GUARDED_OBJECT_KEYS = [
  "message", "openLabel", "saveLabel", "title", "prompt",
  "detail", "placeHolder", "label", "description", "tooltip",
  // Bootstrap fields the webview renders verbatim, so a hardcoded fallback is
  // learner-visible copy just like a notification.
  "objective", "nextActionLabel", "summary", "headline", "nextStep", "encouragement",
];
const GUARDED_CALLS = [
  "showWarningMessage", "showInformationMessage", "showErrorMessage",
  "showQuickPick", "showInputBox",
];
// A literal assigned to a variable named after a UI field and handed to a UI
// call later is the same defect as an inline one:
//   const message = (result.message ?? '').trim() || 'Trainer could not …';
//   void vscode.window.showWarningMessage(`Trainer: ${message}`);
// The guard follows syntax, not data flow, so this closes the common shape.
const GUARDED_ASSIGNMENT_NAMES = [
  "message", "title", "label", "detail", "description", "tooltip", "prompt",
];

// Positions that hold proper nouns rather than copy, per file. Everything not
// listed here is checked, so a new file cannot silently escape the guard.
const EXEMPT_POSITIONS = new Map([
  // Browser product names ("Google Chrome", "Microsoft Edge").
  [path.join(ROOT, "extension", "src", "browserCapture", "browserLauncher.ts"), new Set(["label"])],
  // Third-party provider product names ("Zhipu GLM", "Together AI", …).
  [path.join(ROOT, "extension", "src", "provider", "providerProfileRegistry.ts"), new Set(["label"])],
  // OpenAI-compatible HTTP error bodies served to the sidecar's model client.
  // They are protocol payloads, not learner-facing UI, and must keep the
  // protocol's shape and wording.
  [path.join(ROOT, "extension", "src", "provider", "trialProviderServer.ts"), new Set(["message"])],
  // "Trainer Capture 1.2.3": the installed extension's own product name and
  // version, shown as a quick-pick label. Proper nouns, not copy.
  [path.join(ROOT, "extension", "src", "browserCapture", "installBundle.ts"), new Set(["label ="])],
  [path.join(ROOT, "extension", "src", "commands", "browserCaptureCommands.ts"), new Set(["label ="])],
  // Launch/stop diagnostics built before any command context exists, so no
  // learner language is available yet. They are thrown, and the command layer
  // surfaces them; localizing them would need a language on the process
  // manager itself.
  [path.join(ROOT, "extension", "src", "core", "sidecarProcessManager.ts"), new Set(["message ="])],
]);

const LOCALE_KEY_RE = /^["'](zh-CN|en-US|es-ES|fr-FR|de-DE|ja-JP|ko-KR|pt-BR)["']\s*:/;

/** Blank block comments while keeping every byte offset and line break. */
function stripBlockComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "));
}

/**
 * Ranges of every object literal that is keyed by locale at its own top level.
 *
 * `stripLocaleKeyedObjects` blanks them for the literal guard, and
 * `verifyHostLocaleBlocks` verifies them, so both use one definition.
 */
function findLocaleKeyedRanges(source) {
  const ranges = [];
  const stack = [];
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (quote === "`" && ch === "$" && source[i + 1] === "{") {
        stack.push({ start: i + 1, hasLocaleKey: false, eligible: false, resumeQuote: "`" });
        quote = null;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const top = stack[stack.length - 1];
      if (top && top.eligible && LOCALE_KEY_RE.test(source.slice(i, i + 12))) {
        top.hasLocaleKey = true;
      }
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === "{") {
      stack.push({ start: i, hasLocaleKey: false, eligible: true, resumeQuote: null });
      i += 1;
      continue;
    }
    if (ch === "}") {
      const level = stack.pop();
      if (!level) {
        i += 1;
        continue;
      }
      if (level.eligible && level.hasLocaleKey) {
        ranges.push([level.start, i + 1]);
      }
      if (level.resumeQuote) {
        quote = level.resumeQuote;
      }
      i += 1;
      continue;
    }
    i += 1;
  }
  return ranges;
}

/**
 * Blank every object literal that is keyed by locale at its own top level.
 *
 * This replaces a hand-maintained list of table names: a new copy table is
 * stripped automatically, so its own locale entries can never be mistaken for
 * stray hardcoded UI copy, and the list cannot drift out of date.
 */
function stripLocaleKeyedObjects(source) {
  let out = source;
  for (const [start, end] of findLocaleKeyedRanges(source).sort((a, b) => b[0] - a[0])) {
    const block = out.slice(start, end);
    out = out.slice(0, start) + block.replace(/[^\n]/g, " ") + out.slice(end);
  }
  return out;
}

const guardPositionRe = new RegExp(
  `\\b(${GUARDED_OBJECT_KEYS.join("|")})\\s*:\\s*` +
    `|\\b(${GUARDED_CALLS.join("|")})\\s*\\(\\s*` +
    `|\\b(?:const|let|var)\\s+(${GUARDED_ASSIGNMENT_NAMES.join("|")})\\s*(?::[^=;\\n]+)?=\\s*`,
  "g",
);
// Literals are matched on a single line only: a multi-line template literal
// would let one guarded value swallow an unrelated `appendLine` block, and a
// stray apostrophe in a line comment would open a fake string that runs to the
// next quote anywhere in the file.
const regionLiteralRe =
  /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\\n]|\\.)*)`/y;

/**
 * Collect every string literal inside one guarded value, not just the one that
 * immediately follows the key. `message: status.detail ?? 'Sidecar is
 * unavailable.'` is exactly as unlocalized as `message: 'Sidecar is
 * unavailable.'`, and the fallback form is the common one in this codebase.
 * The region stops at the first top-level `,` / `;` / closing bracket, or after
 * four lines, so it cannot wander into unrelated statements.
 */
function collectValueRegionLiterals(source, start) {
  const literals = [];
  let depth = 0;
  let newlines = 0;
  let i = start;
  while (i < source.length && literals.length < 16) {
    const ch = source[i];
    if (ch === "\n") {
      newlines += 1;
      if (newlines > 4) break;
      i += 1;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const lineEnd = source.indexOf("\n", i);
      if (lineEnd === -1) break;
      i = lineEnd;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      regionLiteralRe.lastIndex = i;
      const lm = regionLiteralRe.exec(source);
      if (!lm) break;
      literals.push({ index: i, text: lm[1] ?? lm[2] ?? lm[3] ?? "" });
      i = regionLiteralRe.lastIndex;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) break;
      depth -= 1;
      i += 1;
      continue;
    }
    if (depth === 0 && (ch === "," || ch === ";")) break;
    i += 1;
  }
  return literals;
}

const reportedLiterals = new Set();
let guardedFileCount = 0;
for (const file of walkTsFiles(path.join(ROOT, "extension", "src"))) {
  const rel = path.relative(ROOT, file);
  const cleaned = stripLocaleKeyedObjects(stripBlockComments(fs.readFileSync(file, "utf8")));
  const exempt = EXEMPT_POSITIONS.get(file) ?? new Set();
  guardedFileCount += 1;
  guardPositionRe.lastIndex = 0;
  let pm;
  while ((pm = guardPositionRe.exec(cleaned)) !== null) {
    const position = pm[1] ?? (pm[2] ? `${pm[2]}()` : `${pm[3]} =`);
    if (exempt.has(position)) continue;
    // Skip line comments.
    const lineStart = cleaned.lastIndexOf("\n", pm.index) + 1;
    const prefix = cleaned.slice(lineStart, pm.index);
    if (/^\s*\/\//.test(prefix)) continue;
    for (const literal of collectValueRegionLiterals(cleaned, pm.index + pm[0].length)) {
      const withoutInterp = literal.text.replace(/\$\{[^}]*\}/g, " ");
      if (!(/[A-Za-z]{4,}\s+[A-Za-z]{2,}/.test(withoutInterp) || /\p{Script=Han}/u.test(withoutInterp))) {
        continue;
      }
      const lineNum = cleaned.slice(0, literal.index).split("\n").length;
      const dedupeKey = `${rel}:${lineNum}:${literal.text}`;
      if (reportedLiterals.has(dedupeKey)) continue;
      reportedLiterals.add(dedupeKey);
      errors.push(
        `[hostCommandLiteral] Unlocalized literal in ${rel}:${lineNum} (${position}): ${JSON.stringify(literal.text)}`,
      );
    }
  }
}

// 6. Structural check: every locale-keyed object literal in the extension host
// must carry all eight locales.
//
// The literal guard above blanks exactly these blocks, so a table nobody
// remembered to register would otherwise escape verification entirely while
// still being invisible to the guard. Scanning the same ranges means a new
// table is covered the moment it exists.
function matchStringEnd(source, start) {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === quote) return i + 1;
    if (ch === "\n") return -1;
  }
  return -1;
}

function matchBraceEnd(source, start) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

function parseStringEntries(inner) {
  const map = new Map();
  const re =
    /(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\\n]|\\.)*)`|[A-Za-z_$][\w$]*)\s*:\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\\n]|\\.)*)`)/g;
  let m;
  while ((m = re.exec(inner)) !== null) {
    const key = m[1] ?? m[2] ?? m[3] ?? m[0].match(/^[A-Za-z_$][\w$]*/)[0];
    map.set(key, decodeJsString(m[4] ?? m[5] ?? m[6] ?? ""));
  }
  return map;
}

/** locale → Map(key → string) for a nested table, or locale → string for a flat one. */
function parseLocaleKeyedBlock(block) {
  const byLocale = new Map();
  const headerRe = /['"](zh-CN|en-US|es-ES|fr-FR|de-DE|ja-JP|ko-KR|pt-BR)['"]\s*:\s*/g;
  let hm;
  while ((hm = headerRe.exec(block)) !== null) {
    const valueStart = hm.index + hm[0].length;
    const ch = block[valueStart];
    if (ch === "{") {
      const end = matchBraceEnd(block, valueStart);
      if (end < 0) continue;
      byLocale.set(hm[1], parseStringEntries(block.slice(valueStart + 1, end - 1)));
      headerRe.lastIndex = end;
    } else if (ch === '"' || ch === "'" || ch === "`") {
      const end = matchStringEnd(block, valueStart);
      if (end < 0) continue;
      byLocale.set(hm[1], decodeJsString(block.slice(valueStart + 1, end - 1)));
      headerRe.lastIndex = end;
    }
  }
  return byLocale;
}

function verifyHostLocaleBlock(label, block) {
  const byLocale = parseLocaleKeyedBlock(block);
  if (byLocale.size === 0) return false;
  const missingLocales = allLocales.filter((loc) => !byLocale.has(loc));
  if (missingLocales.length > 0) {
    errors.push(`[hostLocaleBlock] ${label} is missing locale block(s): ${missingLocales.join(", ")}`);
  }
  const zh = byLocale.get("zh-CN");
  const values = [];
  if (zh instanceof Map) {
    for (const [loc, entry] of byLocale) {
      if (!(entry instanceof Map)) continue;
      for (const key of zh.keys()) {
        const value = entry.get(key);
        if (typeof value !== "string" || !value.trim()) {
          errors.push(`[hostLocaleBlock] ${label} missing/empty ${loc} value for key ${JSON.stringify(key)}`);
        } else {
          values.push([loc, key, value]);
        }
      }
    }
  } else {
    for (const [loc, value] of byLocale) {
      if (typeof value !== "string" || !value.trim()) {
        errors.push(`[hostLocaleBlock] ${label} missing/empty ${loc} value`);
      } else {
        values.push([loc, "", value]);
      }
    }
  }
  for (const [loc, key, value] of values) {
    const suffix = key ? ` for ${key}` : "";
    if (loc === "ja-JP" && /[\uac00-\ud7af]/.test(value)) {
      errors.push(`[hostLocaleBlock] ${label} Hangul leaked into ja-JP${suffix}: ${JSON.stringify(value)}`);
    }
    if (LATIN_LOCALES.has(loc) && /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(value)) {
      errors.push(`[hostLocaleBlock] ${label} CJK/Kana/Hangul leaked into ${loc}${suffix}: ${JSON.stringify(value)}`);
    }
  }
  return true;
}

let hostLocaleBlockCount = 0;
for (const file of walkTsFiles(path.join(ROOT, "extension", "src"))) {
  const rel = path.relative(ROOT, file);
  const src = stripBlockComments(fs.readFileSync(file, "utf8"));
  for (const [start, end] of findLocaleKeyedRanges(src)) {
    const line = src.slice(0, start).split("\n").length;
    if (verifyHostLocaleBlock(`${rel}:${line}`, src.slice(start, end))) {
      hostLocaleBlockCount += 1;
    }
  }
}

// ---------------------------------------------------------------------------
// 4. A locale value that is byte-identical to en-US is almost always an
//    untranslated leftover, not a translation.
//
//    This is the mirror image of the cross-script check above: that one catches
//    CJK leaking into a Latin locale, this one catches *English* leaking into
//    every other locale. A presence check cannot see it, because the key is
//    present in all eight locales — it is simply the English string in all of
//    them.
//
//    Two rules, both deliberately narrow, because a false positive here is a
//    gate the team learns to ignore:
//
//      A. A CJK locale may never carry the English string verbatim. CJK scripts
//         have no shared loanwords with English, so the only legitimate
//         exceptions are proper nouns and acronyms, which the allowlist carries.
//      B. An entry identical to en-US in four or more of the seven non-English
//         locales is an English-only entry wearing an eight-locale shape.
//         Genuine loanwords ("Chat", "Code", "Auto") match in at most three of
//         these locales, and a single token is never enough to tell a loanword
//         from a translation, so two tokens are required.
//
//    Long values are out of scope for both rules: model-prompt bodies
//    legitimately stay in one English wording outside Chinese (see the
//    appUiCopy header and the speedTestCopy precedent).
// ---------------------------------------------------------------------------
const CJK_LOCALES = new Set(["zh-CN", "ja-JP", "ko-KR"]);
const CJK_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
const UNTRANSLATED_CJK_MAX_LENGTH = 40;
const UNTRANSLATED_LOCALE_COUNT = 4;
const UNTRANSLATED_MIN_TOKENS = 2;
/** Proper nouns and acronyms that stay Latin in every locale. Add only with a reason. */
const CJK_LATIN_ALLOWLIST = new Set([
  "PDF",
  "GitHub",
  "GitLab",
  "Gitee",
  "Trainer",
  "URL",
  // Model-family and vendor names shown verbatim in the provider dropdown.
  "Anthropic",
  "Gemini",
]);
/**
 * Files whose locale tables are English-first by design: every non-zh locale
 * deliberately resolves to the exact English source string, so an identical
 * value is the intended output rather than a leak. Each entry needs the
 * file's own docblock to say so.
 */
const ENGLISH_FIRST_FILES = new Set([
  path.join(ROOT, "extension", "webview", "src", "lib", "i18n", "segments", "universalLearningPromptCopy.ts"),
]);

/**
 * `{label}: {value}` is a format template, not copy: once the placeholders are
 * removed there is nothing left to translate, and every locale is right to
 * share it.
 */
function hasTranslatableText(value) {
  return /[A-Za-z]{2,}/.test(value.replace(/\{[^{}]*\}/g, ""));
}

function isUntranslatedCjkValue(value, enValue) {
  if (typeof value !== "string" || typeof enValue !== "string") return false;
  if (value !== enValue) return false;
  if (value.length > UNTRANSLATED_CJK_MAX_LENGTH) return false;
  if (!hasTranslatableText(value)) return false;
  if (CJK_SCRIPT_RE.test(value)) return false;
  return !CJK_LATIN_ALLOWLIST.has(value.trim());
}

function verifyUntranslatedValues(label, byLocale) {
  const en = byLocale.get("en-US");
  if (en === undefined) return 0;
  let found = 0;
  const keys = en instanceof Map ? [...en.keys()] : [null];
  for (const key of keys) {
    const enValue = key === null ? en : en.get(key);
    if (typeof enValue !== "string") continue;
    const suffix = key === null ? "" : ` for ${JSON.stringify(key)}`;
    const offenders = [];
    for (const [loc, entry] of byLocale) {
      if (loc === "en-US") continue;
      const value = key === null ? entry : entry instanceof Map ? entry.get(key) : undefined;
      if (typeof value !== "string" || value !== enValue) continue;
      offenders.push(loc);
      if (CJK_LOCALES.has(loc) && isUntranslatedCjkValue(value, enValue)) {
        errors.push(`[untranslatedCjk] ${label} ${loc} value${suffix} is identical to en-US: ${JSON.stringify(value)}`);
        found += 1;
      }
    }
    if (
      offenders.length >= UNTRANSLATED_LOCALE_COUNT &&
      enValue.trim().split(/\s+/).length >= UNTRANSLATED_MIN_TOKENS &&
      hasTranslatableText(enValue) &&
      !CJK_LATIN_ALLOWLIST.has(enValue.trim())
    ) {
      errors.push(
        `[untranslatedEntry] ${label} value${suffix} is identical to en-US in ${offenders.length} locales ` +
          `(${offenders.join(", ")}): ${JSON.stringify(enValue)}`,
      );
      found += 1;
    }
  }
  return found;
}

const CJK_SCAN_ROOTS = [
  path.join(ROOT, "extension", "src"),
  path.join(ROOT, "extension", "webview", "src"),
  path.join(ROOT, "shared", "src"),
  path.join(ROOT, "remote-extension", "src"),
];

let untranslatedCount = 0;
let untranslatedScannedBlockCount = 0;
for (const root of CJK_SCAN_ROOTS) {
  for (const file of walkTsFiles(root)) {
    if (ENGLISH_FIRST_FILES.has(file)) continue;
    const rel = path.relative(ROOT, file);
    const src = stripBlockComments(fs.readFileSync(file, "utf8"));
    for (const [start, end] of findLocaleKeyedRanges(src)) {
      const byLocale = parseLocaleKeyedBlock(src.slice(start, end));
      if (byLocale.size === 0) continue;
      const line = src.slice(0, start).split("\n").length;
      untranslatedCount += verifyUntranslatedValues(`${rel}:${line}`, byLocale);
      untranslatedScannedBlockCount += 1;
    }
  }
}

// ---------------------------------------------------------------------------
// 5. A locale-keyed map that points four or more non-English locales at the
//    same identifier is sharing one copy source. When that source is the
//    English record — the usual shape — those locales are untranslated, and
//    there is no literal here for rules A and B to inspect.
//
//    A locale -> table indirection that names a different table per locale
//    (`copy.ts`) is fine and is not flagged. Only a shared source is.
// ---------------------------------------------------------------------------
const SHARED_LOCALE_SOURCE_COUNT = 4;
const SHARED_LOCALE_SOURCE_RE =
  /['"](zh-CN|en-US|es-ES|fr-FR|de-DE|ja-JP|ko-KR|pt-BR)['"]\s*:\s*([A-Za-z_$][\w$]*)\s*[,}\n]/g;
/**
 * Exemptions, each with its reason. Both are deliberate designs, not leaks.
 */
const SHARED_LOCALE_SOURCE_EXEMPT = new Map([
  [
    path.join(ROOT, "extension", "webview", "src", "lib", "i18n", "segments", "settingsInlineText.ts"),
    "SETTINGS_FALLBACK_LABELS is documented as an English base that all 153 label keys override through localizedSettingsLabels",
  ],
  [
    path.join(ROOT, "extension", "src", "commands", "coachScenarioCommands.ts"),
    "coachScenarioPrompts are model-facing coaching prompt bodies that stay in one English wording outside Chinese by design",
  ],
]);

let sharedLocaleSourceCount = 0;
for (const root of CJK_SCAN_ROOTS) {
  for (const file of walkTsFiles(root)) {
    const exemptReason = SHARED_LOCALE_SOURCE_EXEMPT.get(file);
    const rel = path.relative(ROOT, file);
    const src = stripBlockComments(fs.readFileSync(file, "utf8"));
    const byIdent = new Map();
    SHARED_LOCALE_SOURCE_RE.lastIndex = 0;
    let m;
    while ((m = SHARED_LOCALE_SOURCE_RE.exec(src)) !== null) {
      const locale = m[1];
      if (locale === "en-US") continue;
      const ident = m[2];
      if (!byIdent.has(ident)) byIdent.set(ident, { locales: [], line: src.slice(0, m.index).split("\n").length });
      const entry = byIdent.get(ident);
      if (!entry.locales.includes(locale)) entry.locales.push(locale);
    }
    for (const [ident, entry] of byIdent) {
      if (entry.locales.length < SHARED_LOCALE_SOURCE_COUNT) continue;
      if (exemptReason) continue;
      errors.push(
        `[sharedLocaleSource] ${rel}:${entry.line} ${entry.locales.length} locales share the copy source ${JSON.stringify(ident)} ` +
          `(${entry.locales.join(", ")})`,
      );
      sharedLocaleSourceCount += 1;
    }
  }
}

const uniqueErrors = [...new Set(errors)];

if (uniqueErrors.length > 0) {
  console.error(`i18n completeness gate FAILED with ${uniqueErrors.length} issue(s):`);
  for (const err of uniqueErrors.slice(0, 80)) {
    console.error(`  - ${err}`);
  }
  if (uniqueErrors.length > 80) {
    console.error(`  ... and ${uniqueErrors.length - 80} more.`);
  }
  process.exit(1);
}

console.log(
  `i18n completeness PASS: ${checkedAppKeys.size} appUiCopy call sites (${appUiEntries.size} table entries), ` +
    `${checkedSettingsKeys.size} settingsText call sites (${settingsEntries.size} table entries), ` +
    `${checkedHostKeys.size} hostCommandCopy call sites (${hostCopyEntries.size} table entries + ${LOCALE_KEYED_TABLES.length + 3} localized host/webview tables), ` +
    `${hostLocaleBlockCount} locale-keyed host blocks verified across 8 locales, ` +
    `${guardedFileCount} host files scanned for stray literals, ` +
    `${untranslatedScannedBlockCount} locale-keyed blocks checked for untranslated values, ` +
    `${sharedLocaleSourceCount} shared locale sources, ` +
    `0 missing locales, 0 cross-script leaks, 0 stray host literals.`,
);
