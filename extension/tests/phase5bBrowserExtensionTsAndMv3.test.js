'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const REPO = path.resolve(__dirname, '..', '..');
const EXT_ROOT = path.join(REPO, 'browser-extension');

function spawnWorker({ storage, session, hiddenIdleMs = 80 }) {
  const sharedSource = fs.readFileSync(path.join(EXT_ROOT, 'shared.js'), 'utf8');
  const bgSource = fs.readFileSync(path.join(EXT_ROOT, 'background.js'), 'utf8');
  const listeners = {};
  const reloadCalls = [];
  const createdAlarms = [];
  const activeTimeouts = new Set();
  const activeIntervals = new Set();
  const context = {
    URL,
    URLSearchParams,
    AbortController,
    TextEncoder,
    TextDecoder,
    Promise,
    Date,
    console,
    setTimeout: (fn, ms, ...args) => {
      const id = setTimeout(() => {
        activeTimeouts.delete(id);
        fn(...args);
      }, ms);
      activeTimeouts.add(id);
      return id;
    },
    clearTimeout: (id) => {
      activeTimeouts.delete(id);
      clearTimeout(id);
    },
    setInterval: (fn, ms, ...args) => {
      const id = setInterval(fn, ms, ...args);
      activeIntervals.add(id);
      return id;
    },
    clearInterval: (id) => {
      activeIntervals.delete(id);
      clearInterval(id);
    },
    queueMicrotask,
    __TRAINER_AUTO_SYNC_HIDDEN_IDLE_MS: hiddenIdleMs,
    chrome: {
      i18n: { getUILanguage: () => 'en-US' },
      contextMenus: {
        removeAll: async () => undefined,
        create() {},
        onClicked: { addListener: (fn) => { listeners.menu = fn; } },
      },
      storage: {
        local: {
          get: async (defaults) => {
            const out = { ...(defaults && typeof defaults === 'object' ? defaults : {}) };
            for (const key of Object.keys(out)) {
              if (Object.prototype.hasOwnProperty.call(storage, key)) out[key] = storage[key];
            }
            return out;
          },
          set: async (items) => Object.assign(storage, items),
          remove: async (keys) => {
            for (const key of [].concat(keys)) delete storage[key];
          },
        },
        session: {
          get: async (defaults) => {
            const out = { ...(defaults && typeof defaults === 'object' ? defaults : {}) };
            for (const key of Object.keys(out)) {
              if (Object.prototype.hasOwnProperty.call(session, key)) out[key] = session[key];
            }
            return out;
          },
          set: async (items) => Object.assign(session, items),
          remove: async (keys) => {
            for (const key of [].concat(keys)) delete session[key];
          },
        },
      },
      runtime: {
        id: 'trainer-mv3-durability-test',
        getURL: (rel) => `chrome-extension://trainer-mv3-durability-test/${rel}`,
        getManifest: () => ({ version: '1.6.7' }),
        reload: () => reloadCalls.push(Date.now()),
        getContexts: async () => [],
        onMessage: { addListener: (fn) => { listeners.message = fn; } },
        onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
        onStartup: { addListener: (fn) => { listeners.startup = fn; } },
        onConnect: { addListener: (fn) => { listeners.connect = fn; } },
      },
      management: {
        getSelf: (cb) => {
          if (typeof cb === 'function') cb({ installType: 'development' });
          return Promise.resolve({ installType: 'development' });
        },
      },
      alarms: {
        get: async () => undefined,
        create: (name, info) => createdAlarms.push({ name, info }),
        clear: async () => true,
        onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
      },
      notifications: { create: async () => 'n1', onClicked: { addListener() {} } },
      action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
      sidePanel: { setOptions: async () => undefined, setPanelBehavior: async () => undefined },
      windows: { WINDOW_ID_NONE: -1, onFocusChanged: { addListener() {} } },
      commands: { onCommand: { addListener() {} } },
    },
    fetch: async (url) => {
      if (String(url).endsWith('/trainer-browser-capture.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ version: '1.6.7', contentHash: 'hash-old' }),
        };
      }
      throw new Error('offline in test');
    },
    importScripts: () => {},
  };
  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(sharedSource, context, { filename: 'shared.js' });
  vm.runInContext(bgSource, context, { filename: 'background.js' });

  const send = (message, sender) =>
    new Promise((resolve) => listeners.message(message, sender, resolve));
  const fireAlarm = (name) => listeners.alarm({ name });
  const settle = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
  const terminate = () => {
    for (const id of activeTimeouts) clearTimeout(id);
    activeTimeouts.clear();
    for (const id of activeIntervals) clearInterval(id);
    activeIntervals.clear();
  };
  return { send, fireAlarm, settle, terminate, reloadCalls, createdAlarms };
}

