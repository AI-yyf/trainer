'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { pathToFileURL } = require('node:url');
const { loadWebviewModuleAsync } = require('./helpers/loadWebviewModule');

const repoRoot = path.resolve(__dirname, '..', '..');

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const sseResponse = (frames) =>
  new Response(
    new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        for (const frame of frames) {
          controller.enqueue(enc.encode(frame));
        }
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

// ---------------------------------------------------------------------------
// BUG-01: Clean-checkout source gate vs built-artifact gate
// ---------------------------------------------------------------------------

test('BUG-01: browser-extension source verification passes without built sidepanel/ while artifact gate requires it', async () => {
  const {
    verifyBrowserExtensionSource,
    verifyBrowserExtensionArtifacts,
  } = await import(
    pathToFileURL(path.join(repoRoot, 'scripts', 'browser-extension-manifest.mjs')).href
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-clean-bext-'));
  try {
    const srcDir = path.join(repoRoot, 'browser-extension');
    const copyDir = path.join(tmpDir, 'browser-extension');
    fs.cpSync(srcDir, copyDir, {
      recursive: true,
      filter: (src) => path.relative(srcDir, src).split(path.sep)[0] !== 'sidepanel',
    });
    assert.equal(fs.existsSync(path.join(copyDir, 'sidepanel')), false);

    const sourceCheck = verifyBrowserExtensionSource({
      sourceDir: copyDir,
      requireBuiltArtifacts: false,
    });
    assert.equal(sourceCheck.ok, true, `source check should pass on clean checkout: ${sourceCheck.errors.join('; ')}`);

    const artifactCheck = verifyBrowserExtensionArtifacts({ sourceDir: copyDir });
    assert.equal(artifactCheck.ok, false, 'artifact check must fail when sidepanel/ is missing');
    assert.ok(
      artifactCheck.errors.some((e) => e.includes('sidepanel/sidepanel.html')),
      `expected missing sidepanel/sidepanel.html error, got: ${artifactCheck.errors.join('; ')}`,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// BUG-06: Premature SSE EOF without terminal frame must NOT fabricate stream/complete
// ---------------------------------------------------------------------------

test('BUG-06: premature SSE close without terminal frame emits stream/error when reply is not persisted, and recovers only when persisted', async () => {
  const { createChromeSidePanelTransport } = await loadWebviewModuleAsync(
    'src/lib/chromeSidePanelTransport.ts',
  );

  const makeAuthStore = () => ({
    'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
    'trainerCapture.credential': 'paired-tok',
    'trainerCapture.workspaceId': 'ws-sse',
    'trainerCapture.workspaceName': 'SSE WS',
  });

  // Case A: SSE drops after a partial chunk and persisted snapshot has NO new assistant message.
  {
    const emitted = [];
    const authStore = makeAuthStore();
    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...authStore }),
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => ({ id: 1, url: 'https://example.org', title: 'Ex', active: true }),
        sendRuntimeMessage: async () => ({ ok: true }),
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            return jsonResponse({
              session_id: 'sess-drop',
              messages: [{ id: 'u1', role: 'user', body: 'hi', timestamp: '2026-01-01T00:00:00Z' }],
            });
          }
          if (href.includes('/browser/chat/message/stream')) {
            return sseResponse(['data: {"type":"chunk","chunk":"partial reply..."}\n\n']);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: 'request/bootstrap' });
    await new Promise((r) => setTimeout(r, 40));

    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'explain monads', stream: true, includeCurrentFile: false },
    });
    for (let i = 0; i < 100 && !emitted.some((m) => m.type === 'stream/error' || m.type === 'stream/complete'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.equal(
      emitted.some((m) => m.type === 'stream/complete'),
      false,
      'must NOT fabricate stream/complete when SSE drops without persisted assistant reply',
    );
    const errEvent = emitted.find((m) => m.type === 'stream/error');
    assert.ok(errEvent, `expected stream/error, got: ${emitted.map((m) => m.type).join(', ')}`);
    assert.equal(errEvent.payload.retryable, true);
  }

  // Case B: SSE drops without `complete` frame, but persisted snapshot DOES contain the completed reply.
  {
    const emitted = [];
    const authStore = makeAuthStore();
    let bootstrapCalls = 0;
    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...authStore }),
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => ({ id: 1, url: 'https://example.org', title: 'Ex', active: true }),
        sendRuntimeMessage: async () => ({ ok: true }),
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            bootstrapCalls += 1;
            const messages =
              bootstrapCalls === 1
                ? []
                : [
                    { id: 'u1', role: 'user', body: 'explain monads', timestamp: '2026-01-01T00:00:00Z' },
                    {
                      id: 'a1',
                      role: 'assistant',
                      body: 'A monad is a monoid in the category of endofunctors.',
                      timestamp: '2026-01-01T00:00:01Z',
                    },
                  ];
            return jsonResponse({ session_id: 'sess-recovered', messages });
          }
          if (href.includes('/browser/chat/message/stream')) {
            return sseResponse(['data: {"type":"chunk","chunk":"A monad is..."}\n\n']);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: 'request/bootstrap' });
    await new Promise((r) => setTimeout(r, 40));

    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'explain monads', stream: true, includeCurrentFile: false },
    });
    for (let i = 0; i < 100 && !emitted.some((m) => m.type === 'stream/error' || m.type === 'stream/complete'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.equal(emitted.some((m) => m.type === 'stream/error'), false);
    const completeEvent = emitted.find((m) => m.type === 'stream/complete');
    assert.ok(completeEvent, `expected persisted recovery stream/complete, got: ${emitted.map((m) => m.type).join(', ')}`);
  }

  // Case C: SSE drops after another tab added an earlier assistant turn, while OUR new user
  // prompt is trailing unanswered at the end of conversation — must emit stream/error!
  {
    const emitted = [];
    const authStore = makeAuthStore();
    let bootCount = 0;
    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...authStore }),
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => ({ id: 1, url: 'https://example.org', title: 'Ex', active: true }),
        sendRuntimeMessage: async () => ({ ok: true }),
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            bootCount += 1;
            if (bootCount === 1) {
              return jsonResponse({
                session_id: 'sess-trail',
                messages: [
                  { id: 'u0', role: 'user', body: 'q0', timestamp: '2026-01-01T00:00:00Z' },
                  { id: 'a0', role: 'assistant', body: 'a0', timestamp: '2026-01-01T00:00:01Z' },
                ],
              });
            }
            return jsonResponse({
              session_id: 'sess-trail',
              messages: [
                { id: 'u0', role: 'user', body: 'q0', timestamp: '2026-01-01T00:00:00Z' },
                { id: 'a0', role: 'assistant', body: 'a0', timestamp: '2026-01-01T00:00:01Z' },
                { id: 'u1', role: 'user', body: 'other tab', timestamp: '2026-01-01T00:00:02Z' },
                { id: 'a1', role: 'assistant', body: 'other tab reply', timestamp: '2026-01-01T00:00:03Z' },
                { id: 'u2', role: 'user', body: 'MY_UNANSWERED_PROMPT', timestamp: '2026-01-01T00:00:04Z' },
              ],
            });
          }
          if (href.includes('/browser/chat/message/stream')) {
            return sseResponse(['data: {"type":"chunk","chunk":"partial"}\n\n']);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: 'request/bootstrap' });
    await new Promise((r) => setTimeout(r, 40));

    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'MY_UNANSWERED_PROMPT', stream: true, includeCurrentFile: false },
    });
    for (let i = 0; i < 100 && !emitted.some((m) => m.type === 'stream/error' || m.type === 'stream/complete'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.equal(emitted.some((m) => m.type === 'stream/complete'), false);
    assert.equal(emitted.some((m) => m.type === 'stream/error'), true);
  }

  // Case D: Send occurs before initial bootstrap completes (latestBootstrap === null) and SSE drops
  // with unanswered prompt — must NOT hang stuck at stream/start and must emit stream/error!
  {
    const emitted = [];
    const authStore = makeAuthStore();
    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...authStore }),
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => ({ id: 1, url: 'https://example.org', title: 'Ex', active: true }),
        sendRuntimeMessage: async () => ({ ok: true }),
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            return jsonResponse({
              session_id: 'sess-preboot',
              messages: [
                { id: 'u-old', role: 'user', body: 'old', timestamp: '2026-01-01T00:00:00Z' },
                { id: 'a-old', role: 'assistant', body: 'old reply', timestamp: '2026-01-01T00:00:01Z' },
                { id: 'u-new', role: 'user', body: 'PREBOOT_UNANSWERED', timestamp: '2026-01-01T00:00:02Z' },
              ],
            });
          }
          if (href.includes('/browser/chat/message/stream')) {
            return sseResponse(['data: {"type":"chunk","chunk":"partial"}\n\n']);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'PREBOOT_UNANSWERED', stream: true, includeCurrentFile: false },
    });
    for (let i = 0; i < 100 && !emitted.some((m) => m.type === 'stream/error' || m.type === 'stream/complete'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }

    assert.equal(emitted.some((m) => m.type === 'stream/complete'), false);
    assert.equal(emitted.some((m) => m.type === 'stream/error'), true);
  }
});

