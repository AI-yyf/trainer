'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const webviewNodeModules = path.resolve(__dirname, '..', 'webview', 'node_modules');
const typescript = require(path.join(webviewNodeModules, 'typescript'));
const { parseHTML } = require('linkedom');

function createTestDocument(html = '<!doctype html><html><body></body></html>') {
  const { document } = parseHTML(html);
  const templateProto = Object.getPrototypeOf(document.createElement('template'));
  const chain = [];
  for (let proto = templateProto; proto; proto = Object.getPrototypeOf(proto)) {
    chain.push(proto);
  }
  const parsedInnerHTML = chain
    .map((proto) => Object.getOwnPropertyDescriptor(proto, 'innerHTML'))
    .find((descriptor) => descriptor && typeof descriptor.set === 'function');
  if (parsedInnerHTML?.set) {
    Object.defineProperty(templateProto, 'innerHTML', {
      configurable: true,
      get() {
        return Array.from(this.content.childNodes)
          .map((node) => (node.nodeType === 1 ? node.outerHTML : node.textContent))
          .join('');
      },
      set(value) {
        parsedInnerHTML.set.call(this, value);
      },
    });
  }
  return document;
}

for (const ext of ['.ts', '.tsx']) {
  if (!require.extensions[ext]) {
    require.extensions[ext] = (mod, filename) => {
      const { outputText } = typescript.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: {
          module: typescript.ModuleKind.CommonJS,
          target: typescript.ScriptTarget.ES2020,
          jsx: typescript.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
        fileName: filename,
      });
      mod._compile(outputText, filename);
    };
  }
}

const webviewSrc = path.resolve(__dirname, '..', 'webview', 'src');
const { consumeSseFrames } = require(path.join(webviewSrc, 'lib', 'chromeSidePanelHelpers.ts'));
const {
  settleRunningToolActivities,
  mergeTurnReasoningSegments,
  applyStreamReasoningToSlice,
  buildSettledStreamingParts,
} = require(path.join(webviewSrc, 'app', 'streamingTimelineReducer.ts'));
const {
  prepareCoachMarkdown,
  inspectTailCodeFence,
} = require(path.join(webviewSrc, 'components', 'coach', 'coachMarkdownPrepare.ts'));
const { rehypeChatScripts } = require(path.join(webviewSrc, 'lib', 'rehypeChatScripts.ts'));
const { sanitizePreviewHtml } = require(path.join(webviewSrc, 'lib', 'htmlSanitizer.ts'));
const { hasCoachToolResultFailure } = require(
  path.join(webviewSrc, 'components', 'coach', 'coachToolResultCopy.ts'),
);
const {
  extractCoachInlineCards,
  cardIdFromToolActivity,
} = require(path.join(webviewSrc, 'components', 'coach', 'CoachInlineCardStrip.tsx'));
const { resolveMermaidTheme } = require(path.join(webviewSrc, 'lib', 'mermaidDiagram.ts'));

const streamingModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'session',
  'streaming.js',
);

