'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const distSrc = path.resolve(__dirname, '..', 'dist', 'extension', 'src');
const loadDist = (rel, vscodeMock) => loadWithVscodeMock(path.join(distSrc, rel), vscodeMock);

class MockRange {
  constructor(sLine, sChar, eLine, eChar) {
    this.start = { line: sLine, character: sChar };
    this.end = { line: eLine, character: eChar };
    this.active = this.end;
    this.isEmpty = sLine === eLine && sChar === eChar;
  }
  intersection() { return this; }
}

test('editor selection allows untitled scratchpads, notebook cells, dynamic fences, and blocks binary', async () => {
  const posted = [];
  const lines = ['const s = ```md```;', 'console.log(s);'];
  const makeMock = (uri, textLines = lines) => ({
    Range: MockRange,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    window: {
      activeTextEditor: {
        document: {
          uri, languageId: 'typescript', lineCount: textLines.length,
          lineAt: (i) => ({ text: textLines[i], range: new MockRange(i, 0, i, textLines[i].length) }),
          getText: (r) => (r ? textLines.slice(r.start.line, r.end.line + 1).join('\n') : textLines.join('\n')),
        },
        selection: new MockRange(0, 0, textLines.length - 1, textLines[textLines.length - 1].length),
      },
    },
    workspace: { asRelativePath: (u) => path.basename(u.path || u.fsPath || 'file') },
    languages: { getDiagnostics: () => [] },
  });
  const ctx = {
    getHostState: () => ({ bootstrap: { memory: { workspace: { responseLanguage: 'en-US' } } } }),
    workbench: { show: async () => {}, syncState: async () => {}, postMessage: async (m) => { posted.push(m); } },
  };

  const untitledMod = loadDist('commands/editorSelectionCommands.js', makeMock({ scheme: 'untitled', path: 'Untitled-1', fsPath: 'Untitled-1' }));
  assert.equal((await untitledMod.askCoachAboutEditorSelectionCommand(ctx, 'explain')).ok, true);
  assert.match(posted[0].payload.draft, /Untitled-1:1-2/);
  assert.match(posted[0].payload.draft, /````typescript\nconst s = ```md```;/);

  const nbMod = loadDist('commands/editorSelectionCommands.js', makeMock({ scheme: 'vscode-notebook-cell', path: '/repo/lab.ipynb', fsPath: '/repo/lab.ipynb' }, ['x = 42']));
  assert.equal((await nbMod.askCoachAboutEditorSelectionCommand(ctx, 'explain')).ok, true);
  assert.match(posted[1].payload.draft, /lab\.ipynb \(cell\):1/);

  const binMod = loadDist('commands/editorSelectionCommands.js', makeMock({ scheme: 'file', path: '/repo/a.bin', fsPath: '/repo/a.bin' }, ['ELF\u0000\u0001\u0002']));
  const binRes = await binMod.askCoachAboutEditorSelectionCommand(ctx, 'explain');
  assert.equal(binRes.ok, false);
  assert.match(binRes.message, /binary data/i);
});

