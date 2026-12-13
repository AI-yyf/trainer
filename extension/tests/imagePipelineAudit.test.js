'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const webviewNodeModules = path.resolve(__dirname, '..', 'webview', 'node_modules');
const typescript = require(path.join(webviewNodeModules, 'typescript'));
const linkedom = require('linkedom');

function installTsLoader() {
  for (const ext of ['.ts', '.tsx']) {
    if (require.extensions[ext]) continue;
    require.extensions[ext] = (mod, filename) => {
      const { outputText } = typescript.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.CommonJS, target: typescript.ScriptTarget.ES2020, jsx: typescript.JsxEmit.ReactJSX, esModuleInterop: true },
        fileName: filename,
      });
      mod._compile(outputText, filename);
    };
  }
}

function loadImageAttachmentsModule({ workerImpl, protocol = 'https:', surface = 'vscode' } = {}) {
  installTsLoader();
  const originalLoad = Module._load;
  const targetPath = path.resolve(__dirname, '..', 'webview', 'src', 'lib', 'imageAttachments.ts');
  delete require.cache[targetPath];
  const prevWindow = globalThis.window;
  const prevWorker = globalThis.Worker;
  const restore = () => {
    Module._load = originalLoad;
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    if (prevWorker === undefined) delete globalThis.Worker; else globalThis.Worker = prevWorker;
  };
  globalThis.window = {
    __TRAINER_SURFACE__: surface,
    location: { protocol, pathname: surface === 'sidepanel' ? '/sidepanel/sidepanel.html' : '/index.html' },
  };
  if (workerImpl === null) delete globalThis.Worker;
  else if (workerImpl) globalThis.Worker = workerImpl;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === './imageAttachmentWorker?worker&inline') {
      return workerImpl ?? function ThrowingWorker() { throw new Error('CSP blocked inline worker'); };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return { mod: require(targetPath), restore };
  } catch (err) {
    restore();
    throw err;
  }
}

function minimalPngBytes() {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
    0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00,
    0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
  ]);
}

function minimalJpegHeaderBytes() {
  return Uint8Array.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x0c, 0x00, 0x10, 0x03,
    0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00, 0xff, 0xd9,
  ]);
}

function fakeFile(bytes, { name = 'shot.png', type = 'image/png' } = {}) {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    name, type, size: bytes.byteLength,
    slice(start = 0, end = bytes.byteLength) {
      const sub = bytes.slice(start, end);
      return { arrayBuffer: async () => sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength) };
    },
    arrayBuffer: async () => buf,
  };
}

test('imageAttachments normalizes aliases, strips data URL prefixes, and never double-prefixes', () => {
  const { mod, restore } = loadImageAttachmentsModule();
  try {
    assert.equal(mod.normalizeImageMimeType('IMAGE/JPG; charset=utf-8'), 'image/jpeg');
    assert.equal(mod.normalizeImageMimeType('image/pjpeg'), 'image/jpeg');
    assert.equal(mod.normalizeImageMimeType('image/x-png'), 'image/png');

    const stripped = mod.stripImageDataUrlPrefix(' data:image/jpg;base64,QUJD \n RA== ');
    assert.deepEqual(stripped, { mimeType: 'image/jpeg', base64: 'QUJDRA==' });

    const dataUrl = mod.formatImageAttachmentDataUrl({
      mimeType: 'image/jpg',
      dataBase64: 'data:image/jpg;base64,QUJDRA==',
    });
    assert.equal(dataUrl, 'data:image/jpeg;base64,QUJDRA==');

    const sanitized = mod.sanitizeImageAttachments([
      { id: '1', kind: 'image', mimeType: 'image/jpg', dataBase64: 'data:image/jpg;base64,QUJDRA==', name: 'a.jpg' },
    ]);
    assert.equal(sanitized.length, 1);
    assert.equal(sanitized[0].mimeType, 'image/jpeg');
    assert.equal(sanitized[0].dataBase64, 'QUJDRA==');

    const previews = mod.buildOptimisticImagePreviews(sanitized);
    assert.deepEqual(previews, [
      { id: '1', name: 'a.jpg', mimeType: 'image/jpeg', dataUrl: 'data:image/jpeg;base64,QUJDRA==' },
    ]);
  } finally {
    restore();
  }
});

