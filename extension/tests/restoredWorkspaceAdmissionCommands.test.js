// Restored behavioral regression test. Original file: extension/tests/workspaceAdmissionCommands.test.js at df0a3e2a^
// (removed in df0a3e2a; restored against the current compiled extension/dist build).
//
// Coverage: Workspace admission commands: root choice, project classification, managed adoption, recovery, root switching.
//
// Restoration: partial - 34 of 35 original test definitions kept, their code and assertions unchanged.
// Omitted original tests:
//   - "admission mutations serialize and report the persisted mode"
//       source-text guard: reads extension/src/commands/workspaceAdmissionCommands.ts and asserts on its
//       text (out of scope by rule).
// Target: extension host (extension/dist) with the vscode mock.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const commandsModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'workspaceAdmissionCommands.js',
);
const workbenchDataModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'workbenchData.js',
);
const workspaceContextModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'workspaceContext.js',
);

function createVscodeMock(...selectedPaths) {
  const selectionQueue = [...selectedPaths];
  return {
    Uri: {
      file(value) {
        return { fsPath: value };
      },
    },
    window: {
      async showOpenDialog() {
        const selectedPath = selectionQueue.shift();
        return selectedPath ? [{ fsPath: selectedPath }] : undefined;
      },
      async showWarningMessage(_message, _options, ...actions) {
        return actions[0];
      },
    },
    workspace: {
      workspaceFolders: [],
    },
  };
}

