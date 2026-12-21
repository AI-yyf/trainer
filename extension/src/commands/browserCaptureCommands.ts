import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

import type { ComposerLanguage } from '../../../shared/src/types';
import { BROWSER_CAPTURE, SIDECAR_DEFAULTS } from '../core/constants';
import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import { getRuntimeWorkspaceContext } from './workspaceContext';
import {
  BrowserPairingSession,
  type BrowserPairingIssue,
} from '../browserCapture/pairingCode';
import { createSidecarPairingTransport } from '../browserCapture/runtime';
import {
  browserCaptureHostCopy,
  resolveBrowserCaptureCopyLanguage,
  type BrowserCaptureHostCopyKey,
} from '../browserCapture/hostCopy';
import {
  CaptureBundleSourceError,
  captureInstallGuide,
  installCaptureBundle,
  openCaptureFolder,
  packageCaptureBundleZip,
  readCaptureBundleMarker,
  resolveCaptureInstallDir,
  resolveCaptureZipOutputPath,
  resolveCaptureZipPath,
  resolveManagedBrowserProfileDir,
  revealCaptureZip,
  CAPTURE_ONBOARDING_PROMPTED_FLAG,
  shouldPromptCaptureOnboarding,
  writeBootstrapPairSeed,
  type BootstrapPairSeed,
} from '../browserCapture/installBundle';
import {
  detectChromiumBrowsers,
  launchBrowserWithExtension,
  openBrowserExtensionsPage,
  type ChromiumBrowser,
} from '../browserCapture/browserLauncher';

function resolveHostLanguage(): ComposerLanguage {
  return resolveBrowserCaptureCopyLanguage(vscode.env?.language);
}

function hostCopy(
  language: ComposerLanguage,
): (key: BrowserCaptureHostCopyKey, params?: Record<string, string | number>) => string {
  return (key, params) => browserCaptureHostCopy(language, key, params);
}

const fallbackSessions = new WeakMap<object, BrowserPairingSession>();

function resolveBrowserCapturePairingSession(context: CommandContext): BrowserPairingSession {
  const wired = context.browserCapture?.pairing;
  if (wired) {
    return wired;
  }
  let session = fallbackSessions.get(context);
  if (!session) {
    const language = resolveHostLanguage();
    const copy = hostCopy(language);
    session = new BrowserPairingSession({
      transport: createSidecarPairingTransport({
        sidecarClient: context.sidecarClient,
        workspaceId: () => getRuntimeWorkspaceContext(context).workspaceId,
        ensureSidecarPort: async () => {
          const status = await context.sidecarManager.ensureRunning();
          if (status.lifecycle !== 'ready' || !status.port) {
            throw new Error(sidecarStatusMessage(status, language) ?? copy('sidecarUnavailable'));
          }
          return status.port;
        },
      }),
    });
    fallbackSessions.set(context, session);
  }
  return session;
}

interface PreparedCaptureBundle {
  targetDir: string;
  fileCount: number;
  version?: string;
  contentHash?: string;
  updated?: boolean;
}

const pendingStagedByContext = new WeakMap<CommandContext, { version?: string; contentHash?: string }>();

function notifySidecarExtensionStaged(context: CommandContext, version?: string, contentHash?: string): void {
  const status = context.sidecarManager?.getStatus?.();
  if (status?.lifecycle !== 'ready' || !status.port || !context.sidecarClient?.postJson) {
    pendingStagedByContext.set(context, { version, contentHash });
    return;
  }
  pendingStagedByContext.delete(context);
  const body = { op: 'extension_staged', ...(version ? { version } : {}), ...(contentHash ? { content_hash: contentHash } : {}) };
  void context.sidecarClient.postJson(status.port, '/v1/browser-bridge/action', body, { timeoutMs: 2_000 }).catch(() => undefined);
}

export function flushPendingCaptureStagedNotice(context: CommandContext): void {
  const pending = pendingStagedByContext.get(context);
  if (pending) notifySidecarExtensionStaged(context, pending.version, pending.contentHash);
}

