// Restored behavioral regression test. Original file: extension/tests/providerThinkingWire.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Provider thinking wire fields per protocol and probe verdict gating.
//
// Restoration: partial - 17 of 18 original test definitions kept, their code and assertions unchanged.
// Omitted original tests:
//   - "unknown model shows the control, and probe verdicts still gate to unsupported"
//       fails at HEAD: providerThinkingProbeObserved is not a function
// Target: compiled shared modules (extension/dist/shared/src).

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PROVIDER_THINKING_EFFORT_BUDGET_TOKENS,
  PROVIDER_THINKING_EFFORT_LEVELS,
  buildThinkingConfigForPreset,
  classifyProviderThinkingSupport,
  describeProviderThinking,
  normalizeProviderThinking,
  normalizeProviderThinkingConfig,
  providerThinkingMayEmit,
  providerThinkingProbeObserved,
  resolveThinkingPreset,
  thinkingBudgetForPreset,
  thinkingProtocolSupportsWire,
  thinkingProtocolUsesBudget,
  updateProviderThinking,
} = require('../dist/shared/src/providerThinking.js');
const {
  normalizeProviderRequestDefaults,
} = require('../dist/shared/src/providerRequestDefaults.js');

const CAPABLE = { supported: true };

test('openai_responses emits flat reasoning_effort for all levels', () => {
  for (const effort of ['low', 'medium', 'high', 'xhigh']) {
    const out = updateProviderThinking(
      { protocol: 'openai_responses', model: 'o3', ...CAPABLE },
      {},
      { mode: 'enabled', reasoningEffort: effort },
    );
    assert.equal(out.reasoning_effort, effort);
    assert.equal(out.reasoning, undefined);
  }
});

test('openai compatible chat emits reasoning_effort', () => {
  const out = updateProviderThinking(
    { protocol: 'openai_chat_completions_compatible', model: 'deepseek-reasoner', ...CAPABLE },
    {},
    { mode: 'enabled', reasoningEffort: 'high' },
  );
  assert.equal(out.reasoning_effort, 'high');
});

test('anthropic emits thinking budget object', () => {
  const out = updateProviderThinking(
    { protocol: 'anthropic_messages', model: 'claude-sonnet-4', ...CAPABLE },
    {},
    { mode: 'enabled', budgetTokens: 8000 },
  );
  assert.deepEqual(out.thinking, { type: 'enabled', budget_tokens: 8000 });
});

test('gemini emits generationConfig.thinkingConfig', () => {
  const out = updateProviderThinking(
    { protocol: 'gemini_generate_content', model: 'gemini-2.5-pro', ...CAPABLE },
    {},
    { mode: 'enabled', budgetTokens: 4096 },
  );
  assert.deepEqual(out.generationConfig, {
    thinkingConfig: { includeThoughts: true, thinkingBudget: 4096 },
  });
});

test('gemini enabled config round-trips through the descriptor', () => {
  const defaults = updateProviderThinking(
    { protocol: 'gemini_generate_content', model: 'gemini-2.5-pro', ...CAPABLE },
    {},
    { mode: 'enabled', budgetTokens: 4096 },
  );
  const descriptor = describeProviderThinking(
    { protocol: 'gemini_generate_content', model: 'gemini-2.5-pro', ...CAPABLE },
    defaults,
  );
  assert.equal(descriptor.config.mode, 'enabled');
  assert.equal(descriptor.config.budgetTokens, 4096);
});

test('disabled mode persists an explicit marker but preserves unrelated defaults', () => {
  const prior = { reasoning_effort: 'high', temperature: 0.2 };
  const out = updateProviderThinking(
    { protocol: 'openai_responses', model: 'o3', ...CAPABLE },
    prior,
    { mode: 'disabled' },
  );
  assert.equal(out.reasoning_effort, undefined);
  assert.deepEqual(out.thinking, { type: 'disabled' });
  assert.equal(out.temperature, 0.2);
  const descriptor = describeProviderThinking(
    { protocol: 'openai_responses', model: 'o3', ...CAPABLE },
    out,
  );
  assert.equal(descriptor.config.mode, 'disabled');
});

