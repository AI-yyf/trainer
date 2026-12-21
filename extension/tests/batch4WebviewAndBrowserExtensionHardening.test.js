'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

const { loadWebviewModule, loadWebviewModuleAsync, withFakeWindow } = require('./helpers/loadWebviewModule');
const { loadBackground, fakeTrainerWindows, WINDOW_PORTS } = require('./helpers/browserWorkerHarness');

const repoRoot = path.resolve(__dirname, '../..');
const TrainerCapture = require(path.join(repoRoot, 'browser-extension', 'shared.js'));

const loadTransportModule = () => loadWebviewModuleAsync('src/lib/chromeSidePanelTransport.ts');

const AUTH_BASE = {
  'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
  'trainerCapture.credential': 'stale-token-1',
  'trainerCapture.workspaceId': 'ws-alpha',
  'trainerCapture.workspaceName': 'Alpha Project',
};

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

// ===========================================================================
// Bug 1 [P0]: Infinite 401 recursion loop on stale credential
// ===========================================================================

test('Bug 1: Side Panel 401 forces forceRePair and stops immediately if credential does not rotate', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const storage = { ...AUTH_BASE };
  const runtimeMessages = [];
  let bootstrapFetches = 0;

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => null,
      sendRuntimeMessage: async (msg) => {
        runtimeMessages.push(msg);
        if (msg.type === 'trainer:auto-pair') {
          // Simulate a worker that erroneously leaves the same stale credential in storage.
          return { ok: true, needsPairing: false };
        }
        if (msg.type === 'trainer:state') return { workspaceName: 'Alpha Project' };
        return { ok: true };
      },
      fetchFn: async (url) => {
        if (String(url).includes('/v1/coach/snapshot')) {
          bootstrapFetches += 1;
          return jsonResponse({ detail: 'unauthorized' }, 401);
        }
        return jsonResponse({}, 200);
      },
    },
  });

  const messages = [];
  const unsub = transport.subscribe((msg) => messages.push(msg));
  try {
    transport.postMessage({ type: 'request/bootstrap' });
    for (let i = 0; i < 60 && !messages.some((m) => m.type === 'bootstrap'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(bootstrapFetches, 1, 'must not recurse when auto-pair does not rotate credential');
    const autoPairCall = runtimeMessages.find((m) => m.type === 'trainer:auto-pair');
    assert.ok(autoPairCall, 'expected trainer:auto-pair call');
    assert.equal(autoPairCall.forceRePair, true, 'must pass forceRePair: true on 401');
    const statusMsg = messages.filter((m) => m.type === 'ui/sidePanelProjects').at(-1);
    assert.equal(statusMsg.payload.connection, 'needs-pairing');
  } finally {
    unsub();
  }
});

test('Bug 1: Side Panel 401 retries at most once even if rotated credential also returns 401', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const storage = { ...AUTH_BASE };
  let bootstrapFetches = 0;
  let pairAttempts = 0;

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => null,
      sendRuntimeMessage: async (msg) => {
        if (msg.type === 'trainer:auto-pair') {
          pairAttempts += 1;
          storage['trainerCapture.credential'] = `rotated-token-${pairAttempts}`;
          return { ok: true, needsPairing: false };
        }
        if (msg.type === 'trainer:state') return { workspaceName: 'Alpha Project' };
        return { ok: true };
      },
      fetchFn: async (url) => {
        if (String(url).includes('/v1/coach/snapshot')) {
          bootstrapFetches += 1;
          return jsonResponse({ detail: 'still unauthorized' }, 401);
        }
        return jsonResponse({}, 200);
      },
    },
  });

  const messages = [];
  const unsub = transport.subscribe((msg) => messages.push(msg));
  try {
    transport.postMessage({ type: 'request/bootstrap' });
    for (let i = 0; i < 60 && !messages.some((m) => m.type === 'bootstrap'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(pairAttempts, 1, 'must call trainer:auto-pair at most once per bootstrap');
    assert.equal(bootstrapFetches, 2, 'must attempt initial bootstrap + at most one retry');
    const bootstrapMsg = messages.find((m) => m.type === 'bootstrap');
    assert.equal(bootstrapMsg.payload.connection.state, 'offline');
  } finally {
    unsub();
  }
});

test('Bug 1: Side Panel 401 succeeds cleanly when forceRePair mints a fresh credential', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const storage = { ...AUTH_BASE };
  const authHeaders = [];

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => null,
      sendRuntimeMessage: async (msg) => {
        if (msg.type === 'trainer:auto-pair' && msg.forceRePair === true) {
          storage['trainerCapture.credential'] = 'fresh-token-2';
          return { ok: true, needsPairing: false };
        }
        if (msg.type === 'trainer:state') return { workspaceName: 'Alpha Project' };
        return { ok: true };
      },
      fetchFn: async (url, init) => {
        if (String(url).includes('/v1/coach/snapshot')) {
          const auth = init?.headers?.Authorization;
          authHeaders.push(auth);
          if (auth === 'Bearer stale-token-1') {
            return jsonResponse({ detail: 'revoked' }, 401);
          }
          return jsonResponse({
            session_id: 'sess-ok',
            workspace_id: 'ws-alpha',
            messages: [],
          });
        }
        return jsonResponse({}, 200);
      },
    },
  });

  const messages = [];
  const unsub = transport.subscribe((msg) => messages.push(msg));
  try {
    transport.postMessage({ type: 'request/bootstrap' });
    for (let i = 0; i < 60 && !messages.some((m) => m.type === 'bootstrap'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.deepEqual(authHeaders, ['Bearer stale-token-1', 'Bearer fresh-token-2']);
    const bootstrapMsg = messages.find((m) => m.type === 'bootstrap');
    assert.equal(bootstrapMsg.payload.connection.state, 'connected');
  } finally {
    unsub();
  }
});

test('Bug 1: background.js trainer:auto-pair with forceRePair rotates stale credential even when pinned', async () => {
  let mintCounter = 0;
  const focus = { alpha: Date.now() };
  const baseResponder = fakeTrainerWindows(focus);
  const app = loadBackground({
    storage: {
      'trainerCapture.baseUrl': `http://127.0.0.1:${WINDOW_PORTS.alpha}`,
      'trainerCapture.credential': 'stale-cred',
      'trainerCapture.workspaceId': 'alpha',
      'trainerCapture.pinnedWorkspaceId': 'alpha',
    },
    respond: (req) => {
      if (new URL(req.url).pathname === '/v1/browser-bridge/pair' && req.body?.op === 'auto_pair') {
        mintCounter += 1;
        return {
          status: 200,
          body: {
            credential: `rotated-cred-${mintCounter}`,
            workspace_id: 'alpha',
            workspace_name: 'alpha project',
          },
        };
      }
      return baseResponder(req);
    },
  });
  await app.settle();

  // Normal auto-pair keeps the pinned credential (no churn).
  const keep = await app.send({ type: 'trainer:auto-pair' });
  assert.equal(keep.ok, true);
  assert.equal(app.storage['trainerCapture.credential'], 'stale-cred');
  assert.equal(mintCounter, 0);

  // forceRePair clears the stale credential and mints a fresh one.
  const rotated = await app.send({ type: 'trainer:auto-pair', forceRePair: true });
  assert.equal(rotated.ok, true);
  assert.equal(mintCounter, 1);
  assert.equal(app.storage['trainerCapture.credential'], 'rotated-cred-1');
});