test('WorkspaceTrustGuard bounds selections, skips untitled recentFiles, tracks delete/rename, and persists Study Project', () => {
  const hugeSelection = 'a'.repeat(20_000);
  const vscodeMock = {
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    workspace: { isTrusted: true, workspaceFolders: [{ uri: { scheme: 'file', fsPath: '/repo', toString: () => 'file:///repo' } }] },
    window: {
      activeTextEditor: {
        document: { uri: { scheme: 'file', fsPath: '/repo/big.ts', toString: () => 'file:///repo/big.ts' }, languageId: 'typescript', version: 1, getText: () => hugeSelection },
        selection: new MockRange(0, 0, 0, 20_000),
      },
    },
    languages: { getDiagnostics: () => [] },
    env: {},
  };
  const { WorkspaceTrustGuard } = loadDist('core/workspaceTrust.js', vscodeMock);
  const guard = new WorkspaceTrustGuard();
  const snap = guard.getSnapshot();
  assert.equal(snap.selectionText.length, 8_000);
  assert.deepEqual(snap.recentFiles, ['/repo/big.ts']);

  vscodeMock.window.activeTextEditor = {
    document: { uri: { scheme: 'untitled', fsPath: 'Untitled-1', path: 'Untitled-1' }, languageId: 'python', version: 1, getText: () => 'x = 1' },
    selection: new MockRange(0, 0, 0, 0),
  };
  assert.ok(!guard.getSnapshot().recentFiles.includes('Untitled-1'));

  guard.renameTrackedPaths([{ oldPath: '/repo/big.ts', newPath: '/repo/renamed.ts' }]);
  assert.deepEqual(guard.getSnapshot().recentFiles, ['/repo/renamed.ts']);
  guard.forgetDeletedPaths(['/repo/renamed.ts']);
  assert.deepEqual(guard.getSnapshot().recentFiles, []);

  // Empty-window Study Project persistence across reload
  const store = new Map([['trainer.workspace.preferredProject', 'study://algorithms']]);
  const emptyMock = { workspace: { isTrusted: true, workspaceFolders: [] }, window: {}, languages: { getDiagnostics: () => [] }, env: {} };
  const { attachPreferredWorkspaceProjectPersistence } = loadDist('host/sidecarAutoRecovery.js', emptyMock);
  const emptyGuard = new (loadDist('core/workspaceTrust.js', emptyMock).WorkspaceTrustGuard)();
  attachPreferredWorkspaceProjectPersistence({ workspaceState: { get: (k) => store.get(k), update: async (k, v) => { store.set(k, v); } } }, emptyGuard);
  assert.equal(emptyGuard.getPreferredWorkspaceProject(), 'study://algorithms');
  emptyGuard.setPreferredWorkspaceProject('study://linear-algebra');
  assert.equal(store.get('trainer.workspace.preferredProject'), 'study://linear-algebra');
});

test('evaluateCurrentFileCommand gives 1-Glance localized reasons for git diff, untitled, binary, and >1MB files', async () => {
  const warnings = [];
  const makeEvalCtx = () => ({
    trustGuard: { ensureTrusted: async () => true, getLastActiveEditor: () => undefined },
    getHostState: () => ({ workspace: {}, bootstrap: { memory: { workspace: { responseLanguage: 'en-US' } } } }),
    sidecarManager: { ensureRunning: async () => { throw new Error('must not call sidecar'); } },
    workbench: { syncState: async () => {} },
  });

  const gitRes = await loadDist('commands/evaluationCommands.js', {
    window: { activeTextEditor: { document: { uri: { scheme: 'git', fsPath: '/repo/a.py' }, languageId: 'python', getText: () => 'x' } }, showWarningMessage: (m) => { warnings.push(m); } },
    workspace: { workspaceFolders: [] },
  }).evaluateCurrentFileCommand(makeEvalCtx());
  assert.equal(gitRes.ok, false);
  assert.match(gitRes.message, /diff, Output, or Debug/i);

  const untRes = await loadDist('commands/evaluationCommands.js', {
    window: { activeTextEditor: { document: { uri: { scheme: 'untitled', fsPath: 'Untitled-1' }, languageId: 'python', getText: () => 'print(1)' } }, showWarningMessage: (m) => { warnings.push(m); } },
    workspace: { workspaceFolders: [] },
  }).evaluateCurrentFileCommand(makeEvalCtx());
  assert.equal(untRes.ok, false);
  assert.match(untRes.message, /Save the file first/i);

  const bigDoc = {
    uri: { scheme: 'file', fsPath: '/repo/huge.ts' }, languageId: 'typescript', lineCount: 1,
    lineAt: () => ({ text: '', range: { end: { line: 0, character: 1_500_000 } } }),
    offsetAt: () => 1_500_000,
    getText: () => { throw new Error('should not read full >1MB text'); },
  };
  const bigRes = await loadDist('commands/evaluationCommands.js', {
    window: { activeTextEditor: { document: bigDoc }, showWarningMessage: (m) => { warnings.push(m); } },
    workspace: { workspaceFolders: [] },
  }).evaluateCurrentFileCommand(makeEvalCtx());
  assert.equal(bigRes.ok, false);
  assert.match(bigRes.message, /1 MB/i);
  assert.ok(warnings.length >= 3);
});

