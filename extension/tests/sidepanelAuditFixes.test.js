"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { loadWebviewModuleAsync } = require("./helpers/loadWebviewModule");

const repoRoot = path.resolve(__dirname, "../..");

async function loadWebview(relPath) {
  const originalWindow = global.window;
  global.window = {
    __TRAINER_SURFACE__: "browser-sidepanel",
    localStorage: { getItem: () => null, setItem: () => undefined },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
  };
  try {
    return await loadWebviewModuleAsync(relPath);
  } finally {
    global.window = originalWindow;
  }
}

function loadScreenshotBackground({ tabsById = {}, runtimeId = "ownextownextownextownextownextow", captureImpl } = {}) {
  const sharedSrc = fs.readFileSync(path.join(repoRoot, "browser-extension", "shared.js"), "utf8");
  const bgSrc = fs.readFileSync(path.join(repoRoot, "browser-extension", "background.js"), "utf8");
  let messageListener = null;
  const context = {
    URL,
    AbortController,
    console,
    setTimeout,
    clearTimeout,
    chrome: {
      storage: {
        local: { get: async (d) => ({ ...(typeof d === "object" ? d : {}) }), set: async () => {}, remove: async () => {} },
        session: { get: async (d) => ({ ...(typeof d === "object" ? d : {}) }), set: async () => {}, remove: async () => {} },
        onChanged: { addListener: () => {} },
      },
      runtime: {
        id: runtimeId,
        getURL: (rel) => `chrome-extension://${runtimeId}/${rel}`,
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onMessage: { addListener: (fn) => { messageListener = fn; } },
        sendMessage: async () => ({}),
        getManifest: () => ({ version: "1.6.7" }),
      },
      action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
      contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: { addListener: () => {} } },
      alarms: { create: () => {}, get: async () => null, onAlarm: { addListener: () => {} } },
      commands: { onCommand: { addListener: () => {} } },
      notifications: { onClicked: { addListener: () => {} }, create: () => {}, clear: () => {} },
      tabs: {
        get: async (tabId) => tabsById[tabId],
        query: async () => Object.values(tabsById),
        captureVisibleTab: captureImpl,
        onUpdated: { addListener: () => {} },
        onActivated: { addListener: () => {} },
      },
      windows: { WINDOW_ID_CURRENT: -2 },
      sidePanel: { setOptions: async () => {}, setPanelBehavior: async () => {}, open: async () => {} },
      scripting: { executeScript: async () => [{ result: {} }] },
    },
    fetch: async () => ({ ok: true, status: 200, text: async () => "{}", json: async () => ({}) }),
    importScripts: (...files) => {
      for (const file of files) {
        if (file === "shared.js" && context.TrainerCapture) continue;
        vm.runInContext(fs.readFileSync(path.join(repoRoot, "browser-extension", file), "utf8"), context, { filename: file });
      }
    },
  };
  context.globalThis = context;
  context.self = context;
  vm.createContext(context);
  vm.runInContext(sharedSrc, context);
  vm.runInContext(bgSrc, context);
  const sendMessage = (message, sender) => new Promise((resolve) => messageListener(message, sender, resolve));
  return { sendMessage };
}

test("screenshotCapture classifies origin permission errors and own-extension blob PDFs", async () => {
  const ownId = "abcdefghijklmnopabcdefghijklmnop";
  const env = loadScreenshotBackground({
    runtimeId: ownId,
    tabsById: {
      1: { id: 1, windowId: 5, active: true, url: "https://arxiv.org/pdf/2409.18869", title: "Paper" },
      2: { id: 2, windowId: 5, active: true, url: `blob:chrome-extension://${ownId}/uuid-1`, title: "Library PDF" },
      3: { id: 3, windowId: 5, active: true, url: "blob:chrome-extension://otherextensionotherextensionother1/uuid-2", title: "Other" },
      4: { id: 4, windowId: 5, active: true, url: "blob:https://example.org/uuid-3", title: "Web Blob" },
    },
    captureImpl: async (_winId) => {
      throw new Error("Either the '<all_urls>' or 'activeTab' permission is required.");
    },
  });

  const permErr = await env.sendMessage({ type: "trainer:capture-visible-screenshot", tabId: 1 }, { id: ownId });
  assert.equal(permErr.ok, false);
  assert.equal(permErr.reason, "origin_permission_required");
  assert.equal(permErr.originPattern, "https://arxiv.org/*");
  assert.equal(permErr.tabId, 1);

  const foreignBlob = await env.sendMessage({ type: "trainer:capture-visible-screenshot", tabId: 3 }, { id: ownId });
  assert.equal(foreignBlob.reason, "restricted_page");
  const webBlob = await env.sendMessage({ type: "trainer:capture-visible-screenshot", tabId: 4 }, { id: ownId });
  assert.equal(webBlob.reason, "restricted_page");

  const okEnv = loadScreenshotBackground({
    runtimeId: ownId,
    tabsById: { 2: { id: 2, windowId: 5, active: true, url: `blob:chrome-extension://${ownId}/uuid-1`, title: "Library PDF" } },
    captureImpl: async () => "data:image/jpeg;base64,ZmFrZQ==",
  });
  const blobOk = await okEnv.sendMessage({ type: "trainer:capture-visible-screenshot", tabId: 2 }, { id: ownId });
  assert.equal(blobOk.ok, true);
  assert.equal(blobOk.dataUrl, "data:image/jpeg;base64,ZmFrZQ==");
});

