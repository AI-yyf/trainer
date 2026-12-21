'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repoRoot = path.resolve(__dirname, '..', '..');

function loadBrowserExtensionBackground({ tabsById = {}, sessionStore = {}, localStore = {} } = {}) {
  const sharedSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'shared.js'), 'utf8');
  const bgSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', 'background.js'), 'utf8');

  const runtimeMessages = [];
  const captureRequests = [];
  let executeScriptCalls = 0;
  let messageListener = null;

  const context = {
    URL,
    AbortController,
    console,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: {
        local: {
          get: async (defaults) => ({ ...(typeof defaults === 'object' ? defaults : {}), ...localStore }),
          set: async (items) => Object.assign(localStore, items),
          remove: async (keys) => {
            for (const k of [].concat(keys)) delete localStore[k];
          },
        },
        session: {
          get: async (defaults) => ({ ...(typeof defaults === 'object' ? defaults : {}), ...sessionStore }),
          set: async (items) => Object.assign(sessionStore, items),
          remove: async (keys) => {
            for (const k of [].concat(keys)) delete sessionStore[k];
          },
        },
        onChanged: { addListener: () => {} },
      },
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL: (rel) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${rel}`,
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onMessage: { addListener: (fn) => { messageListener = fn; } },
        sendMessage: async (msg) => {
          runtimeMessages.push(msg);
          return {};
        },
        getManifest: () => ({ version: '1.6.7' }),
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: { addListener: () => {} } },
      alarms: { create: () => {}, get: async () => null, onAlarm: { addListener: () => {} } },
      commands: { onCommand: { addListener: () => {} } },
      notifications: { onClicked: { addListener: () => {} }, create: () => {}, clear: () => {} },
      tabs: {
        get: async (tabId) => tabsById[tabId],
        query: async () => Object.values(tabsById),
        onUpdated: { addListener: () => {} },
        onActivated: { addListener: () => {} },
      },
      windows: { WINDOW_ID_CURRENT: -2 },
      sidePanel: {
        setOptions: async () => {},
        setPanelBehavior: async () => {},
        open: async () => {},
      },
      scripting: {
        executeScript: async () => {
          executeScriptCalls += 1;
          return [{ result: { selection: 'sel', anchor: '' } }];
        },
      },
    },
    fetch: async (url, init = {}) => {
      captureRequests.push({ url: String(url), method: init.method || 'GET', body: init.body });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, id: 'res-1', deduped: false }),
        json: async () => ({ ok: true, id: 'res-1', deduped: false }),
      };
    },
    importScripts: (...files) => {
      for (const file of files) {
        if (file === 'shared.js' && context.TrainerCapture) continue;
        const subSrc = fs.readFileSync(path.join(repoRoot, 'browser-extension', file), 'utf8');
        vm.runInContext(subSrc, context, { filename: file });
      }
    },
  };

  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(sharedSrc, context);
  vm.runInContext(bgSrc, context);

  const sendMessage = (message, sender) =>
    new Promise((resolve) => {
      messageListener(message, sender, resolve);
    });

  return {
    context,
    sendMessage,
    runtimeMessages,
    captureRequests,
    getExecuteScriptCalls: () => executeScriptCalls,
    sessionStore,
    localStore,
  };
}

test('browser-extension manifest omits cookies and hardens sender/file/windowId invariants', async () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'browser-extension', 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.permissions.includes('cookies'), false);

  const env = loadBrowserExtensionBackground({
    tabsById: {
      7: { id: 7, windowId: 42, active: true, url: 'file:///Users/alice/secret.pdf', title: 'Secret PDF' },
      8: { id: 8, windowId: 42, active: true, url: 'file:///Users/alice/secret.txt', title: 'Secret TXT' },
    },
    localStore: {
      'trainerCapture.baseUrl': 'http://127.0.0.1:8765',
      'trainerCapture.credential': 'tok-phase1',
      'trainerCapture.workspaceId': 'ws-phase1',
    },
  });

  // 1. Content-script sender with empty tab.url fails closed.
  const emptyTabUrlReply = await env.sendMessage(
    { type: 'trainer:live-selection', url: 'https://docs.example/page', selection: 'hi' },
    { id: 'abcdefghijklmnopabcdefghijklmnop', tab: { id: 10, url: '' } },
  );
  assert.equal(emptyTabUrlReply.ok, false);
  assert.equal(emptyTabUrlReply.status, 'rejected');

  // 2a. trainer:extract-tab-context rejects non-PDF file:// URLs.
  const fileTxtReply = await env.sendMessage(
    { type: 'trainer:extract-tab-context', tabId: 8, url: 'file:///Users/alice/secret.txt' },
    { id: 'abcdefghijklmnopabcdefghijklmnop' },
  );
  assert.equal(fileTxtReply.ok, false);

  // 2b. trainer:extract-tab-context returns metadata-only context for file://...pdf without executeScript
  // (backend strictly confines file:// PDFs inside <ProjectRoot> or <LibraryRoot>).
  const filePdfReply = await env.sendMessage(
    { type: 'trainer:extract-tab-context', tabId: 7, url: 'file:///Users/alice/secret.pdf' },
    { id: 'abcdefghijklmnopabcdefghijklmnop' },
  );
  assert.equal(filePdfReply.ok, true);
  assert.equal(filePdfReply.pageContext.kind, 'pdf');
  assert.equal(filePdfReply.pageContext.selection, '');
  assert.equal(filePdfReply.pageContext.content, '');
  assert.equal(env.getExecuteScriptCalls(), 0);

  // 3. trainer:live-selection binds url to sender.tab.url (ignoring spoofed message.url).
  const liveSelReply = await env.sendMessage(
    { type: 'trainer:live-selection', url: 'https://spoofed.evil/fake', selection: 'real text' },
    { id: 'abcdefghijklmnopabcdefghijklmnop', tab: { id: 11, windowId: 9, url: 'https://real.example/doc', title: 'Real Doc' } },
  );
  assert.equal(liveSelReply.ok, true);
  const emittedSel = env.runtimeMessages.find((m) => m.type === 'trainer:tab-selection-changed');
  assert.ok(emittedSel);
  assert.equal(emittedSel.url, 'https://real.example/doc');

  // 4. trainer:pdf-capture from content script uses sender.tab.url instead of spoofed message.url.
  const pdfCapReply = await env.sendMessage(
    { type: 'trainer:pdf-capture', url: 'https://spoofed.evil/bad.pdf', title: 'Spoofed' },
    { id: 'abcdefghijklmnopabcdefghijklmnop', tab: { id: 12, windowId: 9, url: 'https://arxiv.org/pdf/2409.18869', title: 'Real Paper' } },
  );
  assert.equal(pdfCapReply.status, 'ok');
  const captureCall = env.captureRequests.find((req) => req.url.endsWith('/v1/library/resources/action'));
  assert.ok(captureCall);
  const captureBody = JSON.parse(captureCall.body);
  assert.equal(captureBody.op, 'capture');
  assert.equal(captureBody.url, 'https://arxiv.org/pdf/2409.18869');

  // 5. stageQuestionAndOpenPanel remembers side-panel tab keyed by question.windowId.
  await env.context.askCoach(
    { selectionText: 'What is attention?', pageUrl: 'https://real.example/doc' },
    { id: 15, windowId: 77, url: 'https://real.example/doc', title: 'Real Doc' },
  );
  assert.equal(env.sessionStore['trainerCapture.sidePanelTab:77'], 15);
});
