"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { loadWebviewModuleAsync: loadWebviewModule } = require("./helpers/loadWebviewModule");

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
    return await loadWebviewModule(relPath);
  } finally {
    global.window = originalWindow;
  }
}

test("resolveCoachBottomScrollTop prevents horizontal bisection of inline practice header", async () => {
  const { resolveCoachBottomScrollTop } = await loadWebview("src/app/useSurfaceScroll.ts");
  const makeContainer = ({ clientHeight, scrollHeight, itemBottom, itemHeight, headerTop, headerHeight }) => {
    const header = { getBoundingClientRect: () => ({ top: headerTop, bottom: headerTop + headerHeight, height: headerHeight }) };
    const item = { getBoundingClientRect: () => ({ top: itemBottom - itemHeight, bottom: itemBottom, height: itemHeight }) };
    return {
      scrollTop: 0,
      clientHeight,
      scrollHeight,
      getBoundingClientRect: () => ({ top: 0, bottom: clientHeight, height: clientHeight }),
      querySelector: (sel) => (sel === ".coach-conversation-view__footer" ? {} : sel === ".inline-practice-slot__header" ? header : null),
      querySelectorAll: (sel) => (sel === ".coach-conversation-view__item" ? [item] : []),
    };
  };

  // Reproduces live 280x520 clipping: toggle at y=276..302 while list bottom is 288.
  const clipped = makeContainer({ clientHeight: 288, scrollHeight: 620, itemBottom: 270, itemHeight: 160, headerTop: 276, headerHeight: 26 });
  const target = resolveCoachBottomScrollTop(clipped);
  assert.ok(target > 0, `expected scroll nudge > 0, got ${target}`);
  assert.ok(302 <= target + clipped.clientHeight, "header bottom must sit fully above composer seam");

  // Ultra-short viewport where revealing pushes message out of view -> keep header below fold.
  const ultraShort = makeContainer({ clientHeight: 110, scrollHeight: 600, itemBottom: 220, itemHeight: 180, headerTop: 230, headerHeight: 36 });
  const hiddenTarget = resolveCoachBottomScrollTop(ultraShort);
  const hiddenBottom = hiddenTarget + ultraShort.clientHeight;
  assert.ok(230 >= hiddenBottom || 266 <= hiddenBottom, "header must never straddle scroll bottom");
});

test("sidePanelPagePolicy classifies webpages, HTTP PDFs, local PDFs, restricted URLs, and preserves human-centric overlay", async () => {
  const { classifyBrowserPageUrl, buildPreservedHumanCentricOverlay } = await loadWebview("src/lib/sidePanelPagePolicy.ts");
  assert.equal(classifyBrowserPageUrl("https://docs.python.org/3/library/asyncio.html").kind, "webpage");
  assert.equal(classifyBrowserPageUrl("https://docs.python.org/3/").readable, true);

  for (const pdfUrl of [
    "https://arxiv.org/pdf/2409.18869",
    "https://example.com/papers/guide.pdf?v=2",
    "https://openreview.net/pdf?id=abc123",
  ]) {
    const res = classifyBrowserPageUrl(pdfUrl);
    assert.equal(res.kind, "http-pdf");
    assert.equal(res.readable, true);
    assert.equal(res.domReadable, false);
    assert.equal(res.capturable, true);
  }
  const localPdf = classifyBrowserPageUrl("file:///Users/learner/book.pdf");
  assert.deepEqual(
    { kind: localPdf.kind, readable: localPdf.readable, domReadable: localPdf.domReadable, capturable: localPdf.capturable },
    { kind: "local-pdf", readable: true, domReadable: false, capturable: false },
  );

  for (const restricted of [
    "", "chrome://settings", "edge://extensions", "about:blank",
    "https://chromewebstore.google.com/detail/trainer/abc",
    "https://chrome.google.com/webstore/detail/trainer/abc",
    "https://microsoftedge.microsoft.com/addons/detail/abc",
    "file:///Users/learner/notes.txt",
  ]) {
    const res = classifyBrowserPageUrl(restricted);
    assert.equal(res.kind, "restricted", `expected restricted for ${restricted}`);
    assert.equal(res.readable, false);
    assert.equal(res.capturable, false);
  }

  const overlay = buildPreservedHumanCentricOverlay(
    {
      sessionLabel: "sess-42",
      globalUserProfile: { name: "Alex" },
      telemetryOptIn: true,
      memory: {
        globalUserProfile: { name: "Alex" },
        globalMemory: { facts: [] },
        personalMemoryItems: [{ id: "m1" }],
        identityFiles: { soul: { content: "Be direct" } },
      },
    },
    { sessionLabel: "", memory: {} },
  );
  assert.equal(overlay.sessionLabel, "sess-42");
  assert.equal(overlay.telemetryOptIn, true);
  assert.equal(overlay.memory.personalMemoryItems.length, 1);
  assert.equal(overlay.memory.globalUserProfile.name, "Alex");
});

