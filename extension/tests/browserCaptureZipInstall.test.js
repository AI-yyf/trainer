'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { loadWithVscodeMock } = require('./helpers/loadWithVscodeMock');

const distExtRoot = path.resolve(__dirname, '..', 'dist', 'extension', 'src');
const installBundlePath = path.join(distExtRoot, 'browserCapture', 'installBundle.js');
const hostCopyPath = path.join(distExtRoot, 'browserCapture', 'hostCopy.js');
const commandsPath = path.join(distExtRoot, 'commands', 'browserCaptureCommands.js');

const LOCALES = ['zh-CN', 'en-US', 'es-ES', 'fr-FR', 'de-DE', 'ja-JP', 'ko-KR', 'pt-BR'];

function writeFile(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content);
}

function createTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-zip-install-'));
}

function createSampleBundle(rootDir) {
  writeFile(
    path.join(rootDir, 'manifest.json'),
    JSON.stringify({ manifest_version: 3, name: 'Trainer Capture', version: '1.6.5' }, null, 2),
  );
  writeFile(path.join(rootDir, 'background.js'), '// service worker\n');
  writeFile(path.join(rootDir, 'shared.js'), '// shared\n');
  writeFile(path.join(rootDir, 'popup', 'popup.html'), '<!doctype html><html></html>\n');
  writeFile(path.join(rootDir, 'sidepanel', 'sidepanel.html'), '<!doctype html><div>Sidepanel</div>\n');
  writeFile(path.join(rootDir, '_locales', 'zh', 'messages.json'), '{"appName":{"message":"Trainer 扩展"}}\n');
  writeFile(path.join(rootDir, 'icons', 'icon16.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  writeFile(
    path.join(rootDir, 'trainer-browser-capture.json'),
    JSON.stringify({ schemaVersion: 1, name: 'trainer-capture', version: '1.6.5', fileCount: 7 }),
  );
}

/**
 * Minimal PKZIP central-directory parser + inflate verifier so tests validate
 * the exact binary archive bytes without relying on external CLI binaries.
 */
function parseAndInflateZip(buffer) {
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, 'ZIP must contain an End of Central Directory signature');

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  assert.equal(centralOffset + centralSize, eocdOffset, 'Central directory must end at EOCD');

  const entries = [];
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    assert.equal(buffer.readUInt32LE(cursor), 0x02014b50, 'Central header signature mismatch');
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    cursor += 46 + nameLen + extraLen + commentLen;

    assert.equal(buffer.readUInt32LE(localOffset), 0x04034b50, `Local header signature mismatch for ${name}`);
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const rawCompressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const inflated = method === 8 ? zlib.inflateRawSync(rawCompressed) : rawCompressed;
    assert.equal(inflated.length, uncompressedSize, `Uncompressed length mismatch for ${name}`);
    entries.push({ name, flags, method, data: inflated });
  }
  return entries;
}

test('resolveCaptureZipPath and resolveInstalledCaptureZipPath place the archive beside the unpacked directory', () => {
  const { resolveCaptureZipPath, resolveInstalledCaptureZipPath } = loadWithVscodeMock(installBundlePath, {});
  assert.equal(
    resolveInstalledCaptureZipPath('/home/trainer'),
    path.join('/home/trainer', '.trainer', 'trainer-browser-capture.zip'),
  );
  assert.equal(
    resolveCaptureZipPath(path.join('/home/trainer', '.trainer', 'browser-capture')),
    path.join('/home/trainer', '.trainer', 'trainer-browser-capture.zip'),
  );
});

