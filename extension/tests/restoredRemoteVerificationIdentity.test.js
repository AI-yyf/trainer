// Restored behavioral regression test. Original file: extension/tests/remoteVerificationIdentity.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Remote verification identity: results shown only on their authoritative displayed card.
//
// Restoration: whole - all 3 original test definitions, code and assertions unchanged.
// Target: webview sources bundled in memory with esbuild (loadWebviewModule).

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');
const { remoteVerificationEventMatchesDisplayedCard } = loadWebviewModule('components/training/RemoteVerificationPanel.tsx');

test('remote results can appear only on their authoritative displayed card', () => {
  assert.equal(remoteVerificationEventMatchesDisplayedCard('live-card', 'live-card'), true);
  assert.equal(remoteVerificationEventMatchesDisplayedCard(' live-card ', 'live-card'), true);
  assert.equal(remoteVerificationEventMatchesDisplayedCard('old-live-formal-card', 'restored-scenario'), false);
  assert.equal(remoteVerificationEventMatchesDisplayedCard('card-A', 'card-a'), false);
});

test('unbound or blank frames cannot claim a displayed-card verification result', () => {
  for (const eventId of [undefined, '', '   ']) {
    for (const displayedId of [undefined, '', '   ', 'displayed-card']) {
      assert.equal(remoteVerificationEventMatchesDisplayedCard(eventId, displayedId), false);
    }
  }
  assert.equal(remoteVerificationEventMatchesDisplayedCard('host-card', undefined), false);
});

test('switching displayed cards hides an old run without changing host evidence truth', () => {
  const frame = { cardId: 'card-A', state: 'completed', passed: true, attestation: 'delivered' };
  const original = structuredClone(frame);
  assert.equal(remoteVerificationEventMatchesDisplayedCard(frame.cardId, 'card-B'), false);
  assert.deepEqual(frame, original);
  assert.equal(remoteVerificationEventMatchesDisplayedCard(frame.cardId, 'card-A'), true);
});