function createContext(options = {}) {
  const { createDefaultBootstrapData } = require(workbenchDataModulePath);
  // Raw Windows-style identifiers: the host treats them as opaque absolute
  // roots on every platform (never resolved against the test runner's cwd).
  const workspaceFolder = 'C:\\trainer-workspace-tests\\current-project';
  let sidecarStatus = options.sidecarStatus ?? {
    lifecycle: 'ready',
    host: '127.0.0.1',
    port: 34891,
    canStart: true,
  };
  const projectsByPath = options.projectsByPath ?? {};
  const globalStateStore = new Map();
  const bootstrap = createDefaultBootstrapData(
    { trusted: true, workspaceFolder },
    undefined,
    sidecarStatus,
  );
  const patches = [];
  const calls = [];
  const runtimeCalls = [];
  const managedDataCalls = [];
  const workbenchSyncs = [];
  const outputLines = [];
  const admissionModeCalls = [];
  let activeRoot;
  let activeManifest;
  const deletedProjectPaths = new Set();
  let sessionId;
  let serverManaged = false;
  let adoptionJobId;
  let adoptionJobCompleted = false;
  let trainerAdmissionMode;
  let managedDataPath = 'C:\\trainer-workspace-tests\\sidecar-data';
  const trainerWorkspace = {
    getRoot() {
      return activeRoot;
    },
    async selectRoot(rootPath) {
      calls.push({ kind: 'root', rootPath });
      activeRoot = rootPath;
      activeManifest = {
        rootPath,
        canonicalRootPath: rootPath,
        rootId: activeManifest?.rootId,
      };
      return activeManifest;
    },
    async setRootIdentity(rootId, canonicalRootPath) {
      activeManifest = {
        ...(activeManifest ?? {}),
        rootPath: activeRoot,
        canonicalRootPath,
        rootId,
      };
    },
    async migrateWorkspaceRoot(targetRoot, options) {
      calls.push({ kind: 'migrate', targetRoot, options });
      activeRoot = targetRoot;
      activeManifest = { rootPath: targetRoot, canonicalRootPath: targetRoot, rootId: activeManifest?.rootId };
      return {
        sourceRoot: 'C:\\trainer-workspace-tests\\root',
        targetRoot,
        projectCount: 1,
        completedAt: '2026-07-11T00:00:00.000Z',
        managedDataRoot: path.win32.join(targetRoot, '.trainer', 'runtime'),
      };
    },
    async backupWorkspace(backupRoot, options) {
      calls.push({ kind: 'backup', backupRoot, options });
      return {
        backupRoot,
        sourceRoot: activeRoot,
        projectCount: 1,
        createdAt: '2026-07-11T00:00:00.000Z',
        managedDataRoot: path.win32.join(backupRoot, '.trainer', 'runtime'),
      };
    },
    async restoreWorkspaceBackup(backupRoot, targetRoot) {
      calls.push({ kind: 'restore', backupRoot, targetRoot });
      activeRoot = targetRoot;
      activeManifest = { rootPath: targetRoot, canonicalRootPath: targetRoot, rootId: activeManifest?.rootId };
      return {
        sourceRoot: 'C:\\trainer-workspace-tests\\root',
        targetRoot,
        projectCount: 1,
        completedAt: '2026-07-11T00:00:00.000Z',
        managedDataRoot: path.win32.join(targetRoot, '.trainer', 'runtime'),
      };
    },
    async rollbackWorkspaceRoot(rootPath) {
      calls.push({ kind: 'rollback', rootPath });
      if (rootPath) {
        activeRoot = rootPath;
        activeManifest = { rootPath, canonicalRootPath: rootPath, rootId: activeManifest?.rootId };
        return;
      }
      activeRoot = undefined;
      activeManifest = undefined;
    },
    async getProject(projectPath) {
      const resolved = path.resolve(projectPath);
      if (deletedProjectPaths.has(resolved)) {
        return undefined;
      }
      const configured = projectsByPath[resolved];
      return {
        fingerprint: 'project-1',
        projectPath: resolved,
        workspaceRoot: activeRoot,
        adoptionMode: 'managed',
        projectId:
          configured?.projectId ??
          bootstrap.memory.workspace?.trainerWorkspace?.projectId ??
          'project-leftover-a',
        contextId:
          configured?.contextId ??
          bootstrap.memory.workspace?.trainerWorkspace?.contextId ??
          bootstrap.memory.workspace?.workspaceId,
        canonicalProjectPath: configured?.canonicalProjectPath ?? resolved,
        updatedAt: '2026-07-11T00:00:00.000Z',
      };
    },
    async deleteManagedProject(projectPath) {
      const resolved = path.resolve(projectPath);
      calls.push({ kind: 'delete', projectPath: resolved });
      deletedProjectPaths.add(resolved);
      const configured = projectsByPath[resolved];
      return {
        fingerprint: 'project-1',
        projectPath: resolved,
        workspaceRoot: activeRoot,
        adoptionMode: 'managed',
        projectId:
          configured?.projectId ??
          bootstrap.memory.workspace?.trainerWorkspace?.projectId ??
          'project-leftover-a',
        contextId:
          configured?.contextId ??
          bootstrap.memory.workspace?.trainerWorkspace?.contextId ??
          bootstrap.memory.workspace?.workspaceId,
        canonicalProjectPath:
          configured?.canonicalProjectPath ??
          bootstrap.memory.workspace?.trainerWorkspace?.projectPath ??
          resolved,
        updatedAt: '2026-07-11T00:00:00.000Z',
      };
    },
    async setProjectAdmission(projectPath, adoptionMode, managedIdentity) {
      calls.push({ kind: 'project', projectPath, adoptionMode, managedIdentity });
      if (managedIdentity) {
        activeManifest = {
          ...(activeManifest ?? {}),
          rootPath: activeRoot,
          canonicalRootPath: activeRoot,
          rootId: managedIdentity.rootId,
        };
      }
      return {
        fingerprint: 'project-1',
        projectPath,
        workspaceRoot: 'C:\\trainer-workspace-tests\\root',
        adoptionMode,
        rootId: managedIdentity?.rootId,
        projectId: managedIdentity?.projectId,
        contextId: managedIdentity?.contextId,
        canonicalProjectPath: managedIdentity?.canonicalProjectPath ?? projectPath,
        legacyAliases: managedIdentity?.legacyAliases ?? [],
        manifestRevision: 1,
        pathRevision: 0,
        identityStatus: managedIdentity ? 'verified' : 'pending',
        updatedAt: '2026-07-11T00:00:00.000Z',
      };
    },
    async recordManagedProvisioningPending(projectPath, reason) {
      calls.push({ kind: 'pending', projectPath, reason });
    },
    getManagedProvisioningPending() {
      return undefined;
    },
    async readWorkspaceManifest() {
      return activeManifest;
    },
    async toSnapshot(projectPath) {
      const projectCall = [...calls].reverse().find((call) => call.kind === 'project');
      if (!activeRoot) {
        return { rootPath: undefined, workspaceReady: false };
      }
      if (projectPath && deletedProjectPaths.has(path.resolve(projectPath))) {
        return { rootPath: activeRoot, workspaceReady: true };
      }
      return {
        rootPath: activeRoot,
        workspaceReady: true,
        currentProject: projectCall
          ? {
              fingerprint: 'project-1',
              projectPath,
              workspaceRoot: activeRoot,
              adoptionMode: projectCall.adoptionMode,
              projectId: projectCall.managedIdentity?.projectId,
              contextId: projectCall.managedIdentity?.contextId,
              canonicalProjectPath:
                projectCall.managedIdentity?.canonicalProjectPath ?? projectPath,
              updatedAt: '2026-07-11T00:00:00.000Z',
            }
          : undefined,
      };
    },
  };
  const hostState = {
    workspace: { trusted: true, workspaceFolder },
    bootstrap,
  };
  return {
    trustGuard: {
      async ensureTrusted() {
        return true;
      },
    },
    sidecarManager: {
      getStatus() {
        return sidecarStatus;
      },
      async ensureRunning() {
        runtimeCalls.push({ kind: 'ensure-sidecar' });
        return sidecarStatus;
      },
      getManagedDataFolderSnapshot() {
        return {
          configuredPath: managedDataPath,
          effectivePath: managedDataPath,
          defaultPath: path.resolve('C:\\trainer-workspace-tests\\default-sidecar-data'),
          source: 'custom',
          status: 'ready',
        };
      },
      async stop() {
        managedDataCalls.push({ kind: 'stop', path: managedDataPath });
      },
      async restart() {
        managedDataCalls.push({ kind: 'restart', path: managedDataPath });
        return { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true };
      },
      async configureManagedDataFolder(nextPath) {
        managedDataCalls.push({ kind: 'configure', sourcePath: managedDataPath, targetPath: nextPath });
        managedDataPath = nextPath;
        return {
          changed: true,
          previousPath: managedDataPath,
          next: {
            configuredPath: managedDataPath,
            effectivePath: managedDataPath,
            defaultPath: path.resolve('C:\\trainer-workspace-tests\\default-sidecar-data'),
            source: 'custom',
            status: 'ready',
          },
          migration: 'skipped_nonempty_target',
        };
      },
    },
    sidecarClient: {
      setTrainerAdmissionMode(mode) {
        trainerAdmissionMode = mode === 'browse' || mode === 'ignored' ? mode : undefined;
        admissionModeCalls.push(trainerAdmissionMode);
      },
      async postJson(port, requestPath, body) {
        runtimeCalls.push({ kind: 'post', port, requestPath, body, trainerAdmissionMode });
        if (requestPath === '/v1/coach/sessions/action' && body?.op === 'start') {
          return {
            session_id: 'session-admission',
            messages: [],
            memory: {},
            plan: { id: 'plan-1', title: 'Plan', frozen: false, stages: [] },
          };
        }
        if (requestPath === '/v1/workspace/action' && body?.op === 'classify') {
          return (
            (options.classifyResponse ?? {
              folder_role: 'existing_engineering',
              project_type_guess: 'api_service',
              confidence: 0.92,
              why_this_guess: 'The folder contains service and route modules.',
              entry_points: ['server/app/main.py'],
              directory_anchors: ['server/app'],
              core_modules_or_materials: ['server/app/api/routers.py'],
              risk_zones: ['server/app/api/routers.py'],
              training_opportunities: ['Trace a request from route to service.'],
              unknowns: ['Runtime deployment target.'],
              recommended_next_step: 'Start from the API router boundary.',
              classification_method: 'heuristic',
              classified_at: '2026-07-31T00:00:00.000Z',
              root_identity: {
                rootId: 'root-admission',
                rootPath: 'C:\\trainer-workspace-tests\\root',
              },
              project_discovery: { discovery_id: 'discovery-admission' },
            })
          );
        }
        if (requestPath === '/v1/workspace/action' && body?.op === 'discovery_decision') {
          adoptionJobId = 'job-admission';
          adoptionJobCompleted = false;
          return {
            project_discovery: { status: 'adoption_requested' },
            project_adoption_job: {
              job_id: adoptionJobId,
              status: 'queued',
              progress: 0.05,
              progress_message: 'Queued for background adoption indexing.',
            },
          };
        }
        if (requestPath === '/v1/learning/memory/action' && body?.op === 'transfer_exclude') {
          return { ok: true, workspace_ids: body?.workspaceIds ?? [] };
        }
        if (requestPath === '/v1/learning/memory/action' && body?.op === 'transfer_include') {
          return { ok: true, workspace_ids: body?.workspaceIds ?? [] };
        }
        throw new Error(`Unexpected POST ${requestPath}`);
      },
      async getJson(port, requestPath) {
        runtimeCalls.push({ kind: 'get', port, requestPath, trainerAdmissionMode });
        if (requestPath.startsWith('/v1/workspace/state?kind=adoption_job&')) {
          const requestUrl = new URL(requestPath, 'http://127.0.0.1');
          if (!adoptionJobId) {
            const error = new Error('Project adoption job was not found.');
            error.statusCode = 404;
            throw error;
          }
          if (!adoptionJobCompleted) {
            adoptionJobCompleted = true;
            serverManaged = true;
            return {
              project_discovery: { status: 'adopted' },
              project_provisioning: {
                agent_session_id: 'session-provisioned',
                root_id: 'root-admission',
                root_path: requestUrl.searchParams.get('root_path') ?? undefined,
              },
              project_identity: {
                rootId: 'root-admission',
                canonicalRootPath: requestUrl.searchParams.get('root_path') ?? undefined,
                projectId: 'project-admission',
                contextId: 'context-admission',
                canonicalProjectPath: requestUrl.searchParams.get('workspace_id') ?? '',
                legacyAliases: [requestUrl.searchParams.get('workspace_id') ?? ''],
                revisions: { root: 1, project: 1, context: 1 },
                pending: false,
              },
              project_adoption_job: {
                job_id: adoptionJobId,
                status: 'completed',
                progress: 1,
                progress_message: 'Project adoption completed.',
              },
            };
          }
          return {
            project_discovery: { status: 'adopted' },
            project_provisioning: {
              agent_session_id: 'session-provisioned',
              root_id: 'root-admission',
              root_path: requestUrl.searchParams.get('root_path') ?? undefined,
            },
            project_identity: {
              rootId: 'root-admission',
              canonicalRootPath: requestUrl.searchParams.get('root_path') ?? undefined,
              projectId: 'project-admission',
              contextId: 'context-admission',
              canonicalProjectPath: requestUrl.searchParams.get('workspace_id') ?? '',
              legacyAliases: [requestUrl.searchParams.get('workspace_id') ?? ''],
              revisions: { root: 1, project: 1, context: 1 },
              pending: false,
            },
            project_adoption_job: {
              job_id: adoptionJobId,
              status: 'completed',
              progress: 1,
              progress_message: 'Project adoption completed.',
            },
          };
        }
        if (requestPath.startsWith('/v1/workspace/state?kind=project_provisioning&')) {
          if (serverManaged) {
            return { project_provisioning: { agent_session_id: 'session-provisioned' } };
          }
          const error = new Error('No managed project was found.');
          error.statusCode = 404;
          throw error;
        }
        if (requestPath.startsWith('/v1/learning/memory?view=summary')) {
          return {
            messages: [],
            memory: {},
            plan: { id: 'plan-1', title: 'Plan', frozen: false, stages: [] },
          };
        }
        throw new Error(`Unexpected GET ${requestPath}`);
      },
    },
    providerStore: (() => {
      const config = options.providerConfig;
      const results = new Map();
      let activeWorkspaceId;
      const scopeKey = (workspaceId, profileId) => `${workspaceId}|${profileId ?? config?.profileId ?? ''}`;
      return {
        getConfig() {
          return config;
        },
        async getResolvedConfig() {
          return config;
        },
        getLastTestResult(_config, scope) {
          if (!scope?.workspaceId) {
            return undefined;
          }
          return results.get(scopeKey(scope.workspaceId, scope.providerProfileId));
        },
        async saveLastTestResult(_config, result, scope) {
          const stored = {
            ...result,
            workspaceId: scope?.workspaceId ?? result.workspaceId,
            profileId: scope?.providerProfileId ?? config?.profileId,
          };
          results.set(scopeKey(stored.workspaceId, stored.profileId), stored);
          return stored;
        },
        setActiveWorkspaceId(workspaceId) {
          activeWorkspaceId = workspaceId;
        },
        __results: results,
        __activeWorkspaceId() {
          return activeWorkspaceId;
        },
      };
    })(),
    async getApiKey() {
      return undefined;
    },
    workbench: {
      async syncState() {
        workbenchSyncs.push(true);
      },
    },
    outputChannel: {
      appendLine(line) {
        outputLines.push(line);
      },
    },
    trainerWorkspace,
    extensionContext: {
      globalState: {
        get(key) {
          return globalStateStore.get(key);
        },
        async update(key, value) {
          if (value === undefined) {
            globalStateStore.delete(key);
            return;
          }
          globalStateStore.set(key, value);
        },
      },
    },
    getHostState() {
      return hostState;
    },
    getSessionId() {
      return sessionId;
    },
    async setSessionId(nextSessionId) {
      sessionId = nextSessionId;
    },
    async patchWorkbenchData(patch) {
      patches.push(patch);
      hostState.bootstrap = {
        ...hostState.bootstrap,
        ...patch,
      };
    },
    __calls: calls,
    __patches: patches,
    __runtimeCalls: runtimeCalls,
    __admissionModeCalls: admissionModeCalls,
    __getTrainerAdmissionMode() {
      return trainerAdmissionMode;
    },
    __managedDataCalls: managedDataCalls,
    __workbenchSyncs: workbenchSyncs,
    __outputLines: outputLines,
    __globalState: globalStateStore,
    __setSidecarStatus(nextStatus) {
      sidecarStatus = nextStatus;
    },
  };
}

