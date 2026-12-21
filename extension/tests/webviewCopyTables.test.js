'use strict';

/**
 * The copy tables that a language switch touches have to live where the
 * gates can see them.
 *
 * A table that lives beside the component that renders it is invisible to
 * `verify-i18n-completeness.mjs`: a ninth language would simply miss it and
 * the gate would stay green. The same holds for the copy-vocabulary gate,
 * which never looked at `extension/webview/src/app` at all.
 *
 * These tests pin the migrated tables to their new home, check that every
 * locale really is written (not an English fallback with the accents
 * stripped), and drive the messages a learner actually reads.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  React,
  renderToStaticMarkup,
  loadWebviewModule,
  withFakeWindow,
} = require('./helpers/loadWebviewModule');

const repoRoot = process.cwd();
const LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
const LATIN_LOCALES = ['en-US', 'es-ES', 'fr-FR', 'de-DE', 'pt-BR'];
const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'];

const richContentSource = fs.readFileSync(
  path.join(repoRoot, 'extension', 'webview', 'src', 'components', 'coach', 'MessageRichContent.tsx'),
  'utf8',
);
const appHelpersSource = fs.readFileSync(
  path.join(repoRoot, 'extension', 'webview', 'src', 'app', 'helpers', 'operationMessages.ts'),
  'utf8',
);
const i18nGateSource = fs.readFileSync(
  path.join(repoRoot, 'scripts', 'verify-i18n-completeness.mjs'),
  'utf8',
);
const vocabularyGateSource = fs.readFileSync(
  path.join(repoRoot, 'scripts', 'verify-copy-vocabulary.mjs'),
  'utf8',
);

function readAllStrings(value, trail, out) {
  if (typeof value === 'string') {
    out.push([trail, value]);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => readAllStrings(item, `${trail}[${index}]`, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      readAllStrings(item, `${trail}.${key}`, out);
    }
  }
}

/** A locale must not leak another script's alphabet into its copy. */
function assertNoCrossScriptLeak(locale, label, text) {
  if (locale === 'ja-JP') {
    assert.doesNotMatch(text, /[\uac00-\ud7af]/u, `${label} leaks Hangul into ja-JP`);
  }
  if (LATIN_LOCALES.includes(locale)) {
    assert.doesNotMatch(
      text,
      /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/u,
      `${label} leaks CJK/Kana/Hangul into ${locale}`,
    );
  }
}

test('the callout labels live in the i18n segment and cover all eight languages', () => {
  const rich = loadWebviewModule('lib/i18n/segments/messageRichContentCopy.ts');
  assert.equal(typeof rich.CALLOUT_LABELS, 'object', 'the segment exports the callout table');

  for (const locale of LOCALES) {
    const labels = rich.CALLOUT_LABELS[locale];
    assert.ok(labels, `${locale} has callout labels`);
    for (const kind of CALLOUT_KINDS) {
      const label = labels[kind];
      assert.equal(typeof label, 'string', `${locale}.${kind} is a string`);
      assert.ok(label.trim().length > 0, `${locale}.${kind} is not empty`);
      assertNoCrossScriptLeak(locale, `${locale}.${kind}`, label);
    }
  }
});

test('the renderer reads the shared callout table instead of a local one', () => {
  assert.doesNotMatch(
    richContentSource,
    /const\s+CALLOUT_LABELS\b/,
    'MessageRichContent.tsx must not declare its own callout table',
  );
  assert.doesNotMatch(
    richContentSource,
    /CALLOUT_LABELS\["en-US"\]/,
    'the unreachable en-US fallback is gone: ComposerLanguage is a closed union',
  );
  assert.match(
    richContentSource,
    /from\s+"[^"]*messageRichContentCopy"/,
    'the renderer imports the shared copy segment',
  );
});

test('the i18n gate watches every migrated copy table', () => {
  for (const table of [
    'CALLOUT_LABELS',
    'RESOURCE_OPERATION_FAILURE_COPY',
    'PARTIAL_RESOURCE_DELETION_COPY',
  ]) {
    assert.ok(
      i18nGateSource.includes(table),
      `${table} is registered in the i18n completeness gate`,
    );
  }
});

