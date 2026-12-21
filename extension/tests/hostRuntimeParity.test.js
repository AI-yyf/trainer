'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const distSrc = path.resolve(__dirname, '..', 'dist', 'extension', 'src');

test('PDF viewer HTML passes HiDPI transform, awaits cancelled render, preserves pre-load gotoPage, and renders calm status banner', () => {
  const { buildPdfViewerHtml } = loadWithVscodeMock(
    path.join(distSrc, 'features', 'pdf', 'pdfjsViewerHtml.js'),
    {},
  );
  const { buildPdfSelectionAskPayload } = loadWithVscodeMock(
    path.join(distSrc, 'features', 'pdf', 'pdfjsViewer.js'),
    {},
  );
  const htmlZh = buildPdfViewerHtml({
    cspSource: 'vscode-webview://test',
    fileName: 'notes.pdf',
    pdfUri: 'vscode-webview://test/doc.pdf',
    pdfjsModuleUri: 'vscode-webview://test/pdf.mjs',
    pdfjsWorkerUri: 'vscode-webview://test/pdf.worker.mjs',
    initialPage: 1,
    language: 'zh-CN',
  });

  // HiDPI / Retina fix: pdfjs v6 wipes ctx.setTransform unless params.transform is provided.
  assert.match(htmlZh, /const transform = dpr !== 1 \? \[dpr, 0, 0, dpr, 0, 0\] : undefined/);
  assert.match(htmlZh, /page\.render\(\{ canvas: slot\.canvas, canvasContext: ctx, viewport: vp, transform \}\)/);
  // Render cancellation & stale-version guards protect continuous-scroll slot canvases.
  assert.match(htmlZh, /function cancelAllRenders\(/);
  assert.match(htmlZh, /await task\.promise/);
  assert.match(htmlZh, /RenderingCancelledException/);
  // Pre-load pdf/gotoPage updates currentPage before pdfDoc loads and initial load renders currentPage (not stale initialPage).
  assert.match(htmlZh, /if \(!pdfDoc \|\| !pageSlots\.length\) \{\s*currentPage = Math\.max/);
  assert.match(htmlZh, /await loadDocument\(config\.pdfUri, currentPage\);/);
  // Search concurrency token + clear-on-empty input handler.
  assert.match(htmlZh, /let searchToken = 0/);
  assert.match(htmlZh, /searchInput\.addEventListener\('input'/);
  // Proper aria-label for page input (not "pages" suffix) and calm status/error banner.
  assert.match(htmlZh, /aria-label="页码"/);
  assert.match(htmlZh, /id="statusBanner"/);

  // 8-locale localized default question in buildPdfSelectionAskPayload.
  const zhAsk = buildPdfSelectionAskPayload({ filePath: '/docs/notes.pdf', pageNumber: 3, selectedText: 'gradient descent', language: 'zh-CN' });
  const enAsk = buildPdfSelectionAskPayload({ filePath: '/docs/notes.pdf', pageNumber: 3, selectedText: 'gradient descent', language: 'en-US' });
  const frAsk = buildPdfSelectionAskPayload({ filePath: '/docs/notes.pdf', pageNumber: 3, selectedText: 'gradient descent', language: 'fr-FR' });
  assert.match(zhAsk.prompt, /请结合上下文讲懂这段内容/);
  assert.match(enAsk.prompt, /Explain this passage in context/);
  assert.match(frAsk.prompt, /Explique ce passage dans son contexte/);
});

test('createComposedWorkbenchHost routes single-consumer messages to one surface only and prefers visible editor panel', async () => {
  const { createComposedWorkbenchHost, createSerializedAsyncUpdater } = loadWithVscodeMock(
    path.join(distSrc, 'host', 'workbenchSurfaceRouter.js'),
    {},
  );

  const sidebarCalls = [];
  const panelCalls = [];
  let sidebarVisible = true;
  let panelOpen = true;
  let panelVisible = true;

  const sidebar = {
    show: async () => sidebarCalls.push('show'),
    syncState: async () => sidebarCalls.push('syncState'),
    postMessage: async (msg) => sidebarCalls.push(['post', msg.type]),
    setRefreshHandler: () => undefined,
    adoptOperationScope: () => sidebarCalls.push('adopt'),
    resolveWebviewUriForPath: () => undefined,
    isVisible: () => sidebarVisible,
  };
  const panel = {
    get isOpen() { return panelOpen; },
    open: async () => panelCalls.push('open'),
    reveal: () => panelCalls.push('reveal'),
    collapseToSidebar: async () => panelCalls.push('collapse'),
    syncState: async () => panelCalls.push('syncState'),
    postHostMessage: async (msg) => { panelCalls.push(['post', msg.type]); return true; },
    adoptOperationScope: () => panelCalls.push('adopt'),
    resolveWebviewUriForPath: (p) => `vscode-webview://panel${p}`,
    isVisible: () => panelVisible,
  };

  const host = createComposedWorkbenchHost(sidebar, panel);

  // Prompt submission must NEVER fan out to both surfaces (would double-submit LLM turn).
  await host.postMessage({ type: 'ui/coachPrompt', payload: { draft: 'hi', submit: true } });
  await host.postMessage({ type: 'ui/coachDraftPrefill', payload: { draft: 'hi', draftId: 'd1' } });
  assert.equal(sidebarCalls.length, 0);
  assert.deepEqual(panelCalls, [['post', 'ui/coachPrompt'], ['post', 'ui/coachDraftPrefill']]);

  // revealActiveSurface prefers visible editor panel; falls back to sidebar when panel closed.
  await host.revealActiveSurface();
  assert.equal(panelCalls.at(-1), 'reveal');
  panelOpen = false;
  panelVisible = false;
  await host.revealActiveSurface();
  assert.equal(sidebarCalls.at(-1), 'show');

  // Broadcast messages (e.g. stream/chunk) still reach both surfaces; adopt & resolveUri forward cleanly.
  panelOpen = true;
  await host.postMessage({ type: 'stream/chunk', payload: { messageId: 'm1', chunk: 'a' } });
  assert.deepEqual(sidebarCalls.at(-1), ['post', 'stream/chunk']);
  assert.deepEqual(panelCalls.at(-1), ['post', 'stream/chunk']);
  host.adoptOperationScope();
  assert.equal(sidebarCalls.at(-1), 'adopt');
  assert.equal(panelCalls.at(-1), 'adopt');
  assert.equal(host.resolveWebviewUriForPath('/img.png'), 'vscode-webview://panel/img.png');

  // Serialized updater coalesces overlapping invocations without concurrent clobber.
  let active = 0;
  let maxActive = 0;
  let runs = 0;
  const updater = createSerializedAsyncUpdater(async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    runs += 1;
    await new Promise((resolve) => setTimeout(resolve, 15));
    active -= 1;
  });
  await Promise.all([updater(), updater(), updater()]);
  assert.equal(maxActive, 1, 'overlapping derived-state updates must never execute concurrently');
  assert.equal(runs, 2, 'one active + one coalesced follow-up run');
});

test('dispatchSurfaceMessage maintains operation/lifecycle, preferred language, liveFollow, and error persistence settlement', async () => {
  const routerMod = loadWithVscodeMock(
    path.join(distSrc, 'host', 'commandBus.js'),
    { env: { language: 'en-US' } },
  );
  // Require sibling modules from the SAME cache populated by loadWithVscodeMock above.
  const { SidebarOperationScope } = require(path.join(distSrc, 'host', 'sidebarOperationScope.js'));
  const { COMMAND_IDS } = require(path.join(distSrc, 'core', 'constants.js'));
  const langState = require(path.join(distSrc, 'commands', 'hostLanguageState.js'));

  const posted = [];
  let liveFollow = true;
  let syncCalls = 0;
  let commandBehavior = async () => ({
    ok: true,
    message: 'Need key',
    ui: { focusProviderApiKey: true },
  });

  const scope = { generation: 2, workspaceId: 'ws-1', sessionId: 's-1', revision: 4 };
  const host = {
    surfaceId: 'editor',
    logPrefix: '[workbench-panel]',
    outputChannel: { appendLine() {} },
    commandRegistry: { execute: async (id, payload) => commandBehavior(id, payload) },
    operationScope: new SidebarOperationScope(() => scope),
    isAttached: () => true,
    onReady: async () => undefined,
    acknowledgeState: () => undefined,
    notifyDraftApplied: () => undefined,
    setLiveFollow: (enabled) => { liveFollow = enabled; },
    collapseToSidebar: async () => undefined,
    currentScope: () => scope,
    transportScope: () => scope,
    transportMaxRevision: () => 4,
    syncState: async () => { syncCalls += 1; },
    refreshHostAndSync: async () => { syncCalls += 1; },
    synchronizeAppliedState: async () => true,
    onCommandComplete: async () => undefined,
    postMessage: async (msg) => { posted.push(msg); return true; },
    deliverMessage: async (msg) => { posted.push(msg); return true; },
  };

  // webview/ready propagates preferred language; ui/liveFollow toggles liveFollow.
  await routerMod.dispatchSurfaceMessage(host, {
    type: 'webview/ready',
    payload: { language: 'ja-JP' },
  });
  assert.equal(langState.getWebviewPreferredLanguage(), 'ja-JP');
  langState.setWebviewPreferredLanguage(undefined);

  await routerMod.dispatchSurfaceMessage(host, {
    type: 'ui/liveFollow',
    payload: { enabled: false },
  });
  assert.equal(liveFollow, false);

  // Command with operation identity emits pending -> running -> succeeded + focusProviderApiKey restoreView.
  await routerMod.dispatchSurfaceMessage(host, {
    type: 'command/execute',
    payload: { commandId: COMMAND_IDS.openWorkbench },
    operation: { requestId: 'req-1', generation: 2, workspaceId: 'ws-1', sessionId: 's-1', revision: 4 },
  });
  const phases = posted
    .filter((m) => m.type === 'operation/lifecycle')
    .map((m) => m.payload.phase);
  assert.deepEqual(phases, ['pending', 'running', 'succeeded']);
  assert.ok(posted.some((m) => m.type === 'ui/restoreView' && m.payload.focusProviderApiKey === true));

  // Outdated UI scope is rejected with interrupted + forceFull resync.
  posted.length = 0;
  const beforeSync = syncCalls;
  await routerMod.dispatchSurfaceMessage(host, {
    type: 'command/execute',
    payload: { commandId: COMMAND_IDS.openWorkbench },
    operation: { requestId: 'req-stale', generation: 1, workspaceId: 'ws-1', sessionId: 's-1', revision: 4 },
  });
  assert.ok(posted.some((m) => m.type === 'operation/lifecycle' && m.payload.phase === 'interrupted'));
  assert.equal(syncCalls, beforeSync + 1);

  // Thrown training persistence command settles training/persistenceAck with ok:false + operation failed.
  posted.length = 0;
  commandBehavior = async () => { throw new Error('network boom'); };
  await routerMod.dispatchSurfaceMessage(host, {
    type: 'command/execute',
    payload: {
      commandId: COMMAND_IDS.trainingCardStatusTransition,
      payload: { cardId: 'c-1', newStatus: 'completed', __trainerTrainingPersistenceId: 'persist-1' },
    },
    operation: { requestId: 'req-fail', generation: 2, workspaceId: 'ws-1', sessionId: 's-1', revision: 4 },
  });
  assert.ok(posted.some((m) => m.type === 'operation/lifecycle' && m.payload.phase === 'failed'));
  assert.ok(posted.some((m) => m.type === 'training/persistenceAck' && m.payload.ok === false));
});

test('WorkspaceTrustGuard ignores pseudo-editors, forgets closed docs, avoids sync fs I/O, and multi-root snapshot resolves active folder', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-trust-parity-'));
  const rootA = path.join(tempRoot, 'proj-a');
  const rootB = path.join(tempRoot, 'proj-b');
  fs.mkdirSync(rootA, { recursive: true });
  fs.mkdirSync(rootB, { recursive: true });
  const fileB = path.join(rootB, 'app.ts');
  const helperB = path.join(rootB, 'helper.ts');
  fs.writeFileSync(fileB, "import { x } from './helper';\nexport const y = x;\n");
  fs.writeFileSync(helperB, 'export const x = 1;\n');

  const docB = {
    uri: { scheme: 'file', authority: '', path: fileB, fsPath: fileB, toString: () => `file://${fileB}` },
    languageId: 'typescript',
    version: 1,
    isClosed: false,
    getText: () => fs.readFileSync(fileB, 'utf8'),
  };
  const editorB = { document: docB, selection: { isEmpty: true, start: { line: 0, character: 0 }, end: { line: 0, character: 0 } } };
  const outputEditor = {
    document: {
      uri: { scheme: 'output', authority: '', path: 'extension-output-1', fsPath: 'extension-output-1', toString: () => 'output:extension-output-1' },
      languageId: 'Log',
      version: 1,
      isClosed: false,
      getText: () => 'log line',
    },
    selection: { isEmpty: true },
  };

  const folders = [
    { name: 'proj-a', uri: { scheme: 'file', authority: '', path: rootA, fsPath: rootA, toString: () => `file://${rootA}` } },
    { name: 'proj-b', uri: { scheme: 'file', authority: '', path: rootB, fsPath: rootB, toString: () => `file://${rootB}` } },
  ];
  const vscodeMock = {
    RelativePattern: class { constructor(base, pattern) { this.base = base; this.pattern = pattern; } },
    workspace: {
      isTrusted: true,
      workspaceFolders: folders,
      getWorkspaceFolder: (uri) => folders.find((f) => uri.fsPath.startsWith(f.uri.fsPath)),
      asRelativePath: (uri) => path.relative(rootB, typeof uri === 'string' ? uri : uri.fsPath),
      findFiles: async () => [],
      fs: { readFile: async (uri) => fs.readFileSync(uri.fsPath) },
    },
    window: { activeTextEditor: editorB },
    languages: { getDiagnostics: () => [] },
    DiagnosticSeverity: { Error: 0, Warning: 1 },
    env: { language: 'en-US' },
  };

  const { WorkspaceTrustGuard } = loadWithVscodeMock(path.join(distSrc, 'core', 'workspaceTrust.js'), vscodeMock);
  const { buildWorkspaceFileSnapshot } = loadWithVscodeMock(path.join(distSrc, 'core', 'workspaceFileSnapshot.js'), vscodeMock);

  const guard = new WorkspaceTrustGuard();
  guard.rememberActiveEditor(editorB);

  // Focusing Output panel must NOT overwrite lastActiveEditor.
  vscodeMock.window.activeTextEditor = outputEditor;
  guard.rememberActiveEditor(outputEditor);
  assert.equal(guard.getLastActiveEditor(), editorB);

  // getSnapshot() must not call sync fs.existsSync/fs.statSync on main thread.
  const origExists = fs.existsSync;
  const origStat = fs.statSync;
  let syncCalls = 0;
  fs.existsSync = () => { syncCalls += 1; return false; };
  fs.statSync = () => { syncCalls += 1; throw new Error('unexpected sync stat'); };
  try {
    guard.getSnapshot();
  } finally {
    fs.existsSync = origExists;
    fs.statSync = origStat;
  }
  assert.equal(syncCalls, 0, 'getSnapshot must never invoke synchronous fs.existsSync/statSync');

  // Background async related-files lookup populates cache shortly after.
  await new Promise((resolve) => setTimeout(resolve, 60));
  const afterAsync = guard.getSnapshot();
  assert.deepEqual(afterAsync.relatedFiles, [helperB]);

  // When webview focus clears activeTextEditor in multi-root workspace, snapshot still binds to proj-b (not folders[0] proj-a!).
  vscodeMock.window.activeTextEditor = undefined;
  const snap = await buildWorkspaceFileSnapshot(
    { trustGuard: guard, getHostState: () => ({ workspace: { activeWorkspaceRoot: rootB, workspaceFolder: rootB } }) },
    { trusted: true },
  );
  assert.ok(snap);
  assert.equal(snap.root_uri, `file://${rootB}`);
  assert.ok(snap.contents['app.ts'], 'prioritized active editor from proj-b should be included in snapshot contents');

  // Closing the document evicts it cleanly.
  docB.isClosed = true;
  assert.equal(guard.getLastActiveEditor(), undefined);
  guard.forgetClosedDocument(docB);
  assert.equal(guard.getLastActiveEditor(), undefined);

  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('SidecarProcessManager silently falls back on default port 8765 but warns once on explicit custom port, and ignores non-Trainer server/ dirs', async () => {
  const occupied = net.createServer();
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve));
  const busyPort = occupied.address().port;

  try {
    let inspectResult = { defaultValue: busyPort, globalValue: undefined, workspaceValue: undefined, workspaceFolderValue: undefined };
    const warnings = [];
    const tempWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-dev-ws-'));
    fs.mkdirSync(path.join(tempWorkspace, 'server'), { recursive: true });
    // Note: NO run_sidecar.py inside tempWorkspace/server!

    const vscodeMock = {
      ExtensionMode: { Production: 1, Development: 2, Test: 3 },
      EventEmitter: class {
        constructor() { this._listeners = []; this.event = (fn) => { this._listeners.push(fn); return { dispose() {} }; }; }
        fire(v) { this._listeners.forEach((fn) => fn(v)); }
        dispose() {}
      },
      workspace: {
        isTrusted: true,
        workspaceFolders: [{ uri: { fsPath: tempWorkspace } }],
        getConfiguration: () => ({
          get: (key, def) => (key === 'sidecar.port' ? busyPort : def),
          inspect: (key) => (key === 'sidecar.port' ? inspectResult : undefined),
        }),
      },
      window: {
        showWarningMessage: (msg) => { warnings.push(msg); return Promise.resolve(undefined); },
      },
      env: { language: 'en-US' },
    };

    const { SidecarProcessManager } = loadWithVscodeMock(
      path.join(distSrc, 'core', 'sidecarProcessManager.js'),
      vscodeMock,
    );
    const manager = new SidecarProcessManager(
      {
        extensionPath: path.join(tempWorkspace, 'fake-ext'),
        extensionMode: 2, // Development
        globalStorageUri: { fsPath: path.join(tempWorkspace, 'storage') },
      },
      { appendLine() {} },
    );

    // 1. Default port collision (inspect has no global/workspace override): NO warning toast!
    const fallbackPort = await manager.resolveLaunchPort(new Set());
    assert.notEqual(fallbackPort, busyPort);
    assert.equal(warnings.length, 0, 'default port collision must fall back silently without warning toast');

    // 2. Explicit user-configured port collision: shows localized warning once!
    inspectResult = { defaultValue: 8765, globalValue: busyPort };
    const fallbackPort2 = await manager.resolveLaunchPort(new Set());
    assert.notEqual(fallbackPort2, busyPort);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], new RegExp(String(busyPort)));

    // 3. Development-mode resolveServerDirectory must NOT pick a learner's unrelated server/ directory lacking run_sidecar.py.
    const resolvedDir = manager.resolveServerDirectory();
    assert.notEqual(resolvedDir, path.join(tempWorkspace, 'server'));

    fs.rmSync(tempWorkspace, { recursive: true, force: true });
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }
});