test('Bug 1: background.js forceRePair reports needsPairing instead of returning stale token on 403', async () => {
  const focus = { alpha: Date.now() };
  const app = loadBackground({
    storage: {
      'trainerCapture.baseUrl': `http://127.0.0.1:${WINDOW_PORTS.alpha}`,
      'trainerCapture.credential': 'stale-cred',
      'trainerCapture.workspaceId': 'alpha',
      'trainerCapture.pinnedWorkspaceId': 'alpha',
    },
    respond: fakeTrainerWindows(focus, { needsPairCode: ['alpha', 'beta'] }),
  });
  await app.settle();

  const result = await app.send({ type: 'trainer:auto-pair', forceRePair: true });
  assert.equal(result.ok, false);
  assert.equal(result.needsPairing, true);
  assert.equal(app.storage['trainerCapture.credential'], undefined);
});

// ===========================================================================
// Bug 2 [P1]: DOCX pre-sanitization staging XSS & vscode-preview.html CSP
// ===========================================================================

test('Bug 2: DOCX inert staging isolates ownerDocument and neutralizes malicious w:sym, altChunk, VML, and remote URLs', async () => {
  const { document: hostDoc } = parseHTML('<!doctype html><html><body></body></html>');
  const mod = await loadWebviewModuleAsync('src/components/preview/DocxPreviewContent.tsx');

  // Fails closed when inert HTMLDocument API is unavailable (allowing pure-JS mammoth fallback).
  assert.throws(() => mod.createInertDocxStagingContainer({ implementation: undefined }), /Inert HTMLDocument/);

  // With browser DOMImplementation.createHTMLDocument, staging lives in a distinct inert HTMLDocument.
  const hostWithImpl = Object.assign(hostDoc, {
    implementation: {
      createHTMLDocument: (title) => {
        const { document: inert } = parseHTML(`<!doctype html><html><head><title>${title || ''}</title></head><body></body></html>`);
        Object.defineProperty(inert, 'defaultView', { value: null, configurable: true });
        return inert;
      },
    },
  });
  const staging = mod.createInertDocxStagingContainer(hostWithImpl);
  assert.notEqual(staging.ownerDocument, hostDoc, 'staging must live in a separate inert HTMLDocument');
  assert.equal(staging.ownerDocument.defaultView ?? null, null, 'inert document must have no browsing context');

  const fakeParsedDoc = {
    loadDocumentImage: async (id) =>
      id === 'embedded' ? 'data:image/png;base64,iVBORw0KGgo=' : 'https://attacker.example/track.png',
    loadNumberingImage: async () => 'https://attacker.example/bullet.png',
    loadFont: async () => 'https://attacker.example/font.woff2',
    documentPart: {
      body: {
        children: [
          { type: 'symbol', char: '"><img src="https://attacker.example/x" onerror="window.__xss=1">', font: 'Symbol' },
          { type: 'symbol', char: ' 00B0 ', font: 'Symbol' },
          { type: 'altChunk', id: 'rIdAlt' },
          {
            type: 'vmlElement',
            tagName: 'image',
            attrs: { onload: 'alert(1)', href: 'https://attacker.example/vml.png', style: 'background:url(https://attacker.example/bg)', width: '100' },
            cssStyleText: 'background:url(https://attacker.example/css)',
            children: [],
          },
        ],
      },
    },
  };

  mod.sanitizeParsedDocxDocument(fakeParsedDoc);

  const [maliciousSym, validSym, altChunk, vml] = fakeParsedDoc.documentPart.body.children;
  assert.equal(maliciousSym.type, 'text', 'malicious non-hex w:sym must be neutralized before renderSymbol');
  assert.equal(maliciousSym.text, '');
  assert.equal('char' in maliciousSym, false);

  assert.equal(validSym.type, 'symbol', 'valid hex w:sym codepoint should be preserved');
  assert.equal(validSym.char, '00B0');

  assert.equal(altChunk.type, 'text', 'altChunk iframe source must be neutralized');
  assert.equal(altChunk.text, '');

  assert.equal('onload' in vml.attrs, false);
  assert.equal('href' in vml.attrs, false);
  assert.equal('style' in vml.attrs, false);
  assert.equal(vml.attrs.width, '100');
  assert.equal(vml.cssStyleText, '');

  assert.equal(await fakeParsedDoc.loadDocumentImage('embedded'), 'data:image/png;base64,iVBORw0KGgo=');
  assert.equal(await fakeParsedDoc.loadDocumentImage('remote'), '', 'remote image URLs must be suppressed prior to DOM creation');
  assert.equal(await fakeParsedDoc.loadNumberingImage('remote'), '');
  assert.equal(await fakeParsedDoc.loadFont('remote'), '');
});

test('Bug 2: vscode-preview.html enforces restrictive Content-Security-Policy', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'extension/webview/vscode-preview.html'), 'utf8');
  const cspMatch = html.match(/http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/i);
  assert.ok(cspMatch, 'vscode-preview.html must contain a Content-Security-Policy meta tag');
  const csp = cspMatch[1];
  assert.match(csp, /\bdefault-src\s+'none'/i);
  assert.match(csp, /\bscript-src\s+'self'\s*;/i, 'script-src must disallow unsafe-inline and unsafe-eval');
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/i);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-eval/i);
  assert.match(csp, /\bobject-src\s+'none'/i);
  assert.match(csp, /\bbase-uri\s+'none'/i);
  assert.match(csp, /\bform-action\s+'none'/i);
});

// ===========================================================================
// Bug 3 [P1]: Missing x-trainer-token on Standalone / Browser Preview fetches
// ===========================================================================

test('Bug 3: withPreviewSidecarTokenHeaders, cancelBrowserPreviewStream, and runBrowserPreviewChatExport attach x-trainer-token', async () => {
  const adapterMod = loadWebviewModule('src/lib/browserPreviewAdapter.ts', { cache: false });
  const shareMod = loadWebviewModule('src/lib/shareUtils.ts', { cache: false });
  const sidecarMod = loadWebviewModule('preview/browserSidecar.ts', { cache: false });

  await withFakeWindow(async (win) => {
    win.__TRAINER_SIDECAR_TOKEN__ = 'tok-live-secret-123';
    win.sessionStorage = {
      getItem: () => null,
      setItem: () => undefined,
    };

    // 1. Pure helper attaches token without importing browserSidecar.ts.
    const decorated = adapterMod.withPreviewSidecarTokenHeaders({ 'Content-Type': 'application/json' });
    assert.equal(decorated['x-trainer-token'], 'tok-live-secret-123');
    assert.equal(decorated['Content-Type'], 'application/json');

    // Explicit header is preserved.
    const explicit = adapterMod.withPreviewSidecarTokenHeaders({ 'X-Trainer-Token': 'override' });
    assert.equal(explicit['X-Trainer-Token'], 'override');
    assert.equal('x-trainer-token' in explicit, false);

    // 2. cancelBrowserPreviewStream sends x-trainer-token on /stream/cancel.
    const capturedFetches = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      capturedFetches.push({ url: String(url), init });
      return new Response(new Blob(['%PDF-1.4'], { type: 'application/pdf' }), { status: 200 });
    };
    try {
      const controller = new AbortController();
      sidecarMod.registerBrowserPreviewStream('msg-1', controller, {
        sidecarBaseUrl: 'http://127.0.0.1:8765',
        streamId: 'stream-1',
      });
      assert.equal(sidecarMod.cancelBrowserPreviewStream('msg-1'), true);
      const cancelCall = capturedFetches.find((entry) => entry.url.endsWith('/v1/coach/stream/control'));
      assert.ok(cancelCall, 'expected /v1/coach/stream/control fetch');
      assert.equal(cancelCall.init.headers['x-trainer-token'], 'tok-live-secret-123');

      // 3. runBrowserPreviewChatExport sends x-trainer-token on /v1/library/export/render.
      const outcome = await shareMod.runBrowserPreviewChatExport({
        format: 'pdf',
        title: 'Notes',
        markdown: '# Notes',
        fileName: 'notes.pdf',
        language: 'en-US',
        fixtureMode: false,
        ensureSidecarBaseUrl: async () => 'http://127.0.0.1:8765',
      });
      assert.equal(outcome.tone, 'success');
      const exportCall = capturedFetches.find((entry) => entry.url.endsWith('/v1/library/export/render'));
      assert.ok(exportCall, 'expected /v1/library/export/render fetch');
      assert.equal(exportCall.init.headers['x-trainer-token'], 'tok-live-secret-123');
    } finally {
      globalThis.fetch = origFetch;
      sidecarMod.releaseBrowserPreviewStream('msg-1');
    }
  });
});

