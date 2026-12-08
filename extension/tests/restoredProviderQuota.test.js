// Restored behavioral regression test. Original file: extension/tests/providerQuota.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Quota diagnosis in streaming and connection recovery for every UI language.
//
// Restoration: partial - 1 of 2 original test definitions kept, their code and assertions unchanged.
// Omitted original tests:
//   - "P0 redirect: quota exhaustion stays a hard-blocking category for real failures, while a historical quota test result is only a diagnostic warning"
//       fails at HEAD: isCoachProviderBlockingCategory is not a function
// Target: compiled shared modules (extension/dist/shared/src).
// Note: 1 kept test definition expands to one test per UI language at runtime.

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '../dist/shared/src');
const { providerErrorHint, describeProviderSendState, isCoachProviderBlockingCategory } = require(path.join(root, 'providerStatus.js'));
const { buildTrainerStreamingErrorMessage } = require(path.join(root, 'protocol.js'));

for (const language of ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR']) {
  test(`${language}: explicit quota diagnosis wins over HTTP 403 in streaming and connection recovery`, () => {
    const hint = providerErrorHint({ modelErrorCategory: 'quota_exhausted' }, language);
    assert.ok(hint);
    assert.equal(buildTrainerStreamingErrorMessage(language, 'HTTP 403 Forbidden', 'quota_exhausted'), hint);
    assert.notEqual(hint, providerErrorHint({ modelErrorCategory: 'invalid_key_or_permission' }, language));
    if (language !== 'en-US') {
      assert.notEqual(hint, providerErrorHint({ modelErrorCategory: 'quota_exhausted' }, 'en-US'));
    }
  });
}

test('streaming error formatter surfaces actionable causes instead of black-box fallback', () => {
  assert.match(
    buildTrainerStreamingErrorMessage('zh-CN', 'maximum context length exceeded (131072 tokens)'),
    /上下文上限/,
  );
  assert.match(
    buildTrainerStreamingErrorMessage('zh-CN', 'HTTP 502 Bad Gateway'),
    /HTTP 502/,
  );
  assert.match(
    buildTrainerStreamingErrorMessage('zh-CN', '流式回复中途中断'),
    /流式中途中断|未返回可见内容/,
  );
  assert.match(
    buildTrainerStreamingErrorMessage('zh-CN', 'Browser pairing token expired'),
    /本地服务未连接|配对已失效/,
  );
  assert.equal(
    buildTrainerStreamingErrorMessage('zh-CN', '上游代理拒绝了本次图片输入'),
    '上游代理拒绝了本次图片输入',
  );
  // Raw JSON or stack traces still stay hidden behind the safe localized fallback.
  assert.equal(
    buildTrainerStreamingErrorMessage('zh-CN', '{"error": {"code": 999}}'),
    'Trainer 这次没有完成回复。等一会儿再试一次。',
  );
});