test('SidebarVisibilityRecovery grace window prevents destructive HTML rebuild right after refreshHtml', async () => {
  const { SidebarVisibilityRecovery } = loadWithVscodeMock(
    path.join(distSrc, 'host', 'sidebarVisibilityRecovery.js'),
    {},
  );

  let refreshed = 0;
  const view = { visible: true, webview: { html: '<html>booting</html>' } };
  const render = {
    awaitingLifecycleAck: true,
    lastLifecycleAckAt: 0,
    lastHtmlRefreshedAt: Date.now(),
    refreshHtml: async () => {
      refreshed += 1;
      render.lastHtmlRefreshedAt = Date.now();
    },
  };
  const recovery = new SidebarVisibilityRecovery({
    outputChannel: { appendLine() {} },
    currentView: () => view,
    render,
    isHostStateDirty: () => false,
    resetSyncedPayload: () => undefined,
    refreshHostAndSync: async () => undefined,
  });

  // 1. Visibility event immediately (<1200ms) after refreshHtml must NOT rebuild booting webview.
  await recovery.syncVisibleState(view, 'visibility');
  assert.equal(refreshed, 0, 'immediate visibility event within 1200ms of refreshHtml must not destroy and rebuild booting webview');

  // 2. Once >1200ms have elapsed without an ack, visibility recovery DOES rebuild.
  render.lastHtmlRefreshedAt = Date.now() - 2_000;
  await recovery.syncVisibleState(view, 'visibility');
  assert.equal(refreshed, 1);
  recovery.clear();
});

