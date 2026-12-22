'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const {
  clampEffortForSpec,
  normalizeModelId,
  officialCapability,
  resolveModelSpec,
  sanitizeRequestDefaultsForModel,
} = loadWebviewModule('shared/src/modelSpecs.ts');

const PARITY_FIXTURES = [
  ['openai/gpt-5', 'gpt-5', 'openai-gpt-5', true, true],
  ['deepseek-ai/DeepSeek-V3', 'deepseek-v3', 'deepseek-chat-v3', false, true],
  ['Qwen/Qwen3-235B-A22B', 'qwen3-235b-a22b', 'qwen3-hybrid', false, true],
  ['accounts/fireworks/models/llama-v3p3-70b-instruct', 'llama-v3p3-70b-instruct', 'llama-3-3', false, true],
  ['us.anthropic.claude-sonnet-4-20250514-v1:0', 'claude-sonnet-4-20250514', 'anthropic-claude-sonnet-4-plus', true, true],
  ['anthropic/claude-3.7-sonnet:thinking', 'claude-3.7-sonnet', 'anthropic-claude-3-7', true, true],
  ['MiniMax-M3.1-Flash', 'minimax-m3.1-flash', 'minimax-m-series', false, true],
  ['hy4-flash', 'hy4-flash', 'hunyuan-general', false, true],
  ['glm-4.5', 'glm-4.5', 'glm-4-5', false, true],
  ['kimi-k2-0905-preview', 'kimi-k2-0905-preview', 'kimi-k2', false, true],
];

test('canonical modelSpecs parity fixtures match Python resolver', () => {
  for (const [raw, normalized, expectedId, vision, tools] of PARITY_FIXTURES) {
    const norm = normalizeModelId(raw);
    assert.equal(norm.normalizedId, normalized, raw);
    const spec = resolveModelSpec(raw);
    assert.ok(spec, raw);
    assert.equal(spec.id, expectedId, raw);
    const cap = officialCapability(raw);
    assert.equal(cap.vision, vision, raw);
    assert.equal(cap.tools, tools, raw);
  }
  assert.equal(normalizeModelId('anthropic/claude-3.7-sonnet:thinking').thinkingVariant, true);
});

test('sanitizeRequestDefaultsForModel strips incompatible params and clamps values', () => {
  const mm = sanitizeRequestDefaultsForModel(
    { temperature: 0, reasoning_effort: 'xhigh', max_tokens: 999999 },
    'MiniMax-M3.1-Flash',
  );
  assert.equal(mm.temperature, 0.01);
  assert.equal('reasoning_effort' in mm, false);
  assert.equal(mm.max_tokens, 131072);

  const gpt5 = resolveModelSpec('gpt-5');
  assert.equal(clampEffortForSpec(gpt5, 'xhigh'), 'high');
  assert.equal(clampEffortForSpec(gpt5, 'none'), 'minimal');

  const gpt52 = resolveModelSpec('gpt-5.2');
  assert.equal(clampEffortForSpec(gpt52, 'xhigh'), 'xhigh');
  assert.equal(clampEffortForSpec(gpt52, 'none'), 'none');

  const o3 = sanitizeRequestDefaultsForModel(
    { temperature: 0.7, top_p: 0.9, reasoning_effort: 'none' },
    'o3',
  );
  assert.equal('temperature' in o3, false);
  assert.equal('top_p' in o3, false);
  assert.equal(o3.reasoning_effort, 'medium');
});
