'use strict';

// Behavioral contract for the Browser Side Panel transport
// (`extension/webview/src/lib/chromeSidePanelTransport.ts`): a request this
// surface cannot carry out answers with an explicit failure.
//
// The webview reads silence as "still pending" and a `training/persistenceAck`
// with `ok: true` as "the server saved it", so a dropped request or a
// defaulted acknowledgement reports progress that no server state backs
// (product-contract §6 "evidence must be real", §9 "no fake completion").
//
// The TypeScript sources are bundled in memory: no dist build is required and
// nothing is written to disk.

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWebviewModuleAsync } = require('./helpers/loadWebviewModule');

const loadOnce = (entryRelativePath) => loadWebviewModuleAsync(entryRelativePath);

const WAIT_MS = 2000;

// The only training commands with a real browser lane
// (`/browser/chat/training/...` on the sidecar). The lanes were folded into one
// path per family plus an `op` discriminator, so a lane is a path and an op:
// a path alone no longer says which upstream route the call reaches.
const TRAINING_LANES = new Map([
  ['trainer.training.attempt.start', ['/training/attempts', 'start']],
  ['trainer.training.attempt.update', ['/training/attempts', 'update']],
  ['trainer.training.attempt.evidence', ['/training/attempts', 'evidence']],
  ['trainer.training.attempt.recover', ['/training/attempts', 'recover']],
  ['trainer.training.attempt.close', ['/training/attempts', 'close']],
  ['trainer.training.flashcardAnswer', ['/training/cards', 'flashcard_answer']],
  ['trainer.training.practiceReturn', ['/training/cards', 'practice_return']],
  ['trainer.training.return', ['/training/cards', 'return']],
  ['trainer.training.reflect', ['/training/cards', 'reflect']],
  ['trainer.training.generateCard', ['/training/cards', 'generate']],
  ['trainer.training.reviewQueueAction', ['/reviews/action', undefined]],
  ['trainer.trainingCard.libraryAction', ['/training/cards', 'library']],
  ['trainer.trainingCard.transition', ['/training/cards', 'transition']],
  ['trainer.trainingCard.markImportant', ['/training/cards', 'importance']],
  ['trainer.trainingCard.setPriority', ['/training/cards', 'priority']],
  ['trainer.trainingCard.merge', ['/training/cards', 'merge']],
  ['trainer.evidence.enqueue', ['/training/attempts', 'evidence_enqueue']],
  ['trainer.evidence.adopt', ['/training/attempts', 'evidence_adopt']],
  ['trainer.evidence.reject', ['/training/attempts', 'evidence_reject']],
  ['trainer.evidence.defer', ['/training/attempts', 'evidence_defer']],
  ['trainer.evidence.refreshQueue', ['/state?kind=evidence_queue', undefined]],
]);

// Commands `handleCommandExecute` implements itself; everything else in the
// catalog must come back as an explicit failure.
const SUPPORTED_COMMAND_IDS = new Set([
  'trainer.session.listSessions',
  'trainer.session.list',
  'trainer.session.new',
  'trainer.session.activateSession',
  'trainer.session.select',
  'trainer.session.rename',
  'trainer.session.delete',
  'trainer.goal.control',
  'trainer.memory.refresh',
  'trainer.resource.search',
  'trainer.resource.upload',
  'trainer.resource.saveResearchBrief',
  'trainer.resource.organize',
  'trainer.resource.delete',
  'trainer.resource.restore',
  'trainer.resource.refreshTrash',
  'trainer.resource.markdownOnlyMigration',
  'trainer.library.folders.list',
  'trainer.library.folders.create',
  'trainer.library.folders.rename',
  'trainer.library.folders.delete',
  'trainer.resource.capture',
  'trainer.browserCapture.captureActiveTab',
  'trainer.browserCapture.status',
  'trainer.resource.export',
  'trainer.chat.export',
  'trainer.reviewQueue.action',
  'trainer.config.openWorkspace',
  'trainer.user.profile.save',
  'trainer.user.skills.save',
  'trainer.user.memory.create',
  'trainer.user.memory.update',
  'trainer.user.memory.confirm',
  'trainer.user.memory.delete',
  'trainer.user.identity.refresh',
  'trainer.user.soul.save',
  'trainer.remote.companionState',
  'trainer.skills.generateDraft',
  'trainer.insights.refreshLocalUsage',
  'trainer.telemetry.refreshStatus',
  'trainer.telemetry.setOptIn',
  'trainer.resource.open',
  'trainer.memory.refreshWorkspaceAuthority',
  'trainer.reviewQueue.action',
  'trainer.plan.generate',
  'trainer.plan.update',
]);
const SUPPORTED_COMMAND_PREFIXES = [
  'trainer.training.',
  'trainer.trainingCard.',
  'trainer.evidence.',
  'trainer.provider.',
  'trainer.workspace.',
];