// ---------------------------------------------------------------------------
// BUG-14: Stale completion snapshot across await readPassiveActiveTab()
// ---------------------------------------------------------------------------

test('BUG-14: completion inline snapshot guarded across await readPassiveActiveTab against session switch and cancellation', async () => {
  const { createChromeSidePanelTransport } = await loadWebviewModuleAsync(
    'src/lib/chromeSidePanelTransport.ts',
  );

  // Subcase A: session switch while completion inline snapshot awaits queryActiveTab()
  {
    const emitted = [];
    const authStore = {
      'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
      'trainerCapture.credential': 'paired-tok',
      'trainerCapture.workspaceId': 'ws-race',
      'trainerCapture.workspaceName': 'Race WS',
    };
    let holdTabRead = false;
    let releaseTabRead = null;
    let tabReadPaused = null;
    const tabReadEntered = new Promise((resolve) => { tabReadPaused = resolve; });

    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...authStore }),
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => {
          if (holdTabRead) {
            holdTabRead = false;
            tabReadPaused();
            await new Promise((resolve) => { releaseTabRead = resolve; });
          }
          return { id: 1, url: 'https://example.org', title: 'Ex', active: true };
        },
        sendRuntimeMessage: async () => ({ ok: true }),
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            const parsedUrl = new URL(href);
            const sid = parsedUrl.searchParams.get('session_id') || 'sess-1';
            return jsonResponse({
              session_id: sid,
              messages: [{ id: `m-${sid}`, role: 'assistant', body: `State for ${sid}`, timestamp: '2026-01-01T00:00:00Z' }],
            });
          }
          if (href.includes('/browser/chat/message/stream')) {
            holdTabRead = true;
            const completeFrame = JSON.stringify({
              type: 'complete',
              response: {
                snapshot: {
                  session_id: 'sess-1',
                  messages: [{ id: 'stale-1', role: 'assistant', body: 'STALE_SESS1_REPLY', timestamp: '2026-01-01T00:00:02Z' }],
                },
              },
            });
            return sseResponse([`data: ${completeFrame}\n\n`]);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: 'request/bootstrap' });
    await new Promise((r) => setTimeout(r, 40));

    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'slow complete', stream: true, includeCurrentFile: false },
    });
    await tabReadEntered;

    // Switch session to sess-2 BEFORE readPassiveActiveTab() resolves for sess-1's completion.
    transport.postMessage({
      type: 'command/execute',
      payload: { commandId: 'trainer.session.select', payload: { sessionId: 'sess-2' } },
    });
    await new Promise((r) => setTimeout(r, 50));

    releaseTabRead();
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(
      emitted.some((m) => m.type === 'state/patch' && JSON.stringify(m.payload).includes('STALE_SESS1_REPLY')),
      false,
      'stale completion inlineSnapshot must NOT overwrite newer session via state/patch',
    );
    assert.equal(
      emitted.some((m) => m.type === 'stream/complete'),
      false,
      'stale stream must NOT emit stream/complete after session switch',
    );
    const latestBoot = [...emitted].reverse().find((m) => m.type === 'bootstrap');
    assert.ok(
      latestBoot && JSON.stringify(latestBoot.payload).includes('State for sess-2'),
      'switched session sess-2 bootstrap must remain intact',
    );
  }

  // Subcase A2: project pin/switch while completion inline snapshot awaits queryActiveTab()
  {
    const emitted = [];
    const authStore = {
      'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
      'trainerCapture.credential': 'paired-tok',
      'trainerCapture.workspaceId': 'ws-alpha',
      'trainerCapture.workspaceName': 'Alpha WS',
    };
    let holdTabRead = false;
    let releaseTabRead = null;
    let tabReadPaused = null;
    const tabReadEntered = new Promise((resolve) => { tabReadPaused = resolve; });

    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...authStore }),
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => {
          if (holdTabRead) {
            holdTabRead = false;
            tabReadPaused();
            await new Promise((resolve) => { releaseTabRead = resolve; });
          }
          return { id: 1, url: 'https://example.org', title: 'Ex', active: true };
        },
        sendRuntimeMessage: async (msg) => {
          if (msg.type === 'trainer:pin-project') {
            authStore['trainerCapture.workspaceId'] = 'ws-beta';
            authStore['trainerCapture.workspaceName'] = 'Beta WS';
          }
          return { ok: true, projects: [] };
        },
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            return jsonResponse({
              session_id: authStore['trainerCapture.workspaceId'] === 'ws-beta' ? 'sess-beta' : 'sess-alpha',
              messages: [],
            });
          }
          if (href.includes('/browser/chat/message/stream')) {
            holdTabRead = true;
            const completeFrame = JSON.stringify({
              type: 'complete',
              response: {
                snapshot: {
                  session_id: 'sess-alpha',
                  messages: [{ id: 'stale-alpha', role: 'assistant', body: 'STALE_ALPHA_PROJECT_REPLY', timestamp: '2026-01-01T00:00:02Z' }],
                },
              },
            });
            return sseResponse([`data: ${completeFrame}\n\n`]);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: 'request/bootstrap' });
    await new Promise((r) => setTimeout(r, 40));

    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'alpha turn', stream: true, includeCurrentFile: false },
    });
    await tabReadEntered;

    transport.postMessage({
      type: 'ui/pinSidePanelProject',
      payload: { workspaceId: 'ws-beta' },
    });
    await new Promise((r) => setTimeout(r, 50));

    releaseTabRead();
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(
      emitted.some((m) => m.type === 'state/patch' && JSON.stringify(m.payload).includes('STALE_ALPHA_PROJECT_REPLY')),
      false,
      'stale completion inlineSnapshot must NOT overwrite newer pinned project via state/patch',
    );
    assert.equal(
      emitted.some((m) => m.type === 'stream/complete'),
      false,
      'stale stream must NOT emit stream/complete after project switch',
    );
  }

  // Subcase B: cancellation while completion inline snapshot awaits queryActiveTab()
  {
    const emitted = [];
    const authStore = {
      'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
      'trainerCapture.credential': 'paired-tok',
      'trainerCapture.workspaceId': 'ws-cancel-race',
      'trainerCapture.workspaceName': 'Cancel WS',
    };
    let holdTabRead = false;
    let releaseTabRead = null;
    let tabReadPaused = null;
    const tabReadEntered = new Promise((resolve) => { tabReadPaused = resolve; });

    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...authStore }),
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => {
          if (holdTabRead) {
            holdTabRead = false;
            tabReadPaused();
            await new Promise((resolve) => { releaseTabRead = resolve; });
          }
          return { id: 1, url: 'https://example.org', title: 'Ex', active: true };
        },
        sendRuntimeMessage: async () => ({ ok: true }),
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            return jsonResponse({ session_id: 'sess-c', messages: [] });
          }
          if (href.includes('/browser/chat/message/stream')) {
            holdTabRead = true;
            const completeFrame = JSON.stringify({
              type: 'complete',
              response: {
                snapshot: {
                  session_id: 'sess-c',
                  messages: [{ id: 'stale-c', role: 'assistant', body: 'CANCELLED_REPLY', timestamp: '2026-01-01T00:00:02Z' }],
                },
              },
            });
            return sseResponse([`data: ${completeFrame}\n\n`]);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: 'request/bootstrap' });
    await new Promise((r) => setTimeout(r, 40));

    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'will cancel', stream: true, includeCurrentFile: false },
    });
    await tabReadEntered;

    transport.postMessage({ type: 'session/cancelStreamMessage', payload: {} });
    await new Promise((r) => setTimeout(r, 20));
    releaseTabRead();
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(emitted.some((m) => m.type === 'stream/cancelled'), true);
    assert.equal(
      emitted.some((m) => m.type === 'state/patch' && JSON.stringify(m.payload).includes('CANCELLED_REPLY')),
      false,
      'cancelled stream must NOT emit state/patch after cancel',
    );
    assert.equal(
      emitted.some((m) => m.type === 'stream/complete'),
      false,
      'cancelled stream must NOT emit stream/complete after cancel',
    );
  }

  // Subcase C: tight race where readPassiveActiveTab() resolves BEFORE loadPairedAuth() finishes
  // during trainer.session.select — epoch must increment synchronously so stale snapshot never leaks.
  {
    const emitted = [];
    const authStore = {
      'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
      'trainerCapture.credential': 'paired-tok',
      'trainerCapture.workspaceId': 'ws-tight-race',
      'trainerCapture.workspaceName': 'Tight Race WS',
    };
    let holdTabRead = false;
    let releaseTabRead = null;
    let tabReadPaused = null;
    const tabReadEntered = new Promise((resolve) => { tabReadPaused = resolve; });
    let slowStorage = false;

    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => {
          if (slowStorage) await new Promise((r) => setTimeout(r, 40));
          return { ...defaults, ...authStore };
        },
        storageSet: async (items) => { Object.assign(authStore, items); },
        queryActiveTab: async () => {
          if (holdTabRead) {
            holdTabRead = false;
            tabReadPaused();
            await new Promise((resolve) => { releaseTabRead = resolve; });
          }
          return { id: 1, url: 'https://example.org', title: 'Ex', active: true };
        },
        sendRuntimeMessage: async () => ({ ok: true }),
        fetchFn: async (url) => {
          const href = String(url);
          if (href.includes('/browser/chat/bootstrap')) {
            const sid = new URL(href).searchParams.get('session_id') || 'sess-1';
            return jsonResponse({
              session_id: sid,
              messages: [{ id: `m-${sid}`, role: 'assistant', body: `State for ${sid}`, timestamp: '2026-01-01T00:00:00Z' }],
            });
          }
          if (href.includes('/browser/chat/message/stream')) {
            holdTabRead = true;
            const completeFrame = JSON.stringify({
              type: 'complete',
              response: {
                snapshot: {
                  session_id: 'sess-1',
                  messages: [{ id: 'tight-stale', role: 'assistant', body: 'TIGHT_RACE_STALE_LEAK', timestamp: '2026-01-01T00:00:02Z' }],
                },
              },
            });
            return sseResponse([`data: ${completeFrame}\n\n`]);
          }
          return jsonResponse({});
        },
      },
    });
    transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: 'request/bootstrap' });
    await new Promise((r) => setTimeout(r, 40));

    transport.postMessage({
      type: 'session/sendStreamMessage',
      payload: { text: 'tight race', stream: true, includeCurrentFile: false },
    });
    await tabReadEntered;

    slowStorage = true;
    transport.postMessage({
      type: 'command/execute',
      payload: { commandId: 'trainer.session.select', payload: { sessionId: 'sess-2' } },
    });
    // Resolve immediately BEFORE slow storageGet finishes inside loadBootstrapSnapshot!
    releaseTabRead();
    await new Promise((r) => setTimeout(r, 120));

    assert.equal(
      emitted.some((m) => m.type === 'state/patch' && JSON.stringify(m.payload).includes('TIGHT_RACE_STALE_LEAK')),
      false,
      'stale completion must NOT leak even when tab read resolves before loadPairedAuth completes',
    );
    assert.equal(emitted.some((m) => m.type === 'stream/complete'), false);
  }
});