function createStreamingTestContext(fetchSSEImpl, extra = {}) {
  let streamingState = {
    isStreaming: false,
    streamedContent: '',
    streamedReasoning: '',
    agentActivity: [],
  };
  const postedMessages = [];
  let memoryRefreshCalls = 0;

  const providerConfig = {
    configured: true,
    name: 'Local Compatible',
    baseUrl: 'http://localhost:1234/v1',
    model: 'demo-model',
    protocol: 'openai_chat_completions_compatible',
    apiKeyConfigured: true,
    capabilities: { chat: true, responses: true, vision: false, embeddings: false, tools: true, jsonSchema: false, streaming: true },
    availableModels: ['demo-model'],
    resolvedModel: 'demo-model',
    modelListStatus: 'ready',
    lastTestResult: {
      ok: true,
      status: 'connected',
      detail: 'ok',
      checkedAt: new Date().toISOString(),
      providerName: 'Local Compatible',
      baseUrl: 'http://localhost:1234/v1',
      model: 'demo-model',
      protocol: 'openai_chat_completions_compatible',
      responseLanguage: 'en-US',
      capabilityEvidence: [{ name: 'streaming', declared: true, observed: true, state: 'verified' }],
      streamingReady: true,
      streamProbeStatus: 'verified',
    },
  };

  const context = {
    trainerWorkspace: { getRoot: () => '/tmp/ws' },
    trustGuard: { ensureTrusted: async () => true },
    providerStore: {
      getConfig: () => ({
        name: 'Local Compatible',
        protocol: 'openai_chat_completions_compatible',
        baseUrl: 'http://localhost:1234/v1',
        model: 'demo-model',
      }),
      getApiKey: async () => 'sk-test-123',
    },
    sidecarManager: {
      getStatus: () => ({ lifecycle: 'ready', port: 43210 }),
      ensureRunning: async () => ({ lifecycle: 'ready', port: 43210 }),
    },
    sidecarClient: {
      fetchSSE: fetchSSEImpl,
      postJson: async () => ({ ok: true }),
      getJson: async (_port, route) => {
        if (String(route).includes('/v1/learning/memory?view=summary')) {
          memoryRefreshCalls += 1;
          return { summary: {}, training_state: {} };
        }
        return {};
      },
    },
    outputChannel: { appendLine: () => {} },
    getHostState: () => ({
      sessionId: 'sess-1',
      workspace: {
        workspaceId: 'ws-test',
        workspaceFolder: '/tmp/ws',
        trusted: true,
        remoteName: '',
      },
      bootstrap: {
        workspaceId: 'ws-test',
        sessionId: 'sess-1',
        conversation: [],
        sessionHistory: [],
        messages: [],
        resources: [],
        plan: { id: 'plan-1', frozen: false, stages: [], title: 'Plan', cadence: '', summary: '' },
        profile: { focusAreas: [], goals: [], learnerName: 'Test', weeklyHours: 4, preferredStyle: 'guided', answerPolicy: 'coach-first' },
        evaluation: { checks: [] },
        providerConfig,
        memory: { weakSpots: [], recentWins: [], reviewSummary: '', reviewRhythm: '', dueReviews: [], teachingObservations: [], memoryEvidence: [] },
      },
      streamingState,
    }),
    getSessionId: () => 'sess-1',
    setSessionId: async () => {},
    getStreamingState: () => streamingState,
    setStreamingState: async (next) => {
      streamingState = next;
    },
    patchWorkbenchData: async () => {},
    workbench: {
      postMessage: async (msg) => {
        if (extra.postMessageDelayMs) {
          await new Promise((resolve) => setTimeout(resolve, extra.postMessageDelayMs));
        }
        postedMessages.push(msg);
      },
      syncState: async () => {},
    },
  };

  return {
    context,
    postedMessages,
    getStreamingState: () => streamingState,
    getMemoryRefreshCalls: () => memoryRefreshCalls,
  };
}