test("sidePanelPagePolicy handles inline-pdf blob URLs and bounded LRU eviction (max 6)", async () => {
  const {
    classifyBrowserPageUrl,
    clearInlinePdfBlobRegistry,
    lookupInlinePdfBlobMeta,
    registerInlinePdfBlobUrl,
  } = await loadWebview("src/lib/sidePanelPagePolicy.ts");
  clearInlinePdfBlobRegistry(() => {});

  const inlineUrl = "blob:chrome-extension://abcdefghijklmnopabcdefghijklmnop/doc-1#page=4";
  const cls = classifyBrowserPageUrl(inlineUrl);
  assert.deepEqual(
    { kind: cls.kind, readable: cls.readable, domReadable: cls.domReadable, capturable: cls.capturable },
    { kind: "inline-pdf", readable: true, domReadable: false, capturable: true },
  );
  assert.equal(classifyBrowserPageUrl("blob:https://evil.example/doc-1").kind, "restricted");

  const revoked = [];
  for (let i = 1; i <= 6; i += 1) {
    registerInlinePdfBlobUrl(`blob:chrome-extension://ext/doc-${i}`, { resourceId: `r${i}`, title: `PDF ${i}` }, (u) => revoked.push(u));
  }
  assert.equal(revoked.length, 0);
  // Touch doc-1 so doc-2 becomes LRU.
  assert.equal(lookupInlinePdfBlobMeta("blob:chrome-extension://ext/doc-1#page=2")?.title, "PDF 1");
  registerInlinePdfBlobUrl("blob:chrome-extension://ext/doc-7", { resourceId: "r7", title: "PDF 7" }, (u) => revoked.push(u));
  assert.deepEqual(revoked, ["blob:chrome-extension://ext/doc-2"]);
  assert.equal(lookupInlinePdfBlobMeta("blob:chrome-extension://ext/doc-1")?.title, "PDF 1");
  assert.equal(lookupInlinePdfBlobMeta("blob:chrome-extension://ext/doc-2"), undefined);
  clearInlinePdfBlobRegistry(() => {});
});

test("pageContextManager requests origin permission on user gesture and focuses button on Snap & Ask prompt", async () => {
  const { createSidePanelPageContextManager } = await loadWebview("src/lib/sidepanel/pageContextManager.ts");
  const { registerInlinePdfBlobUrl, clearInlinePdfBlobRegistry } = await loadWebview("src/lib/sidePanelPagePolicy.ts");
  clearInlinePdfBlobRegistry(() => {});

  const originalChrome = global.chrome;
  const originalDocument = global.document;
  let focused = 0;
  const permCalls = [];
  let hasPerm = false;
  let grantPerm = true;
  global.chrome = {
    permissions: {
      contains: async (opts) => { permCalls.push(["contains", opts.origins[0]]); return hasPerm; },
      request: async (opts) => { permCalls.push(["request", opts.origins[0]]); hasPerm = grantPerm; return grantPerm; },
    },
  };
  global.document = { querySelector: () => ({ focus: () => { focused += 1; } }) };

  try {
    const emitted = [];
    const state = {
      persistedState: { composerLanguage: "en-US" },
      activeTabMeta: { id: 7, url: "https://arxiv.org/pdf/2409.18869", title: "Paper" },
      stagedSelection: null,
      liveSelection: null,
    };
    const services = {
      platform: {},
      emitHostMessage: (m) => emitted.push(m),
      emitOperationStatus: (tone, message) => emitted.push({ type: "operation/status", tone, message }),
      sendToRuntime: async () =>
        hasPerm
          ? { ok: true, dataUrl: "data:image/jpeg;base64,ZmFrZQ==", title: "Paper", url: "https://arxiv.org/pdf/2409.18869" }
          : { ok: false, reason: "origin_permission_required", originPattern: "https://arxiv.org/*" },
    };
    const mgr = createSidePanelPageContextManager(state, services);

    // Without userGesture (from pdfFloat Snap & Ask): prompts & focuses Screenshot button.
    await mgr.captureVisibleScreenshot();
    assert.equal(focused, 1);
    assert.equal(emitted.at(-1).type, "operation/status");
    assert.equal(emitted.at(-1).tone, "info");
    assert.deepEqual(permCalls, []);

    // With userGesture denied: emits error & focuses button.
    grantPerm = false;
    await mgr.captureVisibleScreenshot({ userGesture: true });
    assert.equal(focused, 2);
    assert.equal(emitted.at(-1).tone, "error");
    assert.deepEqual(permCalls, [["contains", "https://arxiv.org/*"], ["request", "https://arxiv.org/*"]]);

    // With userGesture granted: requests origin permission then captures.
    grantPerm = true;
    await mgr.captureVisibleScreenshot({ userGesture: true });
    assert.equal(emitted.at(-1).type, "ui/screenshotCaptured");

    // Inline blob PDF metadata resolution.
    const blobUrl = "blob:chrome-extension://abcdefghijklmnopabcdefghijklmnop/r-pdf#page=7";
    registerInlinePdfBlobUrl(blobUrl, { resourceId: "r-pdf", title: "Symplectic Notes" }, () => {});
    services.platform.queryActiveTab = async () => ({ id: 9, url: blobUrl, title: "blob:..." });
    const ctx = await mgr.extractTabContextOnDemand();
    assert.deepEqual({ title: ctx.title, kind: ctx.kind, page: ctx.page }, { title: "Symplectic Notes", kind: "pdf", page: 7 });
  } finally {
    global.chrome = originalChrome;
    global.document = originalDocument;
    clearInlinePdfBlobRegistry(() => {});
  }
});

