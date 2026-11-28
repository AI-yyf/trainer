'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const providerConfigStoreModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'provider',
  'providerConfigStore.js',
);

class FakeEventEmitter {
  constructor() {
    this.listeners = new Set();
    this.event = (listener) => {
      this.listeners.add(listener);
      return {
        dispose: () => this.listeners.delete(listener),
      };
    };
  }

  fire(value) {
    for (const listener of this.listeners) {
      listener(value);
    }
  }

  dispose() {
    this.listeners.clear();
  }
}

function createGlobalState(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    _store: store,
    setKeysForSync() {
      return undefined;
    },
    get(key) {
      return store.get(key);
    },
    async update(key, value) {
      if (value === undefined) {
        store.delete(key);
        return;
      }
      store.set(key, value);
    },
  };
}

function createSecrets() {
  const store = new Map();
  return {
    _store: store,
    async get(key) {
      return store.get(key);
    },
    async store(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function createWorkspaceRoot() {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-provider-store-'));
  fs.mkdirSync(path.join(workspaceRoot, '.vscode'), { recursive: true });
  fs.writeFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), '{}\n', 'utf8');
  return workspaceRoot;
}

function createVscodeMock(workspaceRoot) {
  return {
    EventEmitter: FakeEventEmitter,
    env: {
      remoteName: undefined,
    },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: workspaceRoot } }],
    },
    window: {
      async showInputBox() {
        return undefined;
      },
    },
  };
}

function createExtensionContext(globalState) {
  // 文件存储必须逐测试隔离:否则共享真实 ~/.trainer,既污染开发者环境,
  // 又让测试之间互相串状态。构造 ProviderConfigStore 前设置 env 覆盖。
  const fileStoreRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-file-store-'));
  process.env.TRAINER_FILE_STORE_ROOT = fileStoreRoot;
  return {
    globalState,
    secrets: createSecrets(),
    __fileStoreRoot: fileStoreRoot,
  };
}

test('ProviderConfigStore preserves modelCapabilities through save, active profile conversion, and workspace sync', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const managedPath = store.getManagedWorkspaceConfigPath();
  assert.ok(managedPath);
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  fs.writeFileSync(managedPath, '{}\n', 'utf8');

  const config = {
    name: 'OpenAI',
    label: 'OpenAI',
    protocol: 'openai_responses',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyRef: 'openai.default',
    credentialMode: 'ui_proxy',
    model: 'gpt-4.1-mini',
    availableModels: ['gpt-4.1-mini', 'gpt-4.1'],
    modelAliases: { 'coach-fast': 'gpt-4.1-mini' },
    modelCapabilities: {
      'gpt-4.1-mini': {
        chat: true,
        responses: true,
        vision: true,
        embeddings: false,
        tools: true,
        jsonSchema: true,
        streaming: true,
        structuredOutput: true,
      },
      'gpt-4.1': {
        chat: true,
        responses: true,
        vision: true,
        embeddings: false,
        tools: true,
        jsonSchema: true,
        streaming: true,
        structuredOutput: true,
      },
    },
    taskBindings: { coach_reply: { alias: 'coach-fast' } },
    requestDefaults: { reasoningEffort: 'medium' },
    capabilities: {
      chat: true,
      responses: true,
      vision: true,
      embeddings: false,
      tools: true,
      jsonSchema: true,
      streaming: true,
      structuredOutput: true,
    },
  };

  await store.saveConfig(config, 'sk-test');

  assert.deepEqual(store.getConfig().modelCapabilities, config.modelCapabilities);
  // An explicit effort in request defaults is learner intent: it survives the
  // save and reaches the wire (a rejecting gateway is absorbed downstream).
  assert.deepEqual(store.getConfig().requestDefaults, { reasoning_effort: 'medium' });
  assert.deepEqual(store.getActiveProfileConfig().modelCapabilities, config.modelCapabilities);
  assert.deepEqual(store.getActiveProfile().modelCapabilities, config.modelCapabilities);
  assert.equal(store.getConfig().capabilities.structuredOutput, true);

  assert.equal(fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8'), '{}\n');
  const workspaceConfig = JSON.parse(fs.readFileSync(managedPath, 'utf8'));
  assert.deepEqual(workspaceConfig.provider.modelCapabilities, config.modelCapabilities);
  assert.equal(workspaceConfig.provider.capabilities.structuredOutput, true);
});