test('LocalWorkspaceGateway prefers active usable editor folder in multi-root workspace', () => {
  const folderA = { uri: { scheme: 'file', authority: '', path: '/ws/a', fsPath: '/ws/a' } };
  const folderB = { uri: { scheme: 'file', authority: '', path: '/ws/b', fsPath: '/ws/b' } };
  const activeDocUri = { scheme: 'file', authority: '', path: '/ws/b/app.ts', fsPath: '/ws/b/app.ts' };
  const { LocalWorkspaceGateway } = loadDist('workspace/localWorkspaceGateway.js', {
    env: {},
    window: { activeTextEditor: { document: { uri: activeDocUri, isClosed: false } } },
    workspace: { workspaceFolders: [folderA, folderB], getWorkspaceFolder: (u) => (u.fsPath.startsWith('/ws/b') ? folderB : folderA) },
  });
  assert.equal(new LocalWorkspaceGateway().location().displayPath, '/ws/b');
});

test('dual-surface parity: Editor Panel preserves viewColumn, revives on restart, and sidebar queues pre-ready prompts', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
  assert.ok(manifest.activationEvents.includes('onWebviewPanel:trainer.workbench'));

  const revealedColumns = [];
  const panelMessages = [];
  let onPanelMessage;
  const fakePanel = {
    viewColumn: 2, visible: true, active: true,
    webview: {
      options: {}, html: '', cspSource: 'vscode-webview:',
      asWebviewUri: (u) => ({ toString: () => `webview:${u.fsPath || u.path}` }),
      postMessage: async (m) => { panelMessages.push(m); return true; },
      onDidReceiveMessage: (cb) => { onPanelMessage = cb; return { dispose() {} }; },
    },
    reveal: (col) => { revealedColumns.push(col); },
    onDidDispose: () => ({ dispose() {} }),
    onDidChangeViewState: () => ({ dispose() {} }),
    dispose: () => {},
  };
  const vscodeMock = {
    ViewColumn: { Active: -1, Beside: -2 },
    Uri: { file: (p) => ({ scheme: 'file', fsPath: p, path: p, toString: () => `file://${p}` }), joinPath: (b, ...p) => ({ fsPath: path.join(b.fsPath, ...p), path: path.join(b.fsPath, ...p) }) },
    workspace: { workspaceFolders: [], fs: { stat: async () => ({}) } },
    window: { createWebviewPanel: () => fakePanel },
  };
  const { WorkbenchEditorPanel } = loadDist('host/workbenchEditorPanel.js', vscodeMock);
  const { createComposedWorkbenchHost } = loadDist('host/workbenchSurfaceRouter.js', vscodeMock);
  const { WorkbenchSidebarController } = loadDist('host/workbenchSidebarController.js', vscodeMock);
  const { createDefaultBootstrapData } = loadDist('core/workbenchData.js', vscodeMock);
  const state = {
    workspace: { trusted: true },
    sidecar: { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
    streamingState: { isStreaming: false, streamedContent: '', agentActivity: [] },
    bootstrap: createDefaultBootstrapData({ trusted: true }, undefined, { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true }, 'en-US'),
  };
  let refreshedCount = 0;
  const extCtx = { extensionUri: { fsPath: path.resolve(__dirname, '..') }, subscriptions: [] };
  const panelCtrl = new WorkbenchEditorPanel(extCtx, { execute: async () => ({ ok: true }) }, () => state, { appendLine() {} }, async () => {});
  const sidebarCtrl = new WorkbenchSidebarController(extCtx, { execute: async () => ({ ok: true }) }, () => state, { appendLine() {} });
  const composed = createComposedWorkbenchHost(sidebarCtrl, panelCtrl);
  composed.setRefreshHandler(async () => { refreshedCount += 1; });

  await panelCtrl.revive(fakePanel, { activeView: 'plan' });
  panelCtrl.reveal();
  assert.deepEqual(revealedColumns, [2], 'must preserve Column 2 instead of forcing ViewColumn.Active');
  await onPanelMessage({ type: 'webview/ready', payload: { language: 'en-US' } });
  await onPanelMessage({ type: 'request/bootstrap' });
  assert.equal(refreshedCount, 1, 'Editor Panel request/bootstrap invokes shared refreshHandler');
  assert.ok(panelMessages.some((m) => m.type === 'ui/restoreView' && m.payload.activeView === 'plan'));

  assert.equal(await sidebarCtrl.deliverMessage({ type: 'ui/coachPrompt', payload: { draft: 'PDF excerpt', submit: false } }), false);
  const pending = sidebarCtrl.outboundLog.takePending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].type, 'ui/coachPrompt');
  panelCtrl.dispose();
  sidebarCtrl.dispose();
});

