#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function resolveRoot(argv) {
  const index = argv.indexOf("--root");
  if (index === -1) return repoRoot;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    process.stderr.write("Copy-vocabulary gate: --root needs a directory.\n");
    process.exit(2);
  }
  return path.resolve(value);
}

const root = resolveRoot(process.argv.slice(2));

// Every learner-facing source tree, not a hand-picked list of directories. A
// list of paths silently stops covering new components: a banned term could
// re-enter through `components/coach` or a new host copy table and CI would
// still report green.
const SCAN_ROOTS = [
  "extension/webview/src",
  "extension/src",
  "shared/src",
  "remote-extension/src",
  "browser-extension",
];

const BANNED_TERMS = [
  { term: "练习记录确认", regex: /练习记录确认/g },
  { term: "到期队列", regex: /到期队列/g },
  { term: "事件账本", regex: /事件账本/g },
  { term: "能力投影", regex: /能力投影/g },
  { term: "计划修订号", regex: /计划修订号/g },
  { term: "候选卡库", regex: /候选卡库/g },
  { term: "训练卡库", regex: /训练卡库/g },
  { term: "确认入库", regex: /确认入库/g },
  { term: "后续和回看", regex: /后续和回看/g },
  { term: "UI proxy", regex: /\bUI proxy\b/g },
  { term: "event ledger", regex: /\bevent ledger\b/gi },
  { term: "skill projection", regex: /\bskill projection\b/gi },
  { term: "plan revision", regex: /\bplan revision\b/gi },
  { term: "candidate library", regex: /\bcandidate library\b/gi },
  { term: "chunk anchor", regex: /¶chunk:/g },
];

// Internal evidence-basis enum values must never reach learner-visible copy.
// They are only legitimate where they are a data contract with the sidecar,
// which is a short, explicit list: anything else that mentions them is a bug.
const COPY_ONLY_BANNED_TERMS = [
  { term: "insufficient_evidence", regex: /\binsufficient_evidence\b/g },
  { term: "no_recall_evidence", regex: /\bno_recall_evidence\b/g },
];

const DATA_CONTRACT_FILES = new Set([
  // `evidenceBasis` type union and the comparison that branches on it.
  "extension/webview/src/components/training/TrainingWorkbenchView.tsx",
  // The shared `ReviewQueueItem.evidenceBasis` contract mirrored from the sidecar.
  "shared/src/models.ts",
]);

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs"]);

// Built output that lives inside a scanned root. `browser-extension/sidepanel`
// is the compiled webview bundle synced in by scripts/sync-browser-sidepanel.mjs
// and is gitignored; scanning it would flag minified build artifacts.
const SKIP_DIRECTORIES = new Set(["node_modules", "dist", "bundled"]);
const SKIP_PATHS = new Set([
  "browser-extension/sidepanel",
  "browser-extension/shared.js",
  "browser-extension/background.js",
  "browser-extension/content-selection.js",
  "browser-extension/pdf-float.js",
  "browser-extension/popup/popup.js",
]);

function collectFiles(targetPath) {
  const full = path.join(root, targetPath);
  // Tolerant on purpose: this is also the recursion step, and a directory that
  // disappears between readdir and the recursive call is a race, not a
  // configuration error. Declared roots are validated separately below.
  if (!fs.existsSync(full)) return [];
  const stat = fs.statSync(full);
  if (stat.isFile()) return [full];
  const entries = fs.readdirSync(full, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const child = path.join(full, entry.name);
    if (entry.isDirectory()) {
      const rel = path.relative(root, child).split(path.sep).join("/");
      if (SKIP_DIRECTORIES.has(entry.name) || SKIP_PATHS.has(rel)) continue;
      files.push(...collectFiles(rel));
    } else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name))) {
      const rel = path.relative(root, child).split(path.sep).join("/");
      if (SKIP_PATHS.has(rel)) continue;
      files.push(child);
    }
  }
  return files;
}

/**
 * Replace JS/TS line and block comments with spaces/newlines while preserving
 * line numbers so violations report exact file:line coordinates without false
 * positives on internal engineering comments.
 */
function stripCommentsPreserveLines(source) {
  let out = "";
  let i = 0;
  const n = source.length;
  let quote = null;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : "";
    if (quote) {
      out += ch;
      if (ch === "\\" && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      out += "  ";
      i += 2;
      while (i < n && source[i] !== "\n") {
        out += " ";
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out += "  ";
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        out += source[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      if (i < n) {
        out += "  ";
        i += 2;
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

// A declared root that is missing — or that no longer holds any code — is the
// one failure this gate must never swallow: it would report green while having
// scanned nothing, and a banned term could re-enter through the renamed or
// emptied tree with CI still passing. Coverage is therefore checked per root
// before any term is looked for, and the per-root counts are printed so a
// reviewer can see what was actually covered.
const coverageProblems = [];
const filesByRoot = new Map();
for (const target of SCAN_ROOTS) {
  const full = path.join(root, target);
  if (!fs.existsSync(full)) {
    coverageProblems.push(`declared scan root is missing: ${target}`);
    filesByRoot.set(target, []);
    continue;
  }
  const collected = collectFiles(target);
  if (collected.length === 0) {
    coverageProblems.push(
      `declared scan root holds no ${[...CODE_EXTENSIONS].join("/")} files: ${target}`,
    );
  }
  filesByRoot.set(target, collected);
}

const files = Array.from(new Set(SCAN_ROOTS.flatMap((target) => filesByRoot.get(target) ?? [])));
const violations = [];

for (const file of files) {
  const rel = path.relative(root, file).split(path.sep).join("/");
  const raw = fs.readFileSync(file, "utf8");
  const clean = stripCommentsPreserveLines(raw);
  const lines = clean.split("\n");
  const activeTerms = DATA_CONTRACT_FILES.has(rel)
    ? BANNED_TERMS
    : [...BANNED_TERMS, ...COPY_ONLY_BANNED_TERMS];
  lines.forEach((line, index) => {
    for (const { term, regex } of activeTerms) {
      regex.lastIndex = 0;
      if (regex.test(line)) {
        violations.push(`${rel}:${index + 1}: banned learner-visible term "${term}" -> ${line.trim()}`);
      }
    }
  });
}

if (coverageProblems.length > 0 || violations.length > 0) {
  console.error("[verify-copy-vocabulary] FAIL");
  for (const problem of coverageProblems) {
    console.error(`  ${problem}`);
  }
  if (coverageProblems.length > 0) {
    console.error("  A missing or emptied root means this gate would report green while scanning nothing.");
  }
  for (const v of violations) {
    console.error(`  ${v}`);
  }
  process.exit(1);
}

const coverage = SCAN_ROOTS.map((target) => `${target}=${filesByRoot.get(target)?.length ?? 0}`).join(" ");
console.log(`[verify-copy-vocabulary] OK scanned ${files.length} files, 0 banned-term violations`);
console.log(`[verify-copy-vocabulary] coverage ${coverage}`);
