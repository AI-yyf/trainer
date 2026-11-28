'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const esbuild = require(
  fs.existsSync(path.resolve(__dirname, '../webview/node_modules/esbuild'))
    ? path.resolve(__dirname, '../webview/node_modules/esbuild')
    : 'esbuild',
);

const repoRoot = path.resolve(__dirname, '../..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');

async function loadSidePanelModule() {
  const entryPath = path.join(webviewRoot, 'src/lib/chromeSidePanelTransport.ts');
  const bundled = await esbuild.build({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(webviewRoot, 'tsconfig.json'),
  });
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', '__filename', '__dirname', bundled.outputFiles[0].text);
  fn(require, mod, mod.exports, entryPath, path.dirname(entryPath));
  return mod.exports;
}

test('chromeSidePanelTransport isolates session_id and persisted drafts across workspace switches', async () => {
  const { createChromeSidePanelTransport, webviewStateStorageKey } = await loadSidePanelModule();

  assert.notEqual(webviewStateStorageKey('ws-a'), webviewStateStorageKey('ws-b'));

  const storage = {
    'trainerCapture.baseUrl': 'http://127.0.0.1:8765',
    'trainerCapture.credential': 'tok-a',
    'trainerCapture.workspaceId': 'ws-a',
    'trainerCapture.workspaceName': 'Alpha',
  };
  const fetchUrls = [];
  const receivedHostMessages = [];

  const transport = createChromeSidePanelTransport({
    platform: {
      storageGet: async (defaults) => {
        const out = { ...defaults };
        for (const k of Object.keys(out)) {
          if (Object.prototype.hasOwnProperty.call(storage, k)) {
            out[k] = storage[k];
          }
        }
        return out;
      },
      storageSet: async (items) => {
        Object.assign(storage, items);
      },
      sendRuntimeMessage: async () => ({}),
      queryActiveTab: async () => null,
      fetchFn: async (url) => {
        fetchUrls.push(String(url));
        const activeWs = storage['trainerCapture.workspaceId'];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            workspace_id: activeWs,
            session_id: activeWs === 'ws-a' ? 'sess-a' : 'sess-b',
            messages: [],
          }),
        };
      },
    },
  });

  const unsub = transport.subscribe((msg) => receivedHostMessages.push(msg));
  await new Promise((r) => setTimeout(r, 10));

  // Bootstrap workspace A and save a draft under ws-a
  transport.postMessage({ type: 'request/bootstrap' });
  await new Promise((r) => setTimeout(r, 20));
  transport.setState({ draftText: 'Draft belongs to Alpha' });
  assert.equal(storage[webviewStateStorageKey('ws-a')].draftText, 'Draft belongs to Alpha');

  // Switch active paired workspace to ws-b
  fetchUrls.length = 0;
  storage['trainerCapture.workspaceId'] = 'ws-b';
  storage['trainerCapture.workspaceName'] = 'Beta';
  storage['trainerCapture.credential'] = 'tok-b';

  transport.postMessage({ type: 'request/bootstrap' });
  await new Promise((r) => setTimeout(r, 20));

  // Beta bootstrap request must NOT carry Alpha's session_id
  const bootstrapUrl = fetchUrls.find((u) => u.includes('/browser/chat/bootstrap'));
  assert.ok(bootstrapUrl, 'Expected bootstrap fetch after workspace switch');
  assert.equal(bootstrapUrl.includes('sess-a'), false, `Leaked sess-a into Beta: ${bootstrapUrl}`);

  // Alpha draft must stay intact in storage while Beta starts clean (not reading Alpha draft)
  assert.equal(storage[webviewStateStorageKey('ws-a')].draftText, 'Draft belongs to Alpha');
  assert.equal(transport.getState(), undefined);
  unsub();
});

test('background.js fences unscoped captures on auto flush and preserves queue on revokePairing', async () => {
  const sharedSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension/shared.js'), 'utf8');
  const bgSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension/background.js'), 'utf8');

  const store = {
    'trainerCapture.baseUrl': 'http://127.0.0.1:8765',
    'trainerCapture.credential': 'tok-live',
    'trainerCapture.workspaceId': 'ws-live',
    'trainerCapture.workspaceName': 'LiveWS',
    'trainerCapture.queue': [
      {
        clientCaptureId: 'cap-unscoped-1',
        url: 'https://example.com/paper',
        title: 'Paper',
        kind: 'web',
        workspaceId: '',
        includeDocs: false,
        download: false,
        targetDir: '',
      },
    ],
    'trainerCapture.draftQueue': [
      {
        clientDraftId: 'draft-unscoped-1',
        url: 'https://example.com/paper',
        title: 'Paper',
        selection: 'important paragraph',
        workspaceId: '',
      },
    ],
  };

  let fetchCalls = 0;
  const noopListener = { addListener: () => {} };
  const context = {
    URL,
    AbortController,
    console,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: {
        local: {
          get: async (defaults) => {
            const out = { ...(typeof defaults === 'object' ? defaults : {}) };
            for (const k of Object.keys(out)) {
              if (Object.prototype.hasOwnProperty.call(store, k)) out[k] = store[k];
            }
            return out;
          },
          set: async (items) => {
            Object.assign(store, items);
          },
          remove: async (keys) => {
            for (const k of [].concat(keys)) delete store[k];
          },
        },
        onChanged: noopListener,
      },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        onInstalled: noopListener,
        onStartup: noopListener,
        onMessage: noopListener,
        sendMessage: async () => ({}),
        getManifest: () => ({ version: '1.6.4' }),
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: noopListener },
      alarms: { create: () => {}, get: async () => null, onAlarm: noopListener },
      commands: { onCommand: noopListener },
      notifications: { onClicked: noopListener, create: () => {}, clear: () => {} },
      tabs: { onUpdated: noopListener, onActivated: noopListener },
      scripting: {},
    },
    fetch: async () => {
      fetchCalls += 1;
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
    },
    importScripts: () => {},
  };
  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(sharedSrc, context);
  vm.runInContext(bgSrc, context);

  // Automatic flush (without allowUnscopedBind) must fence unscoped capture & draft
  const autoResult = await context.flushQueue({ notify: false });
  assert.equal(autoResult.flushed, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(store['trainerCapture.queue'].length, 1);
  assert.equal(store['trainerCapture.draftQueue'].length, 1);

  // revokePairing must NOT delete pending captures/drafts
  await context.revokePairing();
  assert.equal(store['trainerCapture.queue'].length, 1);
  assert.equal(store['trainerCapture.draftQueue'].length, 1);
});
