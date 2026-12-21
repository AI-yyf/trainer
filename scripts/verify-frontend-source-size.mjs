#!/usr/bin/env node
// Frontend source-size ratchet.
//
// `server/tests/test_phase4_backend_consolidation.py` refuses any `server/app`
// module at 2600 lines and pins per-module ceilings for the former monoliths,
// so backend size debt can only shrink. The frontend had no equivalent gate:
// nothing stopped a file from growing, and ten authored files had already
// passed the backend's own ceiling — the largest at 7054 lines.
//
// This gate gives the frontend the same shape, as a ratchet rather than a
// rewrite mandate:
//
//   1. A file that is not listed in the baseline may not reach
//      NEW_FILE_CEILING lines. That is the same 2600 the backend enforces, so
//      a new frontend monolith fails the way a new backend monolith does.
//   2. Files already past that ceiling are recorded in
//      `scripts/frontend-source-size-baseline.json` at their current size.
//      Growing past the recorded ceiling fails.
//   3. A recorded ceiling that sits more than STALE_TOLERANCE lines above
//      reality also fails, and `--update` rewrites the baseline down to the
//      smaller number. Rule 3 is what makes this a ratchet: without it a file
//      could shrink and then creep back to its old ceiling unobserved.
//
// `--update` deliberately cannot raise a ceiling or grandfather a newly
// oversized file. Both of those need a code change, not a baseline edit.
//
// Run: node scripts/verify-frontend-source-size.mjs [--update]
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = path.join(repoRoot, "scripts", "frontend-source-size-baseline.json");

// Authored TypeScript & extension JS roots. Build output is never scanned.
const SCAN_ROOTS = [
  "shared/src",
  "extension/src",
  "extension/webview/src",
  "remote-extension/src",
  "browser-extension",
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

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".css"];

// Mirrors the backend gate: a module at or past 2600 lines is a violation.
const NEW_FILE_CEILING = 2600;

// Deleting a handful of lines is not a refactor, so a small drift must not
// demand a baseline edit. Anything larger means the file really shrank and the
// ceiling has to follow it down.
const STALE_TOLERANCE = 25;

function countLines(text) {
  if (text.length === 0) return 0;
  const parts = text.split(/\r\n|\n|\r/);
  if (parts[parts.length - 1] === "") parts.pop();
  return parts.length;
}

function* walkSourceFiles(absoluteDir, relativeDir) {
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
      if (SKIP_PATHS.has(childRelative)) continue;
      yield* walkSourceFiles(path.join(absoluteDir, entry.name), childRelative);
      continue;
    }
    if (SKIP_PATHS.has(childRelative)) continue;
    if (!SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) continue;
    if (entry.isFile()) {
      yield childRelative;
      continue;
    }
    if (entry.isSymbolicLink()) {
      // A symlinked source file is still authored code. Resolve it so the
      // scan cannot lose coverage by turning a file into a link.
      try {
        if (statSync(path.join(absoluteDir, entry.name)).isFile()) yield childRelative;
      } catch {
        yield childRelative;
      }
    }
  }
}

function readBaseline() {
  if (!existsSync(baselinePath)) {
    return {
      error:
        "scripts/frontend-source-size-baseline.json is missing. Without it every legacy file reads as a new oversized file, which is not what this gate means.",
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(baselinePath, "utf8"));
  } catch (error) {
    return { error: `scripts/frontend-source-size-baseline.json is not valid JSON: ${error.message}` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "scripts/frontend-source-size-baseline.json must contain a JSON object." };
  }
  const unknownKeys = Object.keys(parsed).filter((key) => key !== "legacyCeilings");
  if (unknownKeys.length > 0) {
    // A typo'd key would otherwise leave the gate silently permissive.
    return { error: `scripts/frontend-source-size-baseline.json has unknown key(s): ${unknownKeys.join(", ")}` };
  }
  const ceilings = parsed.legacyCeilings;
  if (ceilings === null || typeof ceilings !== "object" || Array.isArray(ceilings)) {
    return { error: 'scripts/frontend-source-size-baseline.json must define "legacyCeilings" as an object.' };
  }
  for (const [file, ceiling] of Object.entries(ceilings)) {
    if (!Number.isInteger(ceiling) || ceiling <= 0) {
      return { error: `legacyCeilings["${file}"] must be a positive integer line count.` };
    }
    if (path.isAbsolute(file) || file.split("/").includes("..")) {
      return { error: `legacyCeilings["${file}"] must be a repo-relative POSIX path.` };
    }
  }
  return { ceilings };
}

function writeBaseline(ceilings) {
  const ordered = {};
  for (const file of Object.keys(ceilings).sort((left, right) => left.localeCompare(right))) {
    ordered[file] = ceilings[file];
  }
  writeFileSync(baselinePath, `${JSON.stringify({ legacyCeilings: ordered }, null, 2)}\n`, "utf8");
}

