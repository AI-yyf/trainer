'use strict';

// The personal browser service's own dead end: the extension forwards only the
// URL, title and selection, so when the sidecar refuses to fetch, the learner
// cannot do anything about it from the browser. The message that names no way
// out is the whole failure — every language has to name the setting or the
// environment variable that turns fetching back on.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const TrainerCapture = require(path.resolve(__dirname, '..', '..', 'browser-extension', 'shared.js'));

const SUPPORTED_LOCALES = ['zh', 'en', 'es', 'fr', 'de', 'ja', 'ko', 'pt'];

test('the network-disabled message names a way out in every language', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const message = TrainerCapture.COPY[locale].errNetworkDisabled;
    assert.equal(typeof message, 'string', `${locale}.errNetworkDisabled must be a string`);
    assert.ok(
      message.includes('trainer.research.networkEnabled'),
      `${locale} must name the setting that turns fetching on`
    );
    assert.ok(
      message.includes('TRAINER_ENABLE_NETWORK_FETCH=1'),
      `${locale} must name the environment variable that restarts the standalone sidecar with fetching on`
    );
  }
});

test('a 409 network_disabled answer is shown as that actionable message', () => {
  // Exactly what the sidecar answers when the lane may not download a source.
  const body = {
    detail: {
      code: 'network_disabled',
      message: 'Network source acquisition is disabled by Trainer configuration (enable network fetch in Trainer settings).'
    }
  };
  for (const locale of SUPPORTED_LOCALES) {
    const dict = TrainerCapture.copyFor(locale);
    assert.equal(TrainerCapture.describeHttpError(409, body, dict), dict.errNetworkDisabled);
  }
});
