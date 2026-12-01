'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const supportedLanguages = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

test('central Composer field labels resolve in every supported language', () => {
  const { resolveCopy } = loadWebviewModule('lib/i18n/copy.ts');
  const expectedLabels = {
    'zh-CN': '\u6d88\u606f\u8f93\u5165\u6846',
    'en-US': 'Message composer',
    'es-ES': 'Campo de mensaje',
    'fr-FR': 'Zone de message',
    'de-DE': 'Nachrichtenfeld',
    'ja-JP': '\u30e1\u30c3\u30bb\u30fc\u30b8\u5165\u529b\u6b04',
    'ko-KR': '\uba54\uc2dc\uc9c0 \uc785\ub825\ub780',
    'pt-BR': 'Campo de mensagem',
  };

  for (const language of supportedLanguages) {
    assert.equal(resolveCopy(language).composerAccessibility, expectedLabels[language]);
  }
});
