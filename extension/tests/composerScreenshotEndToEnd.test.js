'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWebviewModule, React, renderToStaticMarkup } = require('./helpers/loadWebviewModule');

const repoRoot = path.resolve(__dirname, '..', '..');

test('CoachComposer omits standalone toolbar screenshot icon and keeps tray screenshot button', () => {
  const { CoachComposer } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'webview', 'src', 'components', 'composer', 'CoachComposer.tsx'),
  );
  const html = renderToStaticMarkup(
    React.createElement(CoachComposer, {
      textareaId: 'coach-input',
      value: '',
      onChange: () => {},
      onSubmit: () => {},
      language: 'zh-CN',
      attachments: [],
      onAttachmentsChange: () => {},
      attachmentsAvailable: true,
      onCaptureScreenshot: () => {},
      pageContextCapsule: {
        url: 'https://arxiv.org/pdf/2409.18869',
        pageTitle: 'Attention',
        includePage: true,
        onTogglePage: () => {},
        onDismissSelection: () => {},
      },
    }),
  );
  assert.doesNotMatch(html, /data-testid="composer-toolbar-screenshot-btn"/);
  assert.match(html, /data-testid="composer-capture-screenshot-btn"/);
  assert.match(html, /composer-plus-control__trigger/);
  const src = fs.readFileSync(
    path.join(repoRoot, 'extension', 'webview', 'src', 'components', 'composer', 'CoachComposer.tsx'),
    'utf8',
  );
  assert.match(src, /id:\s*"capture-screenshot"/);
});

test('CoachComposer keeps tray screenshot button clickable with aria-disabled when vision is inactive', () => {
  const { CoachComposer } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'webview', 'src', 'components', 'composer', 'CoachComposer.tsx'),
  );
  const html = renderToStaticMarkup(
    React.createElement(CoachComposer, {
      textareaId: 'coach-input-disabled',
      value: '',
      onChange: () => {},
      onSubmit: () => {},
      language: 'en-US',
      attachments: [],
      onAttachmentsChange: () => {},
      attachmentsAvailable: false,
      attachmentsUnavailableReason: 'Vision not enabled yet.',
      onCaptureScreenshot: () => {},
      pageContextCapsule: {
        url: 'https://example.com/article',
        pageTitle: 'Guide',
        includePage: true,
        onTogglePage: () => {},
        onDismissSelection: () => {},
        screenshotDisabledReason: 'Vision not enabled yet.',
      },
    }),
  );
  assert.doesNotMatch(html, /data-testid="composer-toolbar-screenshot-btn"/);
  const trayBtn = html.match(/<button\b[^>]*data-testid="composer-capture-screenshot-btn"[^>]*>/);
  assert.ok(trayBtn, 'tray screenshot button rendered');
  assert.match(trayBtn[0], /\baria-disabled="true"/);
  assert.doesNotMatch(trayBtn[0], /\sdisabled(?:=|>)/);
});

