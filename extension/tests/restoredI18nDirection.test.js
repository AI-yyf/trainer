'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { transpileTsModule } = require('./helpers/loadWebviewModule');

const { isRtlLanguage, resolveTextDirection } = transpileTsModule('lib/i18n/direction.ts');

test('language direction recognizes future RTL locales without adding them to the copy table', () => {
  for (const language of ['ar', 'ar-EG', 'AR_sa', 'he-IL', 'fa-IR', 'ur-PK']) {
    assert.equal(resolveTextDirection(language), 'rtl', `${language} should use RTL`);
    assert.equal(isRtlLanguage(language), true, `${language} should be recognized as RTL`);
  }

  for (const language of ['zh-CN', 'en-US', 'ja-JP', 'xx-Unknown', '', undefined, null]) {
    assert.equal(resolveTextDirection(language), 'ltr', `${String(language)} should safely use LTR`);
    assert.equal(isRtlLanguage(language), false, `${String(language)} should not claim RTL`);
  }
});