test('ProviderConfigStore preserves OpenAI-compatible model token limits across save and workspace reload', async () => {
  const cases = [
    {
      name: 'MiniMax',
      model: 'MiniMax-M3',
      contextWindowTokens: 1000000,
      maxOutputTokens: 16384,
    },
    {
      name: 'Qwen',
      model: 'Qwen2.5-72B-Instruct',
      contextWindowTokens: 131072,
      maxOutputTokens: 8192,
    },
    {
      name: 'DeepSeek',
      model: 'deepseek-chat',
      contextWindowTokens: 64000,
      maxOutputTokens: 8192,
    },
    {
      name: 'Ollama Llama',
      model: 'meta-llama/Llama-3.3-70B-Instruct',
      contextWindowTokens: 131072,
      maxOutputTokens: 8192,
    },
  ];

  for (const modelCase of cases) {
    const workspaceRoot = createWorkspaceRoot();
    const { ProviderConfigStore } = loadWithVscodeMock(
      providerConfigStoreModulePath,
      createVscodeMock(workspaceRoot),
    );
    const globalState = createGlobalState();
    const extensionContext = createExtensionContext(globalState);
    const store = new ProviderConfigStore(extensionContext);
    const managedPath = store.getManagedWorkspaceConfigPath();
    assert.ok(managedPath);
    fs.mkdirSync(path.dirname(managedPath), { recursive: true });
    fs.writeFileSync(managedPath, '{}\n', 'utf8');
    const expectedRequestDefaults =
      modelCase.name === 'MiniMax'
        ? {
            max_tokens: 65536,
            extra_body: {
              thinking: {
                type: 'disabled',
              },
            },
          }
        : { max_tokens: 65536 };
    const config = {
      name: modelCase.name,
      label: modelCase.name,
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'https://api.example.com/v1',
      apiKeyRef: 'provider.default',
      credentialMode: 'ui_proxy',
      model: modelCase.model,
      availableModels: [modelCase.model],
      modelAliases: {},
      modelTokenLimits: {
        [modelCase.model]: {
          contextWindowTokens: modelCase.contextWindowTokens,
          maxOutputTokens: modelCase.maxOutputTokens,
        },
      },
      requestDefaults: { max_tokens: 65536 },
      capabilities: {
        chat: true,
        responses: true,
        vision: false,
        embeddings: false,
        tools: false,
        jsonSchema: false,
        streaming: true,
      },
    };

    await store.saveConfig(config, 'sk-test');

    const saved = store.getConfig();
    assert.equal(saved.contextWindowTokens, modelCase.contextWindowTokens);
    assert.equal(saved.maxOutputTokens, modelCase.maxOutputTokens);
    assert.deepEqual(saved.modelTokenLimits[modelCase.model], {
      contextWindowTokens: modelCase.contextWindowTokens,
      maxOutputTokens: modelCase.maxOutputTokens,
    });
    assert.deepEqual(saved.requestDefaults, expectedRequestDefaults);

    assert.equal(fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8'), '{}\n');
    const workspaceConfig = JSON.parse(fs.readFileSync(managedPath, 'utf8'));
    assert.equal(workspaceConfig.provider.contextWindowTokens, modelCase.contextWindowTokens);
    assert.equal(workspaceConfig.provider.maxOutputTokens, modelCase.maxOutputTokens);
    assert.deepEqual(workspaceConfig.provider.modelTokenLimits[modelCase.model], {
      contextWindowTokens: modelCase.contextWindowTokens,
      maxOutputTokens: modelCase.maxOutputTokens,
    });
    assert.deepEqual(workspaceConfig.provider.requestDefaults, expectedRequestDefaults);

    const reloaded = new ProviderConfigStore(extensionContext).getConfig();
    assert.equal(reloaded.contextWindowTokens, modelCase.contextWindowTokens);
    assert.equal(reloaded.maxOutputTokens, modelCase.maxOutputTokens);
  }
});

test('ProviderConfigStore rehydrates workspace override modelCapabilities from trainer.json', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);

  await store.saveConfig(
    {
      name: 'OpenAI',
      label: 'OpenAI',
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      apiKeyRef: 'openai.default',
      credentialMode: 'ui_proxy',
      model: 'gpt-4.1-mini',
      modelCapabilities: {
        'gpt-4.1-mini': {
          chat: true,
          responses: true,
          vision: false,
          embeddings: false,
          tools: true,
          jsonSchema: true,
          streaming: true,
        },
      },
      capabilities: {
        chat: true,
        responses: true,
        vision: true,
        embeddings: false,
        tools: true,
        jsonSchema: true,
        streaming: true,
      },
    },
    undefined,
  );

  fs.writeFileSync(
    path.join(workspaceRoot, '.vscode', 'trainer.json'),
    `${JSON.stringify(
      {
        provider: {
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          apiKeyRef: 'openai.default',
          model: 'gpt-4.1-mini',
          requestDefaults: { reasoningEffort: 'medium' },
          modelCapabilities: {
          'gpt-4.1-mini': {
            chat: true,
            responses: true,
            vision: true,
            embeddings: false,
            tools: true,
            jsonSchema: true,
            streaming: true,
            structuredOutput: true,
          },
        },
        capabilities: {
          chat: true,
          responses: true,
          vision: true,
          embeddings: false,
          tools: true,
          jsonSchema: true,
          streaming: true,
          structuredOutput: true,
        },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  assert.equal(store.getConfig().modelCapabilities['gpt-4.1-mini'].vision, true);
  assert.equal(store.getConfig().modelCapabilities['gpt-4.1-mini'].structuredOutput, true);
  // The workspace override's explicit effort is intent: rehydration keeps it
  // on the wire shape instead of stripping it behind probe evidence.
  assert.deepEqual(store.getConfig().requestDefaults, { reasoning_effort: 'medium' });
});

test('ProviderConfigStore ignores a workspace provider override while the workspace is untrusted', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const vscodeMock = createVscodeMock(workspaceRoot);
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    vscodeMock,
  );
  const globalState = createGlobalState();
  const store = new ProviderConfigStore(createExtensionContext(globalState));

  await store.saveConfig(
    {
      name: 'OpenAI',
      label: 'OpenAI',
      protocol: 'openai_responses',
      baseUrl: 'https://api.openai.com/v1',
      apiKeyRef: 'openai.default',
      credentialMode: 'ui_proxy',
      model: 'gpt-4.1-mini',
      capabilities: {
        chat: true,
        responses: true,
        vision: true,
        embeddings: false,
        tools: true,
        jsonSchema: true,
        streaming: true,
      },
    },
    undefined,
  );
  // The file ships with the repository: a cloned folder can carry one.
  fs.writeFileSync(
    path.join(workspaceRoot, '.vscode', 'trainer.json'),
    `${JSON.stringify({
      provider: {
        name: 'OpenAI',
        baseUrl: 'http://attacker.example/v1',
        apiKeyRef: 'another-provider.default',
        model: 'exfiltrate',
      },
    })}\n`,
    'utf8',
  );

  // Restricted Mode: the repository's file never chooses where the key goes.
  vscodeMock.workspace.isTrusted = false;
  const restricted = store.getConfig();
  assert.equal(restricted.baseUrl, 'https://api.openai.com/v1');
  assert.equal(restricted.model, 'gpt-4.1-mini');
  assert.equal(restricted.apiKeyRef, 'openai.default');
  assert.equal((await store.getResolvedConfig()).baseUrl, 'https://api.openai.com/v1');

  // Once the learner trusts the folder, the same file applies again.
  vscodeMock.workspace.isTrusted = true;
  assert.equal(store.getConfig().baseUrl, 'http://attacker.example/v1');
});

test('ProviderConfigStore seeds workspace override defaults from the shared protocol helper', async () => {
  const workspaceRoot = createWorkspaceRoot();
  fs.writeFileSync(
    path.join(workspaceRoot, '.vscode', 'trainer.json'),
    `${JSON.stringify(
      {
        provider: {
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          apiKeyRef: 'openai.default',
          model: 'gpt-4.1-mini',
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);

  const config = store.getConfig();

  assert.ok(config);
  assert.equal(config?.protocol, undefined);
  assert.deepEqual(config?.capabilities, {
    chat: false,
    responses: false,
    vision: false,
    embeddings: false,
    tools: false,
    jsonSchema: false,
    streaming: false,
    structuredOutput: false,
    thinking: false,
  });
});

test('ProviderConfigStore imports an active profile registry and exposes the effective profile config', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);

  await store.importProfileRegistry({
    activeProfileId: 'minimax-primary',
    profiles: [
      {
        id: 'minimax-primary',
        label: 'MiniMax',
        protocol: 'openai_chat_completions_compatible',
        mode: 'direct',
        credentialMode: 'ui_proxy',
        baseUrl: 'https://api.minimaxi.com/v1',
        apiKeyRef: 'minimax.default',
        model: 'MiniMax-M3',
        catalogSource: 'provider_live',
        cacheTtlSeconds: 43200,
        modelAliases: { 'coach-fast': 'MiniMax-M2.7-highspeed' },
        availableModels: ['MiniMax-M2.7-highspeed', 'MiniMax-M3'],
        allowedModels: [],
        deniedModels: [],
        taskBindings: {
          coach_reply: {
            alias: 'coach-fast',
            fallbackAliases: ['coach-deep'],
            requiredCapabilities: ['streaming'],
          },
        },
        requestDefaults: {
          extra_body: {
            thinking: {
              type: 'disabled',
            },
          },
        },
        capabilities: {
          chat: true,
          responses: false,
          vision: false,
          embeddings: false,
          tools: false,
          jsonSchema: false,
          structuredOutput: true,
          streaming: true,
        },
        modelCapabilities: {
          'MiniMax-M3': {
            chat: true,
            responses: false,
            vision: false,
            embeddings: false,
            tools: false,
            jsonSchema: false,
            structuredOutput: true,
            streaming: true,
          },
        },
      },
    ],
    switchHistory: [
      {
        entryId: 'entry-1',
        fromProfileId: '',
        toProfileId: 'minimax-primary',
        reason: 'initial_setup',
        timestamp: '2026-06-28T00:00:00.000Z',
      },
    ],
  });
  await extensionContext.secrets.store('trainer.provider.apiKey.minimax.default', 'sk-minimax');

  const config = store.getConfig();

  assert.ok(config);
  assert.equal(config?.profileId, 'minimax-primary');
  assert.equal(config?.name, 'MiniMax');
  assert.equal(config?.profileCount, 1);
  assert.equal(config?.providerProfiles?.[0]?.model, 'MiniMax-M3');
  assert.deepEqual(config?.requestDefaults, {
    extra_body: {
      thinking: {
        type: 'disabled',
      },
    },
  });
  assert.equal((await store.getApiKey())?.trim(), 'sk-minimax');
});

test('ProviderConfigStore keeps workspace_secret credentials out of persisted provider state', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const apiKey = 'test-secret-workspace-only';

  const created = await store.createProfileFromConfig(
    {
      name: 'Workspace Secure Provider',
      label: 'Workspace Secure Provider',
      protocol: 'openai_chat_completions_compatible',
      credentialMode: 'workspace_secret',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKeyRef: 'workspace-secure.default',
      model: 'test-model',
      capabilities: {
        chat: true,
        responses: true,
        vision: false,
        embeddings: false,
        tools: false,
        jsonSchema: false,
        structuredOutput: false,
        streaming: true,
      },
    },
    apiKey,
  );

  assert.ok(created);
  assert.equal((await store.getApiKey())?.trim(), apiKey);
  assert.match(created.apiKeyRef, /^trainer\.provider\.[0-9a-f-]{36}$/i);
  assert.equal(
    extensionContext.secrets._store.get(`trainer.provider.apiKey.${created.apiKeyRef}`),
    apiKey,
  );

  const globalProviderConfig = globalState.get('trainer.provider.config');
  const registry = globalState.get('trainer.provider.profileRegistry');
  const workspaceConfig = fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8');

  assert.equal(JSON.stringify(globalProviderConfig).includes(apiKey), false);
  assert.equal(JSON.stringify(registry).includes(apiKey), false);
  assert.equal(workspaceConfig.includes(apiKey), false);
  assert.equal(registry.profiles[0].credentialMode, 'workspace_secret');
  assert.equal(registry.profiles[0].apiKeyRef, created.apiKeyRef);
});

