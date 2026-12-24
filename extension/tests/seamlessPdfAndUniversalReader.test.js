const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');
const repoRoot = path.resolve(__dirname, '..', '..');

test('stage-runtime-assets stages CJK cmaps and standard_fonts alongside pdfjs worker', async () => {
  const { stageExtensionRuntimeAssets } = await import(
    pathToFileURL(path.join(repoRoot, 'extension', 'scripts', 'stage-runtime-assets.mjs')).href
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

test('remoteBinarySnapshot maps base64 entries, resolves active remote PDF URI, and enforces size caps', async () => {
  const {
    MAX_SNAPSHOT_BINARY_BYTES,
    MAX_SNAPSHOT_TOTAL_BINARY_BYTES,
    mapRemoteSnapshotContentEntry,
    readExplicitBinarySnapshotEntry,
    resolveActiveRemotePdfUri,
  } = loadWebviewModule(
    path.join(repoRoot, 'extension', 'src', 'commands', 'session', 'remoteBinarySnapshot.ts'),
    {
      vscodeMock: {
        Uri: {
          parse: (raw) => {
            const u = new URL(raw);
            return { scheme: u.protocol.replace(/:$/, ''), authority: u.host, path: u.pathname, query: u.search.replace(/^\?/, ''), fragment: u.hash.replace(/^#/, ''), toString: () => raw };
          },
        },
        workspace: { fs: { readFile: async () => new Uint8Array() } },
      },
    },
  );
  const rootUri = { scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/srv/repo', query: '', fragment: '' };
  const resolved = resolveActiveRemotePdfUri(
    { filePath: '/srv/repo/docs/paper.pdf', uri: 'vscode-remote://ssh-remote+box/srv/repo/docs/paper.pdf' },
    rootUri,
  );
  assert.equal(resolved.path, '/srv/repo/docs/paper.pdf');
  assert.equal(
    resolveActiveRemotePdfUri(
      { filePath: '/etc/passwd', uri: 'vscode-remote://ssh-remote+box/etc/passwd' },
      rootUri,
    ),
    undefined,
  );

  const b64 = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00]).toString('base64');
  assert.deepEqual(
    mapRemoteSnapshotContentEntry({ uri: 'file:///srv/repo/a.pdf', content: b64, contentEncoding: 'base64', byteLength: 5 }, undefined),
    { content: b64, language_id: undefined, content_encoding: 'base64', byte_length: 5 },
  );
  assert.equal(mapRemoteSnapshotContentEntry({ uri: 'file:///srv/repo/a.txt', content: '   ' }, 'plaintext'), undefined);

  const big = new Uint8Array(MAX_SNAPSHOT_BINARY_BYTES + 1);
  assert.equal(await readExplicitBinarySnapshotEntry(resolved, { readFile: async () => big }, 0, undefined), undefined);
  const medium = new Uint8Array(1024);
  assert.equal(
    await readExplicitBinarySnapshotEntry(resolved, { readFile: async () => medium }, MAX_SNAPSHOT_TOTAL_BINARY_BYTES - 512, undefined),
    undefined,
  );
  const ok = await readExplicitBinarySnapshotEntry(resolved, { readFile: async () => Buffer.from('%PDF-1.7\x00') }, 0, undefined);
  assert.equal(ok.entry.content_encoding, 'base64');
  assert.equal(ok.byteLength, 9);
});

test('remote-extension buildSnapshot encodes explicit binary URIs as base64 while skipping ranked binaries', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'remote-extension', 'src', 'extension.ts'), 'utf8');
  assert.match(src, /const MAX_SNAPSHOT_BINARY_BYTES = 16 \* 1024 \* 1024;/);
  assert.match(src, /const MAX_SNAPSHOT_TOTAL_BINARY_BYTES = 24 \* 1024 \* 1024;/);
  assert.match(src, /const explicitUriSet = new Set/);
  assert.match(src, /contentEncoding: 'base64', byteLength: bytes\.byteLength/);
  assert.match(src, /if \(bytes\.byteLength > MAX_READ_BYTES \|\| bytes\.includes\(0\) \|\| usedChars >= contentCharLimit\) continue;/);
});

test('workspaceFileSnapshot forwards base64 content_encoding and requests active remote PDF on turn 1', async () => {
  const Module = require('node:module');
  const distSnap = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'core', 'workspaceFileSnapshot.js');
  const distPdf = path.join(repoRoot, 'extension', 'dist', 'extension', 'src', 'features', 'pdf', 'pdfjsViewer.js');
  const rootUri = {
    scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/srv/repo', fsPath: '/srv/repo', query: '', fragment: '',
    toString: () => 'vscode-remote://ssh-remote+box/srv/repo',
    with(patch) { return { ...rootUri, ...patch, toString: () => `vscode-remote://ssh-remote+box${patch.path || rootUri.path}` }; },
  };
  const pdfUri = 'vscode-remote://ssh-remote+box/srv/repo/docs/paper.pdf';
  const b64 = Buffer.from('%PDF-1.7\x00test').toString('base64');
  let capturedOptions;
  const vscodeMock = {
    env: { remoteName: 'ssh-remote', language: 'en-US' },
    Uri: {
      parse: (raw) => {
        const u = new URL(raw);
        return { scheme: u.protocol.replace(/:$/, ''), authority: u.host, path: u.pathname, fsPath: u.pathname, query: u.search.replace(/^\?/, ''), fragment: u.hash.replace(/^#/, ''), toString: () => raw };
      },
      joinPath: (base, ...segs) => {
        const joined = path.posix.join(base.path, ...segs);
        return { ...base, path: joined, fsPath: joined, toString: () => `${base.scheme}://${base.authority}${joined}` };
      },
      file: (p) => ({ scheme: 'file', authority: '', path: p, fsPath: p, query: '', fragment: '', toString: () => `file://${p}` }),
    },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ name: 'repo', uri: rootUri }],
      asRelativePath: (uri) => path.posix.relative('/srv/repo', typeof uri === 'string' ? uri : uri.path),
      findFiles: async () => [],
      fs: { readFile: async () => new Uint8Array() },
    },
    window: { activeTextEditor: undefined },
  };
  const origLoad = Module._load;
  Module._load = function patchedLoad(request, parent, isMain) {
    return request === 'vscode' ? vscodeMock : origLoad.call(this, request, parent, isMain);
  };
  let disposePanel;
  try {
    const extDistRoot = path.join(repoRoot, 'extension', 'dist', 'extension', 'src');
    for (const key of Object.keys(require.cache)) if (key.startsWith(extDistRoot)) delete require.cache[key];
    const mod = require(distSnap);
    const pdfMod = require(distPdf);
    const provider = new pdfMod.PdfStudyEditorProvider({
      extensionContext: { extensionPath: path.join(repoRoot, 'extension') },
      workbench: { revealActiveSurface: async () => {}, syncState: async () => {}, postMessage: async () => {} },
    });
    await provider.resolveCustomEditor(provider.openCustomDocument(vscodeMock.Uri.parse(pdfUri)), {
      active: true,
      webview: { cspSource: 'vscode-webview:', options: {}, html: '', asWebviewUri: (u) => u, postMessage: async () => true, onDidReceiveMessage: () => ({ dispose() {} }) },
      onDidDispose: (fn) => { disposePanel = fn; },
    });
    const snap = await mod.buildWorkspaceFileSnapshot({
      trustGuard: { getLastActiveEditor: () => undefined },
      getHostState: () => ({ workspace: { activeWorkspaceRoot: '/srv/repo', workspaceFolder: '/srv/repo' } }),
      workspaceGateway: {
        capabilities: async () => ({ companionAvailable: true, protocolVersion: 2 }),
        findFiles: async () => [],
        stat: async () => ({ size: 13 }),
        readFile: async () => Buffer.from('%PDF-1.7\x00test'),
        snapshot: async (opts) => {
          capturedOptions = opts;
          return {
            files: [{ uri: pdfUri, size: 13 }],
            contents: [{ uri: pdfUri, content: b64, contentEncoding: 'base64', byteLength: 13 }],
          };
        },
      },
    });
    assert.deepEqual(capturedOptions.extra_uris, [pdfUri]);
    assert.deepEqual(snap.contents['docs/paper.pdf'], {
      content: b64,
      language_id: undefined,
      content_encoding: 'base64',
      byte_length: 13,
    });
  } finally {
    disposePanel?.();
    Module._load = origLoad;
  }
});