test("sidePanelCommandRoutes covers flashcard rating/object blanks, all card/review ops, and plan clear/freeze", async () => {
  const {
    buildExtendedTrainingLaneRequest,
    buildPlanLaneRequest,
    isExtendedTrainingCommand,
    PLAN_CLEAR_COMMAND,
    TRAINING_RESET_COMMAND,
    TRAINING_REVIEWS_CLEAR_COMMAND,
  } = await loadWebview("src/lib/sidePanelCommandRoutes.ts");
  const { trainerCommands } = await loadWebview("../../shared/src/commands.ts");

  const flash = buildExtendedTrainingLaneRequest(
    trainerCommands.trainingFlashcardAnswer,
    { cardId: "fc-1", learnerAnswer: "BFS", rating: "good", fillBlankAnswers: { 0: "queue", 1: "O(V+E)" } },
    "s1", "r1", "zh-CN",
  );
  assert.equal(flash.lanePath, "/v1/learning/training/cards");
  assert.equal(flash.body.op, "flashcard_answer");
  assert.equal(flash.body.rating, "good");
  assert.deepEqual(flash.body.fill_blank_answers, { 0: "queue", 1: "O(V+E)" });

  assert.equal(
    buildExtendedTrainingLaneRequest(trainerCommands.trainingCardStatusTransition, { cardId: "c1", newStatus: "active" }, "s1", "r2", "en-US").body.new_status,
    "active",
  );
  for (const cmd of [trainerCommands.trainingReviewQueueAction, trainerCommands.reviewQueueAction]) {
    assert.equal(isExtendedTrainingCommand(cmd, {}), true);
    const rq = buildExtendedTrainingLaneRequest(cmd, { concept: "closures", action: "start" }, "s1", "r3", "en-US");
    assert.equal(rq.lanePath, "/v1/learning/reviews/action");
    assert.deepEqual({ action: rq.body.action, concept: rq.body.concept }, { action: "accept", concept: "closures" });
  }
  assert.equal(buildExtendedTrainingLaneRequest(trainerCommands.trainingCardMarkImportant, { cardId: "c1", important: true }, "s1", "r4", "en-US").body.op, "importance");
  assert.equal(buildExtendedTrainingLaneRequest(trainerCommands.trainingCardSetPriority, { cardId: "c1", priority: 2 }, "s1", "r5", "en-US").body.priority, 2);
  assert.equal(buildExtendedTrainingLaneRequest(trainerCommands.trainingCardMerge, { keepCardId: "c1", duplicateCardIds: ["c2"] }, "s1", "r6", "en-US").body.keep_card_id, "c1");
  assert.equal(buildExtendedTrainingLaneRequest(trainerCommands.trainingReflect, { cardId: "c1", handoffId: "h1", reflection: "ok" }, "s1", "r7", "en-US").body.op, "reflect");
  assert.equal(buildExtendedTrainingLaneRequest(trainerCommands.trainingAttemptRecover, { cardId: "c1" }, "s1", "r8", "en-US").body.op, "recover");
  assert.equal(buildExtendedTrainingLaneRequest(trainerCommands.trainingAttemptClose, { attemptId: "a1" }, "s1", "r9", "en-US").body.op, "close");

  const reset = buildExtendedTrainingLaneRequest(TRAINING_RESET_COMMAND, { includeReviews: true }, "s1", "r10", "zh-CN");
  assert.deepEqual({ op: reset.body.op, include_reviews: reset.body.include_reviews }, { op: "reset_training", include_reviews: true });
  assert.equal(buildExtendedTrainingLaneRequest(TRAINING_REVIEWS_CLEAR_COMMAND, {}, "s1", "r11", "zh-CN").body.op, "clear_reviews");

  assert.equal(buildPlanLaneRequest(PLAN_CLEAR_COMMAND, { reason: "reset" }, "s1", null, "zh-CN").body.op, "clear");
  const freeze = buildPlanLaneRequest("plan/freeze", { frozen: true }, "s1", { plan: { id: "plan-9", revision: 4 } }, "en-US");
  assert.deepEqual({ op: freeze.body.op, plan_id: freeze.body.plan_id, frozen: freeze.body.frozen, expected_revision: freeze.body.expected_revision }, { op: "update", plan_id: "plan-9", frozen: true, expected_revision: 4 });
});

