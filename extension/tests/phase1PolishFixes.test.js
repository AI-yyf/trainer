'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');

test('isUsableLocalDataDirectory is pure read-only and rejects URLs and files', () => {
  const { isUsableLocalDataDirectory } = require('../dist/extension/src/core/sidecarDataDirHelpers.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-datadir-'));
  try {
    const missingNested = path.join(tmp, 'does-not-exist', 'nested');
    assert.equal(isUsableLocalDataDirectory(missingNested), true);
    assert.equal(fs.existsSync(missingNested), false);

    const filePath = path.join(tmp, 'not-a-dir.txt');
    fs.writeFileSync(filePath, 'x');
    assert.equal(isUsableLocalDataDirectory(filePath), false);
    assert.equal(isUsableLocalDataDirectory('https://example.com/data'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('bootstrapWorkbench CSS import order matches styles/manifest.json verbatim', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(REPO, 'extension/webview/src/styles/manifest.json'), 'utf8'),
  );
  const bootstrapSrc = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/bootstrapWorkbench.tsx'),
    'utf8',
  );
  assert.match(bootstrapSrc, /import\s+"\.\/styles\/index";/);
  const stylesIndexSrc = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/styles/index.ts'),
    'utf8',
  );
  const imported = Array.from(
    stylesIndexSrc.matchAll(/import\s+"\.\/((?:tokens|primitives|features)\/[^"]+\.css)";/g),
    (m) => `styles/${m[1]}`,
  );
  assert.deepEqual(
    imported,
    manifest.map((entry) => entry.file),
  );
});

test('sidecarProcessManager, chromeSidePanelTransport, autoSync, and UI polish contracts hold', () => {
  const sidecarMgr = fs.readFileSync(
    path.join(REPO, 'extension/src/core/sidecarProcessManager.ts'),
    'utf8',
  );
  assert.match(sidecarMgr, /async stop\(internalRetry = false\)/);
  assert.match(sidecarMgr, /this\.terminatingPromise && this\.terminatingChild === child/);
  assert.match(sidecarMgr, /this\.clearPidRecord\(child\.pid\);\s+this\.updateStatus/);
  assert.doesNotMatch(
    sidecarMgr.slice(sidecarMgr.indexOf('getManagedDataFolderSnapshot'), sidecarMgr.indexOf('configureManagedDataFolder')),
    /mkdirSync/,
  );

  const bootstrapSrc = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/lib/sidepanel/bootstrapAndEvents.ts'),
    'utf8',
  );
  const streamRunnerSrc = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/lib/sidepanel/streamRunner.ts'),
    'utf8',
  );
  assert.equal((bootstrapSrc.match(/state\.sessionSwitchEpoch !== owningEpoch/g) || []).length, 2);
  assert.match(streamRunnerSrc, /if \(state\.sessionSwitchEpoch !== forkEpoch\) return false;/);

  const autoSync = fs.readFileSync(
    path.join(REPO, 'browser-extension/src/background/autoSync.ts'),
    'utf8',
  );
  assert.match(autoSync, /AUTO_SYNC_DEFERRED_ALARM/);
  const bg = fs.readFileSync(path.join(REPO, 'browser-extension/src/background/index.ts'), 'utf8');
  assert.match(bg, /alarm\?\.name === AUTO_SYNC_DEFERRED_ALARM/);

  const sanitizer = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/lib/htmlSanitizer.ts'),
    'utf8',
  );
  for (const tag of ['template', 'noscript', 'noembed', 'noframes', 'xmp']) {
    assert.match(sanitizer, new RegExp(`"${tag}"`));
  }

  const imgAttach = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/lib/imageAttachments.ts'),
    'utf8',
  );
  assert.match(imgAttach, /browser-sidepanel/);

  const captureDialog = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/components/resources/ResourceCaptureDialog.tsx'),
    'utf8',
  );
  assert.match(captureDialog, /app-shell-overlay__close"[^>]*disabled=\{busy\}/);

  const composer = fs.readFileSync(
    path.join(REPO, 'extension/webview/src/components/composer/CoachComposer.tsx'),
    'utf8',
  );
  assert.match(composer, /aria-selected=\{index === activeMentionIndex\}/);
  assert.match(composer, /useModalFocus\(\{\s*containerRef: lightboxRef/);

  const pdfHtml =
    fs.readFileSync(path.join(REPO, 'extension/src/features/pdf/pdfjsViewerHtml.ts'), 'utf8') +
    fs.readFileSync(path.join(REPO, 'extension/src/features/pdf/pdfjsViewerScript.ts'), 'utf8') +
    fs.readFileSync(path.join(REPO, 'extension/src/features/pdf/pdfjsViewerCaptureScript.ts'), 'utf8');
  assert.match(pdfHtml, /font-src \$\{options\.cspSource\} data: blob:;/);
  assert.match(pdfHtml, /catch\s*(\(_?err\))?\s*\{\s*if \(token === searchToken\)/);
  assert.match(pdfHtml, /item\.end > hitStart && item\.start < hitEnd/);
});