test('streaming.ts: serializes chunk/tool ordering, ignores [DONE], settles cancelled tools, refreshes cards', async () => {
  const { sendStreamMessageCommand } = loadWithVscodeMock(streamingModulePath, {
    window: { activeTextEditor: undefined },
  });

  const { context, postedMessages, getStreamingState, getMemoryRefreshCalls } =
    createStreamingTestContext(async function* () {
      yield { event: 'message', data: JSON.stringify({ chunk: 'Part 1 ' }) };
      yield { event: 'message', data: '[DONE]' };
      yield { event: 'message', data: '{"truncated": true' };
      yield {
        event: 'tool_call',
        data: JSON.stringify({
          id: 'tc-card',
          name: 'manage_learning_task',
          arguments: { action: 'create_review_card', title: 'TCP Handshake' },
          step: 0,
        }),
      };
      yield {
        event: 'tool_result',
        data: JSON.stringify({
          id: 'tc-card',
          name: 'manage_learning_task',
          ok: true,
          result: { ok: true, card_created: true, card_id: 'card-1', card_type: 'flash' },
          step: 0,
        }),
      };
      yield {
        event: 'tool_call',
        data: JSON.stringify({
          id: 'tc-cancelled',
          name: 'library_exec',
          arguments: { command: 'pytest' },
          step: 0,
        }),
      };
      yield {
        event: 'tool_result',
        data: JSON.stringify({
          id: 'tc-cancelled',
          name: 'library_exec',
          ok: false,
          result: { ok: false, cancelled: true, skipped: true },
          step: 0,
        }),
      };
      yield {
        event: 'tool_call',
        data: JSON.stringify({
          id: 'tc-orphan',
          name: 'library_read',
          arguments: { path: 'notes.md' },
          step: 1,
        }),
      };
      yield {
        event: 'complete',
        data: JSON.stringify({
          tokens: 3,
          response: {
            session_id: 'sess-1',
            reply: { id: 'a-1', role: 'assistant', content: 'Part 1 done.', metadata: {} },
            snapshot: {
              session_id: 'sess-1',
              messages: [],
              memory: {},
              plan: { id: 'plan-1', title: 'Plan', frozen: false, stages: [] },
            },
            suggested_actions: [],
          },
        }),
      };
    });

  const res = await sendStreamMessageCommand(context, {
    text: 'Make a review card',
    responseLanguage: 'en-US',
    includeCurrentFile: false,
  });
  assert.equal(res.ok, true);

  const chunkIdx = postedMessages.findIndex((m) => m.type === 'stream/chunk');
  const firstToolIdx = postedMessages.findIndex((m) => m.type === 'stream/tool_call');
  const completeIdx = postedMessages.findIndex((m) => m.type === 'stream/complete');
  assert.ok(chunkIdx >= 0 && firstToolIdx > chunkIdx && completeIdx > firstToolIdx);

  const combinedChunks = postedMessages
    .filter((m) => m.type === 'stream/chunk')
    .map((m) => m.payload.chunk)
    .join('');
  assert.equal(combinedChunks, 'Part 1 ');
  assert.ok(!combinedChunks.includes('[DONE]'));
  assert.ok(!combinedChunks.includes('truncated'));

  const finalState = getStreamingState();
  const cancelledTool = finalState.agentActivity.find((a) => a.id === 'tc-cancelled');
  const orphanTool = finalState.agentActivity.find((a) => a.id === 'tc-orphan');
  assert.equal(cancelledTool?.status, 'skipped');
  assert.equal(orphanTool?.status, 'succeeded');
  assert.equal(
    finalState.agentActivity.some((a) => a.status === 'running'),
    false,
  );
  assert.ok(getMemoryRefreshCalls() >= 1, 'card-mutating tool should trigger summary refresh');
});