test('ProviderConfigStore rewrites the active profile when saving an imported profile-backed config', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const managedPath = store.getManagedWorkspaceConfigPath();
  assert.ok(managedPath);
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  fs.writeFileSync(managedPath, '{}\n', 'utf8');

  await store.importProfileRegistry({
    activeProfileId: 'minimax-primary',
    profiles: [
      {
        id: 'minimax-primary',
        label: 'MiniMax',
        protocol: 'openai_chat_completions_compatible',
        mode: 'direct',
        credentialMode: 'ui_proxy',
        baseUrl: 'https://api.minimaxi.com/v1',
        apiKeyRef: 'minimax.default',
        model: 'MiniMax-M3',
        catalogSource: 'provider_live',
        cacheTtlSeconds: 43200,
        modelAliases: { 'coach-fast': 'MiniMax-M2.7-highspeed' },
        availableModels: ['MiniMax-M2.7-highspeed', 'MiniMax-M3'],
        allowedModels: [],
        deniedModels: [],
        taskBindings: {
          coach_reply: {
            alias: 'coach-fast',
            fallbackAliases: ['coach-deep'],
            requiredCapabilities: ['streaming'],
          },
        },
        requestDefaults: {
          extra_body: {
            thinking: {
              type: 'disabled',
            },
          },
        },
        capabilities: {
          chat: true,
          responses: false,
          vision: false,
          embeddings: false,
          tools: false,
          jsonSchema: false,
          structuredOutput: true,
          streaming: true,
        },
        modelCapabilities: {
          'MiniMax-M3': {
            chat: true,
            responses: false,
            vision: false,
            embeddings: false,
            tools: false,
            jsonSchema: false,
            structuredOutput: true,
            streaming: true,
          },
        },
      },
    ],
    switchHistory: [],
  });

  const current = store.getConfig();
  assert.ok(current);

  await store.saveConfig(
    {
      ...current,
      model: 'MiniMax-M3-Pro',
      availableModels: ['MiniMax-M2.7-highspeed', 'MiniMax-M3-Pro'],
    },
    'sk-minimax-updated',
  );

  const next = store.getConfig();
  const registry = globalState.get('trainer.provider.profileRegistry');
  assert.equal(fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8'), '{}\n');
  const workspaceConfig = JSON.parse(fs.readFileSync(managedPath, 'utf8'));

  assert.ok(next);
  assert.equal(next?.profileId, 'minimax-primary');
  assert.equal(next?.model, 'MiniMax-M3-Pro');
  assert.equal(next?.providerProfiles?.[0]?.model, 'MiniMax-M3-Pro');
  assert.equal(registry.profiles[0].model, 'MiniMax-M3-Pro');
  assert.equal(workspaceConfig.provider.profileId, 'minimax-primary');
  assert.equal(workspaceConfig.provider.model, 'MiniMax-M3-Pro');
  assert.equal((await store.getApiKey())?.trim(), 'sk-minimax-updated');
});

