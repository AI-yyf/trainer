'use strict';

/**
 * The frames the branch and steering features ride on, delivered through the
 * webview's real `subscribeToHostMessages` (webview/src/lib/vscode.ts): the
 * browser preview bypasses this schema, so a payload field the schema does not
 * name is dropped in VS Code alone — and the feature works everywhere but there.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadWebviewModule } = require('./helpers/loadWebviewModule');

function deliver(messages) {
  const previous = Object.prototype.hasOwnProperty.call(globalThis, 'window') ? globalThis.window : undefined;
  const window = new EventTarget();
  globalThis.window = window;
  try {
    const { subscribeToHostMessages } = loadWebviewModule('lib/vscode.ts', { cache: false });
    const received = [];
    subscribeToHostMessages((message) => received.push(message));
    for (const data of messages) {
      const event = new Event('message');
      Object.defineProperty(event, 'data', { value: data });
      window.dispatchEvent(event);
    }
    return received;
  } finally {
    if (previous === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = previous;
    }
  }
}

test('the stage that says a reply can take an interjection reaches the composer', () => {
  // What sessionCommands.ts posts on the agent loop's first status.
  const [stage] = deliver([{ type: 'stream/stage', payload: { messageId: 'msg_1', agentic: true } }]);
  assert.equal(stage?.type, 'stream/stage');
  assert.equal(stage.payload.messageId, 'msg_1');
  assert.equal(stage.payload.agentic, true);
});

test('the branch record of a listed session reaches the history drawer', () => {
  const [list] = deliver([
    {
      type: 'session/list',
      payload: {
        ok: true,
        sessions: [
          { session_id: 'session-main', summary: 'q', message_count: 2 },
          {
            session_id: 'session-branch',
            summary: 'side question',
            message_count: 3,
            parent_session_id: 'session-main',
            branch_anchor_message_id: 'message-2',
          },
          { session_id: 'session-latest', summary: 'later', message_count: 1, parent_session_id: 'session-main' },
        ],
      },
    },
  ]);
  assert.equal(list?.type, 'session/list');
  const [main, branch, latest] = list.payload.sessions;
  assert.equal(main.parent_session_id, undefined);
  assert.equal(branch.parent_session_id, 'session-main');
  assert.equal(branch.branch_anchor_message_id, 'message-2');
  assert.equal(latest.branch_anchor_message_id, undefined);
});

test('the fork and steer frames keep their payloads', () => {
  const received = deliver([
    { type: 'ui/sessionForked', payload: { sessionId: 'session-branch', parentSessionId: 'session-main', anchorMessageId: 'message-2' } },
    { type: 'stream/steerRejected', payload: { text: '这句没能插入', reason: 'turn_cannot_take_an_interjection' } },
    { type: 'ui/pageContext', payload: { selection: 'list comprehensions', url: 'https://docs.example.org/guide', title: 'Guide' } },
    {
      type: 'ui/sidePanelProjects',
      payload: {
        connection: 'offline',
        workspaceId: 'ws-gone',
        workspaceName: 'Gone project',
        pinnedWorkspaceId: 'ws-gone',
        projects: [{ workspaceId: 'ws-a', workspaceName: 'Algorithms project', focused: true }],
      },
    },
    { type: 'ui/restoreView', payload: { sessionId: 'session-branch', activeView: 'training', trainingCardId: 'card-42' } },
  ]);
  assert.equal(received.length, 5);
  assert.deepEqual(received[0].payload, { sessionId: 'session-branch', parentSessionId: 'session-main', anchorMessageId: 'message-2' });
  assert.equal(received[1].payload.reason, 'turn_cannot_take_an_interjection');
  assert.equal(received[2].payload.selection, 'list comprehensions');
  assert.deepEqual(received[3].payload.projects, [{ workspaceId: 'ws-a', workspaceName: 'Algorithms project', focused: true }]);
  assert.equal(received[4].payload.trainingCardId, 'card-42');
});

test('the reasoning stream, real token usage, and memory-update frames pass host schema validation', () => {
  const received = deliver([
    {
      type: 'stream/reasoning',
      payload: {
        messageId: 'msg-reasoning-1',
        delta: 'Tracing tensor dimensions before answering.',
        durationMs: 420,
      },
    },
    {
      type: 'stream/complete',
      payload: {
        messageId: 'msg-reasoning-1',
        reasoningDurationMs: 880,
        latestTokenUsage: {
          promptTokens: 2400,
          completionTokens: 320,
          cachedTokens: 1600,
          totalTokens: 2720,
          model: 'o3-mini',
          updatedAt: '2026-12-02T01:00:00Z',
        },
        memoryUpdates: [
          {
            id: 'mem-1',
            kind: 'preference',
            content: 'Show concrete tensor shapes before equations.',
            action: 'added',
          },
        ],
      },
    },
  ]);

  assert.equal(received.length, 2);
  assert.equal(received[0].type, 'stream/reasoning');
  assert.equal(received[0].payload.messageId, 'msg-reasoning-1');
  assert.equal(received[0].payload.delta, 'Tracing tensor dimensions before answering.');
  assert.equal(received[0].payload.durationMs, 420);

  assert.equal(received[1].type, 'stream/complete');
  assert.equal(received[1].payload.reasoningDurationMs, 880);
  assert.deepEqual(received[1].payload.latestTokenUsage, {
    promptTokens: 2400,
    completionTokens: 320,
    cachedTokens: 1600,
    totalTokens: 2720,
    model: 'o3-mini',
    updatedAt: '2026-12-02T01:00:00Z',
  });
  assert.deepEqual(received[1].payload.memoryUpdates, [
    {
      id: 'mem-1',
      kind: 'preference',
      content: 'Show concrete tensor shapes before equations.',
      action: 'added',
    },
  ]);
});