test('extractClipboardImageFiles handles empty-MIME file items and clipboardData.files fallback', () => {
  const { mod, restore } = loadImageAttachmentsModule();
  try {
    const fileA = { name: 'Screenshot.png', type: '' };
    const fromEmptyMimeItem = mod.extractClipboardImageFiles({
      items: [{ kind: 'file', type: '', getAsFile: () => fileA }],
      files: [],
    });
    assert.deepEqual(fromEmptyMimeItem, [fileA]);

    const fileB = { name: 'FinderCopy.jpg', type: 'image/jpeg' };
    const fromFilesFallback = mod.extractClipboardImageFiles({
      items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
      files: [fileB],
    });
    assert.deepEqual(fromFilesFallback, [fileB]);
  } finally {
    restore();
  }
});

test('readImageAttachments falls back to main thread under MV3 CSP, accepts image/jpg, and rejects overflow/non-images honestly', async () => {
  const prevCreateImageBitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 16, height: 12, close() {} });
  const { mod, restore } = loadImageAttachmentsModule({
    workerImpl: function BlockedWorker() {
      throw new Error('Refused to create a worker from blob: under MV3 CSP');
    },
    protocol: 'chrome-extension:',
    surface: 'sidepanel',
  });
  try {
    // 1. Main-thread staging succeeds on chrome-extension: sidepanel AND accepts image/jpg alias.
    const jpegFile = fakeFile(minimalJpegHeaderBytes(), { name: 'photo.jpg', type: 'image/jpg' });
    const staged = await mod.readImageAttachments([jpegFile]);
    assert.equal(staged.length, 1);
    assert.equal(staged[0].mimeType, 'image/jpeg');
    assert.ok(staged[0].dataBase64.length > 0);

    // 2. Sidepanel budget stays safely under browser_chat.py's 180 KB limit.
    const sidePanelBudget = mod.resolveImageAttachmentBudget();
    assert.ok(sidePanelBudget.imageBytes <= 180_000);
    assert.ok(sidePanelBudget.totalBytes <= 360_000);

    // 3. Overflowing remaining slots throws "count" instead of silently dropping extra images.
    const pngFile = fakeFile(minimalPngBytes(), { name: 'a.png', type: 'image/png' });
    const existing = [
      { id: 'e1', kind: 'image', mimeType: 'image/png', dataBase64: 'AA==', byteSize: 1 },
      { id: 'e2', kind: 'image', mimeType: 'image/png', dataBase64: 'AA==', byteSize: 1 },
      { id: 'e3', kind: 'image', mimeType: 'image/png', dataBase64: 'AA==', byteSize: 1 },
    ];
    await assert.rejects(
      () => mod.readImageAttachments([pngFile, pngFile], { existing }),
      (err) => err instanceof mod.ImageAttachmentError && err.code === 'count',
    );

    // 4. Dropping only non-image files throws "type" instead of silently returning [].
    const pdfFile = fakeFile(Uint8Array.from([0x25, 0x50, 0x44, 0x46]), { name: 'doc.pdf', type: 'application/pdf' });
    await assert.rejects(
      () => mod.readImageAttachments([pdfFile]),
      (err) => err instanceof mod.ImageAttachmentError && err.code === 'type',
    );
  } finally {
    if (prevCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = prevCreateImageBitmap;
    restore();
  }
});

