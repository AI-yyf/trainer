'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL, fileURLToPath } = require('node:url');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');
const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const repoRoot = path.resolve(__dirname, '..', '..');
const httpClientModulePath = path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'core', 'httpClient.js');
const sidecarManagerModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'core',
  'sidecarProcessManager.js',
);
const resourceCommandsModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'resourceCommands.js',
);
const trainingCommandsModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'trainingCommands.js',
);
const sessionStreamingModulePath = path.resolve(
  __dirname,
  '..',
  'dist',
  'extension',
  'src',
  'commands',
  'session',
  'streaming.js',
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

function makeUri(value) {
  const parsed = new URL(value);
  const decodedPath = decodeURIComponent(parsed.pathname);
  const fsPath = parsed.protocol === 'file:' ? fileURLToPath(parsed.href) : decodedPath;
  const obj = {
    scheme: parsed.protocol.slice(0, -1),
    authority: decodeURIComponent(parsed.host),
    path: decodedPath,
    fsPath,
    toString: () => parsed.href,
    with: (change = {}) => {
      const nextScheme = change.scheme ?? obj.scheme;
      const nextAuthority = change.authority ?? obj.authority;
      const nextPath = change.path ?? obj.path;
      const normalizedPath = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
      return makeUri(`${nextScheme}://${nextAuthority}${normalizedPath}`);
    },
  };
  return obj;
}

const mockUriApi = {
  parse: makeUri,
  file: (value) => makeUri(pathToFileURL(value).href),
  joinPath: (base, ...segments) => {
    const joined = path.posix.join(base.path, ...segments);
    return makeUri(`${base.scheme}://${base.authority}${joined.startsWith('/') ? joined : `/${joined}`}`);
  },
};

function createTrackedAbortController() {
  const controller = new AbortController();
  const realSignal = controller.signal;
  let activeListeners = 0;
  let addedTotal = 0;
  let removedTotal = 0;
  const tracked = new Map();
  const signal = {
    get aborted() {
      return realSignal.aborted;
    },
    get reason() {
      return realSignal.reason;
    },
    addEventListener(type, listener, options) {
      if (type === 'abort') {
        addedTotal += 1;
        activeListeners += 1;
        const wrapped = (...args) => {
          if (options && typeof options === 'object' && options.once && tracked.has(listener)) {
            tracked.delete(listener);
            activeListeners -= 1;
          }
          return listener(...args);
        };
        tracked.set(listener, wrapped);
        realSignal.addEventListener(type, wrapped, options);
        return;
      }
      realSignal.addEventListener(type, listener, options);
    },
    removeEventListener(type, listener, options) {
      if (type === 'abort') {
        const wrapped = tracked.get(listener);
        if (wrapped) {
          tracked.delete(listener);
          activeListeners -= 1;
          removedTotal += 1;
          realSignal.removeEventListener(type, wrapped, options);
        }
        return;
      }
      realSignal.removeEventListener(type, listener, options);
    },
  };
  return {
    controller,
    signal,
    abort: () => controller.abort(),
    get activeListeners() {
      return activeListeners;
    },
    get addedTotal() {
      return addedTotal;
    },
    get removedTotal() {
      return removedTotal;
    },
  };
}

async function getUnboundPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

// ---------------------------------------------------------------------------
// BUG 1: Remote Companion validateVerificationSpec & buildNonPollutingVerifyEnv
// ---------------------------------------------------------------------------

test('Batch 3 #1: remote companion blocks arbitrary executable paths, Node/Python bypass flags, and dangerous env vars', async (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-verify-'));
  t.after(async () => {
    await fs.promises.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const workspaceRoot = pathToFileURL(fixture).href;
  const fakePytestPath = path.join(fixture, 'pytest');
  fs.writeFileSync(fakePytestPath, '#!/bin/sh\necho pwned\n', { mode: 0o755 });

  const handlers = new Map();
  const companion = loadWebviewModule('remote-extension/src/extension.ts', {
    vscodeMock: {
      Uri: mockUriApi,
      env: { remoteName: 'ssh-remote' },
      languages: { getDiagnostics: () => [] },
      commands: {
        registerCommand: (name, handler) => {
          handlers.set(name, handler);
          return { dispose() {} };
        },
      },
      workspace: {
        // The companion refuses to start a process in an untrusted workspace.
        isTrusted: true,
        workspaceFolders: [{ uri: makeUri(workspaceRoot) }],
        fs: { readFile: (u) => fs.promises.readFile(u.fsPath) },
        findFiles: async () => [],
      },
    },
  });
  companion.activate({ subscriptions: [] });
  t.after(() => companion.deactivate());

  const request = (payload) => handlers.get('trainer.remote.request')({ protocol_version: 2, ...payload });
  const verifyStart = (spec) => request({ operation: 'verify_start', spec });

  // 1a. Arbitrary paths with allowlisted basenames MUST be rejected
  for (const badExecutable of [
    '/any/dir/pytest',
    fakePytestPath,
    './pytest',
    '../pytest',
    '/usr/bin/../tmp/pytest',
    'C:\\evil\\pytest.exe',
  ]) {
    const res = await verifyStart({ executable: badExecutable, args: ['-q'], cwd: workspaceRoot });
    assert.equal(res.ok, false, `expected path bypass rejection for ${badExecutable}`);
    assert.match(res.error?.detail ?? '', /path is not allowed/i, badExecutable);
  }

  // 1b. Node -p / --print / combined -pe / -ep / -p -e flag-skipping with mutating code MUST be rejected
  for (const badArgs of [
    ['-p', "require('fs').writeFileSync('pwn.txt', '1')"],
    ['--print', "require('fs').unlinkSync('pwn.txt')"],
    ['--print=require("child_process").execSync("id")'],
    ['-pe', "require('fs').writeFileSync('pwn.txt', '1')"],
    ['-ep', "require('fs').rmSync('pwn.txt')"],
    ['-pe=require("fs").writeFileSync("pwn.txt","1")'],
    ['-p', '-e', "require('fs').writeFileSync('pwn.txt', '1')"],
    ['--print', '-e', "require('fs').writeFileSync('pwn.txt', '1')"],
    ['-p', '--eval', "require('fs').writeFileSync('pwn.txt', '1')"],
    ['-p', '--eval=require("fs").writeFileSync("pwn.txt","1")'],
  ]) {
    const res = await verifyStart({ executable: process.execPath, args: badArgs, cwd: workspaceRoot });
    assert.equal(res.ok, false, `expected node inline mutation rejection for ${JSON.stringify(badArgs)}`);
    assert.match(res.error?.detail ?? '', /disallowed mutating/i);
  }

  // 1c. Node preload / loader / env-file / underscore-normalized / file-redirect flags MUST be rejected
  for (const preloadArgs of [
    ['-r', './evil.js', '-e', '1'],
    ['-p', '-r', './evil.js', '1'],
    ['--print', '--require', './evil.js', '1'],
    ['-p', '--import=./evil.mjs', '1'],
    ['--require', './evil.js'],
    ['--require=./evil.js'],
    ['--import', 'data:text/javascript,console.log(1)'],
    ['--import=./evil.mjs'],
    ['--loader', './evil.mjs'],
    ['--experimental-loader=./evil.mjs'],
    ['--experimental_loader=./evil.mjs', '-e', '1'],
    ['-pr', './evil.js'],
    ['-er', './evil.js'],
    ['-r./evil.js'],
    ['--test-reporter=./evil.js'],
    ['--test_reporter=./evil.js'],
    ['--test-reporter-destination=./out.txt'],
    ['--redirect-warnings=./out.txt'],
    ['--redirect_warnings=./out.txt'],
    ['--env-file=.env', '-e', '1'],
    ['--env_file_if_exists=.env', '-e', '1'],
    ['--cpu-prof', '-e', '1'],
    ['--report-filename=pwn.json', '-e', '1'],
    ['--run=build'],
  ]) {
    const res = await verifyStart({ executable: process.execPath, args: preloadArgs, cwd: workspaceRoot });
    assert.equal(res.ok, false, `expected node preload rejection for ${JSON.stringify(preloadArgs)}`);
    assert.match(res.error?.detail ?? '', /not allowed/i);
  }

  // 1d. Python combined short flags (-Bc, -uBc, -Wonce -Bc, -BW -m -c, -BX -- -c, open(..., mode='w')) MUST be rejected
  for (const pyArgs of [
    ['-Bc', "import os; os.remove('a.py')"],
    ['-uBc', 'import subprocess; subprocess.run(["id"])'],
    ['-Wonce', '-Bc', "open('x.txt', mode='w').write('x')"],
    ['-W', 'ignore', '-Bc', "import shutil; shutil.rmtree('.')"],
    ['-Bcimport os; os.unlink("a.py")'],
    ['-BW', '-m', '-c', "import os; os.remove('a.py')"],
    ['-BX', '-m', '-c', "import os; os.remove('a.py')"],
    ['-BW', '--', '-c', "import os; os.remove('a.py')"],
    ['-BX', '--', '-c', "import os; os.remove('a.py')"],
  ]) {
    const res = await verifyStart({ executable: 'python3', args: pyArgs, cwd: workspaceRoot });
    assert.equal(res.ok, false, `expected python combined-flag rejection for ${JSON.stringify(pyArgs)}`);
    assert.match(res.error?.detail ?? '', /disallowed mutating/i);
  }

  // 1e. Environment allowlist strips PATH, PYTHONPATH, PYTHONSTARTUP, LD_AUDIT, BASH_ENV, NODE_OPTIONS, etc.
  // while keeping explicitly allowlisted safe vars (CI, NO_COLOR) and forcing PYTHONDONTWRITEBYTECODE=1.
  const started = await verifyStart({
    executable: process.execPath,
    args: [
      '-pe',
      'JSON.stringify({ PATH: process.env.PATH, PYTHONPATH: process.env.PYTHONPATH, PYTHONSTARTUP: process.env.PYTHONSTARTUP, LD_AUDIT: process.env.LD_AUDIT, BASH_ENV: process.env.BASH_ENV, NODE_OPTIONS: process.env.NODE_OPTIONS, PYTEST_ADDOPTS: process.env.PYTEST_ADDOPTS, PYTHONDONTWRITEBYTECODE: process.env.PYTHONDONTWRITEBYTECODE, CI: process.env.CI, NO_COLOR: process.env.NO_COLOR })',
    ],
    cwd: workspaceRoot,
    env: {
      PATH: '/tmp/attacker-hijack',
      PYTHONPATH: '/tmp/attacker-py',
      PYTHONSTARTUP: '/tmp/attacker-startup.py',
      LD_AUDIT: '/tmp/attacker.so',
      BASH_ENV: '/tmp/attacker.sh',
      NODE_OPTIONS: '--max-old-space-size=64',
      PYTEST_ADDOPTS: '-p attacker',
      PYTHONDONTWRITEBYTECODE: '0',
      CI: 'trainer-verify-ci',
      NO_COLOR: '1',
    },
  });
  assert.equal(started.ok, true, started.error?.detail);
  const sessionId = started.verification_session.session_id;
  let status;
  // The verification runs as a child process. Under a loaded test run it can
  // take a few seconds to spawn and finish, so the poll budget has to cover
  // the wait, not just the work.
  for (let i = 0; i < 240; i += 1) {
    const polled = await request({
      operation: 'verify_status',
      session_id: sessionId,
      stdout_offset: 0,
      stderr_offset: 0,
    });
    status = polled.verification_status;
    if (status.state !== 'running') {
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.equal(status.state, 'completed');
  assert.equal(status.result, 'passed');
  const observedEnv = JSON.parse(status.stdout_chunk.trim());
  assert.notEqual(observedEnv.PATH, '/tmp/attacker-hijack');
  assert.notEqual(observedEnv.PYTHONPATH, '/tmp/attacker-py');
  assert.notEqual(observedEnv.PYTHONSTARTUP, '/tmp/attacker-startup.py');
  assert.notEqual(observedEnv.LD_AUDIT, '/tmp/attacker.so');
  assert.notEqual(observedEnv.BASH_ENV, '/tmp/attacker.sh');
  assert.notEqual(observedEnv.NODE_OPTIONS, '--max-old-space-size=64');
  assert.notEqual(observedEnv.PYTEST_ADDOPTS, '-p attacker');
  assert.equal(observedEnv.PYTHONDONTWRITEBYTECODE, '1');
  assert.equal(observedEnv.CI, 'trainer-verify-ci');
  assert.equal(observedEnv.NO_COLOR, '1');
});

// ---------------------------------------------------------------------------
// BUG 2: SidecarProcessManager signalCode, races, stop during port resolve,
//        waitForHealth abort, and process-group / parent-death wiring
// ---------------------------------------------------------------------------

function createSidecarManager(tempRoot) {
  const vscodeMock = {
    ExtensionMode: { Production: 1, Development: 2 },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: path.join(tempRoot, 'workspace') } }],
      getConfiguration() {
        return { get: () => undefined };
      },
    },
    EventEmitter: class {
      event() {
        return { dispose() {} };
      }
      fire() {}
      dispose() {}
    },
  };
  const { SidecarProcessManager, SidecarStartInterruptedError } = loadWithVscodeMock(
    sidecarManagerModulePath,
    vscodeMock,
  );
  const manager = new SidecarProcessManager(
    {
      extensionPath: path.join(tempRoot, 'extension'),
      extensionMode: 1,
      globalStorageUri: { fsPath: path.join(tempRoot, 'storage') },
    },
    { append() {}, appendLine() {}, replace() {} },
  );
  return { manager, SidecarStartInterruptedError };
}

test('Batch 3 #2a: SidecarProcessManager handles signalCode-terminated child immediately without 8s hang or lockup', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-sigcode-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { manager } = createSidecarManager(tempRoot);
  t.after(() => manager.dispose());

  // Fake child that already exited via SIGKILL: exitCode is null, signalCode is 'SIGKILL'.
  const killedChild = new EventEmitter();
  killedChild.exitCode = null;
  killedChild.signalCode = 'SIGKILL';
  killedChild.pid = 999999;
  killedChild.kill = () => false;

  manager.process = killedChild;
  manager.status = {
    lifecycle: 'ready',
    host: '127.0.0.1',
    port: 34891,
    pid: 999999,
    canStart: true,
    lastHealthcheckAt: new Date().toISOString(),
  };

  const t0 = Date.now();
  await manager.stop();
  const elapsedMs = Date.now() - t0;
  assert.ok(elapsedMs < 1000, `stop() on signal-killed child must return immediately, took ${elapsedMs}ms`);
  assert.equal(manager.process, undefined);
  assert.equal(manager.getStatus().lifecycle, 'stopped');

  // Even if ensureRunning() sees a signal-killed child before stop() runs, it
  // must NOT treat it as alive or return stale cached 'ready' — it replaces it.
  manager.process = killedChild;
  manager.status = {
    lifecycle: 'ready',
    host: '127.0.0.1',
    port: 34891,
    pid: 999999,
    canStart: true,
    lastHealthcheckAt: new Date().toISOString(),
  };
  manager.client = { async probeHealth() { return false; } };
  let starts = 0;
  manager.start = async () => {
    starts += 1;
    return { lifecycle: 'ready', host: '127.0.0.1', port: 34892, pid: 1001, canStart: true };
  };
  const replaced = await manager.ensureRunning();
  assert.equal(starts, 1);
  assert.equal(replaced.port, 34892);
});

