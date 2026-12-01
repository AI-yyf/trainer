'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const expectedLanguages = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
const baseLanguage = 'en-US';

const loadCopyModule = () => loadWebviewModule('lib/i18n/copy.ts');

const APP_UI_IDENTICAL_ALLOWLIST = new Set([
  'Personal',
  'Coach',
  'Auto',
  'Standard',
  'System',
  'Plan: {v}',
]);

test('appUiCopy carries real translations, not English placeholders', () => {
  const { APP_UI_TEXT } = loadWebviewModule('lib/i18n/appUiCopy.ts');
  const placeholderOnly = /^[^A-Za-z]*(\{[a-zA-Z]+\}[^A-Za-z]*)+$/;

  for (const key of Object.keys(APP_UI_TEXT)) {
    const row = APP_UI_TEXT[key];
    assert.ok(row[baseLanguage], `${key} must define ${baseLanguage}`);
    for (const language of expectedLanguages) {
      if (language === 'zh-CN') {
        // The Chinese source string is the record key; there is no zh-CN row.
        continue;
      }
      assert.ok(
        typeof row[language] === 'string' && row[language].trim(),
        `${language}.${key} must be non-empty`,
      );
      if (language === baseLanguage) {
        continue;
      }
      const value = row[language];
      if (value === row[baseLanguage]) {
        assert.ok(
          APP_UI_IDENTICAL_ALLOWLIST.has(value) || placeholderOnly.test(value),
          `${language}.${key} still carries the English placeholder: ${JSON.stringify(value)}`,
        );
      }
    }
  }
});

test('localized copy preserves every placeholder in the English base', () => {
  const { copyTable } = loadCopyModule();
  const base = copyTable[baseLanguage];
  const placeholder = /\{[a-zA-Z]+\}/g;

  for (const language of expectedLanguages) {
    if (language === baseLanguage) {
      continue;
    }
    const entry = copyTable[language];
    for (const key of Object.keys(base)) {
      const expected = (base[key].match(placeholder) ?? []).sort();
      const actual = (entry[key].match(placeholder) ?? []).sort();
      assert.deepEqual(actual, expected, `${language}.${key} must keep the English placeholders`);
    }
  }
});

test('settings connection copy stays neutral when the model is already ready', () => {
  const { resolveCopy } = loadCopyModule();
  const chineseCopy = resolveCopy('zh-CN');

  assert.equal(chineseCopy.settingsSetupSection, '模型连接');
  assert.equal(chineseCopy.configureProviderFirst, '还不能开始对话。请在“设置”里完成模型连接。');
  assert.equal(chineseCopy.networkError, '没能连上服务，请检查网络后再试');

  for (const language of expectedLanguages) {
    assert.notEqual(
      resolveCopy(language).settingsSetupSection.trim(),
      '',
      `${language} should provide a neutral settings connection heading`,
    );
  }
});

test('workspace admission copy makes the choice and its persistence boundary clear', () => {
  const { resolveCopy } = loadCopyModule();
  const chineseCopy = resolveCopy('zh-CN');
  const englishCopy = resolveCopy('en-US');

  assert.match(chineseCopy.workspaceAdmissionProjectFoundDetail, /读取项目结构.*不会修改文件/);
  assert.match(chineseCopy.onboardingProjectDiscoveryNote, /连接模型后.*当前项目.*不会修改文件/);
  assert.match(chineseCopy.workspaceAdmissionBrowseDetail, /不会启动项目对话.*不会保存学习记录/);
  assert.match(chineseCopy.workspaceAdmissionIgnoredDetail, /不会读取或管理/);
  assert.match(chineseCopy.workspaceAdmissionDelete, /删除项目/);
  assert.match(englishCopy.workspaceAdmissionProjectFoundDetail, /read the project structure.*never modifies files/i);
  assert.match(englishCopy.workspaceAdmissionBrowseDetail, /coaching and saved learning records stay off/i);
  assert.match(englishCopy.workspaceAdmissionDelete, /Delete project/i);
  assert.notEqual(englishCopy.workspaceAdmissionDelete, englishCopy.workspaceAdmissionIgnore);
});