test("chromeSidePanelTransport clears staged selection on switch to chrome:// and handles telemetry quietly", async () => {
  const { createChromeSidePanelTransport } = await loadWebview("src/lib/chromeSidePanelTransport.ts");
  const { trainerCommands } = await loadWebview("../../shared/src/commands.ts");

  let tabActivatedListener;
  let windowFocusListener;
  let activeTab = { id: 10, windowId: 1, url: "https://example.com/article", title: "Article" };
  const fetchedUrls = [];
  const emitted = [];
  const originalChrome = global.chrome;
  global.chrome = {
    tabs: {
      query: async () => (activeTab ? [activeTab] : []),
      onActivated: { addListener: (fn) => { tabActivatedListener = fn; }, removeListener: () => {} },
      onUpdated: { addListener: () => {}, removeListener: () => {} },
    },
    windows: {
      WINDOW_ID_NONE: -1,
      onFocusChanged: { addListener: (fn) => { windowFocusListener = fn; }, removeListener: () => {} },
    },
    storage: { onChanged: { addListener: () => {}, removeListener: () => {} } },
    runtime: { onMessage: { addListener: () => {}, removeListener: () => {} } },
  };

  try {
    const transport = createChromeSidePanelTransport({
      enableEventStream: false,
      platform: {
        storageGet: async () => ({
          "trainerCapture.baseUrl": "http://127.0.0.1:47123",
          "trainerCapture.credential": "tok-1",
          "trainerCapture.workspaceId": "ws-1",
          "trainerCapture.workspaceName": "Demo",
        }),
        storageSet: async () => {},
        queryActiveTab: async () => activeTab,
        sendRuntimeMessage: async (msg) => {
          if (msg.type === "trainer:take-pending-question") {
            return { question: { selection: "Secret from Tab A", url: "https://example.com/article", title: "Article" } };
          }
          return msg.type === "trainer:browser-home" ? {} : { ok: true };
        },
        fetchFn: async (url) => {
          fetchedUrls.push(String(url));
          if (String(url).includes("/v1/learning/state?kind=telemetry_status")) return { ok: true, status: 200, json: async () => ({ opt_in: true }) };
          return { ok: true, status: 200, json: async () => ({ session_id: "sess-1", conversation: [], workspace_provider: { configured: true } }) };
        },
      },
    });
    const unsubscribe = transport.subscribe((msg) => emitted.push(msg));
    transport.postMessage({ type: "request/bootstrap" });
    await new Promise((r) => setTimeout(r, 30));

    activeTab = { id: 11, windowId: 1, url: "chrome://settings", title: "Settings" };
    assert.equal(typeof tabActivatedListener, "function");
    assert.equal(typeof windowFocusListener, "function");
    tabActivatedListener();
    await new Promise((r) => setTimeout(r, 20));
    const lastCtx = emitted.filter((m) => m.type === "ui/pageContext").at(-1);
    assert.equal(lastCtx.payload.selection, undefined, "Tab A selection must not leak onto chrome://settings");
    assert.equal(lastCtx.payload.url, "");

    emitted.length = 0;
    transport.postMessage({ type: "command/execute", payload: { commandId: trainerCommands.refreshTelemetryStatus } });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(fetchedUrls.some((u) => u.includes("/v1/learning/state?kind=telemetry_status")));
    assert.equal(emitted.some((m) => m.type === "operation/status" && m.payload.tone === "error"), false);
    assert.ok(emitted.find((m) => m.type === "state/patch" && m.payload.telemetryOptIn === true));
    unsubscribe();
  } finally {
    global.chrome = originalChrome;
  }
});

test("applyHostMessageToStores never resurrects ghost training card when bootstrap clears training state", async () => {
  const {
    applyHostMessageToStores,
    composeBootstrapData,
    resetAllWorkbenchStores,
    useTrainingStore,
    useWorkspaceStore,
  } = await loadWebview("src/stores/index.ts");
  resetAllWorkbenchStores();
  useWorkspaceStore.setState({
    activeView: "coach",
    learningDrawerOpen: true,
    learningSection: "practice",
  });
  useTrainingStore.setState({
    trainingRestoreContext: { target: "next_hop", cardId: "ghost-card" },
    trainingReviewQueueRequested: true,
    workspaceTrainingState: {
      selectedCardId: "ghost-card",
      selectedCardTitle: "Old Ghost Practice",
      latestTrainingNextHop: { targetId: "ghost-card", cardTitle: "Old Ghost Practice", cardType: "practice" },
    },
  });

  applyHostMessageToStores({
    type: "bootstrap",
    payload: {
      workspaceId: "ws-1",
      workspaceName: "Demo",
      sessionLabel: "sess-1",
      hasFormalPlan: false,
      conversation: [],
      resources: [],
      memory: { dueReviews: [], workspace: { workspaceId: "ws-1" } },
      workspaceTrainingState: { selectedCardId: undefined, trainingCardCandidates: [] },
    },
  });

  const data = composeBootstrapData();
  const training = useTrainingStore.getState();
  assert.equal(data.workspaceTrainingState?.selectedCardId, undefined, "cleared training state must not resurrect ghost card");
  assert.equal(training.trainingRestoreContext, undefined, "cleared training state must retire stale restore context");
  assert.equal(training.trainingReviewQueueRequested, false, "empty due reviews must dismiss review queue");
});