const AUTH = {
  'trainerCapture.baseUrl': 'http://127.0.0.1:8765',
  'trainerCapture.credential': 'paired-credential',
  'trainerCapture.workspaceId': 'ws-sidepanel',
  'trainerCapture.workspaceName': 'Side Panel Workspace',
};

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/**
 * A real transport on a fake platform. `events` is one ordered log of every
 * sidecar fetch and every host message, so a test can prove which came first.
 */
async function createHarness({ paired = true, respond = () => jsonResponse(200, {}) } = {}) {
  const { createChromeSidePanelTransport } = await loadOnce('src/lib/chromeSidePanelTransport.ts');
  const stored = paired ? { ...AUTH } : {};
  const events = [];
  const transport = createChromeSidePanelTransport({
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...stored }),
      storageSet: async (items) => {
        Object.assign(stored, items);
      },
      sendRuntimeMessage: async () => ({}),
      queryActiveTab: async () => undefined,
      fetchFn: async (url, init) => {
        const raw = init && init.body ? String(init.body) : '';
        events.push({ kind: 'fetch', url: String(url), body: raw ? JSON.parse(raw) : null });
        return respond(String(url));
      },
    },
  });
  transport.subscribe((message) => events.push({ kind: 'message', message }));
  return { transport, events };
}

/** Resolves with the first host message matching `predicate`. */
function nextMessage(transport, predicate, description) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error(`No ${description} arrived within ${WAIT_MS}ms.`));
    }, WAIT_MS);
    const unsubscribe = transport.subscribe((message) => {
      if (!predicate(message)) {
        return;
      }
      clearTimeout(timer);
      unsubscribe();
      resolve(message);
    });
  });
}

/** Pairs with the bootstrap the side panel requests before anything else. */
async function connect(harness) {
  const bootstrap = nextMessage(harness.transport, (message) => message.type === 'bootstrap', 'bootstrap');
  harness.transport.postMessage({ type: 'request/bootstrap' });
  await bootstrap;
}

/** Posts `action` and resolves with the first host message it produces. */
async function replyTo(harness, action, description) {
  const reply = nextMessage(harness.transport, () => true, `reply to ${description}`);
  harness.transport.postMessage(action);
  return reply;
}

function executeCommand(transport, commandId, payload) {
  transport.postMessage({ type: 'command/execute', payload: { commandId, payload } });
}

/** Lets the already-scheduled microtasks of one dispatch finish. */
const settle = async () => {
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
};

/** A bounded window in which an unexpected reply would have arrived. */
const quiet = () => new Promise((resolve) => setTimeout(resolve, 20));

const isTrainingLaneUrl = (url) =>
  url.includes('/v1/learning/training/') ||
  url.includes('/v1/learning/reviews/action') ||
  url.includes('/v1/learning/state?kind=evidence_queue');

