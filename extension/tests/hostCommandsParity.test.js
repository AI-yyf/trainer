'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const distSrc = path.resolve(__dirname, '..', 'dist', 'extension', 'src');

test('evaluationCommands scopes leaf-only findFiles with RelativePattern and avoids sync fs.statSync in Python lookup', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-eval-parity-'));
  const rootA = path.join(tempRoot, 'root-a');
  const rootB = path.join(tempRoot, 'root-b');
  const targetFile = path.join(rootB, 'src', 'queue_lock.py');
  fs.mkdirSync(path.dirname(targetFile), { recursive: true });
  fs.writeFileSync(targetFile, 'def lock():\n    return True\n');

  const findPatterns = [];
  const postCalls = [];
  class RelativePattern {
    constructor(base, pattern) { this.base = base; this.pattern = pattern; }
  }
  const vscodeMock = {
    RelativePattern,
    Uri: { file: (p) => ({ scheme: 'file', fsPath: p, path: p }) },
    workspace: {
      isTrusted: true,
      workspaceFolders: [{ uri: { fsPath: rootA } }, { uri: { fsPath: rootB } }],
      findFiles: async (pattern) => {
        findPatterns.push(pattern);
        return [{ scheme: 'file', fsPath: targetFile, path: targetFile }];
      },
      openTextDocument: async (uri) => ({
        uri,
        languageId: 'python',
        fileName: uri.fsPath,
        getText: () => fs.readFileSync(uri.fsPath, 'utf8'),
      }),
      getConfiguration: () => ({ get: () => undefined }),
    },
    window: {
      activeTextEditor: undefined,
      showWarningMessage: async () => undefined,
      showInformationMessage: async () => undefined,
    },
    languages: { getDiagnostics: () => [] },
    extensions: { getExtension: () => undefined },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    env: { language: 'en-US' },
  };

  const { evaluateCurrentFileCommand } = loadWithVscodeMock(
    path.join(distSrc, 'commands', 'evaluationCommands.js'),
    vscodeMock,
  );
  const { createDefaultBootstrapData } = require(path.join(distSrc, 'core', 'workbenchData.js'));

  const hostState = {
    workspace: { trusted: true, workspaceFolder: rootB, activeWorkspaceRoot: rootB },
    sidecar: { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
    bootstrap: createDefaultBootstrapData({ trusted: true, workspaceFolder: rootB }, undefined, { lifecycle: 'ready', port: 34891 }),
  };

  const origExists = fs.existsSync;
  const origStat = fs.statSync;
  let syncCalls = 0;
  fs.existsSync = () => { syncCalls += 1; return false; };
  fs.statSync = () => { syncCalls += 1; throw new Error('unexpected sync stat'); };
  let res;
  try {
    res = await evaluateCurrentFileCommand(
      {
        trustGuard: { ensureTrusted: async () => true, getLastActiveEditor: () => undefined },
        sidecarManager: { ensureRunning: async () => ({ lifecycle: 'ready', port: 34891 }) },
        sidecarClient: {
          postJson: async (port, p, body) => { postCalls.push([p, body]); return { passed: true, summary: 'ok' }; },
          getJson: async () => ({ memory: { workspace: {} } }),
        },
        providerStore: { getConfig: () => undefined, getApiKey: async () => undefined },
        patchWorkbenchData: async () => undefined,
        tests: { publishReport: () => undefined },
        outputChannel: { appendLine() {} },
        getHostState: () => hostState,
        getSessionId: () => 's-1',
      },
      { source: 'training', filesToTouch: ['queue_lock.py'] },
    );
  } finally {
    fs.existsSync = origExists;
    fs.statSync = origStat;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }

  assert.equal(res.ok, true);
  assert.equal(syncCalls, 0, 'resolveVerificationPython must not perform sync fs.existsSync/statSync');
  assert.equal(findPatterns.length, 1);
  assert.ok(findPatterns[0] instanceof RelativePattern, 'leaf-only findFiles must be scoped to workspaceFolder via RelativePattern');
  assert.equal(findPatterns[0].base, rootB);
  assert.equal(postCalls[0][1].file_path, targetFile);
});

