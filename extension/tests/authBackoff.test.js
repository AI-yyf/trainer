'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const authBackoff = loadWebviewModule('../../../browser-extension/src/background/authBackoff.ts');

test('authBackoff enforces 30s..10m exponential steps, single re-pair per step, and resets cleanly', () => {
  authBackoff.resetAuthBackoffForTests();
  const baseUrl = 'http://127.0.0.1:8765';
  const cred = 'stale-cred-1';

  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 1000), false);
  authBackoff.recordAuthRejected(baseUrl, cred, 1000);
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 10_000), true);
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 31_000), false);

  // At most one re-pair trigger per step.
  assert.equal(authBackoff.shouldTriggerRePairForDeadCredential(baseUrl, cred, 1000), true);
  assert.equal(authBackoff.shouldTriggerRePairForDeadCredential(baseUrl, cred, 10_000), false);

  // Next rejection escalates to 60s.
  authBackoff.recordAuthRejected(baseUrl, cred, 40_000);
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 99_999), true);
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 100_000), false);

  // browser-home.json hash change clears dead credential state.
  authBackoff.syncBrowserHomeHash('hash-v1');
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 50_000), true);
  assert.equal(authBackoff.syncBrowserHomeHash('hash-v2'), true);
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 50_000), false);

  // recordAuthSucceeded clears backoff immediately.
  authBackoff.recordAuthRejected(baseUrl, cred, 200_000);
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 210_000), true);
  authBackoff.recordAuthSucceeded(baseUrl, cred);
  assert.equal(authBackoff.shouldSkipDeadCredential(baseUrl, cred, 210_000), false);
});

test('built browser-extension/background.js loads cleanly and exposes flushQueue', async () => {
  const sharedPath = path.resolve(__dirname, '..', '..', 'browser-extension', 'shared.js');
  const bundlePath = path.resolve(__dirname, '..', '..', 'browser-extension', 'background.js');
  const sharedCode = fs.readFileSync(sharedPath, 'utf8');
  const code = fs.readFileSync(bundlePath, 'utf8');
  assert.ok(code.includes('AUTH_BACKOFF_STEPS_MS') || code.includes('3e4') || code.includes('30000'));
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    URL,
    TextDecoder,
    AbortController,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Map,
    Set,
    Promise,
    importScripts: () => {},
    fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
    chrome: {
      runtime: {
        getManifest: () => ({ version: '1.6.7' }),
        getURL: (p) => `chrome-extension://test/${p}`,
        onConnect: { addListener() {} },
        onMessage: { addListener() {} },
        onInstalled: { addListener() {} },
        onStartup: { addListener() {} },
      },
      alarms: { get: async () => undefined, create() {}, clear: async () => true, onAlarm: { addListener() {} } },
      storage: { local: { get: async (d) => d || {}, set: async () => {} }, session: { get: async (d) => d || {}, set: async () => {} } },
      sidePanel: { setPanelBehavior: async () => {} },
      windows: { WINDOW_ID_NONE: -1, onFocusChanged: { addListener() {} } },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(sharedCode, sandbox);
  vm.runInContext(code, sandbox);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(typeof sandbox.flushQueue, 'function');
});
