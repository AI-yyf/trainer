'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const runtimeRehydrationModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'runtimeRehydration.js',
);

const vscodeMock = {
  workspace: {
    name: 'trainer',
  },
};

const { createDefaultBootstrapData } = loadWithVscodeMock(
  path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'core', 'workbenchData.js'),
  vscodeMock,
);

const {
  buildTrainerRuntimeStatus,
  rehydrateWorkbenchRuntime,
  refreshWorkbenchMemory,
  refreshWorkbenchResourceTrash,
  shouldAutoStartSidecar,
  trainerSessionBlockReason,
} = loadWithVscodeMock(
  runtimeRehydrationModulePath,
  {
    ...vscodeMock,
    env: { language: 'en' },
  },
);

function createContext(providerConfig, sidecar) {
  return {
    getHostState() {
      return {
        bootstrap: {
          providerConfig,
          memory: {
            workspace: {
              trainerWorkspace: {
                status: 'managed',
              },
            },
          },
        },
      };
    },
    sidecarManager: {
      getStatus() {
        return sidecar;
      },
    },
    trainerWorkspace: {
      getRoot() {
        return 'C:\\trainer-workspace-tests\\root';
      },
    },
  };
}

test('runtime status reports provider setup work instead of claiming full readiness', () => {
  const context = createContext(
    {
      configured: true,
      apiKeyConfigured: false,
      name: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      availableModels: [],
      modelListStatus: 'idle',
    },
    {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 8765,
      canStart: true,
    },
  );

  const status = buildTrainerRuntimeStatus(context);

  assert.equal(status.tone, 'info');
  assert.match(status.message, /connection is not complete yet/i);
  assert.match(status.message, /add the key in settings/i);
  assert.doesNotMatch(status.message, /^Trainer is ready\./i);
});

test('runtime status reports full readiness only when sidecar and provider are both usable', () => {
  const context = createContext(
    {
      configured: true,
      apiKeyConfigured: true,
      name: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      availableModels: ['gpt-4.1-mini'],
      modelListStatus: 'ready',
      protocol: 'openai_chat_completions',
      lastTestResult: {
        ok: true,
        status: 'connected',
        checkedAt: new Date().toISOString(),
        providerName: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        protocol: 'openai_chat_completions',
      },
    },
    {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 8765,
      canStart: true,
    },
  );

  const status = buildTrainerRuntimeStatus(context);

  assert.equal(status.tone, 'success');
  assert.match(status.message, /^Trainer is ready\./i);
});

test('runtime recovery status follows the saved language and does not leak backend details', () => {
  const providerConfig = {
    configured: true,
    apiKeyConfigured: true,
    model: 'demo-model',
    availableModels: ['demo-model'],
    modelListStatus: 'ready',
  };
  const projectFoundContext = createContext(
    providerConfig,
    {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 8765,
      canStart: true,
    },
  );
  projectFoundContext.getHostState = () => ({
    bootstrap: {
      providerConfig,
      memory: {
        workspace: {
          responseLanguage: 'zh-CN',
          trainerWorkspace: { status: 'project-found' },
        },
      },
    },
  });

  const blocked = trainerSessionBlockReason(projectFoundContext);

  assert.equal(blocked, '发现了这个项目。先选择“加入 Trainer”“仅浏览”或“忽略”。');
  assert.doesNotMatch(blocked, /Choose whether|browse-only/i);

  const unavailable = buildTrainerRuntimeStatus(projectFoundContext, {
    lifecycle: 'error',
    host: '127.0.0.1',
    canStart: true,
    detail: 'internal launch trace with local path and command arguments',
  });

  assert.equal(unavailable.tone, 'error');
  assert.equal(unavailable.message, 'Trainer 现在还不能使用。稍后再试，或在设置中重新启动。');
  assert.doesNotMatch(unavailable.message, /internal launch trace/i);
});