const trainingLaneFetchesBefore = (harness, message) => {
  const replyAt = harness.events.findIndex((event) => event.message === message);
  assert.ok(replyAt >= 0, 'the reply must be in the event log');
  return harness.events
    .slice(0, replyAt)
    .filter((event) => event.kind === 'fetch' && isTrainingLaneUrl(event.url));
};

const trainingFamilyCommandIds = (trainerCommands) =>
  Object.values(trainerCommands).filter(
    (id) => id.startsWith('trainer.training.') || id.startsWith('trainer.trainingCard.') || id.startsWith('trainer.evidence.'),
  );

test('a training/evidence command with no browser lane is acknowledged ok:false and never reaches the server', async () => {
  const { trainerCommands } = await loadOnce('../../shared/src/commands.ts');
  const family = trainingFamilyCommandIds(trainerCommands);
  assert.ok(family.length >= 20, 'the training/evidence family is expected to be large');
  for (const lane of TRAINING_LANES.keys()) {
    assert.ok(family.includes(lane), `${lane} should belong to the training family`);
  }

  const messages = new Set();
  let unsupported = 0;
  for (const commandId of family) {
    if (TRAINING_LANES.has(commandId)) {
      continue;
    }
    unsupported += 1;
    const harness = await createHarness();
    await connect(harness);

    const requestId = `training-persistence-${unsupported}`;
    const ack = await replyTo(
      harness,
      { type: 'command/execute', payload: { commandId, payload: { cardId: 'card-1', __trainerTrainingPersistenceId: requestId } } },
      `an acknowledgement for ${commandId}`,
    );
    await settle();

    assert.equal(ack.type, 'training/persistenceAck', `${commandId} must answer on the persistence channel`);
    assert.equal(ack.payload.ok, false, `${commandId} has no browser lane and must not be acknowledged as saved`);
    assert.equal(ack.payload.commandId, commandId);
    assert.equal(ack.payload.requestId, requestId, 'the webview correlates the acknowledgement by this id');
    assert.equal(typeof ack.payload.message, 'string');
    assert.ok(ack.payload.message.trim().length > 0, `${commandId} must state why it failed`);
    assert.notEqual(ack.payload.message, 'Not connected', 'an unimplemented command is a different failure from being offline');
    messages.add(ack.payload.message);
    assert.equal(trainingLaneFetchesBefore(harness, ack).length, 0, `${commandId} must not be sent to the sidecar`);
    const bootstrapUrls = harness.events
      .filter((event) => event.kind === 'fetch')
      .map((event) => event.url);
    assert.ok(bootstrapUrls.some((url) => url.includes('/v1/learning/user?section=profile')));
    assert.ok(
      bootstrapUrls.every(
        (url) => !url.includes('/v1/learning/training/'),
      ),
      `${commandId} must cause no training sidecar call beyond initial bootstrap + user hydration`,
    );
  }

  assert.ok(unsupported >= 1, 'host-only training/evidence commands still have no browser lane');
  assert.equal(messages.size, 1, 'the failure message is stable across commands');
});

test('a durable training command is answered on the persistence channel whatever its prefix', async () => {
  const { trainerCommands } = await loadOnce('../../shared/src/commands.ts');
  const laneBackedCommands = [
    trainerCommands.trainingCardLibrary,
    trainerCommands.trainingCardStatusTransition,
  ];
  const hostOnlyCommands = [
    trainerCommands.trainingReliabilityControl,
    trainerCommands.evaluateCurrentFile,
  ];
  for (const commandId of [...laneBackedCommands, ...hostOnlyCommands]) {
    const hasLane = TRAINING_LANES.has(commandId);
    assert.equal(
      hasLane,
      laneBackedCommands.includes(commandId),
      `${commandId} changed its lane contract`,
    );
    const harness = await createHarness();
    await connect(harness);

    const ack = await replyTo(
      harness,
      { type: 'command/execute', payload: { commandId, payload: { cardId: 'card-1', __trainerTrainingPersistenceId: 'persist-1' } } },
      `an acknowledgement for ${commandId}`,
    );
    await settle();

    assert.equal(ack.type, 'training/persistenceAck', `${commandId} must not be left waiting`);
    assert.equal(ack.payload.ok, hasLane, `${commandId} must state whether the server carried it`);
    assert.equal(ack.payload.requestId, 'persist-1');
    assert.equal(trainingLaneFetchesBefore(harness, ack).length, hasLane ? 1 : 0);
  }
});