test('trainingCommands wake stopped sidecar via ensureRunning and openReviewQueue prefers revealActiveSurface', async () => {
  const { trainingAttemptStartCommand, trainingReviewQueueActionCommand, openReviewQueueCommand } =
    loadWithVscodeMock(path.join(distSrc, 'commands', 'trainingCommands.js'), {});
  const { createDefaultBootstrapData } = require(path.join(distSrc, 'core', 'workbenchData.js'));

  let ensureCount = 0;
  let revealedActive = 0;
  let showedSidebar = 0;
  const posts = [];
  const bootstrap = createDefaultBootstrapData(
    { trusted: true, workspaceFolder: '/ws' },
    undefined,
    { lifecycle: 'ready', host: '127.0.0.1', port: 34899, canStart: true },
  );
  const ctx = {
    sidecarManager: {
      getStatus: () => ({ lifecycle: 'stopped' }),
      ensureRunning: async () => { ensureCount += 1; return { lifecycle: 'ready', port: 34899 }; },
    },
    sidecarClient: {
      postJson: async (_port, reqPath) => { posts.push(reqPath); return { ok: true, detail: 'ok' }; },
      getJson: async () => ({ memory: { workspace: { workspace_id: '/ws' }, training_card_candidates: [], training_event_ledger: [] } }),
    },
    patchWorkbenchData: async () => undefined,
    outputChannel: { appendLine() {} },
    workbench: {
      show: async () => { showedSidebar += 1; },
      revealActiveSurface: async () => { revealedActive += 1; },
      syncState: async () => undefined,
      postMessage: async () => undefined,
    },
    getHostState: () => ({ workspace: { trusted: true, workspaceFolder: '/ws' }, bootstrap }),
    getSessionId: () => 'session-1',
  };

  const r1 = await trainingAttemptStartCommand(ctx, { cardId: 'card-1' });
  const r2 = await trainingReviewQueueActionCommand(ctx, { concept: 'loops', action: 'complete' });
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(ensureCount, 2, 'cold-start training commands must call ensureRunning instead of failing sidecarNotRunning');
  assert.deepEqual(posts, ['/v1/learning/training/attempts', '/v1/learning/reviews/action']);

  await openReviewQueueCommand(ctx);
  assert.equal(revealedActive, 1);
  assert.equal(showedSidebar, 0);
});