test('post-turn refresh detects all #128 actions + host clear commands + SSE + stale-clear mappers', async () => {
  const { detectPostTurnMutationNeeds } = loadDist('commands/session/postTurnRefresh.js', {});
  for (const action of ['clear_learning_state', 'clear_plan', 'clear_training', 'clear_reviews', 'archive_card', 'skip_card', 'update_goal', 'clear_goal']) {
    assert.equal(detectPostTurnMutationNeeds([{ name: 'manage_learning_task', args: { action }, status: 'succeeded' }]).refreshMemorySummary, true, action);
  }
  const forgetNeeds = detectPostTurnMutationNeeds([{ name: 'manage_learning_task', args: { action: 'forget_memory' }, status: 'succeeded' }]);
  assert.equal(forgetNeeds.refreshMemorySummary, true);
  assert.equal(forgetNeeds.refreshUserIdentity, true);
  // Non-streaming SessionMessageResponse shape (`agent_meta.tool_events` + `reply.metadata.parts` with `result.action` only)
  const nonStreamClear = detectPostTurnMutationNeeds([], {
    agent_meta: { tool_events: [{ type: 'tool_result', name: 'manage_learning_task', result: { ok: true, action: 'clear_learning_state' } }] },
  });
  assert.equal(nonStreamClear.refreshMemorySummary, true);
  const nonStreamForget = detectPostTurnMutationNeeds([], {
    reply: { metadata: { parts: [{ type: 'tool_result', name: 'manage_learning_task', result: { ok: true, action: 'forget_memory' } }], memory_updates: [{ id: 'm1' }] } },
  });
  assert.equal(nonStreamForget.refreshMemorySummary, true);
  assert.equal(nonStreamForget.refreshUserIdentity, true);

  const postedRoutes = [];
  let syncCalls = 0;
  let activeLang = 'en-US';
  const { clearPlanCommand, resetTrainingCommand, clearReviewsCommand } = loadDist('commands/learningClearCommands.js', {});
  const { createDefaultBootstrapData } = loadDist('core/workbenchData.js', {});
  const bootstrap = createDefaultBootstrapData({ trusted: true }, undefined, { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true }, 'en-US');
  const clearCtx = {
    trustGuard: { ensureTrusted: async () => true },
    sidecarManager: { ensureRunning: async () => ({ lifecycle: 'ready', port: 34891 }) },
    sidecarClient: {
      postJson: async (_p, route, body) => { postedRoutes.push({ route, body }); return { ok: true, summary: 'Cleared.', snapshot: { plan: null, plan_runtime_status: null, review_queue_summary: '', next_review_due: null } }; },
      getJson: async () => ({ due_reviews: [], plan: null, plan_runtime_status: null, review_queue_summary: '', next_review_due: null, workspace: { latest_plan_runtime: null } }),
    },
    getSessionId: () => 'sess-empty-1',
    getHostState: () => ({ workspace: { trusted: true }, bootstrap: { ...bootstrap, memory: { ...bootstrap.memory, workspace: { ...bootstrap.memory.workspace, responseLanguage: activeLang } } } }),
    patchWorkbenchData: async () => {},
    workbench: { syncState: async () => { syncCalls += 1; } },
    outputChannel: { appendLine() {} },
  };
  assert.equal((await clearPlanCommand(clearCtx, { stageId: 'stage-2' })).ok, true);
  assert.equal((await resetTrainingCommand(clearCtx, { includeReviews: true })).ok, true);
  activeLang = 'fr-FR';
  const frRes = await clearReviewsCommand(clearCtx, {});
  assert.equal(frRes.ok, true);
  assert.equal(frRes.message, 'La file de révision a été vidée.');
  assert.deepEqual(postedRoutes.map((x) => x.route), ['/v1/learning/plan/action', '/v1/learning/training/cards', '/v1/learning/training/cards']);
  assert.deepEqual(postedRoutes.map((x) => x.body.op), ['clear', 'reset', 'clear_reviews']);
  assert.equal(postedRoutes[0].body.workspace_id, 'workspace-default');
  assert.equal(postedRoutes[0].body.response_language, 'en-US');
  assert.equal(postedRoutes[2].body.response_language, 'fr-FR');
  assert.equal(postedRoutes[0].body.stage_id, 'stage-2');
  assert.equal(postedRoutes[1].body.include_reviews, true);
  assert.equal(syncCalls, 3);

  const { mapReviewQueueChrome } = loadDist('core/workbenchData/recovery.js', {});
  assert.deepEqual(mapReviewQueueChrome('', null, '3 reviews due', '2026-12-14', 'ws-1', 'ws-1'), { reviewQueueSummary: '', nextReviewDue: undefined });
  const { mapPlanRuntimeStatus } = loadDist('core/workbenchData/planAndCoachingMappers.js', {});
  assert.equal(mapPlanRuntimeStatus(null, { plan: null, plan_runtime_status: null }, { currentStage: 'Old', reviewPoints: [] }, 'ws-1', 'ws-1'), undefined);
  const { mapMemory } = loadDist('core/workbenchData/memoryAndResourceMappers.js', {});
  assert.equal(mapMemory({ workspace: { workspace_id: 'ws-1', latest_plan_runtime: null } }, { workspace: { workspaceId: 'ws-1', latestPlanRuntime: { planId: 'old' } }, dueReviews: [], resources: [], mastered: [], weaknesses: [], recentEvaluations: [], recentNotes: [] }, 'ws-1', 'ws-1').workspace.latestPlanRuntime, undefined);

  const { BrowserWorkspaceEventStream } = loadDist('browserCapture/eventStream.js', {});
  const receivedEvents = [];
  const stream = new BrowserWorkspaceEventStream({
    getSidecarPort: () => 34891, isWorkbenchVisible: () => true, getWorkspaceId: () => 'ws-1',
    onDraftsPayload: async () => {}, onLibraryPayload: async () => {},
    onLearningStateChanged: async (payload) => { receivedEvents.push(payload); },
  });
  await stream.dispatchFrame({ event: 'workspace_event', data: JSON.stringify({ kind: 'learning_state_changed', workspace_id: 'ws-1' }) });
  await stream.dispatchFrame({ event: 'learning_state_changed', data: JSON.stringify({ action: 'clear_plan' }) });
  assert.equal(receivedEvents.length, 2);
});

