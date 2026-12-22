#!/usr/bin/env node
/**
 * Copies the canonical `shared/src/modelSpecs.json` into the Python sidecar
 * package at `server/app/llm/provider/model_specs.json`.
 */
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(repoRoot, "shared", "src", "modelSpecs.json");
const targetPath = path.join(repoRoot, "server", "app", "llm", "provider", "model_specs.json");

if (!fs.existsSync(sourcePath)) {
  process.stderr.write(`[sync-model-specs] FAILED: missing ${sourcePath}\n`);
  process.exit(1);
}

const raw = fs.readFileSync(sourcePath, "utf8");
JSON.parse(raw);
fs.mkdirSync(path.dirname(targetPath), { recursive: true });
fs.writeFileSync(targetPath, raw, "utf8");
process.stdout.write(`[sync-model-specs] OK (${path.relative(repoRoot, targetPath)})\n`);