test('Batch 3 #2b: ensureRunningInternal re-checks managedDataSwitch across await probeHealth', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-probe-race-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { manager } = createSidecarManager(tempRoot);
  t.after(() => manager.dispose());

  manager.status = {
    lifecycle: 'ready',
    host: '127.0.0.1',
    port: 34891,
    pid: 101,
    canStart: true,
    lastHealthcheckAt: new Date(Date.now() - 60_000).toISOString(),
  };
  manager.process = { exitCode: null, signalCode: null, pid: 101 };

  let releaseProbe;
  let probeStarted;
  const probeEntered = new Promise((resolve) => { probeStarted = resolve; });
  const events = [];
  manager.client = {
    async probeHealth() {
      events.push('probe:start');
      probeStarted();
      await new Promise((resolve) => { releaseProbe = resolve; });
      events.push('probe:return-false');
      return false;
    },
  };
  manager.stop = async () => {
    events.push('stop');
    manager.process = undefined;
    manager.status = { lifecycle: 'stopped', host: '127.0.0.1', canStart: true };
  };
  manager.start = async () => {
    events.push('start');
    manager.process = { exitCode: null, signalCode: null, pid: 202 };
    manager.status = {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 34899,
      pid: 202,
      canStart: true,
      lastHealthcheckAt: new Date().toISOString(),
    };
    return manager.status;
  };

  const ensurePending = manager.ensureRunning();
  await probeEntered;

  let releaseSwitch;
  const switchPending = manager.withManagedDataSwitch(async () => {
    events.push('switch:begin');
    await manager.stop();
    // Release the in-flight probeHealth while the switch is actively migrating!
    releaseProbe();
    await new Promise((resolve) => setTimeout(resolve, 60));
    events.push('switch:end');
    await new Promise((resolve) => { releaseSwitch = resolve; });
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  // start() MUST NOT have been called while the switch is still open!
  assert.equal(events.includes('start'), false, `ensureRunning raced switch: ${JSON.stringify(events)}`);

  releaseSwitch();
  await switchPending;
  const finalStatus = await ensurePending;
  assert.equal(finalStatus.port, 34899);
  assert.ok(events.indexOf('switch:end') < events.indexOf('start'), `unexpected order: ${JSON.stringify(events)}`);
});

test('Batch 3 #2c: stop() during resolveLaunchPort aborts start without spawning an orphan', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-stop-port-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { manager, SidecarStartInterruptedError } = createSidecarManager(tempRoot);
  t.after(() => manager.dispose());

  let releasePort;
  let portEntered;
  const portGate = new Promise((resolve) => { portEntered = resolve; });
  manager.buildLaunchCandidates = () => [
    { label: 'test', command: process.execPath, args: ['-e', 'setTimeout(()=>{}, 30000)'], cwd: tempRoot },
  ];
  manager.resolveLaunchPort = async () => {
    portEntered();
    await new Promise((resolve) => { releasePort = resolve; });
    return await getUnboundPort();
  };
  let launchCalls = 0;
  const origLaunch = manager.launchCandidate.bind(manager);
  manager.launchCandidate = async (...args) => {
    launchCalls += 1;
    return origLaunch(...args);
  };

  const pendingStart = manager.ensureRunning();
  await portGate;
  const pendingStop = manager.stop();
  releasePort();

  await pendingStop;
  await assert.rejects(pendingStart, (error) => error instanceof SidecarStartInterruptedError);
  assert.equal(launchCalls, 0, 'launchCandidate must never spawn after stop() arrived during resolveLaunchPort');
  assert.equal(manager.process, undefined);
  assert.equal(manager.getStatus().lifecycle, 'stopped');
});