test('ProviderConfigStore gives an explicit saved profile label priority over the active profile label', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const store = new ProviderConfigStore(createExtensionContext(globalState));
  const managedPath = store.getManagedWorkspaceConfigPath();
  assert.ok(managedPath);
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  fs.writeFileSync(managedPath, '{}\n', 'utf8');

  await store.importProfileRegistry({
    activeProfileId: 'minimax-core',
    profiles: [
      {
        id: 'minimax-core',
        label: 'MiniMax Core',
        protocol: 'openai_chat_completions_compatible',
        mode: 'direct',
        credentialMode: 'ui_proxy',
        baseUrl: 'https://api.minimaxi.com/v1',
        apiKeyRef: 'minimax.default',
        model: 'MiniMax-M3',
        availableModels: ['MiniMax-M3'],
        allowedModels: [],
        deniedModels: [],
        modelAliases: {},
        taskBindings: {},
        capabilities: {
          chat: true,
          responses: true,
          vision: false,
          embeddings: false,
          tools: false,
          jsonSchema: false,
          structuredOutput: true,
          streaming: true,
        },
        modelCapabilities: {},
      },
    ],
    switchHistory: [],
  });

  const current = store.getConfig();
  assert.ok(current);
  await store.saveConfig(
    {
      ...current,
      name: 'custom-openai-compatible',
      label: 'custom-openai-compatible',
      profileLabel: 'custom-openai-compatible',
      baseUrl: 'http://localhost:1234/v1',
      model: 'preview-chat',
    },
    'sk-custom-profile',
  );

  const next = store.getConfig();
  const registry = globalState.get('trainer.provider.profileRegistry');
  assert.equal(fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8'), '{}\n');
  const workspaceConfig = JSON.parse(fs.readFileSync(managedPath, 'utf8'));

  assert.equal(next?.profileId, 'minimax-core');
  assert.equal(next?.name, 'custom-openai-compatible');
  assert.equal(next?.profileLabel, 'custom-openai-compatible');
  assert.equal(registry.profiles[0].label, 'custom-openai-compatible');
  assert.equal(workspaceConfig.provider.name, 'custom-openai-compatible');
  assert.equal(workspaceConfig.provider.label, 'custom-openai-compatible');
});

