#!/usr/bin/env node
// Deterministic zh-keyed copy-table gate.
//
// Most copy tables are typed `Record<ComposerLanguage, …>`, so a locale that
// goes missing fails `tsc`. A handful are not: they key the record by the
// zh-CN source string and carry only the other seven locales, because the call
// sites pass the Chinese source (`copy(language, "打开原文")`).
//
// Those tables have no compile-time protection, and their accessors fall back
// to the key itself (`TABLE[key]?.[language] ?? key`). A missing locale
// therefore does not fall back to English — it silently shows the Chinese
// source string to a learner who reads none. Nothing else catches it: the
// untranslated-value rules compare values against en-US, and a locale that is
// absent has no value to compare.
//
// This gate requires every key in those tables to carry all seven non-Chinese
// locales, so the fallback is never reached in practice.
//
// Run: node scripts/verify-zh-keyed-copy-tables.mjs [--root <dir>]
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Tables keyed by the zh-CN source string, with the seven other locales as
// values. Adding a table here is the only way it gets covered.
const ZH_KEYED_TABLES = [
  ["extension/webview/src/lib/i18n/segments/coachMessagePartsCopy.ts", "COACH_MESSAGE_PARTS_TEXT"],
  ["extension/webview/src/components/settings/telemetrySettingsCopy.ts", "TELEMETRY_SETTINGS_TEXT"],
  ["extension/webview/src/lib/i18n/segments/coachArtifactBlockCopy.ts", "ARTIFACT_BLOCK_TEXT"],
  ["extension/webview/src/lib/i18n/segments/coachArtifactBlockCopy.ts", "ARTIFACT_INLINE_LEAD_TEXT"],
  [
    "extension/webview/src/lib/i18n/segments/universalLearningPromptCopy.ts",
    "TRAINING_FEEDBACK_PROMPT_TEXT",
  ],
];

const REQUIRED_LOCALES = ["en-US", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "pt-BR"];

function resolveRoot(argv) {
  const index = argv.indexOf("--root");
  if (index === -1) return repoRoot;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    process.stderr.write("Zh-keyed copy-table gate: --root needs a directory.\n");
    process.exit(2);
  }
  return path.resolve(value);
}

/** Index of the character after the string literal that starts at `start`. */
function matchStringEnd(text, start) {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    index += 1;
  }
  return -1;
}

