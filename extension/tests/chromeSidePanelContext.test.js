'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { loadWebviewModuleAsync } = require('./helpers/loadWebviewModule');

const loadTransportModule = () => loadWebviewModuleAsync('src/lib/chromeSidePanelTransport.ts');

const AUTH = {
  'trainerCapture.baseUrl': 'http://127.0.0.1:34891',
  'trainerCapture.credential': 'paired-credential',
  'trainerCapture.workspaceId': 'ws-reading',
  'trainerCapture.workspaceName': 'Reading project',
};

const SNAPSHOT = {
  session_id: 'session-reading',
  messages: [],
  memory: { workspace: { workspace_id: 'ws-reading', responseLanguage: 'zh-CN' } },
  workspace_provider: undefined,
};

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

/**
 * A side panel transport over fakes: storage, the service worker, the active
 * tab and the sidecar. `onRuntimeMessage` answers worker messages a test
 * cares about before the default replies do.
 */
async function createHarness({ pendingQuestion, fetch, storage = { ...AUTH }, onRuntimeMessage } = {}) {
  const mod = await loadTransportModule();
  const runtimeMessages = [];
  const fetchCalls = [];
  let question = pendingQuestion ?? null;
  let storageQuestion = null;
  const harness = {};
  const transport = mod.createChromeSidePanelTransport({
    enableEventStream: false,
    initialPersistedState: { composerLanguage: 'zh-CN', includeCurrentFile: true, includeSelection: true },
    platform: {
      storageGet: async (defaults) => ({ ...defaults, ...storage }),
      storageSet: async () => undefined,
      queryActiveTab: async () => ({ id: 7, url: 'https://docs.example.org/guide', title: 'Guide', active: true }),
      sendRuntimeMessage: async (message) => {
        runtimeMessages.push(message);
        if (onRuntimeMessage) {
          const answered = await onRuntimeMessage(message, storage);
          if (answered) return answered;
        }
        if (message.type === 'trainer:take-pending-question') {
          const taken = storageQuestion ?? question;
          storageQuestion = null;
          question = null;
          return { ok: true, question: taken };
        }
        if (message.type === 'trainer:extract-tab-context') {
          return { ok: true, pageContext: { url: 'https://docs.example.org/guide', title: 'Guide', selection: '' } };
        }
        if (message.type === 'trainer:state') {
          return { workspaceName: storage['trainerCapture.workspaceName'] || 'Reading project' };
        }
        if (message.type === 'trainer:open') return { ok: true };
        return { ok: true };
      },
      fetchFn: async (url, init) => {
        fetchCalls.push({ url: String(url), init });
        if (String(url).includes('/browser/chat/bootstrap')) return json(SNAPSHOT);
        if (fetch) return fetch(String(url), init);
        return new Response('data: {"type":"complete"}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    },
  });
  const messages = [];
  transport.subscribe((message) => messages.push(message));
  harness.transport = transport;
  harness.messages = messages;
  harness.runtimeMessages = runtimeMessages;
  harness.fetchCalls = fetchCalls;
  harness.waitFor = async (predicate, label) => {
    for (let i = 0; i < 200; i += 1) {
      const found = messages.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail(`timed out waiting for ${label}; got ${messages.map((m) => m.type).join(', ')}`);
  };
  harness.bootstrap = async () => {
    transport.postMessage({ type: 'request/bootstrap' });
    await harness.waitFor((m) => m.type === 'bootstrap', 'bootstrap');
  };
  /** What the service worker does for "Ask Trainer" on a page: stages the question. */
  harness.stageQuestion = (question) => {
    storageQuestion = question;
  };
  return harness;
}

test('a selection staged from the context menu becomes the pending question, shown and attached once', async () => {
  const harness = await createHarness({
    pendingQuestion: { selection: 'list comprehensions', url: 'https://docs.example.org/guide', title: 'Guide', stagedAt: Date.now() },
  });

  await harness.bootstrap();

  const context = harness.messages.find((m) => m.type === 'ui/pageContext');
  assert.equal(context.payload.selection, 'list comprehensions');
  assert.equal(context.payload.title, 'Guide');
  // The existing live-context path lights the selection chip as well.
  const bootstrap = harness.messages.find((m) => m.type === 'bootstrap');
  assert.equal(bootstrap.payload.liveContext.selectionPreview, 'list comprehensions');

  harness.transport.postMessage({ type: 'session/sendStreamMessage', payload: { text: '这一段在讲什么？', stream: true } });
  await harness.waitFor((m) => m.type === 'stream/complete', 'stream completion');

  const streamCall = harness.fetchCalls.find((call) => call.url.includes('/browser/chat/message/stream'));
  const body = JSON.parse(streamCall.init.body);
  assert.equal(body.page_context.selection, 'list comprehensions');
  assert.equal(body.page_context.url, 'https://docs.example.org/guide');

  // One question, one attachment: the reference is gone after the turn.
  const contexts = harness.messages.filter((m) => m.type === 'ui/pageContext');
  assert.equal(contexts.at(-1).payload.selection, undefined);
});

test('without a staged selection the page is read only when the learner sends with page context on', async () => {
  const harness = await createHarness();
  await harness.bootstrap();

  harness.transport.postMessage({
    type: 'session/sendStreamMessage',
    payload: { text: '总结这一页', stream: true, includeCurrentFile: false },
  });
  await harness.waitFor((m) => m.type === 'stream/complete', 'first stream');
  assert.equal(
    harness.fetchCalls.filter((call) => call.url.includes('/browser/chat/message/stream'))[0].init.body.includes('page_context'),
    false,
  );

  const completions = harness.messages.filter((m) => m.type === 'stream/complete').length;
  harness.transport.postMessage({
    type: 'session/sendStreamMessage',
    payload: { text: '总结这一页', stream: true, includeCurrentFile: true },
  });
  for (let i = 0; i < 200 && harness.messages.filter((m) => m.type === 'stream/complete').length <= completions; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(harness.messages.filter((m) => m.type === 'stream/complete').length, completions + 1);
  const second = JSON.parse(
    harness.fetchCalls.filter((call) => call.url.includes('/browser/chat/message/stream'))[1].init.body,
  );
  assert.equal(second.page_context.url, 'https://docs.example.org/guide');
});

test('dismissing the reference drops the staged selection before the next message', async () => {
  const harness = await createHarness({ pendingQuestion: { selection: 'to drop', stagedAt: Date.now() } });
  await harness.bootstrap();

  harness.transport.postMessage({ type: 'ui/dismissPageSelection' });
  const dropped = await harness.waitFor(
    (m) => m.type === 'ui/pageContext' && m.payload.selection === undefined,
    'dropped selection',
  );
  assert.equal(dropped.payload.title, 'Guide');

  // As the composer sends it: no staged selection and no request for the page.
  harness.transport.postMessage({
    type: 'session/sendStreamMessage',
    payload: { text: '换个问题', stream: true, includeCurrentFile: false },
  });
  await harness.waitFor((m) => m.type === 'stream/complete', 'stream');
  const body = JSON.parse(harness.fetchCalls.find((call) => call.url.includes('/browser/chat/message/stream')).init.body);
  assert.equal('page_context' in body, false);
});

test('a practice step that needs local code is refused once, with the way back to VS Code', async () => {
  const harness = await createHarness();
  await harness.bootstrap();

  harness.transport.postMessage({
    type: 'command/execute',
    payload: {
      commandId: 'trainer.training.reliabilityControl',
      payload: {
        __trainerTrainingPersistenceId: 'req-1',
        cardId: 'card-queues',
        action: 'recover',
        filesToTouch: ['src/queue.py'],
      },
    },
  });

  const status = await harness.waitFor((m) => m.type === 'operation/status', 'status');
  assert.equal(status.payload.tone, 'info');
  assert.match(status.payload.message, /VS Code/);
  // The way back lands on this practice and its file, not just on the coach.
  assert.equal(status.payload.openInVsCode, 'training?cardId=card-queues&file=src%2Fqueue.py');
  const ack = harness.messages.find((m) => m.type === 'training/persistenceAck');
  assert.equal(ack.payload.ok, false);
  assert.equal(ack.payload.continueInVsCode, true);
  // Nothing was sent to the sidecar for a lane the browser does not have.
  assert.equal(harness.fetchCalls.some((call) => call.url.includes('/training/')), false);
});

test('the way back opens the coach in VS Code', async () => {
  const harness = await createHarness();
  harness.transport.postMessage({ type: 'ui/openInVsCode', payload: { target: 'coach' } });
  for (let i = 0; i < 50 && !harness.runtimeMessages.some((m) => m.type === 'trainer:open'); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const open = harness.runtimeMessages.find((m) => m.type === 'trainer:open');
  assert.equal(open.url, 'vscode://local.trainer-extension/coach');
});

test('opening the panel follows the VS Code window focused last and shows that project', async () => {
  const storage = { ...AUTH };
  // The worker switches the pairing when asked: focus moved to another window.
  let followSwitches = true;
  const harness = await createHarness({
    storage,
    onRuntimeMessage: (message) => {
      if (message.type !== 'trainer:follow-focus') return undefined;
      if (!followSwitches) return { ok: true, changed: false };
      followSwitches = false;
      Object.assign(storage, {
        'trainerCapture.workspaceId': 'ws-other',
        'trainerCapture.workspaceName': 'Other project',
      });
      return { ok: true, changed: true };
    },
  });
  await harness.bootstrap();
  // The panel came up on the stored project, then moved to the focused one.
  const moved = await harness.waitFor(
    (m) => m.type === 'bootstrap' && m.payload.workspaceName === 'Other project',
    'bootstrap on the focused project',
  );
  assert.equal(moved.payload.connection.state, 'connected');
  assert.equal(
    harness.messages.filter((m) => m.type === 'bootstrap').length,
    2,
    'exactly one extra bootstrap for the move',
  );
  const status = harness.messages.filter((m) => m.type === 'ui/sidePanelProjects').at(-1);
  assert.equal(status.payload.connection, 'connected');
  assert.equal(status.payload.workspaceId, 'ws-other');
  assert.equal(status.payload.workspaceName, 'Other project');
});

test('a locked project is the only one the panel talks to; another pairing does not stand in', async () => {
  const harness = await createHarness({
    storage: {
      ...AUTH,
      'trainerCapture.pinnedWorkspaceId': 'ws-other',
      'trainerCapture.pinnedWorkspaceName': 'Other project',
    },
    onRuntimeMessage: (message) => {
      if (message.type === 'trainer:auto-pair') return { ok: false };
      if (message.type === 'trainer:follow-focus') return { ok: true, changed: false, pinned: true };
      return undefined;
    },
  });
  await harness.bootstrap();
  const bootstrap = harness.messages.find((m) => m.type === 'bootstrap');
  assert.equal(bootstrap.payload.connection.state, 'offline');
  assert.equal(bootstrap.payload.workspaceName, 'Other project');
  // Nothing was sent to the project the learner is not locked to.
  assert.equal(harness.fetchCalls.some((call) => call.url.includes('/browser/chat/bootstrap')), false);
  const status = harness.messages.find((m) => m.type === 'ui/sidePanelProjects');
  assert.equal(status.payload.connection, 'offline');
  assert.equal(status.payload.pinnedWorkspaceId, 'ws-other');
});

test('a personal browser installation ignores the previous project pin even when its own service is offline', async () => {
  const workspaceId = 'trainer-browser-personal';
  const harness = await createHarness({
    storage: { ...AUTH, 'trainerCapture.pinnedWorkspaceId': AUTH['trainerCapture.workspaceId'] },
    onRuntimeMessage: ({type}) => {
      if (type === 'trainer:browser-home') return { workspaceId, baseUrl: 'http://127.0.0.1:34880' };
      if (type === 'trainer:auto-pair') return { ok: false };
    },
  });
  await harness.bootstrap();
  const status = harness.messages.find((m) => m.type === 'ui/sidePanelProjects');
  assert.equal(status.payload.workspaceId, workspaceId);
  assert.equal(status.payload.pinnedWorkspaceId, '');
  assert.equal(status.payload.connection, 'offline');
  assert.equal(harness.fetchCalls.length, 0);
  assert.equal(harness.runtimeMessages.some((message) => message.type === 'trainer:follow-focus'), false);
});

test('the chip lists the open windows on request, and a pick locks the panel to that project', async () => {
  const harness = await createHarness({
    onRuntimeMessage: (message) => {
      if (message.type === 'trainer:projects') {
        return {
          ok: true,
          projects: [
            { workspaceId: 'ws-other', workspaceName: 'Other project', focused: true },
            { workspaceId: 'ws-reading', workspaceName: 'Reading project', focused: false },
          ],
          pinnedWorkspaceId: '',
          activeWorkspaceId: 'ws-reading',
          workspaceName: 'Reading project',
          connected: true,
        };
      }
      if (message.type === 'trainer:pin-project') return { ok: true, pairedToPinned: false };
      return undefined;
    },
  });
  await harness.bootstrap();

  harness.transport.postMessage({ type: 'ui/requestSidePanelProjects' });
  const listed = await harness.waitFor((m) => m.type === 'ui/sidePanelProjects' && Boolean(m.payload.projects), 'project list');
  assert.equal(listed.payload.projects.length, 2);
  assert.equal(listed.payload.projects[0].focused, true);
  assert.equal(listed.payload.connection, 'connected');

  harness.transport.postMessage({ type: 'ui/pinSidePanelProject', payload: { workspaceId: 'ws-other' } });
  await harness.waitFor(
    (m) => m.type === 'ui/sidePanelProjects' && m.payload.pinnedWorkspaceId === 'ws-other',
    'lock recorded',
  );
  assert.deepEqual(
    harness.runtimeMessages.find((m) => m.type === 'trainer:pin-project'),
    // The lock carries the name from the list, so it can be named while closed.
    { type: 'trainer:pin-project', workspaceId: 'ws-other', workspaceName: 'Other project' },
  );
  // The listing is asked for again after a lock, so the lock shows on its row.
  assert.equal(harness.runtimeMessages.filter((m) => m.type === 'trainer:projects').length, 2);
});

test('the reference travels with the request, so a staged copy dropped first is not missed', async () => {
  const harness = await createHarness({
    pendingQuestion: { selection: 'dropped too early', stagedAt: Date.now() },
  });
  await harness.bootstrap();

  // What the composer does: it consumes its staged selection, which drops the
  // staged copy here, and only then posts the send.
  harness.transport.postMessage({ type: 'ui/dismissPageSelection' });
  await harness.waitFor((m) => m.type === 'ui/pageContext' && m.payload.selection === undefined, 'dropped selection');
  harness.transport.postMessage({
    type: 'session/sendStreamMessage',
    payload: {
      text: '这一段在讲什么？',
      stream: true,
      pageContext: { selection: 'dropped too early', url: 'https://docs.example.org/guide', title: 'Guide' },
    },
  });
  await harness.waitFor((m) => m.type === 'stream/complete', 'stream');

  const body = JSON.parse(harness.fetchCalls.find((call) => call.url.includes('/browser/chat/message/stream')).init.body);
  assert.equal(body.page_context.selection, 'dropped too early');
  assert.equal(body.page_context.url, 'https://docs.example.org/guide');
});

test('a side question in the side panel branches the conversation before it goes out', async () => {
  const forks = [];
  const harness = await createHarness({
    fetch: (url, init) => {
      if (String(url).includes('/browser/chat/session/fork')) {
        forks.push(JSON.parse(init.body));
        return json({ session_id: 'session-branch' });
      }
      return new Response('data: {"type":"complete"}\n\n', {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  await harness.bootstrap();

  harness.transport.postMessage({
    type: 'session/sendStreamMessage',
    payload: { text: '那这里的默认值呢？', stream: true, branchFrom: { anchorMessageId: 'message-2' } },
  });
  await harness.waitFor((m) => m.type === 'stream/complete', 'stream on the branch');

  // The conversation the panel was on, at the anchored message.
  assert.deepEqual(forks, [{ session_id: 'session-reading', anchor_message_id: 'message-2' }]);
  assert.deepEqual(
    harness.messages.find((m) => m.type === 'ui/sessionForked').payload,
    { sessionId: 'session-branch', parentSessionId: 'session-reading', anchorMessageId: 'message-2' },
  );
  // The question went out on the branch.
  const streams = harness.fetchCalls.filter((call) => call.url.includes('/browser/chat/message/stream'));
  const body = JSON.parse(streams.at(-1).init.body);
  assert.equal(body.session_id, 'session-branch');
  assert.equal(body.message, '那这里的默认值呢？');
});

test('a side question whose branch cannot open is not sent, and says why', async () => {
  const harness = await createHarness({
    fetch: (url) => (String(url).includes('/browser/chat/session/fork')
      ? new Response('{}', { status: 409 })
      : undefined),
  });
  await harness.bootstrap();

  harness.transport.postMessage({
    type: 'session/sendStreamMessage',
    payload: { text: '那这里的默认值呢？', stream: true, branchFrom: { anchorMessageId: 'message-2' } },
  });
  const status = await harness.waitFor((m) => m.type === 'operation/status' && m.payload.tone === 'error', 'the refusal');
  assert.match(status.payload.message, /支线/);
  assert.equal(
    harness.fetchCalls.some((call) => call.url.includes('/browser/chat/message/stream')),
    false,
    'nothing leaves on a conversation that was not branched',
  );
});

test('the way back to VS Code lands on the practice and on the file it touches', async () => {
  const mod = await loadTransportModule();
  const target = mod.continueInVsCodeTarget;
  // The deep link the handler parses: /training?cardId=<id>&file=<path>.
  assert.equal(target({ cardId: 'card-1' }), 'training?cardId=card-1');
  assert.equal(
    target({ cardId: 'card-1', filesToTouch: ['src/payments.py', 'tests/test_payments.py'] }),
    'training?cardId=card-1&file=src%2Fpayments.py',
  );
  assert.equal(target({ filesToTouch: ['app.py'] }), 'training?file=app.py');
  // Nothing named: the coach itself, as before.
  assert.equal(target({}), 'coach');
  assert.equal(target({ filesToTouch: [], cardId: '  ' }), 'coach');
});

test('an interjection the running reply cannot take is parked, not used to restart the reply', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const frame = (payload) => new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`);
  const harness = await createHarness({
    fetch: (url, init) => {
      if (String(url).includes('/browser/chat/message/stream')) {
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(frame({ type: 'chunk', chunk: '先看第一段' }));
              await gate;
              controller.enqueue(frame({ type: 'complete' }));
              controller.close();
            },
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (String(url).includes('/browser/chat/steer')) {
        // No boundary left in this reply that would read the text.
        return json({ ok: false, queued: false, reason: 'turn_cannot_take_an_interjection' });
      }
      return undefined;
    },
  });
  await harness.bootstrap();
  const streamCalls = () => harness.fetchCalls.filter((call) => call.url.includes('/browser/chat/message/stream')).length;

  harness.transport.postMessage({ type: 'session/sendStreamMessage', payload: { text: '讲讲这一段', stream: true } });
  await harness.waitFor((m) => m.type === 'stream/chunk', 'the reply in progress');

  harness.transport.postMessage({ type: 'session/steerStreamMessage', payload: { text: '这句没能插入' } });
  const parked = await harness.waitFor((m) => m.type === 'stream/steerRejected', 'the parking notice');

  assert.equal(parked.payload.text, '这句没能插入');
  assert.equal(parked.payload.reason, 'turn_cannot_take_an_interjection');
  // The reply was neither cancelled nor restarted; the text was not re-sent into it.
  assert.equal(streamCalls(), 1);

  release();
  await harness.waitFor((m) => m.type === 'stream/complete', 'the reply finishing');
  assert.equal(streamCalls(), 1);
});


test('a question staged while the panel is open reaches the composer without reopening it', async () => {
  let storageChanged;
  globalThis.chrome = {
    storage: { onChanged: { addListener(listener) { storageChanged = listener; } } },
    tabs: { onActivated: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  globalThis.document = { visibilityState: 'visible' };
  try {
    const harness = await createHarness();
    await harness.bootstrap();
    assert.equal(harness.messages.filter((m) => m.type === 'ui/pageContext').at(-1).payload.selection, undefined);

    // Right-click → "Ask Trainer" on the page: the worker stages the question
    // and calls sidePanel.open(), which changes nothing for an open panel.
    harness.stageQuestion({ selection: 'decorators', url: 'https://docs.example.org/guide', title: 'Guide', stagedAt: Date.now() });
    storageChanged({ 'trainerCapture.pendingQuestion': { newValue: { selection: 'decorators' } } }, 'local');

    const context = await harness.waitFor(
      (m) => m.type === 'ui/pageContext' && m.payload.selection === 'decorators',
      'the staged selection',
    );
    assert.equal(context.payload.url, 'https://docs.example.org/guide');

    // An unrelated storage change still does nothing.
    const contexts = harness.messages.filter((m) => m.type === 'ui/pageContext').length;
    storageChanged({ 'trainerCapture.pinnedWorkspaceId': { newValue: 'ws-other' } }, 'local');
    storageChanged({ 'trainerCapture.credential': { newValue: 'x' } }, 'sync');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(harness.messages.filter((m) => m.type === 'ui/pageContext').length, contexts);
  } finally {
    delete globalThis.chrome;
    delete globalThis.document;
  }
});

test('an interjection with no live reply behind it goes out as an ordinary message, not into silence', async () => {
  const harness = await createHarness();
  await harness.bootstrap();
  // The webview shows a reply as running (restored after a reload) while no
  // request of this panel is behind it: there is no stream id to hand to.
  harness.transport.postMessage({ type: 'session/steerStreamMessage', payload: { text: '这句不能丢' } });

  await harness.waitFor((m) => m.type === 'stream/complete', 'the ordinary send');
  const call = harness.fetchCalls.find((entry) => entry.url.includes('/browser/chat/message/stream'));
  const body = JSON.parse(call.init.body);
  assert.equal(body.text ?? body.message, '这句不能丢');
  assert.equal(harness.fetchCalls.some((entry) => entry.url.includes('/browser/chat/steer')), false);
});
