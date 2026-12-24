'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL, fileURLToPath } = require('node:url');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = path.resolve(__dirname, '../..');
const TrainerCapture = require(path.join(repoRoot, 'browser-extension', 'shared.js'));

const protocolModule = loadWebviewModule('shared/src/protocol.ts');
const snapshotMapperModule = loadWebviewModule('shared/src/snapshotMapper.ts');
const operationGovernanceModule = loadWebviewModule(
  'extension/webview/src/lib/operationMessageGovernance.ts',
);

function makeUri(value) {
  const parsed = new URL(value);
  const decodedPath = decodeURIComponent(parsed.pathname);
  let fsPath = decodedPath;
  if (parsed.protocol === 'file:') {
    try {
      fsPath = fileURLToPath(parsed.href);
    } catch {
      fsPath = decodedPath;
    }
  }
  const obj = {
    scheme: parsed.protocol.slice(0, -1),
    authority: decodeURIComponent(parsed.host),
    path: decodedPath,
    fsPath,
    toString: () => parsed.href,
    with: (change = {}) => {
      const nextScheme = change.scheme ?? obj.scheme;
      const nextAuthority = change.authority ?? obj.authority;
      const nextPath = change.path ?? obj.path;
      const normalizedPath = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
      return makeUri(`${nextScheme}://${nextAuthority}${normalizedPath}`);
    },
  };
  return obj;
}

function loadIsolatedBackground(storageSeed = {}) {
  const sharedCode = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'shared.js'), 'utf8');
  const bgCode = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'background.js'), 'utf8');
  const storage = { ...storageSeed };
  const createdTabs = [];
  const timers = new Set();
  let onMessageListener = null;

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    setTimeout: (fn, ms, ...args) => {
      const handle = setTimeout(fn, ms, ...args);
      timers.add(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      timers.delete(handle);
      clearTimeout(handle);
    },
    fetch: async () => {
      throw new Error('unexpected network call in isolated background unit test');
    },
    importScripts: (...files) => {
      for (const file of files) {
        if (file === 'shared.js' && sandbox.TrainerCapture) {
          continue;
        }
        const subSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', file), 'utf8');
        vm.runInContext(subSrc, sandbox, { filename: file });
      }
    },
    self: null,
    chrome: {
      runtime: {
        id: 'trainer-ext-self-id',
        getManifest: () => ({ version: '1.6.7' }),
        getURL: (p) => `chrome-extension://trainer-ext-self-id/${p}`,
        reload: () => {},
        onMessage: { addListener: (fn) => { onMessageListener = fn; } },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
      },
      commands: { onCommand: { addListener: () => {} } },
      sidePanel: { open: async () => {} },
      tabs: {
        query: async () => [],
        create: async (opts) => {
          createdTabs.push(opts);
          return { id: createdTabs.length };
        },
        onActivated: { addListener: () => {} },
      },
      windows: { onFocusChanged: { addListener: () => {} } },
      alarms: {
        get: async () => undefined,
        create: async () => {},
        onAlarm: { addListener: () => {} },
      },
      contextMenus: { removeAll: async () => {}, create: async () => {}, onClicked: { addListener: () => {} } },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
      notifications: { create: async () => 'n1', onClicked: { addListener: () => {} } },
      storage: {
        local: {
          get: async (d) => ({ ...(d || {}), ...storage }),
          set: async (items) => { Object.assign(storage, items); },
          remove: async (key) => { delete storage[key]; },
        },
        session: {
          get: async (d) => ({ ...(d || {}) }),
          set: async () => {},
          remove: async () => {},
        },
      },
    },
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(sharedCode, sandbox);
  vm.runInContext(bgCode, sandbox);

  const send = (message, sender) =>
    new Promise((resolve) => {
      onMessageListener(message, sender, resolve);
    });

  const cleanup = () => {
    for (const handle of timers) {
      clearTimeout(handle);
    }
    timers.clear();
  };

  return { send, createdTabs, cleanup };
}

