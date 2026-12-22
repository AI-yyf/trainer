'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWebviewModule, React, renderToStaticMarkup } = require('./helpers/loadWebviewModule');

const repoRoot = path.resolve(__dirname, '..', '..');

test('CoachComposer mounts ComposerPageContextTray and renders toolbar screenshot trigger', () => {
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
  assert.match(html, /data-testid="composer-toolbar-screenshot-btn"/);
  assert.match(html, /data-testid="composer-capture-screenshot-btn"/);
  assert.match(html, /aria-label="截图"/);
});

test('CoachComposer keeps screenshot triggers clickable with aria-disabled when vision is inactive', () => {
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
  const toolbarBtn = html.match(/<button\b[^>]*data-testid="composer-toolbar-screenshot-btn"[^>]*>/);
  const trayBtn = html.match(/<button\b[^>]*data-testid="composer-capture-screenshot-btn"[^>]*>/);
  assert.ok(toolbarBtn, 'toolbar screenshot button rendered');
  assert.ok(trayBtn, 'tray screenshot button rendered');
  assert.match(toolbarBtn[0], /\baria-disabled="true"/);
  assert.match(trayBtn[0], /\baria-disabled="true"/);
  assert.doesNotMatch(toolbarBtn[0], /\sdisabled(?:=|>)/);
  assert.doesNotMatch(trayBtn[0], /\sdisabled(?:=|>)/);
});

test('captureHostScreenshot handles macOS capture, Esc cancel, and permission fallback', async () => {
  const { captureHostScreenshot, SCREENSHOT_HOST_COPY } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'screenshot', 'captureHostScreenshot.ts'),
  );
  const locales = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
  for (const loc of locales) {
    assert.ok(SCREENSHOT_HOST_COPY[loc]?.pasteFallback, loc);
  }

  const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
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

  // 1. Successful interactive macOS capture posts directAttach: true.
  const okAdapter = makeAdapter();
  await captureHostScreenshot(okAdapter, {
    platform: 'darwin',
    language: 'zh-CN',
    execFileImpl: (_file, args, _opts, cb) => {
      const outPath = args[args.length - 1];
      fs.writeFileSync(outPath, fakeJpeg);
      cb(null, '', '');
    },
  });
  assert.equal(okAdapter.messages.length, 1);
  assert.equal(okAdapter.messages[0].type, 'ui/screenshotCaptured');
  assert.equal(okAdapter.messages[0].payload.directAttach, true);
  assert.equal(
    okAdapter.messages[0].payload.dataUrl,
    `data:image/jpeg;base64,${fakeJpeg.toString('base64')}`,
  );

  // 2. Esc cancel produces no output file and no error message.
  const cancelAdapter = makeAdapter();
  await captureHostScreenshot(cancelAdapter, {
    platform: 'darwin',
    language: 'en-US',
    execFileImpl: (_file, _args, _opts, cb) => {
      cb(Object.assign(new Error('cancelled'), { code: 1 }), '', '');
    },
  });
  assert.equal(cancelAdapter.messages.length, 0);

  // 3. Permission denial posts localized pasteFallback guidance.
  const deniedAdapter = makeAdapter();
  await captureHostScreenshot(deniedAdapter, {
    platform: 'darwin',
    language: 'zh-CN',
    execFileImpl: (_file, _args, _opts, cb) => {
      cb(Object.assign(new Error('denied'), { code: 1 }), '', 'could not create image from display');
    },
  });
  assert.equal(deniedAdapter.messages.length, 1);
  assert.equal(deniedAdapter.messages[0].type, 'operation/status');
  assert.equal(deniedAdapter.messages[0].payload.message, SCREENSHOT_HOST_COPY['zh-CN'].pasteFallback);
});