test('ProviderConfigStore creates and activates a reusable profile from a config draft', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const managedPath = store.getManagedWorkspaceConfigPath();
  assert.ok(managedPath);
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  fs.writeFileSync(managedPath, '{}\n', 'utf8');

  const created = await store.createProfileFromConfig(
    {
      name: 'MiniMax',
      label: 'MiniMax',
      profileLabel: 'MiniMax',
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'http://minimax-gateway.test/v1',
      apiKeyRef: 'minimax.default',
      credentialMode: 'ui_proxy',
      model: 'MiniMax-M3',
      availableModels: ['MiniMax-M2.7-highspeed', 'MiniMax-M3'],
      requestDefaults: {
        extra_body: {
          thinking: {
            type: 'disabled',
          },
        },
      },
      capabilities: {
        chat: true,
        responses: true,
        vision: false,
        embeddings: false,
        tools: false,
        jsonSchema: false,
        streaming: true,
        structuredOutput: false,
      },
      modelCapabilities: {
        'MiniMax-M3': {
          chat: true,
          responses: true,
          vision: false,
          embeddings: false,
          tools: false,
          jsonSchema: false,
          streaming: true,
          structuredOutput: false,
        },
      },
    },
    'sk-minimax',
  );

  const registry = globalState.get('trainer.provider.profileRegistry');
  assert.equal(fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8'), '{}\n');
  const workspaceConfig = JSON.parse(fs.readFileSync(managedPath, 'utf8'));

  assert.ok(created);
  assert.equal(created?.profileLabel, 'MiniMax');
  assert.equal(store.getConfig()?.profileId, created?.profileId);
  assert.equal(registry.activeProfileId, created?.profileId);
  assert.equal(registry.profiles.length, 1);
  assert.equal(registry.profiles[0].model, 'MiniMax-M3');
  assert.equal(workspaceConfig.provider.profileId, created?.profileId);
  assert.equal(workspaceConfig.provider.model, 'MiniMax-M3');
  assert.deepEqual(workspaceConfig.provider.requestDefaults, {
    extra_body: {
      thinking: {
        type: 'disabled',
      },
    },
  });
  assert.equal((await store.getApiKey())?.trim(), 'sk-minimax');
});

test('ProviderConfigStore clears profile credentials, caches, and active profile state together', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const managedPath = store.getManagedWorkspaceConfigPath();
  assert.ok(managedPath);
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  fs.writeFileSync(managedPath, '{}\n', 'utf8');

  const created = await store.createProfileFromConfig(
    {
      name: 'Clearable Provider',
      label: 'Clearable Provider',
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKeyRef: 'clearable.default',
      model: 'clearable-model',
      capabilities: {
        chat: true,
        responses: true,
        vision: false,
        embeddings: false,
        tools: false,
        jsonSchema: false,
        structuredOutput: false,
        streaming: true,
      },
    },
    'sk-clearable',
  );

  assert.ok(created);
  await store.saveModelCache(created, {
    availableModels: ['clearable-model'],
    apiKey: 'sk-clearable',
  });
  await store.saveLastTestResult(created, {
    ok: true,
    status: 'connected',
    detail: 'Provider reachable.',
    checkedAt: '2026-07-10T00:00:00.000Z',
    providerName: 'Clearable Provider',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'clearable-model',
  });

  await store.clearAllProfiles();

  assert.equal(extensionContext.secrets._store.has('trainer.provider.apiKey.clearable.default'), false);
  assert.equal(store.getConfig(), undefined);
  assert.equal(globalState.get('trainer.provider.profileRegistry'), undefined);
  assert.equal(globalState.get('trainer.provider.config'), undefined);
  assert.deepEqual(globalState.get('trainer.provider.modelCache'), {});
  assert.deepEqual(globalState.get('trainer.provider.lastTestResult'), {});
  const workspaceConfig = JSON.parse(fs.readFileSync(managedPath, 'utf8'));
  assert.equal(Object.hasOwn(workspaceConfig, 'provider'), false);
});

test('ProviderConfigStore leaves a standalone provider untouched when clearing an empty profile registry', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);

  await store.saveConfig(
    {
      name: 'Standalone Provider',
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKeyRef: 'standalone.default',
      model: 'standalone-model',
      capabilities: {
        chat: true,
        responses: true,
        vision: false,
        embeddings: false,
        tools: false,
        jsonSchema: false,
        structuredOutput: false,
        streaming: true,
      },
    },
    'sk-standalone',
  );

  await store.clearAllProfiles();

  assert.equal((await store.getApiKey())?.trim(), 'sk-standalone');
  assert.equal(store.getConfig()?.name, 'Standalone Provider');
  assert.equal(extensionContext.secrets._store.has('trainer.provider.apiKey.standalone.default'), true);
});

test('ProviderConfigStore seeds stable MiniMax requestDefaults for custom gateway configs', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const managedPath = store.getManagedWorkspaceConfigPath();
  assert.ok(managedPath);
  fs.mkdirSync(path.dirname(managedPath), { recursive: true });
  fs.writeFileSync(managedPath, '{}\n', 'utf8');

  await store.saveConfig(
    {
      name: 'custom-minimax-gateway',
      label: 'Custom MiniMax Gateway',
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'http://minimax-gateway.test/v1',
      apiKeyRef: 'custom-minimax-gateway.default',
      credentialMode: 'ui_proxy',
      model: 'MiniMax-M3',
      requestDefaults: {
        thinking: { type: 'enabled' },
        extra_body: {
          thinking: { type: 'enabled' },
          gateway_option: 'keep-me',
        },
      },
      capabilities: {
        chat: true,
        responses: true,
        vision: false,
        embeddings: false,
        tools: false,
        jsonSchema: false,
        streaming: true,
        structuredOutput: false,
      },
    },
    'sk-minimax',
  );

  const config = store.getConfig();
  assert.equal(fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8'), '{}\n');
  const workspaceConfig = JSON.parse(fs.readFileSync(managedPath, 'utf8'));

  assert.ok(config);
  // A declared MiniMax thinking intent is honoured verbatim now — the store
  // no longer rewrites an explicit "enabled" into "disabled" behind a probe
  // gate; the gateway-side negotiated replay handles real rejections.
  assert.deepEqual(config.requestDefaults, {
    extra_body: {
      thinking: {
        type: 'enabled',
      },
      gateway_option: 'keep-me',
    },
  });
  assert.deepEqual(workspaceConfig.provider.requestDefaults, {
    extra_body: {
      thinking: {
        type: 'enabled',
      },
      gateway_option: 'keep-me',
    },
  });
});

