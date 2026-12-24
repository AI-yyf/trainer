'use strict';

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

const repoRoot = path.resolve(__dirname, '..', '..');
const webviewRoot = path.join(repoRoot, 'extension', 'webview');
const webviewSrcRoot = path.join(webviewRoot, 'src');
const webviewRequire = Module.createRequire(path.join(webviewRoot, 'package.json'));
const { buildSync } = webviewRequire('esbuild');

function loadCombinedWebviewExports(entrySource, vscodeMock = {}) {
  const filename = path.join(webviewSrcRoot, '__turn_timeline_test_entry__.tsx');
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

const LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

test('shared turnProcessTimeline builds chronological step groups and sanitizes tool previews', () => {
  const timeline = loadWebviewModule('../../../shared/src/turnProcessTimeline.ts');

  let segments = timeline.appendTurnReasoningSegment(undefined, {
    step: 0,
    delta: 'Inspect app.py first.',
    now: 1000,
  });
  segments = timeline.appendTurnReasoningSegment(segments, {
    step: 1,
    delta: '\n\nNow verify tests.',
    now: 2500,
  });
  assert.equal(segments.length, 2);
  assert.equal(segments[0].text, 'Inspect app.py first.');
  assert.equal(segments[1].text, 'Now verify tests.');

  const notes = timeline.appendTurnProcessNote(undefined, {
    step: 0,
    text: '先检查 app.py 的函数签名。',
  });
  const steps = timeline.buildTurnProcessSteps({
    reasoningSegments: segments,
    processNotes: notes,
    activities: [
      {
        id: 'call-1',
        name: 'project_read',
        status: 'succeeded',
        args: { path: 'app.py', start_line: 1, end_line: 12 },
        result: { ok: true, path: 'app.py', line_count: 12, content: 'def greet(name: str) -> str:\n    return f"hi {name}"\n' },
        step: 0,
        durationMs: 145,
      },
      {
        id: 'call-2',
        name: 'project_verify',
        status: 'succeeded',
        args: { path: 'app.py' },
        result: { ok: true, passed: true, summary: '2 tests passed', stdout: '2 passed in 0.12s' },
        step: 1,
        durationMs: 420,
      },
      {
        id: 'call-fin',
        name: 'coach_finalize',
        status: 'succeeded',
        step: 1,
      },
    ],
  });

  assert.equal(steps.length, 2);
  assert.equal(steps[0].step, 0);
  assert.equal(steps[0].reasoning.text, 'Inspect app.py first.');
  assert.equal(steps[0].narration, '先检查 app.py 的函数签名。');
  assert.equal(steps[0].activities.length, 1);
  assert.equal(steps[1].step, 1);
  assert.equal(steps[1].reasoning.text, 'Now verify tests.');
  assert.equal(steps[1].activities.length, 1);

  // Read preview + verification preview
  const readPreview = timeline.extractSafeToolResultPreview(steps[0].activities[0], 'zh-CN');
  assert.equal(readPreview.summary, '12 行');
  assert.deepEqual(readPreview.metaBadges, ['L1-12']);
  assert.ok(readPreview.detailCode.includes('def greet'));

  const verifyPreview = timeline.extractSafeToolResultPreview(steps[1].activities[0], 'zh-CN');
  assert.equal(verifyPreview.summary, '验证通过');
  assert.ok(verifyPreview.detailCode.includes('2 passed'));

  // Strict sanitization: host paths, anchors, version UUIDs, and secret tokens never leak.
  const leakyPreview = timeline.extractSafeToolResultPreview(
    {
      id: 'call-leak',
      name: 'library_read',
      status: 'succeeded',
      result: {
        ok: true,
        matches: [
          {
            path: '/Users/Apple/.trainer/sandboxes/context-99/tokenizer.py',
            line: 42,
            text: 'Token sk-secretkey1234567890 ¶h9@42 rv-deadbeef citation:res-1:rv-deadbeef:abc',
          },
        ],
      },
    },
    'en-US',
  );
  assert.equal(leakyPreview.summary, '1 match');
  const joined = (leakyPreview.detailLines || []).join('\n');
  assert.ok(!joined.includes('/Users/Apple'), joined);
  assert.ok(!joined.includes('sk-secretkey1234567890'), joined);
  assert.ok(!joined.includes('¶h9@42'), joined);
  assert.ok(!joined.includes('rv-deadbeef'), joined);
  assert.ok(joined.includes('tokenizer.py:42'), joined);
});

test('TurnProcessTimeline Option A expands live steps, auto-folds on reply/settle, and keeps 8-locale copy', () => {
  withFakeWindow(() => {
    const { TURN_PROCESS_TIMELINE_COPY } = loadWebviewModule(
      'lib/i18n/segments/turnProcessTimelineCopy.ts',
    );
    for (const locale of LOCALES) {
      const table = TURN_PROCESS_TIMELINE_COPY[locale];
      assert.ok(table, `Missing locale ${locale}`);
      for (const key of Object.keys(TURN_PROCESS_TIMELINE_COPY['zh-CN'])) {
        assert.ok(typeof table[key] === 'string' && table[key].trim().length > 0, `${locale}.${key} empty`);
      }
    }

    const { applyHostMessageToStores, resetAllWorkbenchStores, useCoachStore, CoachMessageBubble } = loadCombinedWebviewExports(`
      export { applyHostMessageToStores, resetAllWorkbenchStores, useCoachStore } from "./stores";
      export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
    `);
    resetAllWorkbenchStores();

    // 1. Live reducer handles per-step reasoning, process_note, tool_call, and tool_result durationMs.
    applyHostMessageToStores({ type: 'stream/start', payload: { messageId: 'msg-tl-1' } });
    applyHostMessageToStores({
      type: 'stream/reasoning',
      payload: { messageId: 'msg-tl-1', step: 0, delta: 'Check app.py first.', durationMs: 320 },
    });
    applyHostMessageToStores({
      type: 'stream/process_note',
      payload: { messageId: 'msg-tl-1', step: 0, text: '先查看 app.py 的实现细节。' },
    });
    applyHostMessageToStores({
      type: 'stream/tool_call',
      payload: { messageId: 'msg-tl-1', id: 'c1', name: 'project_read', arguments: { path: 'app.py' }, step: 0 },
    });
    applyHostMessageToStores({
      type: 'stream/tool_result',
      payload: {
        messageId: 'msg-tl-1',
        id: 'c1',
        name: 'project_read',
        ok: true,
        step: 0,
        durationMs: 140,
        result: { ok: true, path: 'app.py', line_count: 24, content: 'def greet(name):\n    return name\n' },
      },
    });
    const liveState = useCoachStore.getState().streaming;
    assert.equal(liveState.reasoningSegments.length, 1);
    assert.equal(liveState.reasoningSegments[0].step, 0);
    assert.equal(liveState.processNotes.length, 1);
    assert.equal(liveState.processNotes[0].text, '先查看 app.py 的实现细节。');
    assert.equal(liveState.agentActivity[0].durationMs, 140);

    // 2. Settled multi-step message renders Option A collapsed summary capsule with chronological step details inside.
    const settledHtml = renderToStaticMarkup(
      React.createElement(CoachMessageBubble, {
        language: 'zh-CN',
        onMessageAction() {},
        onArtifactOpen() {},
        message: {
          id: 'msg-settled-tl',
          role: 'assistant',
          author: 'Trainer',
          timestamp: '22:10',
          durationMs: 2400,
          body: '`greet` 直接返回问候字符串。',
          parts: [
            {
              type: 'reasoning',
              text: 'Step 0 thought\n\nStep 1 thought',
              durationMs: 1800,
              segments: [
                { step: 0, text: 'Step 0 thought', durationMs: 900 },
                { step: 1, text: 'Step 1 thought', durationMs: 900 },
              ],
            },
            { type: 'process_note', step: 0, text: '先检查 app.py 的实现。' },
            { type: 'tool_call', id: 'tc-1', name: 'project_read', status: 'completed', args: { path: 'app.py' }, step: 0 },
            {
              type: 'tool_result',
              callId: 'tc-1',
              name: 'project_read',
              step: 0,
              durationMs: 120,
              result: { ok: true, path: 'app.py', line_count: 18, content: 'def greet():\n    return "hi"\n' },
            },
            { type: 'tool_call', id: 'tc-2', name: 'project_verify', status: 'completed', args: { path: 'app.py' }, step: 1 },
            {
              type: 'tool_result',
              callId: 'tc-2',
              name: 'project_verify',
              step: 1,
              durationMs: 410,
              result: { ok: true, passed: true, summary: 'All checks passed', stdout: '1 passed' },
            },
          ],
        },
      }),
    );

    // Option A settled state starts collapsed (`data-open="false"`) with evidence-rich summary.
    assert.ok(settledHtml.includes('data-testid="turn-process-timeline"'), settledHtml);
    assert.ok(settledHtml.includes('data-open="false"'), settledHtml);
    assert.ok(settledHtml.includes('data-testid="coach-work-trail-summary"'), settledHtml);
    assert.ok(settledHtml.includes('turn-timeline--settled'), settledHtml);
    assert.ok(!settledHtml.includes('class="turn-timeline agent-activity-strip'), settledHtml);
    assert.ok(settledHtml.includes('已完成 2 项操作'), settledHtml);
    assert.ok(settledHtml.includes('验证通过'), settledHtml);
    // Interleaved chronological contents live inside the expandable region.
    assert.ok(settledHtml.includes('先检查 app.py 的实现。'), settledHtml);
    assert.ok(settledHtml.includes('Step 0 thought'), settledHtml);
    assert.ok(settledHtml.includes('Step 1 thought'), settledHtml);
    assert.ok(settledHtml.includes('data-testid="turn-timeline-tool-summary"'), settledHtml);
    assert.ok(settledHtml.includes('18 行'), settledHtml);
    assert.ok(settledHtml.includes('data-testid="turn-timeline-detail-toggle"'), settledHtml);
    assert.ok(settledHtml.includes('def greet():'), settledHtml);

    // 3. Pure single-step thinking-only reply renders CoachThinkingBlock directly (zero extra timeline chrome).
    const thinkingOnlyHtml = renderToStaticMarkup(
      React.createElement(CoachMessageBubble, {
        language: 'zh-CN',
        onMessageAction() {},
        onArtifactOpen() {},
        message: {
          id: 'msg-thinking-only',
          role: 'assistant',
          author: 'Trainer',
          timestamp: '22:11',
          body: '简单回答。',
          parts: [{ type: 'reasoning', text: 'Quick mental check.', durationMs: 600 }],
        },
      }),
    );
    assert.ok(thinkingOnlyHtml.includes('data-testid="coach-thinking-block"'));
    assert.ok(!thinkingOnlyHtml.includes('data-testid="turn-process-timeline"'));
  });
});

test('TurnProcessTimeline Option A stays expanded live while running and auto-folds once answer text arrives', () => {
  withFakeWindow(
    () => {
      const { CoachMessageBubble, hydrateWorkbenchStores } = loadCombinedWebviewExports(`
        export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
        export { hydrateWorkbenchStores } from "./stores";
      `);
      hydrateWorkbenchStores();
      const liveRunningHtml = renderToStaticMarkup(
        React.createElement(CoachMessageBubble, {
          language: 'zh-CN',
          streaming: true,
          liveStreamFromStore: true,
          onMessageAction() {},
          onArtifactOpen() {},
          message: { id: 'msg-live-opt-a', role: 'assistant', author: 'Trainer', timestamp: '22:12', body: '' },
        }),
      );
      assert.ok(liveRunningHtml.includes('data-testid="agent-activity-strip"'), liveRunningHtml);
      assert.ok(liveRunningHtml.includes('data-open="true"'), 'must stay expanded while streaming process before reply');
      assert.ok(liveRunningHtml.includes('先检查 app.py。'), liveRunningHtml);
    },
    {
      extraWindow: {
        __TRAINER_BOOTSTRAP__: {
          streamingState: {
            isStreaming: true,
            streamMessageId: 'msg-live-opt-a',
            streamedContent: '',
            streamedReasoning: 'Check app.py',
            reasoningSegments: [{ step: 0, text: 'Check app.py', durationMs: 250 }],
            processNotes: [{ step: 0, text: '先检查 app.py。' }],
            liveStageKind: 'retrieve',
            agentActivity: [
              { id: 'r1', name: 'project_read', status: 'running', args: { path: 'app.py' }, step: 0 },
            ],
          },
        },
      },
    },
  );

  // Once tools settle and visible reply text begins streaming, Option A folds automatically.
  withFakeWindow(
    () => {
      const { CoachMessageBubble, hydrateWorkbenchStores } = loadCombinedWebviewExports(`
        export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
        export { hydrateWorkbenchStores } from "./stores";
      `);
      hydrateWorkbenchStores();
      const liveReplyingHtml = renderToStaticMarkup(
        React.createElement(CoachMessageBubble, {
          language: 'zh-CN',
          streaming: true,
          liveStreamFromStore: true,
          onMessageAction() {},
          onArtifactOpen() {},
          message: { id: 'msg-live-opt-a-2', role: 'assistant', author: 'Trainer', timestamp: '22:13', body: '' },
        }),
      );
      assert.ok(liveReplyingHtml.includes('data-open="false"'), 'Option A must auto-fold once tools finish and reply prose begins');
    },
    {
      extraWindow: {
        __TRAINER_BOOTSTRAP__: {
          streamingState: {
            isStreaming: true,
            streamMessageId: 'msg-live-opt-a-2',
            streamedContent: '这是已经开始流式输出的正文回答。',
            streamedReasoning: 'Check app.py',
            reasoningSegments: [{ step: 0, text: 'Check app.py', durationMs: 250 }],
            processNotes: [{ step: 0, text: '先检查 app.py。' }],
            liveStageKind: 'finalize',
            agentActivity: [
              {
                id: 'r1',
                name: 'project_read',
                status: 'succeeded',
                args: { path: 'app.py' },
                result: { ok: true, line_count: 10 },
                step: 0,
                durationMs: 90,
              },
            ],
          },
        },
      },
    },
  );
});

test('Pre-token stages and live plain-turn reasoning stream open immediately without blank skeleton bars', () => {
  withFakeWindow(
    () => {
      const { CoachMessageBubble, currentTrainerStage, hydrateWorkbenchStores } = loadCombinedWebviewExports(`
        export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
        export { currentTrainerStage } from "./lib/trainerStage";
        export { hydrateWorkbenchStores } from "./stores";
      `);
      hydrateWorkbenchStores();

      assert.equal(currentTrainerStage([], 'zh-CN', 'starting').label, '正在启动本地服务');
      assert.equal(currentTrainerStage([], 'zh-CN', 'prepare').label, '正在整理上下文');
      assert.equal(currentTrainerStage([], 'en-US', 'starting').label, 'Starting local service');
      assert.equal(currentTrainerStage([], 'en-US', 'prepare').label, 'Preparing context');

      // Before reasoning arrives, show honest pre-token stage label ("正在启动本地服务").
      const startingHtml = renderToStaticMarkup(
        React.createElement(CoachMessageBubble, {
          language: 'zh-CN',
          streaming: true,
          liveStreamFromStore: true,
          onMessageAction() {},
          onArtifactOpen() {},
          message: { id: 'msg-plain-start', role: 'assistant', author: 'Trainer', timestamp: '22:35', body: '' },
        }),
      );
      assert.ok(startingHtml.includes('正在启动本地服务'), startingHtml);
      assert.ok(startingHtml.includes('data-stage="starting"'), startingHtml);
    },
    {
      extraWindow: {
        __TRAINER_BOOTSTRAP__: {
          streamingState: {
            isStreaming: true,
            streamMessageId: 'msg-plain-start',
            streamedContent: '',
            streamedReasoning: '',
            liveStageKind: 'starting',
            agentActivity: [],
          },
        },
      },
    },
  );

  // The moment the first plain-turn reasoning_delta arrives, CoachThinkingBlock opens live and hides skeleton bars.
  withFakeWindow(
    () => {
      const { CoachMessageBubble, hydrateWorkbenchStores } = loadCombinedWebviewExports(`
        export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
        export { hydrateWorkbenchStores } from "./stores";
      `);
      hydrateWorkbenchStores();
      const liveReasoningHtml = renderToStaticMarkup(
        React.createElement(CoachMessageBubble, {
          language: 'zh-CN',
          streaming: true,
          liveStreamFromStore: true,
          onMessageAction() {},
          onArtifactOpen() {},
          message: { id: 'msg-plain-reason', role: 'assistant', author: 'Trainer', timestamp: '22:35', body: '' },
        }),
      );
      assert.ok(liveReasoningHtml.includes('data-testid="coach-thinking-block"'), liveReasoningHtml);
      assert.ok(liveReasoningHtml.includes('data-state="thinking"'), liveReasoningHtml);
      assert.ok(liveReasoningHtml.includes('aria-expanded="true"'), liveReasoningHtml);
      assert.ok(liveReasoningHtml.includes('先确认学习者上一轮进度。'), liveReasoningHtml);
      assert.ok(!liveReasoningHtml.includes('coach-working__skeleton'), 'must not render duplicate skeleton bars while live reasoning streams');
    },
    {
      extraWindow: {
        __TRAINER_BOOTSTRAP__: {
          streamingState: {
            isStreaming: true,
            streamMessageId: 'msg-plain-reason',
            streamedContent: '',
            streamedReasoning: '先确认学习者上一轮进度。',
            reasoningSegments: [{ step: 0, text: '先确认学习者上一轮进度。', durationMs: 320 }],
            liveStageKind: 'reason',
            agentActivity: [],
          },
        },
      },
    },
  );

  // When Step 1 reasoning finishes and the model starts streaming a tool call (tool_intent),
  // the thinking block settles and the live tool-drafting stage immediately appears without prose skeletons.
  withFakeWindow(
    () => {
      const { CoachMessageBubble, hydrateWorkbenchStores } = loadCombinedWebviewExports(`
        export { CoachMessageBubble } from "./components/coach/CoachMessageBubble";
        export { hydrateWorkbenchStores } from "./stores";
      `);
      hydrateWorkbenchStores();
      const draftingToolHtml = renderToStaticMarkup(
        React.createElement(CoachMessageBubble, {
          language: 'zh-CN',
          streaming: true,
          liveStreamFromStore: true,
          onMessageAction() {},
          onArtifactOpen() {},
          message: { id: 'msg-tool-drafting', role: 'assistant', author: 'Trainer', timestamp: '23:35', body: '' },
        }),
      );
      assert.ok(draftingToolHtml.includes('data-testid="coach-thinking-block"'), draftingToolHtml);
      assert.ok(draftingToolHtml.includes('data-state="collapsed"'), 'thinking block should settle once tool_intent begins');
      assert.ok(draftingToolHtml.includes('data-stage="organize"'), draftingToolHtml);
      assert.ok(draftingToolHtml.includes('正在整理资料'), draftingToolHtml);
      assert.ok(!draftingToolHtml.includes('coach-working__skeleton'), 'must not render fake prose skeleton lines while drafting tool arguments');
    },
    {
      extraWindow: {
        __TRAINER_BOOTSTRAP__: {
          streamingState: {
            isStreaming: true,
            streamMessageId: 'msg-tool-drafting',
            streamedContent: '',
            streamedReasoning: '准备把笔记整理并写入资料库。',
            reasoningSegments: [{ step: 0, text: '准备把笔记整理并写入资料库。', durationMs: 850 }],
            reasoningDurationMs: 850,
            liveStageKind: 'organize',
            agentActivity: [],
          },
        },
      },
    },
  );
});

test('live stringified tool_call args show URL targets, localize tls_failed/404, and never re-open old thinking steps', () => {
  const timeline = loadWebviewModule('../../../shared/src/turnProcessTimeline.ts');
  const latex = loadWebviewModule('../../../shared/src/latexDelimiters.ts');
  const sidePanelHelpers = loadWebviewModule('lib/sidePanelStreamHelpers.ts');

  // 1. parseToolCallArguments parses JSON-object strings emitted on live SSE frames.
  assert.deepEqual(
    timeline.parseToolCallArguments('{"action":"fetch","url":"https://www.sumo-simulation.org/"}'),
    { action: 'fetch', url: 'https://www.sumo-simulation.org/' },
  );

  // 2. Controlled-fetch errors render localized Chinese copy without raw error codes / English boilerplate.
  const tlsPreview = timeline.extractSafeToolResultPreview(
    {
      id: 'wf-tls',
      name: 'web_fetch',
      status: 'failed',
      args: { action: 'fetch', url: 'https://www.sumo-simulation.org/' },
      result: { ok: false, error: 'tls_failed', detail: 'URL TLS validation failed.', url: 'https://www.sumo-simulation.org/' },
    },
    'zh-CN',
  );
  assert.equal(tlsPreview.summary, '站点 HTTPS 握手失败');
  assert.ok(!(tlsPreview.detailLines || []).some((l) => l.includes('URL TLS validation failed')));
  assert.ok((tlsPreview.detailLines || []).includes('https://www.sumo-simulation.org/'));

  const notFoundPreview = timeline.extractSafeToolResultPreview(
    {
      id: 'wf-404',
      name: 'web_fetch',
      status: 'failed',
      result: { ok: false, error: 'http_status', detail: 'URL request returned HTTP 404.', url: 'https://carla.readthedocs.io/en/latest/tuto_G_coordinates/' },
    },
    'zh-CN',
  );
  assert.equal(notFoundPreview.summary, '页面不存在 (404)');

  // 3. Markdown normalization fixes GFM table pipes inside code spans, CJK bold punctuation,
  //    keeps file paths as code (never KaTeX math), and strips leaked DSML tags.
  const normalizedTable = latex.normalizeCoachMarkdown('| 3-4 | L1 | numpy 手写 `T=[R|t]` 复合 |');
  assert.ok(normalizedTable.includes('`T=[R\\|t]`'), normalizedTable);
  const normalizedCjkBold = latex.normalizeCoachMarkdown('你项目里的**「仿真」**不是渲染，**建议先走 A。**每周 4 小时。');
  assert.ok(normalizedCjkBold.includes('\u200B**「仿真」**\u200B'), normalizedCjkBold);
  assert.ok(normalizedCjkBold.includes('**建议先走 A。**\u200B每周'), normalizedCjkBold);
  const normalizedPath = latex.normalizeCoachMarkdown('查看 `a_b/c_d/e_f.py` 与 `02_drive_vla/dataset/datasets.py`。');
  assert.ok(normalizedPath.includes('`a_b/c_d/e_f.py`'), normalizedPath);
  assert.ok(!normalizedPath.includes('$a_b/c_d/e_f.py$'), normalizedPath);
  const normalizedDsml = latex.normalizeCoachMarkdown(
    '先读文件。\n<｜DSML｜ invoke name="project_read"><｜DSML｜ parameter name="path" string="true">a.py</｜DSML｜ parameter></｜DSML｜ invoke>',
  );
  assert.equal(normalizedDsml, '先读文件。');
  // Multi-letter snake_case assignments stay code spans (never mangled into KaTeX subscripts).
  const normalizedMlCode = latex.normalizeCoachMarkdown('设置 `d_model = 512`、`n_heads = 8` 与 `x_max = 10`，公式 `c_t = 1`。');
  assert.ok(normalizedMlCode.includes('`d_model = 512`'), normalizedMlCode);
  assert.ok(normalizedMlCode.includes('`n_heads = 8`'), normalizedMlCode);
  assert.ok(normalizedMlCode.includes('`x_max = 10`'), normalizedMlCode);
  assert.ok(normalizedMlCode.includes('$c_t = 1$'), normalizedMlCode);
  // Tilde math fences normalize into $$ blocks, and pure-DSML messages with │ strip completely.
  const normalizedTildeMath = latex.normalizeCoachMarkdown('~~~math\nx^2 + y^2 = r^2\n~~~');
  assert.equal(normalizedTildeMath, '$$\nx^2 + y^2 = r^2\n$$');
  const pureDsml = latex.normalizeCoachMarkdown(
    '< │ DSML │ invoke name="project_read">< │ DSML │ parameter name="path">a.py</ │ DSML │ parameter></ │ DSML │ invoke>',
  );
  assert.equal(pureDsml, '');

  // 4. Side-panel HTTP error parser extracts clean server detail instead of raw JSON.
  const err409 = sidePanelHelpers.parseSidecarHttpError(
    JSON.stringify({ detail: '请先补上 API 密钥再继续。' }),
    409,
    '回复流中断。',
  );
  assert.equal(err409.error, '请先补上 API 密钥再继续。');
  assert.equal(err409.category, 'conflict');

  // 5. TurnProcessTimeline displays URL chips from stringified args/result and NEVER re-opens Step 7
  //    thinking while Step 8 is executing/reasoning.
  withFakeWindow(
    () => {
      const { applyHostMessageToStores, resetAllWorkbenchStores, useCoachStore, TurnProcessTimeline } = loadCombinedWebviewExports(`
        export { applyHostMessageToStores, resetAllWorkbenchStores, useCoachStore } from "./stores";
        export { TurnProcessTimeline } from "./components/coach/TurnProcessTimeline";
      `);
      resetAllWorkbenchStores();
      applyHostMessageToStores({ type: 'stream/start', payload: { messageId: 'msg-multi-url' } });
      applyHostMessageToStores({
        type: 'stream/reasoning',
        payload: { messageId: 'msg-multi-url', step: 7, delta: 'Step 7 thinking completed.', durationMs: 1200 },
      });
      applyHostMessageToStores({
        type: 'stream/tool_call',
        payload: {
          messageId: 'msg-multi-url',
          id: 'wf-1',
          name: 'web_fetch',
          arguments: '{"action":"fetch","url":"https://raw.githubusercontent.com/autonomousvision/navsim/main/docs/metrics.md"}',
          step: 7,
        },
      });
      applyHostMessageToStores({
        type: 'stream/tool_result',
        payload: {
          messageId: 'msg-multi-url',
          id: 'wf-1',
          name: 'web_fetch',
          ok: true,
          step: 7,
          durationMs: 900,
          result: { ok: true, url: 'https://raw.githubusercontent.com/autonomousvision/navsim/main/docs/metrics.md', line_count: 72 },
        },
      });
      applyHostMessageToStores({
        type: 'stream/tool_call',
        payload: {
          messageId: 'msg-multi-url',
          id: 'wf-2',
          name: 'web_fetch',
          arguments: '{"action":"fetch","url":"https://www.sumo-simulation.org/"}',
          step: 8,
        },
      });
      applyHostMessageToStores({
        type: 'stream/tool_result',
        payload: {
          messageId: 'msg-multi-url',
          id: 'wf-2',
          name: 'web_fetch',
          ok: false,
          step: 8,
          durationMs: 2000,
          result: { ok: false, error: 'tls_failed', detail: 'URL TLS validation failed.', url: 'https://www.sumo-simulation.org/' },
        },
      });
      // Step 8 enters reasoning stage with no Step 8 reasoning text yet: Step 7 MUST stay collapsed!
      applyHostMessageToStores({
        type: 'stream/stage',
        payload: { messageId: 'msg-multi-url', kind: 'reason' },
      });

      const streaming = useCoachStore.getState().streaming;
      assert.equal(
        streaming.agentActivity[0].args?.url,
        'https://raw.githubusercontent.com/autonomousvision/navsim/main/docs/metrics.md',
      );
      const steps = timeline.buildTurnProcessSteps({
        reasoningSegments: streaming.reasoningSegments,
        fallbackReasoning: streaming.streamedReasoning,
        processNotes: streaming.processNotes,
        activities: streaming.agentActivity,
      });
      const html = renderToStaticMarkup(
        React.createElement(TurnProcessTimeline, {
          steps,
          language: 'zh-CN',
          live: true,
          replyStarted: false,
          liveStageKind: streaming.liveStageKind,
        }),
      );
      assert.ok(html.includes('raw.githubusercontent.com/autonomousvisio'), 'URL chip must render for live stringified web_fetch args');
      assert.ok(html.includes('sumo-simulation.org'), 'URL chip must render for failed web_fetch row');
      assert.ok(html.includes('站点 HTTPS 握手失败'), 'Localized Chinese TLS error must render');
      assert.ok(!html.includes('tls_failed'), 'Raw tls_failed code must never leak into Chinese UI');
      assert.ok(!html.includes('data-state="thinking"'), 'Completed Step 7 thinking box must NOT re-open while Step 8 is active');
      assert.ok(!html.includes('agent-activity-strip__progress'), 'Borderless editorial stream must not render bottom card progress bar');
      assert.ok(!html.includes('turn-timeline__step-heading'), 'Seamless stream must not render boxed step heading dividers');
      assert.ok(!html.includes('coach-thinking-block__indicator'), 'Thinking disclosure must stay pure typography without orb spinner');
    },
  );
});

test('Manual visionOverride, retry branch plan, continue bar, stopped partial restore, and code wrap work end-to-end', () => {
  const providerStatus = loadWebviewModule('../../../shared/src/providerStatus.ts');
  const retryHelpers = loadWebviewModule('app/coachRetryHelpers.ts');

  // 1. Manual visionOverride ON/OFF takes precedence in describeProviderImageInputState.
  const baseProvider = {
    configured: true,
    apiKeyConfigured: true,
    baseUrl: 'https://relay.example.com/v1',
    model: 'gpt-4o',
    protocol: 'openai_chat_completions_compatible',
    capabilities: { chat: true, responses: true, vision: true, visionOverride: true, embeddings: true, tools: true, jsonSchema: false, structuredOutput: false, streaming: true },
  };
  assert.equal(providerStatus.describeProviderImageInputState(baseProvider, 'zh-CN').supported, true);
  const visionForcedOff = {
    ...baseProvider,
    capabilities: { ...baseProvider.capabilities, vision: false, visionOverride: false },
    lastTestResult: { ok: true, capabilityEvidence: [{ name: 'vision', state: 'verified', observed: true }] },
  };
  assert.equal(providerStatus.describeProviderImageInputState(visionForcedOff, 'zh-CN').supported, false);

  // 2. buildRetryTurnPlan forks before the broken reply and preserves image attachments + sourceView.
  const retryPlan = retryHelpers.buildRetryTurnPlan(
    [
      { id: 'u1', role: 'user', author: '你', body: '第一轮', timestamp: '10:00' },
      { id: 'a1', role: 'assistant', author: 'Trainer', body: '第一轮回答', timestamp: '10:01' },
      {
        id: 'u2',
        role: 'user',
        author: '你',
        body: '看图讲解 RoPE',
        timestamp: '10:02',
        sourceView: 'resources',
        imagePreviews: [{ id: 'img1', name: 'rope.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,QUJD' }],
      },
      { id: 'a2', role: 'assistant', author: 'Trainer', body: '写歪了的回复', timestamp: '10:03', truncated: true },
    ],
    'a2',
  );
  assert.ok(retryPlan);
  assert.equal(retryPlan.prompt, '看图讲解 RoPE');
  assert.equal(retryPlan.activeView, 'resources');
  assert.equal(retryPlan.branchAnchor?.anchorMessageId, 'a1');
  assert.equal(retryPlan.attachments.length, 1);
  assert.equal(retryPlan.attachments[0].dataBase64, 'QUJD');

  // 3. Truncated reply renders continue CTA, stopped partial reply restores after reload, and RichCodeBlock offers Wrap.
  withFakeWindow(() => {
    const { CoachConversationView, RichCodeBlock } = loadCombinedWebviewExports(`
      export { CoachConversationView } from "./components/coach/CoachConversationView";
      export { RichCodeBlock } from "./components/coach/RichCodeBlock";
    `);
    const feedHtml = renderToStaticMarkup(
      React.createElement(CoachConversationView, {
        language: 'zh-CN',
        onMessageAction() {},
        messages: [
          {
            id: 'u-stop',
            role: 'user',
            author: '你',
            body: '讲透 RoPE',
            timestamp: '10:10',
            stoppedPartialReply: 'RoPE 通过二维旋转矩阵编码相对位置',
          },
        ],
      }),
    );
    assert.ok(feedHtml.includes('data-testid="message-continue-bar"'), feedHtml);
    assert.ok(feedHtml.includes('继续生成'), feedHtml);
    assert.ok(feedHtml.includes('回复已手动停止'), feedHtml);

    const codeHtml = renderToStaticMarkup(
      React.createElement(RichCodeBlock, {
        code: 'const x = 1;\nconst y = 2;',
        language: 'zh-CN',
        languageId: 'ts',
      }),
    );
    assert.ok(codeHtml.includes('data-code-wrap-toggle="true"'), codeHtml);
    assert.ok(codeHtml.includes('换行'), codeHtml);
  });
});

test('Audit wave 3: snapshotMapper truncation, stream/complete truncated, model switch override reset, and nested history branches', () => {
  const { mapConversationMessage } = loadWebviewModule('../../../shared/src/snapshotMapper.ts');
  const { buildModelAdaptationDraftPatch } = loadWebviewModule('../../../shared/src/officialModelProfile.ts');

  // 1. Sidepanel/shared snapshotMapper maps truncated and stopped_partial_reply.
  const mappedTruncated = mapConversationMessage(
    {
      id: 'a-trunc',
      role: 'assistant',
      content: 'Partial answer',
      metadata: { truncated: true },
    },
    0,
  );
  assert.equal(mappedTruncated.truncated, true);
  const mappedStopped = mapConversationMessage(
    {
      id: 'u-stop',
      role: 'user',
      content: 'Explain RoPE',
      metadata: { stopped_partial_reply: 'Halfway through derivation' },
    },
    1,
  );
  assert.equal(mappedStopped.stoppedPartialReply, 'Halfway through derivation');

  // 2. Switching model resets stale toolsOverride/visionOverride on both known and unknown models.
  const capsWithOverrides = {
    chat: true,
    streaming: true,
    tools: true,
    vision: true,
    toolsOverride: true,
    visionOverride: false,
    jsonSchema: true,
    structuredOutput: true,
  };
  const unknownSwitch = buildModelAdaptationDraftPatch({
    modelName: 'my-custom-local-model-v2',
    currentDraftModel: 'gpt-4o',
    protocol: 'openai_chat_completions_compatible',
    currentCapabilities: capsWithOverrides,
  });
  assert.equal(unknownSwitch.capabilities?.toolsOverride, undefined);
  assert.equal(unknownSwitch.capabilities?.visionOverride, undefined);

  const knownSwitch = buildModelAdaptationDraftPatch({
    modelName: 'deepseek-chat',
    currentDraftModel: 'gpt-4o',
    protocol: 'openai_chat_completions_compatible',
    currentCapabilities: capsWithOverrides,
  });
  assert.equal(knownSwitch.capabilities?.toolsOverride, undefined);
  assert.equal(knownSwitch.capabilities?.visionOverride, undefined);

  const sameModel = buildModelAdaptationDraftPatch({
    modelName: 'deepseek-chat',
    currentDraftModel: 'deepseek-chat',
    protocol: 'openai_chat_completions_compatible',
    currentCapabilities: capsWithOverrides,
  });
  assert.equal(sameModel.capabilities?.toolsOverride, true);
  assert.equal(sameModel.capabilities?.visionOverride, false);

  // 3. stream/complete propagates truncated=true into Zustand store immediately.
  withFakeWindow(() => {
    const { applyHostMessageToStores, resetAllWorkbenchStores, useCoachStore, CoachHistoryDrawer } = loadCombinedWebviewExports(`
      export { applyHostMessageToStores, resetAllWorkbenchStores, useCoachStore } from "./stores";
      export { CoachHistoryDrawer } from "./components/coach/CoachHistoryDrawer";
    `);
    resetAllWorkbenchStores();
    applyHostMessageToStores({
      type: 'stream/start',
      payload: { messageId: 'm-trunc', mode: 'learn' },
    });
    applyHostMessageToStores({
      type: 'stream/chunk',
      payload: { messageId: 'm-trunc', text: 'Truncated body' },
    });
    applyHostMessageToStores({
      type: 'stream/complete',
      payload: { messageId: 'm-trunc', truncated: true },
    });
    assert.equal(useCoachStore.getState().streaming.completionTruncated, true);

    // 4. History drawer nests child branch directly beneath its parent in the freshest bucket.
    const nowIso = new Date().toISOString();
    const earlierIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const drawerHtml = renderToStaticMarkup(
      React.createElement(CoachHistoryDrawer, {
        zh: true,
        language: 'zh-CN',
        sessions: [
          { session_id: 's-other', summary: '其他今天会话', message_count: 1, updated_at: new Date(Date.now() - 60_000).toISOString() },
          { session_id: 's-branch', parent_session_id: 's-root', summary: '重试分支', message_count: 2, updated_at: nowIso, is_active: true },
          { session_id: 's-root', summary: '主线会话', message_count: 4, updated_at: earlierIso },
        ],
        status: 'ready',
        onActivate() {},
        onRefresh() {},
        onNewChat() {},
        onClose() {},
      }),
    );
    const rootPos = drawerHtml.indexOf('主线会话');
    const branchPos = drawerHtml.indexOf('重试分支');
    const otherPos = drawerHtml.indexOf('其他今天会话');
    assert.ok(rootPos > -1 && branchPos > -1 && otherPos > -1, drawerHtml);
    assert.ok(rootPos < branchPos && branchPos < otherPos, 'Parent+fresh-branch cluster should precede older today session with branch directly beneath parent');
    assert.ok(drawerHtml.includes('data-session-branch="nested"'), drawerHtml);
    assert.ok(drawerHtml.includes('composer-session-list__entry--branch'), drawerHtml);
  });
});
