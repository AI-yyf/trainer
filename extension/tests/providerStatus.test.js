'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const providerStatusModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'shared',
  'src',
  'providerStatus.js',
);

test('providerErrorHint localizes model availability failures for non-English surfaces', () => {
  const { providerErrorHint } = require(providerStatusModulePath);

  const hint = providerErrorHint(
    {
      modelErrorCategory: 'model_not_found',
      modelListDetail: 'The endpoint is reachable, but this gateway does not currently have an available channel for the model.',
    },
    'es-ES',
  );

  assert.equal(
    hint,
    'El endpoint responde, pero este gateway no tiene ahora mismo un canal disponible para ese modelo.',
  );
});

test('providerErrorHint uses plain zh-CN copy for malformed responses', () => {
  const { providerErrorHint } = require(providerStatusModulePath);

  const hint = providerErrorHint(
    {
      modelErrorCategory: 'malformed_response',
      modelListDetail: 'ignored fallback',
    },
    'zh-CN',
  );

  assert.equal(hint, '收到的回复暂时无法使用。稍后再试，或换一个模型。');
  assert.doesNotMatch(hint ?? '', /OpenAI|protocol|协议/);
});

test('P0 redirect: zh-CN recovery hints stay clear and actionable as a diagnostic warning', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'MiniMax-M3',
      availableModels: [],
      modelListStatus: 'error',
      modelErrorCategory: 'network',
    },
    'zh-CN',
  );

  // A historical model-list failure warns but never gates sending.
  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
  assert.match(state.warning ?? '', /连不上模型/);
  assert.match(state.warning ?? '', /检查连接/);
  assert.doesNotMatch(state.warning ?? '', /provider|base URL/);
});

test('P0 redirect: raw technical failure details stay out of Chinese send-state copy', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'MiniMax-M3',
      availableModels: [],
      modelListStatus: 'error',
      modelListDetail: 'HTTP 502 gateway diagnostic: base URL refused the provider request.',
    },
    'zh-CN',
  );

  // No category, no warning: the connection is sendable and raw transport
  // details never surface in the send-state copy.
  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
  assert.equal(state.warning, undefined);
  assert.doesNotMatch(state.reason ?? '', /HTTP|gateway|provider|base URL|diagnostic/i);
});

test('describeProviderSendState does not treat empty New API URL and model as configured', () => {
  const { describeProviderSendState, providerTransportIsConfigured } = require(providerStatusModulePath);

  assert.equal(
    providerTransportIsConfigured({ name: 'New API', baseUrl: '', model: '' }),
    false,
  );
  assert.equal(
    providerTransportIsConfigured({
      name: 'New API',
      baseUrl: 'http://127.0.0.1:3000/v1',
      model: 'kimi-k3',
    }),
    true,
  );

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'New API',
      baseUrl: '',
      model: '',
      availableModels: [],
      modelListStatus: 'idle',
    },
    'en-US',
  );

  assert.equal(state.blocked, true);
  assert.equal(state.status, 'needs_configuration');
  assert.equal(state.reasonKind, 'missing_provider');
});

test('describeProviderSendState distinguishes saved profiles from an active provider', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: false,
      apiKeyConfigured: false,
      model: '',
      profileCount: 3,
      providerProfiles: [{ id: 'minimax-core' }, { id: 'openai-mini' }],
      availableModels: [],
      modelListStatus: 'idle',
    },
    'en-US',
  );

  assert.equal(state.blocked, true);
  assert.equal(state.status, 'needs_configuration');
  assert.equal(state.reasonKind, 'missing_provider');
  assert.match(state.reason ?? '', /no saved connection is selected/i);
  assert.match(state.reason ?? '', /settings/i);
});

test('P0 redirect: an unlisted, untested configured model stays sendable — the first real send is its confirmation', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'MiniMax-M3',
      availableModels: [],
      modelListStatus: 'idle',
    },
    'en-US',
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
});

test('P0 redirect: a discovered but untested model stays sendable', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'MiniMax-M3',
      availableModels: ['MiniMax-M3'],
      modelListStatus: 'ready',
    },
    'en-US',
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
});

