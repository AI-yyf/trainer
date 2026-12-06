#!/usr/bin/env node
// Deterministic webview visible-copy gate.
//
// The i18n completeness gate guards the host (`extension/src`) against stray
// hardcoded learner-visible copy and verifies every registered copy table for
// all eight locales. Neither rule reaches copy that is written straight into a
// webview component: a JSX text node, a visible prop with a literal value, or a
// destructured prop whose default is a sentence. Such a string renders in the
// learner's language only by accident — it renders in whatever language it was
// written in, for every learner.
//
// The rule is deliberately narrow so the team does not learn to ignore it:
// a value counts as copy only when it contains CJK, or when it reads as a
// sentence (capitalised, three or more words, only prose punctuation). An
// identifier, a path, a CSS class, a filename and a generic type argument are
// all left alone.
//
// One shape gets its own, looser word floor. A `?? "…"` fallback is the last
// thing a learner sees when the server sent no title, and a card title is
// routinely two words ("Theory drill"), so the three-word floor missed every
// restored training card. Measured against this repository the two-word floor
// reports nothing, so it costs no signal anywhere else.
//
// A single line can opt out with a trailing `i18n-exempt: <reason>` comment.
//
// Run: node scripts/verify-webview-visible-copy.mjs [--root <dir>]
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const SCAN_ROOTS = ["extension/webview/src"];

const SKIP_DIR_NAMES = new Set(["node_modules", "dist", ".git", "coverage", "out", "tmp"]);

// Props whose value is put in front of a learner.
const VISIBLE_NAMES = [
  "title",
  "aria-label",
  "aria-description",
  "aria-placeholder",
  "placeholder",
  "alt",
  "label",
  "tooltip",
  "aria-valuetext",
  "confirmLabel",
  "cancelLabel",
  "emptyText",
  "helperText",
  "description",
  "heading",
  "subtitle",
  "fallbackLabel",
];

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;
// Anything that makes a fragment code rather than prose.
const CODE_SYMBOLS = /[;{}()=<>&|`$\\]|\b=>\b/;
const PROSE_ONLY = /^[A-Za-z0-9'’,.:!?…\- ]+$/;
const EXEMPT_MARKER = "i18n-exempt:";

function resolveRoot(argv) {
  const index = argv.indexOf("--root");
  if (index === -1) return repoRoot;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    process.stderr.write("Webview visible-copy gate: --root needs a directory.\n");
    process.exit(2);
  }
  return path.resolve(value);
}

/** A value counts as learner-visible copy, not as an identifier or a path. */
function looksLikeCopy(value) {
  const trimmed = value.trim();
  if (trimmed.length < 3) return false;
  if (CODE_SYMBOLS.test(trimmed)) return false;
  if (CJK.test(trimmed)) return true;
  if (!/^[A-Z]/.test(trimmed)) return false;
  if (!PROSE_ONLY.test(trimmed)) return false;
  const words = trimmed.split(/\s+/).filter(Boolean);
  return words.length >= 3 && trimmed.length >= 12;
}

/**
 * The `??` fallback shape. Same prose test as `looksLikeCopy`, but two words
 * are enough: a hardcoded fallback title is short by nature, and the longer
 * floor is exactly what let four English training-card titles through.
 */
function looksLikeShortCopy(value) {
  const trimmed = value.trim();
  if (trimmed.length < 8) return false;
  if (CODE_SYMBOLS.test(trimmed)) return false;
  if (CJK.test(trimmed)) return true;
  if (!/^[A-Z]/.test(trimmed)) return false;
  if (!PROSE_ONLY.test(trimmed)) return false;
  return trimmed.split(/\s+/).filter(Boolean).length >= 2;
}

function stripComments(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/[^\n]*/g, (match, prefix) => prefix + " ".repeat(match.length - prefix.length));
}

function* walkFiles(absoluteDir, relativeDir) {
  let entries;
  try {
    entries = readdirSync(absoluteDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const childRelative = `${relativeDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      yield* walkFiles(path.join(absoluteDir, entry.name), childRelative);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!entry.name.endsWith(".tsx")) continue;
    if (/\.(test|spec)\.tsx$/.test(entry.name)) continue;
    yield { absolute: path.join(absoluteDir, entry.name), relative: childRelative };
  }
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

const root = resolveRoot(process.argv.slice(2));
const findings = [];
const missingRoots = SCAN_ROOTS.filter((scanRoot) => {
  try {
    readdirSync(path.join(root, scanRoot));
    return false;
  } catch {
    return true;
  }
});
let scannedFiles = 0;