test('ok:true is emitted for a training/evidence command only after the sidecar accepted a real lane call', async () => {
  const { trainerCommands } = await loadOnce('../../shared/src/commands.ts');
  const family = trainingFamilyCommandIds(trainerCommands);
  const scenarios = [
    { name: 'sidecar accepts', paired: true, respond: () => jsonResponse(200, { saved: true }) },
    {
      name: 'sidecar rejects',
      paired: true,
      respond: (url) => (isTrainingLaneUrl(url) ? jsonResponse(500, { detail: 'rejected' }) : jsonResponse(200, {})),
    },
    {
      name: 'request fails',
      paired: true,
      respond: (url) => {
        if (isTrainingLaneUrl(url)) {
          throw new Error('socket hang up');
        }
        return jsonResponse(200, {});
      },
    },
    { name: 'not paired', paired: false, respond: () => jsonResponse(200, {}) },
  ];

  let acknowledgedSaved = 0;
  for (const scenario of scenarios) {
    for (const commandId of family) {
      const harness = await createHarness(scenario);
      await connect(harness);
      const before = harness.events.length;

      const ack = await replyTo(
        harness,
        {
          type: 'command/execute',
          payload: {
            commandId,
            payload: {
              cardId: 'card-1',
              priority: 1,
              keepCardId: 'card-1',
              duplicateCardIds: ['card-2'],
              __trainerTrainingPersistenceId: 'persist-1',
            },
          },
        },
        `an acknowledgement for ${commandId} (${scenario.name})`,
      );
      await settle();
      const fetches = harness.events.slice(before).filter((event) => event.kind === 'fetch');

      assert.equal(ack.type, 'training/persistenceAck');
      assert.equal(typeof ack.payload.ok, 'boolean', `${commandId}: ok must be an explicit boolean`);
      if (ack.payload.ok !== true) {
        assert.equal(ack.payload.ok, false, `${commandId} (${scenario.name}): a failure must be ok === false`);
        if (!TRAINING_LANES.has(commandId)) {
          assert.deepEqual(fetches, [], `${commandId} has no lane to call`);
        }
        continue;
      }

      acknowledgedSaved += 1;
      assert.equal(scenario.name, 'sidecar accepts', `${commandId}: ok:true requires an accepting sidecar`);
      assert.ok(TRAINING_LANES.has(commandId), `${commandId}: ok:true requires a browser lane`);
      assert.equal(ack.payload.data.saved, true, 'the acknowledgement carries the sidecar answer');
      const laneCalls = trainingLaneFetchesBefore(harness, ack);
      assert.equal(laneCalls.length, 1, `${commandId}: ok:true must follow exactly one lane call`);
      const [lanePath, laneOp] = TRAINING_LANES.get(commandId);
      const expectedTarget = `/v1/learning${lanePath}`;
      assert.ok(
        laneCalls[0].url.endsWith(expectedTarget) || laneCalls[0].url.includes(`${expectedTarget}&`),
        `${commandId}: the lane call must target its sidecar route`,
      );
      if (laneOp !== undefined) {
        assert.equal(laneCalls[0].body?.op, laneOp, `${commandId}: the lane call must name its op`);
      }
    }
  }
  assert.equal(acknowledgedSaved, TRAINING_LANES.size, 'exactly the lane-backed commands can be acknowledged as saved');
});