function prepareCaptureBundle(context: CommandContext): PreparedCaptureBundle {
  const bundleDir = vscode.Uri.joinPath(context.extensionContext.extensionUri, BROWSER_CAPTURE.bundleDirName).fsPath;
  if (!fs.existsSync(path.join(bundleDir, 'manifest.json'))) throw new CaptureBundleSourceError('missing-bundle');
  const targetDir = resolveCaptureInstallDir({ homeDir: os.homedir() });
  const result = installCaptureBundle({ sourceDir: bundleDir, targetDir });
  notifySidecarExtensionStaged(context, result.version, result.contentHash);
  return result;
}

/**
 * Quietly keep `~/.trainer/browser-capture` synced with the VSIX-bundled
 * extension on VS Code startup whenever the learner has already staged it
 * once. Never creates `~/.trainer/browser-capture` unprompted so onboarding
 * detection and clean machines remain untouched.
 */
export function syncInstalledCaptureBundleOnStartup(
  context: CommandContext,
): { synced: boolean; updated: boolean; targetDir?: string; previousVersion?: string; version?: string; contentHash?: string } {
  const bundleDir = vscode.Uri.joinPath(context.extensionContext.extensionUri, BROWSER_CAPTURE.bundleDirName).fsPath;
  if (!fs.existsSync(path.join(bundleDir, 'manifest.json'))) return { synced: false, updated: false };
  const targetDir = resolveCaptureInstallDir({ homeDir: os.homedir() });
  if (!fs.existsSync(path.join(targetDir, 'manifest.json'))) return { synced: false, updated: false, targetDir };
  const previous = readCaptureBundleMarker(targetDir);
  const result = installCaptureBundle({ sourceDir: bundleDir, targetDir });
  if (result.updated) {
    notifySidecarExtensionStaged(context, result.version, result.contentHash);
    context.outputChannel?.appendLine(
      `[browser-capture] auto-synced unpacked extension in ${targetDir} (${previous?.version ?? 'unknown'} -> ${result.version ?? 'unknown'}, files: ${result.fileCount})`,
    );
  }
  return { synced: true, updated: result.updated, targetDir: result.targetDir, previousVersion: previous?.version, version: result.version, contentHash: result.contentHash };
}

const DEFAULT_BOOTSTRAP_SIDECAR_WAIT_MS = 20_000;

function resolveBootstrapSidecarWaitMs(explicitWaitMs?: number): number {
  if (typeof explicitWaitMs === 'number' && Number.isFinite(explicitWaitMs)) return Math.max(0, explicitWaitMs);
  const envVal = Number(process.env.TRAINER_BROWSER_BOOTSTRAP_WAIT_MS);
  return Number.isFinite(envVal) && envVal >= 0 ? envVal : DEFAULT_BOOTSTRAP_SIDECAR_WAIT_MS;
}

