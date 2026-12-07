'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const { inferProviderModelAdaptation, recommendProviderModel } = loadWebviewModule(
  'shared/src/providerModelAdaptation.ts',
);

test('known model families get conservative starting capabilities', () => {
  const deepseek = inferProviderModelAdaptation({ model: 'deepseek-v4.1-flash' });
  assert.equal(deepseek.confidence, 'known');
  assert.equal(deepseek.supportsTools, true);
  assert.equal(deepseek.supportsThinking, true);
  assert.equal(deepseek.supportsVision, false);

  const minimax = inferProviderModelAdaptation({ model: 'minimax-m3' });
  assert.equal(minimax.supportsThinking, true);
  assert.equal(minimax.supportsTools, true);

  const glm = inferProviderModelAdaptation({ model: 'glm-5.3-flash' });
  assert.equal(glm.supportsThinking, true);
  assert.equal(glm.supportsTools, true);

  const claude = inferProviderModelAdaptation({ model: 'claude-3-7-sonnet' });
  assert.equal(claude.supportsVision, true);
  assert.equal(claude.supportsThinking, true);
});

test('unknown models stay fail-closed until a real test observes capabilities', () => {
  const unknown = inferProviderModelAdaptation({ model: 'mystery-chat-1' });
  assert.equal(unknown.family, 'unknown');
  assert.equal(unknown.confidence, 'unknown');
  assert.equal(unknown.supportsTools, false);
  assert.equal(unknown.supportsVision, false);
  assert.equal(unknown.supportsThinking, false);
});

test('recommended model skips embeddings and prefers chat models', () => {
  assert.equal(
    recommendProviderModel(
      ['text-embedding-3-small', 'deepseek-v4.1-flash', 'whisper-1'],
      { protocol: 'openai_chat_completions_compatible', providerName: 'LinkSub' },
    ),
    'deepseek-v4.1-flash',
  );
  assert.equal(
    recommendProviderModel(['text-embedding-3-small', 'rerank-v1'], { protocol: 'openai_chat_completions_compatible' }),
    undefined,
  );
});

test('OC-BUG-09: 2026 frontier models infer thinking/vision and skip decision models', () => {
  const claude55 = inferProviderModelAdaptation({ model: 'claude-haiku-5-5' });
  assert.equal(claude55.supportsVision, true);
  assert.equal(claude55.supportsThinking, true);

  const gemini4 = inferProviderModelAdaptation({ model: 'gemini-4-argon' });
  assert.equal(gemini4.supportsVision, true);
  assert.equal(gemini4.supportsThinking, true);

  const gpt6 = inferProviderModelAdaptation({ model: 'gpt-6-luna' });
  assert.equal(gpt6.supportsVision, true);
  assert.equal(gpt6.supportsThinking, true);

  const minimax4 = inferProviderModelAdaptation({ model: 'minimax-m4' });
  assert.equal(minimax4.supportsThinking, true);

  assert.equal(
    recommendProviderModel(
      ['gemini-decision-1', 'gpt-6-luna-decision', 'deepseek-v4.1-flash'],
      { protocol: 'openai_chat_completions_compatible', providerName: 'OpenCode Go' },
    ),
    'deepseek-v4.1-flash',
  );
});