test('every catalog command gets a reply, and an unsupported one is an explicit error status', async () => {
  const { trainerCommands } = await loadOnce('../../shared/src/commands.ts');
  const catalog = Object.values(trainerCommands);
  const isSupported = (commandId) =>
    SUPPORTED_COMMAND_IDS.has(commandId) ||
    SUPPORTED_COMMAND_PREFIXES.some((prefix) => commandId.startsWith(prefix));

  let unsupported = 0;
  for (const commandId of catalog) {
    const harness = await createHarness();
    await connect(harness);
    const reply = await replyTo(
      harness,
      { type: 'command/execute', payload: { commandId, payload: {} } },
      commandId,
    );
    if (isSupported(commandId)) {
      continue;
    }
    unsupported += 1;
    assert.equal(reply.type, 'operation/status', `${commandId} must answer with a status the UI handles`);
    assert.equal(reply.payload.tone, 'error', `${commandId} is not implemented here and must not look like it ran`);
    assert.match(reply.payload.message, /VS Code/i, `${commandId}: the status guides the learner back to VS Code`);
    assert.ok(!reply.payload.message.includes(commandId), `${commandId}: internal command ids must not leak to learners`);
  }

  assert.ok(
    unsupported >= 60,
    `a substantial share of the catalog remains host-only (${unsupported} of ${catalog.length}); ` +
      'the check above only means something if it exercised them',
  );
});

test('a command/execute without a usable command id is answered, not lost to a crash', async () => {
  const harness = await createHarness();
  const malformed = [
    { type: 'command/execute' },
    { type: 'command/execute', payload: {} },
    { type: 'command/execute', payload: { commandId: '' } },
    { type: 'command/execute', payload: { commandId: 42 } },
  ];
  for (const action of malformed) {
    const reply = await replyTo(harness, action, JSON.stringify(action));
    assert.equal(reply.type, 'operation/status');
    assert.equal(reply.payload.tone, 'error');
  }
});

test('an action with no side panel handler fails out loud while receipts and diagnostics stay unanswered', async () => {
  const harness = await createHarness();
  const requests = [
    'plan/generate',
    'task/specify',
    'task/next',
    'task/evaluateCurrentFile',
    'research/create',
    'research/addTheme',
    'research/activateTheme',
    'research/advance',
    'research/message',
    'research/streamMessage',
    'research/approve',
    'research/getStatus',
    'future/unknownAction',
  ];
  for (const type of requests) {
    const reply = await replyTo(harness, { type, payload: {} }, type);
    assert.equal(reply.type, 'operation/status', `${type} must answer with a status the UI handles`);
    assert.equal(reply.payload.tone, 'error', `${type} has no side panel handler`);
    assert.match(reply.payload.message, /VS Code/i, `${type}: the status guides the learner back to VS Code`);
    assert.ok(!reply.payload.message.includes(type), `${type}: internal action types must not leak to learners`);
  }

  // Posted without waiting for anything: a reply here would be noise, and for
  // state/ack (sent after every synced snapshot) an error after each sync.
  const unanswered = [
    { type: 'state/ack', payload: { revision: 1 } },
    { type: 'ui/coachDraftPrefillApplied', payload: { draftId: 'draft-1' } },
    { type: 'provider/cancelTest', payload: { requestId: 'test-1' } },
    { type: 'debug/error', payload: { source: 'test', message: 'boom' } },
    { type: 'debug/visibleFacts', payload: { activeView: 'coach' } },
    { type: 'ui/liveFollow', payload: { enabled: true } },
    { type: 'ui/focus', payload: { target: 'conversation' } },
    { type: 'ui/collapseToSidebar' },
    { type: 'settings/primeProviderModels' },
  ];
  for (const action of unanswered) {
    const before = harness.events.length;
    harness.transport.postMessage(action);
    await quiet();
    const replies = harness.events.slice(before).filter((event) => event.kind === 'message');
    assert.deepEqual(replies, [], `${action.type} is a receipt and expects no answer`);
  }
});