function main(argv) {
  const wantsUpdate = argv.includes("--update");
  const unknownFlags = argv.filter((argument) => argument !== "--update");
  if (unknownFlags.length > 0) {
    process.stderr.write(
      `Frontend source size ratchet: unknown argument(s) ${unknownFlags.join(", ")}. Usage: --update\n`,
    );
    return 2;
  }

  const baseline = readBaseline();
  if (baseline.error) {
    process.stderr.write(`Frontend source size ratchet failed: ${baseline.error}\n`);
    return 1;
  }
  const ceilings = baseline.ceilings;

  // A root that disappears is coverage shrinking silently, which is the
  // failure mode this gate exists to prevent. Say so instead of scanning nothing.
  const missingRoots = SCAN_ROOTS.filter((scanRoot) => !existsSync(path.join(repoRoot, scanRoot)));
  if (missingRoots.length > 0) {
    process.stderr.write(
      `Frontend source size ratchet failed: ${missingRoots.length} declared source root(s) are missing.\n`,
    );
    process.stderr.write(
      "A root that no longer exists means the gate stopped covering it. Restore the root or update SCAN_ROOTS on purpose.\n",
    );
    for (const scanRoot of missingRoots) {
      process.stderr.write(`  ${scanRoot} [missing-scan-root]\n`);
    }
    return 1;
  }

  const findings = [];
  const measured = new Map();
  for (const scanRoot of SCAN_ROOTS) {
    for (const relative of walkSourceFiles(path.join(repoRoot, scanRoot), scanRoot)) {
      let lineCount;
      try {
        lineCount = countLines(readFileSync(path.join(repoRoot, relative), "utf8"));
      } catch (error) {
        findings.push({ file: relative, kind: "unreadable-source", detail: error.message });
        continue;
      }
      measured.set(relative, lineCount);
      const ceiling = ceilings[relative];
      if (ceiling === undefined) {
        if (lineCount >= NEW_FILE_CEILING) {
          findings.push({
            file: relative,
            kind: "new-oversized",
            detail: `${lineCount} lines reaches the ${NEW_FILE_CEILING}-line ceiling for files outside the baseline`,
          });
        }
        continue;
      }
      if (lineCount > ceiling) {
        findings.push({
          file: relative,
          kind: "grew",
          detail: `${lineCount} lines exceeds its recorded ceiling of ${ceiling} (+${lineCount - ceiling})`,
        });
        continue;
      }
      if (ceiling - lineCount > STALE_TOLERANCE) {
        findings.push({
          file: relative,
          kind: "stale-ceiling",
          detail: `${lineCount} lines but the baseline still records ${ceiling}; run with --update to tighten it`,
        });
      }
    }
  }

  for (const file of Object.keys(ceilings).sort((left, right) => left.localeCompare(right))) {
    if (measured.has(file)) continue;
    findings.push({
      file,
      kind: "missing-baseline-file",
      detail: `the baseline records a ${ceilings[file]}-line ceiling but the file is not in any scanned root`,
    });
  }

  const tightening = findings.filter((finding) => finding.kind === "stale-ceiling");
  const blocking = findings.filter((finding) => finding.kind !== "stale-ceiling");

  if (wantsUpdate) {
    if (blocking.length > 0) {
      process.stderr.write(
        `Frontend source size ratchet: --update refused, ${blocking.length} finding(s) need a code change.\n`,
      );
      for (const finding of blocking) {
        process.stderr.write(`  ${finding.file} [${finding.kind}] ${finding.detail}\n`);
      }
      process.stderr.write(
        "--update only tightens ceilings that reality already dropped below. Split the file, or revert the growth.\n",
      );
      return 1;
    }
    if (tightening.length === 0) {
      process.stdout.write("Frontend source size ratchet: baseline already matches reality, nothing to tighten.\n");
      return 0;
    }
    const next = { ...ceilings };
    const graduated = [];
    for (const finding of tightening) {
      const currentLines = measured.get(finding.file);
      if (currentLines < NEW_FILE_CEILING) {
        delete next[finding.file];
        graduated.push([finding.file, ceilings[finding.file], currentLines]);
      } else {
        next[finding.file] = currentLines;
      }
    }
    writeBaseline(next);
    process.stdout.write(`Frontend source size ratchet: tightened ${tightening.length} ceiling(s).\n`);
    for (const finding of tightening) {
      const currentLines = measured.get(finding.file);
      if (currentLines < NEW_FILE_CEILING) {
        process.stdout.write(`  ${finding.file} ${ceilings[finding.file]} -> ${currentLines} (graduated below ${NEW_FILE_CEILING})\n`);
      } else {
        process.stdout.write(`  ${finding.file} ${ceilings[finding.file]} -> ${next[finding.file]}\n`);
      }
    }
    return 0;
  }

  if (findings.length > 0) {
    process.stderr.write(`Frontend source size ratchet failed: ${findings.length} finding(s).\n`);
    for (const finding of findings) {
      process.stderr.write(`  ${finding.file} [${finding.kind}] ${finding.detail}\n`);
    }
    if (tightening.length > 0 && blocking.length === 0) {
      process.stderr.write("Only stale ceilings remain; `node scripts/verify-frontend-source-size.mjs --update` fixes them.\n");
    }
    return 1;
  }

  const baselineTotal = Object.values(ceilings).reduce((sum, value) => sum + value, 0);
  process.stdout.write(
    `Frontend source size ratchet passed (${measured.size} files across ${SCAN_ROOTS.length} source roots; ` +
      `${Object.keys(ceilings).length} legacy ceilings holding ${baselineTotal} lines, 0 new oversized files, 0 stale ceilings).\n`,
  );
  return 0;
}

process.exit(main(process.argv.slice(2)));
