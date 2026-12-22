#!/usr/bin/env node
/**
 * Zero-drift gate for the canonical model spec table shared between
 * TypeScript (`shared/src/modelSpecs.json`) and Python
 * (`server/app/llm/provider/model_specs.json`).
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(repoRoot, "shared", "src", "modelSpecs.json");
const targetPath = path.join(repoRoot, "server", "app", "llm", "provider", "model_specs.json");

function fail(message) {
  process.stderr.write(`[verify-model-specs-sync] FAILED: ${message}\n`);
  process.exit(1);
}

function normalize(text) {
  return text.replace(/\r\n/g, "\n").replace(/\n+$/, "\n");
}

for (const [label, target] of [
  ["shared/src/modelSpecs.json", sourcePath],
  ["server/app/llm/provider/model_specs.json", targetPath],
]) {
  if (!fs.existsSync(target)) {
    fail(`missing ${label}; run: node scripts/sync-model-specs.mjs`);
  }
}

const sourceRaw = normalize(fs.readFileSync(sourcePath, "utf8"));
const targetRaw = normalize(fs.readFileSync(targetPath, "utf8"));
if (sourceRaw !== targetRaw) {
  fail("server/app/llm/provider/model_specs.json drifted from shared/src/modelSpecs.json; run: node scripts/sync-model-specs.mjs");
}

const parsed = JSON.parse(sourceRaw);
const specs = Array.isArray(parsed.specs) ? parsed.specs : [];
if (parsed.schemaVersion !== 1 || specs.length === 0) {
  fail("invalid modelSpecs.json schemaVersion or empty specs");
}

const ids = new Set();
for (const spec of specs) {
  if (!spec || typeof spec.id !== "string" || !spec.id.trim()) {
    fail("every spec must have a non-empty string id");
  }
  if (ids.has(spec.id)) {
    fail(`duplicate spec id: ${spec.id}`);
  }
  ids.add(spec.id);
  if (spec.confidence !== "official" && spec.confidence !== "inferred") {
    fail(`invalid confidence on spec ${spec.id}`);
  }
  if (typeof spec.source !== "string" || !spec.source.trim()) {
    fail(`missing source on spec ${spec.id}`);
  }
  new RegExp(spec.pattern, "i");
}

process.stdout.write(
  `[verify-model-specs-sync] OK (${specs.length} specs in sync across TS and Python)\n`,
);