test('a callout renders its label in the learner language', async () => {
  let MessageRichContent;
  let loadMarkdownPlugins;

  withFakeWindow(() => {
    ({ MessageRichContent, loadMarkdownPlugins } = loadWebviewModule(
      'components/coach/MessageRichContent.tsx',
      { cache: false },
    ));
  });
  await loadMarkdownPlugins();

  const labels = loadWebviewModule('lib/i18n/segments/messageRichContentCopy.ts').CALLOUT_LABELS;
  withFakeWindow(() => {
    for (const locale of LOCALES) {
      const html = renderToStaticMarkup(
        React.createElement(MessageRichContent, {
          body: '> [!IMPORTANT] 关键不变量\n> 动量映射在群作用下保持等变。',
          language: locale,
        }),
      );
      assert.match(html, /message-callout--important/, `${locale} renders the callout`);
      assert.match(html, /data-callout="important"/, `${locale} keeps the callout kind`);
      assert.ok(
        html.includes(labels[locale].important),
        `${locale} shows its own callout label (${labels[locale].important})`,
      );
    }
  });
});

test('the resource operation copy lives in a segment and is complete', () => {
  const copy = loadWebviewModule('lib/i18n/segments/resourceOperationCopy.ts');
  assert.equal(
    typeof copy.RESOURCE_OPERATION_FAILURE_COPY,
    'object',
    'the segment exports the operation failure table',
  );
  assert.equal(
    typeof copy.PARTIAL_RESOURCE_DELETION_COPY,
    'object',
    'the segment exports the partial deletion table',
  );

  for (const locale of LOCALES) {
    const operation = copy.RESOURCE_OPERATION_FAILURE_COPY[locale];
    assert.ok(operation, `${locale} has operation failure copy`);
    for (const kind of ['upload', 'index']) {
      const text = operation[kind];
      assert.equal(typeof text, 'string', `${locale}.${kind} is a string`);
      assert.ok(text.trim().length > 0, `${locale}.${kind} is not empty`);
      assertNoCrossScriptLeak(locale, `${locale}.${kind}`, text);
    }

    const deletion = copy.PARTIAL_RESOURCE_DELETION_COPY[locale];
    assert.ok(deletion, `${locale} has partial deletion copy`);
    for (const part of ['deleted', 'failed', 'summary']) {
      const text = deletion[part];
      assert.equal(typeof text, 'string', `${locale}.${part} is a string`);
      assert.ok(text.trim().length > 0, `${locale}.${part} is not empty`);
      assertNoCrossScriptLeak(locale, `${locale}.${part}`, text);
    }
  }

  assert.doesNotMatch(
    appHelpersSource,
    /Record<\s*ComposerLanguage\s*,\s*Record<"upload"\s*\|\s*"index"/,
    'appHelpers.tsx no longer keeps a local operation copy table',
  );
  assert.match(
    appHelpersSource,
    /from\s+"[^"]*i18n\/segments\/resourceOperationCopy"/,
    'appHelpers.tsx reads the copy from the i18n segment',
  );
});

test('the operation failure copy is written, not an English fallback without accents', () => {
  const copy = loadWebviewModule('lib/i18n/segments/resourceOperationCopy.ts');
  const operation = copy.RESOURCE_OPERATION_FAILURE_COPY;

  assert.ok(operation['es-ES'].upload.includes('demás'), 'es-ES keeps the accent in además');
  assert.ok(!operation['es-ES'].upload.includes('demas'), 'es-ES has no stripped además');
  assert.ok(operation['es-ES'].index.includes('índice'), 'es-ES keeps the accent in índice');

  assert.ok(operation['fr-FR'].upload.includes('éléments'), 'fr-FR keeps the accent in éléments');
  assert.ok(operation['fr-FR'].upload.includes('été'), 'fr-FR keeps the accent in été');
  assert.ok(operation['fr-FR'].upload.includes('importés'), 'fr-FR keeps the accent in importés');
  assert.ok(!operation['fr-FR'].upload.includes('ete importes'), 'fr-FR has no stripped importés');

  assert.ok(operation['de-DE'].upload.includes('verfügbar'), 'de-DE keeps the umlaut in verfügbar');
  assert.ok(!operation['de-DE'].upload.includes('verfugbar'), 'de-DE has no stripped verfügbar');

  assert.ok(operation['pt-BR'].upload.includes('disponíveis'), 'pt-BR keeps the accent in disponíveis');
  assert.ok(operation['pt-BR'].upload.includes('não'), 'pt-BR keeps the accent in não');
  assert.ok(operation['pt-BR'].index.includes('índice'), 'pt-BR keeps the accent in índice');
  assert.ok(!operation['pt-BR'].upload.includes('disponiveis'), 'pt-BR has no stripped disponíveis');

  // No locale may reuse the English sentence as its own copy.
  const englishUpload = operation['en-US'].upload;
  for (const locale of LOCALES.filter((item) => item !== 'en-US')) {
    assert.notEqual(
      operation[locale].upload,
      englishUpload,
      `${locale}.upload is not the English sentence`,
    );
    assert.notEqual(
      operation[locale].index,
      operation['en-US'].index,
      `${locale}.index is not the English sentence`,
    );
  }
});