test('choosing a Trainer Workspace Root classifies the current project before an admission decision', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();

  const result = await chooseTrainerWorkspaceRootCommand(context);

  assert.equal(result.ok, true);
  assert.deepEqual(context.__calls, [{ kind: 'root', rootPath: 'C:\\trainer-workspace-tests\\root' }]);
  const admissionPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspace?.trainerWorkspace);
  assert.equal(admissionPatch.memory.workspace.trainerWorkspace.status, 'project-found');
  const classifyCalls = context.__runtimeCalls.filter(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify',
  );
  assert.equal(classifyCalls.length, 1);
  assert.equal(classifyCalls[0].body.folder_path, 'C:\\trainer-workspace-tests\\current-project');
  assert.equal(classifyCalls[0].body.root_path, 'C:\\trainer-workspace-tests\\root');
  const firstLookPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspaceUnderstanding?.firstLookSummary);
  assert.equal(firstLookPatch.memory.workspaceUnderstanding.firstLookSummary.folderRole, 'existing_engineering');
  assert.equal(firstLookPatch.memory.workspaceUnderstanding.firstLookSummary.projectTypeGuess, 'api_service');
  // P2 #24: the subject family rides along; default (absent) stays code.
  assert.equal(firstLookPatch.memory.workspaceUnderstanding.firstLookSummary.subjectFamily, 'code');
  assert.equal(
    firstLookPatch.memory.workspaceUnderstanding.firstLookSummary.recommendedNextStep,
    'Start from the API router boundary.',
  );
  assert.equal(
    context.__runtimeCalls.filter((call) => call.kind === 'post' && call.requestPath === '/v1/coach/sessions/action' && call.body?.op === 'start').length,
    0,
  );
  assert.equal(
    context.__runtimeCalls.filter(
      (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'discovery_decision',
    ).length,
    0,
  );
  assert.deepEqual(context.__managedDataCalls.map((call) => call.kind), [
    'stop',
    'configure',
    'restart',
  ]);
});

test('a literature classification keeps the literature subject family on the first look', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext({
    classifyResponse: {
      folder_role: 'learning_materials',
      project_type_guess: 'documentation',
      subject_family: 'literature',
      confidence: 0.82,
      why_this_guess: 'A named novel corpus with EPUB and annotated essays.',
      entry_points: [],
      directory_anchors: ['novels'],
      core_modules_or_materials: ['novels', 'essays'],
      risk_zones: [],
      training_opportunities: ['Annotate three passages with ¶ anchors.'],
      unknowns: [],
      recommended_next_step: 'Pick the first chapter and start a close reading.',
      classification_method: 'heuristic',
      classified_at: '2026-08-01T00:00:00.000Z',
      root_identity: {
        rootId: 'root-admission',
        rootPath: 'C:\\trainer-workspace-tests\\root',
      },
      project_discovery: { discovery_id: 'discovery-admission' },
    },
  });

  const result = await chooseTrainerWorkspaceRootCommand(context);

  assert.equal(result.ok, true);
  const firstLookPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspaceUnderstanding?.firstLookSummary);
  assert.equal(firstLookPatch.memory.workspaceUnderstanding.firstLookSummary.subjectFamily, 'literature');
  assert.equal(firstLookPatch.memory.workspaceUnderstanding.firstLookSummary.folderRole, 'learning_materials');
});

test('multi-root project picker chooses an explicit Windows folder without replacing the Trainer root', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\selected-project');
  const { chooseWorkspaceProjectCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  await context.trainerWorkspace.selectRoot('C:\\trainer-workspace-tests\\trainer-root');

  const result = await chooseWorkspaceProjectCommand(context);

  assert.equal(result.ok, true);
  const classifyCall = context.__runtimeCalls.find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify',
  );
  assert.equal(classifyCall.body.folder_path, 'C:\\trainer-workspace-tests\\selected-project');
  assert.equal(classifyCall.body.workspace_id, 'C:\\trainer-workspace-tests\\selected-project');
  assert.equal(classifyCall.body.root_path, 'C:\\trainer-workspace-tests\\trainer-root');
  assert.notEqual(classifyCall.body.folder_path, classifyCall.body.root_path);
});

test('project admission keeps the current VS Code folder scoped to the chosen mode', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { browseWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const runtimeCallsAfterSetup = context.__runtimeCalls.length;
  const workbenchSyncsAfterSetup = context.__workbenchSyncs.length;

  const result = await browseWorkspaceProjectCommand(context);

  assert.equal(result.ok, true);
  assert.equal(context.__calls.at(-1).kind, 'project');
  assert.equal(context.__calls.at(-1).adoptionMode, 'browse');
  const admissionPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspace?.trainerWorkspace);
  assert.equal(admissionPatch.memory.workspace.trainerWorkspace.status, 'browse');
  assert.equal(context.__runtimeCalls.length, runtimeCallsAfterSetup + 2);
  assert.ok(
    context.__runtimeCalls.some(
      (call) => call.kind === 'get' && call.requestPath.startsWith('/v1/workspace/state?kind=project_provisioning&'),
    ),
  );
  assert.equal(context.__workbenchSyncs.length, workbenchSyncsAfterSetup);
});

test('managing the current project starts the recovered session after admission', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const sessionStartsBeforeAdmission = context.__runtimeCalls.filter(
    (call) => call.kind === 'post' && call.requestPath === '/v1/coach/sessions/action' && call.body?.op === 'start',
  ).length;
  const workbenchSyncsBeforeAdmission = context.__workbenchSyncs.length;

  const result = await adoptWorkspaceProjectCommand(context);

  assert.equal(result.ok, true);
  assert.equal(context.__calls.at(-1).adoptionMode, 'managed');
  assert.equal(context.__calls.at(-1).managedIdentity.projectId, 'project-admission');
  assert.equal(context.__calls.at(-1).managedIdentity.contextId, 'context-admission');
  assert.equal(
    context.__runtimeCalls.filter((call) => call.kind === 'post' && call.requestPath === '/v1/coach/sessions/action' && call.body?.op === 'start').length,
    sessionStartsBeforeAdmission + 1,
  );
  assert.ok(
    context.__runtimeCalls.some((call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify'),
  );
  assert.ok(
    context.__runtimeCalls.some(
      (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'discovery_decision',
    ),
  );
  const classifyCall = [...context.__runtimeCalls].reverse().find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify',
  );
  const decisionCall = context.__runtimeCalls.find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'discovery_decision',
  );
  assert.equal(classifyCall.body.root_path, 'C:\\trainer-workspace-tests\\root');
  assert.equal(decisionCall.body.root_path, 'C:\\trainer-workspace-tests\\root');
  assert.notEqual(classifyCall.body.folder_path, classifyCall.body.root_path);
  assert.equal(
    context.__runtimeCalls.filter((call) => call.kind === 'post' && call.requestPath === '/v1/learning/plan/action' && call.body?.op === 'generate')
      .length,
    0,
  );
  assert.equal(context.__workbenchSyncs.length, workbenchSyncsBeforeAdmission + 1);
});

test('a passed connection test follows the project through managed admission', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const { getRuntimeWorkspaceContext } = require(workspaceContextModulePath);
  const providerConfig = {
    name: 'relay',
    baseUrl: 'https://relay.test/v1',
    model: 'relay-model',
    protocol: 'openai_chat_completions_compatible',
    profileId: 'profile-a',
  };
  const context = createContext({ providerConfig });
  await chooseTrainerWorkspaceRootCommand(context);
  const before = getRuntimeWorkspaceContext(context).workspaceId;
  await context.providerStore.saveLastTestResult(
    providerConfig,
    {
      ok: true,
      status: 'connected',
      detail: 'ready before admission',
      checkedAt: '2026-11-01T00:00:00.000Z',
      providerName: 'relay',
      baseUrl: 'https://relay.test/v1',
      model: 'relay-model',
      profileId: 'profile-a',
    },
    { workspaceId: before, providerProfileId: 'profile-a' },
  );

  const result = await adoptWorkspaceProjectCommand(context);
  assert.equal(result.ok, true);

  const after = getRuntimeWorkspaceContext(context).workspaceId;
  assert.equal(after, 'context-admission');
  assert.equal(
    context.providerStore.getLastTestResult(providerConfig, {
      workspaceId: after,
      providerProfileId: 'profile-a',
    })?.detail,
    'ready before admission',
  );
  assert.equal(
    context.providerStore.getLastTestResult(providerConfig, {
      workspaceId: 'unrelated-workspace',
      providerProfileId: 'profile-a',
    }),
    undefined,
  );
  assert.equal(context.providerStore.__activeWorkspaceId(), 'context-admission');
  const providerPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.providerConfig?.lastTestResult);
  assert.equal(providerPatch.providerConfig.lastTestResult.workspaceId, 'context-admission');
});

