'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const STORE = 'features/coach/coachUiStore.ts';

/**
 * The store is a module-level singleton, and `loadWebviewModule` caches one
 * bundle per entry. A fresh bundle per test gives each test its own store, so
 * one test's override can never leak into the next one's assertions.
 */
function freshStore() {
  return loadWebviewModule(STORE, { cache: false }).useCoachUiStore;
}

function overrideOf(store, sessionKey) {
  return store.getState().closedBookOverrideBySession[sessionKey];
}

function hasOverride(store, sessionKey) {
  return Object.prototype.hasOwnProperty.call(
    store.getState().closedBookOverrideBySession,
    sessionKey,
  );
}

test('a learner override is held while the server decision still disagrees with it', () => {
  const store = freshStore();

  store.getState().setClosedBookOverride('session-a', true);
  store.getState().reconcileServerClosedBook('session-a', false);

  // The learner asked for closed book and the server has not agreed yet, so the
  // override still decides what the composer shows.
  assert.equal(overrideOf(store, 'session-a'), true);
});

test('an override is released once the authoritative decision agrees with it', () => {
  const store = freshStore();

  store.getState().setClosedBookOverride('session-a', true);
  store.getState().reconcileServerClosedBook('session-a', true);

  // Released, not merely equal: the key is gone, so a later server decision is
  // no longer shadowed by the choice the learner made one turn earlier.
  assert.equal(hasOverride(store, 'session-a'), false);
});

test('reconciling a session that carries no override changes nothing', () => {
  const store = freshStore();

  store.getState().reconcileServerClosedBook('session-a', true);

  assert.deepEqual(store.getState().closedBookOverrideBySession, {});
});

test('an explicitly cleared override stops shadowing the server decision', () => {
  const store = freshStore();

  store.getState().setClosedBookOverride('session-a', false);
  assert.equal(overrideOf(store, 'session-a'), false);

  // Reading `false` must not be confused with "no override": until the server
  // agrees, an explicit false still wins over a server decision of true.
  store.getState().reconcileServerClosedBook('session-a', true);
  assert.equal(overrideOf(store, 'session-a'), false);

  store.getState().reconcileServerClosedBook('session-a', false);
  assert.equal(hasOverride(store, 'session-a'), false);
});

test('overrides are scoped per session and can be cleared on their own', () => {
  const store = freshStore();

  store.getState().setClosedBookOverride('session-a', true);
  store.getState().setClosedBookOverride('session-b', false);

  store.getState().clearSessionUi('session-a');

  assert.equal(hasOverride(store, 'session-a'), false);
  assert.equal(overrideOf(store, 'session-b'), false);
});

test('an undefined override is dropped rather than pinned', () => {
  const store = freshStore();

  store.getState().setClosedBookOverride('session-a', undefined);
  assert.equal(overrideOf(store, 'session-a'), undefined);

  store.getState().reconcileServerClosedBook('session-a', true);
  assert.equal(hasOverride(store, 'session-a'), false);
});