test('MV3 background sender isolation enforces runtime.id, blocks privileged tab senders, and restricts tab schemes', async (t) => {
  const bg = loadIsolatedBackground({
    'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
    'trainerCapture.credential': 'cred-alpha',
    'trainerCapture.workspaceId': 'alpha',
  });
  t.after(() => bg.cleanup());

  const foreignReply = await bg.send({ type: 'trainer:state' }, { id: 'foreign-extension-id' });
  assert.equal(foreignReply.ok, false);
  assert.equal(foreignReply.status, 'rejected');

  const anonymousReply = await bg.send({ type: 'trainer:state' }, {});
  assert.equal(anonymousReply.ok, false);
  assert.equal(anonymousReply.status, 'rejected');

  const deniedTabPair = await bg.send(
    { type: 'trainer:auto-pair' },
    { id: 'trainer-ext-self-id', tab: { id: 12, url: 'https://docs.python.org/3/' } },
  );
  assert.equal(deniedTabPair.ok, false);
  assert.equal(deniedTabPair.status, 'rejected');

  const deniedChromeScheme = await bg.send(
    { type: 'trainer:live-selection', selection: 'x = 1', pageUrl: 'chrome://settings' },
    { id: 'trainer-ext-self-id', tab: { id: 12, url: 'chrome://settings' } },
  );
  assert.equal(deniedChromeScheme.ok, false);
  assert.equal(deniedChromeScheme.status, 'rejected');

  const allowedAsk = await bg.send(
    { type: 'trainer:open-ask-panel', selection: 'binary search' },
    { id: 'trainer-ext-self-id', tab: { id: 12, url: 'https://docs.python.org/3/' } },
  );
  assert.equal(allowedAsk.ok, true);

  const ownPopupTabState = await bg.send(
    { type: 'trainer:state' },
    {
      id: 'trainer-ext-self-id',
      origin: 'chrome-extension://trainer-ext-self-id',
      url: 'chrome-extension://trainer-ext-self-id/popup/popup.html',
      tab: { id: 13, url: 'chrome-extension://trainer-ext-self-id/popup/popup.html' },
    },
  );
  assert.equal(typeof ownPopupTabState.paired, 'boolean');

  const nullOriginSandboxedFrame = await bg.send(
    { type: 'trainer:state' },
    {
      id: 'trainer-ext-self-id',
      origin: 'null',
      url: 'about:blank',
      tab: { id: 14, url: 'chrome-extension://trainer-ext-self-id/sidepanel/sidepanel.html' },
    },
  );
  assert.equal(nullOriginSandboxedFrame.ok, false);
  assert.equal(nullOriginSandboxedFrame.status, 'rejected');
});

test('MV3 background openDeepLink rejects unsafe URL schemes and allows vscode/https links', async (t) => {
  const bg = loadIsolatedBackground();
  t.after(() => bg.cleanup());
  const selfSender = { id: 'trainer-ext-self-id' };

  for (const unsafeUrl of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,hi']) {
    const res = await bg.send({ type: 'trainer:open', url: unsafeUrl }, selfSender);
    assert.equal(res.ok, false, unsafeUrl);
  }
  assert.equal(bg.createdTabs.length, 0);

  const okHttps = await bg.send({ type: 'trainer:open', url: 'https://example.com/resource' }, selfSender);
  const okVscode = await bg.send({ type: 'trainer:open', url: 'vscode://local.trainer-extension/open' }, selfSender);
  assert.equal(okHttps.ok, true);
  assert.equal(okVscode.ok, true);
  assert.deepEqual(
    bg.createdTabs.map((entry) => entry.url),
    ['https://example.com/resource', 'vscode://local.trainer-extension/open'],
  );
});