test('Bug 3: standalone/preview sidecar fetch call sites all wire token headers without leaking browserSidecar into adapter', () => {
  const adapterSrc = fs.readFileSync(path.join(repoRoot, 'extension/webview/src/lib/browserPreviewAdapter.ts'), 'utf8');
  assert.doesNotMatch(adapterSrc, /browserSidecar|browserPreviewHarness/);

  const librarySrc = fs.readFileSync(path.join(repoRoot, 'extension/webview/src/app/useLibraryResourceController.ts'), 'utf8');
  const libraryFetchIndices = [...librarySrc.matchAll(/await fetch\(/g)].map((m) => m.index);
  assert.equal(libraryFetchIndices.length, 5, 'expected 5 live sidecar fetches in useLibraryResourceController.ts');
  for (const idx of libraryFetchIndices) {
    const snippet = librarySrc.slice(idx, idx + 420);
    assert.match(snippet, /withPreviewSidecarTokenHeaders/, `missing token headers near offset ${idx}: ${snippet}`);
  }

  const turnSrc = fs.readFileSync(path.join(repoRoot, 'extension/webview/src/app/useWorkbenchTurnSubmissionController.ts'), 'utf8');
  const turnFetchIndices = [...turnSrc.matchAll(/await fetch\(/g)].map((m) => m.index);
  assert.equal(turnFetchIndices.length, 2, 'expected 2 live sidecar fetches in useWorkbenchTurnSubmissionController.ts');
  for (const idx of turnFetchIndices) {
    const snippet = turnSrc.slice(idx, idx + 420);
    assert.match(snippet, /withPreviewSidecarTokenHeaders/, `missing token headers near offset ${idx}: ${snippet}`);
  }

  const harnessSrc = fs.readFileSync(path.join(repoRoot, 'extension/webview/preview/browserPreviewHarness.ts'), 'utf8');
  assert.doesNotMatch(
    harnessSrc,
    /const requestHeaders = \{\s*"content-type":\s*"application\/json"\s*\};/,
    'browserPreviewHarness requestHeaders must decorate with browserPreviewSidecarHeaders',
  );
});

// ===========================================================================
// Bug 4 [P1]: Duplicate Chrome listeners & SSE stream killed by transient unsubscribe
// ===========================================================================

test('Bug 4: Chrome Side Panel shares Chrome listeners across subscribers and keeps live SSE alive on transient unsubscribe', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();

  const counts = {
    tabsActivatedAdd: 0,
    tabsActivatedRemove: 0,
    tabsUpdatedAdd: 0,
    tabsUpdatedRemove: 0,
    storageAdd: 0,
    storageRemove: 0,
    runtimeAdd: 0,
    runtimeRemove: 0,
  };
  let sseSignal;
  let sseAborted = false;

  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    tabs: {
      query: async () => [],
      onActivated: {
        addListener: () => { counts.tabsActivatedAdd += 1; },
        removeListener: () => { counts.tabsActivatedRemove += 1; },
      },
      onUpdated: {
        addListener: () => { counts.tabsUpdatedAdd += 1; },
        removeListener: () => { counts.tabsUpdatedRemove += 1; },
      },
    },
    storage: {
      onChanged: {
        addListener: () => { counts.storageAdd += 1; },
        removeListener: () => { counts.storageRemove += 1; },
      },
    },
    runtime: {
      onMessage: {
        addListener: () => { counts.runtimeAdd += 1; },
        removeListener: () => { counts.runtimeRemove += 1; },
      },
    },
  };

  try {
    const storage = { ...AUTH_BASE, 'trainerCapture.credential': 'tok-live' };
    const transport = createChromeSidePanelTransport({
      enableEventStream: true,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...storage }),
        storageSet: async (items) => { Object.assign(storage, items); },
        queryActiveTab: async () => null,
        sendRuntimeMessage: async () => ({ workspaceName: 'Alpha Project' }),
        fetchFn: async (url, init) => {
          if (String(url).includes('/v1/browser-bridge/events/stream')) {
            sseSignal = init?.signal;
            sseSignal?.addEventListener('abort', () => { sseAborted = true; });
            return new Response(
              new ReadableStream({
                start() {
                  // Keep stream open until aborted.
                },
              }),
              { status: 200, headers: { 'content-type': 'text/event-stream' } },
            );
          }
          if (String(url).includes('/v1/coach/snapshot')) {
            return jsonResponse({ session_id: 'sess-1', workspace_id: 'ws-alpha', messages: [] });
          }
          return jsonResponse({}, 200);
        },
      },
    });

    const mainMessages = [];
    const unsubMain = transport.subscribe((m) => mainMessages.push(m));
    transport.postMessage({ type: 'request/bootstrap' });
    for (let i = 0; i < 60 && !sseSignal; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(sseSignal, 'SSE stream should have connected');
    assert.equal(counts.tabsActivatedAdd, 1);
    assert.equal(counts.storageAdd, 1);
    assert.equal(counts.runtimeAdd, 1);

    // Mount two transient subscribers (e.g., Settings drawer / local usage request).
    const unsubTemp1 = transport.subscribe(() => {});
    const unsubTemp2 = transport.subscribe(() => {});
    assert.equal(counts.tabsActivatedAdd, 1, 'must NOT add duplicate Chrome tab listeners');
    assert.equal(counts.tabsUpdatedAdd, 1);
    assert.equal(counts.storageAdd, 1, 'must NOT add duplicate Chrome storage listeners');
    assert.equal(counts.runtimeAdd, 1, 'must NOT add duplicate Chrome runtime listeners');

    // Unsubscribing transient subscribers must keep SSE stream and Chrome listeners alive!
    unsubTemp1();
    unsubTemp1(); // double unsubscribe is idempotent
    unsubTemp2();
    assert.equal(sseAborted, false, 'transient unsubscribe must NOT abort live SSE stream');
    assert.equal(counts.storageRemove, 0, 'Chrome listeners must stay attached while main subscriber is active');

    // Unsubscribing the last subscriber cleanly stops SSE and detaches Chrome listeners.
    unsubMain();
    assert.equal(sseAborted, true, 'last unsubscribe must abort SSE stream');
    assert.equal(counts.tabsActivatedRemove, 1);
    assert.equal(counts.tabsUpdatedRemove, 1);
    assert.equal(counts.storageRemove, 1);
    assert.equal(counts.runtimeRemove, 1);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

// ===========================================================================
// Bug 5 [P1]: Unpaired queue recovery & Gitee / GitLab repo kinds
// ===========================================================================

test('Bug 5: shared.js preserves gitee_repo and gitlab_repo across normalization, download, draft payloads, and i18n', () => {
  assert.ok(TrainerCapture.CAPTURE_KINDS.includes('gitee_repo'));
  assert.ok(TrainerCapture.CAPTURE_KINDS.includes('gitlab_repo'));

  assert.equal(TrainerCapture.detectKind('https://gitee.com/acme/project'), 'gitee_repo');
  assert.equal(TrainerCapture.detectKind('https://gitlab.com/acme/sub/project'), 'gitlab_repo');
  assert.equal(TrainerCapture.detectKind('https://gitlab.com/acme/project/-/issues/1'), 'web');
  assert.equal(TrainerCapture.detectKind('https://gitee.com/explore/all'), 'web');

  assert.equal(TrainerCapture.normalizeKind('gitee_repo'), 'gitee_repo');
  assert.equal(TrainerCapture.normalizeKind('gitlab_repo'), 'gitlab_repo');
  assert.equal(TrainerCapture.supportsDownload('gitee_repo'), true);
  assert.equal(TrainerCapture.supportsDownload('gitlab_repo'), true);
  assert.equal(TrainerCapture.isRepoKind('gitee_repo'), true);
  assert.equal(TrainerCapture.isRepoKind('gitlab_repo'), true);

  assert.equal(TrainerCapture.repoLabel('https://gitee.com/acme/project.git'), 'acme/project');
  assert.equal(TrainerCapture.repoLabel('https://gitlab.com/org/team/repo'), 'org/team/repo');

  const giteePayload = TrainerCapture.buildCapturePayload({
    url: 'https://gitee.com/acme/project',
    kind: 'gitee_repo',
    download: true,
    clientCaptureId: 'bc-gitee',
  });
  assert.equal(giteePayload.kind, 'gitee_repo');
  assert.equal(giteePayload.download, true);

  const gitlabDraft = TrainerCapture.buildCoachDraftPayload({
    selection: 'pipeline stage',
    url: 'https://gitlab.com/org/team/repo',
    sourceKind: 'gitlab_repo',
  });
  assert.equal(gitlabDraft.source_kind, 'gitlab_repo');

  const queuedDraft = TrainerCapture.createDraftQueueItem({
    selection: 'gitee excerpt',
    url: 'https://gitee.com/acme/project',
    sourceKind: 'gitee_repo',
  });
  assert.equal(queuedDraft.sourceKind, 'gitee_repo');

  assert.equal(TrainerCapture.kindCopyKey('gitee_repo'), 'kindGitee');
  assert.equal(TrainerCapture.kindCopyKey('gitlab_repo'), 'kindGitlab');
});

test('Bug 5: unpaired queued captures & drafts can be explicitly bound & delivered or cleared via worker handlers', async () => {
  const capturedBodies = [];
  const draftBodies = [];
  const focus = { alpha: Date.now() };
  const baseResponder = fakeTrainerWindows(focus);
  const app = loadBackground({
    storage: {
      'trainerCapture.baseUrl': `http://127.0.0.1:${WINDOW_PORTS.alpha}`,
      'trainerCapture.credential': 'cred-alpha',
      'trainerCapture.workspaceId': 'alpha',
      'trainerCapture.workspaceName': 'alpha project',
      'trainerCapture.queue': [
        TrainerCapture.createQueueItem({
          url: 'https://gitee.com/acme/project',
          kind: 'gitee_repo',
          title: 'Acme Gitee',
          workspaceId: '',
          clientCaptureId: 'bc-unpaired-1',
        }),
      ],
      'trainerCapture.draftQueue': [
        TrainerCapture.createDraftQueueItem({
          clientDraftId: 'bd-unpaired-1',
          selection: 'Offline note',
          url: 'https://gitlab.com/org/team/repo',
          sourceKind: 'gitlab_repo',
          workspaceId: '',
        }),
      ],
    },
    respond: (req) => {
      const pathname = new URL(req.url).pathname;
      if (pathname === '/v1/library/resources/action') {
        capturedBodies.push(req.body);
        return { status: 200, body: { resource_id: 'res-gitee-1' } };
      }
      if (pathname === '/v1/browser-bridge/action') {
        draftBodies.push(req.body);
        return { status: 200, body: { ok: true } };
      }
      return baseResponder(req);
    },
  });
  await app.settle();

  // State exposes unscopedCount so popup can offer explicit deliver/clear buttons.
  const initialState = await app.send({ type: 'trainer:state' });
  assert.equal(initialState.queueCount, 2);
  assert.equal(initialState.unscopedCount, 2);

  // Automatic flush (without allowUnscopedBind) still fences unscoped items.
  const autoFlush = await app.send({ type: 'trainer:flush-queue' });
  assert.equal(autoFlush.flushed, 0);
  assert.equal(autoFlush.remaining, 2);
  assert.equal(capturedBodies.length, 0);

  // Explicit user delivery binds unscoped items to the active workspace and delivers them.
  const delivered = await app.send({ type: 'trainer:deliver-unscoped' });
  assert.equal(delivered.ok, true);
  assert.equal(delivered.flushed, 2);
  assert.equal(delivered.remaining, 0);
  assert.equal(delivered.state.queueCount, 0);
  assert.equal(delivered.state.unscopedCount, 0);
  assert.equal(capturedBodies[0].kind, 'gitee_repo');
  assert.equal(capturedBodies[0].workspace_id, 'alpha');
  assert.equal(draftBodies[0].source_kind, 'gitlab_repo');

  // Verify clear-queue removes stuck items cleanly.
  app.storage['trainerCapture.queue'] = [
    TrainerCapture.createQueueItem({ url: 'https://example.org/stuck', kind: 'web', workspaceId: '' }),
  ];
  const cleared = await app.send({ type: 'trainer:clear-queue' });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.cleared, 1);
  assert.equal(cleared.state.queueCount, 0);

  // Verify popup UI exposes explicit queue bind/deliver & clear controls, and repo archive context menu includes Gitee/GitLab.
  const popupHtml = fs.readFileSync(path.join(repoRoot, 'browser-extension/popup/popup.html'), 'utf8');
  const popupJs = fs.readFileSync(path.join(repoRoot, 'browser-extension/popup/popup.js'), 'utf8');
  const bgState = fs.readFileSync(path.join(repoRoot, 'browser-extension/src/background/state.ts'), 'utf8');
  for (const id of ['queue-panel', 'queue-summary', 'queue-deliver', 'queue-clear', 'queue-feedback']) {
    assert.match(popupHtml, new RegExp(`id="${id}"`), `popup.html must declare #${id}`);
  }
  assert.match(popupJs, /trainer:deliver-unscoped/);
  assert.match(popupJs, /trainer:clear-queue/);
  assert.match(bgState, /"https:\/\/gitee\.com\/\*"/);
  assert.match(bgState, /"https:\/\/gitlab\.com\/\*"/);
});