test('P0 redirect: a missing connectivity test never blocks coaching', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'kimi-k3',
      availableModels: ['kimi-k3'],
      modelListStatus: 'ready',
    },
    'en-US',
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
});

test('describeProviderSendState accepts a current, targeted provider test when model discovery is unavailable', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);
  const now = Date.parse('2026-07-13T10:00:00.000Z');

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      protocol: 'openai_chat_completions_compatible',
      availableModels: [],
      modelListStatus: 'idle',
      lastTestResult: {
        ok: true,
        status: 'passed',
        checkedAt: '2026-07-13T09:45:00.000Z',
        providerName: 'MiniMax',
        baseUrl: 'https://api.minimaxi.com/v1',
        model: 'MiniMax-M3',
        protocol: 'openai_chat_completions_compatible',
        responseLanguage: 'en-US',
      },
    },
    'en-US',
    now,
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
});

test('P0 redirect: a tested current model stays ready when model listing fails', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);
  const now = Date.parse('2026-07-13T10:00:00.000Z');

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      protocol: 'openai_chat_completions_compatible',
      availableModels: [],
      modelListStatus: 'error',
      modelErrorCategory: 'model_listing_unavailable',
      lastTestResult: {
        ok: true,
        status: 'passed',
        checkedAt: '2026-07-13T09:45:00.000Z',
        providerName: 'MiniMax',
        baseUrl: 'https://api.minimaxi.com/v1',
        model: 'MiniMax-M3',
        protocol: 'openai_chat_completions_compatible',
        responseLanguage: 'en-US',
      },
    },
    'en-US',
    now,
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
});

test('P0 redirect: a legacy successful test is diagnostic history, never a gate', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      availableModels: ['MiniMax-M3'],
      modelListStatus: 'ready',
      lastTestResult: {
        ok: true,
        status: 'passed',
      },
    },
    'en-US',
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
});

test('describeProviderTestReadiness expires and invalidates a test for another connection', () => {
  const { describeProviderTestReadiness } = require(providerStatusModulePath);
  const now = Date.parse('2026-07-13T10:00:00.000Z');
  const provider = {
    configured: true,
    apiKeyConfigured: true,
    name: 'MiniMax',
    baseUrl: 'https://api.minimaxi.com/v1',
    model: 'MiniMax-M3',
    protocol: 'openai_chat_completions_compatible',
    availableModels: ['MiniMax-M3'],
    modelListStatus: 'ready',
    lastTestResult: {
      ok: true,
      status: 'passed',
      checkedAt: '2026-07-13T09:29:59.999Z',
      providerName: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      protocol: 'openai_chat_completions_compatible',
      responseLanguage: 'en-US',
    },
  };

  const stale = describeProviderTestReadiness(provider, 'en-US', now);
  const mismatched = describeProviderTestReadiness(
    { ...provider, baseUrl: 'https://gateway.example.test/v1' },
    'en-US',
    now,
  );

  assert.equal(stale.freshness, 'stale');
  assert.equal(stale.ready, false);
  assert.equal(mismatched.freshness, 'stale');
  assert.equal(mismatched.targetsCurrentConnection, false);
  assert.equal(mismatched.ready, false);
});

test('P0 redirect: an expired successful test on the same connection stays ready', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);
  const now = Date.parse('2026-07-13T10:00:00.000Z');

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      protocol: 'openai_chat_completions_compatible',
      availableModels: ['MiniMax-M3'],
      modelListStatus: 'error',
      modelErrorCategory: 'network',
      lastTestResult: {
        ok: true,
        status: 'passed',
        checkedAt: '2026-07-13T09:29:59.999Z',
        providerName: 'MiniMax',
        baseUrl: 'https://api.minimaxi.com/v1',
        model: 'MiniMax-M3',
        protocol: 'openai_chat_completions_compatible',
        responseLanguage: 'en-US',
      },
    },
    'en-US',
    now,
  );

  // Test age is diagnostic freshness, not a send gate.
  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
});

