'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { React, renderToStaticMarkup, loadWebviewModule } = require('./helpers/loadWebviewModule');

const { resolveCapability } = loadWebviewModule('shared/src/capabilityResolution.ts');
const {
  applyOfficialProfileOnModelSwitch,
  describeOfficialModelProfile,
  restoreOfficialDefaults,
} = loadWebviewModule('shared/src/officialModelProfile.ts');
const { OfficialModelProfileCard } = loadWebviewModule(
  'components/settings/OfficialModelProfileCard.tsx',
);

test('resolveCapability enforces strict precedence and keeps inferred models opt-in', () => {
  // Official spec auto-enables vision and tools without a probe.
  assert.deepEqual(
    resolveCapability({ model: 'gpt-4o', capability: 'vision' }),
    { enabled: true, source: 'official_spec' },
  );
  // Explicit false always wins over official spec and verified probe.
  assert.deepEqual(
    resolveCapability({
      model: 'gpt-4o',
      capability: 'vision',
      override: false,
      observedState: 'verified',
    }),
    { enabled: false, source: 'override_false' },
  );
  // Inferred spec never auto-enables without override/probe/catalog.
  assert.deepEqual(
    resolveCapability({ model: 'hy4-flash', capability: 'tools' }),
    { enabled: false, source: 'none' },
  );
  // Live config override=true keeps hy4-flash vision working.
  assert.deepEqual(
    resolveCapability({ model: 'hy4-flash', capability: 'vision', override: true }),
    { enabled: true, source: 'override_true' },
  );
  // Observed unsupported blocks override=true.
  assert.deepEqual(
    resolveCapability({
      model: 'gpt-4o',
      capability: 'vision',
      override: true,
      observedState: 'unsupported',
    }),
    { enabled: false, source: 'observed_unsupported' },
  );
  // Catalog capability enables before inferred fallback.
  assert.deepEqual(
    resolveCapability({ model: 'custom-model', capability: 'vision', catalogCapability: true }),
    { enabled: true, source: 'catalog' },
  );
  // Vision respects attachment protocol support.
  assert.deepEqual(
    resolveCapability({ model: 'gpt-4o', capability: 'vision', attachmentsSupported: false }),
    { enabled: false, source: 'none' },
  );
});

test('applyOfficialProfileOnModelSwitch clears stale xhigh and overrides', () => {
  const switched = applyOfficialProfileOnModelSwitch(
    {
      model: 'gpt-5.2',
      protocol: 'openai_chat_completions_compatible',
      requestDefaults: { reasoning_effort: 'xhigh', temperature: 0.4 },
      thinkingConfig: { mode: 'enabled', reasoningEffort: 'xhigh' },
      capabilities: { toolsOverride: true, visionOverride: false },
    },
    'MiniMax-M3.1-Flash',
  );
  assert.equal(switched.model, 'MiniMax-M3.1-Flash');
  assert.equal('reasoning_effort' in switched.requestDefaults, false);
  assert.equal(switched.capabilities.toolsOverride, undefined);
  assert.equal(switched.capabilities.visionOverride, undefined);

  const o3Switch = applyOfficialProfileOnModelSwitch(
    {
      model: 'gpt-5.2',
      protocol: 'openai_responses',
      requestDefaults: { reasoning_effort: 'xhigh', temperature: 0.7 },
      thinkingConfig: { mode: 'enabled', reasoningEffort: 'xhigh' },
      capabilities: {},
    },
    'o3',
  );
  assert.equal(o3Switch.requestDefaults.reasoning_effort, 'high');
  assert.equal('temperature' in o3Switch.requestDefaults, false);
  assert.equal(o3Switch.thinkingConfig.reasoningEffort, 'high');
});

test('restoreOfficialDefaults resets overrides and incompatible params', () => {
  const restored = restoreOfficialDefaults({
    model: 'deepseek-chat',
    capabilities: {
      chat: true,
      streaming: true,
      tools: false,
      vision: true,
      toolsOverride: false,
      visionOverride: true,
      jsonSchema: true,
      structuredOutput: true,
    },
    requestDefaults: { temperature: 0.2, reasoning_effort: 'high', extra_headers: { 'x-a': '1' } },
  });
  assert.equal(restored.capabilities.tools, true);
  assert.equal(restored.capabilities.vision, false);
  assert.equal(restored.capabilities.toolsOverride, undefined);
  assert.equal(restored.capabilities.visionOverride, undefined);
  assert.equal('temperature' in restored.requestDefaults, false);
  assert.equal('reasoning_effort' in restored.requestDefaults, false);
  assert.deepEqual(restored.requestDefaults.extra_headers, { 'x-a': '1' });
  assert.equal(restored.maxOutputTokens, 8192);
});

test('OfficialModelProfileCard renders official summary and restore action', () => {
  const summary = describeOfficialModelProfile('claude-sonnet-4-20250514');
  assert.equal(summary.confidence, 'official');
  const html = renderToStaticMarkup(
    React.createElement(OfficialModelProfileCard, {
      language: 'zh-CN',
      model: 'claude-sonnet-4-20250514',
      draftCapabilities: {
        chat: true,
        streaming: true,
        tools: true,
        vision: true,
        jsonSchema: true,
        structuredOutput: true,
      },
      toolsLabel: '工具调用',
      visionLabel: '图片识别',
      onPatchDraft: () => {},
    }),
  );
  assert.ok(html.includes('official-model-profile-summary'));
  assert.ok(html.includes('restore-official-model-defaults'));
  assert.ok(html.includes('claude-sonnet-4-20250514'));
  assert.ok(html.includes('恢复官方推荐默认值'));
});