// ===========================================================================
// Bug 6 [P1]: Chrome Side Panel parity gaps
// ===========================================================================

test('Bug 6: Side Panel handles resourceHandoff, remoteCompanion.state, skills.generateDraft, and insights.refreshLocalUsage without hangs or bogus error banners', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const storage = { ...AUTH_BASE, 'trainerCapture.credential': 'tok-live' };
  const fetchedPaths = [];

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => null,
      sendRuntimeMessage: async () => ({ workspaceName: 'Alpha Project' }),
      fetchFn: async (url, init) => {
        const parsed = new URL(String(url));
        fetchedPaths.push(`${parsed.pathname}${parsed.search}`);
        if (parsed.pathname === '/v1/coach/snapshot') {
          return jsonResponse({
            session_id: 'sess-1',
            workspace_id: 'ws-alpha',
            messages: [],
            workspace_training_state: { selectedCardId: 'card-res-1' },
          });
        }
        if (parsed.pathname === '/v1/learning/training/cards') {
          // One path per lane family plus an `op` discriminator: the retired
          // /browser/chat/training/generate-card must not come back.
          assert.equal(JSON.parse(String(init?.body ?? '{}')).op, 'generate');
          return jsonResponse({
            success: true,
            card: { card_id: 'card-res-1', card_type: 'practice' },
            active_routing: { selected_card_id: 'card-res-1' },
          });
        }
        if (parsed.pathname === '/v1/providers/action') {
          return jsonResponse({
            trigger: '$debug-loop',
            title: 'Debug Loop',
            detail: 'Guide step-by-step debugging',
            prompt: 'Guide the learner through reproducing and isolating the bug.',
            source: 'model',
          });
        }
        if (parsed.pathname === '/v1/learning/state') {
          return jsonResponse({
            window_days: 7,
            window_start: '2026-11-26',
            window_end: '2026-12-02',
            total_events: 4,
            active_days: 2,
            streak_days: 2,
            totals: { practice_submissions: 4 },
            daily: [],
            last_activity_at: '2026-12-02T10:00:00Z',
          });
        }
        return jsonResponse({}, 200);
      },
    },
  });

  const messages = [];
  const waitFor = async (predicate, label) => {
    for (let i = 0; i < 80; i += 1) {
      const hit = messages.find(predicate);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`timed out waiting for ${label}; got ${messages.map((m) => m.type).join(', ')}`);
  };

  const unsub = transport.subscribe((msg) => messages.push(msg));
  try {
    transport.postMessage({ type: 'request/bootstrap' });
    await waitFor((m) => m.type === 'bootstrap', 'bootstrap');

    // 1. trainer.remote.companionState emits quiet state without any error toast.
    transport.postMessage({
      type: 'command/execute',
      payload: { commandId: 'trainer.remote.companionState' },
    });
    const companionMsg = await waitFor((m) => m.type === 'remoteCompanion/state', 'remoteCompanion/state');
    assert.equal(companionMsg.payload.state, 'not_installed');
    assert.equal(messages.some((m) => m.type === 'operation/status' && m.payload.tone === 'error'), false);

    // 2. training/resourceHandoff resolves immediately after generate-card.
    transport.postMessage({
      type: 'command/execute',
      payload: {
        commandId: 'trainer.training.generateCard',
        payload: {
          source: 'resource_knowledge',
          cardType: 'practice',
          submode: 'practice',
          resourceId: 'res-9',
          __trainerResourceTrainingHandoffId: 'handoff-req-1',
        },
      },
    });
    const handoffMsg = await waitFor((m) => m.type === 'training/resourceHandoff', 'training/resourceHandoff');
    assert.equal(handoffMsg.payload.requestId, 'handoff-req-1');
    assert.equal(handoffMsg.payload.resourceId, 'res-9');
    assert.equal(handoffMsg.payload.outcome, 'ready');
    assert.equal(handoffMsg.payload.generatedCardId, 'card-res-1');

    // 3. skills.generateDraft resolves with draft (no 60s timeout).
    transport.postMessage({
      type: 'command/execute',
      payload: {
        commandId: 'trainer.skills.generateDraft',
        payload: { requestId: 'skill-req-1', description: 'Help me run a systematic debug loop' },
      },
    });
    const skillMsg = await waitFor((m) => m.type === 'skills/draftResult', 'skills/draftResult');
    assert.equal(skillMsg.payload.requestId, 'skill-req-1');
    assert.equal(skillMsg.payload.ok, true);
    assert.equal(skillMsg.payload.draft.trigger, '$debug-loop');

    // 4. insights.refreshLocalUsage resolves with insights (no 15s timeout).
    transport.postMessage({
      type: 'command/execute',
      payload: {
        commandId: 'trainer.insights.refreshLocalUsage',
        payload: { requestId: 'ins-req-1', windowDays: 7 },
      },
    });
    const insightsMsg = await waitFor((m) => m.type === 'insights/localUsageResult', 'insights/localUsageResult');
    assert.equal(insightsMsg.payload.requestId, 'ins-req-1');
    assert.equal(insightsMsg.payload.ok, true);
    assert.equal(insightsMsg.payload.insights.window_days, 7);
    assert.ok(fetchedPaths.includes('/v1/learning/state?kind=insights_local_usage&window_days=7'));
  } finally {
    unsub();
  }
});