test('remoteImages resolves protocol-relative hosts and replaces failed remote imgs with localized fallback', () => {
  installTsLoader();
  const { document, Event } = linkedom.parseHTML('<!doctype html><html><head><base href="https://docs.example.org/guide/"></head><body></body></html>');
  const prevDocument = globalThis.document;
  const prevElement = globalThis.Element;
  globalThis.document = document;
  globalThis.Element = linkedom.Element;
  const libDir = path.resolve(__dirname, '..', 'webview', 'src', 'lib');
  delete require.cache[require.resolve(path.join(libDir, 'remoteImages.ts'))];
  try {
    const remoteImages = require(path.join(libDir, 'remoteImages.ts'));
    remoteImages.setRemoteImageLanguageResolver(() => 'zh-CN');
    assert.equal(remoteImages.describeRemoteImageHost('//cdn.example.net/diagram.png'), 'cdn.example.net');

    const placeholder = remoteImages.createRemoteImagePlaceholder(document, 'https://cdn.example.net/broken.png', { alt: 'Arch' });
    document.body.appendChild(placeholder);
    const img = remoteImages.activateRemoteImage(placeholder);
    assert.ok(img);
    img.dispatchEvent(new Event('error'));
    const errorEl = document.body.querySelector('.trainer-remote-image--error');
    assert.ok(errorEl, 'Expected broken remote image to render a localized fallback element');
    assert.match(errorEl.textContent, /图片加载失败/);
    assert.match(errorEl.textContent, /cdn\.example\.net/);
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevElement === undefined) delete globalThis.Element;
    else globalThis.Element = prevElement;
  }
});

test('contextPayload normalizes image/jpg and strips data URL prefix before sending to sidecar', () => {
  const originalLoad = Module._load;
  const target = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'commands', 'session', 'contextPayload.js');
  delete require.cache[target];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'vscode') return { workspace: {}, window: {}, Uri: { file: (p) => ({ fsPath: p }) } };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const { normalizeAttachments } = require(target);
    const result = normalizeAttachments([
      {
        id: 'att-1',
        kind: 'image',
        mimeType: 'image/jpg',
        dataBase64: 'data:image/jpg;base64,QUJD RA==',
        name: 'note.jpg',
      },
    ]);
    assert.equal(result.length, 1);
    assert.equal(result[0].mimeType, 'image/jpeg');
    assert.equal(result[0].dataBase64, 'QUJDRA==');
  } finally {
    Module._load = originalLoad;
  }
});

test('sidebarRenderState expands localResourceRoots with library, workspace, and resolved asset directories', () => {
  const originalLoad = Module._load;
  const fakeVscode = {
    Uri: {
      file(p) {
        return { scheme: 'file', fsPath: p, toString: () => `file://${p}` };
      },
    },
    workspace: {
      workspaceFolders: [{ uri: { scheme: 'file', fsPath: '/Users/demo/project-a' } }],
    },
  };
  const target = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'host', 'sidebarRenderState.js');
  delete require.cache[target];
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'vscode') return fakeVscode;
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const { collectWebviewLocalResourceRoots, syncWebviewLocalResourceRoots } = require(target);
    const extUri = fakeVscode.Uri.file('/Users/demo/ext');
    const state = {
      workspace: { workspaceFolder: '/Users/demo/project-a' },
      bootstrap: {
        memory: {
          workspace: {
            resourceSandbox: { effectivePath: '/Users/demo/TrainerLibrary' },
            trainerWorkspace: { rootPath: '/Users/demo/TrainerLibrary' },
          },
          sandboxState: { rootPath: '/Users/demo/TrainerLibrary/sandbox', managedRoots: ['/Users/demo/ExtraRefs'] },
          sandboxPreview: { path: '/Users/demo/TrainerLibrary/Generated Images/fig.png' },
        },
      },
    };
    const roots = collectWebviewLocalResourceRoots(extUri, state, '/Users/demo/Downloads/diagram.png');
    const fsPaths = roots.map((u) => u.fsPath);
    assert.ok(fsPaths.includes('/Users/demo/ext'));
    assert.ok(fsPaths.includes('/Users/demo/TrainerLibrary'));
    assert.ok(fsPaths.includes('/Users/demo/TrainerLibrary/sandbox'));
    assert.ok(fsPaths.includes('/Users/demo/ExtraRefs'));
    assert.ok(fsPaths.includes('/Users/demo/TrainerLibrary/Generated Images'));
    assert.ok(fsPaths.includes('/Users/demo/project-a'));
    assert.ok(fsPaths.includes('/Users/demo/Downloads'));

    const fakeWebview = { options: { enableScripts: true, localResourceRoots: [extUri] } };
    syncWebviewLocalResourceRoots(fakeWebview, extUri, state);
    assert.ok(fakeWebview.options.localResourceRoots.length >= 6);
  } finally {
    Module._load = originalLoad;
  }
});

