'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..', '..');
const { dispatchSurfaceMessage } = require(
  path.join(REPO, 'extension/dist/extension/src/host/commandBus.js'),
);
const { SidebarOperationScope } = require(
  path.join(REPO, 'extension/dist/extension/src/host/sidebarOperationScope.js'),
);
const { COMMAND_IDS } = require(
  path.join(REPO, 'extension/dist/extension/src/core/constants.js'),
);

function createMockAdapter(surfaceId, executor, initialScope, onScopeSwitch) {
  let scope = { ...initialScope };
  const posted = [];
  const delivered = [];
  let collapsed = 0;
  let syncCalls = 0;
  const adapter = {
    surfaceId,
    logPrefix: `[Trainer ${surfaceId}]`,
    outputChannel: { appendLine() {} },
    commandRegistry: {
      async execute(commandId, payload) {
        const res = await executor(commandId, payload);
        if (onScopeSwitch) scope = { ...onScopeSwitch(commandId) };
        return res;
      },
    },
    operationScope: new SidebarOperationScope(),
    isAttached: () => true,
    async onReady() {},
    acknowledgeState() {},
    notifyDraftApplied() {},
    setLiveFollow() {},
    async collapseToSidebar() {
      collapsed += 1;
    },
    currentScope: () => ({ ...scope }),
    transportScope: () => ({ ...scope }),
    transportMaxRevision: () => scope.revision,
    async syncState() {
      syncCalls += 1;
    },
    async refreshHostAndSync() {
      syncCalls += 1;
    },
    async synchronizeAppliedState() {
      syncCalls += 1;
      return true;
    },
    async postMessage(frame) {
      posted.push(frame);
      return true;
    },
    async deliverMessage(frame) {
      delivered.push(frame);
      return true;
    },
  };
  return { adapter, posted, delivered, getCollapsed: () => collapsed, getSyncCalls: () => syncCalls };
}

test('CommandBus keeps scope-moved receipt parity across sidebar and editor surfaces', async () => {
  const initialScope = { generation: 2, revision: 5, workspaceId: 'ws-a', sessionId: 'sess-1' };
  const movedScope = { generation: 3, revision: 1, workspaceId: 'ws-a', sessionId: 'sess-2' };

  const cases = [
    { commandId: COMMAND_IDS.listCoachSessions, data: { sessions: [{ id: 'sess-2' }] }, expectedType: 'session/list' },
    { commandId: COMMAND_IDS.renameSession, data: { sessions: [{ id: 'sess-2', title: 'Renamed' }] }, expectedType: 'session/list' },
    { commandId: COMMAND_IDS.deleteSession, data: { sessions: [] }, expectedType: 'session/list' },
    { commandId: COMMAND_IDS.providerSpeedTest, data: { results: [{ id: 'p1', latencyMs: 42 }] }, expectedType: 'provider/speedTest' },
    { commandId: COMMAND_IDS.remoteCompanionState, data: { state: 'installed', remoteName: 'ssh-remote' }, expectedType: 'remoteCompanion/state' },
  ];

  for (const testCase of cases) {
    const results = {};
    for (const surfaceId of ['sidebar', 'editor']) {
      const mock = createMockAdapter(
        surfaceId,
        async () => ({ ok: true, data: testCase.data }),
        initialScope,
        () => movedScope,
      );
      await dispatchSurfaceMessage(mock.adapter, {
        type: 'command/execute',
        operation: {
          requestId: `req-${surfaceId}-1`,
          commandId: testCase.commandId,
          ...initialScope,
        },
        payload: { commandId: testCase.commandId, payload: {} },
      });
      const receipt = mock.delivered.find((frame) => frame.type === testCase.expectedType);
      assert.ok(receipt, `${surfaceId} must deliver ${testCase.expectedType} even after scope moved`);
      results[surfaceId] = receipt;
      assert.ok(mock.getSyncCalls() >= 1, `${surfaceId} must call syncState after scope move`);
    }
    assert.deepEqual(results.sidebar, results.editor, `receipt mismatch for ${testCase.commandId}`);
  }
});