test('Bug 6: Side Panel parity commands fail fast without hanging when disconnected or rejected', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    platform: {
      storageGet: async (defaults) => ({ ...defaults }),
      storageSet: async () => undefined,
      queryActiveTab: async () => null,
      sendRuntimeMessage: async () => ({ ok: false, needsPairing: true }),
      fetchFn: async () => jsonResponse({ detail: 'offline' }, 503),
    },
  });
  const messages = [];
  const waitFor = async (predicate, label) => {
    for (let i = 0; i < 60; i += 1) {
      const hit = messages.find(predicate);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`timed out waiting for ${label}; got ${messages.map((m) => m.type).join(', ')}`);
  };

  const unsub = transport.subscribe((msg) => messages.push(msg));
  try {
    transport.postMessage({
      type: 'command/execute',
      payload: {
        commandId: 'trainer.training.generateCard',
        payload: { resourceId: 'res-1', __trainerResourceTrainingHandoffId: 'handoff-offline-1' },
      },
    });
    const handoff = await waitFor((m) => m.type === 'training/resourceHandoff', 'offline handoff');
    assert.equal(handoff.payload.outcome, 'failed');
    assert.equal(handoff.payload.reason, 'connection');

    transport.postMessage({
      type: 'command/execute',
      payload: { commandId: 'trainer.skills.generateDraft', payload: { requestId: 'skill-offline-1', description: 'test skill' } },
    });
    const skill = await waitFor((m) => m.type === 'skills/draftResult', 'offline skill draft');
    assert.equal(skill.payload.ok, false);

    transport.postMessage({
      type: 'command/execute',
      payload: { commandId: 'trainer.insights.refreshLocalUsage', payload: { requestId: 'ins-offline-1', windowDays: 30 } },
    });
    const usage = await waitFor((m) => m.type === 'insights/localUsageResult', 'offline local usage');
    assert.equal(usage.payload.ok, false);
  } finally {
    unsub();
  }
});

// ===========================================================================
// Bug 7 [P2]: Learning goal exit persistence & Side Panel snapshot goal sync
// ===========================================================================

test('Bug 7: snapshotMapper normalizes server goal onto Side Panel snapshots and clears on goal: null', async () => {
  const mapperMod = await loadWebviewModuleAsync('src/lib/sidecarSnapshotMapper.ts');

  const withGoal = mapperMod.mapSidecarSnapshotToBootstrapData(
    {
      session_id: 'sess-1',
      workspace_id: 'ws-alpha',
      goal: {
        goal_id: 'goal-1',
        title: 'Master Rust ownership',
        status: 'active',
        source: 'user_explicit',
        started_at: '2026-12-02T00:00:00Z',
        updated_at: '2026-12-02T01:00:00Z',
      },
    },
    { workspaceId: 'ws-alpha', workspaceName: 'Alpha', paired: true },
  );
  assert.ok(withGoal.goal, 'mapped snapshot must include server goal');
  assert.equal(withGoal.goal.goalId, 'goal-1');
  assert.equal(withGoal.goal.title, 'Master Rust ownership');
  assert.equal(withGoal.goal.status, 'active');

  const clearedGoal = mapperMod.mapSidecarSnapshotToBootstrapData(
    {
      session_id: 'sess-1',
      workspace_id: 'ws-alpha',
      goal: null,
    },
    { workspaceId: 'ws-alpha', workspaceName: 'Alpha', paired: true },
  );
  assert.equal(clearedGoal.goal, undefined);
});

