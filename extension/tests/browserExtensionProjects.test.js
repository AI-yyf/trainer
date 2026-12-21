'use strict';

const assert = require('node:assert/strict');
// Results cross the vm realm, so their prototypes differ; compare structure only.
const deepEqual = require('node:assert').deepEqual;
const test = require('node:test');

const { loadBackground, fakeTrainerWindows, WINDOW_PORTS } = require('./helpers/browserWorkerHarness');

const DAY = 24 * 60 * 60 * 1000;
const AUTH = {
  baseUrl: 'trainerCapture.baseUrl',
  credential: 'trainerCapture.credential',
  workspaceId: 'trainerCapture.workspaceId',
  pinnedWorkspaceId: 'trainerCapture.pinnedWorkspaceId',
};

// Two Trainer windows; beta's was focused last.
function twoWindows(storage = {}) {
  const focus = { alpha: Date.now() - DAY, beta: Date.now() };
  const app = loadBackground({ storage, respond: fakeTrainerWindows(focus) });
  return {
    app,
    focus,
    // Focusing a VS Code window makes it the most recent one.
    focusWindow: (workspaceId) => {
      focus[workspaceId] = Math.max(...Object.values(focus)) + 1000;
    },
    portOf: (workspaceId) => `http://127.0.0.1:${WINDOW_PORTS[workspaceId]}`,
  };
}

test('with no lock the browser follows the window focused last', async () => {
  const { app, focusWindow } = twoWindows();
  await app.settle();

  const paired = await app.send({ type: 'trainer:auto-pair' });
  assert.equal(paired.ok, true);
  assert.equal(app.storage[AUTH.workspaceId], 'beta');
  assert.equal(app.storage[AUTH.baseUrl].endsWith(String(WINDOW_PORTS.beta)), true);

  focusWindow('alpha');
  const followed = await app.send({ type: 'trainer:follow-focus' });
  assert.equal(followed.changed, true);
  assert.equal(app.storage[AUTH.workspaceId], 'alpha');

  // Nothing moved: a second look changes nothing.
  const again = await app.send({ type: 'trainer:follow-focus' });
  assert.equal(again.changed, false);
});

test('a locked project is never replaced by a window focused later', async () => {
  const { app, focusWindow, portOf } = twoWindows();
  await app.settle();
  await app.send({ type: 'trainer:auto-pair' });
  assert.equal(app.storage[AUTH.workspaceId], 'beta');

  const pinned = await app.send({ type: 'trainer:pin-project', workspaceId: 'alpha' });
  assert.equal(pinned.pairedToPinned, true);
  assert.equal(app.storage[AUTH.workspaceId], 'alpha');
  assert.equal(app.storage[AUTH.credential], 'cred-alpha', "the old project's credential is not reused");

  // The learner goes to work in the other VS Code window for a while.
  focusWindow('beta');
  const followed = await app.send({ type: 'trainer:follow-focus' });
  assert.equal(followed.pinned, true);
  assert.equal(followed.changed, false);
  assert.equal(app.storage[AUTH.workspaceId], 'alpha');

  // Captures made meanwhile still land in the locked project.
  app.requests.length = 0;
  const captured = await app.send({
    type: 'trainer:capture',
    url: 'https://docs.example.org/guide',
    kind: 'web',
    title: 'Guide'
  });
  assert.equal(captured.status, 'ok');
  const sent = app.requests.find((request) => request.url.includes('/v1/library/resources/action'));
  assert.equal(sent.url.startsWith(portOf('alpha')), true);

  // Unlocking goes back to following the focused window.
  await app.send({ type: 'trainer:pin-project', workspaceId: '' });
  assert.equal(app.storage[AUTH.pinnedWorkspaceId], '');
  const afterUnlock = await app.send({ type: 'trainer:follow-focus' });
  assert.equal(afterUnlock.changed, true);
  assert.equal(app.storage[AUTH.workspaceId], 'beta');
});

test('a locked project whose window is closed waits; it never borrows another project', async () => {
  const { app } = twoWindows();
  await app.settle();
  await app.send({ type: 'trainer:auto-pair' });
  assert.equal(app.storage[AUTH.workspaceId], 'beta');

  const pinned = await app.send({ type: 'trainer:pin-project', workspaceId: 'gamma', workspaceName: 'Gamma project' });
  assert.equal(pinned.ok, true);
  assert.equal(app.storage['trainerCapture.pinnedWorkspaceName'], 'Gamma project');
  assert.equal(pinned.pairedToPinned, false);
  assert.ok(!app.storage[AUTH.credential] && !app.storage[AUTH.baseUrl], 'the pairing with beta is dropped at once');

  const captured = await app.send({
    type: 'trainer:capture',
    url: 'https://docs.example.org/guide',
    kind: 'web',
    title: 'Guide'
  });
  assert.equal(captured.status, 'queued');
  assert.equal(app.requests.some((request) => request.url.includes('/resources/capture')), false);
  const queued = app.storage['trainerCapture.queue'][0];
  assert.equal(queued.workspaceId, 'gamma');
});

test('projects lists every open Trainer window and marks the focused one', async () => {
  const { app, focusWindow } = twoWindows();
  await app.settle();

  let listed = await app.send({ type: 'trainer:projects' });
  deepEqual(listed.projects.map((project) => [project.workspaceId, project.workspaceName, project.focused]), [
    ['beta', 'beta project', true],
    ['alpha', 'alpha project', false]
  ]);
  assert.equal(listed.pinnedWorkspaceId, '');
  assert.equal(listed.paired, false);

  focusWindow('alpha');
  await app.send({ type: 'trainer:auto-pair' });
  await app.send({ type: 'trainer:pin-project', workspaceId: 'alpha' });
  listed = await app.send({ type: 'trainer:projects' });
  assert.equal(listed.projects[0].workspaceId, 'alpha');
  assert.equal(listed.projects[0].focused, true);
  assert.equal(listed.pinnedWorkspaceId, 'alpha');
  assert.equal(listed.activeWorkspaceId, 'alpha');
  assert.equal(listed.workspaceName, 'alpha project');
  assert.equal(listed.connected, true);
});

test('with no Trainer window open there are no projects and the lock is kept', async () => {
  const app = loadBackground({ storage: { [AUTH.pinnedWorkspaceId]: 'alpha' } });
  await app.settle();
  const listed = await app.send({ type: 'trainer:projects' });
  deepEqual(listed.projects, []);
  assert.equal(listed.pinnedWorkspaceId, 'alpha');
  assert.equal(listed.paired, false);
});

test('a locked project that is already paired keeps its pairing across captures', async () => {
  // Every capture re-checks the lock. Pairing afresh each time minted a new
  // credential per capture, and each new one re-bootstrapped every open panel.
  const { app } = twoWindows();
  await app.settle();
  await app.send({ type: 'trainer:auto-pair' });
  await app.send({ type: 'trainer:pin-project', workspaceId: 'alpha' });
  const credential = app.storage[AUTH.credential];
  assert.equal(credential, 'cred-alpha');

  app.requests.length = 0;
  for (let capture = 0; capture < 2; capture += 1) {
    const sent = await app.send({
      type: 'trainer:capture',
      url: 'https://docs.example.org/guide',
      kind: 'web',
      title: 'Guide'
    });
    assert.equal(sent.status, 'ok');
  }
  assert.equal(
    app.requests.filter((request) => request.url.includes('/browser/auto-pair') && !request.url.includes('/candidates')).length,
    0,
  );
  assert.equal(app.storage[AUTH.credential], credential);
  assert.equal(app.storage[AUTH.workspaceId], 'alpha');
});
