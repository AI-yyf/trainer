// Restored behavioral regression test. Original file: extension/tests/providerThinkingEvidence.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Provider thinking evidence classification and MiniMax wire defaults.
//
// Restoration: whole - all 7 original test definitions, code and assertions unchanged.
// Target: compiled shared modules (extension/dist/shared/src).

'use strict';

// Ported from the webview-side spec so these assertions actually execute under
// node --test (the webview package has no test runner).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const providerThinkingModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'shared',
  'src',
  'providerThinking.js',
);

const {
  describeProviderThinking,
  normalizeProviderThinking,
  updateProviderThinking,
} = require(providerThinkingModulePath);

const base = { protocol: 'openai_responses', model: 'gpt-5', supported: true };

test('does not treat a known model catalog entry as thinking evidence', () => {
  const context = { protocol: 'openai_responses', model: 'listed-model', knownModels: ['listed-model'] };
  // A catalog listing is not capability evidence: with no stored intent there
  // is nothing to describe — but explicit defaults do describe, and the
  // choice reaches the wire (negotiated replay absorbs rejections).
  assert.equal(describeProviderThinking(context, {}), undefined);
  const described = describeProviderThinking(context, { reasoningEffort: 'high' });
  assert.equal(described?.kind, 'reasoning_effort');
  assert.deepEqual(
    normalizeProviderThinking({ reasoningEffort: 'high' }, context).requestDefaults,
    { reasoning_effort: 'high' },
  );
  assert.deepEqual(
    updateProviderThinking(context, {}, { mode: 'enabled', reasoningEffort: 'high' }),
    { reasoning_effort: 'high' },
  );
});

test('describes only explicit or live-confirmed native controls', () => {
  assert.equal(describeProviderThinking(base, { reasoningEffort: 'high' })?.kind, 'reasoning_effort');
  assert.equal(
    describeProviderThinking({ protocol: 'openai_chat_completions_compatible', model: 'unknown' }, {}),
    undefined,
  );
  assert.equal(
    describeProviderThinking(
      { protocol: 'openai_responses', model: 'listed-model', knownModels: ['listed-model'], modelCapability: true },
      { reasoningEffort: 'high' },
    )?.kind,
    'reasoning_effort',
  );
  assert.equal(
    describeProviderThinking(
      { protocol: 'openai_responses', model: 'live-model', liveEvidence: true },
      { reasoningEffort: 'high' },
    )?.kind,
    'reasoning_effort',
  );
});

test('does not treat a successful chat probe as thinking evidence', () => {
  const context = { protocol: 'openai_chat_completions_compatible', model: 'gateway-model' };
  assert.equal(describeProviderThinking(context, {}), undefined);
  // Unknown capability does not block an explicit choice from the wire.
  assert.deepEqual(
    updateProviderThinking(context, {}, { mode: 'enabled', reasoningEffort: 'high' }),
    { reasoning_effort: 'high' },
  );
});

test('accepts only an observed thinking capability as live evidence', () => {
  const context = {
    protocol: 'openai_chat_completions_compatible',
    model: 'reasoning-model',
    liveEvidence: true,
  };
  assert.equal(describeProviderThinking(context, { reasoningEffort: 'high' })?.kind, 'reasoning_effort');
});

test('round trips effort and budget fields', () => {
  assert.deepEqual(
    updateProviderThinking(base, {}, { mode: 'enabled', reasoningEffort: 'high' }),
    { reasoning_effort: 'high' },
  );
  assert.deepEqual(
    updateProviderThinking(
      { protocol: 'anthropic_messages', model: 'claude-4', supported: true },
      {},
      { mode: 'enabled', budgetTokens: 4096 },
    ),
    { thinking: { type: 'enabled', budget_tokens: 4096 } },
  );
});

test('a vendor name alone never produces a thinking field', () => {
  const result = normalizeProviderThinking(
    {},
    { protocol: 'openai_chat_completions_compatible', providerName: 'MiniMax', model: 'MiniMax-M3' },
  );
  assert.deepEqual(result.requestDefaults, {});
  assert.equal(result.config, undefined);

  const withLiveEvidence = normalizeProviderThinking(
    {},
    { protocol: 'openai_chat_completions_compatible', providerName: 'MiniMax', model: 'MiniMax-M3', liveEvidence: true },
  );
  assert.deepEqual(withLiveEvidence.requestDefaults, {});
});

test('a declared enabled intent reaches the wire with live evidence, in the protocol shape', () => {
  const result = normalizeProviderThinking(
    { thinking: { mode: 'enabled' } },
    { protocol: 'openai_chat_completions_compatible', providerName: 'MiniMax', model: 'MiniMax-M2.7', liveEvidence: true },
  );
  assert.deepEqual(result.requestDefaults, { reasoning_effort: 'medium' });
  assert.equal(result.reason, 'emitted');
});