test('Bug 7: App.tsx goal.onClear persists completion to server and Side Panel normalizes goal action', async () => {
  const appSrc = fs.readFileSync(path.join(repoRoot, 'extension/webview/src/app/App.tsx'), 'utf8');
  const onClearMatch = appSrc.match(/onClear:\s*\(\)\s*=>\s*\{([\s\S]*?)\}/);
  assert.ok(onClearMatch, 'expected goal.onClear handler in App.tsx');
  assert.match(onClearMatch[1], /clearGoal\(\)/);
  assert.match(onClearMatch[1], /requestGoalControl\("complete"\)/);

  // Verify Side Panel forwards goalControl complete (and maps legacy clear -> complete) to /v1/learning/goal/action.
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const storage = { ...AUTH_BASE, 'trainerCapture.credential': 'tok-live' };
  const goalBodies = [];

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => null,
      sendRuntimeMessage: async () => ({ workspaceName: 'Alpha Project' }),
      fetchFn: async (url, init) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/v1/learning/goal/action') {
          goalBodies.push(JSON.parse(init.body));
          return jsonResponse({ ok: true, goal: null });
        }
        if (pathname === '/v1/coach/snapshot') {
          return jsonResponse({ session_id: 'sess-1', workspace_id: 'ws-alpha', goal: null, messages: [] });
        }
        return jsonResponse({}, 200);
      },
    },
  });

  const messages = [];
  const unsub = transport.subscribe((m) => messages.push(m));
  try {
    transport.postMessage({
      type: 'command/execute',
      payload: { commandId: 'trainer.goal.control', payload: { action: 'complete' } },
    });
    transport.postMessage({
      type: 'command/execute',
      payload: { commandId: 'trainer.goal.control', payload: { action: 'clear' } },
    });
    for (let i = 0; i < 60 && goalBodies.length < 2; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.deepEqual(
      goalBodies.map((b) => b.action),
      ['complete', 'complete'],
    );
  } finally {
    unsub();
  }
});

// ===========================================================================
// Deep-review hardening regressions (Bugs 1, 2, 4, 5, 6)
// ===========================================================================

test('Bug 1 hardening: async chrome.storage.onChanged echo and follow-focus cannot restart 401 recursion', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const storage = { ...AUTH_BASE };
  let storageListener;
  let bootstrapFetches = 0;
  let pairAttempts = 0;
  let followCalls = 0;

  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    tabs: { query: async () => [] },
    storage: {
      onChanged: {
        addListener: (fn) => { storageListener = fn; },
        removeListener: () => { storageListener = undefined; },
      },
    },
    runtime: {
      onMessage: { addListener: () => {}, removeListener: () => {} },
    },
  };

  try {
    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...storage }),
        storageSet: async (items) => { Object.assign(storage, items); },
        queryActiveTab: async () => null,
        sendRuntimeMessage: async (msg) => {
          if (msg.type === 'trainer:follow-focus') {
            followCalls += 1;
            return { ok: true, changed: false };
          }
          if (msg.type === 'trainer:auto-pair') {
            pairAttempts += 1;
            const prevCred = storage['trainerCapture.credential'];
            const nextCred = `rotated-token-${pairAttempts}`;
            storage['trainerCapture.credential'] = nextCred;
            // Real Chrome MV3 delivers storage.onChanged asynchronously AFTER sendMessage resolves.
            setTimeout(() => {
              storageListener?.(
                { 'trainerCapture.credential': { oldValue: prevCred, newValue: nextCred } },
                'local',
              );
            }, 15);
            return { ok: true, needsPairing: false };
          }
          if (msg.type === 'trainer:state') return { workspaceName: 'Alpha Project' };
          return { ok: true };
        },
        fetchFn: async (url) => {
          if (String(url).includes('/v1/coach/snapshot')) {
            bootstrapFetches += 1;
            return jsonResponse({ detail: 'unauthorized' }, 401);
          }
          return jsonResponse({}, 200);
        },
      },
    });

    const messages = [];
    const unsub = transport.subscribe((m) => messages.push(m));
    try {
      // Fire two concurrent bootstraps to also test 401 recovery coalescing.
      transport.postMessage({ type: 'request/bootstrap' });
      transport.postMessage({ type: 'request/bootstrap' });
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(pairAttempts, 1, 'concurrent 401s + async storage.onChanged must invoke forceRePair at most once');
      assert.ok(bootstrapFetches <= 4, `bootstrap fetches must stay bounded (got ${bootstrapFetches})`);
      assert.equal(followCalls, 0, 'failed 401 bootstrap must not invoke trainer:follow-focus');
    } finally {
      unsub();
    }
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('Bug 1 hardening: background.js pinned forceRePair reports needsPairing when /auto-pair/candidates also returns 403', async () => {
  const focus = { alpha: Date.now() };
  const baseResponder = fakeTrainerWindows(focus, { needsPairCode: ['alpha'] });
  const app = loadBackground({
    storage: {
      'trainerCapture.baseUrl': `http://127.0.0.1:${WINDOW_PORTS.alpha}`,
      'trainerCapture.credential': 'stale-cred',
      'trainerCapture.workspaceId': 'alpha',
      'trainerCapture.pinnedWorkspaceId': 'alpha',
    },
    respond: (req) => {
      // Real server/app/api/routes/browser.py gates /browser/auto-pair/candidates with 403 too.
      if (new URL(req.url).pathname === '/v1/browser-bridge/pair' && req.body?.op === 'auto_pair_candidates') {
        return {
          status: 403,
          body: { detail: { code: 'extension_not_paired', message: 'pair first' } },
        };
      }
      return baseResponder(req);
    },
  });
  await app.settle();

  const result = await app.send({ type: 'trainer:auto-pair', forceRePair: true, staleCredential: 'stale-cred' });
  assert.equal(result.ok, false);
  assert.equal(result.needsPairing, true, 'pinned revoked origin must surface needsPairing instead of offline');
  assert.equal(app.storage['trainerCapture.credential'], undefined);
});