test('auto-start guard respects explicitly stopped and unavailable sidecars', () => {
  assert.equal(
    shouldAutoStartSidecar({
      lifecycle: 'stopped',
      host: '127.0.0.1',
      canStart: true,
      detailCode: 'stopped',
    }),
    false,
  );
  assert.equal(
    shouldAutoStartSidecar({
      lifecycle: 'unavailable',
      host: '127.0.0.1',
      canStart: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoStartSidecar({
      lifecycle: 'idle',
      host: '127.0.0.1',
      canStart: true,
    }),
    true,
  );
});

test('runtime rehydration restores durable Trash with the sovereign workspace before Resources opens', async () => {
  const workspaceRoot = 'F:\\trainer\\workspace-a';
  const workspaceFolder = 'F:\\projects\\source-a';
  const requests = [];
  const patches = [];
  const bootstrap = {
    providerConfig: {},
    memory: {
      workspace: {
        trainerWorkspace: {
          status: 'managed',
        },
      },
    },
    resources: [],
    deletedResources: [
      {
        resourceId: 'previous-trash',
        title: 'Previous Trash',
        recoverable: true,
      },
    ],
  };
  const hostState = {
    workspace: {
      trusted: true,
      activeWorkspaceRoot: workspaceRoot,
      workspaceFolder,
    },
    sessionId: 'stale-session',
    bootstrap,
  };
  const context = {
    trainerWorkspace: {
      getRoot() {
        return workspaceRoot;
      },
    },
    getSessionId() {
      return hostState.sessionId;
    },
    async setSessionId(sessionId) {
      hostState.sessionId = sessionId;
    },
    getHostState() {
      return hostState;
    },
    providerStore: {
      getConfig() {
        return undefined;
      },
      async getApiKey() {
        return undefined;
      },
    },
    sidecarManager: {
      getStatus() {
        return {
          lifecycle: 'ready',
          host: '127.0.0.1',
          port: 34891,
          canStart: true,
        };
      },
    },
    sidecarClient: {
      async postJson(port, requestPath, body) {
        requests.push({ port, requestPath, body });
        // Reload restore: a persisted session id is re-verified with the server
        // before rehydration continues (root-cause fix for "恢复不了").
        return {
          session_id: body?.session_id ?? 'stale-session',
          workspace_id: workspaceRoot,
          snapshot: {
            context_id: workspaceRoot,
            memory: { workspace: { workspace_id: workspaceRoot } },
          },
        };
      },
      async getJson(port, requestPath) {
        requests.push({ port, requestPath });
        if (requestPath.startsWith('/v1/library/trash')) {
          return {
            workspace_id: workspaceRoot,
            items: [
              {
                resource_id: 'resource-1',
                title: 'Notes',
                recoverable: true,
              },
            ],
          };
        }
        return { memory: { resources: [] } };
      },
    },
    async patchWorkbenchData(patch) {
      patches.push(patch);
      Object.assign(hostState.bootstrap, patch);
    },
    outputChannel: {
      appendLine() {},
    },
    workbench: {
      async syncState() {},
    },
  };

  await rehydrateWorkbenchRuntime(context);

  const nonUserRequests = requests.filter((entry) => !entry.requestPath.startsWith('/v1/learning/user?'));
  const userRequestPaths = requests
    .filter((entry) => entry.requestPath.startsWith('/v1/learning/user?'))
    .map((entry) => entry.requestPath)
    .sort();
  assert.deepEqual(nonUserRequests, [
    {
      port: 34891,
      requestPath: '/v1/coach/sessions/action',
      body: { op: 'activate', session_id: 'stale-session', workspace_id: workspaceRoot },
    },
    {
      port: 34891,
      requestPath: '/v1/learning/memory?view=summary&workspace_id=F%3A%5Ctrainer%5Cworkspace-a&session_id=stale-session',
    },
    {
      port: 34891,
      requestPath: '/v1/library/trash?workspace_id=F%3A%5Ctrainer%5Cworkspace-a',
    },
  ]);
  assert.deepEqual(userRequestPaths, [
    '/v1/learning/user?section=capability',
    '/v1/learning/user?section=identity_files&include_content=true',
    '/v1/learning/user?section=memory',
    '/v1/learning/user?section=profile',
  ]);
  assert.deepEqual(patches.find((patch) => patch.deletedResources)?.deletedResources, [
    {
      resourceId: 'resource-1',
      title: 'Notes',
      deletedAt: undefined,
      collectionPath: undefined,
      recoverable: true,
    },
  ]);
});

test('Trash rehydration retains the last known state for rejected Trash snapshots', async () => {
  const workspaceId = 'F:\\trainer\\workspace-a';
  const rejectedResponses = [
    {
      response: { workspace_id: 'F:\\trainer\\workspace-b', items: [] },
      error: /workspace did not match/,
    },
    {
      response: { workspace_id: workspaceId, items: [{ title: 'No ID' }] },
      error: /invalid item/,
    },
    {
      response: {
        workspace_id: workspaceId,
        items: [
          { resource_id: 'duplicate', title: 'First' },
          { resourceId: 'duplicate', title: 'Second' },
        ],
      },
      error: /duplicate resource IDs/,
    },
    {
      response: { workspace_id: workspaceId, items: [{ resource_id: 'partial' }] },
      error: /invalid item/,
    },
  ];

  for (const { response, error } of rejectedResponses) {
    const patches = [];
    const logs = [];
    const context = {
      trainerWorkspace: {
        getRoot() {
          return workspaceId;
        },
      },
      getHostState() {
        return {
          workspace: {
            trusted: true,
            activeWorkspaceRoot: workspaceId,
          },
          bootstrap: {
            memory: {
              workspace: {
                trainerWorkspace: {
                  status: 'managed',
                },
              },
            },
            deletedResources: [
              {
                resourceId: 'previous-trash',
                title: 'Previous Trash',
                recoverable: true,
              },
            ],
          },
        };
      },
      sidecarManager: {
        getStatus() {
          return { port: 34891 };
        },
      },
      sidecarClient: {
        async getJson() {
          return response;
        },
      },
      async patchWorkbenchData(patch) {
        patches.push(patch);
      },
      outputChannel: {
        appendLine(message) {
          logs.push(message);
        },
      },
    };

    await refreshWorkbenchResourceTrash(context, 34891);

    assert.deepEqual(patches, []);
    assert.match(logs[0], error);
  }
});

test('a workspace change waits out an older rehydration and hydrates the new workspace afterward', async () => {
  const workspaceA = 'F:\\workspace-a';
  const workspaceB = 'F:\\workspace-b';
  const requests = [];
  const pendingResponses = [];
  const patches = [];
  const hostState = {
    workspace: {
      trusted: true,
      activeWorkspaceRoot: workspaceA,
    },
    sessionId: 'session-a',
    bootstrap: {
      providerConfig: {},
      memory: {
        workspace: {
          trainerWorkspace: {
            status: 'managed',
          },
        },
      },
      conversation: [
        {
          id: 'old-message',
          role: 'assistant',
          body: 'must not survive the switch',
        },
      ],
      profile: {
        learnerName: 'Learner',
        goals: [],
        focusAreas: [],
      },
      plan: { id: '', title: '', currentStep: '', stages: [] },
      task: { id: '', title: '', description: '', status: 'not_started' },
      resources: [],
      deletedResources: [],
    },
  };
  const context = {
    trainerWorkspace: {
      getRoot() {
        return 'F:\\trainer-root';
      },
    },
    getSessionId() {
      return hostState.sessionId;
    },
    async setSessionId(sessionId) {
      hostState.sessionId = sessionId;
    },
    getHostState() {
      return hostState;
    },
    providerStore: {
      getConfig() {
        return undefined;
      },
      async getApiKey() {
        return undefined;
      },
    },
    sidecarManager: {
      getStatus() {
        return {
          lifecycle: 'ready',
          host: '127.0.0.1',
          port: 34891,
          canStart: true,
        };
      },
      async setManagedDataRootScope() {},
    },
    sidecarClient: {
      async postJson(port, requestPath, body) {
        requests.push({ port, requestPath, body });
        // Stored-session verification: return the requested session so the
        // first rehydration keeps its id while its memory/trash reads pend.
        return {
          session_id: body?.session_id,
          snapshot: { memory: { workspace: {} } },
        };
      },
      async getJson(port, requestPath) {
        requests.push({ port, requestPath });
        if (requestPath.includes(encodeURIComponent(workspaceA))) {
          return new Promise((resolve) => {
            pendingResponses.push({ requestPath, resolve });
            });
        }
        if (requestPath.startsWith('/v1/learning/memory?view=summary')) {
          return {
            workspace_id: workspaceB,
            memory: { workspace: { workspace_id: workspaceB } },
            messages: [
              {
                id: 'new-message',
                role: 'assistant',
                content: 'new workspace memory',
              },
            ],
          };
        }
        return {
          workspace_id: workspaceB,
          items: [],
        };
      },
    },
    async patchWorkbenchData(patch) {
      patches.push(patch);
    },
    outputChannel: {
      appendLine() {},
    },
    workbench: {
      async syncState() {},
    },
  };

  const firstRehydration = rehydrateWorkbenchRuntime(context);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(pendingResponses.length, 2);

  hostState.workspace.activeWorkspaceRoot = workspaceB;
  hostState.sessionId = 'session-b';
  hostState.bootstrap.conversation = [];
  const secondRehydration = rehydrateWorkbenchRuntime(context, { syncWorkbench: true });
  await new Promise((resolve) => setImmediate(resolve));

  for (const pending of pendingResponses) {
    pending.resolve(
      pending.requestPath.startsWith('/v1/learning/memory?view=summary')
        ? {
            messages: [
              {
                id: 'stale-message',
                role: 'assistant',
                content: 'stale workspace memory',
              },
            ],
          }
        : {
            workspace_id: workspaceA,
            items: [],
          },
    );
  }

  await firstRehydration;
  await secondRehydration;

  assert.deepEqual(
    requests
      .map(({ requestPath }) => requestPath)
      .filter((requestPath) => !requestPath.startsWith('/v1/learning/user?')),
    [
      '/v1/coach/sessions/action',
      `/v1/learning/memory?view=summary&workspace_id=${encodeURIComponent(workspaceA)}&session_id=session-a`,
      `/v1/library/trash?workspace_id=${encodeURIComponent(workspaceA)}`,
      '/v1/coach/sessions/action',
      `/v1/learning/memory?view=summary&workspace_id=${encodeURIComponent(workspaceB)}&session_id=session-b`,
      `/v1/library/trash?workspace_id=${encodeURIComponent(workspaceB)}`,
    ],
  );
  assert.ok(requests.some(({ requestPath }) => requestPath === '/v1/learning/user?section=profile'));
  assert.equal(
    patches.some((patch) =>
      JSON.stringify(patch).includes('stale workspace memory'),
    ),
    false,
  );
  assert.equal(
    patches.some((patch) =>
      JSON.stringify(patch).includes('new workspace memory'),
    ),
    true,
  );
});


test('the unprobed idle sidecar is eligible for a trusted startup', () => {
  assert.equal(shouldAutoStartSidecar({
    lifecycle: 'idle', host: '127.0.0.1', canStart: false,
    detail: 'Sidecar not started yet.',
  }), true);
});

test('a startup request cannot be swallowed by an in-flight read-only rehydration', async () => {
  let releaseScope;
  const scopeGate = new Promise((resolve) => { releaseScope = resolve; });
  let scopeCalls = 0;
  let starts = 0;
  let status = { lifecycle: 'idle', host: '127.0.0.1', canStart: false };
  const hostState = {
    workspace: { trusted: true, activeWorkspaceRoot: 'F:\\project' },
    bootstrap: { memory: { workspace: { trainerWorkspace: { status: 'managed' } } } },
  };
  const context = {
    trainerWorkspace: { getRoot: () => 'F:\\trainer-root' },
    getHostState: () => hostState,
    sidecarManager: {
      getStatus: () => status,
      async setManagedDataRootScope() {
        scopeCalls += 1;
        if (scopeCalls === 1) await scopeGate;
      },
      async ensureRunning() {
        starts += 1;
        status = { lifecycle: 'starting', host: '127.0.0.1', canStart: true };
        return status;
      },
    },
    async patchWorkbenchData() {},
    workbench: { async syncState() {} },
  };
  const refresh = rehydrateWorkbenchRuntime(context, { ensureSidecar: false });
  await new Promise((resolve) => setImmediate(resolve));
  const startup = rehydrateWorkbenchRuntime(context, { ensureSidecar: true });
  releaseScope();
  await Promise.all([refresh, startup]);
  assert.equal(starts, 1);
  assert.equal(scopeCalls, 2);
});


test('memory refresh scopes the transcript to the selected conversation', async () => {
  const requestedPaths = [];
  const patches = [];
  const workspace = { trusted: true, activeWorkspaceRoot: '/trainer/project' };
  const bootstrap = createDefaultBootstrapData(workspace);
  bootstrap.memory.workspace.trainerWorkspace = { status: 'managed' };
  const context = {
    trainerWorkspace: { getRoot: () => '/trainer' },
    getSessionId: () => 'selected-session',
    getHostState: () => ({
      workspace,
      bootstrap,
    }),
    sidecarClient: {
      async getJson(port, requestPath) {
        requestedPaths.push(requestPath);
        return { messages: [{ id: 'selected-message', role: 'assistant', content: 'Selected history' }] };
      },
    },
    async patchWorkbenchData(patch) { patches.push(patch); },
    outputChannel: { appendLine() {} },
  };
  await refreshWorkbenchMemory(context, 34891);
  assert.equal(new URL(requestedPaths[0], 'http://localhost').searchParams.get('session_id'), 'selected-session');
  assert.ok(requestedPaths.includes('/v1/learning/user?section=profile'));
  assert.equal(patches[0].conversation[0].body, 'Selected history');
});

test('memory refresh discards a late transcript after a conversation switch', async () => {
  let sessionId = 'session-a';
  let resolveSummary;
  const patches = [];
  const context = {
    trainerWorkspace: { getRoot: () => '/trainer' },
    getSessionId: () => sessionId,
    getHostState: () => ({
      workspace: { activeWorkspaceRoot: '/trainer/project' },
      bootstrap: { memory: { workspace: { trainerWorkspace: { status: 'managed' } } } },
    }),
    sidecarClient: {
      getJson() { return new Promise(resolve => { resolveSummary = resolve; }); },
    },
    async patchWorkbenchData(patch) { patches.push(patch); },
    outputChannel: { appendLine() {} },
  };
  const pending = refreshWorkbenchMemory(context, 34891);
  sessionId = 'session-b';
  resolveSummary({ messages: [{ id: 'old-message', role: 'assistant', content: 'Wrong history' }] });
  await pending;
  assert.deepEqual(patches, []);
});
