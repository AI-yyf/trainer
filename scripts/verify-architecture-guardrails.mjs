#!/usr/bin/env node
/**
 * Architecture CI Guardrails (Phase 6).
 *
 * Enforces the refactored Vertical Slice + Platform + Contract invariants:
 * 1. Converged `/v1/` OpenAPI contract has <= 60 routes and zero duplicate operations.
 * 2. Generated TypeScript contract (`packages/contract/src/schema.d.ts`) is present.
 * 3. Zero `# type: ignore` comments anywhere in `server/app` or `server/tests`.
 * 4. Removed legacy/high-risk files stay deleted (Cookie vault, headless CDP, python-lsp-server adapter, stale vite.config.js).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

const failures = [];

// 1. OpenAPI v1 route budget & zero overlap
const openApiPath = path.join(repoRoot, 'packages', 'contract', 'openapi.v1.json');
if (!fs.existsSync(openApiPath)) {
  failures.push('Missing packages/contract/openapi.v1.json');
} else {
  const schema = JSON.parse(fs.readFileSync(openApiPath, 'utf8'));
  const paths = schema.paths || {};
  let v1RouteCount = 0;
  const seen = new Set();
  for (const [routePath, methods] of Object.entries(paths)) {
    if (!routePath.startsWith('/v1/')) {
      failures.push(`Non-/v1/ route leaked into v1 contract: ${routePath}`);
      continue;
    }
    for (const method of Object.keys(methods || {})) {
      const key = `${method.toUpperCase()} ${routePath}`;
      if (seen.has(key)) {
        failures.push(`Duplicate /v1/ operation: ${key}`);
      }
      seen.add(key);
      v1RouteCount += 1;
    }
  }
  if (v1RouteCount === 0 || v1RouteCount > 60) {
    failures.push(`Expected 1..60 /v1/ routes, found ${v1RouteCount}`);
  }
}

// 2. Generated TypeScript schema present
const schemaDtsPath = path.join(repoRoot, 'packages', 'contract', 'src', 'schema.d.ts');
if (!fs.existsSync(schemaDtsPath) || fs.statSync(schemaDtsPath).size < 200) {
  failures.push('Missing or empty packages/contract/src/schema.d.ts');
}

// 3. Zero `# type: ignore` in server/app and server/tests
function scanForTypeIgnore(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__pycache__' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanForTypeIgnore(full);
    } else if (entry.name.endsWith('.py')) {
      const text = fs.readFileSync(full, 'utf8');
      if (/#\s*type:\s*ignore\b/.test(text)) {
        failures.push(`Forbidden '# type: ignore' found in ${path.relative(repoRoot, full)}`);
      }
    }
  }
}
scanForTypeIgnore(path.join(repoRoot, 'server', 'app'));
scanForTypeIgnore(path.join(repoRoot, 'server', 'tests'));

// 4. Deleted legacy / high-risk files must never reappear
const forbiddenLegacyFiles = [
  'server/app/features/library/resources/browser_cookies.py',
  'server/app/features/library/resources/browser_fetch.py',
  'server/app/features/library/resources/pdf_viewer.py',
  'server/app/features/workspace/project/analysis_adapter.py',
  'server/app/features/learning/training/course_fork.py',
  'server/app/features/learning/training/course_pack.py',
  'server/app/features/learning/pedagogy/quality.py',
  'server/app/llm/mcp_client.py',
  'server/app/llm/provider/pydantic_ai_lane.py',
  'server/app/llm/provider/pydantic_ai_dispatch.py',
  'server/app/api/routes/session_branch.py',
  'extension/src/pdf/pdfStudyEditorProvider.ts',
  'extension/src/core/webviewBridge.ts',
  'extension/src/core/workbenchPanel.ts',
  'extension/webview/vite.config.js',
  'extension/webview/src/lib/mockData.ts',
  'extension/webview/src/lib/guidedTrainingScenarioPacks.ts',
  'extension/webview/src/components/resources/ResearchBriefLibrary.tsx',
];
for (const rel of forbiddenLegacyFiles) {
  if (fs.existsSync(path.join(repoRoot, rel))) {
    failures.push(`Forbidden legacy file reappeared: ${rel}`);
  }
}

// 5. Strict top-level backend layer boundaries (no upward runtime imports).
// Enforces platform <- core <- features/llm <- api without requiring Python in node-only checks.
const forbiddenUpwardEdges = {
  platform: new Set(['core', 'features', 'llm', 'api', 'main', 'standalone']),
  core: new Set(['features', 'llm', 'api', 'main', 'standalone']),
  features: new Set(['api', 'main', 'standalone']),
  llm: new Set(['api', 'main', 'standalone']),
};

function scanBackendLayerBoundaries(layerName) {
  const layerDir = path.join(repoRoot, 'server', 'app', layerName);
  if (!fs.existsSync(layerDir)) return;
  const forbidden = forbiddenUpwardEdges[layerName];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '__pycache__' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.py')) continue;
      const relFromApp = path.relative(path.join(repoRoot, 'server', 'app'), full).split(path.sep);
      const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
      let inTypeChecking = false;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const indent = line.length - line.trimStart().length;
        if (indent === 0) {
          inTypeChecking = /^if\s+TYPE_CHECKING\s*:/.test(trimmed);
          if (inTypeChecking) continue;
          const absMatch = trimmed.match(/^(?:from|import)\s+app\.([a-zA-Z0-9_]+)/);
          if (absMatch && forbidden.has(absMatch[1])) {
            failures.push(`Forbidden upward import (${layerName} -> ${absMatch[1]}): ${path.relative(repoRoot, full)}:${i + 1}`);
          }
          const relMatch = trimmed.match(/^from\s+(\.+)([a-zA-Z0-9_]*)/);
          if (relMatch) {
            const dots = relMatch[1].length;
            const modHead = relMatch[2];
            const pkgParts = relFromApp.slice(0, -1);
            const up = dots - 1;
            if (up <= pkgParts.length) {
              const targetParts = pkgParts.slice(0, pkgParts.length - up);
              if (modHead) targetParts.push(modHead);
              const targetLayer = targetParts[0];
              if (targetLayer && forbidden.has(targetLayer)) {
                failures.push(`Forbidden upward relative import (${layerName} -> ${targetLayer}): ${path.relative(repoRoot, full)}:${i + 1}`);
              }
            }
          }
        }
      }
    }
  };
  walk(layerDir);
}
for (const layerName of Object.keys(forbiddenUpwardEdges)) {
  scanBackendLayerBoundaries(layerName);
}

// 6. Contract adoption gate: both Extension Host and Webview must actively bind to `packages/contract/src/schema`.
for (const [surfaceName, bridgePath] of [
  ['extension host', 'extension/src/core/v1Contract.ts'],
  ['webview', 'extension/webview/src/lib/v1Contract.ts'],
]) {
  const full = path.join(repoRoot, bridgePath);
  if (!fs.existsSync(full) || !fs.readFileSync(full, 'utf8').includes('packages/contract/src/schema')) {
    failures.push(`Missing active OpenAPI /v1/ contract binding for ${surfaceName}: ${bridgePath}`);
  }
}

// 7. Ban untyped v1Get/Post/Patch/Delete<unknown> in frontend & extension sources.
function scanForUntypedV1Calls(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanForUntypedV1Calls(full);
    } else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      if (/\bv1(?:Get|Post|Patch|Delete)\s*<\s*unknown\s*>/.test(text)) {
        failures.push(`Forbidden untyped v1*<unknown> call found in ${path.relative(repoRoot, full)}`);
      }
    }
  }
}
for (const srcRel of ['extension/src', 'extension/webview/src', 'shared/src']) {
  scanForUntypedV1Calls(path.join(repoRoot, srcRel));
}

// 8. Every /v1/ operation returning application/json 200 must declare a typed schema ($ref or properties).
if (fs.existsSync(openApiPath)) {
  const schema = JSON.parse(fs.readFileSync(openApiPath, 'utf8'));
  for (const [routePath, methods] of Object.entries(schema.paths || {})) {
    for (const [method, op] of Object.entries(methods || {})) {
      const jsonSchema = op?.responses?.['200']?.content?.['application/json']?.schema;
      if (!jsonSchema) continue;
      const hasRef = typeof jsonSchema.$ref === 'string' && jsonSchema.$ref.length > 0;
      const hasTypedProps = jsonSchema.properties && Object.keys(jsonSchema.properties).length > 0;
      const isBareDict = jsonSchema.type === 'object' && !hasRef && !hasTypedProps;
      if (isBareDict) {
        failures.push(`Untyped bare JSON 200 response on ${method.toUpperCase()} ${routePath}`);
      }
    }
  }
}

if (failures.length > 0) {
  console.error('[verify-architecture-guardrails] FAILED:');
  for (const item of failures) {
    console.error(`  - ${item}`);
  }
  process.exit(1);
}

console.log('[verify-architecture-guardrails] OK (v1 contract <= 60 routes, zero # type: ignore, strict layer boundaries, legacy removals intact)');