test('HostLanguageFeatures degrades safely when SymbolKind/getDiagnostics are absent or LSP providers throw', async () => {
  const { HostLanguageFeatures } = loadWithVscodeMock(
    path.join(distSrc, 'host', 'languageFeatures.js'),
    {
      commands: {
        executeCommand: async () => { throw new Error('LSP crashed'); },
      },
      languages: {},
    },
  );
  const features = new HostLanguageFeatures();

  // Pseudo-editor schemes are skipped immediately.
  const skipped = await features.collectEditorLanguageContext(
    { scheme: 'output', fsPath: 'out' },
    { active: { line: 0, character: 0 } },
  );
  assert.deepEqual(skipped, {});

  // File URI with crashing LSP + missing getDiagnostics returns cleanly without throwing.
  const degraded = await features.collectEditorLanguageContext(
    { scheme: 'file', fsPath: '/tmp/a.py' },
    { active: { line: 0, character: 0 } },
  );
  assert.deepEqual(degraded, {});
});

test('uriMatchesFolder matches Windows drive-letter case differences when both path and fsPath are populated, rejects empty path, and handles remote URIs', () => {
  const { uriMatchesFolder } = loadWithVscodeMock(
    path.join(distSrc, 'core', 'editorContextHelpers.js'),
    {},
  );

  // Real VS Code on Windows populates BOTH uri.path ("/c:/...") and uri.fsPath ("c:\\...").
  const winFolder = {
    name: 'ProjB',
    uri: { scheme: 'file', authority: '', path: '/C:/Users/Alice/ProjB', fsPath: 'C:\\Users\\Alice\\ProjB' },
  };
  const winFileLowerDrive = {
    scheme: 'file',
    authority: '',
    path: '/c:/Users/Alice/ProjB/src/app.ts',
    fsPath: 'c:\\Users\\Alice\\ProjB\\src\\app.ts',
  };
  const winSiblingPrefix = {
    scheme: 'file',
    authority: '',
    path: '/c:/Users/Alice/ProjB2/src/app.ts',
    fsPath: 'c:\\Users\\Alice\\ProjB2\\src\\app.ts',
  };
  assert.equal(uriMatchesFolder(winFileLowerDrive, winFolder), true);
  assert.equal(uriMatchesFolder(winSiblingPrefix, winFolder), false);

  // Empty paths without fsPath must never falsely match.
  assert.equal(
    uriMatchesFolder(
      { scheme: 'file', authority: '', path: '', fsPath: '' },
      { name: 'empty', uri: { scheme: 'file', authority: '', path: '', fsPath: '' } },
    ),
    false,
  );

  // Remote workspace URI matching uses POSIX path containment + exact scheme/authority.
  const remoteFolder = {
    name: 'repo',
    uri: { scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/home/dev/repo', fsPath: '/home/dev/repo' },
  };
  assert.equal(
    uriMatchesFolder(
      { scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/home/dev/repo/main.py', fsPath: '/home/dev/repo/main.py' },
      remoteFolder,
    ),
    true,
  );
  assert.equal(
    uriMatchesFolder(
      { scheme: 'vscode-remote', authority: 'ssh-remote+other', path: '/home/dev/repo/main.py', fsPath: '/home/dev/repo/main.py' },
      remoteFolder,
    ),
    false,
  );
});
