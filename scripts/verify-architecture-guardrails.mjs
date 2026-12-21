#!/usr/bin/env node
/**
 * Architecture CI Guardrails (Phase 4 / Phase 6).
 *
 * Enforces the refactored Vertical Slice + Platform + Contract invariants:
 * 1. Converged `/v1/` OpenAPI contract has <= 60 routes and zero duplicate operations.
 * 2. Generated TypeScript contract (`packages/contract/src/schema.d.ts`) is present.
 * 3. Zero `# type: ignore` comments anywhere in `server/app` or `server/tests`.
 * 4. Removed legacy/high-risk files stay deleted.
 * 5. Strict backend layer boundaries across ALL indentation levels (incl. importlib/optional_import).
 * 6. Active OpenAPI /v1/ contract bindings on Extension Host and Webview.
 * 7. Zero untyped v1*<unknown|any> calls across all TS/JS source roots.
 * 8. Every /v1/ 200 application/json response declares a typed schema.
 * 9. Zero empty-shell `server/app/features/<slice>/router.py` routers.
 * 10. Anti-line-packing: no >240-char single-line import/export lists, no Python `;` multi-statements.
 * 11. Zero non-/v1/ legacy sidecar route literals in client/preview code.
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
  'server/app/features/learning/training/subject_taxonomy.py',
  'server/app/features/providers/router.py',
  'server/app/llm/mcp_client.py',
  'server/app/llm/provider/pydantic_ai_lane.py',
  'server/app/llm/provider/pydantic_ai_dispatch.py',
  'server/app/api/routes/session_branch.py',
  'server/app/api/routes/browser_chat.py',
  'server/app/api/routes/browser_chat_ops.py',
  'server/app/api/_singleflight.py',
  'server/app/api/_helpers.py',
  'server/app/api/training_skill_evidence.py',
  'server/app/api/training_card_identity.py',
  'extension/src/pdf/pdfStudyEditorProvider.ts',
  'extension/src/core/webviewBridge.ts',
  'extension/src/core/workbenchPanel.ts',
  'extension/webview/vite.config.js',
  'extension/webview/src/lib/mockData.ts',
  'extension/webview/src/lib/guidedTrainingScenarioPacks.ts',
  'extension/webview/src/components/resources/ResearchBriefLibrary.tsx',
  'extension/webview/src/app/useWorkbenchState.ts',
  'extension/webview/src/app/hooks/useAppRuntimeHooks.tsx',
  'extension/webview/src/features/coach/coachUiStore.ts',
  'extension/src/host/sidebarCommandDispatch.ts',
  'extension/src/host/editorPanelMessageRouter.ts',
  'browser-extension/background/autoSync.js',
  'browser-extension/background/autoSyncStream.js',
  'browser-extension/background/pageAndCookies.js',
  'browser-extension/background/pairingAndDiscovery.js',
  'browser-extension/background/queueAndCapture.js',
  'browser-extension/background/relayAndCommands.js',
  'extension/webview/src/styles.css',
  'extension/webview/src/styles/sections',
  'extension/webview/src/styles/sections/message-bubble-refinement-pass-premium-surfaces-calmer-hierarchy.css',
  'extension/webview/src/styles/sections/settings-ia-rebuild-status-summary-bar-section-anchors.css',
  'extension/webview/src/styles/sections/resources-workbench-w1-collapsesection-collections-row.css',
  'extension/webview/src/styles/sections/plan-view-staging-w3-w1-stage-collapsesections-with-the.css',
  'extension/webview/src/styles/sections/plan-stage-learning-materials-f1-training-card-mismatch-recovery-f2.css',
];
for (const rel of forbiddenLegacyFiles) {
  if (fs.existsSync(path.join(repoRoot, rel))) {
    failures.push(`Forbidden legacy file reappeared: ${rel}`);
  }
}

// 5. Strict backend layer boundaries across ALL indentation levels (no upward runtime imports).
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
      let typeCheckIndent = null;
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const indent = line.length - line.trimStart().length;
        if (typeCheckIndent !== null && indent <= typeCheckIndent) {
          typeCheckIndent = null;
        }
        if (/^if\s+TYPE_CHECKING\s*:/.test(trimmed)) {
          typeCheckIndent = indent;
          continue;
        }
        if (typeCheckIndent !== null) continue;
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
        const dynMatch = trimmed.match(/\b(?:importlib\.import_module|optional_import)\s*\(\s*["']app\.([a-zA-Z0-9_]+)/);
        if (dynMatch && forbidden.has(dynMatch[1])) {
          failures.push(`Forbidden upward dynamic import (${layerName} -> ${dynMatch[1]}): ${path.relative(repoRoot, full)}:${i + 1}`);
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

// 7. Ban untyped v1Get/Post/Put/Patch/Delete/FetchJson<unknown|any> across all TS/JS roots.
function scanForUntypedV1Calls(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanForUntypedV1Calls(full);
    } else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
      const text = fs.readFileSync(full, 'utf8');
      if (/\bv1(?:Get|Post|Put|Patch|Delete|FetchJson)\s*<\s*(?:unknown|any)\s*>/.test(text)) {
        failures.push(`Forbidden untyped v1*<unknown|any> call found in ${path.relative(repoRoot, full)}`);
      }
    }
  }
}
for (const srcRel of [
  'extension/src',
  'extension/webview/src',
  'shared/src',
  'browser-extension/src',
  'remote-extension/src',
]) {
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

// 9. Zero empty-shell feature routers under server/app/features/*/router.py
const featuresDir = path.join(repoRoot, 'server', 'app', 'features');
if (fs.existsSync(featuresDir)) {
  for (const entry of fs.readdirSync(featuresDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const routerFile = path.join(featuresDir, entry.name, 'router.py');
    if (!fs.existsSync(routerFile)) continue;
    const text = fs.readFileSync(routerFile, 'utf8');
    if (!/(?:@router\.(?:get|post|put|patch|delete|api_route)\b|\brouter\.add_api_route\b)/.test(text)) {
      failures.push(`Empty-shell feature router found: ${path.relative(repoRoot, routerFile)}`);
    }
  }
}

// 10. Anti-line-packing guardrail (zero grandfathered exemptions)
function stripPythonStringsAndComments(source) {
  const out = [];
  let i = 0;
  let quote = null;
  let triple = false;
  while (i < source.length) {
    const ch = source[i];
    if (quote) {
      if (ch === '\n') {
        out.push('\n');
        i += 1;
        continue;
      }
      if (ch === '\\' && i + 1 < source.length) {
        if (source[i + 1] === '\n') out.push('\n');
        i += 2;
        continue;
      }
      if (triple && source.slice(i, i + 3) === quote.repeat(3)) {
        quote = null;
        triple = false;
        i += 3;
        continue;
      }
      if (!triple && ch === quote) {
        quote = null;
        i += 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      if (source.slice(i, i + 3) === ch.repeat(3)) {
        quote = ch;
        triple = true;
        i += 3;
      } else {
        quote = ch;
        triple = false;
        i += 1;
      }
      continue;
    }
    out.push(ch);
    i += 1;
  }
  return out.join('');
}

function scanAntiLinePacking(dir, { checkPythonSemicolons }) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '__pycache__' || entry.name.startsWith('.')) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanAntiLinePacking(full, { checkPythonSemicolons });
      continue;
    }
    if (!/\.(?:py|ts|tsx)$/.test(entry.name)) continue;
    const relPath = path.relative(repoRoot, full).split(path.sep).join('/');
    const text = fs.readFileSync(full, 'utf8');
    const lines = text.split(/\r?\n/);
    let packedCount = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (
        line.length > 240 &&
        /^\s*(?:import\s+\{[^}]+\}|export\s+\{[^}]+\}|from\s+\S+\s+import\s+.+)/.test(line)
      ) {
        packedCount += 1;
        failures.push(`Packed single-line import/export (>240 chars): ${relPath}:${i + 1}`);
      }
    }
    void packedCount;
    if (checkPythonSemicolons && entry.name.endsWith('.py')) {
      const codeOnlyLines = stripPythonStringsAndComments(text).split(/\r?\n/);
      for (let i = 0; i < codeOnlyLines.length; i += 1) {
        const trimmed = codeOnlyLines[i].trim();
        if (trimmed && trimmed.includes(';')) {
          failures.push(`Python semicolon multi-statement line: ${relPath}:${i + 1}`);
        }
      }
    }
  }
}