test('TrainerCapture.saveAutoReloadAttempt returns false when chrome.storage.local.set fails', async () => {
  const previousChrome = global.chrome;
  global.chrome = {
    storage: {
      local: {
        set: async () => {
          throw new Error('quota exceeded');
        },
      },
    },
  };
  try {
    const saved = await TrainerCapture.saveAutoReloadAttempt({ ts: 123 });
    assert.equal(saved, false);
  } finally {
    global.chrome = previousChrome;
  }
});

test('remote-extension enforces python -m verification module allowlist and rejects arbitrary modules', async (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-remote-m-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const workspaceRoot = pathToFileURL(fixture).href;
  const handlers = new Map();
  const companion = loadWebviewModule('remote-extension/src/extension.ts', {
    vscodeMock: {
      Uri: { parse: makeUri, file: (value) => makeUri(pathToFileURL(value).href) },
      env: { remoteName: 'ssh-remote' },
      languages: { getDiagnostics: () => [] },
      commands: {
        registerCommand: (name, handler) => {
          handlers.set(name, handler);
          return { dispose() {} };
        },
      },
      workspace: {
        isTrusted: true,
        workspaceFolders: [{ uri: makeUri(workspaceRoot) }],
        fs: { readFile: (u) => fs.promises.readFile(u.fsPath) },
        findFiles: async () => [],
      },
    },
  });
  companion.activate({ subscriptions: [] });
  t.after(() => companion.deactivate());

  const verifyStart = (spec) =>
    handlers.get('trainer.remote.request')({
      protocol_version: 2,
      operation: 'verify_start',
      spec,
    });

  for (const [execName, args] of [
    ['python3', ['-m', 'http.server', '8080']],
    ['python', ['-m', 'pip', 'install', 'evil']],
    ['python3', ['-BWdefault', '-m', 'pdb', 'app.py']],
    ['python3', ['-S', '-mpdb', 'app.py']],
    ['python3', ['-m', 'pytest', '-u']],
  ]) {
    const res = await verifyStart({ executable: execName, args, cwd: workspaceRoot });
    assert.equal(res.ok, false, `${execName} ${args.join(' ')}`);
  }
});