test('managed admission forwards the current response language to both first-look requests', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  context.getHostState().bootstrap.memory.workspace = {
    ...(context.getHostState().bootstrap.memory.workspace ?? {}),
    responseLanguage: 'en-US',
  };
  await chooseTrainerWorkspaceRootCommand(context);

  const result = await adoptWorkspaceProjectCommand(context, { responseLanguage: 'ja-JP' });

  assert.equal(result.ok, true);
  const sessionStartCall = context.__runtimeCalls.find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/coach/sessions/action' && call.body?.op === 'start',
  );
  const classifyCall = [...context.__runtimeCalls].reverse().find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify',
  );
  assert.equal(sessionStartCall.body.response_language, 'ja-JP');
  assert.equal(sessionStartCall.body.workspace_trusted, true);
  assert.equal(sessionStartCall.body.remote_name, '');
  assert.equal(classifyCall.body.response_language, 'ja-JP');
});

test('managed admission ignores an invalid requested language and uses the saved language', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  context.getHostState().bootstrap.memory.workspace = {
    ...(context.getHostState().bootstrap.memory.workspace ?? {}),
    responseLanguage: 'pt-BR',
  };
  await chooseTrainerWorkspaceRootCommand(context);

  const result = await adoptWorkspaceProjectCommand(context, { responseLanguage: 'unsupported-language' });

  assert.equal(result.ok, true);
  const sessionStartCall = context.__runtimeCalls.find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/coach/sessions/action' && call.body?.op === 'start',
  );
  const classifyCall = context.__runtimeCalls.find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify',
  );
  assert.equal(sessionStartCall.body.response_language, 'pt-BR');
  assert.equal(classifyCall.body.response_language, 'pt-BR');
});

test('explicit adoption briefly unlocks only its required setup requests from browse or ignored mode', async () => {
  for (const readOnlyMode of ['browse', 'ignored']) {
    const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
    const {
      adoptWorkspaceProjectCommand,
      browseWorkspaceProjectCommand,
      chooseTrainerWorkspaceRootCommand,
      ignoreWorkspaceProjectCommand,
    } = loadWithVscodeMock(commandsModulePath, vscodeMock);
    const context = createContext();
    await chooseTrainerWorkspaceRootCommand(context);
    await (readOnlyMode === 'browse'
      ? browseWorkspaceProjectCommand(context)
      : ignoreWorkspaceProjectCommand(context));
    assert.equal(context.__getTrainerAdmissionMode(), readOnlyMode);

    const requestStart = context.__runtimeCalls.length;
    const modeTransitionStart = context.__admissionModeCalls.length;
    const result = await adoptWorkspaceProjectCommand(context);

    assert.equal(result.ok, true);
    const adoptionRequests = context.__runtimeCalls
      .slice(requestStart)
      .filter((call) => call.kind === 'post');
    const setupPaths = new Set([
      '/v1/workspace/action:classify', '/v1/coach/sessions/action:start', '/v1/workspace/action:discovery_decision',
      '/v1/learning/memory/action:transfer_include',
    ]);
    assert.ok(adoptionRequests.every((call) =>
      call.trainerAdmissionMode === undefined && setupPaths.has(`${call.requestPath}:${call.body?.op}`)));
    assert.equal(adoptionRequests.filter((call) => call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify').length, 2);
    assert.equal(
      adoptionRequests.some((call) => call.requestPath === '/v1/learning/memory/action' && call.body?.op === 'transfer_include'),
      true,
    );
    const transitions = context.__admissionModeCalls.slice(modeTransitionStart, -1);
    assert.ok(transitions.length >= 10);
    for (let index = 0; index < transitions.length; index += 1) {
      if (transitions[index] === undefined) {
        assert.equal(transitions[index + 1], readOnlyMode);
      } else {
        assert.equal(transitions[index], readOnlyMode);
      }
    }
    assert.equal(context.__getTrainerAdmissionMode(), undefined);
    assert.equal(context.__calls.at(-1).adoptionMode, 'managed');
  }
});

test('new root adoption creates its project and session in the newly scoped backend', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } =
    loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const requestStart = context.__runtimeCalls.length;
  let rootRegistered = false;
  const setRootIdentity = context.trainerWorkspace.setRootIdentity;
  context.trainerWorkspace.setRootIdentity = async (...args) => {
    await setRootIdentity(...args);
    rootRegistered = true;
  };
  const ensureRunning = context.sidecarManager.ensureRunning;
  const getStatus = context.sidecarManager.getStatus;
  context.sidecarManager.ensureRunning = async () => ({
    ...await ensureRunning(), port: rootRegistered ? 34892 : 34891,
  });
  context.sidecarManager.getStatus = () => ({
    ...getStatus(), port: rootRegistered ? 34892 : 34891,
  });

  assert.equal((await adoptWorkspaceProjectCommand(context)).ok, true);
  const requests = context.__runtimeCalls.slice(requestStart);
  const classifications = requests.filter((call) => call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify');
  assert.equal(classifications[0].port, 34891);
  assert.equal(classifications.at(-1).port, 34892);
  for (const [requestPath, op] of [['/v1/coach/sessions/action', 'start'], ['/v1/workspace/action', 'discovery_decision']]) {
    assert.equal(requests.find((call) => call.requestPath === requestPath && call.body?.op === op).port, 34892);
  }
  assert.equal(requests.find((call) => call.requestPath?.startsWith('/v1/workspace/state?kind=adoption_job&')).port, 34892);
});

test('a failed explicit adoption restores the original read-only admission', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand, ignoreWorkspaceProjectCommand } =
    loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  await ignoreWorkspaceProjectCommand(context);
  const originalPostJson = context.sidecarClient.postJson;
  context.sidecarClient.postJson = async (port, requestPath, body) => {
    if (requestPath === '/v1/workspace/action' && body?.op === 'classify') {
      context.__runtimeCalls.push({ kind: 'post', port, requestPath, body, trainerAdmissionMode: undefined });
      throw new Error('classification failed');
    }
    return originalPostJson(port, requestPath, body);
  };

  const transitionStart = context.__admissionModeCalls.length;
  const result = await adoptWorkspaceProjectCommand(context);

  assert.equal(result.ok, false);
  assert.equal(context.__getTrainerAdmissionMode(), 'ignored');
  assert.deepEqual(context.__admissionModeCalls.slice(transitionStart), [
    undefined,
    'ignored',
  ]);
});

test('managed admission returns a safe localized conflict classification', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const originalPostJson = context.sidecarClient.postJson;
  context.sidecarClient.postJson = async (port, requestPath, body) => {
    if (requestPath === '/v1/workspace/action' && body?.op === 'classify') {
      context.__runtimeCalls.push({ kind: 'post', port, requestPath, body });
      const error = new Error('Sidecar request failed (409). C:\\Users\\secret\\sk-live-key');
      error.statusCode = 409;
      error.metadata = {
        code: 'root_id_mismatch',
        category: 'workspace_root',
        pathState: 'unknown',
      };
      throw error;
    }
    return originalPostJson(port, requestPath, body);
  };

  const result = await adoptWorkspaceProjectCommand(context, { responseLanguage: 'zh-CN' });

  assert.equal(result.ok, false);
  assert.deepEqual(result.data, {
    errorCode: 'root_id_mismatch',
    category: 'workspace_root',
    pathState: 'unknown',
  });
  assert.match(result.message, /root_id_mismatch/);
  assert.match(result.message, /重新选择|匹配/);
  assert.doesNotMatch(result.message, /secret|sk-live-key|C:\\\\Users/);
  assert.match(context.__outputLines.at(-1), /code=root_id_mismatch category=workspace_root path_state=unknown/);
  assert.doesNotMatch(context.__outputLines.at(-1), /secret|sk-live-key|C:\\\\Users/);
});

test('managed admission rejects a backend root that no longer matches the selected workspace', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const originalGetJson = context.sidecarClient.getJson;
  context.sidecarClient.getJson = async (port, requestPath) => {
    const response = await originalGetJson(port, requestPath);
    if (!requestPath.startsWith('/v1/workspace/state?kind=adoption_job&')) {
      return response;
    }
    return {
      ...response,
      project_provisioning: {
        ...response.project_provisioning,
        root_path: 'C:\\trainer-workspace-tests\\other-root',
      },
      project_identity: {
        ...response.project_identity,
        canonicalRootPath: 'C:\\trainer-workspace-tests\\other-root',
      },
    };
  };

  const result = await adoptWorkspaceProjectCommand(context);

  assert.equal(result.ok, false);
  assert.equal(context.__calls.some((call) => call.kind === 'project'), false);
  assert.equal(context.__calls.some((call) => call.kind === 'pending'), true);
});

