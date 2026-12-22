// Restored behavioral regression test. Original file: extension/tests/smartTokenBudgetAndVisuals.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Smart token budget defaults and thinking budget coordination.
//
// Restoration: partial - 2 of 3 original test definitions kept, their code and assertions unchanged.
// Omitted original tests:
//   - "skillCatalog exposes $image and $organize skills and webview CSP allows inline visuals"
//       source-text guard: reads extension/src/core/webviewContent.ts and webview component sources and
//       asserts on its text (out of scope by rule).
// Target: extension host (extension/dist) with the vscode mock.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..');

const {
  DEFAULT_SMART_CONTEXT_WINDOW_TOKENS,
  DEFAULT_SMART_MAX_OUTPUT_TOKENS,
  SMART_CONTEXT_WINDOW_PRESETS,
  SMART_MAX_OUTPUT_PRESETS,
  formatCompactTokenLimit,
  inferModelDefaultTokenLimits,
  resolveEffectiveTokenBudgetProfile,
} = require(path.resolve(repoRoot, 'extension', 'dist', 'shared', 'src', 'smartTokenBudget.js'));

const { trainerSkillCatalog } = require(
  path.resolve(repoRoot, 'extension', 'dist', 'shared', 'src', 'skillCatalog.js'),
);

test('smartTokenBudget defaults unknown models to 128K/16K and matches canonical specs', () => {
  assert.equal(DEFAULT_SMART_CONTEXT_WINDOW_TOKENS, 131_072);
  assert.equal(DEFAULT_SMART_MAX_OUTPUT_TOKENS, 16_384);

  assert.equal(formatCompactTokenLimit(1_000_000), '1M');
  assert.equal(formatCompactTokenLimit(1_048_576), '1M');
  assert.equal(formatCompactTokenLimit(2_000_000), '2M');
  assert.equal(formatCompactTokenLimit(131_072), '128K');
  assert.equal(formatCompactTokenLimit(65_536), '64K');
  assert.equal(formatCompactTokenLimit(undefined), '');

  assert.ok(SMART_CONTEXT_WINDOW_PRESETS.includes(1_000_000));
  assert.ok(SMART_MAX_OUTPUT_PRESETS.includes(65_536));

  const minimaxLimits = inferModelDefaultTokenLimits({ model: 'MiniMax-M3.1-Flash' });
  assert.equal(minimaxLimits.contextWindowTokens, 204_800);
  assert.equal(minimaxLimits.maxOutputTokens, 131_072);

  const genericLimits = inferModelDefaultTokenLimits({ model: '' });
  assert.equal(genericLimits.contextWindowTokens, 131_072);
  assert.equal(genericLimits.maxOutputTokens, 16_384);
});

test('smart thinking budget coordinates safely below effectiveMaxOutputTokens', () => {
  const highCapProfile = resolveEffectiveTokenBudgetProfile({
    model: 'MiniMax-M3.1-Flash',
    configuredContextWindowTokens: 1_000_000,
    configuredMaxOutputTokens: 131_072,
  });
  assert.equal(highCapProfile.effectiveContextWindowTokens, 1_000_000);
  assert.ok(highCapProfile.thinkingBudget.max < highCapProfile.effectiveMaxOutputTokens);
  assert.ok(highCapProfile.thinkingBudget.high <= highCapProfile.thinkingBudget.max);
  assert.ok(highCapProfile.thinkingBudget.recommendedCustom <= highCapProfile.thinkingBudget.max);
  assert.ok(highCapProfile.thinkingBudget.presets.every((v) => v <= highCapProfile.thinkingBudget.max));

  const cappedProfile = resolveEffectiveTokenBudgetProfile({
    model: 'custom-8k-model',
    configuredContextWindowTokens: 64_000,
    configuredMaxOutputTokens: 8_192,
  });
  assert.ok(cappedProfile.thinkingBudget.max < 8_192);
  assert.ok(cappedProfile.thinkingBudget.high <= cappedProfile.thinkingBudget.max);
  assert.ok(cappedProfile.thinkingBudget.presets.every((v) => v <= cappedProfile.thinkingBudget.max));
});