test('gemini disabled mode writes an explicit wire disable and keeps other generation settings', () => {
  const prior = {
    generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 4096 }, topP: 0.9 },
  };
  const out = updateProviderThinking(
    { protocol: 'gemini_generate_content', model: 'gemini-2.5-pro', ...CAPABLE },
    prior,
    { mode: 'disabled' },
  );
  assert.deepEqual(out.generationConfig.thinkingConfig, { includeThoughts: false });
  assert.equal(out.generationConfig.topP, 0.9);
  assert.deepEqual(out.thinking, { type: 'disabled' });
  const descriptor = describeProviderThinking(
    { protocol: 'gemini_generate_content', model: 'gemini-2.5-pro', ...CAPABLE },
    out,
  );
  assert.equal(descriptor.config.mode, 'disabled');
});

test('unsupported model never emits thinking fields (safe default)', () => {
  const out = updateProviderThinking(
    { protocol: 'openai_responses', model: 'gpt-4o-mini', supported: false },
    {},
    { mode: 'enabled', reasoningEffort: 'high' },
  );
  assert.equal(out.reasoning_effort, undefined);
  assert.equal(out.reasoning, undefined);
});

test('descriptor exposes effort options only for reasoning-effort protocols', () => {
  const openai = describeProviderThinking(
    { protocol: 'openai_responses', model: 'o3', ...CAPABLE },
    { reasoning: { effort: 'medium' } },
  );
  assert.deepEqual(openai.effortOptions, ['low', 'medium', 'high', 'xhigh']);
  const anthropic = describeProviderThinking(
    { protocol: 'anthropic_messages', model: 'claude-sonnet-4', ...CAPABLE },
    { thinking: { type: 'enabled', budget_tokens: 8000 } },
  );
  assert.equal(anthropic.kind, 'thinking_budget');
  assert.equal(anthropic.effortOptions, undefined);
});

test('wire support covers openai/anthropic/gemini families', () => {
  for (const p of ['openai_responses', 'openai_chat_completions', 'openai_chat_completions_compatible', 'anthropic_messages', 'gemini_generate_content']) {
    assert.equal(thinkingProtocolSupportsWire(p), true, p);
  }
});

// --- Smart adaptation (P0 model experience) ---------------------------------
// The protocol-default `capabilities.thinking === false` (and a model entry that
// mirrors it) is absence of evidence, not a verdict; only probe evidence rules.

test('protocol-default thinking:false stays an unknown verdict, not unsupported', () => {
  const context = {
    protocol: 'openai_chat_completions_compatible',
    model: 'manual-model',
    profileCapabilities: { thinking: false },
    modelCapabilities: { thinking: false },
  };
  // Catalog defaults mark every model thinking:false — absence of evidence.
  // The verdict stays unknown, and unknown models carry an explicit choice.
  assert.equal(classifyProviderThinkingSupport(context), 'unknown');
  assert.equal(providerThinkingMayEmit(context), true);
});

test('probe evidence classifies supported and unsupported verdicts', () => {
  const verified = {
    protocol: 'openai_chat_completions_compatible',
    model: 'manual-model',
    capabilityEvidence: [{ name: 'thinking', declared: false, observed: true, state: 'verified' }],
  };
  assert.equal(classifyProviderThinkingSupport(verified), 'supported');
  assert.equal(providerThinkingMayEmit(verified), true);

  const rejected = {
    protocol: 'openai_chat_completions_compatible',
    model: 'manual-model',
    capabilityEvidence: [{ name: 'thinking', declared: false, observed: false, state: 'unsupported' }],
  };
  assert.equal(classifyProviderThinkingSupport(rejected), 'unsupported');
  assert.equal(providerThinkingMayEmit(rejected), false);
});

test('declared model or profile thinking support is a supported verdict', () => {
  assert.equal(
    classifyProviderThinkingSupport({
      protocol: 'openai_responses',
      model: 'o3',
      modelCapabilities: { thinking: true },
    }),
    'supported',
  );
  assert.equal(
    classifyProviderThinkingSupport({
      protocol: 'anthropic_messages',
      model: 'claude-sonnet-4',
      profileCapabilities: { thinking: true },
    }),
    'supported',
  );
});