for (const rel of ['server/app', 'extension/src', 'extension/webview/src', 'shared/src', 'remote-extension/src', 'browser-extension/src']) {
  scanAntiLinePacking(path.join(repoRoot, rel), { checkPythonSemicolons: rel === 'server/app' });
}
scanAntiLinePacking(path.join(repoRoot, 'server/tests'), { checkPythonSemicolons: true });

// 11. Zero non-/v1/ legacy sidecar route literals across clients and preview harness.
function stripJsCommentsPreserveStrings(source) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    out += ch;
    i += 1;
  }
  return out;
}

const LEGACY_CLIENT_ROUTE_RE =
  /(?:["'`]|\$\{[^}]+\})\/(?:(?:session|turn|stream|training|evidence|memory|user|goal|task|evaluate|provider|sandbox|resource|resources|library|browser|telemetry|skill|insights|project|plan|proactive|learning)\/|workspace\/(?:authority|identity|adoption-job|project-provisioning|classify|discovery|remote|study|projects|roots)\b|(?<![A-Za-z0-9_])(?:health|snapshot|turn)(?=["'`?]))/g;

function scanForLegacyClientRoutes(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scanForLegacyClientRoutes(full);
    } else if (/\.(?:ts|tsx|js|mjs)$/.test(entry.name)) {
      const relPath = path.relative(repoRoot, full);
      const stripped = stripJsCommentsPreserveStrings(fs.readFileSync(full, 'utf8'));
      const lines = stripped.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (/^\s*(?:import\b|export\b[^=]*\bfrom\b|\}\s*from\b)/.test(line)) continue;
        if (line.includes('vscode://')) continue;
        LEGACY_CLIENT_ROUTE_RE.lastIndex = 0;
        let match;
        while ((match = LEGACY_CLIENT_ROUTE_RE.exec(line)) !== null) {
          const idx = match.index;
          const prefix = line.slice(Math.max(0, idx - 3), idx);
          if (prefix === '/v1') continue;
          failures.push(`Forbidden legacy non-/v1/ sidecar route in ${relPath}:${i + 1}: ${match[0]}`);
        }
      }
    }
  }
}

