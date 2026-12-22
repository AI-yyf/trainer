'use strict';

/**
 * Regression suite for seamless real-time browser extension auto-sync,
 * crash-safe atomic staging, MV3 session loaded-marker fidelity, safe-boundary
 * UI port reloads, credential persistence ordering, draft 401 recovery, and
 * popup/content-script reload ergonomics.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EXTENSION_ROOT = path.join(REPO_ROOT, 'browser-extension');
const installBundlePath = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'browserCapture', 'installBundle.js');
const TrainerCapture = require(path.join(EXTENSION_ROOT, 'shared.js'));

const AUTH_KEYS = {
  baseUrl: 'trainerCapture.baseUrl',
  credential: 'trainerCapture.credential',
  bindingSecret: 'trainerCapture.bindingSecret',
  bindingSecrets: 'trainerCapture.bindingSecrets',
  workspaceId: 'trainerCapture.workspaceId',
};

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

async function waitForCondition(predicate, { timeoutMs = 2000, intervalMs = 15 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return Boolean(predicate());
}

function createFakePort(name) {
  const messageListeners = [];
  const disconnectListeners = [];
  const received = [];
  return {
    name,
    received,
    postMessage: (msg) => received.push(msg),
    onMessage: { addListener: (fn) => messageListeners.push(fn) },
    onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
    emitMessage: (msg) => { for (const fn of messageListeners) fn(msg); },
    disconnect: () => { for (const fn of disconnectListeners) fn(); },
  };
}

function createSseStream(chunks) {
  const encoder = new TextEncoder();
  let index = 0;
  let pendingResolve = null;
  const queue = chunks.map((text) => encoder.encode(text));
  let closed = false;
  return {
    push(text) {
      const encoded = encoder.encode(text);
      if (pendingResolve) {
        const resolve = pendingResolve;
        pendingResolve = null;
        resolve({ done: false, value: encoded });
      } else {
        queue.push(encoded);
      }
    },
    close() {
      closed = true;
      if (pendingResolve) {
        const resolve = pendingResolve;
        pendingResolve = null;
        resolve({ done: true, value: undefined });
      }
    },
    body: {
      getReader() {
        return {
          read() {
            if (index < queue.length) {
              const value = queue[index];
              index += 1;
              return Promise.resolve({ done: false, value });
            }
            if (closed) return Promise.resolve({ done: true, value: undefined });
            return new Promise((resolve) => { pendingResolve = resolve; });
          },
        };
      },
    },
  };
}

function loadAutoSyncWorker({
  storage = {},
  session = {},
  manifestVersion = '1.6.7',
  installType = 'development',
  getDiskBundleMarker = () => ({ version: manifestVersion, contentHash: 'hash-old' }),
  openContexts = [],
  existingAlarm = undefined,
  hiddenIdleMs = undefined,
  respond = () => undefined,
  onReload = () => undefined,
} = {}) {
  const backgroundSource = fs.readFileSync(path.join(EXTENSION_ROOT, 'background.js'), 'utf8');
  const sharedSource = fs.readFileSync(path.join(EXTENSION_ROOT, 'shared.js'), 'utf8');
  const listeners = {};
  const reloadCalls = [];
  const createdAlarms = [];
  let activeContexts = openContexts;

  const chrome = {
    contextMenus: {
      removeAll: async () => undefined,
      create() {},
      onClicked: { addListener: (fn) => { listeners.menu = fn; } },
    },
    i18n: { getUILanguage: () => 'en-US' },
    management: { getSelf: (cb) => { const info = { installType }; if (cb) cb(info); return Promise.resolve(info); } },
    storage: {
      local: {
        get: async (defaults) => ({
          ...defaults,
          ...Object.fromEntries(Object.keys(defaults).map((k) => [k, storage[k] ?? defaults[k]])),
        }),
        set: async (items) => { Object.assign(storage, items); },
        remove: async (keys) => { for (const k of [].concat(keys)) delete storage[k]; },
      },
      session: {
        get: async (defaults) => ({
          ...defaults,
          ...Object.fromEntries(Object.keys(defaults).map((k) => [k, session[k] ?? defaults[k]])),
        }),
        set: async (items) => { Object.assign(session, items); },
        remove: async (keys) => { for (const k of [].concat(keys)) delete session[k]; },
      },
    },
    runtime: {
      getManifest: () => ({ version: manifestVersion }),
      getURL: (rel) => `chrome-extension://trainer-sync-test/${rel}`,
      getContexts: async ({ contextTypes } = {}) =>
        activeContexts.filter((ctx) => !contextTypes || contextTypes.includes(ctx.contextType)),
      reload: () => {
        reloadCalls.push({ at: Date.now(), storageSnapshot: { ...storage } });
        onReload({ storage: { ...storage } });
      },
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
      onConnect: { addListener: (fn) => { listeners.connect = fn; } },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: { addListener: (fn) => { listeners.focusChanged = fn; } },
    },
    commands: { onCommand: { addListener: (fn) => { listeners.command = fn; } } },
    sidePanel: { open: async () => undefined, setOptions: async () => undefined, setPanelBehavior: async () => undefined },
    tabs: { query: async () => [], get: async () => undefined },
    notifications: { create: async () => 'n', onClicked: { addListener() {} } },
    alarms: {
      get: async () => existingAlarm,
      create: (name, info) => { createdAlarms.push({ name, info }); },
      clear: async () => true,
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
    },
    action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
  };

  const context = vm.createContext({
    chrome,
    console,
    setTimeout: (fn, ms, ...args) => {
      const handle = setTimeout(fn, ms, ...args);
      if (handle && typeof handle.unref === 'function') handle.unref();
      return handle;
    },
    clearTimeout,
    setInterval: (fn, ms, ...args) => {
      const handle = setInterval(fn, ms, ...args);
      if (handle && typeof handle.unref === 'function') handle.unref();
      return handle;
    },
    clearInterval,
    URL,
    URLSearchParams,
    Promise,
    Date,
    AbortController,
    TextEncoder,
    TextDecoder,
    queueMicrotask,
    fetch: async (url, init) => {
      const target = String(url);
      if (target.endsWith('/trainer-browser-capture.json')) {
        const marker = getDiskBundleMarker();
        return { ok: true, status: 200, json: async () => marker, text: async () => JSON.stringify(marker) };
      }
      if (target.endsWith('/bootstrap-pair.json') || target.endsWith('/browser-home.json')) {
        return { ok: false, status: 404, text: async () => '' };
      }
      const req = {
        url: target,
        method: (init && init.method) || 'GET',
        headers: (init && init.headers) || {},
        body: init && typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      const answer = respond(req);
      if (!answer) throw new Error(`ECONNREFUSED ${target}`);
      if (answer.bodyStream) {
        return { ok: true, status: 200, body: answer.bodyStream };
      }
      const status = answer.status ?? 200;
      return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(answer.body ?? null), json: async () => answer.body ?? null };
    },
    importScripts: (...files) => {
      for (const file of files) {
        const src = file === 'shared.js' ? sharedSource : fs.readFileSync(path.join(EXTENSION_ROOT, file), 'utf8');
        vm.runInContext(src, context, { filename: file });
      }
    },
  });
  vm.runInContext('self = globalThis;', context, { filename: 'self.js' });
  if (typeof hiddenIdleMs === 'number') {
    context.__TRAINER_AUTO_SYNC_HIDDEN_IDLE_MS = hiddenIdleMs;
  }
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });

  const send = (message, sender = {}) =>
    new Promise((resolve, reject) => {
      listeners.message(message, sender, resolve);
      setTimeout(() => reject(new Error(`Timed out waiting for ${message.type}`)), 4000);
    });
  const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    send,
    settle,
    storage,
    session,
    reloadCalls,
    createdAlarms,
    connectPort: (port) => listeners.connect?.(port),
    triggerAlarm: (name) => listeners.alarm?.({ name }),
    triggerFocus: (windowId) => listeners.focusChanged?.(windowId),
    setOpenContexts: (next) => { activeContexts = next; },
  };
}

test('installCaptureBundle retries Windows EBUSY rename locks, preserves unexpired bootstrap seed, and keeps 1-gen stale hashed sidepanel assets out of ZIP', () => {
  const { installCaptureBundle, packageCaptureBundleZip, writeBootstrapPairSeed } =
    loadWithVscodeMock(installBundlePath, {});
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-atomic-stage-'));
  try {
    const sourceV1 = path.join(tempRoot, 'v1');
    const sourceV2 = path.join(tempRoot, 'v2');
    const targetDir = path.join(tempRoot, 'managed-capture');

    for (const [dir, version, hash, chunk] of [
      [sourceV1, '1.6.7', 'hash-v1', 'index-AAA11111.js'],
      [sourceV2, '1.6.8', 'hash-v2', 'index-BBB22222.js'],
    ]) {
      writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ manifest_version: 3, version }));
      writeFile(path.join(dir, 'background.js'), `// ${hash}\n`);
      writeFile(path.join(dir, 'sidepanel', 'sidepanel.html'), `<script src="./assets/${chunk}"></script>\n`);
      writeFile(path.join(dir, 'sidepanel', 'assets', chunk), `console.log("${chunk}");\n`);
      writeFile(path.join(dir, 'trainer-browser-capture.json'), JSON.stringify({ schemaVersion: 1, version, contentHash: hash }));
    }

    // Initial install + unexpired bootstrap seed.
    installCaptureBundle({ sourceDir: sourceV1, targetDir, nowMs: 1000 });
    writeBootstrapPairSeed(targetDir, {
      schemaVersion: 1,
      code: 'trbp-1234567890abcdef1234567890abcdef',
      baseUrl: 'http://127.0.0.1:8765',
      workspaceId: 'ws-atomic',
      issuedAt: 1000,
      expiresAt: 600_000,
    });

    // Simulate transient Windows EBUSY on the first 2 renames of manifest.json.
    let ebusyInjected = 0;
    const realRename = fs.renameSync;
    const resV2 = installCaptureBundle({
      sourceDir: sourceV2,
      targetDir,
      nowMs: 2000,
      fsOps: {
        sleepSync: () => undefined,
        renameSync: (from, to) => {
          if (String(to).endsWith('manifest.json') && ebusyInjected < 2) {
            ebusyInjected += 1;
            const err = new Error('EBUSY locked by Chrome');
            err.code = 'EBUSY';
            throw err;
          }
          return realRename(from, to);
        },
      },
    });
    assert.equal(ebusyInjected, 2, 'must retry transient EBUSY rename locks');
    assert.equal(resV2.updated, true);
    assert.equal(fs.existsSync(path.join(targetDir, 'bootstrap-pair.json')), true, 'unexpired bootstrap seed preserved');
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'index-AAA11111.js')), true, '1-gen old hashed sidepanel chunk retained for open panel');
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'index-BBB22222.js')), true);

    // Desktop ZIP must exclude grace-retained stale sidepanel chunks and hidden ledger.
    const zipPath = path.join(tempRoot, 'out.zip');
    packageCaptureBundleZip({ sourceDir: targetDir, zipPath });
    const zipBytes = fs.readFileSync(zipPath).toString('latin1');
    assert.equal(zipBytes.includes('index-BBB22222.js'), true);
    assert.equal(zipBytes.includes('index-AAA11111.js'), false);
    assert.equal(zipBytes.includes('.trainer-prev-assets.json'), false);

    // Second sync on same v2 cleans the 1-gen stale chunk and reports updated=false.
    const resRepeat = installCaptureBundle({ sourceDir: sourceV2, targetDir, nowMs: 3000 });
    assert.equal(resRepeat.updated, false);
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'index-AAA11111.js')), false, 'stale hashed chunk cleaned on next sync');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('cold-start MV3 SW uses chrome.storage.session loaded marker to detect same-version hash updates even after disk is overwritten', async () => {
  const sharedStorage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
    [AUTH_KEYS.credential]: 'tok-live',
    [AUTH_KEYS.workspaceId]: 'ws-session',
  };
  const sharedSession = {};
  let diskHash = 'hash-old';

  // 1. First SW boot captures loaded hash ("hash-old") into chrome.storage.session.
  const workerBoot = loadAutoSyncWorker({
    storage: sharedStorage,
    session: sharedSession,
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: diskHash }),
    respond: () => undefined,
  });
  await workerBoot.settle();
  assert.equal(sharedSession['trainerCapture.loadedBundleMarker'].contentHash, 'hash-old');

  // 2. VS Code overwrites ~/.trainer/browser-capture/trainer-browser-capture.json to "hash-new" (same version 1.6.7).
  diskHash = 'hash-new';

  // 3. SW restarts cold (new VM context, same chrome.storage.session). Must still detect hash-old -> hash-new and reload!
  const workerCold = loadAutoSyncWorker({
    storage: sharedStorage,
    session: sharedSession,
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: diskHash }),
    respond: (req) => {
      if (req.url.endsWith('/v1/browser-bridge/status')) {
        return {
          status: 200,
          body: {
            workspace_id: 'ws-session',
            workspace_name: 'Trainer',
            sidecar_version: '1.6.7',
            staged_extension_version: '1.6.7',
            staged_extension_hash: 'hash-new',
            runtime_mode: 'vscode',
          },
        };
      }
      return undefined;
    },
  });
  workerCold.triggerAlarm('trainer-capture-flush');
  await workerCold.settle();
  assert.equal(workerCold.reloadCalls.length, 1, 'cold SW wakeup must reload on same-version hash change');

  // 4. Post-reload: Chrome wipes chrome.storage.session -> fresh SW captures hash-new and reports up_to_date.
  const postReloadSession = {};
  const workerAfter = loadAutoSyncWorker({
    storage: sharedStorage,
    session: postReloadSession,
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-new' }),
    respond: (req) => {
      if (req.url.endsWith('/v1/browser-bridge/status')) {
        return {
          status: 200,
          body: {
            workspace_id: 'ws-session',
            workspace_name: 'Trainer',
            sidecar_version: '1.6.7',
            staged_extension_version: '1.6.7',
            staged_extension_hash: 'hash-new',
            runtime_mode: 'vscode',
          },
        };
      }
      return undefined;
    },
  });
  workerAfter.triggerAlarm('trainer-capture-flush');
  await workerAfter.settle();
  assert.equal(workerAfter.reloadCalls.length, 0, 'post-reload worker must be up_to_date with zero reload');
  assert.equal(postReloadSession['trainerCapture.loadedBundleMarker'].contentHash, 'hash-new');
});

test('real-time SSE push defers while Side Panel is visible or busy and reloads immediately on port disconnect', async () => {
  const sse = createSseStream([
    `event: snapshot\ndata: ${JSON.stringify({ type: 'snapshot', workspace_id: 'ws-sse', staged_extension_version: '1.6.7', staged_extension_hash: 'hash-old' })}\n\n`,
  ]);
  const storage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
    [AUTH_KEYS.credential]: 'tok-sse',
    [AUTH_KEYS.workspaceId]: 'ws-sse',
  };
  const worker = loadAutoSyncWorker({
    storage,
    session: {},
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    respond: (req) => {
      if (req.url.endsWith('/v1/browser-bridge/events/stream?channel=chat')) return { bodyStream: sse.body };
      return undefined;
    },
  });
  await worker.settle();

  // Connect an open visible Side Panel port.
  const panelPort = createFakePort('trainer-sidepanel');
  worker.connectPort(panelPort);
  panelPort.emitMessage({ type: 'trainer:panel-activity', streaming: true, hasDraft: true, hidden: false });

  // Push staged_extension_updated over live SSE.
  sse.push(
    `event: workspace_event\ndata: ${JSON.stringify({ type: 'workspace_event', kind: 'staged_extension_updated', workspace_id: 'ws-sse', staged_extension_version: '1.6.8', staged_extension_hash: 'hash-new' })}\n\n`,
  );
  await worker.settle(60);

  assert.equal(worker.reloadCalls.length, 0, 'must NOT reload while Side Panel is visible/streaming');
  assert.ok(
    panelPort.received.some((msg) => msg.type === 'trainer:update-ready' && msg.version === '1.6.8'),
    'must notify connected Side Panel port with trainer:update-ready',
  );

  // Even after streaming stops, visible panel stays open until hidden or closed.
  panelPort.emitMessage({ type: 'trainer:panel-activity', streaming: false, hasDraft: false, hidden: false });
  await worker.settle(230);
  assert.equal(worker.reloadCalls.length, 0, 'must never close a visible Side Panel silently');

  // Closing the Side Panel disconnects the port -> silent auto-reload fires right away!
  panelPort.disconnect();
  await worker.settle(260);
  assert.equal(worker.reloadCalls.length, 1, 'closing the last UI port must trigger immediate silent reload');
  sse.close();
});

test('pairWithCode persists credential and bindingSecret BEFORE auto-reload can fire, and draft 401 preserves bindingSecrets', async () => {
  // 1. Verify pairWithCode saves auth before reload fires.
  let authAtReload = null;
  const worker = loadAutoSyncWorker({
    storage: {},
    session: {},
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    onReload: ({ storage }) => { authAtReload = storage; },
    respond: (req) => {
      if (req.url === 'http://127.0.0.1:8765/v1/coach/health') return { status: 200, body: { ok: true } };
      if (req.url === 'http://127.0.0.1:8765/v1/browser-bridge/pair') {
        return {
          status: 200,
          body: {
            credential: 'trcb_fresh_token',
            binding_secret: 'trbs_fresh_binding',
            workspace_id: 'ws-pair',
            workspace_name: 'Pair Project',
            sidecar_version: '1.6.8',
            staged_extension_version: '1.6.8',
            staged_extension_hash: 'hash-new',
            runtime_mode: 'vscode',
          },
        };
      }
      return undefined;
    },
  });
  await worker.settle();
  await worker.send({ type: 'trainer:pair-with-code', code: '123456' });
  assert.equal(worker.reloadCalls.length, 1);
  assert.equal(authAtReload[AUTH_KEYS.credential], 'trcb_fresh_token', 'credential must be saved before reload');
  assert.equal(authAtReload[AUTH_KEYS.bindingSecret], 'trbs_fresh_binding', 'bindingSecret must be saved before reload');

  // 2. Verify draft flush 401 clears only stale credential and preserves baseUrl + bindingSecrets.
  const draftStorage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
    [AUTH_KEYS.credential]: 'trcb_stale',
    [AUTH_KEYS.bindingSecret]: 'trbs_keep',
    [AUTH_KEYS.bindingSecrets]: { 'http://127.0.0.1:8765': 'trbs_keep' },
    [AUTH_KEYS.workspaceId]: 'ws-draft',
    'trainerCapture.draftQueue': [
      { clientDraftId: 'bd-1', selection: 'hello', url: 'https://example.com', title: 'Ex', workspaceId: 'ws-draft', attempts: 0 },
    ],
  };
  const draftWorker = loadAutoSyncWorker({
    storage: draftStorage,
    session: {},
    respond: (req) => {
      if (req.url.endsWith('/v1/browser-bridge/action')) return { status: 401, body: { detail: 'revoked' } };
      return undefined;
    },
  });
  await draftWorker.settle();
  await draftWorker.send({ type: 'trainer:flush-queue' });
  assert.equal(draftStorage[AUTH_KEYS.credential], undefined, 'stale credential cleared');
  assert.equal(draftStorage[AUTH_KEYS.baseUrl], 'http://127.0.0.1:8765', 'baseUrl preserved');
  assert.equal(draftStorage[AUTH_KEYS.bindingSecret], 'trbs_keep', 'bindingSecret preserved');
  assert.equal(draftStorage[AUTH_KEYS.bindingSecrets]['http://127.0.0.1:8765'], 'trbs_keep', 'bindingSecrets map preserved');
});

test('evaluateUnpackedAutoReload enforces rapid-attempt cooldown against oscillating bundles', () => {
  const decision = TrainerCapture.evaluateUnpackedAutoReload({
    installType: 'development',
    currentVersion: '1.6.7',
    currentHash: 'hash-a',
    stagedVersion: '1.6.7',
    stagedHash: 'hash-b',
    nowMs: 100_000,
    lastAttempt: {
      fromVersion: '1.6.7',
      fromHash: 'hash-b',
      targetVersion: '1.6.7',
      targetHash: 'hash-a',
      attemptedAt: 80_000,
      attemptCount: 3,
    },
  });
  assert.equal(decision.shouldReload, false);
  assert.equal(decision.reason, 'cooldown');
});

test('store installs never auto-reload; brief tab-switch never kills an open Side Panel while sustained hidden+idle reloads cleanly', async () => {
  const storeSse = createSseStream([
    `event: snapshot\ndata: ${JSON.stringify({ type: 'snapshot', workspace_id: 'ws-store', staged_extension_version: '1.6.8', staged_extension_hash: 'hash-new' })}\n\n`,
  ]);
  const storeWorker = loadAutoSyncWorker({
    installType: 'normal',
    storage: {
      [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
      [AUTH_KEYS.credential]: 'tok-store',
      [AUTH_KEYS.workspaceId]: 'ws-store',
    },
    session: {},
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    respond: (req) => (req.url.endsWith('/v1/browser-bridge/events/stream?channel=chat') ? { bodyStream: storeSse.body } : undefined),
  });
  await storeWorker.settle(80);
  assert.equal(storeWorker.reloadCalls.length, 0, 'store installs must never call chrome.runtime.reload()');
  storeSse.close();

  // Default 60s hidden-idle window: switching tabs briefly must NEVER close the open Side Panel!
  const briefTabSwitchWorker = loadAutoSyncWorker({
    installType: 'development',
    storage: {
      [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
      [AUTH_KEYS.credential]: 'tok-dev',
      [AUTH_KEYS.workspaceId]: 'ws-dev',
    },
    session: {},
    manifestVersion: '1.6.7',
    openContexts: [{ contextType: 'SIDE_PANEL' }],
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    respond: () => undefined,
  });
  await briefTabSwitchWorker.settle();
  const briefPort = createFakePort('trainer-sidepanel');
  briefTabSwitchWorker.connectPort(briefPort);
  briefPort.emitMessage({ type: 'trainer:panel-activity', streaming: false, hasDraft: false, hidden: true });
  briefPort.emitMessage({ type: 'trainer:staged-update-hint', stagedExtensionVersion: '1.6.8', stagedExtensionHash: 'hash-new' });
  await briefTabSwitchWorker.settle(320);
  assert.equal(briefTabSwitchWorker.reloadCalls.length, 0, 'a brief tab-switch must NOT reload and close an open Side Panel');

  // Sustained continuous hidden+idle past full threshold reloads cleanly (and returning visible cancels it).
  const sustainedWorker = loadAutoSyncWorker({
    installType: 'development',
    hiddenIdleMs: 140,
    storage: {
      [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
      [AUTH_KEYS.credential]: 'tok-dev',
      [AUTH_KEYS.workspaceId]: 'ws-dev',
    },
    session: {},
    manifestVersion: '1.6.7',
    openContexts: [{ contextType: 'SIDE_PANEL' }],
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    respond: () => undefined,
  });
  await sustainedWorker.settle();
  const panelPort = createFakePort('trainer-sidepanel');
  sustainedWorker.connectPort(panelPort);
  panelPort.emitMessage({ type: 'trainer:staged-update-hint', stagedExtensionVersion: '1.6.8', stagedExtensionHash: 'hash-new' });
  panelPort.emitMessage({ type: 'trainer:panel-activity', streaming: false, hasDraft: false, hidden: true });
  await sustainedWorker.settle(60);
  // Returning to the tab before the threshold cancels the pending hidden-idle reload.
  panelPort.emitMessage({ type: 'trainer:panel-activity', streaming: false, hasDraft: false, hidden: false });
  await sustainedWorker.settle(180);
  assert.equal(sustainedWorker.reloadCalls.length, 0, 'returning to visible before threshold must cancel deferred reload');

  // Staying hidden+idle continuously past the threshold completes silent reload.
  panelPort.emitMessage({ type: 'trainer:panel-activity', streaming: false, hasDraft: false, hidden: true });
  const reloadedSustained = await waitForCondition(() => sustainedWorker.reloadCalls.length === 1);
  assert.equal(reloadedSustained, true, 'sustained continuous hidden+idle past full window must reload cleanly');
  assert.equal(sustainedWorker.reloadCalls.length, 1, 'sustained continuous hidden+idle past full window must reload cleanly');
});

test('runtime.sendMessage trainer:panel-activity blocks auto-reload identically to port path, and ensureAlarm refreshes upgraded period', async () => {
  const worker = loadAutoSyncWorker({
    installType: 'development',
    hiddenIdleMs: 120,
    existingAlarm: { name: 'trainer-capture-flush', periodInMinutes: 1 },
    storage: {
      [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
      [AUTH_KEYS.credential]: 'tok-msg-activity',
      [AUTH_KEYS.workspaceId]: 'ws-msg',
    },
    session: {},
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    respond: () => undefined,
  });
  await worker.settle();
  assert.ok(
    worker.createdAlarms.some((a) => a.name === 'trainer-capture-flush' && a.info.periodInMinutes === 0.5),
    'ensureAlarm must refresh legacy 1-minute alarm to 0.5 minutes on upgrade',
  );

  // Send streaming/draft activity via runtime.sendMessage (without connecting a port).
  const sender = { documentId: 'doc-panel-1', url: 'chrome-extension://trainer-sync-test/sidepanel/sidepanel.html' };
  const ack = await worker.send({ type: 'trainer:panel-activity', streaming: true, hasDraft: true, hidden: false }, sender);
  assert.equal(ack.ok, true);

  await worker.send({ type: 'trainer:staged-update-hint', stagedExtensionVersion: '1.6.8', stagedExtensionHash: 'hash-new' }, sender);
  await worker.settle(220);
  assert.equal(worker.reloadCalls.length, 0, 'runtime.sendMessage streaming/draft activity must block reload');

  // Once sender transitions to continuous hidden+idle past threshold, deferred reload fires cleanly.
  await worker.send({ type: 'trainer:panel-activity', streaming: false, hasDraft: false, hidden: true }, sender);
  const reloadedRuntime = await waitForCondition(() => worker.reloadCalls.length === 1);
  assert.equal(reloadedRuntime, true, 'clearing runtime.sendMessage activity past hidden-idle window must allow reload');
  assert.equal(worker.reloadCalls.length, 1, 'clearing runtime.sendMessage activity past hidden-idle window must allow reload');
});

test('windows.onFocusChanged triggers throttled update check and ignores WINDOW_ID_NONE', async () => {
  let statusCalls = 0;
  const worker = loadAutoSyncWorker({
    storage: {
      [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
      [AUTH_KEYS.credential]: 'tok-focus',
      [AUTH_KEYS.workspaceId]: 'ws-focus',
    },
    session: {},
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    respond: (req) => {
      if (req.url.endsWith('/v1/browser-bridge/status')) {
        statusCalls += 1;
        return {
          status: 200,
          body: {
            workspace_id: 'ws-focus',
            workspace_name: 'Focus',
            sidecar_version: '1.6.7',
            staged_extension_version: '1.6.7',
            staged_extension_hash: 'hash-old',
          },
        };
      }
      return undefined;
    },
  });
  await worker.settle();
  worker.triggerFocus(-1);
  await worker.settle();
  assert.equal(statusCalls, 0, 'WINDOW_ID_NONE must not poll /v1/browser-bridge/status');

  worker.triggerFocus(42);
  worker.triggerFocus(43);
  await worker.settle();
  assert.equal(statusCalls, 1, 'rapid focus changes must be throttled to a single /v1/browser-bridge/status check');
});

test('content-selection skips empty-selection SW wakeups and detaches listeners on context invalidation', () => {
  class FakeElement {
    constructor(tagName) {
      this.tagName = tagName;
      this.id = '';
      this.isContentEditable = false;
    }
    closest() {
      return null;
    }
  }
  const added = {};
  const removed = [];
  const sent = [];
  const timers = [];
  let selectedText = '';
  let throwInvalidated = false;

  vm.runInNewContext(
    fs.readFileSync(path.join(EXTENSION_ROOT, 'content-selection.js'), 'utf8'),
    {
      Element: FakeElement,
      window: {
        location: { href: 'https://example.org/lesson' },
        getSelection: () => ({
          toString: () => selectedText,
          rangeCount: selectedText ? 1 : 0,
          getRangeAt: () => ({ commonAncestorContainer: new FakeElement('P') }),
        }),
      },
      document: {
        contentType: 'text/html',
        visibilityState: 'visible',
        title: 'Lesson',
        activeElement: new FakeElement('BODY'),
        addEventListener: (ev, fn) => { added[ev] = fn; },
        removeEventListener: (ev) => { removed.push(ev); },
      },
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      clearTimeout: () => {},
      chrome: {
        runtime: {
          lastError: null,
          sendMessage: (msg, cb) => {
            if (throwInvalidated) throw new Error('Extension context invalidated.');
            sent.push(msg);
            if (cb) cb();
          },
        },
      },
    },
    { filename: 'browser-extension/content-selection.js' },
  );

  // Empty click/keyup before any selection must not wake the service worker.
  added.mouseup();
  timers.pop()();
  assert.equal(sent.length, 0);

  // Non-empty selection after extension reload detaches all 3 listeners cleanly instead of throwing.
  selectedText = 'Cauchy-Schwarz inequality';
  throwInvalidated = true;
  added.selectionchange();
  timers.pop()();
  assert.deepEqual(removed.sort(), ['keyup', 'mouseup', 'selectionchange']);
});

test('pdf-float recovers cleanly if chrome.runtime.sendMessage throws Extension context invalidated', () => {
  const buttons = [];
  const makeNode = (tag) => {
    const handlers = {};
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      type: '',
      textContent: '',
      title: '',
      disabled: false,
      style: {},
      children: [],
      setAttribute() {},
      appendChild(child) {
        this.children.push(child);
        if (child.tagName === 'BUTTON') buttons.push(child);
      },
      addEventListener(ev, fn) { handlers[ev] = fn; },
      click() { handlers.click?.(); },
    };
    return node;
  };
  const body = makeNode('body');
  vm.runInNewContext(
    fs.readFileSync(path.join(EXTENSION_ROOT, 'pdf-float.js'), 'utf8'),
    {
      window: { location: { href: 'https://example.org/paper.pdf' } },
      location: { href: 'https://example.org/paper.pdf' },
      navigator: { language: 'en-US' },
      document: {
        contentType: 'application/pdf',
        title: 'Paper',
        body,
        documentElement: body,
        getElementById: () => null,
        createElement: makeNode,
        addEventListener() {},
      },
      setTimeout: () => 1,
      clearTimeout() {},
      chrome: {
        runtime: {
          lastError: null,
          sendMessage: () => {
            throw new Error('Extension context invalidated.');
          },
        },
      },
    },
    { filename: 'browser-extension/pdf-float.js' },
  );

  assert.equal(buttons.length, 3);
  buttons[0].click();
  assert.equal(buttons[0].textContent, 'Retry save', 'save button must not remain stuck on Saving… after reload');
  assert.equal(buttons[0].disabled, false);
  buttons[1].click();
  assert.equal(buttons[1].textContent, 'Click toolbar icon', 'ask button must surface toolbar fallback after reload');
  buttons[2].click();
  assert.equal(buttons[2].textContent, 'Click toolbar icon', 'screenshot button must surface toolbar fallback after reload');
});

test('popup connects trainer-popup port and renders calm offline/connected data-connection states', async () => {
  const makeEl = (id) => {
    const attrs = {};
    const classes = new Set();
    return {
      id,
      hidden: false,
      disabled: false,
      checked: false,
      textContent: '',
      title: '',
      value: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k] ?? null,
      addEventListener() {},
      focus() {},
      select() {},
    };
  };
  const byId = {};
  for (const id of [
    'capture-panel', 'page-line', 'capture-destination', 'capture-page', 'capture-result',
    'download-block', 'download-target', 'capture-download', 'download-feedback',
    'pair-panel', 'pair-auto', 'pair-form', 'pair-code', 'pair-submit', 'pair-feedback',
    'revoke', 'open-trainer', 'panel-action-toggle', 'queue-panel', 'queue-summary',
    'queue-deliver', 'queue-clear', 'queue-feedback', 'update-banner', 'update-summary',
    'reload-extension', 'notice', 'more-toggle', 'more-options', 'popup-close',
  ]) {
    byId[id] = makeEl(id);
  }
  const connectedPorts = [];
  const docListeners = {};
  let popupState = { paired: true, connected: false, offline: true, workspaceName: 'MathLab', queueCount: 0, unscopedCount: 0 };

  const ctx = vm.createContext({
    TrainerCapture,
    console,
    setTimeout,
    clearTimeout,
    window: { setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, close() {} },
    document: {
      documentElement: { lang: 'en' },
      title: '',
      getElementById: (id) => byId[id] || null,
      querySelectorAll: () => [],
      addEventListener: (ev, fn) => { docListeners[ev] = fn; },
    },
    chrome: {
      i18n: { getUILanguage: () => 'en-US' },
      tabs: { query: async () => [{ id: 1, url: 'https://example.org/doc', title: 'Doc' }] },
      runtime: {
        lastError: null,
        connect: (opts) => {
          const port = createFakePort(opts.name);
          connectedPorts.push(port);
          return port;
        },
        sendMessage: (msg, cb) => {
          if (msg.type === 'trainer:state') cb(popupState);
          else if (msg.type === 'trainer:refresh') cb({ ok: true, state: popupState });
          else cb({ ok: true });
        },
      },
    },
  });
  vm.runInContext('self = globalThis;', ctx);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION_ROOT, 'popup', 'popup.js'), 'utf8'), ctx, { filename: 'popup.js' });
  assert.equal(typeof docListeners.DOMContentLoaded, 'function');
  docListeners.DOMContentLoaded();
  await new Promise((resolve) => setTimeout(resolve, 40));

  assert.equal(connectedPorts.length, 1);
  assert.equal(connectedPorts[0].name, 'trainer-popup');
  assert.equal(byId['capture-destination'].getAttribute('data-connection'), 'offline');
  assert.match(byId['capture-destination'].textContent, /offline/i);

  // Simulate state re-render when connected.
  popupState = { paired: true, connected: true, offline: false, workspaceName: 'MathLab', queueCount: 0, unscopedCount: 0 };
  vm.runInContext('renderState({ paired: true, connected: true, offline: false, workspaceName: "MathLab", queueCount: 0, unscopedCount: 0 });', ctx);
  assert.equal(byId['capture-destination'].getAttribute('data-connection'), 'ok');
  assert.match(byId['capture-destination'].textContent, /MathLab/);
});

test('cold MV3 SW hydrates pending update from status cache on UI port connect and reloads immediately on disconnect', async () => {
  const storage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
    [AUTH_KEYS.credential]: 'tok-cold-port',
    [AUTH_KEYS.workspaceId]: 'ws-cold',
    'trainerCapture.statusCache': {
      workspaceId: 'ws-cold',
      workspaceName: 'Cold',
      sidecarVersion: '1.6.8',
      stagedExtensionVersion: '1.6.8',
      stagedExtensionHash: 'hash-new',
      runtimeMode: 'vscode',
    },
  };
  const worker = loadAutoSyncWorker({
    storage,
    session: { 'trainerCapture.loadedBundleMarker': { version: '1.6.7', contentHash: 'hash-old' } },
    manifestVersion: '1.6.7',
    getDiskBundleMarker: () => ({ version: '1.6.7', contentHash: 'hash-old' }),
    respond: () => undefined,
  });
  await worker.settle();

  const port = createFakePort('trainer-sidepanel');
  worker.connectPort(port);
  await worker.settle(40);
  assert.ok(
    port.received.some((msg) => msg.type === 'trainer:update-ready' && msg.version === '1.6.8'),
    'cold SW must hydrate trainer:update-ready from storage on port connect',
  );
  assert.equal(worker.reloadCalls.length, 0);

  port.disconnect();
  await worker.settle(260);
  assert.equal(worker.reloadCalls.length, 1, 'disconnecting port after cold SW hydration must trigger immediate reload');
});
