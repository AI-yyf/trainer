import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extensionRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(extensionRoot, '..');
const require = createRequire(import.meta.url);
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

test('extension manifest declares limited untrustedWorkspaces capability and zero runtime dependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.capabilities?.untrustedWorkspaces?.supported, 'limited');
  assert.deepEqual(pkg.dependencies ?? {}, {});
});

test('pdfjsViewer resolves staged dist/pdfjs assets cleanly in an isolated directory with no node_modules', () => {
  const { resolvePdfJsAssets } = loadWithVscodeMock(
    path.join(extensionRoot, 'dist', 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.js'),
    {},
  );
  const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-pdf-isolated-'));
  try {
    const pdfjsDir = path.join(isolatedRoot, 'dist', 'pdfjs');
    fs.mkdirSync(pdfjsDir, { recursive: true });
    fs.copyFileSync(
      path.join(extensionRoot, 'dist', 'pdfjs', 'pdf.mjs'),
      path.join(pdfjsDir, 'pdf.mjs'),
    );
    fs.copyFileSync(
      path.join(extensionRoot, 'dist', 'pdfjs', 'pdf.worker.mjs'),
      path.join(pdfjsDir, 'pdf.worker.mjs'),
    );
    const assets = resolvePdfJsAssets(isolatedRoot);
    assert.equal(assets.available, true);
    assert.equal(assets.pdfjsModulePath, path.join(pdfjsDir, 'pdf.mjs'));
    assert.equal(assets.workerPath, path.join(pdfjsDir, 'pdf.worker.mjs'));
  } finally {
    fs.rmSync(isolatedRoot, { recursive: true, force: true });
  }
});

test('compiled extension dist has zero unbundled external runtime requires', async () => {
  const { verifyPackage } = await import('../scripts/verify-package.mjs');
  const report = verifyPackage({ extensionDir: extensionRoot, repoRoot });
  assert.deepEqual(report.externalRuntimeRequires, []);
  const missingDist = report.missingRequiredPaths.filter((item) =>
    item.relativePath.startsWith('dist/'),
  );
  assert.deepEqual(missingDist, []);
});

test('verify-release-artifacts browser capture check matches .vscodeignore (no duplicate sidepanel/)', async () => {
  const {
    BROWSER_CAPTURE_REQUIRED_ENTRIES,
    inspectBrowserCaptureVsixContents,
  } = await import('../scripts/bundle-browser-capture.mjs');
  const expectedWithoutSidepanel = BROWSER_CAPTURE_REQUIRED_ENTRIES
    .filter((rel) => !rel.startsWith('sidepanel/'))
    .map((rel) => `browser-capture/${rel}`);
  const entryNames = expectedWithoutSidepanel.map((rel) => `extension/${rel}`);
  const report = inspectBrowserCaptureVsixContents({
    entryNames,
    bundleEntries: expectedWithoutSidepanel,
  });
  assert.deepEqual(report.errors, []);
});

test('zero-caller Phase 4/5 dead facade files stay deleted', () => {
  for (const rel of [
    'extension/src/host/l10n.ts',
    'extension/webview/src/platform/queryClient.ts',
    'extension/webview/src/platform/i18n.ts',
    'extension/webview/src/styles/tailwind.css',
  ]) {
    assert.equal(fs.existsSync(path.join(repoRoot, rel)), false, `${rel} should stay removed`);
  }
});