test('managing a project reports retry_required without writing a managed admission', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const originalPostJson = context.sidecarClient.postJson;
  const originalGetJson = context.sidecarClient.getJson;
  context.sidecarClient.postJson = async (port, requestPath, body) => {
    if (requestPath === '/v1/workspace/action' && body?.op === 'discovery_decision') {
      context.__runtimeCalls.push({ kind: 'post', port, requestPath, body });
      return {
        project_discovery: { status: 'adoption_requested' },
        project_adoption_job: {
          job_id: 'job-admission',
          status: 'queued',
          progress: 0.05,
          progress_message: 'Queued for background adoption indexing.',
        },
      };
    }
    return originalPostJson(port, requestPath, body);
  };
  context.sidecarClient.getJson = async (port, requestPath) => {
    if (requestPath.startsWith('/v1/workspace/state?kind=adoption_job&')) {
      context.__runtimeCalls.push({ kind: 'get', port, requestPath });
      return {
        project_adoption_job: {
          job_id: 'job-admission',
          status: 'retry_required',
          progress: 1,
          progress_message: 'Trainer adoption indexing needs retry.',
          retry_reason: 'inventory budget exhausted',
        },
      };
    }
    return originalGetJson(port, requestPath);
  };

  const result = await adoptWorkspaceProjectCommand(context);

  assert.equal(result.ok, false);
  assert.equal(context.__calls.some((call) => call.kind === 'project'), false);
  assert.equal(context.__calls.some((call) => call.kind === 'pending'), true);
  assert.match(result.message, /retry/i);
});

test('managing a project rejects completed adoption when discovery is not adopted', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const originalPostJson = context.sidecarClient.postJson;
  const originalGetJson = context.sidecarClient.getJson;
  const completedNonAdoptedResponse = {
    project_discovery: { status: 'adoption_requested' },
    project_adoption_job: {
      job_id: 'job-admission',
      status: 'completed',
      progress: 1,
      progress_message: 'Project adoption completed.',
    },
    project_provisioning: {
      agent_session_id: 'session-provisioned',
      root_id: 'root-admission',
      root_path: 'C:\\trainer-workspace-tests\\root',
    },
    project_identity: {
      rootId: 'root-admission',
      canonicalRootPath: 'C:\\trainer-workspace-tests\\root',
      projectId: 'project-admission',
      contextId: 'context-admission',
      canonicalProjectPath: path.resolve('C:\\trainer-workspace-tests\\current-project'),
      legacyAliases: [path.resolve('C:\\trainer-workspace-tests\\current-project')],
      revisions: { root: 1, project: 1, context: 1 },
      pending: false,
    },
  };
  context.sidecarClient.postJson = async (port, requestPath, body) => {
    if (requestPath === '/v1/workspace/action' && body?.op === 'discovery_decision') {
      context.__runtimeCalls.push({ kind: 'post', port, requestPath, body });
      return completedNonAdoptedResponse;
    }
    return originalPostJson(port, requestPath, body);
  };
  context.sidecarClient.getJson = async (port, requestPath) => {
    if (requestPath.startsWith('/v1/workspace/state?kind=adoption_job&')) {
      context.__runtimeCalls.push({ kind: 'get', port, requestPath });
      return completedNonAdoptedResponse;
    }
    return originalGetJson(port, requestPath);
  };

  const result = await adoptWorkspaceProjectCommand(context);

  assert.equal(result.ok, false);
  assert.equal(context.__calls.some((call) => call.kind === 'project'), false);
  assert.equal(context.__calls.some((call) => call.kind === 'pending'), true);
  assert.match(result.message, /required project state|did not start/i);
});

test('managed admission polls until the adoption job completes', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const originalGetJson = context.sidecarClient.getJson;
  let pollCount = 0;
  context.sidecarClient.getJson = async (port, requestPath) => {
    if (requestPath.startsWith('/v1/workspace/state?kind=adoption_job&')) {
      pollCount += 1;
      context.__runtimeCalls.push({ kind: 'get', port, requestPath });
      if (pollCount === 1) {
        return {
          project_adoption_job: {
            job_id: 'job-admission',
            status: 'running',
            progress: 0.5,
            progress_message: 'Still scanning.',
          },
        };
      }
      return {
        project_discovery: { status: 'adopted' },
        project_provisioning: {
          agent_session_id: 'session-provisioned',
          root_id: 'root-admission',
          root_path: 'C:\\trainer-workspace-tests\\root',
        },
        project_identity: {
          rootId: 'root-admission',
          canonicalRootPath: 'C:\\trainer-workspace-tests\\root',
          projectId: 'project-admission',
          contextId: 'context-admission',
          canonicalProjectPath: path.resolve('C:\\trainer-workspace-tests\\current-project'),
          legacyAliases: [path.resolve('C:\\trainer-workspace-tests\\current-project')],
          revisions: { root: 1, project: 1, context: 1 },
          pending: false,
        },
        project_adoption_job: {
          job_id: 'job-admission',
          status: 'completed',
          progress: 1,
          progress_message: 'Project adoption completed.',
        },
      };
    }
    return originalGetJson(port, requestPath);
  };

  const result = await adoptWorkspaceProjectCommand(context);

  assert.equal(result.ok, true);
  assert.equal(pollCount, 2);
  assert.equal(
    context.__runtimeCalls.filter((call) => call.kind === 'get' && call.requestPath.startsWith('/v1/workspace/state?kind=adoption_job&')).length,
    2,
  );
  assert.equal(context.__calls.at(-1).adoptionMode, 'managed');
});

test('managed admission times out when the adoption job never completes', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const originalGetJson = context.sidecarClient.getJson;
  context.sidecarClient.getJson = async (port, requestPath) => {
    if (requestPath.startsWith('/v1/workspace/state?kind=adoption_job&')) {
      context.__runtimeCalls.push({ kind: 'get', port, requestPath });
      return {
        project_adoption_job: {
          job_id: 'job-admission',
          status: 'running',
          progress: 0.5,
          progress_message: 'Still scanning.',
        },
      };
    }
    return originalGetJson(port, requestPath);
  };

  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const originalDateNow = Date.now;
  let fakeNow = originalDateNow();
  globalThis.setTimeout = (callback, ms, ...args) => {
    fakeNow += Number(ms);
    callback(...args);
    return 0;
  };
  globalThis.clearTimeout = () => undefined;
  Date.now = () => fakeNow;

  try {
    const result = await adoptWorkspaceProjectCommand(context);
    assert.equal(result.ok, false);
    assert.match(result.message, /timed out/i);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
    Date.now = originalDateNow;
  }
});

test('managed admission retries after a server identity failure without a false local managed state', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const originalGetJson = context.sidecarClient.getJson;
  let rejectFirstIdentity = true;
  context.sidecarClient.getJson = async (port, requestPath) => {
    if (requestPath.startsWith('/v1/workspace/state?kind=adoption_job&') && rejectFirstIdentity) {
      rejectFirstIdentity = false;
      context.__runtimeCalls.push({ kind: 'get', port, requestPath });
      return {
        project_discovery: { status: 'adopted' },
        project_provisioning: {
          agent_session_id: 'session-provisioned',
          root_id: 'root-admission',
          root_path: 'C:\\trainer-workspace-tests\\root',
        },
        project_adoption_job: {
          job_id: 'job-admission',
          status: 'completed',
          progress: 1,
          progress_message: 'Project adoption completed.',
        },
      };
    }
    return originalGetJson(port, requestPath);
  };

  const failed = await adoptWorkspaceProjectCommand(context);
  const recovered = await adoptWorkspaceProjectCommand(context);

  assert.equal(failed.ok, false);
  assert.equal(recovered.ok, true);
  assert.equal(context.__calls.filter((call) => call.kind === 'project').length, 1);
  assert.equal(context.__calls.filter((call) => call.kind === 'pending').length, 1);
  assert.equal(context.__calls.at(-1).managedIdentity.contextId, 'context-admission');
});

test('ignoring the current project keeps setup recoverable without starting a session', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { chooseTrainerWorkspaceRootCommand, ignoreWorkspaceProjectCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const runtimeCallsAfterSetup = context.__runtimeCalls.length;

  const result = await ignoreWorkspaceProjectCommand(context);

  assert.equal(result.ok, true);
  const admissionPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspace?.trainerWorkspace);
  assert.equal(admissionPatch.memory.workspace.trainerWorkspace.status, 'ignored');
  assert.equal(context.__runtimeCalls.length, runtimeCallsAfterSetup + 2);
});

test('managed projects cannot be downgraded to browse or ignored locally', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const {
    adoptWorkspaceProjectCommand,
    browseWorkspaceProjectCommand,
    chooseTrainerWorkspaceRootCommand,
    ignoreWorkspaceProjectCommand,
  } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  assert.equal((await adoptWorkspaceProjectCommand(context)).ok, true);
  const admissionsBeforeDowngrade = context.__calls.filter((call) => call.kind === 'project').length;

  const browse = await browseWorkspaceProjectCommand(context);
  const ignored = await ignoreWorkspaceProjectCommand(context);

  assert.equal(browse.ok, false);
  assert.equal(ignored.ok, false);
  assert.match(browse.message, /already managed/i);
  assert.match(ignored.message, /already managed/i);
  assert.equal(
    context.__calls.filter((call) => call.kind === 'project').length,
    admissionsBeforeDowngrade,
  );
  const admissionPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspace?.trainerWorkspace);
  assert.equal(admissionPatch.memory.workspace.trainerWorkspace.status, 'managed');
});