async function resolveReadySidecarPortBounded(
  context: CommandContext,
  waitMs: number,
): Promise<number | undefined> {
  const current = context.sidecarManager?.getStatus?.();
  if (current?.lifecycle === 'ready' && current.port) {
    return current.port;
  }
  if (!context.sidecarManager?.ensureRunning) {
    return undefined;
  }
  const startupPromise = context.sidecarManager
    .ensureRunning()
    .then((status) => (status.lifecycle === 'ready' && status.port ? status.port : undefined))
    .catch(() => undefined);
  if (waitMs <= 0) {
    return startupPromise;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      startupPromise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), waitMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Mint a single-use cryptographic handshake token on the running Sidecar and
 * write `bootstrap-pair.json` into `~/.trainer/browser-capture` so the browser
 * extension pairs automatically on load with zero 6-digit code entry.
 */
async function seedBootstrapHandshake(
  context: CommandContext,
  targetDir: string,
  { waitForSidecarMs }: { waitForSidecarMs?: number } = {},
): Promise<BootstrapPairSeed | undefined> {
  try {
    const port = await resolveReadySidecarPortBounded(
      context,
      resolveBootstrapSidecarWaitMs(waitForSidecarMs),
    );
    if (!port) {
      context.outputChannel.appendLine(
        '[browser-capture] sidecar did not become ready within wait window; bootstrap-pair.json skipped',
      );
      return undefined;
    }
    flushPendingCaptureStagedNotice(context);
    const runtimeWorkspace = getRuntimeWorkspaceContext(context);
    const workspaceId = runtimeWorkspace.workspaceId.trim();
    if (!workspaceId) {
      return undefined;
    }
    const issue = await resolveBrowserCapturePairingSession(context).issueBootstrapToken();
    const hostState = context.getHostState();
    const workspaceName =
      hostState.bootstrap?.workspaceName?.trim() ||
      path.basename(hostState.workspace?.workspaceFolder || workspaceId) ||
      workspaceId;
    const seed: BootstrapPairSeed = {
      schemaVersion: 1,
      code: issue.code,
      baseUrl: `http://${SIDECAR_DEFAULTS.host}:${port}`,
      workspaceId,
      workspaceName,
      issuedAt: Date.now(),
      expiresAt: issue.expiresAt,
    };
    writeBootstrapPairSeed(targetDir, seed);
    context.outputChannel.appendLine(
      `[browser-capture] pre-seeded single-use handshake in ${path.join(targetDir, BROWSER_CAPTURE.bootstrapPairFileName)}`,
    );
    return seed;
  } catch (error) {
    context.outputChannel.appendLine(
      `[browser-capture] bootstrap handshake pre-seed skipped: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

async function pickDetectedBrowser(
  detected: ChromiumBrowser[],
  placeHolder: string,
  preferredBrowserId?: string,
): Promise<ChromiumBrowser | 'cancelled' | undefined> {
  if (detected.length === 0) {
    return undefined;
  }
  if (preferredBrowserId) {
    const matched = detected.find((item) => item.id === preferredBrowserId);
    if (matched) {
      return matched;
    }
  }
  if (detected.length === 1) {
    return detected[0];
  }
  const picked = await vscode.window.showQuickPick(
    detected.map((browser) => ({
      label: `$(${browser.id === 'edge' ? 'edge' : 'browser'}) ${browser.label}`,
      description: browser.extensionsUrl,
      browser,
    })),
    { placeHolder },
  );
  return picked ? picked.browser : 'cancelled';
}

/**
 * `trainer.browserCapture.launch`: One-click launch an adapted Chromium browser
 * profile (`~/.trainer/browser-profile`) with the shared Trainer Side Panel
 * extension pre-loaded (`--load-extension`) and pre-paired (`bootstrap-pair.json`).
 */
export async function launchBrowserCaptureCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const language = resolveHostLanguage();
  const copy = hostCopy(language);
  const detected = detectChromiumBrowsers();
  if (detected.length === 0) {
    void vscode.window.showInformationMessage(copy('noChromiumBrowserFound'));
    return { ok: false, message: copy('noChromiumBrowserFound') };
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const preferredBrowserId =
    typeof record.browserId === 'string' ? record.browserId.trim() : undefined;
  const initialUrl =
    typeof record.initialUrl === 'string' && /^https?:\/\//i.test(record.initialUrl.trim())
      ? record.initialUrl.trim()
      : undefined;

  const selected = await pickDetectedBrowser(
    detected,
    copy('pickLaunchBrowserPlaceholder'),
    preferredBrowserId,
  );
  if (!selected) {
    return { ok: false, message: copy('noChromiumBrowserFound') };
  }
  if (selected === 'cancelled') {
    return { ok: true, cancelled: true, message: 'cancelled' };
  }

  let installed: PreparedCaptureBundle;
  try {
    installed = prepareCaptureBundle(context);
  } catch (error) {
    const reason =
      error instanceof CaptureBundleSourceError
        ? copy('installBundleMissing')
        : error instanceof Error
          ? error.message
          : String(error);
    context.outputChannel.appendLine(`[browser-capture] launch stage failed: ${reason}`);
    return { ok: false, message: copy('installFailed', { reason }) };
  }

  const seed = await seedBootstrapHandshake(context, installed.targetDir);
  const profileDir = resolveManagedBrowserProfileDir({ homeDir: os.homedir() });
  const launched = launchBrowserWithExtension(selected, {
    extensionDir: installed.targetDir,
    profileDir,
    initialUrl,
  });
  if (!launched.spawned) {
    const message = copy('browserOpenFailed', {
      browser: selected.label,
      reason: `${launched.command} ${launched.args.join(' ')}`,
    });
    context.outputChannel.appendLine(`[browser-capture] ${message}`);
    void vscode.window.showWarningMessage(message);
    return { ok: false, message };
  }

  const doneMessage = copy('launchBrowserDone', { browser: selected.label });
  const chrome137Hint = selected.id === 'chrome' ? ' (Note: Chrome 137+ disables --load-extension; if not loaded, drag the .zip onto chrome://extensions or use Microsoft Edge Add-ons.)' : '';
  context.outputChannel.appendLine(`[browser-capture] launched ${selected.label} with --load-extension=${installed.targetDir} (profile=${profileDir}, handshakeSeeded=${Boolean(seed)})${chrome137Hint}`);
  void vscode.window.showInformationMessage(doneMessage);
  return {
    ok: true,
    message: doneMessage,
    data: {
      browser: selected.id,
      targetDir: installed.targetDir,
      profileDir,
      version: installed.version,
      handshakeSeeded: Boolean(seed),
    },
  };
}

let activeInstallTask: Promise<CommandExecutionResult> | undefined;

async function postInstallResultToWorkbench(
  context: CommandContext,
  payload: {
    ok: boolean;
    zipPath?: string;
    zipFileName?: string;
    targetDir?: string;
    version?: string;
    revealed?: boolean;
    openedBrowser?: string;
    extensionsUrl?: string;
    handshakeSeeded?: boolean;
    message?: string;
  },
): Promise<void> {
  if (!context.workbench?.postMessage) {
    return;
  }
  await context.workbench
    .postMessage({
      type: 'browserCapture/installResult',
      payload,
    })
    .catch(() => undefined);
}

async function runInstallBrowserCaptureCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const language = resolveHostLanguage();
  const copy = hostCopy(language);
  const startedAt = Date.now();
  let installed: PreparedCaptureBundle;
  try {
    installed = prepareCaptureBundle(context);
  } catch (error) {
    const reason =
      error instanceof CaptureBundleSourceError
        ? copy('installBundleMissing')
        : error instanceof Error
          ? error.message
          : String(error);
    const message = copy('installFailed', { reason });
    context.outputChannel.appendLine(`[browser-capture] install failed: ${reason}`);
    await postInstallResultToWorkbench(context, { ok: false, message });
    return { ok: false, message };
  }

  const seed = await seedBootstrapHandshake(context, installed.targetDir);
  let packaged: { zipPath: string; fileCount: number; byteLength: number };
  try {
    const outputZipPath = resolveCaptureZipOutputPath({
      targetDir: installed.targetDir,
      homeDir: os.homedir(),
    });
    packaged = packageCaptureBundleZip({
      sourceDir: installed.targetDir,
      zipPath: outputZipPath,
      includeBrowserHome: false,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = copy('installFailed', { reason });
    context.outputChannel.appendLine(`[browser-capture] zip packaging failed: ${reason}`);
    await postInstallResultToWorkbench(context, { ok: false, message });
    return { ok: false, message };
  }

  // Open the learner's primary Chromium browser straight to its extensions page
  // BEFORE revealing the Desktop `.zip` in Finder/Explorer so both windows sit
  // side-by-side ready for a single drag-and-drop.
  let openedBrowser: ChromiumBrowser | undefined;
  let browserOpened = false;
  if (process.env.TRAINER_BROWSER_CAPTURE_SKIP_BROWSER_OPEN !== '1') {
    const detected = detectChromiumBrowsers();
    if (detected.length > 0) {
      const primary = detected[0];
      const launch = openBrowserExtensionsPage(primary);
      if (launch.spawned) {
        openedBrowser = primary;
        browserOpened = true;
      }
    }
  }

  const revealed = revealCaptureZip(packaged.zipPath);
  await vscode.env.clipboard.writeText(packaged.zipPath).then(() => undefined, () => undefined);
  const elapsedMs = Date.now() - startedAt;
  context.outputChannel.appendLine(
    `[browser-capture] packaged ${packaged.fileCount} files (${packaged.byteLength} bytes) to ${packaged.zipPath} in ${elapsedMs}ms (unpacked: ${installed.targetDir}, browser: ${openedBrowser?.label ?? 'none'}, browserSpawned: ${browserOpened}, revealer: ${revealed.command}, spawned: ${revealed.spawned}, handshakeSeeded: ${Boolean(seed)})`,
  );

  const label = installed.version ? `Trainer Capture ${installed.version}` : 'Trainer Capture';
  const resultMessage = openedBrowser
    ? copy('installForBrowserDone', { browser: openedBrowser.label, zip: packaged.zipPath })
    : copy('installZipSucceeded', { label, zip: packaged.zipPath });
  const zipFileName = path.basename(packaged.zipPath);
  await postInstallResultToWorkbench(context, {
    ok: true,
    zipPath: packaged.zipPath,
    zipFileName,
    targetDir: installed.targetDir,
    version: installed.version,
    revealed: revealed.spawned,
    openedBrowser: openedBrowser?.label,
    extensionsUrl: openedBrowser?.extensionsUrl,
    handshakeSeeded: Boolean(seed),
    message: resultMessage,
  });

  let guide = captureInstallGuide({
    targetDir: installed.targetDir,
    zipPath: packaged.zipPath,
    version: installed.version,
    language,
  });
  if (!revealed.spawned) {
    guide = `${guide}\n${copy('installZipFallback', { zip: packaged.zipPath })}`;
  }
  const openPageLabel = copy('openExtensionsPage');
  const revealZipLabel = copy('revealZipFile');
  const copyZipPathLabel = copy('copyZipPath');
  void vscode.window
    .showInformationMessage(guide, openPageLabel, revealZipLabel, copyZipPathLabel)
    .then((choice) => {
      if (choice === openPageLabel) {
        void openBrowserExtensionsPageCommand(context);
      } else if (choice === revealZipLabel) {
        revealCaptureZip(packaged.zipPath);
      } else if (choice === copyZipPathLabel) {
        void vscode.env.clipboard.writeText(packaged.zipPath);
      }
    });

  return {
    ok: true,
    message: resultMessage,
    data: {
      zipPath: packaged.zipPath,
      zipFileName,
      zipBytes: packaged.byteLength,
      targetDir: installed.targetDir,
      version: installed.version,
      fileCount: packaged.fileCount,
      revealed: revealed.spawned,
      openedBrowser: openedBrowser?.label,
      extensionsUrl: openedBrowser?.extensionsUrl,
      handshakeSeeded: Boolean(seed),
    },
  };
}

async function runPrepareUnpackedCaptureCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const language = resolveHostLanguage();
  const copy = hostCopy(language);
  const startedAt = Date.now();
  let installed: PreparedCaptureBundle;
  try {
    installed = prepareCaptureBundle(context);
  } catch (error) {
    const reason =
      error instanceof CaptureBundleSourceError
        ? copy('installBundleMissing')
        : error instanceof Error
          ? error.message
          : String(error);
    const message = copy('installFailed', { reason });
    context.outputChannel.appendLine(`[browser-capture] unpacked install failed: ${reason}`);
    await postInstallResultToWorkbench(context, { ok: false, message });
    return { ok: false, message };
  }

  const seed = await seedBootstrapHandshake(context, installed.targetDir);

  let openedBrowser: ChromiumBrowser | undefined;
  let browserOpened = false;
  if (process.env.TRAINER_BROWSER_CAPTURE_SKIP_BROWSER_OPEN !== '1') {
    const detected = detectChromiumBrowsers();
    if (detected.length > 0) {
      const primary = detected[0];
      const launch = openBrowserExtensionsPage(primary);
      if (launch.spawned) {
        openedBrowser = primary;
        browserOpened = true;
      }
    }
  }

  const openedFolder = openCaptureFolder(installed.targetDir);
  await vscode.env.clipboard.writeText(installed.targetDir).then(() => undefined, () => undefined);
  const elapsedMs = Date.now() - startedAt;
  context.outputChannel.appendLine(
    `[browser-capture] prepared unpacked auto-update folder ${installed.targetDir} (${installed.fileCount} files) in ${elapsedMs}ms (browser: ${openedBrowser?.label ?? 'none'}, browserSpawned: ${browserOpened}, folderOpened: ${openedFolder.spawned}, handshakeSeeded: ${Boolean(seed)})`,
  );

  const label = installed.version ? `Trainer Capture ${installed.version}` : 'Trainer Capture';
  const resultMessage = copy('installSucceeded', { label, dir: installed.targetDir });
  await postInstallResultToWorkbench(context, {
    ok: true,
    targetDir: installed.targetDir,
    version: installed.version,
    revealed: openedFolder.spawned,
    openedBrowser: openedBrowser?.label,
    extensionsUrl: openedBrowser?.extensionsUrl,
    handshakeSeeded: Boolean(seed),
    message: resultMessage,
  });

  let guide = captureInstallGuide({
    targetDir: installed.targetDir,
    version: installed.version,
    language,
  });
  if (!openedFolder.spawned) {
    guide = `${guide}\n${copy('installFolderFallback', { dir: installed.targetDir })}`;
  }
  const openPageLabel = copy('openExtensionsPage');
  const copyFolderLabel = copy('copyFolderPath');
  void vscode.window
    .showInformationMessage(guide, openPageLabel, copyFolderLabel)
    .then((choice) => {
      if (choice === openPageLabel) {
        void openBrowserExtensionsPageCommand(context);
      } else if (choice === copyFolderLabel) {
        void vscode.env.clipboard.writeText(installed.targetDir);
      }
    });

  return {
    ok: true,
    message: resultMessage,
    data: {
      targetDir: installed.targetDir,
      version: installed.version,
      fileCount: installed.fileCount,
      revealed: openedFolder.spawned,
      openedBrowser: openedBrowser?.label,
      extensionsUrl: openedBrowser?.extensionsUrl,
      handshakeSeeded: Boolean(seed),
      mode: 'unpacked',
    },
  };
}

export async function installBrowserCaptureCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  if (activeInstallTask) {
    return activeInstallTask;
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const mode = record.mode === 'unpacked' ? 'unpacked' : 'zip';
  const task =
    mode === 'unpacked'
      ? runPrepareUnpackedCaptureCommand(context)
      : runInstallBrowserCaptureCommand(context);
  activeInstallTask = task;
  try {
    return await task;
  } finally {
    if (activeInstallTask === task) {
      activeInstallTask = undefined;
    }
  }
}

export async function installBrowserCaptureForBrowserCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const language = resolveHostLanguage();
  const copy = hostCopy(language);
  const detected = detectChromiumBrowsers();
  if (detected.length === 0) {
    void vscode.window.showInformationMessage(copy('noChromiumBrowserFound'));
    return { ok: false, message: copy('noChromiumBrowserFound') };
  }
  const selected = await pickDetectedBrowser(detected, copy('pickBrowserPlaceholder'));
  if (!selected || selected === 'cancelled') {
    return { ok: false, message: 'cancelled' };
  }
  const startedAt = Date.now();
  let installed: PreparedCaptureBundle;
  try {
    installed = prepareCaptureBundle(context);
  } catch (error) {
    const reason =
      error instanceof CaptureBundleSourceError
        ? copy('installBundleMissing')
        : error instanceof Error
          ? error.message
          : String(error);
    const message = copy('installFailed', { reason });
    context.outputChannel.appendLine(`[browser-capture] install failed: ${reason}`);
    await postInstallResultToWorkbench(context, { ok: false, message });
    return { ok: false, message };
  }
  const seed = await seedBootstrapHandshake(context, installed.targetDir);
  let packaged: { zipPath: string; fileCount: number; byteLength: number };
  try {
    const outputZipPath = resolveCaptureZipOutputPath({
      targetDir: installed.targetDir,
      homeDir: os.homedir(),
    });
    packaged = packageCaptureBundleZip({
      sourceDir: installed.targetDir,
      zipPath: outputZipPath,
      includeBrowserHome: false,
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const message = copy('installFailed', { reason });
    context.outputChannel.appendLine(`[browser-capture] zip packaging failed: ${reason}`);
    await postInstallResultToWorkbench(context, { ok: false, message });
    return { ok: false, message };
  }

  const opened = openBrowserExtensionsPage(selected);
  const revealed = revealCaptureZip(packaged.zipPath);
  await vscode.env.clipboard.writeText(packaged.zipPath).then(() => undefined, () => undefined);
  const elapsedMs = Date.now() - startedAt;
  context.outputChannel.appendLine(
    `[browser-capture] per-browser install: packaged ${packaged.fileCount} files (${packaged.byteLength} bytes) to ${packaged.zipPath} in ${elapsedMs}ms; opened ${selected.label} extensions page (spawned: ${opened.spawned}, zipRevealed: ${revealed.spawned}, handshakeSeeded: ${Boolean(seed)})`,
  );

  const label = installed.version ? `Trainer Capture ${installed.version}` : 'Trainer Capture';
  const resultMessage = copy('installZipSucceeded', { label, zip: packaged.zipPath });
  const zipFileName = path.basename(packaged.zipPath);
  await postInstallResultToWorkbench(context, {
    ok: true,
    zipPath: packaged.zipPath,
    zipFileName,
    targetDir: installed.targetDir,
    version: installed.version,
    revealed: revealed.spawned,
    handshakeSeeded: Boolean(seed),
    message: resultMessage,
  });

  const doneMessage = copy('installForBrowserDone', {
    browser: selected.label,
    zip: packaged.zipPath,
  });
  const revealZipLabel = copy('revealZipFile');
  const copyZipPathLabel = copy('copyZipPath');
  void vscode.window
    .showInformationMessage(doneMessage, revealZipLabel, copyZipPathLabel)
    .then((choice) => {
      if (choice === revealZipLabel) {
        revealCaptureZip(packaged.zipPath);
      } else if (choice === copyZipPathLabel) {
        void vscode.env.clipboard.writeText(packaged.zipPath);
      }
    });
  return {
    ok: true,
    message: resultMessage,
    data: {
      zipPath: packaged.zipPath,
      zipFileName,
      zipBytes: packaged.byteLength,
      targetDir: installed.targetDir,
      version: installed.version,
      fileCount: packaged.fileCount,
      browser: selected.id,
      revealed: revealed.spawned,
      handshakeSeeded: Boolean(seed),
    },
  };
}

export async function maybePromptCaptureOnboarding(context: CommandContext): Promise<void> {
  const prompted = Boolean(context.extensionContext.globalState.get(CAPTURE_ONBOARDING_PROMPTED_FLAG));
  if (prompted) return;
  const prepared = fs.existsSync(path.join(resolveCaptureInstallDir({ homeDir: os.homedir() }), 'manifest.json'));
  if (!shouldPromptCaptureOnboarding({ prompted, prepared, paired: false })) return;
  const status = await browserCaptureInstallStatus(context).catch(() => undefined);
  if (!shouldPromptCaptureOnboarding({ prompted, prepared: status?.prepared ?? prepared, paired: Boolean(status?.paired) })) return;
  const copy = hostCopy(resolveHostLanguage());
  await context.extensionContext.globalState.update(CAPTURE_ONBOARDING_PROMPTED_FLAG, true);
  const installLabel = copy('onboardingInstall');
  const choice = await vscode.window.showInformationMessage(copy('onboardingPrompt'), installLabel, copy('onboardingNotNow'));
  if (choice === installLabel) await installBrowserCaptureCommand(context, { mode: 'unpacked' });
}

interface BrowserCaptureInstallStatus {
  prepared: boolean;
  paired: boolean;
  capturedCount: number | null;
  version?: string;
  installDir: string;
  zipPath?: string;
}

async function browserCaptureInstallStatus(
  context: CommandContext,
): Promise<BrowserCaptureInstallStatus> {
  const homeDir = os.homedir();
  const installDir = resolveCaptureInstallDir({ homeDir });
  const preferredZipPath = resolveCaptureZipOutputPath({ targetDir: installDir, homeDir });
  const fallbackZipPath = resolveCaptureZipPath(installDir);
  const marker = readCaptureBundleMarker(installDir);
  const prepared = fs.existsSync(path.join(installDir, 'manifest.json'));
  const zipPath = fs.existsSync(preferredZipPath)
    ? preferredZipPath
    : fs.existsSync(fallbackZipPath)
      ? fallbackZipPath
      : undefined;
  const status = context.sidecarManager.getStatus();
  let paired = false;
  let capturedCount: number | null = null;
  if (status.lifecycle === 'ready' && status.port) {
    try {
      const workspaceId = getRuntimeWorkspaceContext(context).workspaceId;
      const revision = await context.sidecarClient.getJson<{
        count?: number;
      }>(
        status.port,
        `${BROWSER_CAPTURE.libraryRevisionPath}?workspace_id=${encodeURIComponent(workspaceId)}`,
      );
      capturedCount = typeof revision.count === 'number' ? revision.count : null;
      if (context.sidecarClient.openEventStream) {
        for await (const frame of context.sidecarClient.openEventStream(
          status.port,
          `${BROWSER_CAPTURE.eventsStreamPath}?workspace_id=${encodeURIComponent(workspaceId)}&once=true`,
          { connectTimeoutMs: 2_000 },
        )) {
          if (frame.event === 'snapshot') {
            const parsed = JSON.parse(frame.data) as { paired_credentials?: number };
            paired = Number(parsed.paired_credentials ?? 0) > 0;
            break;
          }
        }
      }
    } catch (error) {
      context.outputChannel.appendLine(
        `[browser-capture] status probe failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return { prepared, paired, capturedCount, version: marker?.version, installDir, zipPath };
}

export async function browserCaptureStatusCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const status = await browserCaptureInstallStatus(context);
  await context.workbench.postMessage({
    type: 'browserCapture/statusResult',
    payload: {
      prepared: status.prepared,
      paired: status.paired,
      capturedCount: status.capturedCount,
      version: status.version,
      zipPath: status.zipPath,
      targetDir: status.installDir,
    },
  });
  return { ok: true, data: status, message: '' };
}

export async function openBrowserExtensionsPageCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const copy = hostCopy(resolveHostLanguage());
  const browsers = detectChromiumBrowsers();
  if (browsers.length === 0) {
    void vscode.window.showInformationMessage(copy('noChromiumBrowserFound'));
    return { ok: false, message: copy('noChromiumBrowserFound') };
  }

  const selected = await pickDetectedBrowser(browsers, copy('openExtensionsPage'));
  if (!selected) {
    return { ok: false, message: copy('noChromiumBrowserFound') };
  }
  if (selected === 'cancelled') {
    return { ok: true, cancelled: true };
  }

  const opened = openBrowserExtensionsPage(selected);
  if (!opened.spawned) {
    const message = copy('browserOpenFailed', {
      browser: selected.label,
      reason: `${opened.command} ${opened.args.join(' ')}`,
    });
    context.outputChannel.appendLine(`[browser-capture] ${message}`);
    void vscode.window.showWarningMessage(message);
    return { ok: false, message };
  }
  context.outputChannel.appendLine(
    `[browser-capture] opened ${selected.label} extensions page (${selected.extensionsUrl})`,
  );
  return {
    ok: true,
    message: `${selected.label} · ${selected.extensionsUrl}`,
    data: { browserId: selected.id, extensionsUrl: selected.extensionsUrl },
  };
}

export async function browserCapturePairingCodeCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const language = resolveHostLanguage();
  const copy = hostCopy(language);
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, language) ?? copy('sidecarUnavailable') };
  }

  let issue: BrowserPairingIssue;
  try {
    issue = await resolveBrowserCapturePairingSession(context).issuePairingCode();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    context.outputChannel.appendLine(`[browser-capture] pairing code registration failed: ${reason}`);
    return { ok: false, message: copy('pairingRegisterFailed', { reason }) };
  }

  const summary = copy(
    issue.expiresInMinutes === 1 ? 'pairingCodeSummaryOne' : 'pairingCodeSummaryMany',
    { minutes: issue.expiresInMinutes },
  );
  const copyCodeLabel = copy('copyCode');
  void vscode.window.showInformationMessage(`${issue.code} — ${summary}`, copyCodeLabel).then((choice) => {
    if (choice === copyCodeLabel) {
      void vscode.env.clipboard.writeText(issue.code);
    }
  });
  context.outputChannel.appendLine(
    `[browser-capture] pairing code issued (expires at ${new Date(issue.expiresAt).toISOString()})`,
  );

  return {
    ok: true,
    message: copy('pairingCodeIssued'),
    data: {
      expiresAt: issue.expiresAt,
      expiresInSeconds: issue.expiresInSeconds,
      regenerated: issue.regenerated,
    },
  };
}

export async function revokeBrowserCapturePairingCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const language = resolveHostLanguage();
  const copy = hostCopy(language);
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, language) ?? copy('sidecarUnavailable') };
  }

  const result = await resolveBrowserCapturePairingSession(context).revokePairing();
  if (!result.revoked) {
    context.outputChannel.appendLine(`[browser-capture] pairing revocation failed: ${result.error ?? 'unknown'}`);
    return {
      ok: false,
      message: copy('pairingRevokeFailed', { reason: result.error ?? 'unknown' }),
    };
  }

  return {
    ok: true,
    message: result.hadRegistration ? copy('pairingRevokedHadCode') : copy('pairingRevokedIdle'),
    data: { hadRegistration: result.hadRegistration },
  };
}
