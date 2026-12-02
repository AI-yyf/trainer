'use strict';

/**
 * Wave 5 frontend & host regression tests:
 *  - useWorkbenchState: preserves live streamedReasoning & merges agentActivity by id
 *    (terminal status beats `running` even when array lengths match) across mid-stream
 *    `state/patch` generation bumps on the same workspaceId + sessionId; adopts messageId
 *    on optimistic streams before `stream/start`.
 *  - CoachMessageBubble: hides raw `citation` parts (zero `¶h9@131` stacks) and renders
 *    live post-tools working indicator (`coach-working--post-tools`) between steps.
 *  - CoachMessageParts (`sanitizeCitationDisplay` + `CitationPartView`): strips raw
 *    `¶h9@131` chunk anchors, internal `/sandboxes/context-...` paths, and `rv-...` /
 *    `citation:...` UUIDs from labels & tooltips.
 *  - ResourcesWorkbenchView: unified library view with zero `原始资料 / 备课讲稿 / 个人笔记`
 *    provenance filter pills and zero ResearchBriefLibrary clutter block.
 *  - ThinkingIntensitySlider: shared 6-stop accessible range slider + active readout.
 *  - Host command `trainer.browser.openLoginProfile`: registered & calls `POST /browser/profile/open`.
 */

const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');

const {
  React,
  renderToStaticMarkup,
  loadWebviewModule,
  withFakeWindow,
} = require('./helpers/loadWebviewModule');
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = path.resolve(__dirname, '..', '..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');
const webviewSrcRoot = path.join(webviewRoot, 'src');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const { buildSync } = webviewRequire('esbuild');

