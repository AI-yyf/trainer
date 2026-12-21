'use strict';

/**
 * Discovery priority, standalone fallback, and version-parity regression tests
 * for Trainer Capture (`browser-extension/shared.js`, `background.js`,
 * `popup/popup.js`) and the Side Panel transport (`chromeSidePanelTransport.ts`).
 *
 * Covers the real-world macOS LaunchAgent failure mode where an older
 * standalone binary runs on `http://127.0.0.1:34880` (often accompanied by
 * `browser-home.json` and/or a cached `trainerCapture.baseUrl`) while VS Code
 * hosts the live up-to-date sidecar on `8765` or `34891-34911`.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const { loadWebviewModuleAsync } = require('./helpers/loadWebviewModule');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const EXTENSION_ROOT = path.join(REPO_ROOT, 'browser-extension');
const TrainerCapture = require(path.join(EXTENSION_ROOT, 'shared.js'));

const AUTH_KEYS = {
  baseUrl: 'trainerCapture.baseUrl',
  credential: 'trainerCapture.credential',
  workspaceId: 'trainerCapture.workspaceId',
  workspaceName: 'trainerCapture.workspaceName',
  statusCache: 'trainerCapture.statusCache',
  notice: 'trainerCapture.notice',
};

function loadVersionedWorker({
  storage = {},
  manifestVersion = '1.6.7',
  browserHome = null,
  installType = '',
  ownBundleMarker = null,
  openContexts = [],
  respond = () => undefined,
} = {}) {
  const sharedSource = fs.readFileSync(path.join(EXTENSION_ROOT, 'shared.js'), 'utf8');
  const backgroundSource = fs.readFileSync(path.join(EXTENSION_ROOT, 'background.js'), 'utf8');
  const listeners = {};
  const requests = [];
  const reloadCalls = [];
  let activeOpenContexts = openContexts;

  const chrome = {
    contextMenus: {
      removeAll: async () => undefined,
      create: () => undefined,
      onClicked: { addListener: (fn) => { listeners.menu = fn; } },
    },
    storage: {
      local: {
        get: async (defaults) => ({
          ...defaults,
          ...Object.fromEntries(
            Object.keys(defaults).map((key) => [
              key,
              Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : defaults[key],
            ]),
          ),
        }),
        set: async (items) => { Object.assign(storage, items); },
        remove: async (keys) => { for (const key of [].concat(keys)) delete storage[key]; },
      },
      session: {
        get: async (defaults) => ({ ...defaults }),
        set: async () => undefined,
        remove: async () => undefined,
      },
    },
    runtime: {
      getURL: (rel) => `chrome-extension://trainer/${rel}`,
      getManifest: () => ({ version: manifestVersion }),
      getContexts: async () => activeOpenContexts,
      reload: () => { reloadCalls.push({ at: Date.now() }); },
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
    },
    ...(installType
      ? {
          management: {
            getSelf: async () => ({ installType, version: manifestVersion }),
          },
        }
      : {}),
    commands: { onCommand: { addListener: () => undefined } },
    sidePanel: {
      open: async () => undefined,
      close: async () => undefined,
      setOptions: async () => undefined,
    },
    tabs: {
      query: async () => [{ id: 1, url: 'https://docs.example.org/guide', title: 'Guide' }],
      get: async () => ({ id: 1, url: 'https://docs.example.org/guide', title: 'Guide', active: true }),
    },
    scripting: { executeScript: async () => [{ result: { selection: '', anchor: '' } }] },
    notifications: { create: async () => 'n', onClicked: { addListener: () => undefined } },
    alarms: {
      get: async () => undefined,
      create: () => undefined,
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
    },
    action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
    i18n: { getUILanguage: () => 'en-US' },
  };

  const context = vm.createContext({
    chrome,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    URLSearchParams,
    Promise,
    Date,
    AbortController,
    TextEncoder,
    TextDecoder,
    crypto,
    queueMicrotask,
    fetch: async (url, init) => {
      const target = String(url);
      if (target === 'chrome-extension://trainer/browser-home.json') {
        if (!browserHome) {
          return { ok: false, status: 404, json: async () => null, text: async () => '' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => browserHome,
          text: async () => JSON.stringify(browserHome),
        };
      }
      if (target === 'chrome-extension://trainer/bootstrap-pair.json') {
        return { ok: false, status: 404, json: async () => null, text: async () => '' };
      }
      if (target === 'chrome-extension://trainer/trainer-browser-capture.json') {
        if (!ownBundleMarker) {
          return { ok: false, status: 404, json: async () => null, text: async () => '' };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ownBundleMarker,
          text: async () => JSON.stringify(ownBundleMarker),
        };
      }
      const req = {
        url: target,
        method: (init && init.method) || 'GET',
        headers: (init && init.headers) || {},
        body: init && typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      requests.push(req);
      const answer = respond(req);
      if (!answer) {
        throw new Error(`ECONNREFUSED ${target}`);
      }
      const status = answer.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(answer.body ?? null),
        json: async () => answer.body ?? null,
      };
    },
    importScripts: (...files) => {
      for (const file of files) {
        if (file === 'shared.js') {
          vm.runInContext(sharedSource, context, { filename: 'shared.js' });
          continue;
        }
        const subSource = fs.readFileSync(path.join(EXTENSION_ROOT, file), 'utf8');
        vm.runInContext(subSource, context, { filename: file });
      }
    },
  });
  vm.runInContext('self = globalThis;', context, { filename: 'self.js' });
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });

  const send = (message) =>
    new Promise((resolve, reject) => {
      listeners.message(message, {}, resolve);
      setTimeout(() => reject(new Error(`Timed out waiting for ${message.type}`)), 4000);
    });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

  return {
    send,
    settle,
    storage,
    requests,
    reloadCalls,
    setOpenContexts: (next) => { activeOpenContexts = next; },
    triggerAlarm: (name) => { listeners.alarm?.({ name }); },
  };
}

// ---------------------------------------------------------------------------
// Pure shared.js helpers
// ---------------------------------------------------------------------------

test('buildProbeCandidates probes live VS Code ports before a cached standalone port 34880', () => {
  const candidates = TrainerCapture.buildProbeCandidates({
    storedBaseUrl: 'http://127.0.0.1:34880',
  });
  assert.equal(candidates[0], 'http://127.0.0.1:8765');
  assert.equal(candidates[1], 'http://127.0.0.1:34891');
  assert.equal(candidates[candidates.length - 1], 'http://127.0.0.1:34880');
  assert.equal(candidates.length, 23);

  const withFallback = TrainerCapture.buildProbeCandidates({
    storedBaseUrl: 'http://127.0.0.1:34895',
    fallbackBaseUrl: 'http://127.0.0.1:34880',
  });
  assert.equal(withFallback[0], 'http://127.0.0.1:34895');
  assert.equal(withFallback[1], 'http://127.0.0.1:8765');
  assert.equal(withFallback[withFallback.length - 1], 'http://127.0.0.1:34880');
});

test('isVsCodeManagedBaseUrl and normalizeRuntimeMode classify managed vs standalone endpoints', () => {
  assert.equal(TrainerCapture.isVsCodeManagedBaseUrl('http://127.0.0.1:8765'), true);
  assert.equal(TrainerCapture.isVsCodeManagedBaseUrl('http://127.0.0.1:34891'), true);
  assert.equal(TrainerCapture.isVsCodeManagedBaseUrl('http://127.0.0.1:34911'), true);
  assert.equal(TrainerCapture.isVsCodeManagedBaseUrl('http://127.0.0.1:34880'), false);
  assert.equal(TrainerCapture.isVsCodeManagedBaseUrl('http://192.168.1.5:8765'), false);

  assert.equal(TrainerCapture.normalizeRuntimeMode('vscode', {}), 'vscode');
  assert.equal(TrainerCapture.normalizeRuntimeMode('standalone', {}), 'standalone');
  assert.equal(
    TrainerCapture.normalizeRuntimeMode('', { baseUrl: 'http://127.0.0.1:34880' }),
    'standalone',
  );
  assert.equal(
    TrainerCapture.normalizeRuntimeMode('', { workspaceId: 'trainer-browser-personal' }),
    'standalone',
  );
});

test('rankAutoPairCandidates prefers live VS Code over standalone and version-matched over stale', () => {
  const ranked = TrainerCapture.rankAutoPairCandidates(
    [
      {
        baseUrl: 'http://127.0.0.1:34880',
        workspaceId: 'trainer-browser-personal',
        workspaceName: 'Trainer',
        hasSession: true,
        focusAt: 9_999_999,
      },
      {
        baseUrl: 'http://127.0.0.1:34892',
        workspaceId: 'ws-stale-vscode',
        workspaceName: 'Stale VS Code',
        hasSession: true,
        focusAt: 5_000,
        runtimeMode: 'vscode',
        sidecarVersion: '1.6.4',
      },
      {
        baseUrl: 'http://127.0.0.1:8765',
        workspaceId: 'ws-live-vscode',
        workspaceName: 'Live VS Code',
        hasSession: false,
        focusAt: 0,
        runtimeMode: 'vscode',
        sidecarVersion: '1.6.7',
      },
    ],
    { expectedVersion: '1.6.7' },
  );

  assert.deepEqual(
    ranked.map((entry) => entry.workspaceId),
    ['ws-live-vscode', 'ws-stale-vscode', 'trainer-browser-personal'],
  );
});

test('compareSidecarVersion and normalizeStatusPayload track version and runtime parity idempotently', () => {
  assert.deepEqual(TrainerCapture.compareSidecarVersion('1.6.7', '1.6.7'), {
    compatible: true,
    state: 'match',
    sidecarVersion: '1.6.7',
    expectedVersion: '1.6.7',
  });
  assert.equal(TrainerCapture.compareSidecarVersion('1.6.4', '1.6.7').state, 'outdated');
  assert.equal(TrainerCapture.compareSidecarVersion('1.6.4', '1.6.7').compatible, false);
  assert.equal(TrainerCapture.compareSidecarVersion('', '1.6.7').state, 'unversioned');
  assert.equal(TrainerCapture.compareSidecarVersion('', '1.6.7').compatible, false);
  assert.equal(TrainerCapture.compareSidecarVersion('1.7.0', '1.6.7').state, 'newer');
  assert.equal(TrainerCapture.compareSidecarVersion('', '').compatible, true);

  const normalized = TrainerCapture.normalizeStatusPayload({
    workspace_id: 'ws-1',
    workspace_name: 'Trainer',
    library_count: 4,
    download_target: 'Trainer Library',
    sidecar_version: '1.6.7',
    runtime_mode: 'vscode',
  });
  assert.deepEqual(normalized, {
    workspaceId: 'ws-1',
    workspaceName: 'Trainer',
    downloadTarget: 'Trainer Library',
    libraryCount: 4,
    sidecarVersion: '1.6.7',
    runtimeMode: 'vscode',
  });
  assert.deepEqual(TrainerCapture.normalizeStatusPayload(normalized), normalized);
});

// ---------------------------------------------------------------------------
// Service worker discovery, VS Code preference, fallback & version notice
// ---------------------------------------------------------------------------

test('cached stale standalone 34880 automatically upgrades to live VS Code 8765 when reachable', async () => {
  const storage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:34880',
    [AUTH_KEYS.credential]: 'cred-stale-34880',
    [AUTH_KEYS.workspaceId]: 'trainer-browser-personal',
    [AUTH_KEYS.workspaceName]: 'Trainer',
  };
  const worker = loadVersionedWorker({
    storage,
    manifestVersion: '1.6.7',
    browserHome: {
      baseUrl: 'http://127.0.0.1:34880',
      workspaceId: 'trainer-browser-personal',
      workspaceName: 'Trainer',
      code: 'trbp-11112222333344445555666677778888',
      expiresAt: Date.now() + 60_000,
    },
    respond: (req) => {
      const url = new URL(req.url);
      if (url.port === '34880') {
        if (url.pathname === '/v1/coach/health') return { status: 401, body: { detail: 'token required' } };
        if (url.pathname === '/v1/browser-bridge/pair') {
          return {
            status: 200,
            body: {
              workspace_id: 'trainer-browser-personal',
              workspace_name: 'Trainer',
              has_session: true,
              last_host_focus_at: '',
            },
          };
        }
        if (url.pathname === '/v1/browser-bridge/status') {
          return {
            status: 200,
            body: { workspace_id: 'trainer-browser-personal', workspace_name: 'Trainer', library_count: 1 },
          };
        }
        return { status: 404, body: {} };
      }
      if (url.port === '8765') {
        if (url.pathname === '/v1/coach/health') return { status: 401, body: { detail: 'token required' } };
        if (url.pathname === '/v1/browser-bridge/pair' && req.body?.op === 'auto_pair_candidates') {
          return {
            status: 200,
            body: {
              workspace_id: 'ws-live-vscode',
              workspace_name: 'Live Project',
              has_session: true,
              last_host_focus_at: new Date().toISOString(),
              sidecar_version: '1.6.7',
              runtime_mode: 'vscode',
            },
          };
        }
        if (url.pathname === '/v1/browser-bridge/pair' && req.body?.op === 'auto_pair') {
          return {
            status: 200,
            body: {
              credential: 'cred-live-vscode',
              workspace_id: 'ws-live-vscode',
              workspace_name: 'Live Project',
              sidecar_version: '1.6.7',
              runtime_mode: 'vscode',
            },
          };
        }
        if (url.pathname === '/v1/browser-bridge/status') {
          return {
            status: 200,
            body: {
              workspace_id: 'ws-live-vscode',
              workspace_name: 'Live Project',
              library_count: 5,
              download_target: 'Trainer Library',
              sidecar_version: '1.6.7',
              runtime_mode: 'vscode',
            },
          };
        }
      }
      return undefined;
    },
  });
  await worker.settle();

  // Live VS Code takes priority over browser-home.json.
  const home = await worker.send({ type: 'trainer:browser-home' });
  assert.deepEqual(Object.keys(home), []);

  const refreshed = await worker.send({ type: 'trainer:refresh' });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.state.baseUrl, 'http://127.0.0.1:8765');
  assert.equal(refreshed.state.workspaceName, 'Live Project');
  assert.equal(refreshed.state.runtimeMode, 'vscode');
  assert.equal(refreshed.state.sidecarVersion, '1.6.7');
  assert.equal(refreshed.state.versionMismatch, false);
  assert.equal(refreshed.state.notice, '');
  assert.equal(storage[AUTH_KEYS.baseUrl], 'http://127.0.0.1:8765');
  assert.equal(storage[AUTH_KEYS.workspaceId], 'ws-live-vscode');
});

test('when VS Code is closed, browser-home.json falls back cleanly to standalone 34880 and surfaces stale version mismatch', async () => {
  const storage = {};
  const worker = loadVersionedWorker({
    storage,
    manifestVersion: '1.6.7',
    browserHome: {
      baseUrl: 'http://127.0.0.1:34880',
      workspaceId: 'trainer-browser-personal',
      workspaceName: 'Trainer',
      code: 'trbp-11112222333344445555666677778888',
      expiresAt: Date.now() + 60_000,
    },
    respond: (req) => {
      const url = new URL(req.url);
      if (url.port !== '34880') return undefined;
      if (url.pathname === '/v1/coach/health') return { status: 401, body: { detail: 'token required' } };
      if (url.pathname === '/v1/browser-bridge/pair') {
        return {
          status: 200,
          body: {
            credential: 'cred-standalone-legacy',
            workspace_id: 'trainer-browser-personal',
            workspace_name: 'Trainer',
            // Legacy Dec-4 standalone binary: omits sidecar_version and runtime_mode.
          },
        };
      }
      if (url.pathname === '/v1/browser-bridge/status') {
        return {
          status: 200,
          body: {
            workspace_id: 'trainer-browser-personal',
            workspace_name: 'Trainer',
            library_count: 2,
          },
        };
      }
      return { status: 404, body: {} };
    },
  });
  await worker.settle();

  const home = await worker.send({ type: 'trainer:browser-home' });
  assert.equal(home.workspaceId, 'trainer-browser-personal');
  assert.equal(home.baseUrl, 'http://127.0.0.1:34880');

  const refreshed = await worker.send({ type: 'trainer:refresh' });
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.state.paired, true);
  assert.equal(refreshed.state.baseUrl, 'http://127.0.0.1:34880');
  assert.equal(refreshed.state.runtimeMode, 'standalone');
  assert.equal(refreshed.state.versionMismatch, true);
  assert.equal(refreshed.state.versionStatus, 'unversioned');
  assert.match(refreshed.state.notice, /1\.6\.7/);
});

test('unpaired live VS Code sidecar surfaces needsPairing instead of staying silently hidden behind 34880, and pairWithCode redeems against VS Code', async () => {
  const storage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:34880',
    [AUTH_KEYS.credential]: 'cred-stale-34880',
    [AUTH_KEYS.workspaceId]: 'trainer-browser-personal',
    [AUTH_KEYS.workspaceName]: 'Trainer',
  };
  const worker = loadVersionedWorker({
    storage,
    manifestVersion: '1.6.7',
    browserHome: {
      baseUrl: 'http://127.0.0.1:34880',
      workspaceId: 'trainer-browser-personal',
      workspaceName: 'Trainer',
      code: 'trbp-11112222333344445555666677778888',
      expiresAt: Date.now() + 60_000,
    },
    respond: (req) => {
      const url = new URL(req.url);
      if (url.port === '34880') {
        if (url.pathname === '/v1/coach/health') return { status: 401, body: {} };
        if (url.pathname === '/v1/browser-bridge/pair' && req.body?.op === 'auto_pair_candidates') {
          return {
            status: 200,
            body: { workspace_id: 'trainer-browser-personal', workspace_name: 'Trainer', has_session: true },
          };
        }
        if (url.pathname === '/v1/browser-bridge/pair' && req.body?.op === 'pair') {
          return { status: 404, body: { detail: { code: 'unknown_pair_code' } } };
        }
        return { status: 200, body: { workspace_id: 'trainer-browser-personal', workspace_name: 'Trainer' } };
      }
      if (url.port === '34891') {
        if (url.pathname === '/v1/coach/health') return { status: 401, body: {} };
        if (url.pathname === '/v1/browser-bridge/pair' && req.body?.op !== 'pair') {
          return { status: 403, body: { detail: { code: 'extension_not_paired' } } };
        }
        if (url.pathname === '/v1/browser-bridge/pair' && req.body?.op === 'pair' && req.body.code === '654321') {
          return {
            status: 200,
            body: {
              credential: 'cred-vscode-paired',
              workspace_id: 'ws-vscode-fresh',
              workspace_name: 'Fresh VS Code',
              sidecar_version: '1.6.7',
              runtime_mode: 'vscode',
            },
          };
        }
      }
      return undefined;
    },
  });
  await worker.settle();

  const state = await worker.send({ type: 'trainer:state' });
  assert.equal(state.needsPairing, true);

  const paired = await worker.send({ type: 'trainer:pair-with-code', code: '654321' });
  assert.equal(paired.ok, true);
  assert.equal(storage[AUTH_KEYS.baseUrl], 'http://127.0.0.1:34891');
  assert.equal(storage[AUTH_KEYS.workspaceId], 'ws-vscode-fresh');
  assert.equal(paired.state.runtimeMode, 'vscode');
  assert.equal(paired.state.versionMismatch, false);
});

// ---------------------------------------------------------------------------
// Side Panel transport live upgrade & version parity surfacing
// ---------------------------------------------------------------------------

test('chromeSidePanelTransport switches to live VS Code when trainer:state upgrades away from stale 34880', async () => {
  const { createChromeSidePanelTransport } = await loadWebviewModuleAsync('src/lib/chromeSidePanelTransport.ts');
  const storage = {
    'trainerCapture.baseUrl': 'http://127.0.0.1:34880',
    'trainerCapture.credential': 'cred-stale',
    'trainerCapture.workspaceId': 'trainer-browser-personal',
    'trainerCapture.workspaceName': 'Trainer',
  };
  const fetchedUrls = [];
  const messages = [];

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    initialPersistedState: { composerLanguage: 'en-US' },
    platform: {
      extensionVersion: '1.6.7',
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => undefined,
      sendRuntimeMessage: async (msg) => {
        if (msg.type === 'trainer:browser-home') return {};
        if (msg.type === 'trainer:state') {
          // Worker discovered live VS Code on 8765 and rotated storage.
          storage['trainerCapture.baseUrl'] = 'http://127.0.0.1:8765';
          storage['trainerCapture.credential'] = 'cred-vscode';
          storage['trainerCapture.workspaceId'] = 'ws-vscode';
          storage['trainerCapture.workspaceName'] = 'Live VS Code';
          return { baseUrl: 'http://127.0.0.1:8765', workspaceName: 'Live VS Code' };
        }
        return { ok: true };
      },
      fetchFn: async (url) => {
        fetchedUrls.push(String(url));
        return new Response(
          JSON.stringify({
            session_id: 'sess-live',
            messages: [],
            sidecar_version: '1.6.7',
            runtime_mode: 'vscode',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    },
  });
  transport.subscribe((msg) => messages.push(msg));
  transport.postMessage({ type: 'request/bootstrap' });

  for (let i = 0; i < 100 && !messages.some((m) => m.type === 'bootstrap'); i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.ok(fetchedUrls.some((url) => url.startsWith('http://127.0.0.1:8765/v1/coach/snapshot')));
  assert.equal(
    fetchedUrls.some((url) => url.startsWith('http://127.0.0.1:34880/')),
    false,
    'stale 34880 must never be queried once trainer:state switched to live VS Code',
  );
  assert.equal(
    messages.some((m) => m.type === 'operation/status'),
    false,
    'matching version must not emit a mismatch notice',
  );
});

test('chromeSidePanelTransport surfaces an honest deduplicated status when connected to an outdated/unversioned standalone sidecar', async () => {
  const { createChromeSidePanelTransport } = await loadWebviewModuleAsync('src/lib/chromeSidePanelTransport.ts');
  const storage = {
    'trainerCapture.baseUrl': 'http://127.0.0.1:34880',
    'trainerCapture.credential': 'cred-standalone',
    'trainerCapture.workspaceId': 'trainer-browser-personal',
    'trainerCapture.workspaceName': 'Trainer',
  };
  const messages = [];

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    initialPersistedState: { composerLanguage: 'zh-CN' },
    platform: {
      extensionVersion: '1.6.7',
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => undefined,
      sendRuntimeMessage: async (msg) => {
        if (msg.type === 'trainer:browser-home') {
          return { workspaceId: 'trainer-browser-personal', baseUrl: 'http://127.0.0.1:34880' };
        }
        if (msg.type === 'trainer:follow-focus') return { ok: true, changed: false };
        return { ok: true };
      },
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            session_id: 'sess-stale',
            messages: [],
            // Dec-4 standalone sidecar omits sidecar_version and runtime_mode.
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    },
  });
  transport.subscribe((msg) => messages.push(msg));
  transport.postMessage({ type: 'request/bootstrap' });

  for (let i = 0; i < 100 && !messages.some((m) => m.type === 'operation/status'); i += 1) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const statuses = messages.filter((m) => m.type === 'operation/status');
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].payload.tone, 'info');
  assert.match(statuses[0].payload.message, /1\.6\.7/);
  assert.match(statuses[0].payload.message, /VS Code/);

  // Re-bootstrapping against the same mismatched binary does not spam duplicate notices.
  transport.postMessage({ type: 'request/bootstrap' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(messages.filter((m) => m.type === 'operation/status').length, 1);
});

test('popup.js surfaces an honest localized version-mismatch notice when state.versionMismatch is true', async () => {
  const sharedSource = fs.readFileSync(path.join(EXTENSION_ROOT, 'shared.js'), 'utf8');
  const popupSource = fs.readFileSync(path.join(EXTENSION_ROOT, 'popup', 'popup.js'), 'utf8');
  const nodes = new Map();
  const makeNode = (id) => {
    const attrs = {};
    const classes = new Set();
    const node = {
      id,
      hidden: true,
      disabled: false,
      checked: false,
      value: '',
      title: '',
      textContent: '',
      classList: {
        add: (c) => classes.add(c),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => { attrs[k] = String(v); },
      getAttribute: (k) => attrs[k] ?? null,
      addEventListener: () => undefined,
      focus: () => undefined,
    };
    nodes.set(id, node);
    return node;
  };
  for (const id of [
    'capture-panel', 'page-line', 'capture-destination', 'capture-page', 'capture-result',
    'download-block', 'download-target', 'capture-download', 'download-feedback',
    'pair-panel', 'pair-auto', 'pair-form', 'pair-code', 'pair-submit', 'pair-feedback',
    'revoke', 'open-trainer', 'panel-action-toggle', 'import-cookies', 'cookies-result',
    'queue-panel', 'queue-summary', 'queue-deliver', 'queue-clear', 'queue-feedback',
    'notice', 'more-toggle', 'more-options', 'popup-close',
  ]) {
    makeNode(id);
  }
  const docListeners = {};
  const ctx = vm.createContext({
    console,
    URL,
    setTimeout,
    clearTimeout,
    window: { setTimeout, clearTimeout, setInterval: () => 1, close: () => undefined },
    document: {
      documentElement: { lang: 'en' },
      title: '',
      getElementById: (id) => nodes.get(id) || null,
      querySelectorAll: () => [],
      addEventListener: (event, fn) => { docListeners[event] = fn; },
    },
    chrome: {
      i18n: { getUILanguage: () => 'en-US' },
      tabs: { query: async () => [{ id: 1, url: 'https://example.com', title: 'Example' }] },
      runtime: {
        getManifest: () => ({ version: '1.6.7' }),
        lastError: null,
        sendMessage: (msg, cb) => {
          const state = {
            paired: true,
            needsPairing: false,
            workspaceName: 'Trainer',
            runtimeMode: 'standalone',
            sidecarVersion: '1.6.4',
            extensionVersion: '1.6.7',
            versionMismatch: true,
            versionStatus: 'outdated',
            notice: '',
          };
          cb(msg.type === 'trainer:refresh' ? { ok: true, state } : state);
        },
      },
    },
  });
  vm.runInContext('self = globalThis;', ctx);
  vm.runInContext(sharedSource, ctx, { filename: 'shared.js' });
  vm.runInContext(popupSource, ctx, { filename: 'popup.js' });
  assert.equal(typeof docListeners.DOMContentLoaded, 'function');
  docListeners.DOMContentLoaded();
  await new Promise((r) => setTimeout(r, 30));

  const noticeEl = nodes.get('notice');
  assert.equal(noticeEl.hidden, false);
  assert.match(noticeEl.textContent, /1\.6\.4/);
  assert.match(noticeEl.textContent, /1\.6\.7/);
});

test('evaluateUnpackedAutoReload gates reloads by installType, version/hash advance, and loop guard', () => {
  assert.equal(
    TrainerCapture.evaluateUnpackedAutoReload({
      installType: 'normal',
      currentVersion: '1.6.7',
      stagedVersion: '1.6.8',
    }).shouldReload,
    false,
  );
  assert.deepEqual(
    TrainerCapture.evaluateUnpackedAutoReload({
      installType: 'development',
      currentVersion: '1.6.7',
      stagedVersion: '1.6.8',
      stagedHash: 'hash-new',
    }),
    { shouldReload: true, reason: 'newer_version', targetVersion: '1.6.8', targetHash: 'hash-new' },
  );
  assert.deepEqual(
    TrainerCapture.evaluateUnpackedAutoReload({
      installType: 'development',
      currentVersion: '1.6.7',
      currentHash: 'hash-old',
      stagedVersion: '1.6.7',
      stagedHash: 'hash-new',
    }),
    { shouldReload: true, reason: 'updated_bundle_hash', targetVersion: '1.6.7', targetHash: 'hash-new' },
  );
  assert.equal(
    TrainerCapture.evaluateUnpackedAutoReload({
      installType: 'development',
      currentVersion: '1.6.7',
      currentHash: 'hash-old',
      stagedVersion: '1.6.8',
      stagedHash: 'hash-new',
      lastAttempt: {
        fromVersion: '1.6.7',
        fromHash: 'hash-old',
        targetVersion: '1.6.8',
        targetHash: 'hash-new',
      },
    }).reason,
    'already_attempted',
  );
});

test('unpacked extension auto-reloads on staged update, defers while Side Panel is open, and never loops', async () => {
  const sharedStorage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
    [AUTH_KEYS.credential]: 'tok-live',
    [AUTH_KEYS.workspaceId]: 'ws-auto',
  };
  const respondWithStaged = (stagedVersion, stagedHash) => (req) => {
    if (req.url === 'http://127.0.0.1:8765/v1/browser-bridge/status') {
      return {
        status: 200,
        body: {
          workspace_id: 'ws-auto',
          workspace_name: 'Trainer',
          library_count: 2,
          sidecar_version: stagedVersion,
          staged_extension_version: stagedVersion,
          staged_extension_hash: stagedHash,
          runtime_mode: 'vscode',
        },
      };
    }
    return undefined;
  };

  // 1. While Side Panel is open, alarm poll defers reload instead of interrupting chat,
  // and buildState surfaces autoUpdatePending so the popup can offer instant manual reload.
  const worker1 = loadVersionedWorker({
    storage: sharedStorage,
    manifestVersion: '1.6.7',
    installType: 'development',
    ownBundleMarker: { version: '1.6.7', contentHash: 'hash-old' },
    openContexts: [{ contextType: 'SIDE_PANEL' }],
    respond: respondWithStaged('1.6.8', 'hash-new'),
  });
  worker1.triggerAlarm('trainer-capture-flush');
  await worker1.settle();
  assert.equal(worker1.reloadCalls.length, 0, 'must not reload while Side Panel is open');
  const pendingState = await worker1.send({ type: 'trainer:state' });
  assert.equal(pendingState.autoUpdatePending, true);
  assert.equal(pendingState.autoUpdateVersion, '1.6.8');

  // Explicit click on popup's "Reload now" button reloads immediately even while UI is open.
  const manualReload = await worker1.send({ type: 'trainer:reload-extension' });
  assert.equal(manualReload.ok, true);
  assert.equal(worker1.reloadCalls.length, 1, 'explicit reload must proceed even while UI is open');
  assert.equal(sharedStorage['trainerCapture.autoReloadAttempt'].targetVersion, '1.6.8');

  // 2. Also verify background idle auto-reload once UI closes (on a fresh storage state).
  const idleStorage = {
    [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
    [AUTH_KEYS.credential]: 'tok-idle',
    [AUTH_KEYS.workspaceId]: 'ws-auto',
  };
  const idleWorker = loadVersionedWorker({
    storage: idleStorage,
    manifestVersion: '1.6.7',
    installType: 'development',
    ownBundleMarker: { version: '1.6.7', contentHash: 'hash-old' },
    openContexts: [],
    respond: respondWithStaged('1.6.8', 'hash-new'),
  });
  idleWorker.triggerAlarm('trainer-capture-flush');
  await idleWorker.settle();
  assert.equal(idleWorker.reloadCalls.length, 1, 'must auto-reload once UI is closed');
  assert.equal(idleStorage['trainerCapture.autoReloadAttempt'].targetVersion, '1.6.8');

  // 3. If the reload came back at the same 1.6.7 version/hash (e.g. copied ZIP install),
  // a fresh worker must NOT reload again for the same target.
  const worker2 = loadVersionedWorker({
    storage: sharedStorage,
    manifestVersion: '1.6.7',
    installType: 'development',
    ownBundleMarker: { version: '1.6.7', contentHash: 'hash-old' },
    openContexts: [],
    respond: respondWithStaged('1.6.8', 'hash-new'),
  });
  worker2.triggerAlarm('trainer-capture-flush');
  await worker2.settle();
  assert.equal(worker2.reloadCalls.length, 0, 'loop guard must stop repeated reload attempts');

  // 4. Store installs (`normal`) never self-reload.
  const storeWorker = loadVersionedWorker({
    storage: {
      [AUTH_KEYS.baseUrl]: 'http://127.0.0.1:8765',
      [AUTH_KEYS.credential]: 'tok-store',
      [AUTH_KEYS.workspaceId]: 'ws-auto',
    },
    manifestVersion: '1.6.7',
    installType: 'normal',
    openContexts: [],
    respond: respondWithStaged('1.6.8', 'hash-new'),
  });
  storeWorker.triggerAlarm('trainer-capture-flush');
  await storeWorker.settle();
  assert.equal(storeWorker.reloadCalls.length, 0);
});
