'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const modulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'sidecarStatusCopy.js',
);

const { SIDECAR_STATUS_COPY, sidecarStatusMessage } = require(modulePath);

const LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];
const LATIN_LOCALES = new Set(['en-US', 'es-ES', 'fr-FR', 'de-DE', 'pt-BR']);
const CODES = Object.keys(SIDECAR_STATUS_COPY);

// The prose the sidecar process manager used to hardcode into
// SidecarStatus.detail. Moving it into a table must not change the English a
// learner (or an extension test) reads today.
const ENGLISH = {
  notStarted: 'Sidecar not started yet.',
  healthProbeMissed:
    'Sidecar is still running and may be processing a request. Its health check did not answer yet; it will be checked again before a restart.',
  notRunning: 'Sidecar is not running.',
  stopTimedOut: 'Sidecar did not stop before the workspace data operation timed out.',
  stopped: 'Sidecar stopped.',
  launchUnavailable: 'No Trainer sidecar binary or server source could be found.',
  launchRuntimeMissing:
    'This Trainer package does not include a verified runtime for {detail}. Install the Trainer VSIX built for {detail}, then reopen Trainer.',
  startFailed: 'Unable to start sidecar.',
  waitingForHealth: 'Waiting for sidecar health check.',
  stopFailedAfterInterrupt: 'Sidecar failed to stop after interruption.',
  startFailedDirtyStop: 'Sidecar failed to start and did not stop cleanly.',
  exited: 'Sidecar exited.',
  ready: 'Sidecar ready.',
};

function status(detailCode, detail) {
  return {
    lifecycle: 'stopped',
    host: '127.0.0.1',
    canStart: true,
    ...(detailCode === undefined ? {} : { detailCode }),
    ...(detail === undefined ? {} : { detail }),
  };
}

test('every sidecar detail code renders a non-empty sentence in all eight locales', () => {
  assert.deepEqual(CODES.slice().sort(), Object.keys(ENGLISH).sort());
  for (const code of CODES) {
    for (const language of LOCALES) {
      const text = sidecarStatusMessage(status(code), language);
      assert.equal(typeof text, 'string', `${code}/${language} should render text`);
      assert.ok(text.trim().length > 0, `${code}/${language} should not be empty`);
    }
  }
});

test('non-English locales are actually translated, not copied from English', () => {
  for (const code of CODES) {
    const english = sidecarStatusMessage(status(code), 'en-US');
    for (const language of LOCALES.filter((loc) => loc !== 'en-US')) {
      assert.notEqual(
        sidecarStatusMessage(status(code), language),
        english,
        `${code}/${language} should differ from the English sentence`,
      );
    }
  }
});

test('the English sentences are byte-identical to the prose the host used to hardcode', () => {
  for (const [code, expected] of Object.entries(ENGLISH)) {
    assert.equal(SIDECAR_STATUS_COPY[code]['en-US'], expected, `${code} English text drifted`);
    // A template with a {detail} placeholder renders differently once a detail
    // is supplied, so only compare the placeholder-free codes here.
    if (expected.includes('{detail}')) continue;
    assert.equal(sidecarStatusMessage(status(code), 'en-US'), expected, `${code} rendered English drifted`);
  }
});

test('a {detail} placeholder is substituted instead of appended', () => {
  const rendered = sidecarStatusMessage(
    status('launchRuntimeMissing', 'macOS Apple Silicon'),
    'en-US',
  );
  assert.equal(
    rendered,
    'This Trainer package does not include a verified runtime for macOS Apple Silicon. Install the Trainer VSIX built for macOS Apple Silicon, then reopen Trainer.',
  );
  assert.ok(!rendered.includes('{detail}'), 'the placeholder must not survive');
});

test('technical detail is appended in parentheses when the template has no placeholder', () => {
  assert.equal(
    sidecarStatusMessage(status('startFailed', 'spawn ENOENT'), 'en-US'),
    'Unable to start sidecar. (spawn ENOENT)',
  );
  assert.equal(sidecarStatusMessage(status('startFailed'), 'en-US'), 'Unable to start sidecar.');
  assert.equal(
    sidecarStatusMessage(status('exited', 'code=1, signal=SIGTERM'), 'en-US'),
    'Sidecar exited. (code=1, signal=SIGTERM)',
  );
});

test('a status without a detailCode keeps returning its raw detail', () => {
  assert.equal(sidecarStatusMessage(status(undefined, 'Sidecar ready.'), 'zh-CN'), 'Sidecar ready.');
  assert.equal(sidecarStatusMessage(status(undefined), 'zh-CN'), undefined);
});

test('an unknown language falls back to English rather than throwing', () => {
  assert.equal(
    sidecarStatusMessage(status('stopped'), 'xx-XX'),
    SIDECAR_STATUS_COPY.stopped['en-US'],
  );
});

test('no locale leaks another script into its copy', () => {
  for (const code of CODES) {
    for (const language of LOCALES) {
      const text = SIDECAR_STATUS_COPY[code][language];
      if (language === 'ja-JP') {
        assert.ok(!/[\uac00-\ud7af]/.test(text), `${code}/ja-JP contains Hangul`);
      }
      if (LATIN_LOCALES.has(language)) {
        assert.ok(
          !/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text),
          `${code}/${language} contains CJK, Kana or Hangul`,
        );
      }
    }
  }
});