test('streaming.ts: cancelStreamMessageCommand preserves unflushed chunks and settles running tools', async () => {
  const { sendStreamMessageCommand, cancelStreamMessageCommand } = loadWithVscodeMock(
    streamingModulePath,
    {
      window: { activeTextEditor: undefined },
    },
  );

  let releaseWait;
  let startedTool;
  const toolStartedPromise = new Promise((resolve) => {
    startedTool = resolve;
  });

  const { context, postedMessages, getStreamingState } = createStreamingTestContext(
    async function* (_port, _path, _body, opts) {
      yield { event: 'message', data: JSON.stringify({ chunk: 'First frame.' }) };
      yield { event: 'message', data: JSON.stringify({ chunk: ' Buffered tail.' }) };
      yield {
        event: 'tool_call',
        data: JSON.stringify({ id: 'tc-live', name: 'project_verify', arguments: {}, step: 0 }),
      };
      startedTool();
      await new Promise((resolve) => {
        releaseWait = resolve;
        opts?.signal?.addEventListener('abort', resolve, { once: true });
      });
    },
  );

  const runPromise = sendStreamMessageCommand(context, {
    text: 'Check code',
    responseLanguage: 'en-US',
    includeCurrentFile: false,
  });

  await Promise.race([
    toolStartedPromise,
    runPromise.then((early) => {
      throw new Error(`Stream ended before tool started: ${JSON.stringify(early)}`);
    }),
  ]);
  const cancelRes = await cancelStreamMessageCommand(context, {});
  assert.equal(cancelRes.ok, true);
  releaseWait?.();
  await runPromise;

  const cancelledEvent = postedMessages.find((m) => m.type === 'stream/cancelled');
  assert.ok(cancelledEvent);
  assert.equal(cancelledEvent.payload.partialContent, 'First frame. Buffered tail.');
  const finalState = getStreamingState();
  assert.equal(finalState.isStreaming, false);
  assert.equal(finalState.agentActivity[0]?.status, 'skipped');
});

test('consumeSseFrames: handles split UTF-8, split CRLF, trailing EOF frame, and releases lock', async () => {
  const encoder = new TextEncoder();
  const full = Buffer.from(
    'event: message\r\ndata: {"chunk":"你好"}\r\n\r\nevent: complete\r\ndata: {"ok":true}',
    'utf8',
  );
  // Split right inside multi-byte UTF-8 and right between \r and \n.
  const crIdx = full.indexOf(0x0d);
  const chunks = [
    new Uint8Array(full.subarray(0, crIdx + 1)),
    new Uint8Array(full.subarray(crIdx + 1, crIdx + 10)),
    new Uint8Array(full.subarray(crIdx + 10)),
  ];
  let idx = 0;
  let lockReleased = false;
  const fakeBody = {
    getReader() {
      return {
        async read() {
          if (idx >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[idx++] };
        },
        releaseLock() {
          lockReleased = true;
        },
      };
    },
  };

  const frames = [];
  await consumeSseFrames(fakeBody, (frame) => {
    frames.push(frame);
  });
  assert.equal(lockReleased, true);
  assert.equal(frames.length, 2);
  assert.ok(frames[0].includes('你好'));
  assert.ok(frames[1].includes('event: complete'));
});

test('streamingTimelineReducer: settles running tools, preserves segment metadata, builds handoff parts', () => {
  const settled = settleRunningToolActivities(
    [
      { id: '1', name: 'library_read', status: 'running' },
      { id: '2', name: 'project_verify', status: 'succeeded' },
    ],
    'skipped',
  );
  assert.equal(settled[0].status, 'skipped');
  assert.equal(settled[1].status, 'succeeded');

  const merged = mergeTurnReasoningSegments(
    [{ step: 0, text: 'short', startedAt: 1000, durationMs: 300 }],
    [{ step: 0, text: 'short and longer' }],
  );
  assert.equal(merged[0].startedAt, 1000);
  assert.equal(merged[0].durationMs, 300);
  assert.equal(merged[0].text, 'short and longer');

  const baseSlice = {
    streamedContent: '',
    streamedReasoning: 'step0',
    reasoningStartedAt: 1000,
    reasoningDurationMs: 200,
    reasoningSegments: [{ step: 0, text: 'step0', startedAt: 1000, durationMs: 200 }],
    agentStep: 1,
    agentActivity: [],
  };
  const step1Start = applyStreamReasoningToSlice(
    baseSlice,
    { delta: 'step1 ', step: 1 },
    'msg-1',
    9850,
  );
  const nextSlice = applyStreamReasoningToSlice(
    step1Start,
    { delta: 'end', step: 1 },
    'msg-1',
    10_000,
  );
  assert.equal(nextSlice.reasoningDurationMs, 350);

  const parts = buildSettledStreamingParts({
    reasoningSegments: nextSlice.reasoningSegments,
    streamedReasoning: nextSlice.streamedReasoning,
    reasoningDurationMs: 350,
    processNotes: [{ step: 0, text: 'Inspecting files' }],
    agentActivity: [
      {
        id: 't1',
        name: 'manage_learning_task',
        status: 'running',
        args: { action: 'create_review_card' },
        result: { ok: true, card_created: true, card_id: 'c-9', card_type: 'flash', title: 'AVL' },
      },
    ],
    cancelled: false,
  });
  assert.equal(parts.some((p) => p.type === 'reasoning'), true);
  assert.equal(parts.some((p) => p.type === 'process_note'), true);
  const tc = parts.find((p) => p.type === 'tool_call');
  const tr = parts.find((p) => p.type === 'tool_result');
  assert.equal(tc?.status, 'completed');
  assert.equal(tr?.callId, 't1');
});

