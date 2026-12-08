#!/usr/bin/env node
/**
 * Syntax-check all tracked Node automation, verification, and packaging scripts
 * (`scripts/*.{mjs,cjs,js}` and `extension/scripts/*.{mjs,cjs,js}`) using
 * `node --check`. Runs inside `npm run check` so release/E2E script syntax
 * regressions are caught immediately during normal PR/push CI instead of only
 * inside tag release workflows.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");

const SCRIPT_DIRS = ["scripts", path.join("extension", "scripts")];
const JS_EXTS = new Set([".mjs", ".cjs", ".js"]);

function collectScripts(relDir) {
  const absDir = path.join(repoRoot, relDir);
  if (!fs.existsSync(absDir)) {
    return [];
  }
  const files = [];
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.isFile() && JS_EXTS.has(path.extname(entry.name))) {
      files.push(path.join(relDir, entry.name));
    }
  }
  return files.sort();
}

const targets = SCRIPT_DIRS.flatMap(collectScripts);
const failures = [];

for (const relPath of targets) {
  const absPath = path.join(repoRoot, relPath);
  const res = spawnSync(process.execPath, ["--check", absPath], {
    encoding: "utf8",
  });
  if (res.status !== 0) {
    failures.push({
      file: relPath,
      output: (res.stderr || res.stdout || `exit code ${res.status}`).trim(),
    });
  }
}

if (failures.length > 0) {
  console.error(`[verify-script-syntax] FAIL (${failures.length}/${targets.length} script(s) failed syntax check):`);
  for (const failure of failures) {
    console.error(`- ${failure.file}:\n${failure.output}`);
  }
  process.exit(1);
}

console.log(`[verify-script-syntax] OK (${targets.length} scripts syntax-checked across ${SCRIPT_DIRS.length} roots)`);