test('a failed provisioning lookup does not downgrade a local project admission', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { browseWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  context.sidecarClient.getJson = async (port, requestPath) => {
    context.__runtimeCalls.push({ kind: 'get', port, requestPath });
    throw new Error('sidecar unavailable');
  };

  const result = await browseWorkspaceProjectCommand(context);

  assert.equal(result.ok, false);
  assert.match(result.message, /could not verify/i);
  assert.equal(context.__calls.some((call) => call.kind === 'project'), false);
});

test('workspace recovery commands keep backups non-disruptive and refresh after migration or restore', async () => {
  const vscodeMock = createVscodeMock(
    'C:\\trainer-workspace-tests\\migrated',
    'C:\\trainer-workspace-tests\\backup',
    'C:\\trainer-workspace-tests\\backup',
    'C:\\trainer-workspace-tests\\restored',
  );
  const {
    backupTrainerWorkspaceCommand,
    migrateTrainerWorkspaceRootCommand,
    restoreTrainerWorkspaceBackupCommand,
  } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();

  const migration = await migrateTrainerWorkspaceRootCommand(context);
  const backup = await backupTrainerWorkspaceCommand(context);
  const restoration = await restoreTrainerWorkspaceBackupCommand(context);

  assert.equal(migration.ok, true);
  assert.equal(backup.ok, true);
  assert.equal(restoration.ok, true);
  assert.deepEqual(context.__calls, [
    {
      kind: 'migrate',
      targetRoot: 'C:\\trainer-workspace-tests\\migrated',
      options: { managedDataRoot: 'C:\\trainer-workspace-tests\\sidecar-data' },
    },
    {
      kind: 'backup',
      backupRoot: 'C:\\trainer-workspace-tests\\backup',
      options: { managedDataRoot: 'C:\\trainer-workspace-tests\\migrated\\.trainer\\runtime' },
    },
    {
      kind: 'restore',
      backupRoot: 'C:\\trainer-workspace-tests\\backup',
      targetRoot: 'C:\\trainer-workspace-tests\\restored',
    },
  ]);
  const admissionPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspace?.trainerWorkspace);
  assert.equal(admissionPatch.memory.workspace.trainerWorkspace.status, 'project-found');
  assert.deepEqual(context.__managedDataCalls.map((call) => call.kind), [
    'stop',
    'configure',
    'restart',
    'stop',
    'restart',
    'stop',
    'configure',
    'restart',
  ]);
});