test('MV3 SW restarts preserve runtimePanelActivities in chrome.storage.session and gate deferred alarm reload', async () => {
  const storage = {
    'trainerCapture.baseUrl': 'http://127.0.0.1:8765',
    'trainerCapture.credential': 'tok-mv3',
    'trainerCapture.workspaceId': 'ws-mv3',
  };
  const session = {};
  const sender = {
    id: 'trainer-mv3-durability-test',
    documentId: 'doc-panel-mv3',
    url: 'chrome-extension://trainer-mv3-durability-test/sidepanel/sidepanel.html',
  };

  // Worker 1 records streaming/draft activity and a staged update, then sleeps/terminates.
  const worker1 = spawnWorker({ storage, session, hiddenIdleMs: 80 });
  await worker1.settle();
  const act1 = await worker1.send(
    { type: 'trainer:panel-activity', streaming: true, hasDraft: true, hidden: false },
    sender,
  );
  assert.equal(act1.ok, true);
  await worker1.send(
    { type: 'trainer:staged-update-hint', stagedExtensionVersion: '1.6.8', stagedExtensionHash: 'hash-new' },
    sender,
  );
  await worker1.settle();
  assert.equal(worker1.reloadCalls.length, 0);
  worker1.terminate();
  assert.ok(
    session['trainerCapture.runtimePanelActivities'],
    'streaming/draft activity must persist in chrome.storage.session across SW restarts',
  );

  // Worker 2 wakes fresh on the same storage/session: deferred alarm MUST NOT reload while streaming/draft is active.
  const worker2 = spawnWorker({ storage, session, hiddenIdleMs: 80 });
  await worker2.settle();
  worker2.fireAlarm('trainer-auto-sync-deferred');
  await worker2.settle(120);
  assert.equal(
    worker2.reloadCalls.length,
    0,
    'fresh SW woken by AUTO_SYNC_DEFERRED_ALARM must honor persisted streaming/draft guard',
  );

  // Panel transitions to hidden+idle -> worker 2 terminates before in-memory timer fires -> idle window elapses -> worker 3 wakes and reloads.
  await worker2.send(
    { type: 'trainer:panel-activity', streaming: false, hasDraft: false, hidden: true },
    sender,
  );
  await worker2.settle(20);
  worker2.terminate();
  assert.equal(worker2.reloadCalls.length, 0, 'terminated worker 2 must not fire its timer');
  await new Promise((resolve) => setTimeout(resolve, 110));

  const worker3 = spawnWorker({ storage, session, hiddenIdleMs: 80 });
  await worker3.settle();
  worker3.fireAlarm('trainer-auto-sync-deferred');
  await worker3.settle(80);
  worker3.terminate();
  assert.equal(
    worker3.reloadCalls.length,
    1,
    'fresh SW woken after hidden+idle window elapses must complete deferred reload',
  );
});

test('browser-extension TS modules stay < 400 lines, Bearer-only, and excluded from staged bundle', () => {
  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else out.push(full);
    }
    return out;
  };
  const tsFiles = walk(path.join(EXT_ROOT, 'src')).filter((file) => file.endsWith('.ts'));
  assert.ok(tsFiles.length >= 25, 'expected modular TypeScript tree under browser-extension/src');
  for (const file of tsFiles) {
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/).length;
    const rel = path.relative(REPO, file);
    assert.ok(lines < 400, `${rel} has ${lines} lines (must be < 400)`);
    assert.doesNotMatch(content, /X-Trainer-Token/i, `${rel} must never reference X-Trainer-Token`);
  }

  const stagedDir = path.join(REPO, 'extension', 'browser-capture');
  assert.ok(fs.existsSync(stagedDir), 'expected staged extension/browser-capture after build');
  const stagedFiles = walk(stagedDir).map((file) => path.relative(stagedDir, file).split(path.sep).join('/'));
  assert.equal(
    stagedFiles.some((name) => name.endsWith('.ts') || name === 'tsconfig.json' || name.startsWith('src/')),
    false,
    'staged browser-capture bundle must never ship TypeScript sources or tsconfig.json',
  );
});
