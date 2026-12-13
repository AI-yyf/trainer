'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');

test('extension manifest uses lazy activationEvents instead of onStartupFinished', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'extension', 'package.json'), 'utf8'),
  );
  const events = pkg.activationEvents || [];
  assert.equal(events.includes('onStartupFinished'), false);
  assert.equal(events.includes('onView:trainer.sidebar'), true);
  assert.equal(events.includes('onCustomEditor:trainer.pdfViewer'), true);
  assert.equal(events.includes('onUri'), true);
});

test('extension activate() defers sidecar startup until a Trainer surface or command runs', () => {
  const extSource = fs.readFileSync(
    path.join(repoRoot, 'extension', 'src', 'extension.ts'),
    'utf8',
  );
  assert.equal(/rehydrateWorkbenchRuntime\([^)]*ensureSidecar:\s*true/.test(extSource), false);
  assert.equal(extSource.includes('ensureSidecarOnSurfaceOpen'), true);

  const bridgeSource = fs.readFileSync(
    path.join(repoRoot, 'extension', 'src', 'host', 'workbenchSidebarController.ts'),
    'utf8',
  );
  assert.equal(bridgeSource.includes('onFirstSurfaceOpen'), true);

  const panelSource = fs.readFileSync(
    path.join(repoRoot, 'extension', 'src', 'host', 'workbenchEditorPanel.ts'),
    'utf8',
  );
  assert.equal(panelSource.includes('onFirstSurfaceOpen'), true);
});