// ---------------------------------------------------------------------------
// BUG-15: verificationSessions environment() rejection after disposeAll()
// ---------------------------------------------------------------------------

test('BUG-15: verificationSessions handles environment() rejection after disposeAll() gracefully without throwing', async () => {
  const { createVerificationSessionManager } = require(
    path.join(repoRoot, 'remote-extension', 'dist', 'remote-extension', 'src', 'verificationSessions.js'),
  );

  let rejectEnv;
  let spawnCount = 0;
  const mgr = createVerificationSessionManager({
    environment: () => new Promise((_resolve, reject) => { rejectEnv = reject; }),
    spawnVerification: () => {
      spawnCount += 1;
      throw new Error('must never spawn after disposeAll');
    },
    generateSessionId: () => 'vrf-dispose-reject-1',
  });

  const pending = mgr.startSession({ executable: 'pytest', args: ['-q'] });
  mgr.disposeAll();
  rejectEnv(new Error('ssh environment probe failed'));

  const status = await pending;
  assert.equal(status.session_id, 'vrf-dispose-reject-1');
  assert.equal(status.state, 'connection_lost');
  assert.equal(status.error, 'companion connection lost');
  assert.equal(spawnCount, 0);

  // Repeated environment() failures remain bounded by maxSessions via evictOverflow().
  let seq = 0;
  const boundedMgr = createVerificationSessionManager({
    maxSessions: 2,
    environment: async () => { throw new Error('probe down'); },
    spawnVerification: () => { throw new Error('unreachable'); },
    generateSessionId: () => `vrf-fail-${++seq}`,
  });
  await boundedMgr.startSession({ executable: 'pytest', args: ['a'] });
  await boundedMgr.startSession({ executable: 'pytest', args: ['b'] });
  const third = await boundedMgr.startSession({ executable: 'pytest', args: ['c'] });
  assert.equal(third.state, 'spawn_failed');
  assert.throws(() => boundedMgr.status('vrf-fail-1'), /Unknown verification session/);
});