test("browser extension content-selection redacts editable editors and pdf-float supports dismiss + error reset", () => {
  const sharedSrc = fs.readFileSync(path.join(repoRoot, "browser-extension/shared.js"), "utf8");
  const sharedCtx = { self: {}, URL };
  vm.runInNewContext(sharedSrc, sharedCtx, { filename: "browser-extension/shared.js" });
  const TC = sharedCtx.self.TrainerCapture;
  assert.equal(TC.httpUrlOnly("https://chromewebstore.google.com/detail/abc"), false);
  assert.equal(TC.httpUrlOnly("https://chrome.google.com/webstore/detail/abc"), false);
  assert.equal(TC.httpUrlOnly("https://docs.python.org/3/"), true);
  for (const locale of ["zh-CN", "en-US", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "pt-BR"]) {
    assert.equal(/http\/https/i.test(TC.copyFor(locale).captureNoUrl), false, `jargon in ${locale} captureNoUrl`);
  }

  const selSrc = fs.readFileSync(path.join(repoRoot, "browser-extension/content-selection.js"), "utf8");
  let onMsgListener;
  const winListeners = new Map();
  class FakeElement {
    constructor(tag, selMatch) { this.tagName = tag; this._sel = selMatch; }
    closest(s) { return this._sel && s.includes(this._sel) ? this : null; }
  }
  const monacoEl = new FakeElement("DIV", ".monaco-editor");
  const selCtx = {
    Element: FakeElement,
    window: {
      location: { href: "https://github.com/org/repo/pull/1" },
      getSelection: () => ({ toString: () => "draft secret", rangeCount: 1, getRangeAt: () => ({ commonAncestorContainer: monacoEl }) }),
      addEventListener: (t, fn) => winListeners.set(t, fn),
      removeEventListener: () => {},
    },
    document: {
      contentType: "text/html",
      visibilityState: "visible",
      title: "PR #1",
      activeElement: monacoEl,
      body: { innerText: "Visible PR content" },
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    chrome: {
      runtime: {
        sendMessage: (_m, cb) => { if (cb) cb(); },
        onMessage: { addListener: (fn) => { onMsgListener = fn; } },
      },
    },
    setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(selSrc, selCtx, { filename: "browser-extension/content-selection.js" });
  let response;
  onMsgListener({ type: "trainer:read-page-context", expectedUrl: "https://github.com/org/repo/pull/1" }, {}, (r) => { response = r; });
  assert.equal(response.selection, "", "Monaco editor selection must be redacted on read-page-context");
  assert.equal(typeof winListeners.get("popstate"), "function");

  const pdfSrc = fs.readFileSync(path.join(repoRoot, "browser-extension/pdf-float.js"), "utf8");
  const buttons = [];
  const spans = [];
  const timers = [];
  let removed = false;
  const pdfCtx = {
    navigator: { language: "en-US" },
    location: { href: "https://arxiv.org/pdf/2409.18869.pdf" },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    clearTimeout: () => {},
    document: {
      contentType: "application/pdf",
      title: "Paper",
      getElementById: () => null,
      body: { appendChild: () => {} },
      createElement: (tag) => {
        const el = {
          tagName: tag.toUpperCase(),
          style: {},
          textContent: "",
          disabled: false,
          attrs: {},
          setAttribute: (k, v) => { el.attrs[k] = v; },
          addEventListener: (ev, fn) => { if (ev === "click") el._click = fn; },
          click: () => el._click?.(),
          appendChild: () => {},
          remove: () => { removed = true; },
        };
        if (tag === "button") buttons.push(el);
        if (tag === "span") spans.push(el);
        return el;
      },
    },
    chrome: { runtime: { sendMessage: (_m, cb) => cb({ status: "failed" }) } },
  };
  vm.runInNewContext(pdfSrc, pdfCtx, { filename: "browser-extension/pdf-float.js" });
  assert.equal(buttons.length, 3, "must preserve 3 button elements for Save PDF + Ask Coach + Screenshot");
  assert.equal(spans.length, 1, "expected accessible dismiss control span");
  assert.equal(spans[0].attrs.role, "button");
  buttons[0].click();
  assert.equal(buttons[0].textContent, "Retry save");
  assert.ok(timers.length >= 1, "expected auto-reset timer on transient failure");
  timers[timers.length - 1]();
  assert.equal(buttons[0].textContent, "Save PDF");
  spans[0].click();
  assert.equal(removed, true, "dismiss control must remove floating PDF bar");
});