test('the copy-vocabulary gate reads the app directory', () => {
  // The gate scans whole source trees instead of a hand-picked list of
  // directories, so `app/` is covered by the webview root. A list of paths
  // would silently stop covering new components and CI would still be green.
  assert.match(
    vocabularyGateSource,
    /"extension\/webview\/src"/,
    'the webview source tree, which contains app/, is scanned for banned learner-visible terms',
  );
});

test('a partly failed deletion is reported in the learner language', () => {
  const { sanitizeHostFailureMessage } = loadWebviewModule('app/appHelpers.tsx');

  const partialMessage = (text) => ({
    type: 'operation/status',
    payload: { tone: 'error', message: text },
  });

  const sanitized = (locale, text) =>
    sanitizeHostFailureMessage(partialMessage(text), locale).payload.message;

  const withCounts = 'Deleted 2 resources. 3 resources could not be deleted.';
  const withSummary =
    'Deleted 2 resources. 3 resources could not be deleted. The workspace summary could not be refreshed.';

  assert.equal(
    sanitized('en-US', withCounts),
    'Deleted 2 resources. 3 could not be deleted.',
    'the English wording is unchanged',
  );
  assert.equal(
    sanitized('zh-CN', withCounts),
    '已删除 2 项资料；3 项未能删除。',
    'the Chinese wording is unchanged',
  );
  assert.equal(
    sanitized('en-US', withSummary),
    'Deleted 2 resources. 3 could not be deleted. The resource summary did not refresh. Reopen Resources to verify the current state.',
    'the English summary sentence still follows the counts',
  );
  assert.equal(
    sanitized('zh-CN', withSummary),
    '已删除 2 项资料；3 项未能删除。资料库摘要尚未刷新，请重新打开资料库确认当前状态。',
    'the Chinese summary sentence still follows the counts',
  );
  assert.equal(
    sanitized('en-US', 'Deleted 1 resource. 1 resource could not be deleted.'),
    'Deleted 1 resource. 1 could not be deleted.',
    'the singular reads as one resource',
  );

  const englishCopy = sanitized('en-US', withCounts);
  const markers = {
    'es-ES': 'recurso',
    'fr-FR': 'ressource',
    'de-DE': 'Materialien',
    'ja-JP': '削除',
    'ko-KR': '삭제',
    'pt-BR': 'recurso',
  };
  for (const [locale, marker] of Object.entries(markers)) {
    const text = sanitized(locale, withCounts);
    assert.notEqual(text, englishCopy, `${locale} does not fall back to English`);
    assert.ok(text.includes(marker), `${locale} says it in its own language (${text})`);
    assert.ok(text.includes('2'), `${locale} keeps the deleted count`);
    assert.ok(text.includes('3'), `${locale} keeps the failed count`);
    assert.doesNotMatch(text, /\{[a-zA-Z_]+\}/u, `${locale} leaves no placeholder on screen`);
  }
});

test('a partly finished upload is reported in the learner language', () => {
  const { sanitizeHostFailureMessage } = loadWebviewModule('app/appHelpers.tsx');
  const copy = loadWebviewModule('lib/i18n/segments/resourceOperationCopy.ts');

  const sanitized = (locale, kind) =>
    sanitizeHostFailureMessage(
      {
        type: 'operation/status',
        payload: { tone: 'error', message: 'The import stopped before it finished.' },
      },
      locale,
      false,
      kind,
    ).payload.message;

  for (const locale of LOCALES) {
    for (const kind of ['upload', 'index']) {
      assert.equal(
        sanitized(locale, kind),
        copy.RESOURCE_OPERATION_FAILURE_COPY[locale][kind],
        `${locale}.${kind} shows its own copy`,
      );
    }
  }
});

test('no copy table names the same slot twice', () => {
  const modules = [
    loadWebviewModule('lib/i18n/segments/resourceOperationCopy.ts'),
    loadWebviewModule('lib/i18n/segments/messageRichContentCopy.ts'),
  ];
  const strings = [];
  for (const mod of modules) {
    for (const [name, exported] of Object.entries(mod)) {
      if (exported && typeof exported === 'object') {
        readAllStrings(exported, name, strings);
      }
    }
  }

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