test('P0 redirect: Chinese coaching no longer requires a current zh-CN probe', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);
  const now = Date.parse('2026-07-13T10:00:00.000Z');
  const provider = {
    configured: true,
    apiKeyConfigured: true,
    name: 'MiniMax',
    baseUrl: 'https://api.minimaxi.com/v1',
    model: 'MiniMax-M3',
    protocol: 'openai_chat_completions_compatible',
    availableModels: ['MiniMax-M3'],
    modelListStatus: 'ready',
    lastTestResult: {
      ok: true,
      status: 'passed',
      checkedAt: '2026-07-13T09:45:00.000Z',
      providerName: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      protocol: 'openai_chat_completions_compatible',
      responseLanguage: 'en-US',
    },
  };

  const englishState = describeProviderSendState(provider, 'en-US', now);
  const chineseState = describeProviderSendState(provider, 'zh-CN', now);
  const verifiedChineseState = describeProviderSendState(
    {
      ...provider,
      lastTestResult: { ...provider.lastTestResult, responseLanguage: 'zh-CN' },
    },
    'zh-CN',
    now,
  );

  // The language probe is a diagnostic: the send gate is configuration only.
  assert.equal(englishState.status, 'ready');
  assert.equal(chineseState.status, 'ready');
  assert.equal(chineseState.blocked, false);
  assert.equal(verifiedChineseState.status, 'ready');
});

test('P0 redirect: a historical authentication failure warns without blocking', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'MiniMax-M3',
      availableModels: ['MiniMax-M3'],
      modelListStatus: 'ready',
      lastTestResult: {
        ok: false,
        status: 'authentication_failed',
        errorCategory: 'authentication_failed',
        detail: 'Token status unavailable.',
        retryable: false,
      },
    },
    'en-US',
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
  assert.match(state.warning ?? '', /key and access|connection cannot be used/i);
});

test('P0 redirect: hidden-reasoning history stays a sanitized diagnostic warning', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'thinking-model',
      availableModels: ['thinking-model'],
      modelListStatus: 'error',
      modelErrorCategory: 'empty_response',
      modelListDetail: '<think>provider diagnostic containing a secret</think>',
      lastTestResult: {
        ok: false,
        status: 'reasoning_leak',
        errorCategory: 'reasoning_leak',
        detail: '<think>provider diagnostic containing a secret</think>',
        retryable: false,
      },
    },
    'en-US',
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
  assert.match(state.warning ?? '', /no usable reply/i);
  assert.doesNotMatch(state.warning ?? '', /think|secret|diagnostic/i);
});

test('P0 redirect: a reasoning-leak history warns even when the model list is ready', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'thinking-model',
      availableModels: ['thinking-model'],
      modelListStatus: 'ready',
      lastTestResult: {
        ok: false,
        status: 'reasoning_leak',
        errorCategory: 'reasoning_leak',
        detail: '<think>hidden provider diagnostic</think>',
        retryable: false,
      },
    },
    'en-US',
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
  assert.match(state.warning ?? '', /no usable reply/i);
  assert.doesNotMatch(state.warning ?? '', /think|diagnostic/i);
});

// `language_corruption` and `language_probe_inconclusive` were removed with the
// language echo probe. A last-test result stored by an older build may still
// carry one; it must neither block coaching nor surface a stale warning.
for (const category of ['language_corruption', 'language_probe_inconclusive']) {
  for (const language of ['en-US', 'zh-CN']) {
    test(`a stored ${category} result never blocks coaching (${language})`, () => {
      const { describeProviderSendState } = require(providerStatusModulePath);

      const state = describeProviderSendState(
        {
          configured: true,
          apiKeyConfigured: true,
          model: 'MiniMax-M3',
          availableModels: ['MiniMax-M3'],
          modelListStatus: 'ready',
          lastTestResult: {
            ok: false,
            status: category,
            errorCategory: category,
            detail: 'Language integrity probe failed.',
            retryable: false,
            responseLanguage: 'zh-CN',
          },
        },
        language,
      );

      assert.equal(state.blocked, false);
      assert.equal(state.status, 'ready');
      assert.equal(state.warning, undefined);
    });
  }
}