test('coachMarkdownPrepare: escapes currency and env-var dollars, keeps real math, neutralizes unclosed streaming math', () => {
  assert.equal(
    prepareCoachMarkdown('The price rose from $5 to $10 today.'),
    'The price rose from \\$5 to $10 today.',
  );
  assert.equal(
    prepareCoachMarkdown('Costs $100/month or $1,000/year.'),
    'Costs \\$100/month or $1,000/year.',
  );
  assert.equal(
    prepareCoachMarkdown('Set $PATH and $HOME in bash.'),
    'Set \\$PATH and $HOME in bash.',
  );
  assert.equal(
    prepareCoachMarkdown('Compute $2 + 3 = 5$ and $x^2 + y^2 = r^2$ for set $S$.'),
    'Compute $2 + 3 = 5$ and $x^2 + y^2 = r^2$ for set $S$.',
  );
  assert.equal(
    prepareCoachMarkdown('```\n$5 to $10\n```'),
    '```\n$5 to $10\n```',
  );

  const unclosedDisplay = prepareCoachMarkdown('Intro\n$$\n\\frac{a}{b', { streaming: true });
  assert.ok(unclosedDisplay.includes('\\$\\$'));
  const closedDisplay = prepareCoachMarkdown('Intro\n$$\n\\frac{a}{b}\n$$', { streaming: true });
  assert.ok(!closedDisplay.includes('\\$\\$') && closedDisplay.includes('$$'));

  assert.deepEqual(inspectTailCodeFence('```mermaid\ngraph TD\n  A --> B'), {
    inFence: true,
    fenceLang: 'mermaid',
  });
  assert.deepEqual(inspectTailCodeFence('```mermaid\ngraph TD\n  A --> B\n```'), {
    inFence: false,
    fenceLang: '',
  });
});

test('rehypeChatScripts: transforms single scripts without corrupting strikethrough or links', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'p',
        properties: {},
        children: [{ type: 'text', value: 'Water H~2~O, x^2^, keep ~~strike~~ and ^^raw^^.' }],
      },
      {
        type: 'element',
        tagName: 'a',
        properties: { href: 'https://example.com/~user~' },
        children: [{ type: 'text', value: '~user~' }],
      },
    ],
  };
  rehypeChatScripts()(tree);
  const pChildren = tree.children[0].children;
  assert.equal(pChildren.some((n) => n.type === 'element' && n.tagName === 'sub'), true);
  assert.equal(pChildren.some((n) => n.type === 'element' && n.tagName === 'sup'), true);
  const plainText = pChildren
    .filter((n) => n.type === 'text')
    .map((n) => n.value)
    .join('');
  assert.ok(plainText.includes('~~strike~~'));
  assert.ok(plainText.includes('^^raw^^'));
  assert.equal(tree.children[1].children[0].type, 'text');
  assert.equal(tree.children[1].children[0].value, '~user~');
});