test('CommandBus handles training/resourceHandoff after scope move on both surfaces', async () => {
  const initialScope = { generation: 1, revision: 2, workspaceId: 'ws-a', sessionId: 'sess-1' };
  const movedScope = { generation: 2, revision: 0, workspaceId: 'ws-b', sessionId: 'sess-9' };

  for (const surfaceId of ['sidebar', 'editor']) {
    const mock = createMockAdapter(
      surfaceId,
      async () => ({ ok: true, data: { generatedCardId: 'card-1', success: true } }),
      initialScope,
      () => movedScope,
    );
    await dispatchSurfaceMessage(mock.adapter, {
      type: 'command/execute',
      operation: {
        requestId: `handoff-${surfaceId}`,
        commandId: COMMAND_IDS.trainingGenerateCard,
        ...initialScope,
      },
      payload: {
        commandId: COMMAND_IDS.trainingGenerateCard,
        payload: {
          __trainerResourceTrainingHandoffId: `rh-${surfaceId}`,
          resourceId: 'res-1',
        },
      },
    });
    const handoff = mock.posted.find((frame) => frame.type === 'training/resourceHandoff');
    assert.ok(handoff, `${surfaceId} must emit training/resourceHandoff when scope moved`);
    assert.equal(handoff.payload.requestId, `rh-${surfaceId}`);
  }
});

test('CommandBus routes ui/collapseToSidebar and session/fetchBlob cleanly', async () => {
  const Module = require('node:module');
  const initialScope = { generation: 1, revision: 1, workspaceId: 'ws-a', sessionId: 'sess-1' };
  const mock = createMockAdapter(
    'editor',
    async () => ({ ok: true, data: { content: 'blob-body' } }),
    initialScope,
  );
  await dispatchSurfaceMessage(mock.adapter, { type: 'ui/collapseToSidebar' });
  assert.equal(mock.getCollapsed(), 1);

  const originalLoad = Module._load;
  Module._load = function patched(request, parent, isMain) {
    if (request === 'vscode') return {};
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    await dispatchSurfaceMessage(mock.adapter, {
      type: 'session/fetchBlob',
      payload: { requestId: 'blob-req-1', blobId: 'blob-42' },
    });
  } finally {
    Module._load = originalLoad;
  }
  const blobFrame = mock.posted.find((frame) => frame.type === 'session/blob');
  assert.deepEqual(blobFrame, {
    type: 'session/blob',
    payload: { requestId: 'blob-req-1', blobId: 'blob-42', ok: true, content: 'blob-body' },
  });
});

test('chromeSidePanelTransport and sidepanel modules meet line-size and bearer-only boundaries', () => {
  const transportPath = path.join(REPO, 'extension/webview/src/lib/chromeSidePanelTransport.ts');
  const transportSrc = fs.readFileSync(transportPath, 'utf8');
  assert.ok(transportSrc.split(/\r?\n/).length < 300, 'chromeSidePanelTransport.ts must stay < 300 lines');
  assert.doesNotMatch(transportSrc, /X-Trainer-Token/i);

  const sidepanelDir = path.join(REPO, 'extension/webview/src/lib/sidepanel');
  const files = fs.readdirSync(sidepanelDir).filter((name) => name.endsWith('.ts'));
  assert.ok(files.length >= 10, 'expected modular sidepanel files');
  for (const name of files) {
    const content = fs.readFileSync(path.join(sidepanelDir, name), 'utf8');
    const lines = content.split(/\r?\n/).length;
    assert.ok(lines < 400, `lib/sidepanel/${name} has ${lines} lines (must be < 400)`);
    assert.doesNotMatch(content, /X-Trainer-Token/i, `lib/sidepanel/${name} must never use X-Trainer-Token`);
  }
});