function loadCombinedWebviewExports(entrySource, vscodeMock = {}) {
  const filename = path.join(webviewSrcRoot, '__wave5_test_entry__.tsx');
  const { outputFiles } = buildSync({
    stdin: {
      contents: entrySource,
      resolveDir: webviewSrcRoot,
      sourcefile: filename,
      loader: 'tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
    logLevel: 'silent',
    tsconfig: path.join(webviewRoot, 'tsconfig.json'),
    external: ['vscode', 'react', 'react-dom', 'react/jsx-runtime', '*?worker&inline'],
    loader: { '.svg': 'text', '.png': 'text', '.json': 'json' },
  });
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(webviewSrcRoot);
  const requireModule = mod.require.bind(mod);
  mod.require = (id) => {
    if (id === 'vscode') return vscodeMock;
    if (id.endsWith('?url') || id.endsWith('?raw')) return id;
    return requireModule(id);
  };
  mod._compile(outputFiles[0].text, filename);
  return mod.exports;
}

test('mergeAgentActivities merges by id so terminal status beats running even at equal lengths', () => {
  withFakeWindow(() => {
    const { mergeAgentActivities } = loadWebviewModule('app/useWorkbenchState.ts', { cache: false });

    // Current has terminal succeeded; lagging incoming has equal-length running -> keep succeeded + result.
    const keptSucceeded = mergeAgentActivities(
      [
        {
          id: 'tool-1',
          name: 'project_read',
          status: 'succeeded',
          args: { path: 'src/app.py' },
          result: { ok: true, line_count: 42 },
          step: 1,
        },
      ],
      [
        {
          id: 'tool-1',
          name: 'project_read',
          status: 'running',
          args: { path: 'src/app.py' },
          step: 1,
        },
      ],
    );
    assert.equal(keptSucceeded.length, 1);
    assert.equal(keptSucceeded[0].status, 'succeeded');
    assert.deepEqual(keptSucceeded[0].result, { ok: true, line_count: 42 });

    // Current is still running; incoming has terminal failed -> upgrade to failed while preserving args.
    const upgradedFailed = mergeAgentActivities(
      [
        {
          id: 'tool-2',
          name: 'web_fetch',
          status: 'running',
          args: { action: 'search', query: 'Emu3' },
          step: 2,
        },
      ],
      [
        {
          id: 'tool-2',
          name: 'web_fetch',
          status: 'failed',
          result: { ok: false, error: 'timeout' },
          step: 2,
        },
      ],
    );
    assert.equal(upgradedFailed.length, 1);
    assert.equal(upgradedFailed[0].status, 'failed');
    assert.deepEqual(upgradedFailed[0].args, { action: 'search', query: 'Emu3' });
    assert.deepEqual(upgradedFailed[0].result, { ok: false, error: 'timeout' });

    // Multi-step order preservation & skipped terminal precedence.
    const multi = mergeAgentActivities(
      [
        { id: 't1', name: 'project_read', status: 'succeeded', step: 1 },
        { id: 't2', name: 'library_read', status: 'skipped', step: 2 },
      ],
      [
        { id: 't2', name: 'library_read', status: 'running', step: 2 },
        { id: 't3', name: 'web_fetch', status: 'running', step: 3 },
      ],
    );
    assert.deepEqual(
      multi.map((item) => [item.id, item.status]),
      [
        ['t1', 'succeeded'],
        ['t2', 'skipped'],
        ['t3', 'running'],
      ],
    );
  });
});

test('useWorkbenchState preserves live streamedReasoning and terminal agentActivity across same-session generation bumps', () => {
  withFakeWindow(() => {
    const { useWorkbenchState } = loadWebviewModule('app/useWorkbenchState.ts', { cache: false });
    const store = useWorkbenchState;

    // 1. Hydrate initial versioned scope (generation=1, revision=1).
    store.getState().applyHostMessage({
      type: 'bootstrap',
      sync: {
        generation: 1,
        revision: 1,
        baseRevision: 0,
        messageId: 'sync-boot-1',
        workspaceId: 'ws-w5',
        sessionId: 'sess-w5',
      },
      payload: {
        workspaceName: 'Wave 5 WS',
        sessionLabel: 'Session 1',
        memory: { workspace: { workspaceId: 'ws-w5' } },
        conversation: [{ id: 'u1', role: 'user', body: 'Check Emu3 tokenizer', timestamp: '12:00' }],
        streamingState: { isStreaming: false },
      },
    });

    // 2. Optimistic stream starts and receives stream/reasoning before stream/start arrives.
    store.getState().beginOptimisticStream();
    store.getState().applyHostMessage({
      type: 'stream/reasoning',
      payload: { messageId: 'msg-w5-1', delta: 'Step 1: inspect tokenizer boundaries.' },
    });
    assert.equal(store.getState().streaming.isStreaming, true);
    assert.equal(store.getState().streaming.streamMessageId, 'msg-w5-1');
    assert.equal(
      store.getState().streaming.streamedReasoning,
      'Step 1: inspect tokenizer boundaries.',
    );

    // 3. Tool call starts and settles as succeeded via live SSE.
    store.getState().applyHostMessage({
      type: 'stream/tool_call',
      payload: {
        messageId: 'msg-w5-1',
        id: 'call-1',
        name: 'project_read',
        arguments: { path: 'tokenizer.py' },
        step: 1,
      },
    });
    store.getState().applyHostMessage({
      type: 'stream/tool_result',
      payload: {
        messageId: 'msg-w5-1',
        id: 'call-1',
        name: 'project_read',
        ok: true,
        result: { ok: true, line_count: 140 },
        step: 1,
      },
    });
    assert.equal(store.getState().streaming.agentActivity.length, 1);
    assert.equal(store.getState().streaming.agentActivity[0].status, 'succeeded');

    // 4. Mid-stream state/patch bumps generation (1 -> 2) on the SAME workspaceId + sessionId
    //    while carrying an older/lagging streamingState snapshot (empty reasoning, running tool).
    store.getState().applyHostMessage({
      type: 'state/patch',
      sync: {
        generation: 2,
        revision: 2,
        baseRevision: 0,
        messageId: 'sync-patch-gen2',
        workspaceId: 'ws-w5',
        sessionId: 'sess-w5',
      },
      payload: {
        streamingState: {
          isStreaming: true,
          streamMessageId: 'msg-w5-1',
          streamedContent: '',
          streamedReasoning: '',
          agentActivity: [
            {
              id: 'call-1',
              name: 'project_read',
              status: 'running',
              args: { path: 'tokenizer.py' },
              step: 1,
            },
          ],
          agentStep: 1,
        },
      },
    });

    const afterBump = store.getState();
    assert.equal(afterBump.syncCursor.generation, 2);
    assert.equal(afterBump.streaming.isStreaming, true);
    assert.equal(afterBump.streaming.streamMessageId, 'msg-w5-1');
    assert.equal(
      afterBump.streaming.streamedReasoning,
      'Step 1: inspect tokenizer boundaries.',
      'same-session generation bump must preserve live streamedReasoning',
    );
    assert.equal(afterBump.streaming.agentActivity.length, 1);
    assert.equal(
      afterBump.streaming.agentActivity[0].status,
      'succeeded',
      'terminal status must beat running even when incoming activity array has the same length',
    );
    assert.deepEqual(afterBump.streaming.agentActivity[0].result, { ok: true, line_count: 140 });

    // 5. Step 2 reasoning still appends cleanly onto the preserved live stream.
    store.getState().applyHostMessage({
      type: 'stream/reasoning',
      payload: { messageId: 'msg-w5-1', delta: '\n\nStep 2: synthesize final answer.' },
    });
    assert.equal(
      store.getState().streaming.streamedReasoning,
      'Step 1: inspect tokenizer boundaries.\n\nStep 2: synthesize final answer.',
    );

    // 6. Switching to a DIFFERENT sessionId DOES reset live streaming scope cleanly.
    store.getState().applyHostMessage({
      type: 'state/patch',
      sync: {
        generation: 3,
        revision: 3,
        baseRevision: 0,
        messageId: 'sync-patch-other-sess',
        workspaceId: 'ws-w5',
        sessionId: 'sess-w5-other',
      },
      payload: {
        streamingState: { isStreaming: false },
      },
    });
    assert.equal(store.getState().streaming.isStreaming, false);
    assert.equal(store.getState().streaming.streamedReasoning, '');
  });
});

test('CoachMessageBubble hides raw citation parts and renders live post-tools working indicator', () => {
  withFakeWindow(() => {
    const { useWorkbenchState, CoachMessageBubble } = loadCombinedWebviewExports(`
      export { useWorkbenchState } from "./app/useWorkbenchState";
      export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
    `);

    const html = renderToStaticMarkup(
      React.createElement(CoachMessageBubble, {
        language: 'zh-CN',
        onMessageAction() {},
        onArtifactOpen() {},
        message: {
          id: 'msg-clean-citations',
          role: 'assistant',
          author: 'Trainer',
          timestamp: '12:01',
          body: 'Look at `tokenizer.py` line 131 for the BPE merge loop.',
          parts: [
            {
              type: 'alert',
              level: 'info',
              title: 'Verified tokenizer.py boundary',
              detail: 'Keep the BPE merge invariant intact.',
            },
            {
              type: 'citation',
              resourceId: 'res-tok',
              label: '资料原文',
              title: 'tokenizer.py¶h9@131',
              chunkId: '¶h9@131',
              source: '/Users/Apple/.trainer/sandboxes/context-99/tokenizer.py',
              versionId: 'rv-8899aabb',
              citationId: 'citation:res-tok:rv-8899aabb:xyz',
              location: { start_line: 131 },
              referenceOrigin: 'library_read',
            },
          ],
        },
      }),
    );

    assert.ok(html.includes('Verified tokenizer.py boundary'));
    assert.ok(!html.includes('data-citation-part'), 'assistant replies must hide raw citation part stacks');
    assert.ok(!html.includes('¶h9@131'), 'raw paragraph anchors must never leak into chat bubbles');
    assert.ok(!html.includes('/Users/Apple'), 'internal filesystem paths must never leak');
    assert.ok(!html.includes('rv-8899aabb'), 'internal version UUIDs must never leak');

    // Live post-tools indicator: seed settled tool + empty body via bootstrap
    // so React SSR (useSyncExternalStore -> getInitialState) renders the live state.
    withFakeWindow(
      () => {
        const { CoachMessageBubble: LiveBubble } = loadCombinedWebviewExports(`
          export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
        `);
        const streamingHtml = renderToStaticMarkup(
          React.createElement(LiveBubble, {
            language: 'zh-CN',
            streaming: true,
            liveStreamFromStore: true,
            onMessageAction() {},
            onArtifactOpen() {},
            message: {
              id: 'msg-live-post-tools',
              role: 'assistant',
              author: 'Trainer',
              timestamp: '12:02',
              body: '',
            },
          }),
        );
        assert.ok(
          streamingHtml.includes('coach-working--post-tools'),
          'streaming bubble must render post-tools working indicator after tools finish before body arrives',
        );
      },
      {
        extraWindow: {
          __TRAINER_BOOTSTRAP__: {
            streamingState: {
              isStreaming: true,
              streamMessageId: 'msg-live-post-tools',
              streamedContent: '',
              streamedReasoning: '',
              liveStageKind: 'reason',
              agentActivity: [
                {
                  id: 'call-read-1',
                  name: 'project_read',
                  status: 'succeeded',
                  args: { path: 'tokenizer.py' },
                  result: { ok: true },
                  step: 1,
                },
              ],
            },
          },
        },
      },
    );
  });
});

test('CitationPartView and sanitizeCitationDisplay strip raw anchors, sandbox paths, and UUIDs', () => {
  withFakeWindow(() => {
    const { CoachMessageParts, sanitizeCitationDisplay } = loadWebviewModule(
      'components/coach/CoachMessageParts.tsx',
      { cache: false },
    );

    const hostilePart = {
      type: 'citation',
      resourceId: 'res-tok',
      label: '资料原文',
      title: '/Users/Apple/.trainer/sandboxes/context-abc123/tokenizer.py¶h9@131',
      chunkId: '¶h9@131',
      source: '/Users/Apple/.trainer/sandboxes/context-abc123/tokenizer.py',
      versionId: 'rv-deadbeef',
      citationId: 'citation:res-tok:rv-deadbeef:99',
      location: { start_line: 131 },
      referenceOrigin: 'library_read',
    };

    const sanitized = sanitizeCitationDisplay(hostilePart);
    assert.equal(sanitized.label, 'tokenizer.py');
    assert.equal(sanitized.lineSuffix, ':131');
    assert.equal(sanitized.tooltip, 'tokenizer.py:131');

    const rendered = renderToStaticMarkup(
      React.createElement(CoachMessageParts, {
        language: 'zh-CN',
        parts: [hostilePart],
      }),
    );
    assert.ok(rendered.includes('tokenizer.py'));
    assert.ok(rendered.includes(':131'));
    assert.ok(!rendered.includes('¶h9@131'));
    assert.ok(!rendered.includes('/Users/Apple'));
    assert.ok(!rendered.includes('sandboxes/context-abc123'));
    assert.ok(!rendered.includes('rv-deadbeef'));
    assert.ok(!rendered.includes('citation:res-tok'));
  });
});

test('ResourcesWorkbenchView renders unified library without provenance filter pills or ResearchBriefLibrary', () => {
  const storageMap = new Map();
  withFakeWindow(
    () => {
      const {
        I18nProvider,
        ResourcesWorkbenchView,
        buildResourceTree,
        collectionIds,
        resourceCollectionPersistenceKey,
      } = loadCombinedWebviewExports(`
        export { I18nProvider } from "./lib/i18n/context";
        export { ResourcesWorkbenchView } from "./components/resources/ResourcesWorkbenchView";
        export {
          buildResourceTree,
          collectionIds,
          resourceCollectionPersistenceKey,
        } from "./components/resources/resourceWorkbenchHelpers";
      `);

      const resources = [
        {
          id: 'res-orig',
          title: 'Emu3 Paper Notes',
          kind: 'markdown',
          status: 'ready',
          summary: 'Original source summary',
          source: 'emu3.md',
          provenance: 'original_source',
        },
        {
          id: 'res-brief',
          title: 'Lecture Draft on Tokenizers',
          kind: 'markdown',
          status: 'ready',
          summary: 'Prepared lecture draft',
          source: 'tokenizers.md',
          provenance: 'trainer_brief',
        },
        {
          id: 'res-note',
          title: 'Personal Boundary Conditions',
          kind: 'markdown',
          status: 'ready',
          summary: 'My personal scratchpad',
          source: 'boundaries.md',
          provenance: 'learner_note',
        },
      ];
      const tree = buildResourceTree(resources, undefined, 'zh-CN');
      for (const id of collectionIds(tree)) {
        storageMap.set(resourceCollectionPersistenceKey(id), '1');
      }

      const html = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { language: 'zh-CN' },
          React.createElement(ResourcesWorkbenchView, {
            language: 'zh-CN',
            resources,
            researchBriefs: [
              {
                id: 'brief-1',
                title: 'Hidden Legacy Research Brief Block',
                summary: 'Should not render as a separate cluttered block',
                updatedAt: '2026-12-02T00:00:00Z',
                status: 'ready',
                sources: [],
              },
            ],
          }),
        ),
      );

      assert.ok(html.includes('Emu3 Paper Notes'));
      assert.ok(html.includes('Lecture Draft on Tokenizers'));
      assert.ok(html.includes('Personal Boundary Conditions'));
      assert.ok(!html.includes('resources-provenance-pills'), 'provenance pill bar must be removed');
      assert.ok(!html.includes('data-provenance-filter'), 'provenance filter attributes must be removed');
      assert.ok(!html.includes('原始资料'), 'must not render 原始资料 filter pill');
      assert.ok(!html.includes('备课讲稿'), 'must not render 备课讲稿 filter pill');
      assert.ok(!html.includes('个人笔记'), 'must not render 个人笔记 filter pill');
      assert.ok(
        !html.includes('Hidden Legacy Research Brief Block'),
        'redundant ResearchBriefLibrary clutter block must not render',
      );
    },
    {
      extraWindow: {
        localStorage: {
          get length() {
            return storageMap.size;
          },
          key: (index) => Array.from(storageMap.keys())[index] ?? null,
          getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
          setItem: (key, value) => storageMap.set(key, String(value)),
          removeItem: (key) => storageMap.delete(key),
        },
      },
    },
  );
});