test('htmlSanitizer: fails closed on invalid URLs and hardens external links', () => {
  const prevDocument = globalThis.document;
  globalThis.document = createTestDocument();
  try {
    const clean = sanitizePreviewHtml(
      '<a href="https://example.com/docs">Docs</a><a href="http://[invalid">Bad</a><a href="javascript:alert(1)">XSS</a>',
    );
    assert.ok(clean.includes('target="_blank"'));
    assert.ok(clean.includes('rel="noopener noreferrer"'));
    assert.ok(!clean.includes('http://[invalid'));
    assert.ok(!clean.includes('javascript:'));
  } finally {
    globalThis.document = prevDocument;
  }
});

test('coachToolResultCopy & CoachInlineCardStrip: cancelled tools non-failing, cards extracted & deduplicated', () => {
  assert.equal(hasCoachToolResultFailure(undefined, { ok: false, cancelled: true }), false);
  assert.equal(hasCoachToolResultFailure(undefined, { ok: false, skipped: true }), false);
  assert.equal(hasCoachToolResultFailure(undefined, { ok: false, error: 'timeout' }), true);

  const parts = [
    {
      type: 'tool_result',
      callId: 'c1',
      name: 'manage_learning_task',
      result: {
        ok: true,
        action: 'create_review_card',
        card_created: true,
        card_id: 'rev-1',
        card_type: 'flash',
        card: {
          cardId: 'rev-1',
          cardType: 'flash',
          title: 'HTTP Idempotency',
          question: 'Which HTTP methods are idempotent?',
          options: ['GET', 'POST', 'PUT', 'DELETE'],
        },
      },
    },
    {
      type: 'tool_result',
      callId: 'c2',
      name: 'manage_learning_task',
      result: {
        ok: true,
        action: 'create_review_card',
        card_created: true,
        card_id: 'rev-1',
        card_type: 'flashcard',
        title: 'Duplicate alias',
      },
    },
    {
      type: 'tool_result',
      callId: 'c3',
      name: 'manage_learning_task',
      result: {
        ok: true,
        action: 'create_practice_card',
        card_created: true,
        card_id: 'prac-2',
        card_type: 'practice',
        title: 'Implement LRU Cache',
        deliverable: 'Write O(1) get/put methods',
      },
    },
    {
      type: 'tool_result',
      callId: 'c4',
      name: 'manage_learning_task',
      result: { ok: false, cancelled: true, card_id: 'ignored-cancel' },
    },
  ];
  const cards = extractCoachInlineCards(parts, 'en-US');
  assert.equal(cards.length, 2);
  assert.equal(cards[0].cardId, 'rev-1');
  assert.equal(cards[0].cardType, 'flash');
  assert.equal(cards[0].meta, '4 choices');
  assert.equal(cards[1].cardId, 'prac-2');
  assert.equal(cards[1].cardType, 'practice');

  assert.equal(
    cardIdFromToolActivity({ id: 'a1', name: 'manage_learning_task', status: 'succeeded', result: { ok: true, card_id: 'rev-1' } }),
    'rev-1',
  );
  assert.equal(
    cardIdFromToolActivity({ id: 'a2', name: 'manage_learning_task', status: 'skipped', result: { ok: false, cancelled: true, card_id: 'rev-1' } }),
    undefined,
  );
});

test('mermaidDiagram & code-block CSS: theme fallback and wrapped min-width override', () => {
  const { document } = parseHTML('<!doctype html><html data-vscode-theme-kind="vscode-light"><body></body></html>');
  assert.equal(resolveMermaidTheme(document), 'default');
  document.documentElement.dataset.theme = 'dark';
  assert.equal(resolveMermaidTheme(document), 'dark');

  const css = fs.readFileSync(
    path.join(webviewSrc, 'styles', 'primitives', 'code-block.css'),
    'utf8',
  );
  assert.match(css, /\.code-block-wrapper\.is-wrapped[\s\S]*min-width:\s*0;/);
});
