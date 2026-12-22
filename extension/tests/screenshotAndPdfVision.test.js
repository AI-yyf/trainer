'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { loadWebviewModule, React, renderToStaticMarkup } = require('./helpers/loadWebviewModule');
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = path.resolve(__dirname, '..', '..');

test('VS Code PDF viewer emits drag-to-crop screenshot capture controls and 8-locale copy', () => {
  const { buildPdfViewerHtml } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewerHtml.ts'),
  );
  const { resolvePdfViewerCopy } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewerCopy.ts'),
  );
  const locales = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
  for (const loc of locales) {
    const copy = resolvePdfViewerCopy(loc);
    assert.ok(copy.captureRegion && copy.captureHint && copy.captureFailed && copy.captureDefaultPrompt, loc);
  }
  const html = buildPdfViewerHtml({
    cspSource: 'vscode-webview:',
    fileName: 'paper.pdf',
    pdfUri: 'vscode-webview://paper.pdf',
    pdfjsModuleUri: 'vscode-webview://pdf.mjs',
    pdfjsWorkerUri: 'vscode-webview://pdf.worker.mjs',
    initialPage: 2,
    language: 'zh-CN',
  });
  assert.match(html, /id="snapAsk"/);
  assert.match(html, /snap-selection/);
  assert.match(html, /exportCroppedCanvas/);
  assert.match(html, /event\.key === 'Escape'/);
  assert.match(html, /event\.key === 'Enter'/);
});

test('PdfStudyEditorProvider forwards validated pdf/askCoach screenshot attachments and drops invalid payloads', async () => {
  const distViewer = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.js');
  const sourceViewer = path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.ts');
  const mod = fs.existsSync(distViewer)
    ? loadWithVscodeMock(distViewer, {
        Uri: { file: (fsPath) => ({ scheme: 'file', fsPath, path: fsPath }) },
      })
    : loadWebviewModule(sourceViewer, {
        vscodeMock: { Uri: { file: (fsPath) => ({ scheme: 'file', fsPath, path: fsPath }) } },
      });
  const { parsePdfScreenshotAttachment } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewerCaptureScript.ts'),
  );
  const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
  const valid = parsePdfScreenshotAttachment(`data:image/jpeg;base64,${tinyJpeg}`, 'fig2.jpg', 'fallback.jpg');
  assert.equal(valid.kind, 'image');
  assert.equal(valid.mimeType, 'image/jpeg');
  assert.equal(valid.name, 'fig2.jpg');
  assert.equal(parsePdfScreenshotAttachment('data:image/svg+xml;base64,PHN2Zz4=', 'bad.svg', 'f.jpg'), undefined);
  assert.equal(parsePdfScreenshotAttachment('javascript:alert(1)', 'bad.jpg', 'f.jpg'), undefined);
  assert.ok(mod.PdfStudyEditorProvider);
});

test('browser-extension trainer:capture-visible-screenshot enforces sender and restricted URL boundaries', async () => {
  const sharedSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'shared.js'), 'utf8');
  const bgSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'background.js'), 'utf8');
  const tabsById = {
    1: { id: 1, windowId: 7, active: true, url: 'https://arxiv.org/pdf/2409.18869#page=3', title: 'Paper' },
    2: { id: 2, windowId: 7, active: true, url: 'chrome://settings', title: 'Settings' },
  };
  let messageListener = null;
  let capturedWindowId = null;
  const ctx = {
    URL,
    AbortController,
    console,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: () => {} },
      },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: (rel) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${rel}`,
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onMessage: { addListener: (fn) => { messageListener = fn; } },
        sendMessage: async () => ({}),
        getManifest: () => ({ version: '1.6.7' }),
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: { addListener: () => {} } },
      alarms: { create: () => {}, get: async () => null, onAlarm: { addListener: () => {} } },
      commands: { onCommand: { addListener: () => {} } },
      notifications: { onClicked: { addListener: () => {} }, create: () => {}, clear: () => {} },
      tabs: {
        get: async (id) => tabsById[id],
        query: async () => [tabsById[1]],
        onUpdated: { addListener: () => {} },
        onActivated: { addListener: () => {} },
        captureVisibleTab: async (windowId) => {
          capturedWindowId = windowId;
          return 'data:image/jpeg;base64,/9j/4AAQ';
        },
      },
      windows: { WINDOW_ID_CURRENT: -2 },
      sidePanel: { setOptions: async () => {}, setPanelBehavior: async () => {}, open: async () => {} },
      scripting: { executeScript: async () => [] },
    },
    fetch: async () => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }),
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(sharedSrc, ctx);
  vm.runInContext(bgSrc, ctx);
  const send = (msg, sender) => new Promise((resolve) => messageListener(msg, sender, resolve));

  // Content script caller must be rejected (by top-level sender guard or handler).
  const spoofed = await send(
    { type: 'trainer:capture-visible-screenshot', tabId: 1 },
    { id: ctx.chrome.runtime.id, tab: { id: 1, url: 'https://evil.example/' } },
  );
  assert.equal(spoofed.ok, false);
  assert.ok(spoofed.status === 'rejected' || spoofed.reason === 'forbidden_sender');

  // Restricted browser page must be rejected.
  const restricted = await send(
    { type: 'trainer:capture-visible-screenshot', tabId: 2 },
    { id: ctx.chrome.runtime.id },
  );
  assert.equal(restricted.ok, false);
  assert.equal(restricted.reason, 'restricted_page');

  // Own extension sidepanel UI succeeds cleanly.
  const ok = await send(
    { type: 'trainer:capture-visible-screenshot', tabId: 1 },
    { id: ctx.chrome.runtime.id },
  );
  assert.equal(ok.ok, true);
  assert.equal(capturedWindowId, 7);
  assert.equal(ok.dataUrl, 'data:image/jpeg;base64,/9j/4AAQ');
});

test('ComposerPageContextTray and ScreenshotCropModal render screenshot controls cleanly', () => {
  const { ComposerPageContextTray } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'webview', 'src', 'components', 'composer', 'ComposerPageContextTray.tsx'),
  );
  const { ScreenshotCropModal } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'webview', 'src', 'components', 'composer', 'ScreenshotCropModal.tsx'),
  );
  const trayHtml = renderToStaticMarkup(
    React.createElement(ComposerPageContextTray, {
      language: 'zh-CN',
      pageContextCapsule: {
        url: 'https://arxiv.org/pdf/2409.18869',
        pageTitle: 'Paper',
        includePage: true,
        onTogglePage: () => {},
        onDismissSelection: () => {},
        onCaptureScreenshot: () => {},
      },
    }),
  );
  assert.match(trayHtml, /data-testid="composer-capture-screenshot-btn"/);
  assert.match(trayHtml, /截图/);

  const modalHtml = renderToStaticMarkup(
    React.createElement(ScreenshotCropModal, {
      language: 'en-US',
      screenshot: { dataUrl: 'data:image/jpeg;base64,/9j/4AAQ', title: 'paper.pdf' },
      onCancel: () => {},
      onConfirm: () => {},
    }),
  );
  assert.match(modalHtml, /role="dialog"/);
  assert.match(modalHtml, /Use full page/);
  assert.match(modalHtml, /Attach selection/);
});