test('ThinkingIntensitySlider renders 6-stop accessible range slider and synced active readout', () => {
  withFakeWindow(() => {
    const { ThinkingIntensitySlider } = loadWebviewModule(
      'components/common/ThinkingIntensitySlider.tsx',
      { cache: false },
    );

    const html = renderToStaticMarkup(
      React.createElement(ThinkingIntensitySlider, {
        value: 'high',
        onChange() {},
        language: 'zh-CN',
        usesBudget: true,
        variant: 'settings',
      }),
    );

    assert.ok(html.includes('data-testid="thinking-intensity-slider-root"'));
    assert.ok(html.includes('data-active-preset="high"'));
    assert.ok(html.includes('data-testid="thinking-intensity-slider"'));
    assert.ok(html.includes('type="range"'));
    assert.ok(html.includes('min="0"'));
    assert.ok(html.includes('max="5"'));
    assert.ok(html.includes('value="4"'));
    assert.ok(html.includes('data-testid="thinking-intensity-active-value"'));
    for (const preset of ['auto', 'disabled', 'low', 'medium', 'high', 'xhigh']) {
      assert.ok(html.includes(`data-thinking-preset="${preset}"`), `missing stop for ${preset}`);
    }
  });
});

test('trainer.browser.openLoginProfile command is registered and calls POST /browser/profile/open', async () => {
  const commandIndexModulePath = path.resolve(
    __dirname,
    '..',
    'dist',
    'extension',
    'src',
    'commands',
    'index.js',
  );
  const constantsModulePath = path.resolve(
    __dirname,
    '..',
    'dist',
    'extension',
    'src',
    'core',
    'constants.js',
  );
  const { trainerCommands } = loadWebviewModule('../../shared/src/commands.ts');
  assert.equal(trainerCommands.openBrowserLoginProfile, 'trainer.browser.openLoginProfile');

  const registeredCommands = new Map();
  const infoMessages = [];
  const warningMessages = [];
  const vscodeMock = {
    commands: {
      registerCommand(commandId, handler) {
        registeredCommands.set(commandId, handler);
        return { dispose() {} };
      },
    },
    window: {
      showInformationMessage: async (msg) => {
        infoMessages.push(msg);
      },
      showWarningMessage: async (msg) => {
        warningMessages.push(msg);
      },
      showErrorMessage: async () => undefined,
      showQuickPick: async () => undefined,
      showOpenDialog: async () => undefined,
    },
  };

  const { registerCommands } = loadWithVscodeMock(commandIndexModulePath, vscodeMock);
  const { COMMAND_IDS } = require(constantsModulePath);
  assert.equal(COMMAND_IDS.browserOpenLoginProfile, 'trainer.browser.openLoginProfile');

  const postCalls = [];
  let sidecarReady = true;
  let postError = null;
  const context = {
    outputChannel: { appendLine() {} },
    sidecarManager: {
      async ensureRunning() {
        return sidecarReady
          ? { lifecycle: 'ready', port: 34891 }
          : { lifecycle: 'stopped', port: undefined };
      },
    },
    sidecarClient: {
      async postJson(port, requestPath, body, options) {
        postCalls.push({ port, requestPath, body, options });
        if (postError) {
          throw postError;
        }
        return {
          ok: true,
          launched: true,
          browser_path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          profile_dir: '/Users/test/.trainer/browser-profile',
          url: body?.url ?? '',
          pid: 55123,
        };
      },
    },
    getHostState() {
      return {
        workspace: { workspaceFolder: '/workspace/demo' },
        bootstrap: { memory: { workspace: { responseLanguage: 'en-US' } } },
      };
    },
    workbench: {
      show: async () => undefined,
      syncState: async () => undefined,
      postMessage: async () => undefined,
      setRefreshHandler: () => undefined,
    },
  };

  registerCommands({ subscriptions: [] }, context);
  const handler = registeredCommands.get('trainer.browser.openLoginProfile');
  assert.equal(typeof handler, 'function', 'trainer.browser.openLoginProfile must be registered');

  // 1. Success path with optional public URL.
  const okRes = await handler({ url: 'https://arxiv.org/abs/2409.18869' });
  assert.equal(okRes.ok, true);
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].port, 34891);
  assert.equal(postCalls[0].requestPath, '/browser/profile/open');
  assert.deepEqual(postCalls[0].body, { url: 'https://arxiv.org/abs/2409.18869' });
  assert.equal(okRes.data?.pid, 55123);
  assert.equal(infoMessages.length, 1);

  // 2. Empty payload sends `{}`.
  const emptyUrlRes = await handler({});
  assert.equal(emptyUrlRes.ok, true);
  assert.deepEqual(postCalls[1].body, {});

  // 3. Browser-not-found error surfaces honest warning and ok: false.
  postError = new Error('503 browser_not_found');
  const missingBrowserRes = await handler();
  assert.equal(missingBrowserRes.ok, false);
  assert.ok(warningMessages.length >= 1);

  // 4. Sidecar unavailable fails cleanly without calling sidecarClient.
  postError = null;
  sidecarReady = false;
  const countBefore = postCalls.length;
  const stoppedRes = await handler();
  assert.equal(stoppedRes.ok, false);
  assert.equal(postCalls.length, countBefore);
});