test('editorSelectionCommands, checkpointsAndSessions, commandRegistry, runtimeRehydration, and coachStatusBar align with real host UX', async () => {
  const vscodeMock = {
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    ProgressLocation: { Notification: 15 },
    StatusBarAlignment: { Right: 2 },
    env: { language: 'it-IT' }, // unknown non-empty locale -> must fall back to en-US, not zh-CN
    workspace: {
      isTrusted: false,
      asRelativePath: (u) => u.fsPath,
    },
    window: {
      activeTextEditor: undefined,
      withProgress: async (opts, task) => { progressTitles.push(opts.title); return task(); },
      createStatusBarItem: () => statusBarItem,
    },
    languages: { getDiagnostics: () => [] },
    commands: { registerCommand: () => ({ dispose() {} }) },
  };
  const progressTitles = [];
  const barOps = [];
  const statusBarItem = {
    show: () => barOps.push('show'),
    hide: () => barOps.push('hide'),
    dispose: () => barOps.push('dispose'),
  };

  // 1. CoachStatusBar does not flash show() before hide() on initial hidden state.
  const { CoachStatusBar } = loadWithVscodeMock(path.join(distSrc, 'core', 'coachStatusBar.js'), vscodeMock);
  const bar = new CoachStatusBar();
  assert.deepEqual(barOps, ['hide']);
  bar.dispose();

  // 2. runtimeRehydration falls back unknown non-empty locale (it-IT) to en-US and never auto-spawns sidecar on managed-root restart when untrusted.
  const { rehydrateWorkbenchRuntime, trainerSessionBlockReason } = loadWithVscodeMock(
    path.join(distSrc, 'core', 'runtimeRehydration.js'),
    vscodeMock,
  );
  let untrustedEnsureCalls = 0;
  const untrustedCtx = {
    sidecarManager: {
      getStatus: () => ({ lifecycle: 'stopped', canStart: true }),
      hasPendingManagedDataScopeRestart: () => true,
      ensureRunning: async () => { untrustedEnsureCalls += 1; return { lifecycle: 'ready', port: 34891 }; },
    },
    outputChannel: { appendLine() {} },
    patchWorkbenchData: async () => undefined,
    workbench: { syncState: async () => undefined },
    getHostState: () => ({
      workspace: { trusted: false, workspaceFolder: '/ws' },
      bootstrap: {
        providerConfig: undefined,
        memory: { workspace: { trainerWorkspace: { status: 'root-missing' } } },
      },
    }),
  };
  await rehydrateWorkbenchRuntime(untrustedCtx, { ensureSidecar: true, syncWorkbench: false });
  assert.equal(untrustedEnsureCalls, 0, 'untrusted workspace must never spawn sidecar even when managed-root restart is pending');
  assert.match(trainerSessionBlockReason(untrustedCtx) || '', /Choose a Trainer workspace/i, 'unknown locale it-IT must fall back to en-US, not zh-CN');

  // 3. checkpointsAndSessions returns localized zh-CN checkpoint copy instead of hardcoded English.
  const { resumeLatestCoachCheckpointCommand } = loadWithVscodeMock(
    path.join(distSrc, 'commands', 'session', 'checkpointsAndSessions.js'),
    vscodeMock,
  );
  const cpResult = await resumeLatestCoachCheckpointCommand({
    getSessionId: () => undefined,
    getHostState: () => ({ workspace: { workspaceFolder: '/ws' }, bootstrap: { memory: { workspace: { responseLanguage: 'zh-CN' } } } }),
  });
  assert.equal(cpResult.ok, false);
  assert.match(cpResult.message, /教练对话/);

  // 4. commandRegistry localizes LONG_RUNNING_COMMANDS progress titles.
  const { CommandRegistry } = loadWithVscodeMock(path.join(distSrc, 'core', 'commandRegistry.js'), vscodeMock);
  const { COMMAND_IDS } = loadWithVscodeMock(path.join(distSrc, 'core', 'constants.js'), vscodeMock);
  const registry = new CommandRegistry({ appendLine() {} });
  const extCtx = { subscriptions: [] };
  registry.setContext({
    extensionContext: extCtx,
    outputChannel: { appendLine() {} },
    trainerWorkspace: { getRoot: () => '/lib' },
    getHostState: () => ({
      workspace: { trusted: true, workspaceFolder: '/ws' },
      bootstrap: { memory: { workspace: { responseLanguage: 'zh-CN', trainerWorkspace: { status: 'managed', rootId: 'r-1' } } } },
    }),
  });
  registry.register(extCtx, COMMAND_IDS.generatePlan, async () => ({ ok: true }));
  await registry.execute(COMMAND_IDS.generatePlan);
  assert.match(progressTitles[0], /拟定学习计划/);

  // 5. editorSelectionCommands skips closed remembered editor and reveals active surface when live.
  const { askCoachAboutEditorSelectionCommand } = loadWithVscodeMock(
    path.join(distSrc, 'commands', 'editorSelectionCommands.js'),
    vscodeMock,
  );
  const closedEditor = { document: { uri: { scheme: 'file', fsPath: 'a.py' }, isClosed: true } };
  const closedRes = await askCoachAboutEditorSelectionCommand(
    {
      trustGuard: { getLastActiveEditor: () => closedEditor },
      getHostState: () => ({ bootstrap: { memory: { workspace: { responseLanguage: 'en-US' } } } }),
    },
    'explain',
  );
  assert.equal(closedRes.ok, false);

  let revealedActive = 0;
  let showed = 0;
  const liveEditor = {
    document: {
      uri: { scheme: 'file', fsPath: 'a.py' },
      isClosed: false,
      languageId: 'python',
      lineAt: () => ({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } } }),
      getText: () => 'x = 1 + 2',
    },
    selection: { isEmpty: true, active: { line: 0, character: 0 } },
  };
  const liveRes = await askCoachAboutEditorSelectionCommand(
    {
      trustGuard: { getLastActiveEditor: () => liveEditor },
      workbench: {
        show: async () => { showed += 1; },
        revealActiveSurface: async () => { revealedActive += 1; },
        syncState: async () => undefined,
        postMessage: async () => undefined,
      },
      getHostState: () => ({ bootstrap: { memory: { workspace: { responseLanguage: 'en-US' } } } }),
    },
    'explain',
  );
  assert.equal(liveRes.ok, true);
  assert.equal(revealedActive, 1);
  assert.equal(showed, 0);
});