test("ScreenshotCropModal, screenshot-crop.css, and useScreenshotCapture enforce coordinate, theme, and scope invariants", () => {
  const modalSrc = fs.readFileSync(path.join(repoRoot, "extension/webview/src/components/composer/ScreenshotCropModal.tsx"), "utf8");
  assert.match(modalSrc, /imgRef\.current\?\.getBoundingClientRect\(\)/);
  assert.match(modalSrc, /imgBounds\.left - stageBounds\.left/);
  assert.match(modalSrc, /onPointerCancel=\{handlePointerUp\}/);

  const cssSrc = fs.readFileSync(path.join(repoRoot, "extension/webview/src/styles/features/coach/screenshot-crop.css"), "utf8");
  assert.equal(cssSrc.includes("#ffffff"), false);
  assert.equal(cssSrc.includes("#0f172a"), false);
  assert.match(cssSrc, /var\(--surface-elevated, var\(--bg-1\)\)/);
  assert.match(cssSrc, /@media \(forced-colors: active\)[\s\S]*\.screenshot-crop-modal__selection\s*\{[\s\S]*background:\s*transparent;[\s\S]*border:\s*2px solid Highlight;[\s\S]*box-shadow:\s*none;/);

  const hookSrc = fs.readFileSync(path.join(repoRoot, "extension/webview/src/app/useScreenshotCapture.ts"), "utf8");
  assert.match(hookSrc, /if \(activeView !== "coach"\)/);
  assert.match(hookSrc, /setPendingPromptFiles/);
  assert.match(hookSrc, /useWorkspaceStore\.getState\(\)\.setActiveView\("coach"\)/);
});

test("rubricEvalHandler forwards anchor_text to /v1/verify/evaluate when present", async () => {
  const { handleSidePanelNonCodeEvaluation } = await loadWebview("src/lib/sidepanel/rubricEvalHandler.ts");
  const bodies = [];
  const deps = {
    state: { activeSessionId: "s-1" },
    services: { emitOperationStatus: () => {} },
    authClient: {
      requirePairedAuth: async () => ({ baseUrl: "http://127.0.0.1:8765", credential: "t", workspaceId: "w" }),
      fetchSidecar: async (_auth, _path, opts) => { bodies.push(opts.body); return { ok: true }; },
      formatHttpFailure: () => "fail",
    },
    fetchBootstrapSnapshot: async () => undefined,
  };
  await handleSidePanelNonCodeEvaluation({ content: "Proof", anchorText: "Expected derivation" }, deps);
  assert.equal(bodies[0].anchor_text, "Expected derivation");
  await handleSidePanelNonCodeEvaluation({ content: "Proof" }, deps);
  assert.equal("anchor_text" in bodies[1], false);
});

test("sidePanelCommandRoutes, commandDispatcher, and resourceCommandHandlers cover evidence, telemetry, migration, and multi-upload", async () => {
  const { buildExtendedTrainingLaneRequest, isExtendedTrainingCommand } = await loadWebview("src/lib/sidePanelCommandRoutes.ts");
  const { createCommandDispatcher } = await loadWebview("src/lib/sidepanel/commandDispatcher.ts");
  const { createResourceCommandHandlers } = await loadWebview("src/lib/sidepanel/resourceCommandHandlers.ts");
  const { trainerCommands } = await loadWebview("../../shared/src/commands.ts");

  for (const [cmd, op] of [
    [trainerCommands.evidenceAdopt, "evidence_adopt"],
    [trainerCommands.evidenceDefer, "evidence_defer"],
    [trainerCommands.evidenceReject, "evidence_reject"],
    [trainerCommands.evidenceEnqueue, "evidence_enqueue"],
  ]) {
    assert.equal(isExtendedTrainingCommand(cmd, {}), true);
    const req = buildExtendedTrainingLaneRequest(cmd, { evidenceId: "ev-1", summary: "ok", reason: "later" }, "s1", "r1", "en-US");
    assert.equal(req.lanePath, "/v1/learning/training/attempts");
    assert.equal(req.body.op, op);
  }
  const rq = buildExtendedTrainingLaneRequest(trainerCommands.evidenceRefreshQueue, {}, "s1", "r1", "en-US");
  assert.equal(rq.method, "GET");
  assert.equal(rq.lanePath, "/v1/learning/state?kind=evidence_queue");

  const calls = [];
  const emitted = [];
  const state = { activeSessionId: "s-1", persistedState: { composerLanguage: "en-US" }, currentAuth: { baseUrl: "http://127.0.0.1:8765", credential: "tok", workspaceId: "ws-1", workspaceName: "WS" } };
  const services = {
    activeBridgeCopy: () => ({ notConnected: "no", unsupportedActionInBrowser: "VS Code only" }),
    emitHostMessage: (m) => emitted.push(m),
    emitStatePatch: (p) => emitted.push({ type: "state/patch", payload: p }),
    emitOperationStatus: (tone, message) => emitted.push({ type: "operation/status", tone, message }),
    emitUnsupportedCommandStatus: (c) => emitted.push({ type: "unsupported", c }),
    emitResourceOperationResult: (k, id, ok, msg) => emitted.push({ type: "resource/op", k, id, ok, msg }),
  };
  const authClient = {
    requirePairedAuth: async () => state.currentAuth,
    loadPairedAuth: async () => ({ auth: state.currentAuth }),
    fetchSidecar: async (_auth, reqPath, opts = {}) => {
      calls.push({ reqPath, method: opts.method || "GET", body: opts.body });
      if (reqPath.includes("memory/action")) return { ok: true, json: async () => ({ opt_in: true }) };
      return { ok: true, json: async () => ({ items: [] }) };
    },
    readResponseJson: async (res, fallback) => (res ? res.json() : fallback),
    formatHttpFailure: (msg) => msg,
  };
  const resourceHandlers = createResourceCommandHandlers(state, services, authClient, async () => undefined);
  const { handleCommandExecute } = createCommandDispatcher(state, services, authClient, {}, {}, resourceHandlers, {
    fetchBootstrapSnapshot: async () => undefined,
    dispatchAction: async () => undefined,
  });

  await handleCommandExecute(trainerCommands.setTelemetryOptIn, { enabled: true });
  assert.deepEqual(calls[0], { reqPath: "/v1/learning/memory/action", method: "POST", body: { op: "telemetry_consent", opt_in: true, source: "settings" } });
  assert.ok(emitted.some((m) => m.type === "state/patch" && m.payload.telemetryOptIn === true));

  await handleCommandExecute(trainerCommands.evidenceRefreshQueue, { __trainerTrainingPersistenceId: "req-eq" });
  assert.ok(calls.some((c) => c.method === "GET" && c.reqPath.startsWith("/v1/learning/state?kind=evidence_queue")));
  assert.ok(emitted.some((m) => m.type === "training/persistenceAck" && m.payload.requestId === "req-eq" && m.payload.ok === true));

  await handleCommandExecute(trainerCommands.markdownOnlyMigration, { operationId: "mig-1", dryRun: true, confirm: false });
  assert.ok(emitted.some((m) => m.type === "library/migration" && m.payload.operationId === "mig-1" && m.payload.ok === false));

  calls.length = 0;
  await handleCommandExecute(trainerCommands.uploadResource, {
    uploads: [{ name: "a.md", content: "# A" }, { name: "b.md", content: "# B" }],
  });
  const uploads = calls.filter((c) => c.reqPath === "/v1/library/resources/upload");
  assert.equal(uploads.length, 2);
  assert.deepEqual(uploads.map((u) => u.body.name), ["a.md", "b.md"]);
});