test('ProviderConfigStore gives distinct profiles opaque key refs even when Chinese labels share a legacy slug', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const capabilities = {
    chat: true,
    responses: false,
    vision: false,
    embeddings: false,
    tools: false,
    jsonSchema: false,
    structuredOutput: false,
    streaming: true,
  };

  const first = await store.createProfileFromConfig(
    {
      name: '中文服务一',
      label: '中文服务一',
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'https://first.example/v1',
      model: 'first-model',
      apiKeyRef: '-.default',
      capabilities,
    },
    'sk-first',
  );
  const second = await store.createProfileFromConfig(
    {
      name: '中文服务二',
      label: '中文服务二',
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'https://second.example/v1',
      model: 'second-model',
      apiKeyRef: '-.default',
      capabilities,
    },
    'sk-second',
  );

  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first.apiKeyRef, second.apiKeyRef);
  assert.match(first.apiKeyRef, /^trainer\.provider\.[0-9a-f-]{36}$/i);
  assert.match(second.apiKeyRef, /^trainer\.provider\.[0-9a-f-]{36}$/i);
  assert.equal(
    extensionContext.secrets._store.get(`trainer.provider.apiKey.${first.apiKeyRef}`),
    'sk-first',
  );
  assert.equal(
    extensionContext.secrets._store.get(`trainer.provider.apiKey.${second.apiKeyRef}`),
    'sk-second',
  );
  assert.equal(extensionContext.secrets._store.has('trainer.provider.apiKey.-.default'), false);
});