for (const rel of ['extension/src', 'extension/webview/src', 'browser-extension/src', 'extension/webview/preview']) {
  scanForLegacyClientRoutes(path.join(repoRoot, rel));
}

// 12. Enforce single-track public /v1/ mounting in v1_internal_dispatch.py and admission.py.
const internalDispatchPath = path.join(repoRoot, 'server/app/api/v1_internal_dispatch.py');
if (fs.existsSync(internalDispatchPath)) {
  const codeOnly = stripPythonStringsAndComments(fs.readFileSync(internalDispatchPath, 'utf8'));
  if (/\bapp\.include_router\s*\(/.test(codeOnly)) {
    failures.push('server/app/api/v1_internal_dispatch.py must not call app.include_router (mount legacy routers on internal_api_app only).');
  }
  if (/\bLEGACY_BROWSER_LANE_PATHS\b/.test(codeOnly)) {
    failures.push('server/app/api/v1_internal_dispatch.py must not define LEGACY_BROWSER_LANE_PATHS.');
  }
}

const admissionPath = path.join(repoRoot, 'server/app/api/admission.py');
if (fs.existsSync(admissionPath)) {
  const admissionSrc = fs.readFileSync(admissionPath, 'utf8');
  const admissionLines = admissionSrc.split(/\r?\n/);
  const quotedRouteRe = /["'](\/[^"'\s]*)["']/g;
  for (let i = 0; i < admissionLines.length; i += 1) {
    const rawLine = admissionLines[i];
    const hashIdx = rawLine.indexOf('#');
    const codePart = hashIdx >= 0 ? rawLine.slice(0, hashIdx) : rawLine;
    quotedRouteRe.lastIndex = 0;
    let m;
    while ((m = quotedRouteRe.exec(codePart)) !== null) {
      const literal = m[1];
      if (literal === '/') continue;
      if (!literal.startsWith('/v1/')) {
        failures.push(`Retired non-/v1/ route literal in server/app/api/admission.py:${i + 1}: ${literal}`);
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

console.log('[verify-architecture-guardrails] OK (v1 contract <= 60 routes, zero # type: ignore, deep layer boundaries, zero empty routers, anti-line-packing, zero legacy client routes, single-track /v1 public surface, legacy removals intact)');