test('packageCaptureBundleZip writes a valid PKZIP archive with manifest.json first, bootstrap-pair.json included, and junk excluded', () => {
  const {
    installCaptureBundle,
    packageCaptureBundleZip,
    writeBootstrapPairSeed,
    CaptureBundleSourceError,
  } = loadWithVscodeMock(installBundlePath, {});
  const tempRoot = createTempRoot();
  try {
    const sourceDir = path.join(tempRoot, 'vsix-bundle');
    const targetDir = path.join(tempRoot, 'home', '.trainer', 'browser-capture');
    createSampleBundle(sourceDir);
    writeFile(path.join(sourceDir, '.DS_Store'), 'junk');
    writeFile(path.join(sourceDir, '._appledouble'), 'junk');
    writeFile(path.join(sourceDir, 'stray.zip'), 'nested-zip');

    installCaptureBundle({ sourceDir, targetDir });
    const seed = {
      schemaVersion: 1,
      code: 'BOOT-987654',
      baseUrl: 'http://127.0.0.1:34891',
      workspaceId: 'ws-zip-test',
      workspaceName: 'Trainer',
      issuedAt: Date.now(),
      expiresAt: Date.now() + 600_000,
    };
    writeFile(path.join(targetDir, 'browser-home.json'), JSON.stringify({ baseUrl: 'http://127.0.0.1:34880' }));
    writeBootstrapPairSeed(targetDir, seed);

    const packed = packageCaptureBundleZip({ sourceDir: targetDir });
    assert.equal(packed.zipPath, path.join(tempRoot, 'home', '.trainer', 'trainer-browser-capture.zip'));
    assert.equal(fs.existsSync(packed.zipPath), true);
    assert.ok(packed.byteLength > 200);

    if (process.platform !== 'win32') {
      const mode = fs.statSync(packed.zipPath).mode & 0o777;
      assert.equal(mode, 0o600, 'ZIP containing single-use handshake must be owner-only (0o600)');
    }

    const entries = parseAndInflateZip(fs.readFileSync(packed.zipPath));
    assert.equal(entries.length, packed.fileCount);
    assert.equal(entries[0].name, 'manifest.json', 'manifest.json should be the first archive entry at root');

    const byName = new Map(entries.map((entry) => [entry.name, entry]));
    assert.ok(byName.has('background.js'));
    assert.ok(byName.has('sidepanel/sidepanel.html'));
    assert.ok(byName.has('_locales/zh/messages.json'));
    assert.ok(byName.has('icons/icon16.png'));
    assert.ok(byName.has('bootstrap-pair.json'), 'pre-seeded handshake must be packaged inside the ZIP');
    assert.equal(
      byName.has('browser-home.json'),
      false,
      'stale standalone browser-home.json must not be packaged into VS Code Desktop ZIP by default',
    );
    assert.equal(byName.has('.DS_Store'), false);
    assert.equal(byName.has('._appledouble'), false);
    assert.equal(byName.has('stray.zip'), false);

    const packagedSeed = JSON.parse(byName.get('bootstrap-pair.json').data.toString('utf8'));
    assert.equal(packagedSeed.code, 'BOOT-987654');
    assert.equal(packagedSeed.workspaceId, 'ws-zip-test');
    assert.deepEqual(
      byName.get('icons/icon16.png').data,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    // Missing manifest fails closed.
    const emptyDir = path.join(tempRoot, 'no-manifest');
    fs.mkdirSync(emptyDir, { recursive: true });
    assert.throws(
      () => packageCaptureBundleZip({ sourceDir: emptyDir, zipPath: path.join(tempRoot, 'bad.zip') }),
      (error) => error instanceof CaptureBundleSourceError,
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('buildCaptureZipBuffer rejects path traversal and duplicate entries', () => {
  const { buildCaptureZipBuffer } = loadWithVscodeMock(installBundlePath, {});
  assert.throws(
    () => buildCaptureZipBuffer([{ name: '../escape.js', data: Buffer.from('x') }]),
    /Invalid or duplicate ZIP entry path/,
  );
  assert.throws(
    () =>
      buildCaptureZipBuffer([
        { name: 'manifest.json', data: Buffer.from('{}') },
        { name: 'manifest.json', data: Buffer.from('{}') },
      ]),
    /Invalid or duplicate ZIP entry path/,
  );
});

test('resolveRevealFileCommand and revealCaptureZip highlight the ZIP per OS and degrade gracefully', () => {
  const { resolveRevealFileCommand, revealCaptureZip } = loadWithVscodeMock(installBundlePath, {});
  assert.deepEqual(
    resolveRevealFileCommand('/Users/alice/.trainer/trainer-browser-capture.zip', 'darwin'),
    { command: 'open', args: ['-R', '/Users/alice/.trainer/trainer-browser-capture.zip'] },
  );
  assert.deepEqual(
    resolveRevealFileCommand('C:\\Users\\alice\\.trainer\\trainer-browser-capture.zip', 'win32'),
    { command: 'explorer', args: ['/select,C:\\Users\\alice\\.trainer\\trainer-browser-capture.zip'] },
  );
  assert.deepEqual(
    resolveRevealFileCommand('/home/alice/.trainer/trainer-browser-capture.zip', 'linux'),
    { command: 'xdg-open', args: ['/home/alice/.trainer'] },
  );

  const spawned = [];
  const ok = revealCaptureZip('/tmp/trainer-browser-capture.zip', {
    platform: 'darwin',
    spawnFn: (command, args, options) => {
      spawned.push({ command, args, options });
      return { unref() {} };
    },
  });
  assert.deepEqual(ok, {
    command: 'open',
    args: ['-R', '/tmp/trainer-browser-capture.zip'],
    spawned: true,
  });
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].options.detached, true);

  const failed = revealCaptureZip('/tmp/trainer-browser-capture.zip', {
    platform: 'linux',
    spawnFn: () => {
      throw new Error('xdg-open missing');
    },
  });
  assert.equal(failed.spawned, false);
});

test('ZIP install copy and drag-and-drop guide exist in all eight languages without unresolved placeholders', () => {
  const { captureInstallGuide } = loadWithVscodeMock(installBundlePath, {});
  const { browserCaptureHostCopyTable } = loadWithVscodeMock(hostCopyPath, {});
  const zipKeys = [
    'installStepDragZip',
    'installZipFallback',
    'revealZipFile',
    'copyZipPath',
    'installZipSucceeded',
    'installForBrowserDone',
  ];

  for (const locale of LOCALES) {
    const table = browserCaptureHostCopyTable[locale];
    for (const key of zipKeys) {
      assert.ok(typeof table[key] === 'string' && table[key].length > 0, `${locale}.${key} must be populated`);
    }
    const guide = captureInstallGuide({
      targetDir: '/home/trainer/.trainer/browser-capture',
      zipPath: '/home/trainer/.trainer/trainer-browser-capture.zip',
      version: '1.6.5',
      language: locale,
    });
    assert.ok(guide.includes('chrome://extensions'), `${locale} guide must name chrome://extensions`);
    assert.ok(guide.includes('trainer-browser-capture.zip'), `${locale} guide must name the .zip path`);
    assert.ok(guide.includes('/home/trainer/.trainer/browser-capture'), `${locale} guide must keep unpacked fallback`);
    assert.equal(/\{[a-zA-Z]+\}/.test(guide), false, `${locale} guide must have no unresolved placeholders`);
  }
});

test('installBrowserCaptureCommand stages files, seeds handshake, builds ZIP, reveals it, and notifies webview', async () => {
  const tempRoot = createTempRoot();
  const prevInstallDir = process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
  try {
    const extensionRoot = path.join(tempRoot, 'vsix');
    createSampleBundle(path.join(extensionRoot, 'browser-capture'));
    const installDir = path.join(tempRoot, 'user-home', '.trainer', 'browser-capture');
    process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = installDir;

    const spawned = [];
    const messages = [];
    const clipboardWrites = [];
    const webviewMessages = [];

    const vscodeMock = {
      Uri: {
        joinPath(base, ...segments) {
          return { fsPath: path.join(base.fsPath, ...segments) };
        },
      },
      window: {
        showInformationMessage: async (message, ...actions) => {
          messages.push({ message, actions });
          return undefined;
        },
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        showQuickPick: async () => undefined,
      },
      env: {
        language: 'zh-CN',
        clipboard: {
          writeText: async (text) => {
            clipboardWrites.push(text);
          },
        },
      },
      commands: {
        registerCommand: () => ({ dispose() {} }),
        executeCommand: async () => undefined,
      },
      workspace: { isTrusted: true },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === 'node:child_process' || request === 'child_process') {
        return {
          spawn(command, args, options) {
            spawned.push({ command, args, options });
            return { unref() {} };
          },
          spawnSync() {
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    let commandsMod;
    try {
      commandsMod = loadWithVscodeMock(commandsPath, vscodeMock);
    } finally {
      Module._load = originalLoad;
    }

    const expectedZipPath = path.join(tempRoot, 'user-home', '.trainer', 'trainer-browser-capture.zip');
    const result = await commandsMod.installBrowserCaptureCommand({
      extensionContext: {
        extensionUri: { fsPath: extensionRoot },
        subscriptions: [],
      },
      outputChannel: { appendLine() {} },
      sidecarManager: {
        ensureRunning: async () => ({ lifecycle: 'ready', port: 34891 }),
        getStatus: () => ({ lifecycle: 'ready', port: 34891 }),
      },
      sidecarClient: {},
      browserCapture: {
        pairing: {
          issueBootstrapToken: async () => ({
            code: 'ZIP-TOKEN-42',
            expiresAt: Date.now() + 600_000,
          }),
        },
      },
      getHostState: () => ({
        workspace: { workspaceFolder: '/tmp/demo-project', workspaceId: 'ws-demo' },
        bootstrap: { workspaceId: 'ws-demo', workspaceName: 'Demo Project' },
      }),
      workbench: {
        postMessage: async (msg) => {
          webviewMessages.push(msg);
        },
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.data.zipPath, expectedZipPath);
    assert.equal(result.data.zipFileName, 'trainer-browser-capture.zip');
    assert.equal(result.data.targetDir, installDir);
    assert.equal(result.data.handshakeSeeded, true);
    assert.equal(fs.existsSync(expectedZipPath), true);

    // Verify the produced archive contains both manifest.json and the live bootstrap seed.
    const zipEntries = parseAndInflateZip(fs.readFileSync(expectedZipPath));
    const entryMap = new Map(zipEntries.map((entry) => [entry.name, entry]));
    assert.equal(zipEntries[0].name, 'manifest.json');
    const seedInZip = JSON.parse(entryMap.get('bootstrap-pair.json').data.toString('utf8'));
    assert.equal(seedInZip.code, 'ZIP-TOKEN-42');
    assert.equal(seedInZip.baseUrl, 'http://127.0.0.1:34891');

    // Verify OS file manager revealed the ZIP file (and primary browser extensions page auto-opened when present).
    const revealCall = spawned.find((call) =>
      process.platform === 'darwin'
        ? call.command === 'open' && call.args[0] === '-R' && call.args[1] === expectedZipPath
        : process.platform === 'win32'
          ? call.command === 'explorer' && call.args[0] === `/select,${expectedZipPath}`
          : call.command === 'xdg-open' && call.args[0] === path.dirname(expectedZipPath),
    );
    assert.ok(revealCall, 'must spawn OS file manager revealing the generated ZIP file');

    assert.deepEqual(clipboardWrites, [expectedZipPath]);
    assert.equal(messages.length, 1);
    assert.ok(messages[0].message.includes(expectedZipPath));
    assert.equal(messages[0].actions.length, 3);

    assert.equal(webviewMessages.length, 1);
    assert.equal(webviewMessages[0].type, 'browserCapture/installResult');
    assert.equal(webviewMessages[0].payload.ok, true);
    assert.equal(webviewMessages[0].payload.zipPath, expectedZipPath);
    assert.equal(webviewMessages[0].payload.zipFileName, 'trainer-browser-capture.zip');
    assert.equal(webviewMessages[0].payload.handshakeSeeded, true);
  } finally {
    if (prevInstallDir === undefined) {
      delete process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
    } else {
      process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = prevInstallDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('installBrowserCaptureForBrowserCommand opens the picked browser extensions page and reveals the ZIP archive', async () => {
  const tempRoot = createTempRoot();
  const prevInstallDir = process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
  try {
    const extensionRoot = path.join(tempRoot, 'vsix');
    createSampleBundle(path.join(extensionRoot, 'browser-capture'));
    const installDir = path.join(tempRoot, 'user-home', '.trainer', 'browser-capture');
    process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = installDir;

    const spawned = [];
    const messages = [];
    const webviewMessages = [];

    const vscodeMock = {
      Uri: {
        joinPath(base, ...segments) {
          return { fsPath: path.join(base.fsPath, ...segments) };
        },
      },
      window: {
        showInformationMessage: async (message, ...actions) => {
          messages.push({ message, actions });
          return undefined;
        },
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        showQuickPick: async (items) => items[0],
      },
      env: {
        language: 'en-US',
        clipboard: { writeText: async () => undefined },
      },
      commands: {
        registerCommand: () => ({ dispose() {} }),
        executeCommand: async () => undefined,
      },
      workspace: { isTrusted: true },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === 'node:child_process' || request === 'child_process') {
        return {
          spawn(command, args, options) {
            spawned.push({ command, args, options });
            return { unref() {} };
          },
          spawnSync() {
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      }
      if (request === '../browserCapture/browserLauncher') {
        const real = originalLoad.call(this, request, parent, isMain);
        return {
          ...real,
          detectChromiumBrowsers: () => [
            {
              id: 'chrome',
              label: 'Google Chrome',
              extensionsUrl: 'chrome://extensions',
              launchTarget: 'Google Chrome',
              launchKind: 'mac-app',
            },
          ],
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    let commandsMod;
    try {
      commandsMod = loadWithVscodeMock(commandsPath, vscodeMock);
    } finally {
      Module._load = originalLoad;
    }

    const expectedZipPath = path.join(tempRoot, 'user-home', '.trainer', 'trainer-browser-capture.zip');
    const result = await commandsMod.installBrowserCaptureForBrowserCommand({
      extensionContext: {
        extensionUri: { fsPath: extensionRoot },
        subscriptions: [],
      },
      outputChannel: { appendLine() {} },
      sidecarManager: {
        ensureRunning: async () => ({ lifecycle: 'ready', port: 34891 }),
        getStatus: () => ({ lifecycle: 'ready', port: 34891 }),
      },
      sidecarClient: {},
      browserCapture: {
        pairing: {
          issueBootstrapToken: async () => ({
            code: 'BROWSER-ZIP-99',
            expiresAt: Date.now() + 600_000,
          }),
        },
      },
      getHostState: () => ({
        workspace: { workspaceFolder: '/tmp/demo-project', workspaceId: 'ws-demo' },
        bootstrap: { workspaceId: 'ws-demo', workspaceName: 'Demo Project' },
      }),
      workbench: {
        postMessage: async (msg) => {
          webviewMessages.push(msg);
        },
      },
    });

    assert.equal(result.ok, true);
    assert.equal(result.data.browser, 'chrome');
    assert.equal(result.data.zipPath, expectedZipPath);
    assert.equal(fs.existsSync(expectedZipPath), true);
    assert.equal(spawned.length, 2, 'must spawn browser extensions page AND OS file revealer');
    assert.ok(spawned[0].args.includes('chrome://extensions'));
    assert.ok(messages[0].message.includes(expectedZipPath));
    assert.equal(webviewMessages[0].type, 'browserCapture/installResult');
    assert.equal(webviewMessages[0].payload.zipPath, expectedZipPath);
  } finally {
    if (prevInstallDir === undefined) {
      delete process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
    } else {
      process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = prevInstallDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('resolveCaptureZipOutputPath defaults to Desktop, falls back to Downloads then .trainer, and isolates tests', () => {
  const { resolveCaptureZipOutputPath } = loadWithVscodeMock(installBundlePath, {});
  const tempRoot = createTempRoot();
  try {
    const fakeHome = path.join(tempRoot, 'home');
    const targetDir = path.join(fakeHome, '.trainer', 'browser-capture');
    fs.mkdirSync(path.join(fakeHome, 'Desktop'), { recursive: true });
    fs.mkdirSync(path.join(fakeHome, 'Downloads'), { recursive: true });

    assert.equal(
      resolveCaptureZipOutputPath({ targetDir, homeDir: fakeHome, env: {} }),
      path.join(fakeHome, 'Desktop', 'trainer-browser-capture.zip'),
    );

    fs.rmSync(path.join(fakeHome, 'Desktop'), { recursive: true, force: true });
    assert.equal(
      resolveCaptureZipOutputPath({ targetDir, homeDir: fakeHome, env: {} }),
      path.join(fakeHome, 'Downloads', 'trainer-browser-capture.zip'),
    );

    fs.rmSync(path.join(fakeHome, 'Downloads'), { recursive: true, force: true });
    assert.equal(
      resolveCaptureZipOutputPath({ targetDir, homeDir: fakeHome, env: {} }),
      path.join(fakeHome, '.trainer', 'trainer-browser-capture.zip'),
    );

    // Test override isolates zip next to targetDir even when Desktop exists.
    fs.mkdirSync(path.join(fakeHome, 'Desktop'), { recursive: true });
    assert.equal(
      resolveCaptureZipOutputPath({
        targetDir,
        homeDir: fakeHome,
        env: { TRAINER_BROWSER_CAPTURE_INSTALL_DIR: targetDir },
      }),
      path.join(fakeHome, '.trainer', 'trainer-browser-capture.zip'),
    );

    // Explicit ZIP path override works and rejects relative paths.
    const customZip = path.join(tempRoot, 'custom', 'ext.zip');
    assert.equal(
      resolveCaptureZipOutputPath({
        targetDir,
        homeDir: fakeHome,
        env: { TRAINER_BROWSER_CAPTURE_ZIP_PATH: customZip },
      }),
      customZip,
    );
    assert.throws(
      () =>
        resolveCaptureZipOutputPath({
          targetDir,
          homeDir: fakeHome,
          env: { TRAINER_BROWSER_CAPTURE_ZIP_PATH: 'relative.zip' },
        }),
      /must be an absolute \.zip path/,
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('packageCaptureBundleZip base cache splices rotated bootstrap seeds and invalidates when static files change', () => {
  const { installCaptureBundle, packageCaptureBundleZip, writeBootstrapPairSeed } =
    loadWithVscodeMock(installBundlePath, {});
  const tempRoot = createTempRoot();
  try {
    const sourceDir = path.join(tempRoot, 'vsix-bundle');
    const targetDir = path.join(tempRoot, 'home', '.trainer', 'browser-capture');
    createSampleBundle(sourceDir);
    installCaptureBundle({ sourceDir, targetDir });

    writeBootstrapPairSeed(targetDir, {
      schemaVersion: 1,
      code: 'SEED-FIRST',
      baseUrl: 'http://127.0.0.1:8765',
      workspaceId: 'ws-1',
      issuedAt: Date.now(),
      expiresAt: Date.now() + 600_000,
    });
    const first = packageCaptureBundleZip({ sourceDir: targetDir });
    const firstEntries = new Map(
      parseAndInflateZip(fs.readFileSync(first.zipPath)).map((entry) => [entry.name, entry]),
    );
    assert.equal(JSON.parse(firstEntries.get('bootstrap-pair.json').data.toString('utf8')).code, 'SEED-FIRST');

    // Rotate only bootstrap-pair.json (hits cached static base buffer).
    writeBootstrapPairSeed(targetDir, {
      schemaVersion: 1,
      code: 'SEED-SECOND',
      baseUrl: 'http://127.0.0.1:8765',
      workspaceId: 'ws-1',
      issuedAt: Date.now(),
      expiresAt: Date.now() + 600_000,
    });
    const second = packageCaptureBundleZip({ sourceDir: targetDir });
    const secondEntries = new Map(
      parseAndInflateZip(fs.readFileSync(second.zipPath)).map((entry) => [entry.name, entry]),
    );
    assert.equal(JSON.parse(secondEntries.get('bootstrap-pair.json').data.toString('utf8')).code, 'SEED-SECOND');

    // Modify a static file -> cache must invalidate and reflect updated bytes.
    writeFile(path.join(targetDir, 'background.js'), '// updated service worker v2\n');
    const third = packageCaptureBundleZip({ sourceDir: targetDir });
    const thirdEntries = new Map(
      parseAndInflateZip(fs.readFileSync(third.zipPath)).map((entry) => [entry.name, entry]),
    );
    assert.equal(thirdEntries.get('background.js').data.toString('utf8'), '// updated service worker v2\n');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('installBrowserCaptureCommand deduplicates concurrent clicks and respects bounded sidecar wait', async () => {
  const tempRoot = createTempRoot();
  const prevInstallDir = process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
  const prevWaitMs = process.env.TRAINER_BROWSER_BOOTSTRAP_WAIT_MS;
  const prevSkipBrowser = process.env.TRAINER_BROWSER_CAPTURE_SKIP_BROWSER_OPEN;
  try {
    const extensionRoot = path.join(tempRoot, 'vsix');
    createSampleBundle(path.join(extensionRoot, 'browser-capture'));
    const installDir = path.join(tempRoot, 'user-home', '.trainer', 'browser-capture');
    process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = installDir;
    process.env.TRAINER_BROWSER_BOOTSTRAP_WAIT_MS = '150';
    process.env.TRAINER_BROWSER_CAPTURE_SKIP_BROWSER_OPEN = '1';

    const spawned = [];
    const webviewMessages = [];
    let pairCalls = 0;

    const vscodeMock = {
      Uri: {
        joinPath(base, ...segments) {
          return { fsPath: path.join(base.fsPath, ...segments) };
        },
      },
      window: {
        showInformationMessage: async () => undefined,
        showWarningMessage: async () => undefined,
        showErrorMessage: async () => undefined,
        showQuickPick: async () => undefined,
      },
      env: {
        language: 'zh-CN',
        clipboard: { writeText: async () => undefined },
      },
      commands: {
        registerCommand: () => ({ dispose() {} }),
        executeCommand: async () => undefined,
      },
      workspace: { isTrusted: true },
    };

    const originalLoad = Module._load;
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === 'node:child_process' || request === 'child_process') {
        return {
          spawn(command, args, options) {
            spawned.push({ command, args, options });
            return { unref() {} };
          },
          spawnSync() {
            return { status: 0, stdout: '', stderr: '' };
          },
        };
      }
      return originalLoad.call(this, request, parent, isMain);
    };

    let commandsMod;
    try {
      commandsMod = loadWithVscodeMock(commandsPath, vscodeMock);
    } finally {
      Module._load = originalLoad;
    }

    const ctx = {
      extensionContext: { extensionUri: { fsPath: extensionRoot }, subscriptions: [] },
      outputChannel: { appendLine() {} },
      sidecarManager: {
        getStatus: () => ({ lifecycle: 'starting' }),
        // Simulates slow PyInstaller cold start that would have hung for 10s+
        ensureRunning: () => new Promise(() => {}),
      },
      sidecarClient: {},
      browserCapture: {
        pairing: {
          issueBootstrapToken: async () => {
            pairCalls += 1;
            return { code: 'NEVER-BLOCK', expiresAt: Date.now() + 600_000 };
          },
        },
      },
      getHostState: () => ({ workspace: {}, bootstrap: {} }),
      workbench: {
        postMessage: async (msg) => {
          webviewMessages.push(msg);
        },
      },
    };

    const startedAt = Date.now();
    const [r1, r2, r3] = await Promise.all([
      commandsMod.installBrowserCaptureCommand(ctx),
      commandsMod.installBrowserCaptureCommand(ctx),
      commandsMod.installBrowserCaptureCommand(ctx),
    ]);
    const elapsedMs = Date.now() - startedAt;

    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r3.ok, true);
    assert.equal(r1.data.handshakeSeeded, false);
    assert.equal(pairCalls, 0);
    assert.equal(spawned.length, 1, 'concurrent clicks must coalesce to one reveal');
    assert.equal(webviewMessages.length, 1, 'concurrent clicks must post one installResult');
    assert.ok(elapsedMs < 3_000, `bounded wait should finish quickly, took ${elapsedMs}ms`);
  } finally {
    if (prevInstallDir === undefined) {
      delete process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
    } else {
      process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = prevInstallDir;
    }
    if (prevWaitMs === undefined) {
      delete process.env.TRAINER_BROWSER_BOOTSTRAP_WAIT_MS;
    } else {
      process.env.TRAINER_BROWSER_BOOTSTRAP_WAIT_MS = prevWaitMs;
    }
    if (prevSkipBrowser === undefined) {
      delete process.env.TRAINER_BROWSER_CAPTURE_SKIP_BROWSER_OPEN;
    } else {
      process.env.TRAINER_BROWSER_CAPTURE_SKIP_BROWSER_OPEN = prevSkipBrowser;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('syncInstalledCaptureBundleOnStartup silently updates staged unpacked folder without touching clean machines', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-capture-autosync-'));
  const prevInstallDir = process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
  try {
    const extRoot = path.join(tempRoot, 'ext');
    const bundleDir = path.join(extRoot, 'browser-capture');
    const installDir = path.join(tempRoot, 'managed-capture');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, version: '1.6.8' }));
    fs.writeFileSync(path.join(bundleDir, 'background.js'), 'console.log("v1.6.8");\n');
    fs.writeFileSync(
      path.join(bundleDir, 'trainer-browser-capture.json'),
      JSON.stringify({ schemaVersion: 1, name: 'trainer-capture', version: '1.6.8', fileCount: 2, contentHash: 'hash-168' }),
    );
    process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = installDir;

    const commandsMod = loadWithVscodeMock(commandsPath, {
      Uri: { joinPath: (base, ...segs) => ({ fsPath: path.join(base.fsPath, ...segs) }) },
    });
    const logs = [];
    const ctx = {
      extensionContext: { extensionUri: { fsPath: extRoot } },
      outputChannel: { appendLine: (line) => logs.push(line) },
    };

    // 1. Clean machine (no existing manifest.json in installDir): must NOT create directory.
    const skipped = commandsMod.syncInstalledCaptureBundleOnStartup(ctx);
    assert.equal(skipped.synced, false);
    assert.equal(skipped.updated, false);
    assert.equal(fs.existsSync(installDir), false);

    // 2. Existing unpacked install (older version + browser-home.json): must silently update and preserve browser-home.json.
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, version: '1.6.7' }));
    fs.writeFileSync(path.join(installDir, 'background.js'), 'console.log("v1.6.7");\n');
    fs.writeFileSync(path.join(installDir, 'obsolete.js'), 'old\n');
    fs.writeFileSync(path.join(installDir, 'browser-home.json'), '{"baseUrl":"http://127.0.0.1:34880"}');
    fs.writeFileSync(
      path.join(installDir, 'trainer-browser-capture.json'),
      JSON.stringify({ schemaVersion: 1, name: 'trainer-capture', version: '1.6.7', fileCount: 2, contentHash: 'hash-167' }),
    );

    const synced = commandsMod.syncInstalledCaptureBundleOnStartup(ctx);
    assert.equal(synced.synced, true);
    assert.equal(synced.updated, true);
    assert.equal(synced.previousVersion, '1.6.7');
    assert.equal(synced.version, '1.6.8');
    assert.equal(synced.contentHash, 'hash-168');
    assert.equal(fs.existsSync(path.join(installDir, 'obsolete.js')), false);
    assert.equal(fs.existsSync(path.join(installDir, 'browser-home.json')), true);
    assert.match(fs.readFileSync(path.join(installDir, 'background.js'), 'utf8'), /v1\.6\.8/);
    assert.ok(logs.some((line) => line.includes('auto-synced unpacked extension')));

    // 3. Second run with identical bytes reports updated=false and does not rewrite.
    const second = commandsMod.syncInstalledCaptureBundleOnStartup(ctx);
    assert.equal(second.synced, true);
    assert.equal(second.updated, false);
  } finally {
    if (prevInstallDir === undefined) {
      delete process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR;
    } else {
      process.env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR = prevInstallDir;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('installCaptureBundle materializes sidepanel/ from sibling webview/dist when VSIX omits browser-capture/sidepanel', () => {
  const { installCaptureBundle } = loadWithVscodeMock(installBundlePath, {});
  const tempRoot = createTempRoot();
  try {
    const extRoot = path.join(tempRoot, 'vsix-installed');
    const sourceDir = path.join(extRoot, 'browser-capture');
    const webviewDist = path.join(extRoot, 'webview', 'dist');
    const targetDir = path.join(tempRoot, 'home', '.trainer', 'browser-capture');

    writeFile(path.join(sourceDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Trainer Capture', version: '1.6.7' }));
    writeFile(path.join(sourceDir, 'background.js'), '// bg\n');
    writeFile(path.join(sourceDir, 'trainer-browser-capture.json'), JSON.stringify({ schemaVersion: 1, version: '1.6.7', contentHash: 'h1' }));

    writeFile(path.join(webviewDist, 'sidepanel.html'), '<!doctype html><script src="./assets/sidepanel-123.js"></script>\n');
    writeFile(path.join(webviewDist, 'index.html'), '<!doctype html><div>VS Code</div>\n');
    writeFile(path.join(webviewDist, 'assets', 'sidepanel-123.js'), 'console.log("sidepanel");\n');
    writeFile(path.join(webviewDist, 'assets', 'vendor-react-123.js'), 'console.log("react");\n');
    writeFile(path.join(webviewDist, 'assets', 'preview-999.js'), 'console.log("preview-only");\n');
    writeFile(path.join(webviewDist, 'assets', 'browserSidecar-999.js'), 'console.log("mock");\n');
    writeFile(path.join(webviewDist, 'assets', 'main-999.js'), 'console.log("main-only");\n');

    const installed = installCaptureBundle({ sourceDir, targetDir });
    assert.equal(installed.updated, true);
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'sidepanel.html')), true);
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'sidepanel-123.js')), true);
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'vendor-react-123.js')), true);
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'preview-999.js')), false);
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'browserSidecar-999.js')), false);
    assert.equal(fs.existsSync(path.join(targetDir, 'sidepanel', 'assets', 'main-999.js')), false);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