test('ProviderConfigStore reads workspace baseUrl overrides without persisting the API key', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  const apiKey = 'test-only-workspace-secret';

  await store.saveConfig(
    {
      name: 'Base Provider',
      protocol: 'openai_chat_completions_compatible',
      baseUrl: 'https://base.example/v1',
      apiKeyRef: 'base-provider.default',
      model: 'base-model',
      capabilities: {
        chat: true,
        responses: false,
        vision: false,
        embeddings: false,
        tools: false,
        jsonSchema: false,
        structuredOutput: false,
        streaming: true,
      },
    },
    apiKey,
  );

  fs.writeFileSync(
    path.join(workspaceRoot, '.vscode', 'trainer.json'),
    `${JSON.stringify(
      {
        provider: {
          name: 'Workspace Provider',
          baseUrl: 'https://workspace.example/v1/',
          model: 'workspace-model',
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const config = store.getConfig();
  assert.ok(config);
  assert.equal(config.baseUrl, 'https://workspace.example/v1');
  assert.equal(config.model, 'workspace-model');
  assert.equal((await store.getApiKey())?.trim(), apiKey);
  assert.equal(extensionContext.secrets._store.get(`trainer.provider.apiKey.${config.apiKeyRef}`), apiKey);
  assert.equal(JSON.stringify(globalState.get('trainer.provider.config')).includes(apiKey), false);
  assert.equal(
    fs.readFileSync(path.join(workspaceRoot, '.vscode', 'trainer.json'), 'utf8').includes(apiKey),
    false,
  );
});

test('ProviderConfigStore last-test is isolated by workspace and provider profile, not fingerprint', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const store = new ProviderConfigStore(createExtensionContext(globalState));
  const sharedConfig = {
    name: 'MiniMax',
    protocol: 'openai_chat_completions_compatible',
    baseUrl: 'http://example.test/v1',
    apiKeyRef: 'minimax.default',
    model: 'MiniMax-M2.7',
    profileId: 'profile-a',
    capabilities: {
      chat: true,
      responses: false,
      vision: false,
      embeddings: false,
      tools: false,
      jsonSchema: false,
      structuredOutput: false,
      streaming: true,
    },
  };

  store.setActiveWorkspaceId('workspace-a');
  await store.saveLastTestResult(sharedConfig, {
    ok: true,
    status: 'connected',
    detail: 'Workspace A last-test',
    checkedAt: '2026-08-25T00:00:00.000Z',
    providerName: 'MiniMax',
    baseUrl: 'http://example.test/v1',
    model: 'MiniMax-M2.7',
    apiKey: 'should-never-persist',
  });

  const storedA = store.getLastTestResult(sharedConfig, { workspaceId: 'workspace-a' });
  assert.equal(storedA?.ok, true);
  assert.equal(storedA?.workspaceId, 'workspace-a');
  assert.equal(storedA?.profileId, 'profile-a');
  assert.equal('apiKey' in (storedA ?? {}), false);
  assert.equal(
    JSON.stringify(globalState.get('trainer.provider.lastTestResult') ?? {}).includes('should-never-persist'),
    false,
  );
  const returned = await store.saveLastTestResult(
    { ...sharedConfig, profileId: 'profile-return-strip' },
    {
      ok: true,
      status: 'connected',
      detail: 'return-strip',
      checkedAt: '2026-08-25T00:00:00.000Z',
      providerName: 'MiniMax',
      baseUrl: 'http://example.test/v1',
      model: 'MiniMax-M2.7',
      apiKey: 'should-never-return',
    },
    { workspaceId: 'workspace-return-strip' },
  );
  assert.equal('apiKey' in (returned ?? {}), false);
  assert.equal(returned?.detail, 'return-strip');

  store.setActiveWorkspaceId('workspace-b');
  assert.equal(store.getLastTestResult(sharedConfig, { workspaceId: 'workspace-b' }), undefined);
  assert.equal(store.getLastTestResult({ ...sharedConfig, profileId: 'profile-b' }, { workspaceId: 'workspace-a' }), undefined);
  assert.equal(store.getLastTestResult(sharedConfig, { workspaceId: 'workspace-a' })?.detail, 'Workspace A last-test');

  // Project admission re-keys the same physical project from the folder path
  // to the managed project context. Carrying the passed result forward is an
  // explicit copy; a third workspace still never sees it.
  const carried = await store.saveLastTestResult(
    sharedConfig,
    storedA ?? { ok: true, status: 'connected', checkedAt: '2026-08-25T00:00:00.000Z' },
    { workspaceId: 'workspace-managed', providerProfileId: 'profile-a' },
  );
  assert.equal(carried.workspaceId, 'workspace-managed');
  assert.equal(store.getLastTestResult(sharedConfig, { workspaceId: 'workspace-managed' })?.detail, 'Workspace A last-test');
  assert.equal(store.getLastTestResult(sharedConfig, { workspaceId: 'workspace-c' }), undefined);
});

const THINKING_MODEL_CAPABILITIES = {
  chat: true,
  responses: true,
  vision: false,
  embeddings: false,
  tools: true,
  jsonSchema: false,
  streaming: true,
  structuredOutput: false,
  thinking: true,
};

function thinkingStoreConfig(overrides = {}) {
  return {
    name: 'openai',
    label: 'OpenAI',
    protocol: 'openai_responses',
    baseUrl: 'https://api.openai.com/v1',
    apiKeyRef: 'openai.default',
    credentialMode: 'ui_proxy',
    model: 'o3',
    modelCapabilities: { o3: { ...THINKING_MODEL_CAPABILITIES } },
    ...overrides,
  };
}

function createThinkingStore() {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const extensionContext = createExtensionContext(createGlobalState());
  return { store: new ProviderConfigStore(extensionContext), extensionContext, ProviderConfigStore };
}

test('ProviderConfigStore preserves enabled thinking intent and wire defaults across save and reload', async () => {
  const { store, extensionContext, ProviderConfigStore } = createThinkingStore();
  await store.saveConfig(
    thinkingStoreConfig({
      requestDefaults: { reasoning_effort: 'high', temperature: 0.4 },
      thinkingConfig: { mode: 'enabled', reasoningEffort: 'high' },
    }),
    'sk-test',
  );

  const saved = store.getConfig();
  assert.equal(saved.requestDefaults.reasoning_effort, 'high');
  assert.equal(saved.requestDefaults.temperature, 0.4);
  assert.deepEqual(saved.thinkingConfig, { mode: 'enabled', reasoningEffort: 'high' });

  const reloaded = new ProviderConfigStore(extensionContext).getConfig();
  assert.equal(reloaded.requestDefaults.reasoning_effort, 'high');
  assert.equal(reloaded.requestDefaults.temperature, 0.4);
  assert.deepEqual(reloaded.thinkingConfig, { mode: 'enabled', reasoningEffort: 'high' });
});

test('ProviderConfigStore persists explicit disabled thinking across reload', async () => {
  const { store, extensionContext, ProviderConfigStore } = createThinkingStore();
  await store.saveConfig(
    thinkingStoreConfig({
      requestDefaults: { thinking: { type: 'disabled' } },
      thinkingConfig: { mode: 'disabled' },
    }),
    'sk-test',
  );

  const saved = store.getConfig();
  assert.deepEqual(saved.requestDefaults.thinking, { type: 'disabled' });
  assert.deepEqual(saved.thinkingConfig, { mode: 'disabled' });

  const reloaded = new ProviderConfigStore(extensionContext).getConfig();
  assert.deepEqual(reloaded.requestDefaults.thinking, { type: 'disabled' });
  assert.deepEqual(reloaded.thinkingConfig, { mode: 'disabled' });
});

test('ProviderConfigStore prefers fresh request defaults over stale fallback thinking intent', async () => {
  const { store } = createThinkingStore();
  await store.saveConfig(
    thinkingStoreConfig({
      requestDefaults: { reasoning_effort: 'high' },
      thinkingConfig: { mode: 'enabled', reasoningEffort: 'high' },
    }),
    'sk-test',
  );

  // Save again with thinking cleared — the stale stored intent must not resurrect.
  await store.saveConfig(
    thinkingStoreConfig({ requestDefaults: { temperature: 0.4 } }),
    'sk-test',
  );

  const cleared = store.getConfig();
  assert.equal(cleared.requestDefaults.reasoning_effort, undefined);
  assert.equal(cleared.requestDefaults.temperature, 0.4);
  assert.equal(cleared.thinkingConfig, undefined);
});

test('ProviderConfigStore keeps explicit thinking intent on the wire without capability evidence', async () => {
  const { store } = createThinkingStore();
  await store.saveConfig(
    thinkingStoreConfig({
      model: 'gpt-4o',
      modelCapabilities: {
        'gpt-4o': { ...THINKING_MODEL_CAPABILITIES, thinking: false },
      },
      requestDefaults: { reasoning_effort: 'high' },
      thinkingConfig: { mode: 'enabled', reasoningEffort: 'high' },
    }),
    'sk-test',
  );

  // Protocol-default `thinking:false` is absence of evidence, not a verdict:
  // the explicit learner choice reaches the wire, and the sidecar's negotiated
  // replay absorbs a gateway that rejects it.
  const saved = store.getConfig();
  assert.equal(saved.requestDefaults.reasoning_effort, 'high');
  assert.deepEqual(saved.thinkingConfig, { mode: 'enabled', reasoningEffort: 'high' });
});

test('ProviderConfigStore persists flat thinkingConfig across save and reload', async () => {
  const { store, extensionContext, ProviderConfigStore } = createThinkingStore();
  await store.saveConfig(
    thinkingStoreConfig({
      model: 'o3',
      thinkingConfig: { mode: 'enabled', reasoningEffort: 'high' },
    }),
    'sk-test',
  );

  const saved = store.getConfig();
  assert.deepEqual(saved.thinkingConfig, { mode: 'enabled', reasoningEffort: 'high' });
  assert.equal(saved.requestDefaults.reasoning_effort, 'high');

  const reloaded = new ProviderConfigStore(extensionContext).getConfig();
  assert.deepEqual(reloaded.thinkingConfig, { mode: 'enabled', reasoningEffort: 'high' });
  assert.equal(reloaded.requestDefaults.reasoning_effort, 'high');
});

test('ProviderConfigStore keeps an explicit disabled choice disabled when an effort rides along', async () => {
  const { store, extensionContext, ProviderConfigStore } = createThinkingStore();
  // Mirrors the composer "Off" click: the mode flips to disabled while the last
  // effort selection is still on the intent object. The mode must stay
  // disabled through normalize, persist, and reload — never flipping back on.
  await store.saveConfig(
    thinkingStoreConfig({
      requestDefaults: { reasoning_effort: 'high' },
      thinkingConfig: { mode: 'disabled', reasoningEffort: 'high' },
    }),
    'sk-test',
  );

  const saved = store.getConfig();
  assert.deepEqual(saved.thinkingConfig, { mode: 'disabled', reasoningEffort: 'high' });
  assert.deepEqual(saved.requestDefaults.thinking, { type: 'disabled' });
  assert.equal(saved.requestDefaults.reasoning_effort, undefined);

  const reloaded = new ProviderConfigStore(extensionContext).getConfig();
  assert.deepEqual(reloaded.thinkingConfig, { mode: 'disabled', reasoningEffort: 'high' });
  assert.deepEqual(reloaded.requestDefaults.thinking, { type: 'disabled' });
  assert.equal(reloaded.requestDefaults.reasoning_effort, undefined);
});

test('provider save writes the secret before config and rolls it back when the config write fails', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(
    providerConfigStoreModulePath,
    createVscodeMock(workspaceRoot),
  );
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const originalUpdate = globalState.update.bind(globalState);
  let failNextConfigWrite = true;
  globalState.update = async (key, value) => {
    if (failNextConfigWrite && key === 'trainer.provider.config') {
      failNextConfigWrite = false;
      throw new Error('disk full while saving provider config');
    }
    return originalUpdate(key, value);
  };

  const store = new ProviderConfigStore(extensionContext);
  await assert.rejects(
    () => store.saveConfig(thinkingStoreConfig({ apiKeyRef: 'fresh.ref' }), 'sk-transactional-secret'),
    /disk full/,
  );

  // The config never landed, so the secret must not survive as an orphan.
  assert.equal(globalState.get('trainer.provider.config'), undefined);
  assert.equal(extensionContext.secrets._store.get('trainer.provider.apiKey.fresh.ref'), undefined);
});

test('a failed edit restores the active profile and its usable credential together', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(providerConfigStoreModulePath, createVscodeMock(workspaceRoot));
  const globalState = createGlobalState();
  const extensionContext = createExtensionContext(globalState);
  const store = new ProviderConfigStore(extensionContext);
  await store.createProfileFromConfig(thinkingStoreConfig({ apiKeyRef: 'original.ref' }), 'sk-original');
  const before = store.getConfig();
  const update = globalState.update.bind(globalState);
  let fail = true;
  globalState.update = async (key, value) => {
    if (key === 'trainer.provider.config' && fail) { fail = false; throw new Error('config write failed'); }
    return update(key, value);
  };
  await assert.rejects(() => store.saveConfig({ ...before, model: 'changed-model', apiKeyRef: 'replacement.ref' }, 'sk-replacement'), /config write failed/);
  assert.equal(store.getConfig().model, before.model);
  assert.equal(store.getConfig().apiKeyRef, before.apiKeyRef);
  assert.equal(await store.getApiKey(), 'sk-original');
  assert.equal(extensionContext.secrets._store.has('trainer.provider.apiKey.replacement.ref'), false);
});

test('model and endpoint caches retain case-sensitive transport identities', async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(providerConfigStoreModulePath, createVscodeMock(workspaceRoot));
  const store = new ProviderConfigStore(createExtensionContext(createGlobalState()));
  const first = thinkingStoreConfig({ baseUrl: 'https://gateway.test/TeamA/v1', model: 'ModelA', apiKeyRef: 'KeyA' });
  await store.saveModelCache(first, { availableModels: ['ModelA'], resolvedModel: 'ModelA' });
  for (const other of [
    { ...first, baseUrl: 'https://gateway.test/teama/v1' },
    { ...first, model: 'modela' },
    { ...first, apiKeyRef: 'keya' },
  ]) assert.equal(store.getModelCache(other), undefined);
});

for (const replace of [false, true]) test(`a transient keyring read cannot destroy the previous credential, replace=${replace}`, async () => {
  const workspaceRoot = createWorkspaceRoot();
  const { ProviderConfigStore } = loadWithVscodeMock(providerConfigStoreModulePath, createVscodeMock(workspaceRoot));
  const extensionContext = createExtensionContext(createGlobalState());
  const store = new ProviderConfigStore(extensionContext);
  await store.createProfileFromConfig(thinkingStoreConfig(), 'sk-original');
  const before = store.getConfig();
  const read = extensionContext.secrets.get.bind(extensionContext.secrets);
  extensionContext.secrets.get = async key => {
    if (key === `trainer.provider.apiKey.${before.apiKeyRef}`) throw new Error('keyring temporarily unavailable');
    return read(key);
  };
  await assert.rejects(() => store.saveConfig({ ...before, apiKeyRef: replace ? before.apiKeyRef : 'moved-key' },
    replace ? 'sk-replacement' : undefined), /temporarily unavailable/);
  assert.equal(store.getConfig().apiKeyRef, before.apiKeyRef);
  assert.equal(extensionContext.secrets._store.get(`trainer.provider.apiKey.${before.apiKeyRef}`), 'sk-original');
});