test('captureHostScreenshot preflights macOS TCC, falls back to PDF crop, prompts settings, and handles Esc/empty rect', async () => {
  const { captureHostScreenshot, SCREENSHOT_HOST_COPY } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'screenshot', 'captureHostScreenshot.ts'),
    { vscodeMock: {} },
  );
  const locales = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
  for (const loc of locales) {
    const c = SCREENSHOT_HOST_COPY[loc];
    assert.ok(c?.macosPermissionDenied && c?.openSystemSettings && c?.macosPdfFallback && c?.emptySelection && c?.pasteFallback, loc);
  }

  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const makeAdapter = () => {
    const messages = [];
    const logs = [];
    return {
      messages,
      logs,
      logPrefix: '[test]',
      outputChannel: { appendLine: (line) => logs.push(line) },
      postMessage: async (msg) => {
        messages.push(msg);
      },
    };
  };

  // 1. Successful preflight + interactive PNG capture posts directAttach: true.
  const calls = [];
  const okAdapter = makeAdapter();
  await captureHostScreenshot(okAdapter, {
    platform: 'darwin',
    language: 'zh-CN',
    menuCloseDelayMs: 0,
    enterVisiblePdfCapture: () => false,
    promptMacScreenPermission: () => {
      throw new Error('should not prompt');
    },
    execFileImpl: (_file, args, _opts, cb) => {
      calls.push(args);
      fs.writeFileSync(args[args.length - 1], fakePng);
      cb(null, '', '');
    },
  });
  assert.deepEqual(calls[0].slice(0, 2), ['-R', '0,0,1,1']);
  assert.deepEqual(calls[1].slice(0, 2), ['-i', '-x']);
  assert.equal(okAdapter.messages.length, 1);
  assert.equal(okAdapter.messages[0].type, 'ui/screenshotCaptured');
  assert.equal(okAdapter.messages[0].payload.directAttach, true);
  assert.equal(okAdapter.messages[0].payload.dataUrl, `data:image/png;base64,${fakePng.toString('base64')}`);

  // 2. Failed preflight with visible PDF enters zero-permission PDF capture mode.
  const pdfAdapter = makeAdapter();
  let pdfEntered = 0;
  let prompted = 0;
  await captureHostScreenshot(pdfAdapter, {
    platform: 'darwin',
    language: 'zh-CN',
    menuCloseDelayMs: 0,
    enterVisiblePdfCapture: () => {
      pdfEntered += 1;
      return true;
    },
    promptMacScreenPermission: () => {
      prompted += 1;
    },
    execFileImpl: (_file, _args, _opts, cb) => {
      cb(Object.assign(new Error('denied'), { code: 1 }), '', 'could not create image from rect');
    },
  });
  assert.equal(pdfEntered, 1);
  assert.equal(prompted, 0);
  assert.equal(pdfAdapter.messages[0].type, 'operation/status');
  assert.equal(pdfAdapter.messages[0].payload.tone, 'info');
  assert.equal(pdfAdapter.messages[0].payload.message, SCREENSHOT_HOST_COPY['zh-CN'].macosPdfFallback);

  // 3. Failed preflight without PDF posts persistent error and prompts System Settings.
  const deniedAdapter = makeAdapter();
  const promptCalls = [];
  await captureHostScreenshot(deniedAdapter, {
    platform: 'darwin',
    language: 'zh-CN',
    menuCloseDelayMs: 0,
    enterVisiblePdfCapture: () => false,
    promptMacScreenPermission: (msg, btn) => promptCalls.push([msg, btn]),
    execFileImpl: (_file, _args, _opts, cb) => {
      cb(Object.assign(new Error('denied'), { code: 1 }), '', 'could not create image from rect');
    },
  });
  assert.equal(deniedAdapter.messages[0].payload.tone, 'error');
  assert.equal(deniedAdapter.messages[0].payload.message, SCREENSHOT_HOST_COPY['zh-CN'].macosPermissionDenied);
  assert.deepEqual(promptCalls, [[SCREENSHOT_HOST_COPY['zh-CN'].macosPermissionDenied, SCREENSHOT_HOST_COPY['zh-CN'].openSystemSettings]]);

  // 4. Passed preflight + Esc cancel produces zero messages.
  const cancelAdapter = makeAdapter();
  await captureHostScreenshot(cancelAdapter, {
    platform: 'darwin',
    language: 'en-US',
    menuCloseDelayMs: 0,
    enterVisiblePdfCapture: () => false,
    promptMacScreenPermission: () => {},
    execFileImpl: (_file, args, _opts, cb) => {
      if (args[0] === '-R') {
        fs.writeFileSync(args[args.length - 1], fakePng);
        cb(null, '', '');
      } else {
        cb(Object.assign(new Error('cancelled'), { code: 1 }), '', '');
      }
    },
  });
  assert.equal(cancelAdapter.messages.length, 0);

  // 5. Passed preflight + zero-size click rect posts emptySelection info.
  const emptyRectAdapter = makeAdapter();
  await captureHostScreenshot(emptyRectAdapter, {
    platform: 'darwin',
    language: 'zh-CN',
    menuCloseDelayMs: 0,
    enterVisiblePdfCapture: () => false,
    promptMacScreenPermission: () => {},
    execFileImpl: (_file, args, _opts, cb) => {
      if (args[0] === '-R') {
        fs.writeFileSync(args[args.length - 1], fakePng);
        cb(null, '', '');
      } else {
        cb(Object.assign(new Error('empty'), { code: 1 }), '', 'could not create image from rect');
      }
    },
  });
  assert.equal(emptyRectAdapter.messages[0].payload.tone, 'info');
  assert.equal(emptyRectAdapter.messages[0].payload.message, SCREENSHOT_HOST_COPY['zh-CN'].emptySelection);
});

test('Side Panel captureVisibleScreenshot calls chrome.permissions.request synchronously before any await', async () => {
  const prevChrome = globalThis.chrome;
  let requestCalledSynchronously = false;
  let requestedOrigins = null;
  let sentPayload = null;
  globalThis.chrome = {
    permissions: {
      request: (details, cb) => {
        requestedOrigins = details.origins;
        requestCalledSynchronously = true;
        cb(true);
      },
    },
  };
  try {
    const { createSidePanelPageContextManager } = loadWebviewModule(
      path.join(repoRoot, 'extension', 'webview', 'src', 'lib', 'sidepanel', 'pageContextManager.ts'),
    );
    const emitted = [];
    const manager = createSidePanelPageContextManager(
      {
        activeTabMeta: { id: 42, url: 'https://arxiv.org/pdf/2409.18869', title: 'Paper' },
        persistedState: { composerLanguage: 'zh-CN' },
      },
      {
        sendToRuntime: async (msg) => {
          sentPayload = msg;
          return { ok: true, dataUrl: 'data:image/jpeg;base64,/9j/4AAQ', title: 'Paper', url: 'https://arxiv.org/pdf/2409.18869' };
        },
        emitHostMessage: (msg) => emitted.push(msg),
        emitOperationStatus: (tone, message) => emitted.push({ type: 'operation/status', tone, message }),
      },
    );
    const promise = manager.captureVisibleScreenshot({ userGesture: true });
    assert.equal(requestCalledSynchronously, true, 'chrome.permissions.request must run before the first await');
    assert.deepEqual(requestedOrigins, ['https://arxiv.org/*']);
    await promise;
    assert.equal('tabId' in sentPayload, false, 'should not pin a potentially stale tabId');
    assert.equal(emitted[0].type, 'ui/screenshotCaptured');
  } finally {
    globalThis.chrome = prevChrome;
  }
});
