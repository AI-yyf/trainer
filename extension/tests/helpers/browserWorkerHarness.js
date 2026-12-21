'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// The authored sources, not the staged bundle under extension/browser-capture
// (which only exists after `npm run build`).
const extensionRoot = path.resolve(__dirname, '..', '..', '..', 'browser-extension');

/**
 * The service worker and its shared module, run together in one context over a
 * fake `chrome`: menus are recorded, storage are maps, the side panel is a
 * spy. Nothing reaches a browser or a sidecar.
 *
 * `respond(url, init)` lets a test answer HTTP on behalf of sidecars; a URL it
 * does not answer is an unreachable port.
 */
function loadBackground({
  page = { id: 7, url: 'https://docs.example.org/guide', title: 'Guide' },
  selection = '',
  // Shared between workers to stand in for the browser session.
  session = {},
  close = async () => undefined,
  // Shared between workers to stand in for the browser's extension storage.
  storage = {},
  respond = () => undefined,
} = {}) {
  const backgroundSource = fs.readFileSync(path.join(extensionRoot, 'background.js'), 'utf8');
  const sharedSource = fs.readFileSync(path.join(extensionRoot, 'shared.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'manifest.json'), 'utf8'));
  let harness;
  const menus = [];
  const listeners = {};
  const sidePanel = { open: [], close: [], options: [] };
  const notifications = [];
  const requests = [];

  const chrome = {
    contextMenus: {
      removeAll: async () => undefined,
      create: (definition) => menus.push(definition),
      onClicked: { addListener: (fn) => { listeners.menu = fn; } },
    },
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...Object.fromEntries(Object.keys(defaults).map((key) => [key, storage[key] ?? defaults[key]])) }),
        set: async (items) => { Object.assign(storage, items); },
        remove: async (key) => { for (const name of [].concat(key)) delete storage[name]; },
      },
      // Cleared when the browser exits; outlives a discarded worker.
      session: {
        get: async (defaults) => ({ ...defaults, ...session }),
        set: async (items) => { Object.assign(session, items); },
        remove: async (key) => { delete session[key]; },
      },
    },
    runtime: {
      getURL: (path) => `chrome-extension://trainer/${path}`,
      onMessage: { addListener: (fn) => { listeners.message = fn; } },
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
    },
    commands: { onCommand: { addListener: (fn) => { listeners.command = fn; } } },
    sidePanel: {
      open: async (options) => { sidePanel.open.push(options); },
      close: async (options) => { sidePanel.close.push(options); await close(options); },
      setOptions: async (options) => { sidePanel.options.push(options); },
    },
    tabs: {
      query: async () => [page],
      get: async () => page,
    },
    scripting: {
      executeScript: async () => [{ result: { selection, anchor: '' } }],
    },
    notifications: {
      create: async (_id, options) => { notifications.push(options); return 'notification'; },
      onClicked: { addListener() {} },
    },
    alarms: {
      get: async () => undefined,
      create() {},
      clear: async () => true,
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
    },
    action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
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
      const request = { url: String(url), method: (init && init.method) || 'GET', body: undefined };
      if (init && typeof init.body === 'string') {
        request.body = JSON.parse(init.body);
      }
      requests.push(request);
      const answer = respond(request);
      if (!answer) {
        throw new Error('port closed in test');
      }
      const status = answer.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        text: async () => JSON.stringify(answer.body ?? null),
      };
    },
    importScripts: (...files) => {
      for (const file of files) {
        if (file === 'shared.js') {
          vm.runInContext(sharedSource, context, { filename: 'shared.js' });
          continue;
        }
        const subSource = fs.readFileSync(path.join(extensionRoot, file), 'utf8');
        vm.runInContext(subSource, context, { filename: file });
      }
    },
  });
  // A service worker's `self` is its global.
  vm.runInContext('self = globalThis;', context, { filename: 'self.js' });
  vm.runInContext(backgroundSource, context, { filename: 'background.js' });

  const send = (message) => new Promise((resolve, reject) => {
    listeners.message(message, {}, resolve);
    setTimeout(() => reject(new Error(`no answer for ${message.type}`)), 4000);
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

  harness = { manifest, menus, listeners, storage, session, sidePanel, notifications, send, settle, page, requests };
  return harness;
}

/**
 * Two Trainer windows on the managed port range. `focus` maps a workspace id
 * to when its window was focused last; raising one above the other is what
 * focusing that VS Code window does.
 */
const WINDOW_PORTS = { alpha: 34891, beta: 34892 };

function fakeTrainerWindows(focus, { needsPairCode = [] } = {}) {
  return (request) => {
    const url = new URL(request.url);
    const port = Number(url.port);
    const workspaceId = Object.keys(WINDOW_PORTS).find((id) => WINDOW_PORTS[id] === port);
    if (!workspaceId) {
      return undefined;
    }
    if (url.pathname === '/v1/coach/health') {
      return { status: 200, body: { ok: true } };
    }
    if (url.pathname === '/v1/browser-bridge/pair' && request.body?.op === 'auto_pair_candidates') {
      return {
        status: 200,
        body: {
          workspace_id: workspaceId,
          workspace_name: `${workspaceId} project`,
          has_session: true,
          last_host_focus_at: new Date(focus[workspaceId] || 0).toISOString()
        },
      };
    }
    if (url.pathname === '/v1/browser-bridge/pair' && request.body?.op === 'auto_pair') {
      if (needsPairCode.includes(workspaceId)) {
        return { status: 403, body: { detail: { code: 'extension_not_paired' } } };
      }
      return {
        status: 200,
        body: { credential: `cred-${workspaceId}`, workspace_id: workspaceId, workspace_name: `${workspaceId} project` }
      };
    }
    if (url.pathname === '/v1/library/resources/action') {
      return { status: 200, body: { resource_id: `res-${workspaceId}`, deep_link: 'vscode://local.trainer-extension/library/x' } };
    }
    return { status: 404, body: {} };
  };
}

module.exports = { extensionRoot, loadBackground, fakeTrainerWindows, WINDOW_PORTS };