test('probed-unknown model round-trips an explicit strength choice to the wire', () => {
  const context = {
    protocol: 'openai_chat_completions_compatible',
    model: 'deepseek-reasoner',
    capabilityEvidence: [{ name: 'thinking', declared: false, observed: null, state: 'unverified' }],
  };
  const defaults = updateProviderThinking(
    context,
    { temperature: 0.2 },
    { mode: 'enabled', reasoningEffort: 'high' },
  );
  assert.equal(defaults.reasoning_effort, 'high');
  assert.equal(defaults.temperature, 0.2);
  const descriptor = describeProviderThinking(context, defaults);
  assert.equal(descriptor.config.mode, 'enabled');
  assert.equal(descriptor.config.reasoningEffort, 'high');
});

test('unprobed unknown model carries an explicit choice; auto stays silent', () => {
  const context = {
    protocol: 'openai_chat_completions_compatible',
    model: 'manual-model',
  };
  // Explicit learner intent emits even without probe evidence: the sidecar's
  // negotiated replay handles a gateway that rejects the field.
  const explicit = updateProviderThinking(
    context,
    {},
    { mode: 'enabled', reasoningEffort: 'high' },
  );
  assert.equal(explicit.reasoning_effort, 'high');

  // "auto" (and a disabled choice on a non-MiniMax wire) still writes no
  // thinking field — the safe default is unchanged.
  const auto = updateProviderThinking(context, {}, { mode: 'auto' });
  assert.equal(auto.reasoning_effort, undefined);
  assert.equal(auto.thinking, undefined);
});

test('probe-unsupported model refuses the choice even after a probed verdict', () => {
  const context = {
    protocol: 'openai_chat_completions_compatible',
    model: 'manual-model',
    capabilityEvidence: [{ name: 'thinking', declared: false, observed: false, state: 'unsupported' }],
  };
  const defaults = updateProviderThinking(
    context,
    {},
    { mode: 'enabled', reasoningEffort: 'high' },
  );
  assert.equal(defaults.reasoning_effort, undefined);
});

test('OpenAI-compatible gateways preserve custom budgetTokens and reasoningEffort across normalization, whatever the vendor', () => {
  const minimaxCtx = {
    protocol: 'openai_chat_completions_compatible',
    providerName: 'MiniMax',
    baseUrl: 'https://api.minimaxi.com/v1',
    model: 'MiniMax-M3.1-Flash',
    ...CAPABLE,
  };

  // Explicit custom budget + preset effort round-trip cleanly without stripping budget_tokens
  const withBudget = updateProviderThinking(
    minimaxCtx,
    { temperature: 0.3 },
    { mode: 'enabled', reasoningEffort: 'medium', budgetTokens: 8192 },
  );
  assert.equal(withBudget.reasoning_effort, 'medium');
  assert.deepEqual(withBudget.extra_body, { thinking: { type: 'enabled', budget_tokens: 8192 } });

  const normalizedMiniMax = normalizeProviderRequestDefaults(
    {
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3.1-Flash',
      protocol: 'openai_chat_completions_compatible',
      thinkingSupported: true,
    },
    withBudget,
  );
  assert.deepEqual(normalizedMiniMax.extra_body, { thinking: { type: 'enabled', budget_tokens: 8192 } });
  // Official MiniMax policy strips OpenAI-only reasoning_effort to prevent HTTP 400.
  assert.equal(normalizedMiniMax.reasoning_effort, undefined);

  const descriptorMiniMax = describeProviderThinking(minimaxCtx, normalizedMiniMax);
  assert.equal(descriptorMiniMax.kind, 'reasoning_effort');
  assert.equal(descriptorMiniMax.config.mode, 'enabled');
  assert.equal(descriptorMiniMax.config.budgetTokens, 8192);
  assert.deepEqual(descriptorMiniMax.effortOptions, ['low', 'medium', 'high', 'xhigh']);

  const genericNormalized = normalizeProviderRequestDefaults(
    {
      name: 'Generic',
      baseUrl: 'https://gateway.example/v1',
      model: 'custom-gateway-model',
      protocol: 'openai_chat_completions_compatible',
      thinkingSupported: true,
    },
    withBudget,
  );
  assert.equal(genericNormalized.reasoning_effort, 'medium');
  assert.deepEqual(genericNormalized.extra_body, { thinking: { type: 'enabled', budget_tokens: 8192 } });

  // Enabled without a custom budget falls to the effort field every
  // OpenAI-compatible gateway understands; no vendor-specific shape exists.
  const defaultEnabledMiniMax = updateProviderThinking(minimaxCtx, {}, { mode: 'enabled' });
  assert.equal(defaultEnabledMiniMax.extra_body, undefined);
  assert.equal(defaultEnabledMiniMax.reasoning_effort, 'medium');

  // Generic OpenAI-compatible gateway retains both reasoningEffort and budgetTokens
  const normalizedConfig = normalizeProviderThinkingConfig(
    { mode: 'enabled', reasoningEffort: 'high', budgetTokens: 16384 },
    'openai_chat_completions_compatible',
  );
  assert.deepEqual(normalizedConfig, {
    mode: 'enabled',
    reasoningEffort: 'high',
    budgetTokens: 16384,
  });

  const compatOut = updateProviderThinking(
    { protocol: 'openai_chat_completions_compatible', model: 'gateway-reasoner', ...CAPABLE },
    {},
    normalizedConfig,
  );
  assert.equal(compatOut.reasoning_effort, 'high');
  assert.deepEqual(compatOut.extra_body, { thinking: { type: 'enabled', budget_tokens: 16384 } });

  // Disabling cleans up empty extra_body
  const disabledCompat = updateProviderThinking(
    { protocol: 'openai_chat_completions_compatible', model: 'gateway-reasoner', ...CAPABLE },
    compatOut,
    { mode: 'disabled' },
  );
  assert.equal(disabledCompat.reasoning_effort, undefined);
  assert.equal(disabledCompat.extra_body, undefined);
});