test('a resource search that does not run settles as a failed search for its own operation id', async () => {
  const { trainerCommands } = await loadOnce('../../shared/src/commands.ts');
  const cases = [
    {
      name: 'not paired',
      paired: false,
      payload: { query: 'idempotency', requestId: 'resource-search-offline' },
    },
    {
      name: 'empty query',
      paired: true,
      payload: { query: '   ', requestId: 'resource-search-empty' },
    },
    {
      name: 'request fails',
      paired: true,
      respond: (url) => {
        if (url.endsWith('/v1/library/search')) {
          throw new Error('socket hang up');
        }
        return jsonResponse(200, {});
      },
      payload: { query: 'idempotency', requestId: 'resource-search-network' },
    },
    {
      name: 'sidecar rejects',
      paired: true,
      respond: (url) => (url.endsWith('/v1/library/search') ? jsonResponse(503, { detail: 'unavailable' }) : jsonResponse(200, {})),
      payload: { query: 'idempotency', requestId: 'resource-search-rejected' },
    },
  ];

  for (const scenario of cases) {
    const harness = await createHarness({ paired: scenario.paired, respond: scenario.respond });
    await connect(harness);
    const before = harness.events.length;

    const reply = await replyTo(
      harness,
      { type: 'command/execute', payload: { commandId: trainerCommands.searchResources, payload: scenario.payload } },
      `a search status (${scenario.name})`,
    );
    await settle();

    assert.equal(reply.type, 'operation/status', `${scenario.name}: the search must be answered`);
    assert.equal(reply.payload.tone, 'error', `${scenario.name}: a search that did not run is a failed search`);
    assert.deepEqual(
      reply.payload.resourceOperation,
      { kind: 'search', requestId: scenario.payload.requestId },
      `${scenario.name}: the status must carry structured search operation correlation`,
    );
    assert.ok(reply.payload.message.trim().length > 0 && !reply.payload.message.includes('[['), `${scenario.name}: a clean reason is given`);
    assert.deepEqual(
      harness.events.slice(before).filter((event) => event.message && event.message.type === 'state/patch'),
      [],
      `${scenario.name}: a failed search must not publish results`,
    );
  }
});

test('a successful resource search still publishes its results and a success status', async () => {
  const { trainerCommands } = await loadOnce('../../shared/src/commands.ts');
  const hit = { id: 'res-1', title: 'Idempotent retries' };
  const harness = await createHarness({
    respond: (url) => (url.endsWith('/v1/library/search') ? jsonResponse(200, { hits: [hit], total: 1 }) : jsonResponse(200, {})),
  });
  await connect(harness);

  // The results are published before the status that settles the search.
  const status = nextMessage(harness.transport, (message) => message.type === 'operation/status', 'a search status');
  executeCommand(harness.transport, trainerCommands.searchResources, { query: 'idempotency', requestId: 'resource-search-ok' });
  const settled = await status;

  assert.equal(settled.payload.tone, 'success');
  assert.deepEqual(settled.payload.resourceOperation, { kind: 'search', requestId: 'resource-search-ok' });
  const patch = harness.events.find((event) => event.message && event.message.type === 'state/patch');
  assert.ok(patch, 'the results are published as a state patch');
  assert.deepEqual(patch.message.payload.resourceSearch.hits, [hit]);
});

