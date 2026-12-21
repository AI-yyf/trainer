#!/usr/bin/env node
// Deterministic stale-source-artifact gate.
//
// A stray `tsc` run without `--noEmit` drops compiled output beside the
// authored TypeScript sources. Rollup cannot statically analyse a CommonJS
// artifact's named exports, so the next build fails with a message that names
// a symbol instead of the file (`SUPPORTED_LANGUAGES is not exported`) while
// the real cause sits one directory away. This gate names the file.
//
// The rule only fires when an emitted artifact shadows an authored source of
// the same basename. Hand-written JavaScript is fine — `extension/tests`,
// `e2e`, `scripts` and `browser-extension` are authored in JavaScript on
// purpose — and so is a hand-written ambient declaration such as
// `types/prismjs.d.ts`, which has no sibling implementation to shadow.
//
// Run: node scripts/verify-no-stale-source-artifacts.mjs [--root <dir>]
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Roots that hold authored code. Build output is never scanned.
const SCAN_ROOTS = [
  "shared/src",
  "extension/src",
  "extension/webview/src",
  "remote-extension/src",
  "browser-extension",
  "extension/tests",
  "e2e",
  "scripts",
];

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "bundled",
  "__pycache__",
  "coverage",
  "test-results",
  "playwright-report",
  "out",
  "tmp",
]);

// Generated build outputs under browser-extension/ (sidepanel Vite bundle and
// compiled MV3 bundles from browser-extension/src/).
const SKIP_PATHS = new Set([
  "browser-extension/sidepanel",
  "browser-extension/shared.js",
  "browser-extension/background.js",
  "browser-extension/content-selection.js",
  "browser-extension/pdf-float.js",
  "browser-extension/popup/popup.js",
]);

// Authored TypeScript extensions that a stale artifact can shadow.
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"];

// Emitted artifacts, longest suffix first so `foo.d.ts.map` is not read as a
// bare `.map` and `foo.d.ts` is not read as an authored `.ts`.
const ARTIFACT_SUFFIXES = [
  { suffix: ".d.ts.map", rule: "emit-residue" },
  { suffix: ".js.map", rule: "emit-residue" },
  { suffix: ".d.ts", rule: "emit-residue" },
  { suffix: ".jsx", rule: "shadowing-js" },
  { suffix: ".mjs", rule: "shadowing-js" },
  { suffix: ".cjs", rule: "shadowing-js" },
  { suffix: ".js", rule: "shadowing-js" },
];

function resolveRoot(argv) {
  const index = argv.indexOf("--root");
  if (index === -1) {
    return repoRoot;
  }
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    process.stderr.write("Stale source artifact gate: --root needs a directory.\n");
    process.exit(2);
  }
  return path.resolve(value);
}

function* walkDirectories(absoluteDir, relativeDir) {
  let entries;
  try {
    entries = readdirSync(absoluteDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  yield { relativeDir, entries };
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (SKIP_DIR_NAMES.has(entry.name)) continue;
    const childRelative = `${relativeDir}/${entry.name}`;
    if (SKIP_PATHS.has(childRelative)) continue;
    yield* walkDirectories(path.join(absoluteDir, entry.name), childRelative);
  }
}

const root = resolveRoot(process.argv.slice(2));
const violations = [];
// A declared root that disappears is coverage shrinking silently, which is the
// failure mode this gate exists to prevent. Say so instead of scanning nothing.
const missingRoots = SCAN_ROOTS.filter((scanRoot) => !existsSync(path.join(root, scanRoot)));
let scannedFiles = 0;
let scannedDirectories = 0;

for (const scanRoot of SCAN_ROOTS) {
  if (missingRoots.includes(scanRoot)) continue;
  for (const { relativeDir, entries } of walkDirectories(
    path.join(root, scanRoot),
    scanRoot,
  )) {
    scannedDirectories += 1;
    const names = entries
      .filter((entry) => {
        if (!entry.isFile() && !entry.isSymbolicLink()) return false;
        return !SKIP_PATHS.has(`${relativeDir}/${entry.name}`);
      })
      .map((entry) => entry.name);
    scannedFiles += names.length;
    const present = new Set(names);

    for (const name of names) {
      const artifact = ARTIFACT_SUFFIXES.find(({ suffix }) => name.endsWith(suffix));
      if (!artifact) continue;
      const base = name.slice(0, -artifact.suffix.length);
      if (!base) continue;
      const shadowed = SOURCE_EXTENSIONS.filter((extension) =>
        present.has(`${base}${extension}`),
      );
      if (shadowed.length === 0) continue;
      violations.push({
        file: `${relativeDir}/${name}`,
        rule: artifact.rule,
        shadowed: shadowed.map((extension) => `${base}${extension}`),
      });
    }
  }
}

if (missingRoots.length > 0) {
  process.stderr.write(
    `Stale source artifact gate failed: ${missingRoots.length} declared source root(s) are missing.\n`,
  );
  process.stderr.write(
    "A root that no longer exists means the gate stopped covering it. Restore the root or update SCAN_ROOTS on purpose.\n",
  );
  for (const scanRoot of missingRoots) {
    process.stderr.write(`  ${scanRoot} [missing-scan-root]\n`);
  }
  process.exit(1);
}

if (violations.length > 0) {
  process.stderr.write(
    `Stale source artifact gate failed: ${violations.length} finding(s).\n`,
  );
  process.stderr.write(
    "A compiled artifact sits beside the authored source it shadows. Delete the artifact; the source is the truth.\n",
  );
  for (const violation of violations) {
    process.stderr.write(
      `  ${violation.file} [${violation.rule}] shadows ${violation.shadowed.join(", ")}\n`,
    );
  }
  process.exit(1);
}

process.stdout.write(
  `Stale source artifact gate passed (${scannedFiles} files across ${scannedDirectories} directories in ${SCAN_ROOTS.length} source roots, 0 shadowing artifacts).\n`,
);
