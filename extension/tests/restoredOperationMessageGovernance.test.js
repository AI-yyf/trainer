'use strict';

// Behavior tests for the pure operation-message governance module
// (extension/webview/src/lib/operationMessageGovernance.ts):
//   - generic completion notices localize without overwriting explicit text;
//   - surface attribution: mismatch/attestation codes always scope to "training",
//     explicit surface wins for other codes, plan_revision_conflict/live_plan_task_gate
//     auto-scope to "plan", non-search resource operations scope to "resources",
//     and generic notices stay "global";
//   - failure sanitization: only error-tone messages are rewritten; curated/known
//     local recovery copy survives verbatim, typed codes resolve cleanly in all
//     eight languages, and unknown raw errors collapse to generic recovery copy.

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const governance = loadWebviewModule('lib/operationMessageGovernance.ts');
const {
  attestationUndeliveredMessage,
  operationScopeChangedMessage,
  operationStatusMessageText,
  recoverableFailureMessage,
  resolveOperationMessageSurface,
  sanitizeOperationFailureMessage,
  trainingVerificationTargetMismatchMessage,
} = governance;

const LANGUAGES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

test('generic completion notices localize without changing errors or specific operation facts', () => {
  const completion = {
    tone: 'success',
    code: 'operation_completed',
    message: '',
    providerTest: { ok: false },
  };
  const original = structuredClone(completion);
  const copies = LANGUAGES.map((language) => operationStatusMessageText(completion, language));
  assert.equal(new Set(copies).size, 8);
  assert.equal(copies[0], '操作已完成。');
  assert.equal(copies[1], 'Action completed.');
  for (const copy of copies) {
    assert.doesNotMatch(copy, /\[\[|Trainer action completed/);
  }
  assert.deepEqual(completion, original);

  for (const language of LANGUAGES) {
    assert.equal(
      operationStatusMessageText({ tone: 'error', code: 'operation_completed', message: 'Raw detail' }, language),
      'Raw detail',
    );
    assert.equal(
      operationStatusMessageText(
        { tone: 'success', code: 'operation_completed', message: 'Saved, but connection verification failed.' },
        language,
      ),
      'Saved, but connection verification failed.',
    );
    assert.equal(
      operationStatusMessageText({ tone: 'info', code: 'operation_completed', message: 'Info note' }, language),
      'Info note',
    );
  }
});

test('rejected scope changes explain that the action did not run in all eight languages', () => {
  const copies = new Set();
  for (const language of LANGUAGES) {
    const result = sanitizeOperationFailureMessage(
      {
        tone: 'error',
        code: 'operation_scope_changed',
        message: 'hidden host detail',
      },
      language,
    );
    assert.equal(result.message, operationScopeChangedMessage(language));
    assert.ok(result.message.length > 20);
    assert.ok(!result.message.includes('[['));
    assert.ok(!result.message.includes('hidden host detail'));
    assert.equal(resolveOperationMessageSurface(result), 'global');
    copies.add(result.message);
  }
  assert.equal(copies.size, 8);
});

test('surface attribution: explicit surface wins over plan codes', () => {
  assert.equal(
    resolveOperationMessageSurface(
      { tone: 'error', code: 'plan_revision_conflict', currentRevision: '7', message: '' },
      'resources',
    ),
    'resources',
  );
  assert.equal(
    resolveOperationMessageSurface(
      { tone: 'error', code: 'live_plan_task_gate', gateKind: 'no_live', message: '' },
      'training',
    ),
    'training',
  );
});

test('surface attribution: plan conflict and live-plan gate codes auto-scope to plan', () => {
  assert.equal(
    resolveOperationMessageSurface({ tone: 'error', code: 'plan_revision_conflict', currentRevision: '12', message: '' }),
    'plan',
  );
  assert.equal(
    resolveOperationMessageSurface({ tone: 'error', code: 'plan_revision_conflict', message: '' }),
    'plan',
  );
  assert.equal(
    resolveOperationMessageSurface({ tone: 'error', code: 'live_plan_task_gate', gateKind: 'no_live', message: '' }),
    'plan',
  );
  assert.equal(
    resolveOperationMessageSurface({ tone: 'error', code: 'live_plan_task_gate', gateKind: 'leftover', message: '' }),
    'plan',
  );
});

test('surface attribution: provider/settings domain calls without an explicit surface stay global', () => {
  assert.equal(
    resolveOperationMessageSurface({
      tone: 'error',
      message: '连接还没有通过。请检查服务地址、API key 和模型名称，然后再试一次。',
    }),
    'global',
  );
  assert.equal(resolveOperationMessageSurface({ tone: 'info', message: 'Coach settings saved.' }), 'global');
  assert.equal(resolveOperationMessageSurface(undefined), 'global');
});

test('failure sanitization leaves non-error messages untouched', () => {
  const message = { tone: 'info', message: 'Coach settings saved.' };
  assert.deepEqual(sanitizeOperationFailureMessage(message, 'zh-CN'), message);
});

test('failure sanitization rewrites plan conflicts with currentRevision into localized plan copy', () => {
  const sanitized = sanitizeOperationFailureMessage(
    { tone: 'error', code: 'plan_revision_conflict', currentRevision: '9', message: 'stale payload' },
    'zh-CN',
  );
  assert.equal(sanitized.tone, 'error');
  assert.equal(sanitized.message, '计划已被另一个窗口修改（当前版本 9）。请刷新后重试，系统已阻止覆盖。');

  const unknownRevision = sanitizeOperationFailureMessage(
    { tone: 'error', code: 'plan_revision_conflict', message: '' },
    'en-US',
  );
  assert.match(unknownRevision.message, /current revision \?/);
});

test('failure sanitization rewrites live-plan gates into the localized plan message', () => {
  const noLive = sanitizeOperationFailureMessage(
    { tone: 'error', code: 'live_plan_task_gate', gateKind: 'no_live', message: 'x' },
    'en-US',
  );
  assert.match(noLive.message, /No live plan is bound/);

  const leftover = sanitizeOperationFailureMessage(
    { tone: 'error', code: 'live_plan_task_gate', gateKind: 'leftover', message: 'x' },
    'en-US',
  );
  assert.match(leftover.message, /Only leftover plan traces remain/);
});

test('failure sanitization keeps curated and known local recovery copy verbatim and collapses unknown errors', () => {
  const known = '还没连上模型。检查一下设置，再试一次。';
  assert.equal(
    sanitizeOperationFailureMessage({ tone: 'error', message: known }, 'zh-CN').message,
    known,
  );
  const curated = { tone: 'error', curated: true, message: 'Custom curated host copy.' };
  assert.equal(sanitizeOperationFailureMessage(curated, 'en-US').message, 'Custom curated host copy.');

  const unknown = 'Some raw host error nobody should read';
  assert.equal(
    sanitizeOperationFailureMessage({ tone: 'error', message: unknown }, 'zh-CN').message,
    recoverableFailureMessage('operation', 'zh-CN'),
  );
});

test('training card generation failures keep a specific reason and retry entry', () => {
  const zh = sanitizeOperationFailureMessage(
    { tone: 'error', code: 'training_card_generation_failed', message: 'Provider request failed.' },
    'zh-CN',
  );
  assert.match(zh.message, /训练卡没有生成成功/);
  assert.match(zh.message, /开始训练/);
  const en = sanitizeOperationFailureMessage(
    { tone: 'error', code: 'training_card_generation_failed', message: 'Provider request failed.' },
    'en-US',
  );
  assert.match(en.message, /training card/i);
  assert.match(en.message, /Start training/i);
});

test('uncertain attestation delivery localizes to Training in all eight languages and preserves identity', () => {
  const copies = new Set();
  for (const language of LANGUAGES) {
    const operation = {
      tone: 'error',
      code: 'attestation_undelivered',
      message: 'ambiguous timeout',
      requestId: 'verify-request',
      workspaceId: 'current-workspace',
      sessionId: 'current-session',
      cardId: 'current-card',
    };
    const sanitized = sanitizeOperationFailureMessage(operation, language);
    assert.equal(sanitized.requestId, operation.requestId);
    assert.equal(sanitized.workspaceId, operation.workspaceId);
    assert.equal(sanitized.sessionId, operation.sessionId);
    assert.equal(sanitized.cardId, operation.cardId);
    assert.equal(sanitized.message, attestationUndeliveredMessage(language));
    assert.ok(!sanitized.message.includes('ambiguous timeout'));
    assert.equal(resolveOperationMessageSurface(operation, 'resources'), 'training');
    copies.add(sanitized.message);
  }
  assert.equal(copies.size, 8);
  assert.match(attestationUndeliveredMessage('en-US'), /not been confirmed as saved/);
});

test('operation notices resolve each new owner without inheriting a prior surface', () => {
  assert.equal(
    resolveOperationMessageSurface({
      operationMessage: {
        tone: 'success',
        message: 'Upload complete',
        resourceOperation: { kind: 'upload', requestId: 'op-1' },
      },
    }),
    'resources',
  );
  assert.equal(
    resolveOperationMessageSurface({
      operationMessage: {
        tone: 'success',
        message: 'Found 2',
        resourceOperation: { kind: 'search', requestId: 'op-search' },
      },
    }),
    'global',
  );
  assert.equal(
    resolveOperationMessageSurface({
      operationMessage: { tone: 'error', message: 'Revision conflict' },
      planStateFailure: true,
    }),
    'plan',
  );
  assert.equal(
    resolveOperationMessageSurface({
      operationMessage: { tone: 'error', message: 'Validation error' },
      explicitSurface: 'training',
    }),
    'training',
  );
  assert.equal(
    resolveOperationMessageSurface({ operationMessage: { tone: 'info', message: 'Later global notice' } }),
    'global',
  );
  assert.equal(resolveOperationMessageSurface({ explicitSurface: 'plan' }), 'global');
});

test('a refused verification target is a localized Training notice, even with another explicit surface', () => {
  const messages = new Set();
  for (const language of LANGUAGES) {
    const operation = {
      requestId: 'request-owned',
      commandId: 'trainer.remote.verifyActiveFile',
      targetId: 'scenario',
      tone: 'error',
      code: 'training_verification_target_mismatch',
      message: 'hidden raw host detail',
    };
    const sanitized = sanitizeOperationFailureMessage(operation, language);
    assert.equal(sanitized.message, trainingVerificationTargetMismatchMessage(language));
    assert.equal(sanitized.requestId, operation.requestId);
    assert.equal(sanitized.commandId, operation.commandId);
    assert.equal(sanitized.targetId, operation.targetId);
    assert.equal(resolveOperationMessageSurface(operation, 'global'), 'training');
    assert.doesNotMatch(sanitized.message, /\[\[|hidden raw host detail|workspace or conversation|工作区或会话/);
    messages.add(sanitized.message);
  }
  assert.equal(messages.size, 8);
  assert.match(trainingVerificationTargetMismatchMessage('en-US'), /Verification was not started/);
});