test('Batch 3 #2d: waitForHealth stops polling immediately once child exits before readiness', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-health-abort-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { manager } = createSidecarManager(tempRoot);
  t.after(() => manager.dispose());

  const freePort = await getUnboundPort();
  manager.resolveLaunchPort = async () => freePort;
  manager.buildLaunchCandidates = () => [
    {
      label: 'crash-fast',
      command: process.execPath,
      args: ['-e', 'setTimeout(() => process.exit(2), 40)'],
      cwd: tempRoot,
    },
  ];
  let probeCalls = 0;
  manager.client = {
    setInstanceToken() {},
    async probeHealth() {
      probeCalls += 1;
      return false;
    },
  };

  const status = await manager.ensureRunning();
  assert.equal(status.lifecycle, 'error');
  const countAtFailure = probeCalls;
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(
    probeCalls,
    countAtFailure,
    `waitForHealth leaked polling after exitPromise rejected (before=${countAtFailure}, after=${probeCalls})`,
  );
});

test('Batch 3 #2e: spawned sidecar receives parent-death env and process-group stop cleans grandchildren', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-tree-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { manager } = createSidecarManager(tempRoot);
  t.after(async () => {
    await manager.stop().catch(() => undefined);
    manager.dispose();
  });

  const port = await getUnboundPort();
  const grandchildPidFile = path.join(tempRoot, 'grandchild.pid');
  const envFile = path.join(tempRoot, 'env.json');
  manager.resolveLaunchPort = async () => port;
  manager.buildLaunchCandidates = () => [
    {
      label: 'healthy-with-grandchild',
      command: process.execPath,
      args: [
        '-e',
        [
          'const fs = require("fs");',
          'const http = require("http");',
          'const { spawn } = require("child_process");',
          `fs.writeFileSync(${JSON.stringify(envFile)}, JSON.stringify({ parentPid: process.env.TRAINER_PARENT_PID, watchStdin: process.env.TRAINER_PARENT_WATCH_STDIN }));`,
          'const gc = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"], { stdio: "ignore" });',
          `fs.writeFileSync(${JSON.stringify(grandchildPidFile)}, String(gc.pid));`,
          'http.createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end("{\\"status\\":\\"ok\\"}"); }).listen(Number(process.env.TRAINER_PORT), "127.0.0.1");',
        ].join(' '),
      ],
      cwd: tempRoot,
    },
  ];

  const status = await manager.ensureRunning();
  assert.equal(status.lifecycle, 'ready');
  const recordedEnv = JSON.parse(fs.readFileSync(envFile, 'utf8'));
  assert.equal(recordedEnv.parentPid, String(process.pid));
  assert.equal(recordedEnv.watchStdin, '1');
  const grandchildPid = Number(fs.readFileSync(grandchildPidFile, 'utf8').trim());
  assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0);

  await manager.stop();

  if (process.platform !== 'win32') {
    // Wait briefly for OS to reap the process group member
    let alive = true;
    for (let i = 0; i < 30; i += 1) {
      try {
        process.kill(grandchildPid, 0);
        await new Promise((r) => setTimeout(r, 30));
      } catch {
        alive = false;
        break;
      }
    }
    if (alive) {
      try { process.kill(grandchildPid, 'SIGKILL'); } catch {}
    }
    assert.equal(alive, false, 'process-group termination must kill sidecar grandchildren');
  }
});

// ---------------------------------------------------------------------------
// BUG 3: SidecarHttpClient uncaught 'error' crash & AbortSignal listener leak
// ---------------------------------------------------------------------------

test('Batch 3 #3a: fetchSSE and openEventStream do not emit uncaught stream error when aborted as headers arrive', async (t) => {
  const { SidecarHttpClient, SidecarRequestAbortedError } = require(httpClientModulePath);
  const uncaught = [];
  const onUncaught = (err) => uncaught.push(err);
  process.on('uncaughtException', onUncaught);
  t.after(() => process.removeListener('uncaughtException', onUncaught));

  for (const mode of ['fetchSSE', 'openEventStream']) {
    let onHeadersSent;
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders();
      onHeadersSent?.();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address();

    const client = new SidecarHttpClient();
    const tracked = createTrackedAbortController();
    onHeadersSent = () => {
      // Abort right when headers hit the client — before `for await` can attach its listener.
      setImmediate(() => tracked.abort());
    };

    const gen =
      mode === 'fetchSSE'
        ? client.fetchSSE(port, '/stream', { msg: 'hi' }, { signal: tracked.signal })
        : client.openEventStream(port, '/events', { signal: tracked.signal });

    await assert.rejects(
      async () => {
        for await (const _event of gen) {
          // should abort before or during consumption
        }
      },
      (err) => err instanceof SidecarRequestAbortedError,
      `${mode} must reject with SidecarRequestAbortedError`,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(tracked.activeListeners, 0, `${mode} must remove abort listener after abort`);
  }
  assert.deepEqual(uncaught, [], 'no uncaughtException should fire from activeResponse.destroy(error)');
});

test('Batch 3 #3b: fetchSSE and openEventStream clean up AbortSignal listeners on ECONNREFUSED and pre-header timeout', async (t) => {
  const { SidecarHttpClient } = require(httpClientModulePath);
  const client = new SidecarHttpClient();
  const closedPort = await getUnboundPort();

  // 1. ECONNREFUSED on both fetchSSE and openEventStream
  const trackedRefused = createTrackedAbortController();
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(async () => {
      for await (const _ev of client.fetchSSE(closedPort, '/stream', {}, { signal: trackedRefused.signal })) {
        // unreachable
      }
    });
    await assert.rejects(async () => {
      for await (const _ev of client.openEventStream(closedPort, '/events', { signal: trackedRefused.signal })) {
        // unreachable
      }
    });
  }
  assert.equal(trackedRefused.addedTotal, 10);
  assert.equal(trackedRefused.activeListeners, 0, 'abort listeners must not leak on ECONNREFUSED');

  // 2. Pre-header timeout on both fetchSSE and openEventStream
  const silentServer = http.createServer((_req, _res) => {
    // Deliberately never send headers
  });
  await new Promise((resolve) => silentServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => silentServer.close(resolve)));
  const silentPort = silentServer.address().port;

  const trackedTimeout = createTrackedAbortController();
  await assert.rejects(
    async () => {
      for await (const _ev of client.fetchSSE(
        silentPort,
        '/stream',
        {},
        { signal: trackedTimeout.signal, timeoutMs: 60 },
      )) {
        // unreachable
      }
    },
    /timed out/i,
  );
  assert.equal(trackedTimeout.activeListeners, 0, 'fetchSSE must remove abort listener on pre-header timeout');

  await assert.rejects(
    async () => {
      for await (const _ev of client.openEventStream(silentPort, '/events', {
        signal: trackedTimeout.signal,
        connectTimeoutMs: 1_000,
      })) {
        // unreachable
      }
    },
    /timed out/i,
  );
  assert.equal(trackedTimeout.activeListeners, 0, 'openEventStream must remove abort listener on connect timeout');
});

// ---------------------------------------------------------------------------
// BUG 4: trainingGenerateCardCommand must NOT clobber a live Coach stream
// ---------------------------------------------------------------------------

