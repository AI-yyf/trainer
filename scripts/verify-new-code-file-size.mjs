#!/usr/bin/env node
/**
 * New-code file-size guardrail (Phase 6).
 *
 * The refactor contract is "new code is at most 400 lines per file". The
 * existing ratchets only stop monoliths at 2600 lines, so nothing prevented a
 * brand new 1500-line module. This gate closes that hole across every authored
 * source root, backend and frontend alike:
 *
 *   1. A file that is not recorded in `scripts/source-file-size-baseline.json`
 *      may not exceed NEW_CODE_CEILING lines. New code has to be split.
 *   2. A recorded file may not grow past its recorded ceiling.
 *   3. A recorded ceiling that sits more than STALE_TOLERANCE lines above
 *      reality fails, and `--update` rewrites it downwards. Without rule 3 a
 *      file could shrink and then creep back to its old ceiling unobserved.
 *   4. Files this refactor itself added above the ceiling are listed in
 *      `refactorDebt`. They are capped like any other recorded file and stay
 *      visible in review until they are split, at which point the entry has to
 *      be removed on purpose.
 *
 * `--update` can only tighten. `--bootstrap` writes the very first baseline
 * and refuses to run once that file exists, so the gate can never grandfather
 * a newly oversized file.
 *
 * Usage: node scripts/verify-new-code-file-size.mjs [--update | --bootstrap]
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = path.join(repoRoot, "scripts", "source-file-size-baseline.json");

const NEW_CODE_CEILING = 400;
const STALE_TOLERANCE = 25;

const SCAN_ROOTS = [
  "server/app",
  "server/tests",
  "shared/src",
  "extension/src",
  "extension/webview/src",
  "remote-extension/src",
  "browser-extension",
];

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  ".venv",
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

const SOURCE_EXTENSIONS = [".py", ".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".css"];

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
    return { missing: true };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(baselinePath, "utf8"));
  } catch (error) {
    return { error: `scripts/source-file-size-baseline.json is not valid JSON: ${error.message}` };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "scripts/source-file-size-baseline.json must contain a JSON object." };
  }
  const unknownKeys = Object.keys(parsed).filter(
    (key) => key !== "ceiling" && key !== "ceilings" && key !== "refactorDebt",
  );
  if (unknownKeys.length > 0) {
    return { error: `scripts/source-file-size-baseline.json has unknown key(s): ${unknownKeys.join(", ")}` };
  }
  if (parsed.ceiling !== NEW_CODE_CEILING) {
    return {
      error:
        `scripts/source-file-size-baseline.json records ceiling ${JSON.stringify(parsed.ceiling)}, ` +
        `but this gate enforces ${NEW_CODE_CEILING}. Change both on purpose or neither.`,
    };
  }
  const ceilings = parsed.ceilings;
  if (ceilings === null || typeof ceilings !== "object" || Array.isArray(ceilings)) {
    return { error: 'scripts/source-file-size-baseline.json must define "ceilings" as an object.' };
  }
  for (const [file, ceiling] of Object.entries(ceilings)) {
    if (!Number.isInteger(ceiling) || ceiling <= NEW_CODE_CEILING) {
      return {
        error: `ceilings["${file}"] must be an integer above ${NEW_CODE_CEILING}; a file at or under the ceiling needs no entry.`,
      };
    }
    if (path.isAbsolute(file) || file.split("/").includes("..")) {
      return { error: `ceilings["${file}"] must be a repo-relative POSIX path.` };
    }
  }
  const debt = parsed.refactorDebt ?? {};
  if (debt === null || typeof debt !== "object" || Array.isArray(debt)) {
    return { error: 'scripts/source-file-size-baseline.json must define "refactorDebt" as an object.' };
  }
  for (const [file, reason] of Object.entries(debt)) {
    if (typeof reason !== "string" || reason.trim().length === 0) {
      return { error: `refactorDebt["${file}"] must carry a non-empty reason.` };
    }
  }
  return { ceilings, debt };
}

function writeBaseline(ceilings, debt) {
  const ordered = {};
  for (const file of Object.keys(ceilings).sort((left, right) => left.localeCompare(right))) {
    ordered[file] = ceilings[file];
  }
  const orderedDebt = {};
  for (const file of Object.keys(debt).sort((left, right) => left.localeCompare(right))) {
    orderedDebt[file] = debt[file];
  }
  const payload = { ceiling: NEW_CODE_CEILING, ceilings: ordered, refactorDebt: orderedDebt };
  writeFileSync(baselinePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function measure() {
  const measured = new Map();
  for (const scanRoot of SCAN_ROOTS) {
    for (const relative of walkSourceFiles(path.join(repoRoot, scanRoot), scanRoot)) {
      let lineCount;
      try {
        lineCount = countLines(readFileSync(path.join(repoRoot, relative), "utf8"));
      } catch {
        continue;
      }
      measured.set(relative, lineCount);
    }
  }
  return measured;
}

function main(argv) {
  const wantsBootstrap = argv.includes("--bootstrap");
  const wantsUpdate = argv.includes("--update");
  const unknownFlags = argv.filter((argument) => argument !== "--bootstrap" && argument !== "--update");
  if (unknownFlags.length > 0 || (wantsBootstrap && wantsUpdate)) {
    process.stderr.write(
      `New-code file-size guardrail: bad arguments ${argv.join(" ")}. Usage: [--update | --bootstrap]\n`,
    );
    return 2;
  }

  const missingRoots = SCAN_ROOTS.filter((scanRoot) => !existsSync(path.join(repoRoot, scanRoot)));
  if (missingRoots.length > 0) {
    process.stderr.write(
      `New-code file-size guardrail failed: ${missingRoots.length} declared source root(s) are missing.\n`,
    );
    for (const scanRoot of missingRoots) {
      process.stderr.write(`  ${scanRoot} [missing-scan-root]\n`);
    }
    return 1;
  }

  const measured = measure();

  if (wantsBootstrap) {
    if (existsSync(baselinePath)) {
      process.stderr.write(
        "New-code file-size guardrail: --bootstrap refused, scripts/source-file-size-baseline.json already exists.\n" +
          "Bootstrapping again would grandfather every file that is oversized today.\n",
      );
      return 1;
    }
    const ceilings = {};
    for (const [file, lineCount] of measured) {
      if (lineCount > NEW_CODE_CEILING) ceilings[file] = lineCount;
    }
    writeBaseline(ceilings, {});
    process.stdout.write(
      `New-code file-size guardrail: bootstrapped ${Object.keys(ceilings).length} ceiling(s) from ${measured.size} scanned files.\n`,
    );
    return 0;
  }

  const baseline = readBaseline();
  if (baseline.missing) {
    process.stderr.write(
      "New-code file-size guardrail failed: scripts/source-file-size-baseline.json is missing.\n" +
        "Without it every existing file reads as new oversized code. Create it once with --bootstrap.\n",
    );
    return 1;
  }
  if (baseline.error) {
    process.stderr.write(`New-code file-size guardrail failed: ${baseline.error}\n`);
    return 1;
  }

  const { ceilings, debt } = baseline;
  const findings = [];

  for (const [file, lineCount] of measured) {
    const ceiling = ceilings[file];
    if (ceiling === undefined) {
      if (lineCount > NEW_CODE_CEILING) {
        findings.push({
          file,
          kind: "new-oversized",
          detail: `${lineCount} lines exceeds the ${NEW_CODE_CEILING}-line ceiling for new code; split it`,
        });
      }
      continue;
    }
    if (lineCount > ceiling) {
      findings.push({
        file,
        kind: "grew",
        detail: `${lineCount} lines exceeds its recorded ceiling of ${ceiling} (+${lineCount - ceiling})`,
      });
      continue;
    }
    if (ceiling - lineCount > STALE_TOLERANCE) {
      findings.push({
        file,
        kind: "stale-ceiling",
        detail: `${lineCount} lines but the baseline still records ${ceiling}; run with --update to tighten it`,
      });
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

  for (const file of Object.keys(debt).sort((left, right) => left.localeCompare(right))) {
    if (!Object.prototype.hasOwnProperty.call(ceilings, file)) {
      findings.push({
        file,
        kind: "debt-cleared",
        detail: "listed as refactor debt but no longer above the ceiling; remove the refactorDebt entry",
      });
    }
  }

  const tightening = findings.filter((finding) => finding.kind === "stale-ceiling");
  const blocking = findings.filter((finding) => finding.kind !== "stale-ceiling");

  if (wantsUpdate) {
    if (blocking.length > 0) {
      process.stderr.write(
        `New-code file-size guardrail: --update refused, ${blocking.length} finding(s) need a code change.\n`,
      );
      for (const finding of blocking) {
        process.stderr.write(`  ${finding.file} [${finding.kind}] ${finding.detail}\n`);
      }
      return 1;
    }
    if (tightening.length === 0) {
      process.stdout.write("New-code file-size guardrail: baseline already matches reality, nothing to tighten.\n");
      return 0;
    }
    const next = { ...ceilings };
    const graduated = [];
    for (const finding of tightening) {
      const currentLines = measured.get(finding.file);
      if (currentLines <= NEW_CODE_CEILING) {
        delete next[finding.file];
        graduated.push([finding.file, ceilings[finding.file], currentLines]);
      } else {
        next[finding.file] = currentLines;
      }
    }
    writeBaseline(next, debt);
    for (const [file, before, after] of graduated) {
      process.stdout.write(`  ${file} ${before} -> ${after} (graduated to new-code ceiling)\n`);
    }
    process.stdout.write(`New-code file-size guardrail: tightened ${tightening.length} ceiling(s).\n`);
    return 0;
  }

  if (findings.length > 0) {
    process.stderr.write(`New-code file-size guardrail failed: ${findings.length} finding(s).\n`);
    for (const finding of findings) {
      process.stderr.write(`  ${finding.file} [${finding.kind}] ${finding.detail}\n`);
    }
    if (tightening.length > 0 && blocking.length === 0) {
      process.stderr.write("Only stale ceilings remain; `node scripts/verify-new-code-file-size.mjs --update` fixes them.\n");
    }
    return 1;
  }

  const debtFiles = Object.keys(debt);
  process.stdout.write(
    `New-code file-size guardrail passed (${measured.size} files across ${SCAN_ROOTS.length} source roots; ` +
      `${Object.keys(ceilings).length} recorded ceilings, 0 new oversized files, ` +
      `${debtFiles.length} refactor-debt file(s) capped).\n`,
  );
  return 0;
}

process.exit(main(process.argv.slice(2)));
