'use strict';

/**
 * Most copy tables are typed `Record<ComposerLanguage, …>`, so a locale that
 * goes missing fails `tsc`. A handful key the record by the zh-CN source
 * string instead, because the call sites pass the Chinese source. Those tables
 * have no compile-time protection, and their accessors fall back to the key
 * (`TABLE[key]?.[language] ?? key`) — so a missing locale does not fall back to
 * English, it shows the Chinese source string to a learner who reads none.
 *
 * These tests drive the gate against a throwaway copy of the real tables, so
 * the red cases are the real shape rather than a synthetic one, and they pin
 * the gate into `npm run check`.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = process.cwd();
const gatePath = path.join(repoRoot, 'scripts', 'verify-zh-keyed-copy-tables.mjs');
const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

// Kept in step with ZH_KEYED_TABLES in the gate: a fixture that omits a table
// would fail for the wrong reason.
const TABLE_FILES = [
  'extension/webview/src/lib/i18n/segments/coachMessagePartsCopy.ts',
  'extension/webview/src/lib/i18n/segments/coachArtifactBlockCopy.ts',
  'extension/webview/src/lib/i18n/segments/universalLearningPromptCopy.ts',
  'extension/webview/src/components/settings/telemetrySettingsCopy.ts',
];

const CHECKING_ENTRY =
  '  "核对中": {\n' +
  '    "en-US": "Checking",\n' +
  '    "es-ES": "Comprobando",\n' +
  '    "fr-FR": "Vérification",\n' +
  '    "de-DE": "Prüft",\n' +
  '    "ja-JP": "確認中",\n' +
  '    "ko-KR": "확인 중",\n' +
  '    "pt-BR": "Verificando",\n' +
  '  },';

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-zh-keyed-'));
  for (const relative of TABLE_FILES) {
    const target = path.join(root, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repoRoot, relative), target);
  }
  return root;
}

function runGate(root) {
  const args = root ? [gatePath, '--root', root] : [gatePath];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function withFixture(body) {
  const root = makeFixture();
  try {
    return body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function coachMessageParts(root) {
  return path.join(root, 'extension/webview/src/lib/i18n/segments/coachMessagePartsCopy.ts');
}

test('every zh-keyed copy table carries all seven non-Chinese locales', () => {
  const result = runGate();
  assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /all 7 non-Chinese locales present/);
});

test('a missing locale in a zh-keyed table fails the gate', () => {
  withFixture((root) => {
    const file = coachMessageParts(root);
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(source.includes(CHECKING_ENTRY), 'the fixture still has the entry under test');
    fs.writeFileSync(file, source.replace(CHECKING_ENTRY, CHECKING_ENTRY.replace('    "ko-KR": "확인 중",\n', '')));

    const result = runGate(root);
    assert.equal(result.status, 1, 'a locale that vanished must not pass');
    assert.match(
      result.stderr,
      /coachMessagePartsCopy\.ts:\d+ \[missing-locale\] COACH_MESSAGE_PARTS_TEXT\["核对中"\] has no ko-KR value/,
      'the gate names the table, the key and the locale',
    );
  });
});

test('an empty locale value fails the gate', () => {
  withFixture((root) => {
    const file = coachMessageParts(root);
    const source = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, source.replace('    "de-DE": "Prüft",', '    "de-DE": "",'));

    const result = runGate(root);
    assert.equal(result.status, 1, 'a blank translation must not pass');
    assert.match(result.stderr, /COACH_MESSAGE_PARTS_TEXT\["核对中"\] has no de-DE value/);
  });
});

test('a table whose file disappears fails the gate', () => {
  withFixture((root) => {
    fs.rmSync(path.join(root, 'extension/webview/src/components/settings/telemetrySettingsCopy.ts'));

    const result = runGate(root);
    assert.equal(result.status, 1, 'coverage that shrank silently must not report green');
    assert.match(result.stderr, /telemetrySettingsCopy\.ts \[missing-table\]/);
  });
});

test('a table whose declaration is renamed away fails the gate', () => {
  withFixture((root) => {
    const file = path.join(root, 'extension/webview/src/components/settings/telemetrySettingsCopy.ts');
    const source = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, source.replace('const TELEMETRY_SETTINGS_TEXT', 'const TELEMETRY_SETTINGS_TEXT_RENAMED'));

    const result = runGate(root);
    assert.equal(result.status, 1, 'a renamed table must not silently drop out of coverage');
    assert.match(result.stderr, /telemetrySettingsCopy\.ts#TELEMETRY_SETTINGS_TEXT \[missing-table\]/);
  });
});

test('the gate runs as part of npm run check', () => {
  assert.match(
    packageJson.scripts.check,
    /verify-zh-keyed-copy-tables\.mjs/,
    'npm run check must run the zh-keyed table gate, or CI never sees it',
  );
  assert.equal(
    packageJson.scripts['verify:zh-keyed-copy'],
    'node ./scripts/verify-zh-keyed-copy-tables.mjs',
    'the gate keeps a standalone entry point',
  );
});