test('imageAttachments composites white background before drawImage when falling back to JPEG', async () => {
  const ops = [];
  const prevCreateImageBitmap = globalThis.createImageBitmap;
  const prevDocument = globalThis.document;
  globalThis.createImageBitmap = async () => ({ width: 16, height: 12, close() {} });
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            set fillStyle(val) { ops.push(['fillStyle', val]); },
            fillRect(x, y, w, h) { ops.push(['fillRect', x, y, w, h]); },
            drawImage() { ops.push(['drawImage']); },
          };
        },
        toBlob(cb, mime) {
          if (mime === 'image/jpeg') cb(fakeFile(minimalJpegHeaderBytes(), { type: 'image/jpeg' }));
          else cb(null);
        },
      };
    },
  };
  const { mod, restore } = loadImageAttachmentsModule({ protocol: 'chrome-extension:', surface: 'sidepanel' });
  try {
    // Oversized PNG (> 175 KiB sidepanel budget) triggers canvas re-encode fallback to image/jpeg.
    const bigPng = new Uint8Array(190_000);
    bigPng.set(minimalPngBytes());
    const staged = await mod.readImageAttachments([fakeFile(bigPng, { name: 'transparent.png', type: 'image/png' })]);
    assert.equal(staged.length, 1);
    assert.equal(staged[0].mimeType, 'image/jpeg');
    const fillIdx = ops.findIndex(([op, v]) => op === 'fillStyle' && v === '#ffffff');
    const rectIdx = ops.findIndex(([op], idx) => idx > fillIdx && op === 'fillRect');
    const drawIdx = ops.findIndex(([op], idx) => idx > rectIdx && op === 'drawImage');
    assert.ok(fillIdx >= 0 && rectIdx > fillIdx && drawIdx > rectIdx, `Expected white fillRect before drawImage, got ${JSON.stringify(ops)}`);
  } finally {
    if (prevCreateImageBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = prevCreateImageBitmap;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    restore();
  }
});

test('useImageAttachmentStaging preserves batch 1 across rapid queued batches before React re-renders', async () => {
  installTsLoader();
  const originalLoad = Module._load;
  const hookPath = path.resolve(__dirname, '..', 'webview', 'src', 'lib', 'useImageAttachmentStaging.ts');
  delete require.cache[hookPath];
  const seenExistingCounts = [];
  let seq = 0;
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'react') {
      return {
        useRef: (init) => ({ current: init }),
        useState: (init) => [init, () => undefined],
        useEffect: () => undefined,
        useCallback: (fn) => fn,
      };
    }
    if (request === './imageAttachments') {
      return {
        ImageAttachmentError: class ImageAttachmentError extends Error { constructor(code) { super(code); this.code = code; } },
        estimateImageAttachmentBytes: (item) => item.byteSize ?? 10,
        resolveImageAttachmentBudget: () => ({ imageBytes: 6_000_000, totalBytes: 12_000_000, minimumResizeScale: 0.75 }),
        readImageAttachments: async (files, opts) => {
          seenExistingCounts.push((opts.existing ?? []).length);
          await Promise.resolve();
          return files.map((f) => ({ id: `att-${++seq}`, kind: 'image', mimeType: 'image/png', dataBase64: 'AA==', name: f.name, byteSize: 10 }));
        },
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const { useImageAttachmentStaging } = require(hookPath);
    const commits = [];
    const hook = useImageAttachmentStaging({
      scope: 'session-1',
      language: 'en-US',
      attachments: [],
      onChange: (next) => commits.push(next),
    });
    const first = hook.stage([{ name: 'first.png' }]);
    const second = hook.stage([{ name: 'second.png' }]);
    await Promise.all([first, second]);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(seenExistingCounts, [0, 1], 'Batch 2 must see batch 1 as existing before React re-renders');
    assert.equal(commits.length, 2);
    assert.deepEqual(commits[0].map((a) => a.name), ['first.png']);
    assert.deepEqual(commits[1].map((a) => a.name), ['first.png', 'second.png']);
  } finally {
    Module._load = originalLoad;
  }
});
