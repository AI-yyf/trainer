#!/usr/bin/env node
/**
 * OpenAPI -> TypeScript contract zero-drift gate (Phase 6).
 *
 * `packages/contract/src/schema.d.ts` is generated from
 * `packages/contract/openapi.v1.json` by `openapi-typescript`. Nothing may
 * hand-edit the generated file, and a backend route change that was never
 * regenerated has to fail loudly instead of silently shipping stale types.
 *
 * The generator runs offline out of the repository's own `node_modules`
 * through `process.execPath`, so the gate behaves identically on macOS,
 * Linux and Windows and never needs the network.
 *
 * Usage: node scripts/verify-contract-drift.mjs
 * Exit codes: 0 = zero drift, 1 = drift or missing input.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const openApiPath = path.join(repoRoot, "packages", "contract", "openapi.v1.json");
const schemaPath = path.join(repoRoot, "packages", "contract", "src", "schema.d.ts");
const cliPath = path.join(repoRoot, "node_modules", "openapi-typescript", "bin", "cli.js");

// The generated contract is ~60 KB today; the cap only exists so a runaway
// generator cannot exhaust memory instead of failing.
const MAX_BUFFER = 64 * 1024 * 1024;
const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

function fail(message) {
  process.stderr.write(`[verify-contract-drift] FAILED: ${message}\n`);
  process.exit(1);
}

function normalize(text) {
  // A Windows checkout may rewrite line endings, and the trailing newline is
  // not part of the contract; neither may turn into a false drift report.
  return text.replace(/\r\n/g, "\n").replace(/\n+$/, "\n");
}

function firstDifference(committed, generated) {
  const committedLines = committed.split("\n");
  const generatedLines = generated.split("\n");
  const limit = Math.max(committedLines.length, generatedLines.length);
  for (let index = 0; index < limit; index += 1) {
    if (committedLines[index] !== generatedLines[index]) {
      return {
        line: index + 1,
        committed: committedLines[index] ?? "<end of file>",
        generated: generatedLines[index] ?? "<end of file>",
      };
    }
  }
  return null;
}

for (const [label, target] of [
  ["packages/contract/openapi.v1.json", openApiPath],
  ["packages/contract/src/schema.d.ts", schemaPath],
  ["node_modules/openapi-typescript/bin/cli.js", cliPath],
]) {
  if (!fs.existsSync(target)) {
    fail(`missing ${label}; the contract gate cannot run without it`);
  }
}

const result = spawnSync(process.execPath, [cliPath, openApiPath], {
  cwd: repoRoot,
  encoding: "utf8",
  maxBuffer: MAX_BUFFER,
});

if (result.error) {
  fail(`could not run openapi-typescript: ${result.error.message}`);
}
if (result.status !== 0) {
  fail(`openapi-typescript exited with ${result.status}: ${(result.stderr || "").trim()}`);
}

const committed = normalize(fs.readFileSync(schemaPath, "utf8"));
const generated = normalize(result.stdout || "");

if (committed !== generated) {
  const difference = firstDifference(committed, generated);
  process.stderr.write(
    "[verify-contract-drift] FAILED: packages/contract/src/schema.d.ts drifted from openapi.v1.json\n",
  );
  if (difference) {
    process.stderr.write(`  first difference at line ${difference.line}\n`);
    process.stderr.write(`  committed: ${difference.committed}\n`);
    process.stderr.write(`  generated: ${difference.generated}\n`);
  }
  process.stderr.write(
    "  regenerate with: server/.venv/bin/python scripts/export-openapi-v1.py && " +
      "npx openapi-typescript packages/contract/openapi.v1.json -o packages/contract/src/schema.d.ts\n",
  );
  process.exit(1);
}

const contract = JSON.parse(fs.readFileSync(openApiPath, "utf8"));
const operationCount = Object.values(contract.paths ?? {}).reduce(
  (total, operations) =>
    total + Object.keys(operations ?? {}).filter((key) => HTTP_METHODS.has(key)).length,
  0,
);

process.stdout.write(
  `[verify-contract-drift] OK (schema.d.ts matches openapi.v1.json; ${operationCount} operations)\n`,
);