test('remoteVerifyActiveFileCommand surfaces localized attestation_undelivered summary when attest fails', async () => {
  const remoteVerificationModulePath = path.resolve(
    __dirname,
    '..',
    'dist',
    'extension',
    'src',
    'commands',
    'remoteVerificationCommands.js',
  );
  const { remoteVerifyActiveFileCommand } = loadWithVscodeMock(remoteVerificationModulePath, {
    FileType: { File: 1, Directory: 2 },
    Uri: { parse: makeUri, file: (value) => makeUri(pathToFileURL(value).href) },
    window: {
      activeTextEditor: {
        document: { uri: makeUri('vscode-remote://ssh-remote+owned/workspace/practice.py') },
      },
    },
  });

  const messages = [];
  const hostState = {
    sessionId: 'session-owned',
    workspace: {
      isRemoteWorkspace: true,
      remoteName: 'ssh-remote',
      workspaceFolder: '/workspace',
      workspaceUri: 'vscode-remote://ssh-remote+owned/workspace',
      workspaceScheme: 'vscode-remote',
      workspaceAuthority: 'ssh-remote+owned',
    },
    bootstrap: {
      workspaceTrainingState: {
        selectedCardId: 'live-card-1',
        selectedCardType: 'practice',
        selectedCardStatus: 'active',
      },
      memory: {
        workspace: {
          trainerWorkspace: {
            status: 'managed',
            contextId: 'context-owned',
            canonicalProjectPath: 'vscode-remote://ssh-remote+owned/workspace',
          },
        },
      },
    },
  };
  const context = {
    outputChannel: { appendLine() {} },
    sidecarManager: { async ensureRunning() { return { lifecycle: 'ready', port: 34891 }; } },
    sidecarClient: { async postJson() { throw new Error('sidecar HTTP 500'); } },
    trustGuard: { async ensureTrusted() { return true; } },
    getHostState: () => hostState,
    getSessionId: () => 'session-owned',
    workspaceGateway: {
      async capabilities() { return { companionAvailable: true, verify: true }; },
      async environment() {
        return {
          os: 'linux',
          canonical_workspace_uri: 'file:///workspace',
          detected_runners: ['pytest'],
        };
      },
      async stat() { return { type: 1 }; },
      async hashArtifact() { return 'a'.repeat(64); },
      async runVerification(_spec, options) {
        options.onStart({ session_id: 'remote-att-fail' });
        return {
          state: 'completed',
          result: 'passed',
          exit_code: 0,
          execution_location: 'remote:ssh-remote',
          stdout: '1 passed',
          stderr: '',
        };
      },
    },
    workbench: { async postMessage(message) { messages.push(message); } },
  };

  const result = await remoteVerifyActiveFileCommand(context, { expectedCardId: 'live-card-1' });
  assert.equal(result.ok, true);
  for (let i = 0; i < 40; i += 1) {
    if (messages.some((m) => m.type === 'remoteVerification/finished')) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  const finished = messages.find((m) => m.type === 'remoteVerification/finished');
  assert.ok(finished, 'expected remoteVerification/finished event');
  assert.notEqual(finished.payload.summary, '');
  assert.match(
    finished.payload.summary,
    /recording training verification evidence failed|训练结果回传失败/i,
  );
  const statusMsg = messages.find((m) => m.payload && m.payload.code === 'attestation_undelivered');
  assert.ok(statusMsg, 'expected attestation_undelivered notification');
});

test('shared protocol/snapshotMapper normalizers & operationMessageGovernance enforce parity and surface isolation', () => {
  const normalizedUpdates = protocolModule.normalizeTurnMemoryUpdates(
    [
      { id: 'm1', kind: '', content: '  Focus on invariants  ', action: 'added' },
      { content: 'Fallback id check', kind: 'weakness_signal', action: 'updated' },
      { id: 'drop-empty', content: '   ' },
    ],
    { allowGeneratedId: true, defaultKind: 'teaching_insight' },
  );
  assert.equal(normalizedUpdates.length, 2);
  assert.equal(normalizedUpdates[0].id, 'm1');
  assert.equal(normalizedUpdates[0].kind, 'teaching_insight');
  assert.equal(normalizedUpdates[0].content, 'Focus on invariants');
  assert.equal(normalizedUpdates[1].id, 'mem-1');
  assert.equal(normalizedUpdates[1].action, 'updated');

  const usage = snapshotMapperModule.normalizeLatestTokenUsage({
    inputTokens: 120.9,
    output_tokens: -5,
    total_tokens: 150,
    cached_tokens: 40,
  });
  assert.deepEqual(usage, {
    promptTokens: 120,
    completionTokens: 0,
    cachedTokens: 40,
    totalTokens: 150,
  });
  assert.equal(snapshotMapperModule.normalizeLatestTokenUsage(null), undefined);

  assert.equal(
    operationGovernanceModule.resolveOperationMessageSurface(
      { tone: 'error', code: 'plan_revision_conflict', message: 'conflict' },
      'settings',
    ),
    'settings',
  );
  assert.equal(
    operationGovernanceModule.resolveOperationMessageSurface(
      { tone: 'info', message: 'Saved' },
      'settings',
    ),
    'settings',
  );
  assert.equal(
    operationGovernanceModule.resolveOperationMessageSurface(
      { tone: 'info', message: 'Switched' },
      'coach',
    ),
    'coach',
  );
  assert.equal(
    operationGovernanceModule.resolveOperationMessageSurface(
      { tone: 'error', code: 'plan_revision_conflict', message: 'conflict' },
    ),
    'plan',
  );
  assert.equal(
    operationGovernanceModule.resolveOperationMessageSurface(
      { tone: 'info', message: 'Settings updated' },
    ),
    'global',
  );
});