test('P0 redirect: connectivity-failure history reads as a diagnostic warning, not a block', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);

  const now = Date.parse('2026-07-13T10:00:00.000Z');
  const provider = {
    configured: true,
    apiKeyConfigured: true,
    name: 'MiniMax',
    baseUrl: 'https://api.minimaxi.com/v1',
    model: 'MiniMax-M3',
    protocol: 'openai_chat_completions_compatible',
    availableModels: ['MiniMax-M3'],
    modelListStatus: 'ready',
  };

  for (const failure of [
    {
      status: 'network_error',
      errorCategory: 'network_error',
      detail: 'Connection reset by peer.',
      expected: /cannot reach the model/i,
    },
    {
      status: 'timeout',
      errorCategory: 'timeout',
      detail: 'The service took too long to reply.',
      expected: /took too long to reply/i,
    },
  ]) {
    const state = describeProviderSendState(
      {
        ...provider,
        lastTestResult: {
          ok: false,
          status: failure.status,
          errorCategory: failure.errorCategory,
          detail: failure.detail,
          retryable: true,
          checkedAt: '2026-07-13T09:45:00.000Z',
          providerName: 'MiniMax',
          baseUrl: 'https://api.minimaxi.com/v1',
          model: 'MiniMax-M3',
          protocol: 'openai_chat_completions_compatible',
        },
      },
      'en-US',
      now,
    );

    assert.equal(state.blocked, false);
    assert.equal(state.status, 'ready');
    assert.match(state.warning ?? '', failure.expected);
  }
});

test('P0 redirect: a stale connectivity failure stays a non-blocking warning', () => {
  const { describeProviderSendState } = require(providerStatusModulePath);
  const now = Date.parse('2026-07-13T10:00:00.000Z');

  const state = describeProviderSendState(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      protocol: 'openai_chat_completions_compatible',
      availableModels: ['MiniMax-M3'],
      modelListStatus: 'ready',
      lastTestResult: {
        ok: false,
        status: 'network_error',
        errorCategory: 'network_error',
        detail: 'Connection reset by peer.',
        retryable: true,
        checkedAt: '2026-07-13T09:29:59.999Z',
        providerName: 'MiniMax',
        baseUrl: 'https://api.minimaxi.com/v1',
        model: 'MiniMax-M3',
        protocol: 'openai_chat_completions_compatible',
      },
    },
    'en-US',
    now,
  );

  assert.equal(state.blocked, false);
  assert.equal(state.status, 'ready');
  assert.match(state.warning ?? '', /latest connection check did not pass/i);
  assert.match(state.warning ?? '', /cannot reach the model/i);
});

test('describeProviderImageInputState returns localized image guidance', () => {
  const { describeProviderImageInputState } = require(providerStatusModulePath);
  const now = Date.parse('2026-07-13T10:00:00.000Z');

  const untested = describeProviderImageInputState(
    {
      configured: true,
      apiKeyConfigured: true,
      model: 'MiniMax-M3',
      availableModels: ['MiniMax-M3'],
      modelListStatus: 'ready',
      capabilities: { vision: false, tools: true },
    },
    'ja-JP',
    now,
  );
  // P0 redirect: declared capabilities are already the fact — no probe is
  // required before the connection reads as missing vision.
  assert.equal(untested.status, 'missing_vision');

  const state = describeProviderImageInputState(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'MiniMax',
      baseUrl: 'https://api.minimaxi.com/v1',
      model: 'MiniMax-M3',
      protocol: 'openai_chat_completions_compatible',
      availableModels: ['MiniMax-M3'],
      modelListStatus: 'ready',
      capabilities: { vision: false, tools: true },
      lastTestResult: {
        ok: true,
        status: 'passed',
        checkedAt: '2026-07-13T09:45:00.000Z',
        providerName: 'MiniMax',
        baseUrl: 'https://api.minimaxi.com/v1',
        model: 'MiniMax-M3',
        protocol: 'openai_chat_completions_compatible',
        responseLanguage: 'ja-JP',
      },
    },
    'ja-JP',
    now,
  );

  assert.equal(state.status, 'missing_vision');
  assert.match(state.reason, /視覚|vision/);
  assert.match(state.detail, /画像|vision/);
});