test('browserCaptureCommands posts /browser/extension-staged (or flushes on ready), respects custom install dir, and skips onboarding when paired', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-bc-parity-'));
  const prevInstallDir = process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
  try {
    const extRoot = path.join(tempRoot, 'ext');
    const bundleDir = path.join(extRoot, 'browser-capture');
    const installDir = path.join(tempRoot, 'custom-capture');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, version: '2.0.0' }));
    fs.writeFileSync(path.join(bundleDir, 'trainer-browser-capture.json'), JSON.stringify({ schemaVersion: 1, version: '2.0.0', contentHash: 'hash-200' }));
    fs.writeFileSync(path.join(installDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, version: '1.9.0' }));
    fs.writeFileSync(path.join(installDir, 'trainer-browser-capture.json'), JSON.stringify({ schemaVersion: 1, version: '1.9.0', contentHash: 'hash-190' }));
    process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = installDir;

    const infoPrompts = [];
    const vscodeMock = {
      Uri: { joinPath: (base, ...segs) => ({ fsPath: path.join(base.fsPath, ...segs) }) },
      window: { showInformationMessage: async (msg) => { infoPrompts.push(msg); return undefined; } },
      env: { language: 'en-US' },
    };
    const bc = loadWithVscodeMock(path.join(distSrc, 'commands', 'browserCaptureCommands.js'), vscodeMock);

    // 1. Startup sync while sidecar is stopped queues the staged notice and flushes once ready.
    let sidecarStatus = { lifecycle: 'stopped' };
    const stagedPosts = [];
    const ctx = {
      extensionContext: { extensionUri: { fsPath: extRoot }, globalState: { get: () => false, update: async () => undefined } },
      outputChannel: { appendLine() {} },
      sidecarManager: { getStatus: () => sidecarStatus },
      sidecarClient: {
        postJson: async (port, reqPath, body) => { stagedPosts.push({ port, reqPath, body }); return { ok: true }; },
        getJson: async () => ({ count: 3 }),
        async *openEventStream() {
          yield { event: 'snapshot', data: JSON.stringify({ paired_credentials: 1 }) };
        },
      },
      getHostState: () => ({ workspace: { workspaceFolder: '/ws' }, bootstrap: { memory: { workspace: {} } } }),
      workbench: { postMessage: async () => undefined },
    };

    const synced = bc.syncInstalledCaptureBundleOnStartup(ctx);
    assert.equal(synced.updated, true);
    assert.equal(stagedPosts.length, 0);

    sidecarStatus = { lifecycle: 'ready', port: 34901 };
    bc.flushPendingCaptureStagedNotice(ctx);
    assert.equal(stagedPosts.length, 1);
    assert.equal(stagedPosts[0].reqPath, '/v1/browser-bridge/action');
    assert.deepEqual(stagedPosts[0].body, { op: 'extension_staged', version: '2.0.0', content_hash: 'hash-200' });

    // 2. browserCaptureStatusCommand honors TRAINER_BROWSER_CAPTURE_INSTALL_DIR instead of hardcoded ~/.trainer.
    const statusRes = await bc.browserCaptureStatusCommand(ctx);
    assert.equal(statusRes.data.installDir, installDir);
    assert.equal(statusRes.data.prepared, true);
    assert.equal(statusRes.data.paired, true);

    // 3. maybePromptCaptureOnboarding skips prompting when sidecar reports paired=true even if installDir is clean.
    fs.rmSync(installDir, { recursive: true, force: true });
    await bc.maybePromptCaptureOnboarding(ctx);
    assert.equal(infoPrompts.length, 0, 'already-paired learner must not be re-prompted to install');
  } finally {
    if (prevInstallDir === undefined) delete process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
    else process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = prevInstallDir;
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
