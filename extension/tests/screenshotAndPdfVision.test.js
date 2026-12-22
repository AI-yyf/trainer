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

test('VS Code PDF viewer bounds Retina canvases, awaits in-flight renders, cleans up search pages, and stitches cross-page crops', async () => {
  const { buildPdfViewerClientScript } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewerScript.ts'),
  );
  const { PDF_VIEWER_STYLES } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewerStyles.ts'),
  );
  assert.match(PDF_VIEWER_STYLES, /\.viewport\s*\{[^}]*position:\s*relative/);
  assert.match(PDF_VIEWER_STYLES, /\.snap-selection\s*\{[^}]*position:\s*absolute/);
  assert.match(PDF_VIEWER_STYLES, /@media \(forced-colors: active\) \{ \.snap-selection \{ background: transparent; border: 2px solid Highlight; box-shadow: none; \} \}/);

  const elements = new Map();
  const makeEl = (id, tag = 'div') => {
    const listeners = new Map();
    const children = [];
    const el = {
      id, tagName: tag.toUpperCase(), value: '1', textContent: '', innerHTML: '', hidden: false, disabled: false,
      style: {}, dataset: {}, scrollLeft: 0, scrollTop: 0, clientWidth: 800, clientHeight: 900,
      offsetTop: 0, offsetHeight: 1000, width: 0, height: 0,
      classList: { toggle() {}, add() {}, remove() {} },
      setAttribute() {}, focus() {}, select() {}, setPointerCapture() {},
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      dispatch(type, evt = {}) { return Promise.all((listeners.get(type) || []).map((fn) => fn(evt))); },
      appendChild(child) { children.push(child); child.parentNode = el; return child; },
      remove() { if (el.parentNode) { const idx = el.parentNode._children.indexOf(el); if (idx >= 0) el.parentNode._children.splice(idx, 1); } },
      querySelectorAll() { return []; },
      getBoundingClientRect() { return el._rect || { left: 0, top: 0, width: 600, height: 800, right: 600, bottom: 800 }; },
      scrollIntoView() {},
      getContext() { return { fillStyle: '', fillRect() {}, drawImage(...args) { drawCalls.push(args); } }; },
      toDataURL() { return `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff]).toString('base64')}`; },
      _children: children,
    };
    if (id) elements.set(id, el);
    return el;
  };
  const drawCalls = [];
  const posted = [];
  const windowListeners = new Map();
  const cleanedPages = [];
  const deferreds = new Map();
  for (const id of ['viewport', 'pagesContainer', 'statusBanner', 'prev', 'next', 'pageInput', 'pageTotal', 'zoomLabel', 'fitWidth', 'searchInput', 'searchCount', 'searchPrev', 'searchNext', 'askCoach', 'zoomOut', 'zoomIn', 'snapAsk']) {
    makeEl(id);
  }
  const viewportEl = elements.get('viewport');
  viewportEl._rect = { left: 10, top: 50, width: 800, height: 900, right: 810, bottom: 950 };
  const fakePdfDoc = {
    numPages: 30,
    async getPage(p) {
      return {
        getViewport: () => ({ width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] }),
        render: () => {
          const d = deferreds.get(p);
          return { promise: d ? d.promise : Promise.resolve(), cancel() {} };
        },
        getTextContent: async () => ({ items: [{ str: p === 25 ? 'needle' : 'text', transform: [12, 0, 0, 12, 10, 700] }] }),
        cleanup: () => cleanedPages.push(p),
      };
    },
  };
  const script = buildPdfViewerClientScript(JSON.stringify({
    fileName: 'big.pdf', pdfUri: '', pdfjsModuleUri: '', pdfjsWorkerUri: '', initialPage: 1,
    copy: { captureHint: 'hint', captureFailed: 'fail', noMatches: 'none', assetsUnavailable: 'unavail', loadFailed: 'err' },
  }));
  const sandbox = {
    acquireVsCodeApi: () => ({ postMessage: (msg) => posted.push(msg) }),
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl('', tag),
      createDocumentFragment: () => ({ appendChild() {} }),
      activeElement: null,
    },
    window: {
      devicePixelRatio: 2,
      addEventListener(type, fn) { if (!windowListeners.has(type)) windowListeners.set(type, []); windowListeners.get(type).push(fn); },
      getSelection: () => '',
    },
    requestAnimationFrame: (fn) => fn(),
    setTimeout: () => 0,
    clearTimeout() {},
    Math, Number, String, Array, Set, Map, Promise, console,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${script}\nglobalThis.__test = { setPdfDoc(d) { pdfDoc = d; rebuildSlots(1); }, getSlots() { return pageSlots; }, getRendered() { return renderedPages; }, renderSlot, setCurrentPage, runSearch, setCaptureMode };`, sandbox);
  const api = sandbox.__test;
  api.setPdfDoc(fakePdfDoc);

  // In-flight render separation: renderedPages must stay empty until task.promise resolves.
  let resolveP1;
  deferreds.set(1, { promise: new Promise((res) => { resolveP1 = res; }) });
  const slot1 = api.getSlots()[0];
  const p1a = api.renderSlot(slot1);
  const p1b = api.renderSlot(slot1);
  assert.equal(p1a, p1b, 'concurrent renderSlot must return the same in-flight promise');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(api.getRendered().has(1), false, 'page must not be marked rendered while task.promise is pending');
  resolveP1();
  await p1a;
  assert.equal(api.getRendered().has(1), true);

  // Scrolling across 30 pages must keep live rendered canvases bounded <= 14.
  let maxLive = 0;
  for (let p = 1; p <= 30; p += 1) {
    api.setCurrentPage(p, false);
    await api.renderSlot(api.getSlots()[p - 1]);
    maxLive = Math.max(maxLive, api.getRendered().size);
  }
  assert.ok(maxLive <= 14, `expected <= 14 live canvases, saw ${maxLive}`);
  assert.equal(api.getSlots()[0].canvas.width, 0, 'distant page 1 canvas must be evicted');

  // Full-doc search calls page.cleanup() on unrendered pages.
  await api.runSearch('needle');
  assert.ok(cleanedPages.includes(1), 'unrendered page 1 must be cleaned up after search');
  assert.equal(cleanedPages.includes(30), false, 'currently rendered page 30 must not be cleaned up');

  // Scroll-content drag coordinates, pointercancel/blur cleanup, and 2-page vertical stitch.
  for (let i = 0; i < api.getSlots().length; i += 1) {
    const slot = api.getSlots()[i];
    const baseTop = 50 + i * 820;
    const rectFn = () => ({ left: 10, top: baseTop - viewportEl.scrollTop, width: 600, height: 800, right: 610, bottom: baseTop + 800 - viewportEl.scrollTop });
    slot.shell.getBoundingClientRect = rectFn;
    slot.canvas.getBoundingClientRect = rectFn;
  }
  api.setCaptureMode(true);
  await viewportEl.dispatch('pointerdown', { button: 0, clientX: 60, clientY: 750, pointerId: 1, preventDefault() {} });
  assert.equal(viewportEl._children.length, 1, 'snap-selection must mount inside viewportEl');
  assert.equal(viewportEl._children[0].style.top, '700px');
  await viewportEl.dispatch('pointercancel');
  assert.equal(viewportEl._children.length, 0, 'pointercancel must remove dragBox');
  await viewportEl.dispatch('pointerdown', { button: 0, clientX: 60, clientY: 750, pointerId: 2, preventDefault() {} });
  for (const fn of windowListeners.get('blur') || []) fn();
  assert.equal(viewportEl._children.length, 0, 'window blur must remove dragBox');

  drawCalls.length = 0;
  viewportEl.scrollTop = 100;
  await viewportEl.dispatch('pointerdown', { button: 0, clientX: 60, clientY: 650, pointerId: 3, preventDefault() {} });
  viewportEl.scrollTop = 200;
  await viewportEl.dispatch('pointermove', { clientX: 260, clientY: 850 });
  assert.equal(viewportEl._children[0].style.top, '700px');
  assert.equal(viewportEl._children[0].style.height, '300px');
  await viewportEl.dispatch('pointerup', { clientX: 260, clientY: 850 });
  assert.equal(drawCalls.length, 2, 'cross-page vertical drag must stitch both page canvases');
  assert.ok(posted.some((m) => m.type === 'pdf/askCoach' && m.imageDataUrl.startsWith('data:image/jpeg;base64,')));
});

test('buildActivePdfFilePayload includes page_number, cursor_line, and selection_text; pdf/askCoach preserves existing draft', async () => {
  const { buildActivePdfFilePayload, PdfStudyEditorProvider } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.ts'),
    {
      vscodeMock: {
        Uri: { file: (fsPath) => ({ scheme: 'file', fsPath, path: fsPath, toString: () => `file://${fsPath}` }) },
      },
    },
  );
  const payload = buildActivePdfFilePayload({
    filePath: '/docs/book.pdf', fileName: 'book.pdf', pageNumber: 7, totalPages: 40, selectionText: 'Theorem 2.1',
  });
  assert.equal(payload.page_number, 7);
  assert.equal(payload.cursor_line, 7);
  assert.equal(payload.selection_text, 'Theorem 2.1');

  let receiveMessage;
  const posted = [];
  const provider = new PdfStudyEditorProvider({
    extensionContext: { extensionPath: path.join(repoRoot, 'extension') },
    workbench: {
      revealActiveSurface: async () => {},
      syncState: async () => {},
      postMessage: async (msg) => posted.push(msg),
    },
  });
  const doc = provider.openCustomDocument({ scheme: 'file', fsPath: '/docs/book.pdf', path: '/docs/book.pdf', toString: () => 'file:///docs/book.pdf' });
  await provider.resolveCustomEditor(doc, {
    active: true,
    webview: {
      cspSource: 'vscode-webview:',
      options: {},
      html: '',
      asWebviewUri: (u) => u,
      postMessage: async () => true,
      onDidReceiveMessage: (fn) => { receiveMessage = fn; return { dispose() {} }; },
    },
    onDidDispose: () => {},
  });
  await receiveMessage({ type: 'pdf/askCoach', pageNumber: 5, selectedText: 'Lemma' });
  assert.equal(posted[0].type, 'ui/coachPrompt');
  assert.equal(posted[0].payload.submit, false);
  assert.equal(posted[0].payload.preserveExistingDraft, true);
});