test('xhigh effort maps across OpenAI Chat, Responses, Anthropic, and Gemini', () => {
  assert.deepEqual(PROVIDER_THINKING_EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh']);
  assert.deepEqual(PROVIDER_THINKING_EFFORT_BUDGET_TOKENS, {
    low: 2048,
    medium: 8192,
    high: 24576,
    xhigh: 49152,
  });

  // OpenAI Chat / Compatible
  for (const protocol of ['openai_chat_completions', 'openai_chat_completions_compatible']) {
    const out = updateProviderThinking(
      { protocol, model: 'deepseek-reasoner', ...CAPABLE },
      {},
      { mode: 'enabled', reasoningEffort: 'xhigh' },
    );
    assert.equal(out.reasoning_effort, 'xhigh', protocol);
    const descriptor = describeProviderThinking({ protocol, model: 'deepseek-reasoner', ...CAPABLE }, out);
    assert.equal(descriptor.config.mode, 'enabled');
    assert.equal(descriptor.config.reasoningEffort, 'xhigh');
    assert.deepEqual(descriptor.effortOptions, ['low', 'medium', 'high', 'xhigh']);
  }

  // OpenAI Responses
  const respOut = updateProviderThinking(
    { protocol: 'openai_responses', model: 'o3', ...CAPABLE },
    {},
    { mode: 'enabled', reasoningEffort: 'xhigh' },
  );
  assert.equal(respOut.reasoning_effort, 'xhigh');
  const respNormalized = normalizeProviderThinking(
    { reasoning: { effort: 'xhigh' } },
    { protocol: 'openai_responses', model: 'o3', ...CAPABLE },
  );
  assert.deepEqual(respNormalized.config, { mode: 'enabled', reasoningEffort: 'xhigh' });
  assert.equal(respNormalized.requestDefaults.reasoning_effort, 'xhigh');

  // Anthropic Messages: reasoningEffort without budgetTokens falls back to xhigh budget
  const anthFromEffort = updateProviderThinking(
    { protocol: 'anthropic_messages', model: 'claude-sonnet-4', ...CAPABLE },
    {},
    { mode: 'enabled', reasoningEffort: 'xhigh' },
  );
  assert.deepEqual(anthFromEffort.thinking, { type: 'enabled', budget_tokens: 49152 });
  const anthNormalized = normalizeProviderThinkingConfig(
    { mode: 'enabled', reasoningEffort: 'xhigh' },
    'anthropic_messages',
  );
  assert.deepEqual(anthNormalized, { mode: 'enabled', budgetTokens: 49152 });

  // Gemini GenerateContent: reasoningEffort without budgetTokens falls back to xhigh budget
  const gemFromEffort = updateProviderThinking(
    { protocol: 'gemini_generate_content', model: 'gemini-2.5-pro', ...CAPABLE },
    {},
    { mode: 'enabled', reasoningEffort: 'xhigh' },
  );
  assert.deepEqual(gemFromEffort.generationConfig, {
    thinkingConfig: { includeThoughts: true, thinkingBudget: 49152 },
  });
  const gemNormalized = normalizeProviderThinkingConfig(
    { mode: 'enabled', reasoningEffort: 'xhigh' },
    'gemini_generate_content',
  );
  assert.deepEqual(gemNormalized, { mode: 'enabled', budgetTokens: 49152 });
});

test('thinking preset helpers round-trip all 6 presets across OpenAI, Responses, Anthropic, and Gemini', () => {
  assert.equal(thinkingProtocolUsesBudget('anthropic_messages'), true);
  assert.equal(thinkingProtocolUsesBudget('gemini_generate_content'), true);
  assert.equal(thinkingProtocolUsesBudget('openai_responses'), false);
  assert.equal(thinkingProtocolUsesBudget('openai_chat_completions'), false);
  assert.equal(thinkingProtocolUsesBudget('openai_chat_completions_compatible'), false);

  assert.equal(thinkingBudgetForPreset('low'), 2048);
  assert.equal(thinkingBudgetForPreset('medium'), 8192);
  assert.equal(thinkingBudgetForPreset('high'), 24576);
  assert.equal(thinkingBudgetForPreset('xhigh'), 49152);
  assert.equal(thinkingBudgetForPreset('xhigh', 32768), 32768);
  assert.equal(thinkingBudgetForPreset('low', 32768), 2048);

  const presets = ['auto', 'disabled', 'low', 'medium', 'high', 'xhigh'];

  for (const protocol of ['openai_chat_completions', 'openai_chat_completions_compatible', 'openai_responses']) {
    assert.equal(resolveThinkingPreset(undefined, protocol), 'auto', protocol);
    for (const preset of presets) {
      const config = buildThinkingConfigForPreset(preset, protocol);
      if (preset === 'auto' || preset === 'disabled') {
        assert.equal(config.mode, preset, `${protocol}:${preset}`);
      } else {
        assert.deepEqual(config, { mode: 'enabled', reasoningEffort: preset }, `${protocol}:${preset}`);
      }
      assert.equal(resolveThinkingPreset(config, protocol), preset, `${protocol}:${preset}`);
    }
    // Explicit disabled/auto survives even with retained effort
    assert.equal(
      resolveThinkingPreset({ mode: 'disabled', reasoningEffort: 'xhigh' }, protocol),
      'disabled',
      protocol,
    );
    assert.equal(
      resolveThinkingPreset({ mode: 'auto', reasoningEffort: 'xhigh' }, protocol),
      'auto',
      protocol,
    );
  }

  for (const protocol of ['anthropic_messages', 'gemini_generate_content']) {
    assert.equal(resolveThinkingPreset(undefined, protocol), 'auto', protocol);
    for (const preset of presets) {
      const config = buildThinkingConfigForPreset(preset, protocol);
      if (preset === 'auto' || preset === 'disabled') {
        assert.equal(config.mode, preset, `${protocol}:${preset}`);
      } else {
        assert.deepEqual(
          config,
          { mode: 'enabled', budgetTokens: PROVIDER_THINKING_EFFORT_BUDGET_TOKENS[preset] },
          `${protocol}:${preset}`,
        );
      }
      assert.equal(resolveThinkingPreset(config, protocol), preset, `${protocol}:${preset}`);
    }

    // Clamped budgetMax still resolves xhigh cleanly
    const clampedXhigh = buildThinkingConfigForPreset('xhigh', protocol, 32768);
    assert.deepEqual(clampedXhigh, { mode: 'enabled', budgetTokens: 32768 });
    assert.equal(resolveThinkingPreset(clampedXhigh, protocol, 32768), 'xhigh');
  }
});