test('describeProviderCapabilityMatrixGroups returns grouped matrix entries', () => {
  const { describeProviderCapabilityMatrixGroups } = require(providerStatusModulePath);

  const summary = describeProviderCapabilityMatrixGroups(
    {
      modelAliases: {
        'coach-fast': 'gpt-5-mini',
        'coach-deep': 'gpt-5.4',
      },
      taskBindings: {
        coach_reply: {
          alias: 'coach-fast',
          fallbackAliases: ['coach-deep'],
          requiredCapabilities: ['streaming', 'structuredOutput'],
        },
        coach_critique: {
          alias: 'coach-deep',
        },
      },
      modelCapabilities: {
        'gpt-5-mini': {
          chat: true,
          responses: true,
          streaming: true,
          tools: false,
          vision: false,
          embeddings: false,
          jsonSchema: false,
        },
      },
      capabilityFlags: {
        chat: true,
        responses: true,
        streaming: true,
        tools: true,
        vision: false,
        embeddings: false,
        jsonSchema: true,
      },
    },
    'en-US',
  );

  assert.deepEqual(summary.aliases, [
    { label: 'coach-fast', detail: 'gpt-5-mini' },
    { label: 'coach-deep', detail: 'gpt-5.4' },
  ]);
  assert.deepEqual(summary.taskBindings[0], {
    label: 'coach_reply',
    detail: 'alias coach-fast | required streaming+structuredOutput | fallback coach-deep',
  });
  assert.equal(summary.modelCapabilities[0].label, 'gpt-5-mini');
  assert.match(summary.modelCapabilities[0].detail, /Capabilities: chat/);
  assert.deepEqual(summary.capabilityFlags, ['chat', 'responses', 'streaming', 'tools', 'json schema']);
});

test('describeProviderCapabilityMatrixGroups uses plain language across every supported surface language', () => {
  const { describeProviderCapabilityMatrixGroups } = require(providerStatusModulePath);

  const cases = [
    { language: 'zh-CN', task: '教练回复' },
    { language: 'en-US', task: 'coach_reply' },
    { language: 'es-ES', task: 'respuesta del coach' },
    { language: 'fr-FR', task: 'réponse du coach' },
    { language: 'de-DE', task: 'Coach-Antwort' },
    { language: 'ja-JP', task: 'コーチの回答' },
    { language: 'ko-KR', task: '코치 답변' },
    { language: 'pt-BR', task: 'resposta do coach' },
  ];

  for (const expected of cases) {
    const groups = describeProviderCapabilityMatrixGroups(
      {
        taskBindings: {
          coach_reply: {
            alias: 'coach-fast',
          },
        },
      },
      expected.language,
    );

    assert.equal(groups.taskBindings[0].label, expected.task);
  }
});

test('a gateway 5xx reads as an upstream outage, not an unreachable provider', () => {
  const { providerErrorHint } = require(providerStatusModulePath);
  const languages = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

  for (const language of languages) {
    const hint = providerErrorHint({ modelErrorCategory: 'upstream_unavailable' }, language);
    assert.equal(
      typeof hint,
      'string',
      `no hint for upstream_unavailable in ${language}`,
    );
    assert.ok(
      hint.length > 10,
      `upstream_unavailable hint for ${language} is too short to be actionable: ${JSON.stringify(hint)}`,
    );
  }

  // The message must not tell the learner to fix what is not broken. A 502
  // proves the endpoint answered; sending someone to change the base URL or the
  // API key is the exact misdirection this category was introduced to stop.
  const zh = providerErrorHint({ modelErrorCategory: 'upstream_unavailable' }, 'zh-CN');
  assert.doesNotMatch(
    zh,
    /base ?url|api ?key|连不到|endpoint/i,
    `the 5xx hint still blames the local configuration: ${zh}`,
  );
  const en = providerErrorHint({ modelErrorCategory: 'upstream_unavailable' }, 'en-US');
  assert.doesNotMatch(
    en,
    /base ?url|api ?key|could not reach|check the /i,
    `the 5xx hint still blames the local configuration: ${en}`,
  );
});