const nameAlternation = VISIBLE_NAMES.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
// `name="literal"` in JSX and `name = "literal"` as a destructured default are
// the same shape; `\s*` covers both. The brace forms are the expression cases.
const propPatterns = [
  new RegExp(`\\b(${nameAlternation})\\s*=\\s*"([^"]{2,})"`, "g"),
  new RegExp(`\\b(${nameAlternation})\\s*=\\s*\\{\\s*'([^']{2,})'\\s*\\}`, "g"),
  new RegExp(`\\b(${nameAlternation})\\s*=\\s*\\{\\s*\`([^\`]{2,})\`\\s*\\}`, "g"),
];
const jsxTextPattern = />([^<>{}]+)</g;
// Copy returned from a helper and rendered through an expression (`{statusText}`)
// never appears as a JSX text node, so it needs its own shape. Measured against
// this repository it produces no findings; it exists because the DOCX preview
// status line leaked exactly this way.
const returnPatterns = [
  /\breturn\s+"([^"]{3,})"/g,
  /\breturn\s+'([^']{3,})'/g,
  /=>\s*"([^"]{3,})"/g,
  /=>\s*'([^']{3,})'/g,
];
// `value ?? "English"` is the fallback a learner reads when the server sent
// nothing. It never appears as a prop default or a return, so it needs its own
// shape, and it uses the two-word floor.
const coalescePatterns = [/\?\?\s*"([^"]{2,})"/g, /\?\?\s*'([^']{2,})'/g];

for (const scanRoot of SCAN_ROOTS) {
  if (missingRoots.includes(scanRoot)) continue;
  for (const { absolute, relative } of walkFiles(path.join(root, scanRoot), scanRoot)) {
    scannedFiles += 1;
    const raw = readFileSync(absolute, "utf8");
    const exemptLines = new Set();
    raw.split("\n").forEach((line, index) => {
      if (line.includes(EXEMPT_MARKER)) exemptLines.add(index + 1);
    });
    const source = stripComments(raw);

    for (const pattern of propPatterns) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(source)) !== null) {
        const line = lineOf(source, match.index);
        if (exemptLines.has(line)) continue;
        if (!looksLikeCopy(match[2])) continue;
        findings.push({
          file: relative,
          line,
          rule: "visible-prop",
          text: match[2].trim(),
        });
      }
    }

    jsxTextPattern.lastIndex = 0;
    let match;
    while ((match = jsxTextPattern.exec(source)) !== null) {
      const line = lineOf(source, match.index);
      if (exemptLines.has(line)) continue;
      if (!looksLikeCopy(match[1])) continue;
      findings.push({
        file: relative,
        line,
        rule: "jsx-text",
        text: match[1].trim(),
      });
    }

    for (const pattern of returnPatterns) {
      pattern.lastIndex = 0;
      while ((match = pattern.exec(source)) !== null) {
        const line = lineOf(source, match.index);
        if (exemptLines.has(line)) continue;
        if (!looksLikeCopy(match[1])) continue;
        findings.push({
          file: relative,
          line,
          rule: "returned-literal",
          text: match[1].trim(),
        });
      }
    }

    for (const pattern of coalescePatterns) {
      pattern.lastIndex = 0;
      while ((match = pattern.exec(source)) !== null) {
        const line = lineOf(source, match.index);
        if (exemptLines.has(line)) continue;
        if (!looksLikeShortCopy(match[1])) continue;
        findings.push({
          file: relative,
          line,
          rule: "coalesce-fallback",
          text: match[1].trim(),
        });
      }
    }
  }
}

if (missingRoots.length > 0) {
  process.stderr.write(
    `Webview visible-copy gate failed: ${missingRoots.length} declared source root(s) are missing.\n`,
  );
  for (const scanRoot of missingRoots) {
    process.stderr.write(`  ${scanRoot} [missing-scan-root]\n`);
  }
  process.exit(1);
}

if (findings.length > 0) {
  const seen = new Set();
  const unique = findings.filter((finding) => {
    const key = `${finding.file}:${finding.line}:${finding.rule}:${finding.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  process.stderr.write(
    `Webview visible-copy gate failed: ${unique.length} hardcoded learner-visible string(s).\n`,
  );
  process.stderr.write(
    "Move the string into an i18n segment and resolve it from the learner's language, or mark the line with an `i18n-exempt: <reason>` comment.\n",
  );
  for (const finding of unique) {
    process.stderr.write(`  ${finding.file}:${finding.line} [${finding.rule}] ${JSON.stringify(finding.text)}\n`);
  }
  process.exit(1);
}

process.stdout.write(
  `Webview visible-copy gate passed (${scannedFiles} tsx files in ${SCAN_ROOTS.length} source root(s), 0 hardcoded learner-visible strings).\n`,
);