/** Index of the brace that closes the one at `openIndex`, skipping strings and comments. */
function matchBraceEnd(text, openIndex) {
  let depth = 0;
  let index = openIndex;
  while (index < text.length) {
    const char = text[index];
    if (char === '"' || char === "'" || char === "`") {
      const end = matchStringEnd(text, index);
      if (end === -1) return -1;
      index = end;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      const newline = text.indexOf("\n", index);
      index = newline === -1 ? text.length : newline + 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      const close = text.indexOf("*/", index + 2);
      index = close === -1 ? text.length : close + 2;
      continue;
    }
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
    index += 1;
  }
  return -1;
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

/**
 * Parse `{ "key": { "locale": "value", … }, … }` starting at the brace.
 * Returns the entries in source order with their line numbers.
 */
function parseKeyedTable(text, openIndex) {
  const closeIndex = matchBraceEnd(text, openIndex);
  if (closeIndex === -1) throw new Error("unbalanced braces");
  const entries = [];
  let index = openIndex + 1;
  while (index < closeIndex) {
    const char = text[index];
    if (char === '"' || char === "'") {
      const keyEnd = matchStringEnd(text, index);
      if (keyEnd === -1) throw new Error("unterminated key string");
      const key = text.slice(index + 1, keyEnd - 1);
      let cursor = keyEnd;
      while (cursor < closeIndex && /\s/.test(text[cursor])) cursor += 1;
      if (text[cursor] !== ":") {
        index = keyEnd;
        continue;
      }
      cursor += 1;
      while (cursor < closeIndex && /\s/.test(text[cursor])) cursor += 1;
      if (text[cursor] !== "{") {
        index = cursor;
        continue;
      }
      const mapEnd = matchBraceEnd(text, cursor);
      if (mapEnd === -1) throw new Error("unbalanced locale map");
      entries.push({
        key,
        line: lineOf(text, index),
        mapStart: cursor,
        mapEnd,
      });
      index = mapEnd + 1;
      continue;
    }
    index += 1;
  }
  return { entries, closeIndex };
}

/** The locale → value pairs inside a `{ "locale": "value", … }` map. */
function parseLocaleMap(text, mapStart, mapEnd) {
  const values = new Map();
  let index = mapStart + 1;
  while (index < mapEnd) {
    const char = text[index];
    if (char === '"' || char === "'") {
      const keyEnd = matchStringEnd(text, index);
      if (keyEnd === -1) break;
      const key = text.slice(index + 1, keyEnd - 1);
      let cursor = keyEnd;
      while (cursor < mapEnd && /\s/.test(text[cursor])) cursor += 1;
      if (text[cursor] !== ":") {
        index = keyEnd;
        continue;
      }
      cursor += 1;
      while (cursor < mapEnd && /\s/.test(text[cursor])) cursor += 1;
      if (text[cursor] !== '"' && text[cursor] !== "'") {
        index = cursor;
        continue;
      }
      const valueEnd = matchStringEnd(text, cursor);
      if (valueEnd === -1) break;
      values.set(key, text.slice(cursor + 1, valueEnd - 1));
      index = valueEnd;
      continue;
    }
    index += 1;
  }
  return values;
}

const root = resolveRoot(process.argv.slice(2));
const findings = [];
const missingTables = [];
let scannedKeys = 0;

for (const [relativeFile, tableName] of ZH_KEYED_TABLES) {
  const absolute = path.join(root, relativeFile);
  if (!existsSync(absolute)) {
    missingTables.push(relativeFile);
    continue;
  }
  const source = readFileSync(absolute, "utf8");
  const declaration = new RegExp(`(?:const|let|var)\\s+${tableName}\\b[^=]*=`);
  const declarationMatch = declaration.exec(source);
  if (!declarationMatch) {
    missingTables.push(`${relativeFile}#${tableName}`);
    continue;
  }
  const openIndex = source.indexOf("{", declarationMatch.index + declarationMatch[0].length);
  if (openIndex === -1) {
    missingTables.push(`${relativeFile}#${tableName}`);
    continue;
  }

  let parsed;
  try {
    parsed = parseKeyedTable(source, openIndex);
  } catch (error) {
    findings.push({
      file: relativeFile,
      line: lineOf(source, openIndex),
      rule: "unparseable-table",
      text: `${tableName}: ${error.message}`,
    });
    continue;
  }

  for (const entry of parsed.entries) {
    scannedKeys += 1;
    const values = parseLocaleMap(source, entry.mapStart, entry.mapEnd);
    for (const locale of REQUIRED_LOCALES) {
      const value = values.get(locale);
      if (typeof value !== "string" || !value.trim()) {
        findings.push({
          file: relativeFile,
          line: entry.line,
          rule: "missing-locale",
          text: `${tableName}[${JSON.stringify(entry.key)}] has no ${locale} value`,
        });
      }
    }
  }
}

if (missingTables.length > 0) {
  process.stderr.write(
    `Zh-keyed copy-table gate failed: ${missingTables.length} declared table(s) are missing.\n`,
  );
  process.stderr.write(
    "A table that no longer exists means the gate stopped covering it. Restore it or update ZH_KEYED_TABLES on purpose.\n",
  );
  for (const missing of missingTables) {
    process.stderr.write(`  ${missing} [missing-table]\n`);
  }
  process.exit(1);
}

if (findings.length > 0) {
  process.stderr.write(
    `Zh-keyed copy-table gate failed: ${findings.length} finding(s).\n`,
  );
  process.stderr.write(
    "These tables fall back to the Chinese source string when a locale is absent, so a gap shows Chinese to a learner who reads none.\n",
  );
  for (const finding of findings) {
    process.stderr.write(`  ${finding.file}:${finding.line} [${finding.rule}] ${finding.text}\n`);
  }
  process.exit(1);
}

process.stdout.write(
  `Zh-keyed copy-table gate passed (${ZH_KEYED_TABLES.length} tables, ${scannedKeys} keys, all ${REQUIRED_LOCALES.length} non-Chinese locales present).\n`,
);