test('sidecar auto-recovery, stream invalidation, PDF fragment/CJK/reload/askCoach, and 1-Glance recovery actions', async () => {
  const { createUnexpectedSidecarExitRecovery, resolvePersistedSessionStorageKey } = loadDist('host/sidecarAutoRecovery.js', {});
  const timers = [];
  let starts = 0;
  const recovery = createUnexpectedSidecarExitRecovery({
    isTrusted: () => true, isSurfaceVisible: () => true,
    ensureRunning: async () => { starts += 1; return { lifecycle: 'ready', port: 34891 }; },
    setTimeoutFn: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimeoutFn: (t) => { t.cleared = true; },
  });
  recovery.handleStatus({ lifecycle: 'stopped', detailCode: 'stopped', canStart: true });
  assert.equal(timers.length, 0, 'intentional stop must never auto-restart');
  for (let i = 0; i < 4; i += 1) {
    recovery.handleStatus({ lifecycle: 'stopped', detailCode: 'exited', canStart: true });
    if (timers[i]) timers[i].fn();
  }
  assert.equal(starts, 3, 'bounded to max 3 attempts per window');
  assert.equal(resolvePersistedSessionStorageKey(undefined, 'workspace-default'), 'trainer.session.byWorkspace:workspace-default');

  const cancelCalls = [];
  let streamingState = { isStreaming: true, streamedContent: 'hi', agentActivity: [] };
  const guardsMod = loadDist('commands/session/guards.js', {});
  const streamCtx = {
    sidecarClient: { postJson: async (_p, r, b) => { cancelCalls.push({ r, b }); } },
    getStreamingState: () => streamingState,
    setStreamingState: (next) => { streamingState = next; },
  };
  guardsMod.activeCoachStreams.set(streamCtx, { messageId: 'm-1', abortController: new AbortController(), sidecarPort: 34891, generation: 1 });
  await guardsMod.invalidateActiveTrainerStreams(streamCtx, { awaitCancel: true, resetStreamingState: true });
  assert.equal(streamingState.isStreaming, false);
  assert.equal(cancelCalls.length, 1);

  let onPdfMessage;
  let onFileChange;
  const pdfCoachEvents = [];
  class MockRelativePattern { constructor(base, pattern) { this.base = base; this.pattern = pattern; } }
  const pdfVscode = {
    RelativePattern: MockRelativePattern,
    Uri: { file: (p) => ({ scheme: 'file', fsPath: p, path: p, toString: () => `file://${p}` }) },
    workspace: { createFileSystemWatcher: () => ({ onDidChange: (cb) => { onFileChange = cb; return { dispose() {} }; }, dispose() {} }) },
  };
  const pdfMod = loadDist('features/pdf/pdfjsViewer.js', pdfVscode);
  const pdfHtmlMod = loadDist('features/pdf/pdfjsViewerHtml.js', pdfVscode);
  const keyA = pdfMod.normalizePdfDocKey({ scheme: 'file', fsPath: '/tmp/笔记 notes/第 1 章.pdf', toString: () => 'file:///tmp/%E7%AC%94%E8%AE%B0%20notes/%E7%AC%AC%201%20%E7%AB%A0.pdf#page=5' });
  const keyB = pdfMod.normalizePdfDocKey({ scheme: 'file', fsPath: '/tmp/笔记 notes/第 1 章.pdf', toString: () => 'file:///tmp/笔记 notes/第 1 章.pdf' });
  assert.equal(keyA, keyB);
  assert.equal(pdfMod.parsePdfFragmentPage({ fragment: 'page=14', toString: () => 'file:///a.pdf#page=14' }), 14);
  const html = pdfHtmlMod.buildPdfViewerHtml({ cspSource: 'vscode-webview:', fileName: '第 1 章.pdf', pdfUri: 'x', pdfjsModuleUri: 'm', pdfjsWorkerUri: 'w', initialPage: 14, language: 'zh-CN' });
  assert.match(html, /pdf\/reload/);
  assert.match(html, /searchPrevBtn\.disabled = noHits/);
  const provider = new pdfMod.PdfStudyEditorProvider({
    extensionContext: { extensionPath: path.resolve(__dirname, '..'), extensionUri: { fsPath: path.resolve(__dirname, '..') } },
    getHostState: () => ({ bootstrap: { memory: { workspace: { responseLanguage: 'en-US' } } } }),
    workbench: {
      revealActiveSurface: async () => { pdfCoachEvents.push('reveal'); },
      show: async () => { pdfCoachEvents.push('show'); },
      syncState: async () => { pdfCoachEvents.push('sync'); },
      postMessage: async (m) => { pdfCoachEvents.push(m); },
    },
  });
  let disposePanel;
  await provider.resolveCustomEditor(
    provider.openCustomDocument({ scheme: 'file', fsPath: '/tmp/notes/第 1 章.pdf', path: '/tmp/notes/第 1 章.pdf', fragment: 'page=9', toString: () => 'file:///tmp/notes/doc.pdf#page=9' }),
    {
      webview: { options: {}, html: '', cspSource: 'vscode-webview:', asWebviewUri: (u) => ({ toString: () => `webview:${u.fsPath}` }), postMessage: async () => true, onDidReceiveMessage: (cb) => { onPdfMessage = cb; return { dispose() {} }; } },
      onDidDispose: (cb) => { disposePanel = cb; },
    },
  );
  await onPdfMessage({ type: 'pdf/askCoach', pageNumber: 9, selectedText: 'Bayes theorem' });
  assert.equal(pdfCoachEvents[0], 'reveal');
  assert.equal(pdfCoachEvents[1], 'sync');
  assert.match(pdfCoachEvents[2].payload.draft, /p\.9[\s\S]*Bayes theorem/);
  assert.equal(typeof onFileChange, 'function');
  disposePanel?.();

  const spmMod = loadDist('core/sidecarProcessManager.js', { workspace: {}, window: {}, EventEmitter: class { constructor() { this.event = () => ({ dispose() {} }); } fire() {} dispose() {} } });
  let stopCount = 0;
  let ensureCount = 0;
  const fakeMgr = Object.create(spmMod.SidecarProcessManager.prototype);
  fakeMgr.stop = async () => { stopCount += 1; await new Promise((r) => setTimeout(r, 15)); };
  fakeMgr.ensureRunning = async () => { ensureCount += 1; return { lifecycle: 'ready', port: 34891 }; };
  const [rr1, rr2] = await Promise.all([fakeMgr.restart(), fakeMgr.restart()]);
  assert.equal(stopCount, 1);
  assert.equal(ensureCount, 1);
  assert.equal(rr1.port, rr2.port);

  const warningCalls = [];
  const executedCommands = [];
  const regVscode = {
    workspace: { isTrusted: true },
    commands: { registerCommand: (id, cb) => { regVscode.__cmds.set(id, cb); return { dispose() {} }; }, executeCommand: async (id) => { executedCommands.push(id); } },
    window: { showWarningMessage: async (msg, ...buttons) => { warningCalls.push({ msg, buttons }); return buttons[0]; } },
    __cmds: new Map(),
  };
  const { CommandRegistry } = loadDist('core/commandRegistry.js', regVscode);
  const reg = new CommandRegistry({ appendLine() {} });
  reg.setContext({
    trainerWorkspace: { getRoot: () => '/root' },
    getHostState: () => ({ bootstrap: { memory: { workspace: { responseLanguage: 'zh-CN', trainerWorkspace: { status: 'browse' } } } } }),
    workbench: { syncState: async () => {} },
  });
  reg.register({ subscriptions: [] }, 'trainer.plan.clear', async () => ({ ok: true }));
  await regVscode.__cmds.get('trainer.plan.clear')();
  assert.deepEqual(warningCalls[0].buttons, ['加入 Trainer', '打开 Trainer']);
  assert.deepEqual(executedCommands, ['trainer.workspace.adoptProject']);

  reg.register({ subscriptions: [] }, 'trainer.test.secretThrow', async () => { throw new Error('Bearer sk-secret-1234567890 failed'); });
  const errRes = await reg.execute('trainer.test.secretThrow');
  assert.equal(errRes.ok, false);
  assert.ok(!errRes.message.includes('sk-secret-1234567890'));
});
