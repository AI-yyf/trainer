'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModuleAsync, withFakeWindow } = require('./helpers/loadWebviewModule');

const loadTs = (source) => withFakeWindow(() => loadWebviewModuleAsync(source));

test('formatMasteryScore never displays independent without independentVerified attestation', async () => {
  const { formatMasteryScore } = await loadTs('extension/webview/src/app/appHelpers.tsx');
  assert.equal(formatMasteryScore(0.92, 'zh-CN'), '掌握度：有辅助完成');
  assert.equal(formatMasteryScore(0.92, 'en-US', { independentVerified: false }), 'Mastery: Assisted');
  assert.equal(formatMasteryScore(0.92, 'zh-CN', { independentVerified: true }), '掌握度：独立完成');
  assert.equal(formatMasteryScore(0.92, 'en-US', { independentVerified: true }), 'Mastery: Independent');
});

test('deriveProgressSentence downgrades independent claim when independentAttemptCount is 0', async () => {
  const { deriveProgressSentence } = await loadTs('extension/webview/src/lib/learningSummary.ts');
  const assistedOnly = deriveProgressSentence('en-US', {
    dimensions: {
      implementation: {
        state: 'independent',
        verifiedCount: 3,
        independentAttemptCount: 0,
        evidence: [{ cardTitle: 'LRU Cache', timestamp: '2026-11-28T10:00:00Z' }],
      },
    },
  });
  assert.ok(assistedOnly);
  assert.equal(assistedOnly.stateKey, 'assisted');
  assert.doesNotMatch(assistedOnly.sentence, /completed .+ on your own/i);

  const genuine = deriveProgressSentence('en-US', {
    dimensions: {
      implementation: {
        state: 'independent',
        verifiedCount: 3,
        independentAttemptCount: 1,
        evidence: [{ cardTitle: 'LRU Cache', timestamp: '2026-11-28T10:00:00Z' }],
      },
    },
  });
  assert.ok(genuine);
  assert.equal(genuine.stateKey, 'independent');
  assert.equal(genuine.verifiedCount, 1);
});

test('shared assistanceLevel normalizes legacy aliases and preserves canonical 5-state contract', async () => {
  const { normalizeAssistanceLevel, isIndependentAssistance } = await loadTs('shared/src/assistanceLevel.ts');
  assert.equal(normalizeAssistanceLevel('none'), 'independent');
  assert.equal(normalizeAssistanceLevel('hint_level_2'), 'hint');
  assert.equal(normalizeAssistanceLevel('scaffolded'), 'guided');
  assert.equal(normalizeAssistanceLevel('direct_answer'), 'demonstrated');
  assert.equal(normalizeAssistanceLevel('unlisted_tier'), 'unknown');
  assert.equal(isIndependentAssistance('independent'), true);
  assert.equal(isIndependentAssistance('demonstrated'), false);
});
