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

if (failures.length > 0) {
  console.error('[verify-architecture-guardrails] FAILED:');
  for (const item of failures) {
    console.error(`  - ${item}`);
  }
  process.exit(1);
}

console.log('[verify-architecture-guardrails] OK (v1 contract <= 60 routes, zero # type: ignore, legacy removals intact)');
