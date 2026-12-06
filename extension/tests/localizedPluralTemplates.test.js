'use strict';

/**
 * A count template is filled with `String.replace`, which replaces the first
 * occurrence and leaves the rest. A template that names the same slot twice
 * therefore puts the placeholder itself on screen — German used to spell its
 * plural with a second `{n}`, so a learner on a German UI read
 * "3 Ressource{n}".
 *
 * The same slot also has to inflect. A template that bakes the plural stem in
 * and then appends `{s}` reads "1 recursos adjuntos" for one and
 * "3 recursos adjuntoss" for three; the tables already handle that with the
 * parenthetical form, and this test keeps them honest.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const LANGUAGES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

const appUi = loadWebviewModule('lib/i18n/appUiCopy.ts');
const bubble = loadWebviewModule('lib/i18n/segments/coachMessageBubbleCopy.ts');

function collectStrings(value, trail, out) {
  if (typeof value === 'string') {
    out.push([trail, value]);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectStrings(item, `${trail}[${index}]`, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      collectStrings(item, `${trail}.${key}`, out);
    }
  }
}

test('no localized template names the same slot twice', () => {
  const strings = [];
  for (const [name, exported] of Object.entries(appUi)) {
    if (exported && typeof exported === 'object') {
      collectStrings(exported, name, strings);
    }
  }
  assert.ok(strings.length > 1000, `the scan reached the copy tables (${strings.length} strings)`);

  const repeated = [];
  for (const [trail, text] of strings) {
    const counts = new Map();
    for (const match of text.matchAll(/\{([a-zA-Z_]+)\}/g)) {
      counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
    }
    for (const [slot, count] of counts) {
      if (count > 1) {
        repeated.push(`${trail} names {${slot}} ${count} times: ${text}`);
      }
    }
  }
  assert.deepEqual(repeated, [], 'a second occurrence survives String.replace and reaches the UI');
});

test('every resource count reads correctly for one and for many, in every language', () => {
  for (const key of ['这次会附带 {n} 份资料', '{n} 份资料', '{count} 份资料', '附带 {n} 份资料']) {
    for (const language of LANGUAGES) {
      const template = appUi.appUiCopy(language, key);
      assert.ok(template, `${key} exists for ${language}`);
      for (const count of [1, 3]) {
        const rendered = template
          .replace('{n}', String(count))
          .replace('{count}', String(count))
          .replace('{s}', count === 1 ? '' : 's');
        assert.equal(
          /\{[a-zA-Z_]+\}/.test(rendered),
          false,
          `${key} (${language}, ${count}) leaves a placeholder on screen: ${rendered}`,
        );
      }
    }
  }
});

test('a plural stem is never given a second plural ending', () => {
  // "Ressourcen" + "{s}" was "Ressourcens"; the same shape in es/fr/pt was
  // "recursos adjuntoss". The parenthetical form is what the tables use instead.
  const doubled = /Ressourcens|Einträges|recursos adjuntoss|ressources jointess|recursos anexadoss|recursos importadoss|ressources importéess|recursos importadoss/;
  for (const key of ['这次会附带 {n} 份资料', '{n} 份资料', '{count} 份资料', '附带 {n} 份资料']) {
    for (const language of LANGUAGES) {
      for (const count of [1, 3]) {
        const rendered = appUi
          .appUiCopy(language, key)
          .replace('{n}', String(count))
          .replace('{count}', String(count))
          .replace('{s}', count === 1 ? '' : 's');
        assert.equal(
          doubled.test(rendered),
          false,
          `${key} (${language}, ${count}) doubles its plural: ${rendered}`,
        );
      }
    }
  }
});

test('the message bubble trail counts leave no placeholder behind', () => {
  for (const key of ['已查阅 {n} 个文件', '已核对 {n} 项上下文', '，另核对 {k} 项上下文', '，其中 {f} 步需要重试']) {
    for (const language of LANGUAGES) {
      const template = bubble.coachMessageBubbleCopy(language, key);
      assert.ok(template, `${key} exists for ${language}`);
      const rendered = template
        .replace('{n}', '3')
        .replace('{k}', '3')
        .replace('{f}', '3')
        .replace('{s}', 's');
      assert.equal(
        /\{[a-zA-Z_]+\}/.test(rendered),
        false,
        `${key} (${language}) leaves a placeholder on screen: ${rendered}`,
      );
    }
  }
});