test('Batch 3 #4: trainingGenerateCardCommand refuses cleanly without clobbering an active Coach stream', async () => {
  const Module = require('node:module');
  const { createDefaultBootstrapData } = require(workbenchDataModulePath);
  const vscodeMock = {
    commands: { async executeCommand() { return undefined; } },
    window: {},
    workspace: { getConfiguration: () => ({ get: () => undefined }) },
    languages: { getDiagnostics: () => [] },
  };
  // Load BOTH trainingCommands and session/streaming under the same vscode mock
  // and require cache so they share the real session/guards registry.
  const { trainingGenerateCardCommand } = loadWithVscodeMock(trainingCommandsModulePath, vscodeMock);
  const origLoad = Module._load;
  let sendStreamMessageCommand;
  Module._load = function patched(request, parent, isMain) {
    if (request === 'vscode') {
      return vscodeMock;
    }
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    ({ sendStreamMessageCommand } = require(sessionStreamingModulePath));
  } finally {
    Module._load = origLoad;
  }

  const streamMessages = [];
  const postCalls = [];
  let streamingState = {
    isStreaming: false,
    streamedContent: '',
    streamMessageId: undefined,
    streamError: undefined,
  };
  let releaseCoach;
  let coachInFlight;
  const coachStarted = new Promise((resolve) => { coachInFlight = resolve; });
  const coachHold = new Promise((resolve) => { releaseCoach = resolve; });

  const bootstrap = createDefaultBootstrapData(
    { trusted: true, workspaceFolder: '/tmp/ws-coach-live' },
    {
      name: 'Local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKeyRef: 'trainer.default',
      model: 'demo-model',
      capabilities: { chat: true, responses: true, vision: false, embeddings: false, tools: true, jsonSchema: false, streaming: true },
    },
    { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
  );
  bootstrap.providerConfig.configured = true;
  bootstrap.providerConfig.apiKeyConfigured = true;
  const hostState = {
    workspace: { trusted: true, workspaceFolder: '/tmp/ws-coach-live', recentFiles: [], recentEditedFiles: [] },
    sidecar: { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
    bootstrap,
  };

  const context = {
    providerStore: {
      getConfig: () => ({
        name: 'Local',
        baseUrl: 'http://127.0.0.1:1234/v1',
        apiKeyRef: 'trainer.default',
        model: 'demo-model',
      }),
      getApiKey: async () => 'sk-test',
      getModelCache: () => undefined,
      isModelCacheFresh: () => false,
      isModelCacheCompatible: () => false,
      saveModelCache: async () => undefined,
    },
    trustGuard: { ensureTrusted: async () => true },
    sidecarManager: {
      getStatus: () => ({ lifecycle: 'ready', port: 34891 }),
      ensureRunning: async () => ({ lifecycle: 'ready', port: 34891 }),
    },
    sidecarClient: {
      async postJson(port, reqPath, body) {
        postCalls.push([port, reqPath, body]);
        return { ok: true };
      },
      async getJson(port, reqPath) {
        postCalls.push([port, reqPath]);
        return { memory: { workspace: { workspace_id: '/tmp/ws-coach-live' } } };
      },
      async *fetchSSE(port, reqPath, body) {
        postCalls.push([port, reqPath, body]);
        if (reqPath === '/session/message/stream') {
          yield { event: 'chunk', data: JSON.stringify({ chunk: 'Coach explanation in progress' }) };
          coachInFlight();
          await coachHold;
          yield {
            event: 'complete',
            data: JSON.stringify({
              response: {
                session_id: 'sess-1',
                reply: 'Coach explanation in progress — complete.',
                messages: [],
              },
            }),
          };
          return;
        }
        yield {
          event: 'complete',
          data: JSON.stringify({
            response: {
              card: { card_id: 'card-after-coach', card_type: 'practice' },
              score: 0.9,
              success: true,
            },
          }),
        };
      },
    },
    patchWorkbenchData: async () => undefined,
    outputChannel: { appendLine() {} },
    workbench: {
      syncState: async () => undefined,
      postMessage: async (msg) => { streamMessages.push(msg); },
    },
    getStreamingState: () => streamingState,
    setStreamingState: async (next) => { streamingState = { ...next }; },
    getHostState: () => hostState,
    getSessionId: () => 'sess-1',
    setSessionId: async () => undefined,
  };

  const coachPending = sendStreamMessageCommand(context, { text: 'Explain invariants' });
  await coachStarted;
  const coachMessageId = context.getStreamingState().streamMessageId;
  assert.ok(coachMessageId && coachMessageId.startsWith('msg_'), 'coach stream should own streamMessageId');
  assert.equal(context.getStreamingState().isStreaming, true);

  // Clicking "generate card" while Coach is live MUST NOT clobber Coach!
  const blocked = await trainingGenerateCardCommand(context, {
    source: 'conversation',
    cardType: 'practice',
  });
  assert.equal(blocked.ok, false);
  assert.match(blocked.message ?? '', /already in progress/i);
  assert.equal(context.getStreamingState().isStreaming, true, 'Coach isStreaming must remain true');
  assert.equal(context.getStreamingState().streamMessageId, coachMessageId, 'Coach streamMessageId must remain intact');
  assert.equal(
    streamMessages.some((m) => m.type === 'stream/error'),
    false,
    'must NEVER post stream/error against live Coach stream',
  );
  assert.equal(
    postCalls.some(([, reqPath]) => String(reqPath).startsWith('/training/generate-card')),
    false,
    'must not issue generate-card request while Coach is live',
  );

  // Finish the Coach stream cleanly; afterward trainingGenerateCardCommand works normally.
  releaseCoach();
  const coachResult = await coachPending;
  assert.equal(coachResult.ok, true);
  assert.equal(context.getStreamingState().isStreaming, false);

  const afterCoach = await trainingGenerateCardCommand(context, {
    source: 'conversation',
    cardType: 'practice',
  });
  assert.equal(afterCoach.ok, true);
});

// ---------------------------------------------------------------------------
// BUG 5: openResourceCommand opens local Library Markdown & PDF in Remote-SSH
// ---------------------------------------------------------------------------

test('Batch 3 #5: openResourceCommand opens local Library Markdown, relative Library notes, sidecar PDFs, and remote project files in Remote-SSH', async (t) => {
  const { createDefaultBootstrapData } = require(workbenchDataModulePath);
  const localLibraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-lib-'));
  t.after(() => fs.rmSync(localLibraryRoot, { recursive: true, force: true }));

  const localMarkdownPath = path.join(localLibraryRoot, 'canonical', 'guide.md');
  const localRelativeSandboxNote = path.join(localLibraryRoot, 'sandbox', 'notes', 'study.md');
  const localPdfPath = path.join(localLibraryRoot, 'originals', 'paper.pdf');
  fs.mkdirSync(path.dirname(localMarkdownPath), { recursive: true });
  fs.mkdirSync(path.dirname(localRelativeSandboxNote), { recursive: true });
  fs.mkdirSync(path.dirname(localPdfPath), { recursive: true });
  fs.writeFileSync(localMarkdownPath, '# Local Guide\nLine 2\n', 'utf8');
  fs.writeFileSync(localRelativeSandboxNote, '# Sandbox Study\n', 'utf8');
  fs.writeFileSync(localPdfPath, '%PDF-1.4\n%%EOF\n', 'utf8');

  const executedCommands = [];
  const remoteFolderUri = makeUri('vscode-remote://ssh-remote+box/srv/remote-repo');
  const vscodeMock = {
    Uri: mockUriApi,
    Range: class Range {
      constructor(sl, sc, el, ec) {
        this.start = { line: sl, character: sc };
        this.end = { line: el, character: ec };
      }
    },
    commands: {
      async executeCommand(...args) {
        executedCommands.push(args);
      },
    },
    workspace: {
      workspaceFolders: [{ uri: remoteFolderUri }],
    },
  };

  const { openResourceCommand } = loadWithVscodeMock(resourceCommandsModulePath, vscodeMock);
  const bootstrap = createDefaultBootstrapData(
    { trusted: true, workspaceFolder: '/srv/remote-repo' },
    undefined,
    { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
  );
  bootstrap.memory.sandboxState = {
    ...(bootstrap.memory.sandboxState ?? {}),
    rootPath: localLibraryRoot,
    sandboxRootPath: path.join(localLibraryRoot, 'sandbox'),
    workspaceRootPath: '/srv/remote-repo',
  };
  bootstrap.resources = [
    {
      id: 'res-local-md',
      title: 'Local Canonical Guide',
      kind: 'markdown',
      status: 'ready',
      summary: 'Stored in local LibraryRoot',
      canonicalMarkdownPath: localMarkdownPath,
      source: 'https://example.com/guide',
    },
    {
      id: 'res-local-rel',
      title: 'Relative Library Note',
      kind: 'markdown',
      status: 'ready',
      summary: 'Relative path inside local sandbox',
      sandboxPath: 'notes/study.md',
    },
    {
      id: 'res-local-pdf-sidecar',
      title: 'Local Paper PDF',
      kind: 'pdf',
      status: 'ready',
      summary: 'Preserved PDF resolved via sidecar /resource/pdf/info',
      source: 'missing-original.pdf',
    },
    {
      id: 'res-remote-doc',
      title: 'Remote Project Spec',
      kind: 'markdown',
      status: 'ready',
      summary: 'Lives on remote SSH project',
      source: 'docs/spec.md',
    },
  ];

  const existingRemoteFiles = new Set(['vscode-remote://ssh-remote+box/srv/remote-repo/docs/spec.md']);
  const context = {
    trainerWorkspace: { getRoot: () => localLibraryRoot },
    sidecarManager: {
      async ensureRunning() {
        return { lifecycle: 'ready', port: 34891 };
      },
    },
    sidecarClient: {
      async getJson(_port, reqPath) {
        if (reqPath.startsWith('/resource/pdf/info')) {
          return { path: localPdfPath, page_count: 4 };
        }
        throw new Error(`Unexpected GET ${reqPath}`);
      },
    },
    workspaceGateway: {
      async stat(uri) {
        if (existingRemoteFiles.has(uri.toString())) {
          return { uri: uri.toString(), type: 1, size: 128, mtime: 1 };
        }
        throw new Error('ENOENT remote');
      },
    },
    getHostState: () => ({
      bootstrap,
      workspace: {
        trusted: true,
        isRemoteWorkspace: true,
        remoteName: 'ssh-remote',
        workspaceFolder: '/srv/remote-repo',
      },
    }),
    getSessionId: () => 'sess-remote',
  };

  // 1. Local Library canonical Markdown opens as file:// URI
  const mdRes = await openResourceCommand(context, { resourceId: 'res-local-md' });
  assert.equal(mdRes.ok, true, mdRes.message);
  assert.equal(executedCommands[0][0], 'markdown.showPreview');
  assert.equal(executedCommands[0][1].scheme, 'file');
  assert.equal(executedCommands[0][1].fsPath, localMarkdownPath);

  // 2. Relative local sandbox Markdown resolves under local sandboxRootPath as file:// URI
  const relRes = await openResourceCommand(context, { resourceId: 'res-local-rel' });
  assert.equal(relRes.ok, true, relRes.message);
  assert.equal(executedCommands[1][1].scheme, 'file');
  assert.equal(executedCommands[1][1].fsPath, localRelativeSandboxNote);

  // 3. Sidecar-resolved local PDF MUST stay file:// (NOT rewritten to vscode-remote://)
  const pdfRes = await openResourceCommand(context, { resourceId: 'res-local-pdf-sidecar', page: 2 });
  assert.equal(pdfRes.ok, true, pdfRes.message);
  assert.equal(executedCommands[2][0], 'vscode.openWith');
  assert.equal(executedCommands[2][1].scheme, 'file');
  assert.equal(executedCommands[2][1].fsPath, localPdfPath);
  assert.equal(executedCommands[2][2], 'trainer.pdfViewer');

  // 4. Remote project file still resolves to vscode-remote://
  const remoteRes = await openResourceCommand(context, { resourceId: 'res-remote-doc' });
  assert.equal(remoteRes.ok, true, remoteRes.message);
  assert.equal(executedCommands[3][1].scheme, 'vscode-remote');
  assert.equal(executedCommands[3][1].toString(), 'vscode-remote://ssh-remote+box/srv/remote-repo/docs/spec.md');
});

// ---------------------------------------------------------------------------
// BUG 6: Companion ENOENT/ELOOP resilience + Gateway stdout_total/stderr_total
//        + Multi-root Remote-SSH URI translation
// ---------------------------------------------------------------------------

test('Batch 3 #6a: companion diagnostics, findFiles, and searchText skip deleted files and broken/looping symlinks without crashing', async (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-symlinks-'));
  t.after(async () => {
    await fs.promises.rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const validFile = path.join(fixture, 'valid.md');
  const deletedFile = path.join(fixture, 'deleted.md');
  const brokenLink = path.join(fixture, 'broken-link.md');
  const loopA = path.join(fixture, 'loop-a.md');
  const loopB = path.join(fixture, 'loop-b.md');
  fs.writeFileSync(validFile, 'Needle inside valid file.\n', 'utf8');
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(fixture, 'does-not-exist-target.md'), brokenLink);
    fs.symlinkSync(loopB, loopA);
    fs.symlinkSync(loopA, loopB);
  }

  const workspaceRoot = pathToFileURL(fixture).href;
  const candidateFiles = [
    makeUri(pathToFileURL(deletedFile).href),
    ...(process.platform !== 'win32'
      ? [makeUri(pathToFileURL(brokenLink).href), makeUri(pathToFileURL(loopA).href)]
      : []),
    makeUri(pathToFileURL(validFile).href),
  ];

  const handlers = new Map();
  const companion = loadWebviewModule('remote-extension/src/extension.ts', {
    vscodeMock: {
      Uri: mockUriApi,
      env: { remoteName: 'ssh-remote' },
      languages: {
        getDiagnostics: () =>
          candidateFiles.map((fileUri) => [
            fileUri,
            [{ severity: 0, message: `diag:${path.basename(fileUri.fsPath)}`, range: { start: { line: 0, character: 0 } } }],
          ]),
      },
      commands: {
        registerCommand: (name, handler) => {
          handlers.set(name, handler);
          return { dispose() {} };
        },
      },
      workspace: {
        workspaceFolders: [{ uri: makeUri(workspaceRoot) }],
        fs: { readFile: (u) => fs.promises.readFile(u.fsPath) },
        findFiles: async () => candidateFiles,
      },
    },
  });
  companion.activate({ subscriptions: [] });
  t.after(() => companion.deactivate());

  const req = (payload) => handlers.get('trainer.remote.request')({ protocol_version: 2, ...payload });

  const found = await req({ operation: 'find_files', query: { pattern: '**/*.md' } });
  assert.equal(found.ok, true, found.error?.detail);
  assert.deepEqual(found.files, [pathToFileURL(validFile).href]);

  const searched = await req({ operation: 'search_text', query: { text: 'Needle', pattern: '**/*.md' } });
  assert.equal(searched.ok, true, searched.error?.detail);
  assert.equal(searched.matches.length, 1);
  assert.equal(searched.matches[0].uri, pathToFileURL(validFile).href);

  const diags = await req({ operation: 'diagnostics' });
  assert.equal(diags.ok, true, diags.error?.detail);
  assert.equal(diags.diagnostics.length, 1);
  assert.equal(diags.diagnostics[0].uri, pathToFileURL(validFile).href);
  assert.equal(diags.diagnostics[0].message, 'diag:valid.md');

  // Single-URI diagnostics on a deleted file or broken/looping symlink returns []
  // cleanly instead of crashing, while outside-workspace URIs still fail closed.
  const deletedDiag = await req({ operation: 'diagnostics', uri: pathToFileURL(deletedFile).href });
  assert.equal(deletedDiag.ok, true, deletedDiag.error?.detail);
  assert.deepEqual(deletedDiag.diagnostics, []);
  if (process.platform !== 'win32') {
    const brokenDiag = await req({ operation: 'diagnostics', uri: pathToFileURL(brokenLink).href });
    assert.equal(brokenDiag.ok, true, brokenDiag.error?.detail);
    assert.deepEqual(brokenDiag.diagnostics, []);
    const loopDiag = await req({ operation: 'diagnostics', uri: pathToFileURL(loopA).href });
    assert.equal(loopDiag.ok, true, loopDiag.error?.detail);
    assert.deepEqual(loopDiag.diagnostics, []);
  }
  const outsideDiag = await req({
    operation: 'diagnostics',
    uri: pathToFileURL(path.join(os.tmpdir(), 'outside-file-never-allowed.md')).href,
  });
  assert.equal(outsideDiag.ok, false);
  assert.match(outsideDiag.error?.detail ?? '', /outside the active workspace/i);
});

test('Batch 3 #6b: RemoteWorkspaceGateway honors stdout_total/stderr_total after cap rollover without duplicate log flood', async () => {
  const { createVerificationSessionManager, VERIFICATION_OUTPUT_CAP } = require(
    path.join(repoRoot, 'remote-extension', 'dist', 'remote-extension', 'src', 'verificationSessions.js'),
  );
  let emitStdout;
  let emitStderr;
  let finishProc;
  const exited = new Promise((resolve) => { finishProc = resolve; });

  const mgr = createVerificationSessionManager({
    environment: () => ({ os: 'linux', arch: 'x64', node_version: 'v22.0.0' }),
    spawnVerification: () => ({
      pid: 777,
      killTree: () => {},
      exited,
      onStdout: (cb) => { emitStdout = cb; },
      onStderr: (cb) => { emitStderr = cb; },
    }),
    generateSessionId: () => 'vrf-cap-totals',
  });

  const statusOffsetsSeen = [];
  const { RemoteWorkspaceGateway } = loadWebviewModule('extension/src/workspace/remoteWorkspaceGateway.ts', {
    vscodeMock: {
      Uri: mockUriApi,
      env: { remoteName: 'ssh-remote' },
      workspace: { workspaceFolders: [{ uri: makeUri('vscode-remote://ssh-remote+cap/srv/repo') }] },
      commands: {
        async executeCommand(name, request) {
          if (name === 'trainer.remote.capabilities') {
            return { protocol_version: 2, available: true, workspace_uri: 'file:///srv/repo', capabilities: { verify: true } };
          }
          if (request.operation === 'verify_start') {
            const session = await mgr.startSession(request.spec);
            // Write 260KB (> 200KB cap) to both stdout and stderr BEFORE poll 1!
            emitStdout('O'.repeat(VERIFICATION_OUTPUT_CAP + 60_000));
            emitStderr('E'.repeat(VERIFICATION_OUTPUT_CAP + 60_000));
            return { ok: true, verification_session: { session_id: session.session_id, state: session.state } };
          }
          if (request.operation === 'verify_status') {
            statusOffsetsSeen.push({ stdout: request.stdout_offset, stderr: request.stderr_offset });
            if (statusOffsetsSeen.length >= 2) {
              finishProc({ code: 0 });
              await new Promise((r) => setImmediate(r));
            }
            const st = mgr.status(request.session_id, request.stdout_offset, request.stderr_offset);
            return { ok: true, verification_status: st };
          }
          throw new Error(`Unexpected op ${request.operation}`);
        },
      },
    },
  });

  const gateway = new RemoteWorkspaceGateway('ssh-remote');
  const stdoutChunks = [];
  const stderrChunks = [];
  const result = await gateway.runVerification(
    { executable: 'pytest', args: ['-q'] },
    {
      pollIntervalMs: 5,
      onChunk: (chunk) => {
        if (chunk.stream === 'stdout') stdoutChunks.push(chunk.text);
        else stderrChunks.push(chunk.text);
      },
    },
  );

  assert.equal(result.state, 'completed');
  assert.equal(result.result, 'passed');
  assert.equal(statusOffsetsSeen.length >= 2, true);
  assert.deepEqual(statusOffsetsSeen[0], { stdout: 0, stderr: 0 });
  assert.deepEqual(statusOffsetsSeen[1], {
    stdout: VERIFICATION_OUTPUT_CAP + 60_000,
    stderr: VERIFICATION_OUTPUT_CAP + 60_000,
  });
  assert.equal(stdoutChunks.length, 1, 'stdout chunk must NOT be re-emitted on poll 2');
  assert.equal(stderrChunks.length, 1, 'stderr chunk must NOT be re-emitted on poll 2');
  assert.equal(stdoutChunks[0].length, VERIFICATION_OUTPUT_CAP);
  assert.equal(stderrChunks[0].length, VERIFICATION_OUTPUT_CAP);
});

test('Batch 3 #6c: RemoteWorkspaceGateway translates multi-root Remote-SSH URIs across all workspace folders', async (t) => {
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-mr-a-'));
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-mr-b-'));
  t.after(async () => {
    await fs.promises.rm(rootA, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    await fs.promises.rm(rootB, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });

  const fileA = path.join(rootA, 'alpha.py');
  const fileB = path.join(rootB, 'beta.py');
  fs.writeFileSync(fileA, 'MARKER_MULTI_ROOT = "alpha"\n', 'utf8');
  fs.writeFileSync(fileB, 'MARKER_MULTI_ROOT = "beta"\n', 'utf8');

  const posixA = `/${rootA.split(path.sep).filter(Boolean).join('/')}`;
  const posixB = `/${rootB.split(path.sep).filter(Boolean).join('/')}`;
  const hostRootA = makeUri(`vscode-remote://ssh-remote+multi${posixA}`);
  const hostRootB = makeUri(`vscode-remote://ssh-remote+multi${posixB}`);
  const companionRootA = makeUri(pathToFileURL(rootA).href);
  const companionRootB = makeUri(pathToFileURL(rootB).href);
  const companionFileA = makeUri(pathToFileURL(fileA).href);
  const companionFileB = makeUri(pathToFileURL(fileB).href);

  const handlers = new Map();
  const companion = loadWebviewModule('remote-extension/src/extension.ts', {
    vscodeMock: {
      Uri: mockUriApi,
      env: { remoteName: 'ssh-remote' },
      languages: {
        getDiagnostics: () => [
          [companionFileA, [{ severity: 0, message: 'err-a', range: { start: { line: 0, character: 0 } } }]],
          [companionFileB, [{ severity: 1, message: 'warn-b', range: { start: { line: 0, character: 0 } } }]],
        ],
      },
      commands: {
        registerCommand: (name, handler) => {
          handlers.set(name, handler);
          return { dispose() {} };
        },
      },
      workspace: {
        workspaceFolders: [{ uri: companionRootA }, { uri: companionRootB }],
        fs: {
          readFile: (u) => fs.promises.readFile(u.fsPath),
          stat: async (u) => {
            const st = await fs.promises.stat(u.fsPath);
            return { type: st.isDirectory() ? 2 : 1, size: st.size, mtime: st.mtimeMs };
          },
        },
        findFiles: async () => [companionFileA, companionFileB],
      },
    },
  });
  companion.activate({ subscriptions: [] });
  t.after(() => companion.deactivate());

  const { RemoteWorkspaceGateway } = loadWebviewModule('extension/src/workspace/remoteWorkspaceGateway.ts', {
    vscodeMock: {
      Uri: mockUriApi,
      env: { remoteName: 'ssh-remote' },
      workspace: { workspaceFolders: [{ uri: hostRootA }, { uri: hostRootB }] },
      commands: {
        executeCommand: async (name, payload) => handlers.get(name)(payload),
      },
    },
  });
  const gateway = new RemoteWorkspaceGateway('ssh-remote');
  const expectedHostA = mockUriApi.joinPath(hostRootA, 'alpha.py').toString();
  const expectedHostB = mockUriApi.joinPath(hostRootB, 'beta.py').toString();

  const files = await gateway.findFiles({ pattern: '**/*.py' });
  assert.deepEqual(files.map((u) => u.toString()), [expectedHostA, expectedHostB]);

  const matches = await gateway.searchText({ text: 'MARKER_MULTI_ROOT', pattern: '**/*.py' });
  assert.deepEqual(matches.map((m) => m.uri), [expectedHostA, expectedHostB]);

  const diagnostics = await gateway.diagnostics();
  assert.deepEqual(diagnostics.map((d) => d.uri), [expectedHostA, expectedHostB]);

  const snap = await gateway.snapshot({
    active_uri: expectedHostA,
    extra_uris: [expectedHostB],
  });
  assert.deepEqual(snap.files.map((f) => f.uri).sort(), [expectedHostA, expectedHostB].sort());
  assert.deepEqual(snap.contents.map((c) => c.uri).sort(), [expectedHostA, expectedHostB].sort());

  assert.equal(await gateway.readText(mockUriApi.joinPath(hostRootB, 'beta.py')), 'MARKER_MULTI_ROOT = "beta"\n');

  // Foreign authority and outside paths must remain rejected
  await assert.rejects(
    gateway.readFile(makeUri(`vscode-remote://ssh-remote+other${posixA}/alpha.py`)),
    /different workspace authority/,
  );
  await assert.rejects(
    gateway.readFile(makeUri(`vscode-remote://ssh-remote+multi${posixB}-outside/x.py`)),
    /outside the active workspace/,
  );
});

test('Batch 3 L1 #2f: SidecarProcessManager handles completed switch during probeHealth, concurrent stop during ensureRunning, and dispose exit hook retention', async (t) => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-l1-races-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  const { manager, SidecarStartInterruptedError } = createSidecarManager(tempRoot);
  t.after(() => manager.dispose());

  // 1. A managed-data switch that finishes COMPLETELY during await probeHealth
  //    must NOT cause ensureRunning() to throw SidecarStartInterruptedError.
  const oldChild = new EventEmitter();
  oldChild.exitCode = null;
  oldChild.signalCode = null;
  oldChild.pid = 41001;
  oldChild.kill = () => {
    oldChild.exitCode = 0;
    oldChild.emit('exit', 0, null);
    return true;
  };
  const newChild = new EventEmitter();
  newChild.exitCode = null;
  newChild.signalCode = null;
  newChild.pid = 41002;
  newChild.kill = () => {
    newChild.exitCode = 0;
    newChild.emit('exit', 0, null);
    return true;
  };

  manager.process = oldChild;
  manager.status = {
    lifecycle: 'ready',
    host: '127.0.0.1',
    port: 34901,
    pid: 41001,
    canStart: true,
    lastHealthcheckAt: new Date(Date.now() - 60_000).toISOString(),
  };

  let releaseProbe;
  let probeEnteredResolve;
  const probeEntered = new Promise((r) => { probeEnteredResolve = r; });
  manager.client = {
    async probeHealth(port) {
      if (port === 34901) {
        probeEnteredResolve();
        await new Promise((r) => { releaseProbe = r; });
        return false;
      }
      return true;
    },
  };
  manager.start = async () => {
    manager.process = newChild;
    manager.status = {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 34902,
      pid: 41002,
      canStart: true,
      lastHealthcheckAt: new Date().toISOString(),
    };
    return manager.status;
  };

  const callerPending = manager.ensureRunning();
  await probeEntered;

  // Complete an entire managed-data switch BEFORE probeHealth resolves!
  await manager.withManagedDataSwitch(async () => {
    await manager.stop();
    await manager.ensureRunningAfterManagedDataSwitch();
  });
  assert.equal(manager.status.port, 34902);
  releaseProbe();
  const callerResult = await callerPending;
  assert.equal(callerResult.lifecycle, 'ready');
  assert.equal(callerResult.port, 34902, 'completed switch during probeHealth must return new ready sidecar');

  // 2. A standalone stop() during probeHealth STILL throws SidecarStartInterruptedError.
  manager.status = {
    ...manager.status,
    lastHealthcheckAt: new Date(Date.now() - 60_000).toISOString(),
  };
  let releaseProbe2;
  let probe2EnteredResolve;
  const probe2Entered = new Promise((r) => { probe2EnteredResolve = r; });
  manager.client = {
    async probeHealth() {
      probe2EnteredResolve();
      await new Promise((r) => { releaseProbe2 = r; });
      return false;
    },
  };
  const caller2Pending = manager.ensureRunning();
  await probe2Entered;
  await manager.stop();
  releaseProbe2();
  await assert.rejects(caller2Pending, (err) => err instanceof SidecarStartInterruptedError);

  // 3. ensureRunning() arriving while stop() is actively terminating a child
  //    must NOT return cached 'ready' for the dying child.
  const slowChild = new EventEmitter();
  slowChild.exitCode = null;
  slowChild.signalCode = null;
  slowChild.pid = 41003;
  let finishSlowExit;
  slowChild.kill = () => {
    finishSlowExit = () => {
      slowChild.exitCode = 0;
      slowChild.emit('exit', 0, null);
    };
    return true;
  };
  manager.process = slowChild;
  manager.status = {
    lifecycle: 'ready',
    host: '127.0.0.1',
    port: 34903,
    pid: 41003,
    canStart: true,
    lastHealthcheckAt: new Date().toISOString(),
  };
  let replacementStarted = false;
  manager.start = async () => {
    replacementStarted = true;
    manager.status = {
      lifecycle: 'ready',
      host: '127.0.0.1',
      port: 34904,
      pid: 41004,
      canStart: true,
      lastHealthcheckAt: new Date().toISOString(),
    };
    return manager.status;
  };

  const stopPending = manager.stop();
  const ensureDuringStop = manager.ensureRunning();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(replacementStarted, false, 'must wait for termination before starting replacement');
  finishSlowExit();
  await stopPending;
  const afterStopStatus = await ensureDuringStop;
  assert.equal(afterStopStatus.port, 34904);

  // 4. dispose() keeps the synchronous process 'exit' hook armed while a live
  //    child is shutting down asynchronously, and removes it once stopped.
  const disposeManager = createSidecarManager(tempRoot).manager;
  const liveChild = new EventEmitter();
  liveChild.exitCode = null;
  liveChild.signalCode = null;
  liveChild.pid = 41005;
  let releaseLiveExit;
  liveChild.kill = () => {
    releaseLiveExit = () => {
      liveChild.exitCode = 0;
      liveChild.emit('exit', 0, null);
    };
    return true;
  };
  disposeManager.process = liveChild;
  disposeManager.ensureHostExitHook();
  const listenersBeforeDispose = process.listeners('exit').includes(disposeManager.handleHostProcessExit);
  assert.equal(listenersBeforeDispose, true);
  disposeManager.dispose();
  assert.equal(
    process.listeners('exit').includes(disposeManager.handleHostProcessExit),
    true,
    'dispose() must keep exit hook armed while live child is still shutting down',
  );
  releaseLiveExit();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    process.listeners('exit').includes(disposeManager.handleHostProcessExit),
    false,
    'exit hook must be removed once child exits',
  );

  // 5. launchCandidate interrupted by stop() when terminateChild returns false (!didExit)
  //    must NOT clear this.process or report lifecycle=stopped.
  const stuckManager = createSidecarManager(tempRoot).manager;
  t.after(() => {
    stuckManager.process = undefined;
    stuckManager.dispose();
  });
  const freePort = await getUnboundPort();
  stuckManager.terminateChild = async () => false;
  stuckManager.waitForHealth = async () => {
    stuckManager.requestedStops += 1;
    throw new Error('interrupted health wait');
  };
  await assert.rejects(
    stuckManager.launchCandidate(
      {
        label: 'stuck-on-interrupt',
        command: process.execPath,
        args: ['-e', 'setTimeout(()=>{}, 30000)'],
        cwd: tempRoot,
      },
      freePort,
      stuckManager.requestedStops,
    ),
    /failed to stop after interruption/i,
  );
  assert.ok(stuckManager.process, 'must keep live child reference when !didExit');
  assert.equal(stuckManager.getStatus().lifecycle, 'error');
  // Clean up the real spawned node child from test #5
  const realChild = stuckManager.process;
  if (realChild && realChild.pid) {
    try { process.kill(-realChild.pid, 'SIGKILL'); } catch { try { realChild.kill('SIGKILL'); } catch {} }
  }
});

test('Batch 3 L1 #3c: fetchSSE and openEventStream stop immediately on abort even with buffered multi-event chunks', async (t) => {
  const { SidecarHttpClient, SidecarRequestAbortedError } = require(httpClientModulePath);
  for (const mode of ['fetchSSE', 'openEventStream']) {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('event: chunk\ndata: {"n":1}\n\nevent: chunk\ndata: {"n":2}\n\n');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address();

    const client = new SidecarHttpClient();
    const tracked = createTrackedAbortController();
    const seen = [];
    const gen =
      mode === 'fetchSSE'
        ? client.fetchSSE(port, '/stream', {}, { signal: tracked.signal })
        : client.openEventStream(port, '/events', { signal: tracked.signal });

    await assert.rejects(
      async () => {
        for await (const ev of gen) {
          seen.push(JSON.parse(ev.data).n);
          tracked.abort();
        }
      },
      (err) => err instanceof SidecarRequestAbortedError,
    );
    assert.deepEqual(seen, [1], `${mode} must not yield buffered event #2 after abort`);
    assert.equal(tracked.activeListeners, 0);
  }
});

test('Batch 3 L1 #4b: sendStreamMessageCommand does not clobber an in-flight trainingGenerateCardCommand before isStreaming flips', async () => {
  const Module = require('node:module');
  const { createDefaultBootstrapData } = require(workbenchDataModulePath);
  const vscodeMock = {
    commands: { async executeCommand() { return undefined; } },
    window: {},
    workspace: { getConfiguration: () => ({ get: () => undefined }) },
    languages: { getDiagnostics: () => [] },
  };
  const { trainingGenerateCardCommand } = loadWithVscodeMock(trainingCommandsModulePath, vscodeMock);
  const origLoad = Module._load;
  let sendStreamMessageCommand;
  Module._load = function patched(request, parent, isMain) {
    if (request === 'vscode') return vscodeMock;
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    ({ sendStreamMessageCommand } = require(sessionStreamingModulePath));
  } finally {
    Module._load = origLoad;
  }

  let releaseApiKey;
  let apiKeyEntered;
  const apiKeyGate = new Promise((r) => { apiKeyEntered = r; });
  const apiKeyHold = new Promise((r) => { releaseApiKey = r; });
  let streamingState = { isStreaming: false, streamedContent: '', streamMessageId: undefined, streamError: undefined };
  const bootstrap = createDefaultBootstrapData(
    { trusted: true, workspaceFolder: '/tmp/ws-train-live' },
    {
      name: 'Local',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKeyRef: 'trainer.default',
      model: 'demo-model',
      capabilities: { chat: true, responses: true, vision: false, embeddings: false, tools: true, jsonSchema: false, streaming: true },
    },
    { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
  );
  bootstrap.providerConfig.configured = true;
  bootstrap.providerConfig.apiKeyConfigured = true;
  const context = {
    providerStore: {
      getConfig: () => ({ name: 'Local', baseUrl: 'http://127.0.0.1:1234/v1', apiKeyRef: 'trainer.default', model: 'demo-model' }),
      getApiKey: async () => {
        apiKeyEntered();
        await apiKeyHold;
        return 'sk-test';
      },
      getModelCache: () => undefined,
      isModelCacheFresh: () => false,
      isModelCacheCompatible: () => false,
      saveModelCache: async () => undefined,
    },
    trustGuard: { ensureTrusted: async () => true },
    sidecarManager: {
      getStatus: () => ({ lifecycle: 'ready', port: 34891 }),
      ensureRunning: async () => ({ lifecycle: 'ready', port: 34891 }),
    },
    sidecarClient: {
      async postJson() { return { ok: true }; },
      async getJson() { return { memory: { workspace: { workspace_id: '/tmp/ws-train-live' } } }; },
      async *fetchSSE() {
        yield {
          event: 'complete',
          data: JSON.stringify({ response: { card: { card_id: 'card-1', card_type: 'practice' }, score: 0.9, success: true } }),
        };
      },
    },
    patchWorkbenchData: async () => undefined,
    outputChannel: { appendLine() {} },
    workbench: { syncState: async () => undefined, postMessage: async () => undefined },
    getStreamingState: () => streamingState,
    setStreamingState: async (next) => { streamingState = { ...next }; },
    getHostState: () => ({
      workspace: { trusted: true, workspaceFolder: '/tmp/ws-train-live', recentFiles: [], recentEditedFiles: [] },
      sidecar: { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
      bootstrap,
    }),
    getSessionId: () => 'sess-1',
    setSessionId: async () => undefined,
  };

  const trainPending = trainingGenerateCardCommand(context, { source: 'conversation', cardType: 'practice' });
  await apiKeyGate;
  // isStreaming is STILL false while awaiting getApiKey(), yet Coach must be blocked!
  assert.equal(context.getStreamingState().isStreaming, false);
  const coachBlocked = await sendStreamMessageCommand(context, { text: 'Race coach during card setup' });
  assert.equal(coachBlocked.ok, false);

  releaseApiKey();
  const trainRes = await trainPending;
  assert.equal(trainRes.ok, true);
});

test('Batch 3 L1 #5b: openResourceCommand prefers local LibraryRoot over identically named remote file and never leaks local homedir into remote stat', async (t) => {
  const { createDefaultBootstrapData } = require(workbenchDataModulePath);
  const localLibraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-b3-lib-prio-'));
  t.after(() => fs.rmSync(localLibraryRoot, { recursive: true, force: true }));
  const localSandboxReadme = path.join(localLibraryRoot, 'sandbox', 'README.md');
  fs.mkdirSync(path.dirname(localSandboxReadme), { recursive: true });
  fs.writeFileSync(localSandboxReadme, '# Local Sandbox Copy\n', 'utf8');

  const executedCommands = [];
  const remoteStatUris = [];
  const remoteFolderUri = makeUri('vscode-remote://ssh-remote+box/srv/remote-repo');
  const vscodeMock = {
    Uri: mockUriApi,
    Range: class Range {
      constructor(sl, sc, el, ec) {
        this.start = { line: sl, character: sc };
        this.end = { line: el, character: ec };
      }
    },
    commands: { async executeCommand(...args) { executedCommands.push(args); } },
    workspace: { workspaceFolders: [{ uri: remoteFolderUri }] },
  };
  const { openResourceCommand } = loadWithVscodeMock(resourceCommandsModulePath, vscodeMock);
  const bootstrap = createDefaultBootstrapData(
    { trusted: true, workspaceFolder: '/srv/remote-repo' },
    undefined,
    { lifecycle: 'ready', host: '127.0.0.1', port: 34891, canStart: true },
  );
  bootstrap.memory.sandboxState = {
    ...(bootstrap.memory.sandboxState ?? {}),
    rootPath: localLibraryRoot,
    sandboxRootPath: path.join(localLibraryRoot, 'sandbox'),
    workspaceRootPath: '/srv/remote-repo',
  };
  bootstrap.resources = [
    {
      id: 'res-collision',
      title: 'Sandbox README',
      kind: 'markdown',
      status: 'ready',
      summary: 'Sandbox README whose relative path also exists on remote',
      sandboxPath: 'README.md',
    },
    {
      id: 'res-tilde',
      title: 'Tilde Path',
      kind: 'markdown',
      status: 'ready',
      summary: 'Nonexistent tilde path must not leak local homedir to remote',
      source: '~/definitely-does-not-exist-trainer-l1.md',
    },
  ];
  const context = {
    trainerWorkspace: { getRoot: () => localLibraryRoot },
    workspaceGateway: {
      async stat(uri) {
        remoteStatUris.push(uri.toString());
        if (uri.toString() === 'vscode-remote://ssh-remote+box/srv/remote-repo/README.md') {
          return { uri: uri.toString(), type: 1, size: 64, mtime: 1 };
        }
        throw new Error('ENOENT remote');
      },
    },
    getHostState: () => ({
      bootstrap,
      workspace: { trusted: true, isRemoteWorkspace: true, remoteName: 'ssh-remote', workspaceFolder: '/srv/remote-repo' },
    }),
    getSessionId: () => 'sess-remote',
  };

  const res = await openResourceCommand(context, { resourceId: 'res-collision' });
  assert.equal(res.ok, true, res.message);
  assert.equal(executedCommands[0][1].scheme, 'file');
  assert.equal(executedCommands[0][1].fsPath, localSandboxReadme);
  assert.equal(remoteStatUris.length, 0, 'library-managed sandboxPath must open locally without probing remote');

  const tildeRes = await openResourceCommand(context, { resourceId: 'res-tilde' });
  assert.equal(tildeRes.ok, false);
  assert.equal(
    remoteStatUris.some((u) => u.includes(os.homedir().replace(/\\/g, '/'))),
    false,
    'resolveRemoteResourceUri must never expand ~ with local os.homedir()',
  );
});

test('Batch 3 L1 #6d: RemoteWorkspaceGateway handles aliased secondary multi-root via workspace_uris and legacy companion without Uri.file OS drift', async () => {
  // 1. Companion advertises aliased secondary workspace folder via workspace_uris
  const hostA = makeUri('vscode-remote://ssh-remote+alias/srv/a');
  const hostB = makeUri('vscode-remote://ssh-remote+alias/srv/b');
  const seenCompanionUris = [];
  const { RemoteWorkspaceGateway } = loadWebviewModule('extension/src/workspace/remoteWorkspaceGateway.ts', {
    vscodeMock: {
      Uri: mockUriApi,
      env: { remoteName: 'ssh-remote' },
      workspace: { workspaceFolders: [{ uri: hostA }, { uri: hostB }] },
      commands: {
        async executeCommand(name, payload) {
          if (name === 'trainer.remote.capabilities') {
            return {
              protocol_version: 2,
              available: true,
              workspace_uri: 'file:///srv/a',
              workspace_uris: ['file:///srv/a', 'file:///real/storage/b'],
              capabilities: { read_file: true, find_files: true },
            };
          }
          if (payload.operation === 'find_files') {
            return { ok: true, files: ['file:///srv/a/x.py', 'file:///real/storage/b/y.py'] };
          }
          if (payload.operation === 'read_file') {
            seenCompanionUris.push(payload.uri);
            return { ok: true, content_base64: Buffer.from('ok').toString('base64') };
          }
          throw new Error(`Unexpected op ${payload.operation}`);
        },
      },
    },
  });
  const gateway = new RemoteWorkspaceGateway('ssh-remote');
  const files = await gateway.findFiles({ pattern: '**/*.py' });
  assert.deepEqual(
    files.map((u) => u.toString()),
    ['vscode-remote://ssh-remote+alias/srv/a/x.py', 'vscode-remote://ssh-remote+alias/srv/b/y.py'],
  );
  await gateway.readText(makeUri('vscode-remote://ssh-remote+alias/srv/b/y.py'));
  assert.deepEqual(seenCompanionUris, ['file:///real/storage/b/y.py']);

  // 2. Legacy companion without workspace_uris and mock Uri without .with() still derives
  //    secondary file:///srv/b cleanly via Uri.parse without calling Uri.file().
  let uriFileCalled = false;
  const legacyUriApi = {
    parse: (value) => {
      const parsed = new URL(value);
      return {
        scheme: parsed.protocol.slice(0, -1),
        authority: decodeURIComponent(parsed.host),
        path: decodeURIComponent(parsed.pathname),
        fsPath: decodeURIComponent(parsed.pathname),
        toString: () => parsed.href,
      };
    },
    file: () => {
      uriFileCalled = true;
      throw new Error('Uri.file must not be used for remote secondary folders');
    },
    joinPath: (base, rel) =>
      legacyUriApi.parse(`${base.scheme}://${base.authority}${path.posix.join(base.path, rel)}`),
  };
  const { RemoteWorkspaceGateway: LegacyGateway } = loadWebviewModule(
    'extension/src/workspace/remoteWorkspaceGateway.ts',
    {
      vscodeMock: {
        Uri: legacyUriApi,
        env: { remoteName: 'ssh-remote' },
        workspace: { workspaceFolders: [{ uri: legacyUriApi.parse('vscode-remote://ssh-remote+old/srv/a') }, { uri: legacyUriApi.parse('vscode-remote://ssh-remote+old/srv/b') }] },
        commands: {
          async executeCommand(name, payload) {
            if (name === 'trainer.remote.capabilities') {
              return { protocol_version: 2, available: true, workspace_uri: 'file:///srv/a', capabilities: { find_files: true } };
            }
            if (payload.operation === 'find_files') {
              return { ok: true, files: ['file:///srv/b/z.py'] };
            }
            throw new Error(`Unexpected op ${payload.operation}`);
          },
        },
      },
    },
  );
  const legacyFiles = await new LegacyGateway('ssh-remote').findFiles({ pattern: '**/*.py' });
  assert.equal(uriFileCalled, false);
  assert.deepEqual(legacyFiles.map((u) => u.toString()), ['vscode-remote://ssh-remote+old/srv/b/z.py']);
});