test('zh-CN side panel emits localized VS Code guidance without leaking internal ids', async () => {
  const { createChromeSidePanelTransport } = await loadOnce('src/lib/chromeSidePanelTransport.ts');
  const { trainerCommands } = await loadOnce('../../shared/src/commands.ts');
  const stored = { ...AUTH };
  const transport = createChromeSidePanelTransport({
    initialPersistedState: { composerLanguage: 'zh-CN' },
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...stored }),
      storageSet: async (items) => { Object.assign(stored, items); },
      sendRuntimeMessage: async () => ({}),
      queryActiveTab: async () => undefined,
      fetchFn: async () => jsonResponse(200, {}),
    },
  });
  const bootstrap = nextMessage(transport, (m) => m.type === 'bootstrap', 'bootstrap');
  transport.postMessage({ type: 'request/bootstrap' });
  await bootstrap;

  const trainingAck = nextMessage(transport, (m) => m.type === 'training/persistenceAck', 'training ack');
  executeCommand(transport, trainerCommands.evaluateCurrentFile, { __trainerTrainingPersistenceId: 'zh-1' });
  const ack = await trainingAck;
  assert.equal(ack.payload.ok, false);
  assert.match(ack.payload.message, /VS Code/);
  assert.match(ack.payload.message, /未保存/);
  assert.ok(!ack.payload.message.includes(trainerCommands.evaluateCurrentFile));

  const statusPromise = nextMessage(transport, (m) => m.type === 'operation/status', 'unsupported status');
  transport.postMessage({ type: 'plan/generate', payload: {} });
  const status = await statusPromise;
  assert.equal(status.payload.tone, 'error');
  assert.match(status.payload.message, /VS Code/);
  assert.ok(!status.payload.message.includes('plan/generate'));
});

test('side panel settings/saveCoach updates /v1/learning/user/action and fails honestly if profile save fails', async () => {
  const seenCalls = [];
  let profileOk = true;
  const harness = await createHarness({
    respond: (url) => {
      seenCalls.push(url);
      if (url.endsWith('/v1/learning/user/action') && !profileOk) {
        return jsonResponse(500, { detail: 'profile backend failure' });
      }
      if (url.endsWith('/v1/learning/user/action')) {
        return jsonResponse(200, { profile: { ownerId: 'local-trainer', teachingStyle: 'hands-on' } });
      }
      if (url.endsWith('/v1/learning/memory/action')) {
        return jsonResponse(200, { memory: { workspace: { teaching_style: 'hands-on' } } });
      }
      return jsonResponse(200, {});
    },
  });
  await connect(harness);

  const okStatus = nextMessage(
    harness.transport,
    (message) => message.type === 'operation/status' && message.payload.tone === 'success',
    'settings save success',
  );
  harness.transport.postMessage({
    type: 'settings/saveCoach',
    payload: { teachingStyle: 'hands-on', responseLanguage: 'zh-CN' },
  });
  const okReply = await okStatus;
  assert.equal(okReply.payload.message, 'OK');
  assert.ok(seenCalls.some((url) => url.endsWith('/v1/learning/user/action')));
  assert.ok(seenCalls.some((url) => url.endsWith('/v1/learning/memory/action')));

  profileOk = false;
  const errStatus = nextMessage(
    harness.transport,
    (message) => message.type === 'operation/status' && message.payload.tone === 'error',
    'settings save error',
  );
  harness.transport.postMessage({
    type: 'settings/saveCoach',
    payload: { teachingStyle: 'socratic' },
  });
  const errReply = await errStatus;
  assert.match(errReply.payload.message, /profile|Failed/i);
});

test('coach feedback distinguishes graded and open answers from unconfirmed submissions', async () => {
  const { trainingAnswerAssessment, buildTrainingFeedbackPrompt } = await loadOnce('src/lib/universalLearningPrompts.ts');
  assert.equal(trainingAnswerAssessment({ correct: false }), 'retry');
  assert.equal(trainingAnswerAssessment({ correct: true }), 'matched');
  assert.equal(trainingAnswerAssessment({ ok: true }), undefined);
  const assessment = trainingAnswerAssessment({ grading_mode: 'coach_review', correct: null });
  assert.equal(assessment, 'open');
  assert.match(buildTrainingFeedbackPrompt('zh-CN', { phase: 'answer', assessment }), /开放题/);
});
