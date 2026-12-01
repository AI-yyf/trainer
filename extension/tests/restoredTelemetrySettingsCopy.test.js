'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const copyModule = loadWebviewModule('components/settings/telemetrySettingsCopy.ts');

const LANGUAGES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
const KEYS = ['title', 'detail', 'rowLabel', 'stateOn', 'stateOff', 'stateUnknown'];

test('telemetry consent copy is complete in all eight languages', () => {
  for (const language of LANGUAGES) {
    const copy = copyModule.telemetrySettingsCopy(language);
    for (const key of KEYS) {
      assert.equal(typeof copy[key], 'string', `${language}:${key} missing`);
      assert.ok(copy[key].length >= 6, `${language}:${key} too short`);
    }
  }
});

test('non-Chinese locales are actually translated (no zh fallback)', () => {
  for (const language of LANGUAGES) {
    if (language === 'zh-CN') continue;
    const copy = copyModule.telemetrySettingsCopy(language);
    const zhCopy = copyModule.telemetrySettingsCopy('zh-CN');
    for (const key of KEYS) {
      assert.notEqual(copy[key], zhCopy[key], `${language}:${key} fell back to the zh string`);
    }
  }
});

test('zh-CN uses the source strings', () => {
  const copy = copyModule.telemetrySettingsCopy('zh-CN');
  assert.equal(copy.title, '匿名遥测（可选）');
  assert.equal(copy.stateOff, '已关闭 · 不收集任何数据');
});
