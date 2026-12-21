const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');
const repoRoot = path.resolve(__dirname, '..', '..');

test('stage-runtime-assets stages CJK cmaps and standard_fonts alongside pdfjs worker', async () => {
  const { stageExtensionRuntimeAssets } = await import(
    path.join(repoRoot, 'extension', 'scripts', 'stage-runtime-assets.mjs')
  );
  const tmpExt = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-pdfjs-stage-'));
  try {
    const result = stageExtensionRuntimeAssets({ targetDir: path.join(tmpExt, 'dist', 'pdfjs') });
    assert.ok(fs.existsSync(path.join(result.targetDir, 'pdf.mjs')));
    assert.ok(fs.existsSync(path.join(result.targetDir, 'pdf.worker.mjs')));
    assert.ok(fs.existsSync(path.join(result.targetDir, 'cmaps', 'Adobe-GB1-UCS2.bcmap')));
    assert.ok(fs.existsSync(path.join(result.targetDir, 'standard_fonts', 'LiberationSans-Regular.ttf')));
  } finally {
    fs.rmSync(tmpExt, { recursive: true, force: true });
  }
});

test('buildPdfViewerHtml configures CMap, standard fonts, continuous scroll, and fit-width', () => {
  const { buildPdfViewerHtml } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'features', 'pdf', 'pdfjsViewerHtml.ts'),
  );
  const html = buildPdfViewerHtml({
    cspSource: 'vscode-webview:',
    fileName: 'paper.pdf',
    pdfUri: 'vscode-webview://paper.pdf',
    pdfjsModuleUri: 'vscode-webview://pdf.mjs',
    pdfjsWorkerUri: 'vscode-webview://pdf.worker.mjs',
    cMapUrl: 'vscode-webview://cmaps/',
    standardFontDataUrl: 'vscode-webview://standard_fonts/',
    initialPage: 3,
    language: 'zh-CN',
  });
  assert.match(html, /"cMapUrl":"vscode-webview:\/\/cmaps\/"/);
  assert.match(html, /"standardFontDataUrl":"vscode-webview:\/\/standard_fonts\/"/);
  assert.match(html, /cMapPacked:\s*true/);
  assert.match(html, /IntersectionObserver/);
  assert.match(html, /id="fitWidth"/);
  assert.match(html, /id="pagesContainer"/);
});

test('browser sidepanel actionDispatcher opens library PDFs inline via Blob URL', async () => {
  const { createActionDispatcher } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'webview', 'src', 'lib', 'sidepanel', 'actionDispatcher.ts'),
  );
  const fetched = [];
  const openedTabs = [];
  const origCreate = URL.createObjectURL;
  const origChrome = globalThis.chrome;
  URL.createObjectURL = () => 'blob:trainer-test-pdf';
  globalThis.chrome = { tabs: { create: (opts) => openedTabs.push(opts) } };
  try {
    const state = {
      currentAuth: { baseUrl: 'http://127.0.0.1:8765', credential: 'tok', workspaceId: 'ws-1' },
      latestBootstrap: {
        resources: [{ id: 'res-pdf-1', kind: 'pdf', source: 'uploads/paper.pdf', title: 'Paper' }],
      },
    };
    const services = {
      emitHostMessage() {},
      emitOperationStatus() {},
      emitUnsupportedCommandStatus() {},
      activeBridgeCopy: () => ({ unsupportedActionInBrowser: 'unsupported' }),
    };
    const authClient = {
      async fetchSidecar(_auth, reqPath) {
        fetched.push(reqPath);
        return { ok: true, async blob() { return new Blob(['%PDF-1.7'], { type: 'application/pdf' }); } };
      },
      async openInVsCode() {
        throw new Error('must not fall back to vscode:// when inline PDF succeeds');
      },
    };
    const dispatch = createActionDispatcher(
      state,
      services,
      authClient,
      {},
      {},
      {
        refreshSidePanelProjects: async () => {},
        pinSidePanelProject: async () => {},
        handleCommandExecute: async () => {},
        fetchBootstrapSnapshot: async () => undefined,
      },
    );
    await dispatch({ type: 'resource/open', payload: { resourceId: 'res-pdf-1', page: 4 } });
    assert.deepEqual(fetched, ['/v1/library/resources/export?resource_id=res-pdf-1&format=pdf&disposition=inline']);
    assert.deepEqual(openedTabs, [{ url: 'blob:trainer-test-pdf#page=4' }]);
  } finally {
    URL.createObjectURL = origCreate;
    globalThis.chrome = origChrome;
  }
});

test('browser sidepanel resourceCommandHandlers uploads data:application/pdf;base64 directly', async () => {
  const { createResourceCommandHandlers } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'webview', 'src', 'lib', 'sidepanel', 'resourceCommandHandlers.ts'),
  );
  const { trainerCommands } = loadWebviewModule(path.join(repoRoot, 'shared', 'src', 'commands.ts'));
  const posts = [];
  const state = { activeSessionId: 's1', currentAuth: { baseUrl: 'http://127.0.0.1:8765', credential: 'tok', workspaceId: 'ws-1' } };
  const services = {
    emitResourceOperationResult() {},
    emitOperationStatus() {},
    activeBridgeCopy: () => ({ notConnected: 'nc', unsupportedActionInBrowser: 'no' }),
  };
  const authClient = {
    async requirePairedAuth() { return state.currentAuth; },
    async fetchSidecar(_auth, reqPath, opts) {
      posts.push({ reqPath, body: opts.body });
      return { ok: true };
    },
  };
  const { handleResourceCommand } = createResourceCommandHandlers(state, services, authClient, async () => undefined);
  const b64 = Buffer.from('%PDF-1.7 test').toString('base64');
  const handled = await handleResourceCommand(
    trainerCommands.captureResource,
    { url: `data:application/pdf;base64,${b64}`, title: 'lecture.pdf', target_dir: 'Papers' },
    'op-1',
    'zh-CN',
  );
  assert.equal(handled, true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].reqPath, '/v1/library/resources/upload');
  assert.equal(posts[0].body.kind, 'pdf');
  assert.equal(posts[0].body.content_encoding, 'base64');
  assert.equal(posts[0].body.content, b64);
  assert.equal(posts[0].body.target_dir, 'Papers');
});