test('Bug 1 hardening: concurrent forceRePair calls with same staleCredential coalesce without wiping fresh token', async () => {
  let mintCounter = 0;
  const focus = { alpha: Date.now() };
  const baseResponder = fakeTrainerWindows(focus);
  const app = loadBackground({
    storage: {
      'trainerCapture.baseUrl': `http://127.0.0.1:${WINDOW_PORTS.alpha}`,
      'trainerCapture.credential': 'stale-cred',
      'trainerCapture.workspaceId': 'alpha',
    },
    respond: (req) => {
      if (new URL(req.url).pathname === '/v1/browser-bridge/pair' && req.body?.op === 'auto_pair') {
        mintCounter += 1;
        return {
          status: 200,
          body: {
            credential: `fresh-cred-${mintCounter}`,
            workspace_id: 'alpha',
            workspace_name: 'alpha project',
          },
        };
      }
      return baseResponder(req);
    },
  });
  await app.settle();

  const [first, second] = await Promise.all([
    app.send({ type: 'trainer:auto-pair', forceRePair: true, staleCredential: 'stale-cred' }),
    app.send({ type: 'trainer:auto-pair', forceRePair: true, staleCredential: 'stale-cred' }),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(mintCounter, 1, 'concurrent forceRePair for the same staleCredential must mint only once');
  assert.equal(app.storage['trainerCapture.credential'], 'fresh-cred-1');
});

test('Bug 2 hardening: sanitizeParsedDocxDocument scrubs VML paint-server urls, imageHref, and cssStyle $attr/url sinks', async () => {
  const mod = await loadWebviewModuleAsync('src/components/preview/DocxPreviewContent.tsx');
  const fakeDoc = {
    stylesPart: {
      styles: [
        {
          id: 'Normal',
          styles: [
            {
              target: 'p',
              values: {
                color: '#111',
                backgroundImage: 'url(https://attacker.example/css-leak.png)',
                $onerror: 'window.__cssXss=1',
              },
            },
          ],
        },
      ],
    },
    documentPart: {
      body: {
        children: [
          {
            type: 'paragraph',
            cssStyle: {
              margin: '4pt',
              $onclick: 'alert(1)',
              background: 'url(https://attacker.example/inline.png)',
            },
            children: [],
          },
          {
            type: 'vmlElement',
            tagName: 'rect',
            attrs: {
              fill: 'url(https://attacker.example/vml-fill.svg#p)',
              stroke: 'u\\72l(https://attacker.example/escaped)',
              width: '80',
            },
            imageHref: { id: 'rIdExtImg', title: 'leak' },
            cssStyleText: 'width:80px',
            children: [],
          },
        ],
      },
    },
  };

  mod.sanitizeParsedDocxDocument(fakeDoc);

  const styleValues = fakeDoc.stylesPart.styles[0].styles[0].values;
  assert.equal(styleValues.color, '#111');
  assert.equal('backgroundImage' in styleValues, false);
  assert.equal('$onerror' in styleValues, false);

  const [para, vml] = fakeDoc.documentPart.body.children;
  assert.equal(para.cssStyle.margin, '4pt');
  assert.equal('$onclick' in para.cssStyle, false);
  assert.equal('background' in para.cssStyle, false);

  assert.equal('fill' in vml.attrs, false);
  assert.equal('stroke' in vml.attrs, false);
  assert.equal(vml.attrs.width, '80');
  assert.equal('imageHref' in vml, false);
});

test('Bug 4 hardening: subscribing the same callback function twice keeps SSE alive until both unsubscribe', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  let sseSignal;
  let sseAborted = false;
  let storageRemoveCount = 0;

  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    tabs: {
      query: async () => [],
      onActivated: { addListener: () => {}, removeListener: () => {} },
      onUpdated: { addListener: () => {}, removeListener: () => {} },
    },
    storage: {
      onChanged: {
        addListener: () => {},
        removeListener: () => { storageRemoveCount += 1; },
      },
    },
    runtime: {
      onMessage: { addListener: () => {}, removeListener: () => {} },
    },
  };

  try {
    const storage = { ...AUTH_BASE, 'trainerCapture.credential': 'tok-live' };
    const transport = createChromeSidePanelTransport({
      enableEventStream: true,
      platform: {
        storageGet: async (defaults) => ({ ...defaults, ...storage }),
        storageSet: async (items) => { Object.assign(storage, items); },
        queryActiveTab: async () => null,
        sendRuntimeMessage: async () => ({ workspaceName: 'Alpha Project' }),
        fetchFn: async (url, init) => {
          if (String(url).includes('/v1/browser-bridge/events/stream')) {
            sseSignal = init?.signal;
            sseSignal?.addEventListener('abort', () => { sseAborted = true; });
            return new Response(new ReadableStream({ start() {} }), {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            });
          }
          if (String(url).includes('/v1/coach/snapshot')) {
            return jsonResponse({ session_id: 'sess-1', workspace_id: 'ws-alpha', messages: [] });
          }
          return jsonResponse({}, 200);
        },
      },
    });

    const sharedCallback = () => {};
    const unsub1 = transport.subscribe(sharedCallback);
    const unsub2 = transport.subscribe(sharedCallback);
    transport.postMessage({ type: 'request/bootstrap' });
    for (let i = 0; i < 60 && !sseSignal; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(sseSignal, 'SSE stream should connect');

    unsub1();
    assert.equal(sseAborted, false, 'unsubscribing first duplicate callback must NOT abort SSE');
    assert.equal(storageRemoveCount, 0);

    unsub2();
    assert.equal(sseAborted, true, 'unsubscribing final duplicate callback must abort SSE');
    assert.equal(storageRemoveCount, 1);
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});

test('Bug 5 hardening: GitLab PDF URLs detect as pdf (not gitlab_repo), popup avoids window.confirm for queue clear and keeps queue-feedback visible outside queue-panel', () => {
  assert.equal(
    TrainerCapture.detectKind('https://gitlab.com/org/repo/raw/main/paper.pdf'),
    'pdf',
    'PDF hosted on GitLab must be classified as pdf, not gitlab_repo',
  );
  assert.equal(
    TrainerCapture.repoLabel('https://gitlab.com/org/repo/raw/main/paper.pdf'),
    null,
  );

  const popupHtml = fs.readFileSync(path.join(repoRoot, 'browser-extension/popup/popup.html'), 'utf8');
  const queuePanelMatch = popupHtml.match(/<div id="queue-panel"[\s\S]*?<\/div>\s*<\/div>/);
  assert.ok(queuePanelMatch, 'expected #queue-panel markup');
  assert.doesNotMatch(
    queuePanelMatch[0],
    /id="queue-feedback"/,
    '#queue-feedback must sit outside #queue-panel so success feedback stays visible after queue drains to 0',
  );

  const popupActionsTs = fs.readFileSync(path.join(repoRoot, 'browser-extension/src/popup/actions.ts'), 'utf8');
  const clearFnMatch = popupActionsTs.match(/export async function clearPendingQueue\(\)[\s\S]*?\n\}/);
  assert.ok(clearFnMatch, 'expected clearPendingQueue() in src/popup/actions.ts');
  const clearFnCode = clearFnMatch[0].replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(
    clearFnCode,
    /\bwindow\.confirm\s*\(/,
    'clearPendingQueue must use inline two-click confirmation instead of window.confirm() which closes Chrome popups',
  );
});

test('Bug 6 hardening: resource training handoff loads paired auth lazily before bootstrap caches currentAuth', async () => {
  const { createChromeSidePanelTransport } = await loadTransportModule();
  const storage = { ...AUTH_BASE, 'trainerCapture.credential': 'tok-live' };

  const transport = createChromeSidePanelTransport({
    enableEventStream: false,
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async (items) => { Object.assign(storage, items); },
      queryActiveTab: async () => null,
      sendRuntimeMessage: async () => ({ workspaceName: 'Alpha Project' }),
      fetchFn: async (url, init) => {
        const pathname = new URL(String(url)).pathname;
        if (pathname === '/v1/learning/training/cards') {
          assert.equal(JSON.parse(String(init?.body ?? '{}')).op, 'generate');
          return jsonResponse({
            success: true,
            card: { card_id: 'card-lazy-1', card_type: 'practice' },
            active_routing: { selected_card_id: 'card-lazy-1' },
          });
        }
        if (pathname === '/v1/coach/snapshot') {
          return jsonResponse({
            session_id: 'sess-1',
            workspace_id: 'ws-alpha',
            messages: [],
            workspace_training_state: { selectedCardId: 'card-lazy-1' },
          });
        }
        return jsonResponse({}, 200);
      },
    },
  });

  const messages = [];
  const unsub = transport.subscribe((m) => messages.push(m));
  try {
    // Dispatch trainingGenerateCard WITHOUT calling request/bootstrap first.
    transport.postMessage({
      type: 'command/execute',
      payload: {
        commandId: 'trainer.training.generateCard',
        payload: {
          source: 'resource_knowledge',
          cardType: 'practice',
          resourceId: 'res-lazy',
          __trainerResourceTrainingHandoffId: 'handoff-lazy-1',
        },
      },
    });
    for (let i = 0; i < 60 && !messages.some((m) => m.type === 'training/resourceHandoff'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const handoff = messages.find((m) => m.type === 'training/resourceHandoff');
    assert.ok(handoff, 'expected training/resourceHandoff');
    assert.equal(handoff.payload.outcome, 'ready');
    assert.equal(handoff.payload.generatedCardId, 'card-lazy-1');
  } finally {
    unsub();
  }
});

// ===========================================================================
// Final polish: Popup disconnectAndRepair inline two-click confirmation
// ===========================================================================

test('Popup disconnectAndRepair uses inline two-click confirmation and zero window.confirm calls remain in browser-extension/popup/', async () => {
  const popupDir = path.join(repoRoot, 'browser-extension/popup');
  const popupSrcDir = path.join(repoRoot, 'browser-extension/src/popup');
  for (const dir of [popupDir, popupSrcDir]) {
    for (const name of fs.readdirSync(dir)) {
      const filePath = path.join(dir, name);
      if (!fs.statSync(filePath).isFile()) continue;
      const raw = fs.readFileSync(filePath, 'utf8');
      const withoutComments = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(
        withoutComments,
        /\bwindow\.confirm\s*\(/,
        `${path.relative(repoRoot, filePath)} must not call window.confirm() (closes MV3 popups)`,
      );
    }
  }

  for (const locale of Object.keys(TrainerCapture.COPY)) {
    const dict = TrainerCapture.COPY[locale];
    assert.equal(typeof dict.pairRevokeHint, 'string', `${locale}.pairRevokeHint must exist`);
    assert.ok(dict.pairRevokeHint.trim().length > 0, `${locale}.pairRevokeHint must not be empty`);
    assert.equal(typeof dict.pairRevokeDone, 'string', `${locale}.pairRevokeDone must exist`);
    assert.ok(dict.pairRevokeDone.trim().length > 0, `${locale}.pairRevokeDone must not be empty`);
  }

  const popupHtml = fs.readFileSync(path.join(popupDir, 'popup.html'), 'utf8');
  const popupJs = fs.readFileSync(path.join(popupDir, 'popup.js'), 'utf8');
  const { window: domWin, document: domDoc, HTMLElement: DomHTMLElement } = parseHTML(popupHtml);

  let paired = true;
  const sentMessages = [];
  let nextTimerId = 1;
  const scheduledTimeouts = new Map();
  const scheduledIntervals = new Map();
  let domReadyHandler = null;

  const origDocAddEventListener = domDoc.addEventListener.bind(domDoc);
  domDoc.addEventListener = (type, listener, options) => {
    if (type === 'DOMContentLoaded') {
      domReadyHandler = listener;
      return;
    }
    return origDocAddEventListener(type, listener, options);
  };

  const fakeWindow = {
    setTimeout(fn, delay) {
      const id = nextTimerId++;
      scheduledTimeouts.set(id, { fn, delay });
      return id;
    },
    clearTimeout(id) {
      scheduledTimeouts.delete(id);
    },
    setInterval(fn, delay) {
      const id = nextTimerId++;
      scheduledIntervals.set(id, { fn, delay });
      return id;
    },
    clearInterval(id) {
      scheduledIntervals.delete(id);
    },
    confirm() {
      throw new Error('window.confirm must never be called inside the MV3 popup');
    },
    close() {},
  };

  const fakeChrome = {
    tabs: {
      query: async () => [{ id: 7, url: 'https://example.com/guide', title: 'Guide' }],
    },
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        sentMessages.push(msg);
        if (msg.type === 'trainer:state' || msg.type === 'trainer:refresh') {
          const state = {
            paired,
            needsPairing: !paired,
            workspaceName: paired ? 'Alpha' : '',
            queueCount: 0,
            unscopedCount: 0,
          };
          cb(msg.type === 'trainer:refresh' ? { ok: true, state } : state);
          return;
        }
        if (msg.type === 'trainer:revoke') {
          paired = false;
          cb({ ok: true, message: TrainerCapture.COPY.en.pairRevokeDone });
          return;
        }
        cb({ ok: true });
      },
    },
  };

  const sandbox = {
    self: { TrainerCapture },
    window: fakeWindow,
    document: domDoc,
    HTMLElement: DomHTMLElement || domWin.HTMLElement,
    chrome: fakeChrome,
    navigator: { language: 'en-US' },
    console,
    Promise,
    Number,
    Boolean,
    String,
  };
  vm.createContext(sandbox);
  vm.runInContext(popupJs, sandbox, { filename: 'browser-extension/popup/popup.js' });

  assert.equal(typeof domReadyHandler, 'function', 'popup.js must register a DOMContentLoaded handler');
  domReadyHandler();
  await new Promise((r) => setTimeout(r, 20));

  const revokeBtn = domDoc.getElementById('revoke');
  const captureResult = domDoc.getElementById('capture-result');
  assert.equal(revokeBtn.hidden, false, 'revoke button should be visible while paired');

  // Click 1: arms inline confirmation without calling window.confirm or sending trainer:revoke.
  revokeBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(
    sentMessages.some((m) => m.type === 'trainer:revoke'),
    false,
    'first click must only arm confirmation, not revoke immediately',
  );
  assert.equal(revokeBtn.classList.contains('iconbtn--danger'), true);
  assert.equal(revokeBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(captureResult.classList.contains('feedback--warn'), true);
  assert.ok(captureResult.textContent.length > 0, 'warning prompt should be shown in capture-result');

  // Timeout disarms confirmation cleanly.
  assert.equal(scheduledTimeouts.size, 1, 'expected a 6s auto-disarm timer');
  const [timeoutId, timeoutEntry] = [...scheduledTimeouts.entries()][0];
  assert.equal(timeoutEntry.delay, 6000);
  scheduledTimeouts.delete(timeoutId);
  timeoutEntry.fn();
  assert.equal(revokeBtn.classList.contains('iconbtn--danger'), false);
  assert.equal(revokeBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(captureResult.textContent, '');

  // Re-arm and confirm with a second click: sends trainer:revoke and updates state.
  revokeBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(revokeBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(sentMessages.filter((m) => m.type === 'trainer:revoke').length, 0);

  revokeBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    sentMessages.filter((m) => m.type === 'trainer:revoke').length,
    1,
    'second click while armed must dispatch trainer:revoke exactly once',
  );
  assert.equal(revokeBtn.classList.contains('iconbtn--danger'), false);
  assert.equal(revokeBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(revokeBtn.disabled, false);
  assert.equal(revokeBtn.hidden, true, 'revoke button should hide once unpaired');
  assert.equal(captureResult.textContent, TrainerCapture.COPY.en.pairRevokeDone);
  scheduledIntervals.clear();
});

test('a popup click opens its own window immediately while the tab query is pending', async () => {
  const dir = path.join(repoRoot, 'browser-extension/popup');
  const { document } = parseHTML(fs.readFileSync(path.join(dir, 'popup.html'), 'utf8'));
  const button = document.getElementById('open-trainer');
  const opened = [];
  const messages = [];
  let closed = 0;
  let rejectOpen = false;
  let resolveTab;
  const tabQuery = new Promise(resolve => { resolveTab = resolve; });
  const sandbox = {
    document, self: { TrainerCapture },
    window: { close: () => { closed++; }, setInterval() {} },
    console: { warn() {} },
    chrome: {
      windows: { WINDOW_ID_CURRENT: -2 },
      tabs: { query: () => tabQuery },
      sidePanel: { open(options) {
        opened.push({ ...options });
        return rejectOpen ? Promise.reject(new Error('cannot open')) : Promise.resolve();
      } },
      runtime: { sendMessage(message, done) { messages.push(message); done({ ok: true }); } },
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'popup.js'), 'utf8'), sandbox);
  document.dispatchEvent(new document.defaultView.Event('DOMContentLoaded'));
  button.click();
  assert.deepEqual(opened, [{ windowId: -2 }]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, 1);
  assert.ok(messages.some(message => message.alreadyOpened === true));
  resolveTab([{ id: 81, url: 'chrome://settings/', title: 'Settings' }]);
  await new Promise(resolve => setImmediate(resolve));
  rejectOpen = true;
  button.click();
  assert.deepEqual(opened.at(-1), { tabId: 81 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, 1);
  assert.ok(document.getElementById('capture-result').textContent);
  assert.equal(messages.filter(message => message.type === 'trainer:open-ask-panel').length, 1);
});