test('switching roots restores each remembered dataset and never copies the previous root', async () => {
  const firstRoot = 'C:\\trainer-workspace-tests\\first-root';
  const secondRoot = 'C:\\trainer-workspace-tests\\second-root';
  const vscodeMock = createVscodeMock(firstRoot, secondRoot, firstRoot);
  const { chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  const configurationOptions = [];
  const configure = context.sidecarManager.configureManagedDataFolder;
  context.sidecarManager.configureManagedDataFolder = async (...args) => {
    configurationOptions.push(args[2]);
    return configure(...args);
  };
  assert.equal((await chooseTrainerWorkspaceRootCommand(context)).ok, true);
  const firstData = context.sidecarManager.getManagedDataFolderSnapshot().effectivePath;
  assert.equal((await chooseTrainerWorkspaceRootCommand(context)).ok, true);
  const secondData = context.sidecarManager.getManagedDataFolderSnapshot().effectivePath;
  assert.notEqual(firstData, secondData);
  assert.equal((await chooseTrainerWorkspaceRootCommand(context)).ok, true);
  assert.equal(context.sidecarManager.getManagedDataFolderSnapshot().effectivePath, firstData);
  assert.deepEqual(configurationOptions, Array.from({ length: 3 }, () => ({
    allowExistingTarget: true, copyExistingData: false,
  })));
});

test('restore does not leftover-fill workspace A identity onto a different workspace', async () => {
  const vscodeMock = createVscodeMock(
    'C:\\trainer-workspace-tests\\backup',
    'C:\\trainer-workspace-tests\\restored',
  );
  const { restoreTrainerWorkspaceBackupCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  const bootstrap = context.getHostState().bootstrap;
  bootstrap.memory.workspace = {
    ...bootstrap.memory.workspace,
    workspaceId: 'workspace-a',
    projectContext: 'Keep the leftover A project context',
    trainerWorkspace: {
      status: 'managed',
      rootPath: 'F:\\workspace-a',
      projectId: 'project-leftover-a',
      projectName: 'Keep the leftover A project',
      projectPath: 'F:\\workspace-a',
      identityStatus: 'verified',
      contextId: 'workspace-a',
    },
  };
  bootstrap.plan = {
    id: 'plan-formal-old',
    title: 'Keep the current stage',
    frozen: false,
    cadence: 'weekly',
    summary: 'Leftover formal summary of the old stage path',
    currentStep: 'Keep one auth check',
    stages: [],
  };
  bootstrap.task = {
    id: 'task-formal-old',
    title: 'Ship one auth check',
    description: 'Keep the leftover A task',
    constraints: [],
    acceptanceCriteria: [],
    nextActionLabel: 'Evaluate the leftover A file',
  };
  bootstrap.workspaceTrainingState = {
    workspaceId: 'workspace-a',
    selectedCardId: 'card-leftover-a',
    selectedCardTitle: 'Review the refresh path',
  };

  const restoration = await restoreTrainerWorkspaceBackupCommand(context);
  const next = context.getHostState().bootstrap;

  assert.equal(restoration.ok, true);
  assert.notEqual(next.plan.title, 'Keep the current stage');
  assert.notEqual(next.plan.id, 'plan-formal-old');
  assert.notEqual(next.task.title, 'Ship one auth check');
  assert.notEqual(next.task.id, 'task-formal-old');
  assert.notEqual(next.workspaceTrainingState?.selectedCardId, 'card-leftover-a');
  assert.notEqual(next.memory.workspace.projectContext, 'Keep the leftover A project context');
  assert.notEqual(next.memory.workspace.trainerWorkspace?.projectId, 'project-leftover-a');
  assert.notEqual(next.memory.workspace.trainerWorkspace?.contextId, 'workspace-a');
});

function seedLeftoverAIdentity(bootstrap, workspaceId) {
  bootstrap.memory.workspace = {
    ...bootstrap.memory.workspace,
    workspaceId,
    projectContext: 'Keep the leftover A project context',
    trainerWorkspace: {
      status: 'managed',
      rootPath: 'F:\\workspace-a',
      projectId: 'project-leftover-a',
      projectName: 'Keep the leftover A project',
      projectPath: 'F:\\workspace-a',
      identityStatus: 'verified',
      contextId: workspaceId,
    },
  };
  bootstrap.plan = {
    id: 'plan-formal-old',
    title: 'Keep the current stage',
    frozen: false,
    cadence: 'weekly',
    summary: 'Leftover formal summary of the old stage path',
    currentStep: 'Keep one auth check',
    stages: [],
  };
  bootstrap.task = {
    id: 'task-formal-old',
    title: 'Ship one auth check',
    description: 'Keep the leftover A task',
    constraints: [],
    acceptanceCriteria: [],
    nextActionLabel: 'Evaluate the leftover A file',
  };
  bootstrap.workspaceTrainingState = {
    workspaceId,
    selectedCardId: 'card-leftover-a',
    selectedCardTitle: 'Review the refresh path',
    latestTransferState: {
      concept: 'Keep the leftover A transfer skill',
      state: 'awaiting_second_scene',
      sceneCount: 1,
      workspaceIds: [workspaceId],
      sceneKeys: ['default'],
      why: 'Keep the leftover A transfer why',
      next: 'Keep the leftover A transfer next',
    },
  };
  bootstrap.memory.workspace.latestTransferState = bootstrap.workspaceTrainingState.latestTransferState;
}

test('ignore leaves Trainer without leftover A identity or an invented plan', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { chooseTrainerWorkspaceRootCommand, ignoreWorkspaceProjectCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const leftoverWorkspaceId = path.resolve('C:\\trainer-workspace-tests\\current-project');
  seedLeftoverAIdentity(context.getHostState().bootstrap, leftoverWorkspaceId);

  const result = await ignoreWorkspaceProjectCommand(context);
  const next = context.getHostState().bootstrap;

  assert.equal(result.ok, true);
  assert.equal(next.memory.workspace.trainerWorkspace?.status, 'ignored');
  assert.equal(next.plan.title, '');
  assert.equal(next.plan.id, '');
  assert.notEqual(next.plan.title, 'Keep the current stage');
  assert.equal(next.task.title, '');
  assert.notEqual(next.task.title, 'Ship one auth check');
  assert.equal(next.workspaceTrainingState?.selectedCardId, undefined);
  assert.notEqual(next.workspaceTrainingState?.selectedCardId, 'card-leftover-a');
  assert.notEqual(next.memory.workspace.projectContext, 'Keep the leftover A project context');
  assert.notEqual(next.memory.workspace.trainerWorkspace?.projectId, 'project-leftover-a');
});

test('failed restore rollback does not leftover-fill workspace A identity onto an empty workspace', async () => {
  const vscodeMock = createVscodeMock(
    'C:\\trainer-workspace-tests\\backup',
    'C:\\trainer-workspace-tests\\restored',
  );
  const { restoreTrainerWorkspaceBackupCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  seedLeftoverAIdentity(context.getHostState().bootstrap, 'workspace-a');
  context.trainerWorkspace.restoreWorkspaceBackup = async (backupRoot, targetRoot) => {
    context.__calls.push({ kind: 'restore', backupRoot, targetRoot });
    throw new Error('restore failed');
  };

  await assert.rejects(
    () => restoreTrainerWorkspaceBackupCommand(context),
    /restore failed/,
  );
  const next = context.getHostState().bootstrap;

  assert.equal(context.__calls.some((call) => call.kind === 'rollback'), true);
  assert.equal(next.plan.title, '');
  assert.equal(next.plan.id, '');
  assert.notEqual(next.plan.title, 'Keep the current stage');
  assert.equal(next.task.title, '');
  assert.notEqual(next.task.title, 'Ship one auth check');
  assert.equal(next.workspaceTrainingState?.selectedCardId, undefined);
  assert.notEqual(next.workspaceTrainingState?.selectedCardId, 'card-leftover-a');
  assert.notEqual(next.memory.workspace.projectContext, 'Keep the leftover A project context');
});

test('delete A leaves Trainer without leftover A identity or an invented plan', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { chooseTrainerWorkspaceRootCommand, deleteWorkspaceProjectCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const leftoverWorkspaceId = path.resolve('C:\\trainer-workspace-tests\\current-project');
  seedLeftoverAIdentity(context.getHostState().bootstrap, leftoverWorkspaceId);

  const result = await deleteWorkspaceProjectCommand(context);
  const next = context.getHostState().bootstrap;

  assert.equal(result.ok, true);
  assert.equal(context.__calls.some((call) => call.kind === 'delete'), true);
  assert.notEqual(next.memory.workspace.trainerWorkspace?.status, 'ignored');
  assert.notEqual(next.memory.workspace.trainerWorkspace?.status, 'managed');
  assert.equal(next.plan.title, '');
  assert.equal(next.plan.id, '');
  assert.notEqual(next.plan.id, 'plan-pending');
  assert.notEqual(next.plan.title, '计划尚未开始');
  assert.notEqual(next.plan.title, 'Keep the current stage');
  assert.equal(next.task.title, '');
  assert.notEqual(next.task.title, 'Ship one auth check');
  assert.equal(next.workspaceTrainingState?.selectedCardId, undefined);
  assert.notEqual(next.workspaceTrainingState?.selectedCardId, 'card-leftover-a');
  assert.notEqual(next.memory.workspace.projectContext, 'Keep the leftover A project context');
  assert.notEqual(next.memory.workspace.trainerWorkspace?.projectId, 'project-leftover-a');
  assert.notEqual(next.memory.workspace.trainerWorkspace?.contextId, leftoverWorkspaceId);
  assert.equal(next.workspaceTrainingState?.latestTransferState, undefined);
  assert.equal(next.memory.workspace.latestTransferState, undefined);
  assert.notEqual(next.workspaceTrainingState?.latestTransferState?.state, 'transferable');
  assert.notEqual(next.workspaceTrainingState?.latestTransferState?.concept, 'Keep the leftover A transfer skill');
  assert.equal(
    context.__runtimeCalls.some(
      (call) => call.kind === 'post' && call.requestPath === '/v1/learning/memory/action' && call.body?.op === 'transfer_exclude',
    ),
    true,
  );
});

test('delete A does not leftover-fill workspace A identity onto workspace B', async () => {
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { chooseTrainerWorkspaceRootCommand, deleteWorkspaceProjectCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const { failClosedWorkbenchAfterWorkspaceTransfer } = require(workbenchDataModulePath);
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  seedLeftoverAIdentity(context.getHostState().bootstrap, 'workspace-a');

  const result = await deleteWorkspaceProjectCommand(context);
  assert.equal(result.ok, true);

  const ontoB = failClosedWorkbenchAfterWorkspaceTransfer(
    context.getHostState().bootstrap,
    'workspace-b',
  );

  assert.notEqual(ontoB.plan?.title, 'Keep the current stage');
  assert.notEqual(ontoB.plan?.id, 'plan-formal-old');
  assert.notEqual(ontoB.task?.title, 'Ship one auth check');
  assert.notEqual(ontoB.task?.id, 'task-formal-old');
  assert.notEqual(ontoB.workspaceTrainingState?.selectedCardId, 'card-leftover-a');
  assert.notEqual(ontoB.memory?.workspace?.projectContext, 'Keep the leftover A project context');
  assert.notEqual(ontoB.memory?.workspace?.trainerWorkspace?.projectId, 'project-leftover-a');
  assert.notEqual(ontoB.plan?.id, 'plan-pending');
  assert.notEqual(ontoB.plan?.title, '计划尚未开始');
  assert.equal(ontoB.workspaceTrainingState?.latestTransferState, undefined);
  assert.equal(ontoB.memory?.workspace?.latestTransferState, undefined);
  assert.notEqual(ontoB.workspaceTrainingState?.latestTransferState?.state, 'transferable');
  assert.notEqual(ontoB.workspaceTrainingState?.latestTransferState?.concept, 'Keep the leftover A transfer skill');
  assert.equal(
    context.__runtimeCalls.some(
      (call) => call.kind === 'post' && call.requestPath === '/v1/learning/memory/action' && call.body?.op === 'transfer_exclude',
    ),
    true,
  );
});

test('delete A demotes B transferable and queues exclude when sidecar is not ready', async () => {
  const projectA = path.resolve('C:\\trainer-workspace-tests\\project-a');
  const vscodeMock = createVscodeMock('C:\\trainer-workspace-tests\\root');
  const { deleteWorkspaceProjectCommand, flushPendingTransferPromotionScope } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext({
    sidecarStatus: { lifecycle: 'starting', host: '127.0.0.1', canStart: true },
    projectsByPath: {
      [projectA]: {
        projectId: 'project-a',
        contextId: 'workspace-a',
        canonicalProjectPath: projectA,
      },
    },
  });
  const transferable = {
    concept: 'Keep one auth check',
    state: 'transferable',
    sceneCount: 2,
    workspaceIds: ['workspace-a', 'workspace-b'],
    sceneKeys: ['default', 'workspace:workspace-a'],
    why: '"Keep one auth check" has evidence in more than one scene.',
    next: 'Schedule a review, or apply it in a new challenge.',
  };
  context.getHostState().bootstrap.memory.workspace = {
    ...(context.getHostState().bootstrap.memory.workspace ?? {}),
    workspaceId: 'workspace-b',
    latestTransferState: transferable,
    trainerWorkspace: {
      status: 'managed',
      projectId: 'project-b',
      contextId: 'workspace-b',
      projectPath: path.resolve('C:\\trainer-workspace-tests\\current-project'),
      canonicalProjectPath: path.resolve('C:\\trainer-workspace-tests\\current-project'),
    },
  };
  context.getHostState().bootstrap.workspaceTrainingState = {
    workspaceId: 'workspace-b',
    latestTransferState: transferable,
  };

  const result = await deleteWorkspaceProjectCommand(context, { projectPath: projectA });
  const next = context.getHostState().bootstrap;

  assert.equal(result.ok, true);
  assert.equal(
    context.__runtimeCalls.some(
      (call) => call.kind === 'post' && call.requestPath === '/v1/learning/memory/action' && call.body?.op === 'transfer_exclude',
    ),
    false,
  );
  assert.equal(next.workspaceTrainingState?.latestTransferState?.state, 'awaiting_second_scene');
  assert.equal(next.memory.workspace.latestTransferState?.state, 'awaiting_second_scene');
  assert.notEqual(next.workspaceTrainingState?.latestTransferState?.state, 'transferable');
  assert.notEqual(next.memory.workspace.latestTransferState?.state, 'transferable');
  assert.deepEqual(next.workspaceTrainingState?.latestTransferState?.workspaceIds, ['workspace-b']);
  assert.equal(next.workspaceTrainingState?.latestTransferState?.sceneCount, 1);
  assert.notEqual(next.plan?.title, 'Trainer plan for Understand and advance the leftover project.');
  assert.notEqual(next.task?.title, 'Ship one invented task');
  const pending = context.__globalState.get('trainer.transfer.pendingPromotionScope');
  assert.ok(pending?.excludeWorkspaceIds?.includes('workspace-a'));
  assert.ok(!pending?.excludeWorkspaceIds?.includes('workspace-b'));

  context.__setSidecarStatus({ lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true });
  await flushPendingTransferPromotionScope(context);
  const excludeCall = context.__runtimeCalls.find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/learning/memory/action' && call.body?.op === 'transfer_exclude',
  );
  assert.ok(excludeCall);
  assert.ok(excludeCall.body.workspaceIds.includes('workspace-a'));
  assert.ok(!excludeCall.body.workspaceIds.includes('workspace-b'));
  assert.equal(context.__globalState.get('trainer.transfer.pendingPromotionScope'), undefined);
});

test('multi-root QuickPick chooses an open folder, records preferred project, and binds strictly under the single LibraryRoot', async () => {
  const folderA = 'C:\\trainer-workspace-tests\\repo-a';
  const folderB = 'C:\\trainer-workspace-tests\\repo-b';
  let quickPickItems = [];
  const vscodeMock = {
    Uri: { file: (value) => ({ scheme: 'file', fsPath: value, toString: () => `file://${value}` }) },
    QuickPickItemKind: { Separator: -1, Default: 0 },
    extensions: { getExtension: () => undefined },
    window: {
      async showQuickPick(items) {
        quickPickItems = items;
        return items.find((item) => item.label === 'repo-b');
      },
      async showOpenDialog() {
        throw new Error('showOpenDialog should not be called when QuickPick chose an open folder');
      },
    },
    workspace: {
      workspaceFolders: [
        { name: 'repo-a', uri: { scheme: 'file', fsPath: folderA, toString: () => `file://${folderA}` } },
        { name: 'repo-b', uri: { scheme: 'file', fsPath: folderB, toString: () => `file://${folderB}` } },
      ],
      async findFiles() {
        return [];
      },
    },
  };
  const { chooseWorkspaceProjectCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  let preferredProject;
  context.trustGuard.setPreferredWorkspaceProject = (value) => {
    preferredProject = value;
  };
  await context.trainerWorkspace.selectRoot('C:\\trainer-workspace-tests\\trainer-root');

  const result = await chooseWorkspaceProjectCommand(context);

  assert.equal(result.ok, true, result.message);
  // One list for every kind of project: local folders with a way to browse,
  // the Remote-SSH entry, and study spaces with a way to start one.
  const labels = quickPickItems.map((item) => item.label);
  assert.equal(labels[0], 'Local code projects');
  assert.deepEqual(labels.slice(1, 4), ['repo-a', 'repo-b', 'Browse another folder…']);
  assert.equal(labels[4], 'Remote-SSH projects');
  assert.equal(labels[5], 'Connect to a Remote-SSH host…');
  assert.equal(labels[6], 'Study spaces (no folder)');
  assert.equal(quickPickItems.length, 8);
  assert.equal(quickPickItems.filter((item) => item.action === 'new-study').length, 1);
  assert.equal(quickPickItems.filter((item) => item.kind === -1).length, 3);
  assert.equal(preferredProject, folderB);
  const classifyCall = context.__runtimeCalls.find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify',
  );
  assert.equal(classifyCall.body.folder_path, folderB);
  assert.equal(classifyCall.body.root_path, 'C:\\trainer-workspace-tests\\trainer-root');
  const admissionPatch = [...context.__patches]
    .reverse()
    .find((patch) => patch?.memory?.workspace?.trainerWorkspace);
  assert.equal(admissionPatch.memory.workspace.trainerWorkspace.status, 'managed');
  assert.equal(admissionPatch.memory.workspace.trainerWorkspace.projectPath, folderB);
});

test('chooseTrainerWorkspaceRoot rejects non-local remote URIs so LibraryRoot stays strictly local', async () => {
  const vscodeMock = {
    Uri: { file: (value) => ({ scheme: 'file', fsPath: value, toString: () => `file://${value}` }) },
    window: {
      async showOpenDialog() {
        return [{ scheme: 'vscode-remote', authority: 'ssh-remote+141s', fsPath: '/remote/brain', toString: () => 'vscode-remote://ssh-remote+141s/remote/brain' }];
      },
    },
    workspace: { workspaceFolders: [] },
  };
  const { chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  context.getHostState().bootstrap.memory.workspace = {
    ...(context.getHostState().bootstrap.memory.workspace ?? {}),
    responseLanguage: 'zh-CN',
  };

  const result = await chooseTrainerWorkspaceRootCommand(context);

  assert.equal(result.ok, false);
  assert.match(result.message, /本机/);
  assert.equal(context.trainerWorkspace.getRoot(), undefined);
});

test('adopting LibraryRoot itself fails cleanly without relocating LibraryRoot to a parent directory', async () => {
  const rootPath = 'C:\\trainer-workspace-tests\\single-library-root';
  const vscodeMock = createVscodeMock(rootPath);
  const { adoptWorkspaceProjectCommand, chooseTrainerWorkspaceRootCommand } = loadWithVscodeMock(
    commandsModulePath,
    vscodeMock,
  );
  const context = createContext();
  await chooseTrainerWorkspaceRootCommand(context);
  const rootSelectionsBefore = context.__calls.filter((call) => call.kind === 'root').length;

  const result = await adoptWorkspaceProjectCommand(context, {
    projectPath: rootPath,
    responseLanguage: 'zh-CN',
  });

  assert.equal(result.ok, false);
  assert.match(result.message, /学习文件夹/);
  assert.equal(context.trainerWorkspace.getRoot(), rootPath);
  assert.equal(
    context.__calls.filter((call) => call.kind === 'root').length,
    rootSelectionsBefore,
  );
});

test('chooseWorkspaceProject seamlessly sets up LibraryRoot first when root-missing', async () => {
  const pickedProject = 'C:\\trainer-workspace-tests\\fresh-project';
  const pickedRoot = 'C:\\trainer-workspace-tests\\root';
  const vscodeMock = createVscodeMock(pickedProject, pickedRoot);
  const { chooseWorkspaceProjectCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  assert.equal(context.trainerWorkspace.getRoot(), undefined);

  const result = await chooseWorkspaceProjectCommand(context);

  assert.equal(result.ok, true, result.message);
  assert.equal(context.trainerWorkspace.getRoot(), pickedRoot);
  const classifyCall = [...context.__runtimeCalls].reverse().find(
    (call) => call.kind === 'post' && call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify',
  );
  assert.equal(classifyCall.body.folder_path, pickedProject);
  assert.equal(classifyCall.body.root_path, pickedRoot);
});

test('unresolvable project folder errors localize cleanly without hardcoded English tails', async () => {
  const vscodeMock = createVscodeMock();
  vscodeMock.workspace.workspaceFolders = [
    { uri: { fsPath: 'C:\\trainer-workspace-tests\\a' } },
    { uri: { fsPath: 'C:\\trainer-workspace-tests\\b' } },
  ];
  const { adoptWorkspaceProjectCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();
  context.getHostState().workspace = { trusted: true };

  for (const [lang, expectedPattern] of [
    ['zh-CN', /没有打开任何项目文件夹/],
    ['de-DE', /kein Projektordner/i],
    ['ja-JP', /プロジェクトフォルダが開かれていません|ワークスペースフォルダが開かれていません/],
  ]) {
    const result = await adoptWorkspaceProjectCommand(context, { responseLanguage: lang });
    assert.equal(result.ok, false);
    assert.equal(result.data?.errorCode, 'root_missing');
    assert.match(result.message, expectedPattern);
    assert.doesNotMatch(result.message, /Reopen a single project folder/);
  }
});

test('the project picker hands Remote-SSH to the Remote-SSH extension', async () => {
  const executed = [];
  const base = createVscodeMock();
  const vscodeMock = {
    ...base,
    QuickPickItemKind: { Separator: -1, Default: 0 },
    extensions: { getExtension: () => ({ id: 'ms-vscode-remote.remote-ssh' }) },
    commands: {
      async executeCommand(id) {
        executed.push(id);
      },
    },
    window: {
      ...base.window,
      async showQuickPick(items) {
        return items.find((item) => item.action === 'connect-remote');
      },
    },
  };
  const { chooseWorkspaceProjectCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();

  const result = await chooseWorkspaceProjectCommand(context);

  assert.equal(result.ok, true);
  // The connection belongs to Remote-SSH; Trainer picks the project up in the
  // remote window that follows, and admits nothing here.
  assert.deepEqual(executed, ['remote-ssh.connect']);
  assert.equal(
    context.__runtimeCalls.filter((call) => call.requestPath === '/v1/workspace/action' && call.body?.op === 'classify').length,
    0,
  );
});

test('connecting without the Remote-SSH extension explains and offers the extension page', async () => {
  const opened = [];
  const base = createVscodeMock();
  const vscodeMock = {
    ...base,
    Uri: { file: (value) => ({ fsPath: value }), parse: (value) => ({ toString: () => value }) },
    extensions: { getExtension: () => undefined },
    env: {
      async openExternal(uri) {
        opened.push(uri.toString());
      },
    },
    window: {
      async showInformationMessage(_message, ...actions) {
        return actions[0];
      },
    },
  };
  const { connectRemoteProjectCommand } = loadWithVscodeMock(commandsModulePath, vscodeMock);
  const context = createContext();

  const result = await connectRemoteProjectCommand(context);

  assert.equal(result.ok, false);
  assert.match(result.message, /Remote-SSH/);
  assert.deepEqual(opened, [
    'https://marketplace.visualstudio.com/items?itemName=ms-vscode-remote.remote-ssh',
  ]);
});
