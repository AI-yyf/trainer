import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';

import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';

import { SIDECAR_DEFAULTS, STORAGE_KEYS } from './constants';
import { recordSidecarReadyMs, recordSidecarStart } from './runtimeMetrics';
import { SidecarHttpClient } from './httpClient';
import { killProcessTree } from '../host/sidecarManager'; import { enrichMacQuarantineHint } from './macosQuarantineRecovery';
import { sidecarPortFallbackMessage } from './hostProgressCopy'; import { resolveHostCommandLanguage } from '../commands/hostCommandCopy';
import type { ManagedDataFolderView, SidecarDetailCode, SidecarStatus } from './types';

interface LaunchCandidate {
  label: string;
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

const SIDECAR_BINARY_MANIFEST_FILE = 'trainer-sidecar-manifest.json';
const SIDECAR_PID_FILE = 'sidecar-pid.json';

interface SidecarPidRecord {
  pid: number;
  parentPid: number;
  port: number;
  startedAt: string;
}

function isOsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !isEsrchError(error);
  }
}

export interface ManagedDataFolderChangeResult {
  changed: boolean;
  previousPath: string;
  next: ManagedDataFolderView;
  migration:
    | 'not_needed'
    | 'copied'
    | 'source_missing'
    | 'skipped_nonempty_target'
    | 'skipped_nested_target';
}

interface ManagedDataFolderConfigureOptions {
  /**
   * Root migration and backup restore prepare a verified snapshot before the
   * data-folder pointer changes. Ordinary folder picking must never take over
   * an existing directory whose contents were not copied in this operation.
   */
  allowExistingTarget?: boolean;
  /** Root switching selects a separate dataset; it must not copy the one being left. */
  copyExistingData?: boolean;
}

interface ManagedDataRootScope {
  rootId?: string;
  rootPath?: string;
  legacyWorkspaceFolder?: string;
}

/** A launch ended because a stop was requested before it became healthy; not a start failure. */
export class SidecarStartInterruptedError extends Error {
  constructor() {
    super('Sidecar stopped.');
    this.name = 'SidecarStartInterruptedError';
  }
}

export class SidecarProcessManager implements vscode.Disposable {
  private readonly statusEmitter = new vscode.EventEmitter<SidecarStatus>();
  private readonly client = new SidecarHttpClient();
  private instanceToken?: string;
  private readonly managedDataFolderFallback = new Map<string, string | undefined>();

  private managedDataRootId?: string;
  private managedDataRootPath?: string;
  private managedDataLegacyWorkspaceFolder?: string;
  private managedDataScopeRestartPending = false;

  private process?: ChildProcessWithoutNullStreams;
  private terminatingChild?: ChildProcessWithoutNullStreams;
  private terminatingPromise?: Promise<boolean>;
  private readonly spawnedChildren = new WeakSet<ChildProcessWithoutNullStreams>();
  private readonly detachedChildren = new WeakSet<ChildProcessWithoutNullStreams>();
  private hostExitHookRegistered = false;
  private ensurePromise?: Promise<SidecarStatus>;
  private startPromise?: Promise<SidecarStatus>;
  private restartPromise?: Promise<SidecarStatus>;
  // A managed-data switch (learning-folder change, migration, backup restore) in flight. Requests
  // that need the sidecar wait for it instead of starting a process against the folder being replaced.
  private managedDataSwitch?: Promise<void>;
  // Bumped by every intentional stop, so a launch can tell "stopped on request" from a crash.
  private requestedStops = 0;
  // Bumped only by standalone stops outside a managed-data switch.
  private standaloneStops = 0;
  private lastLaunchStoppedBySwitch = false;
  // Consecutive health probes the live child has missed. Any answered probe
  // or a new child resets the streak.
  private missedHealthProbes = 0;
  private didNotifyPortFallback = false;
  // Output-channel content is buffered in the window renderer, so streaming
  // sidecar output into it unbounded has crashed VS Code windows (observed as
  // V8 OOM renderer crashes, code 5) whenever a launch loop or chatty engine
  // kept writing. Keep a trailing window of diagnostics instead of growing it.
  private static readonly outputTailLimitChars = 262_144;
  private static readonly outputFlushIntervalMs = 500;
  private outputTail = '';
  private pendingOutputChunk = '';
  private outputChannelChars = 0;
  private outputFlushTimer?: NodeJS.Timeout;
  private outputChannelClosed = false;
  private status: SidecarStatus = {
    lifecycle: 'idle',
    host: SIDECAR_DEFAULTS.host,
    canStart: false,
    detailCode: 'notStarted',
  };

  readonly onDidChangeStatus = this.statusEmitter.event;

  constructor(
    private readonly extensionContext: vscode.ExtensionContext,
    private readonly outputChannel: vscode.OutputChannel,
  ) {}

  getStatus(): SidecarStatus {
    return { ...this.status };
  }

  /** Per-instance token for the most recent launch (TR-077). */
  getInstanceToken(): string | undefined {
    return this.instanceToken;
  }

  async setManagedDataRootScope(scope: ManagedDataRootScope = {}): Promise<boolean> {
    const rootId = normalizeOptionalRootId(scope.rootId);
    const rootPath = normalizeOptionalDirectoryPath(scope.rootPath);
    const legacyWorkspaceFolder = normalizeOptionalDirectoryPath(scope.legacyWorkspaceFolder);
    const scopeChanged =
      this.managedDataRootId !== rootId ||
      this.managedDataRootPath !== rootPath ||
      (!rootId && !rootPath && this.managedDataLegacyWorkspaceFolder !== legacyWorkspaceFolder);

    this.managedDataRootId = rootId;
    this.managedDataRootPath = rootPath;
    this.managedDataLegacyWorkspaceFolder = legacyWorkspaceFolder;

    if (rootId) {
      await this.migrateLegacyManagedDataFolderPointer(rootId, legacyWorkspaceFolder);
    }
    if (
      this.managedDataRootPath &&
      !this.process &&
      this.status.lifecycle !== 'ready' &&
      this.status.lifecycle !== 'starting'
    ) {
      this.migrateGlobalStorageToLibraryRootIfNeeded();
    }
    if (scopeChanged && (this.process || this.status.lifecycle === 'ready' || this.status.lifecycle === 'starting')) {
      this.managedDataScopeRestartPending = true;
    }
    return scopeChanged;
  }

  hasPendingManagedDataScopeRestart(): boolean {
    return this.managedDataScopeRestartPending;
  }

  getManagedDataFolderSnapshot(workspaceFolder?: string): ManagedDataFolderView {
    const defaultPath = this.resolveDefaultSidecarDataDirectory();
    const configuredPath = this.getConfiguredManagedDataFolder(workspaceFolder);
    const localConfiguredPath = isUsableLocalDataDirectory(configuredPath)
      ? configuredPath
      : undefined;
    const effectivePath = localConfiguredPath ?? defaultPath;
    fs.mkdirSync(effectivePath, { recursive: true });
    return {
      configuredPath: localConfiguredPath,
      effectivePath,
      defaultPath,
      source: localConfiguredPath ? 'custom' : 'recommended',
      status: 'ready',
    };
  }

  async configureManagedDataFolder(
    targetPath: string,
    workspaceFolder?: string,
    options: ManagedDataFolderConfigureOptions = {},
  ): Promise<ManagedDataFolderChangeResult> {
    const normalizedTargetPath = normalizeDirectoryPath(targetPath);
    if (!isUsableLocalDataDirectory(normalizedTargetPath)) {
      throw new Error('Trainer managed data folder must be a local directory.');
    }
    const previous = this.getManagedDataFolderSnapshot(workspaceFolder);
    if (pathsEqual(previous.effectivePath, normalizedTargetPath)) {
      return {
        changed: false,
        previousPath: previous.effectivePath,
        next: previous,
        migration: 'not_needed',
      };
    }

    const defaultPath = this.resolveDefaultSidecarDataDirectory();
    if (pathsEqual(normalizedTargetPath, defaultPath)) {
      return this.resetManagedDataFolder(workspaceFolder, options);
    }

    if (isNestedPath(previous.effectivePath, normalizedTargetPath)) {
      throw new Error('Trainer managed data folder cannot be nested inside its current data directory.');
    }
    if (!directoryIsEmpty(normalizedTargetPath) && !options.allowExistingTarget) {
      throw new Error(
        'Trainer managed data folder target must be empty unless it was prepared by workspace recovery.',
      );
    }

    await this.stopForManagedDataTransfer();
    fs.mkdirSync(normalizedTargetPath, { recursive: true });
    const migration = options.copyExistingData === false
      ? 'not_needed'
      : this.migrateManagedDataFolder(previous.effectivePath, normalizedTargetPath);
    if (migration === 'skipped_nested_target') {
      throw new Error('Trainer managed data folder cannot be nested inside its current data directory.');
    }
    await this.persistConfiguredManagedDataFolder(workspaceFolder, normalizedTargetPath);
    return {
      changed: true,
      previousPath: previous.effectivePath,
      next: this.getManagedDataFolderSnapshot(workspaceFolder),
      migration,
    };
  }

  async resetManagedDataFolder(
    workspaceFolder?: string,
    options: ManagedDataFolderConfigureOptions = {},
  ): Promise<ManagedDataFolderChangeResult> {
    const previous = this.getManagedDataFolderSnapshot(workspaceFolder);
    const defaultPath = this.resolveDefaultSidecarDataDirectory();
    if (pathsEqual(previous.effectivePath, defaultPath) && !previous.configuredPath) {
      return {
        changed: false,
        previousPath: previous.effectivePath,
        next: previous,
        migration: 'not_needed',
      };
    }

    if (isNestedPath(previous.effectivePath, defaultPath)) {
      throw new Error('Trainer managed data folder cannot be nested inside its current data directory.');
    }
    if (!directoryIsEmpty(defaultPath) && !options.allowExistingTarget) {
      throw new Error(
        'The recommended Trainer data folder already contains data. Choose a new empty folder or use workspace recovery.',
      );
    }

    await this.stopForManagedDataTransfer();
    fs.mkdirSync(defaultPath, { recursive: true });
    const migration = options.copyExistingData === false
      ? 'not_needed'
      : this.migrateManagedDataFolder(previous.effectivePath, defaultPath);
    if (migration === 'skipped_nested_target') {
      throw new Error('Trainer managed data folder cannot be nested inside its current data directory.');
    }
    await this.persistConfiguredManagedDataFolder(workspaceFolder, undefined);
    return {
      changed: true,
      previousPath: previous.effectivePath,
      next: this.getManagedDataFolderSnapshot(workspaceFolder),
      migration,
    };
  }

  /**
   * Run a managed-data switch as the only sidecar operation in flight. A launch that the switch
   * stops is retried once the switch has installed the new folder; requests arriving meanwhile
   * wait for the switch instead of racing it.
   */
  async withManagedDataSwitch<T>(operation: () => Promise<T>): Promise<T> {
    let release = () => undefined as void;
    const previous = this.managedDataSwitch;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.managedDataSwitch = gate;
    try {
      await previous;
      return await operation();
    } finally {
      release();
      if (this.managedDataSwitch === gate) {
        this.managedDataSwitch = undefined;
      }
    }
  }

  private currentTerminatingPromise(): Promise<boolean> | undefined {
    return this.terminatingPromise;
  }

  private async waitForManagedDataSwitch(): Promise<void> {
    while (this.managedDataSwitch) {
      await this.managedDataSwitch;
    }
  }

  /**
   * Start the sidecar against the folder a switch has just installed. Only the switch itself calls
   * this, so it must not wait for the switch; requests that arrived meanwhile join its result.
   */
  async ensureRunningAfterManagedDataSwitch(): Promise<SidecarStatus> {
    return this.ensureRunningInternal(false);
  }

  async ensureRunning(): Promise<SidecarStatus> {
    if (this.ensurePromise) {
      return this.ensurePromise;
    }

    const ensurePromise = this.ensureRunningInternal();
    this.ensurePromise = ensurePromise;
    try {
      return await ensurePromise;
    } finally {
      if (this.ensurePromise === ensurePromise) {
        this.ensurePromise = undefined;
      }
    }
  }

  private async ensureRunningInternal(waitForSwitch = true): Promise<SidecarStatus> {
    while (true) {
      if (waitForSwitch) {
        await this.waitForManagedDataSwitch();
      }
      const pendingTermination = this.currentTerminatingPromise();
      if (pendingTermination) {
        await pendingTermination.catch(() => undefined);
        continue;
      }
      if (this.managedDataScopeRestartPending) {
        await this.stop();
        this.managedDataScopeRestartPending = false;
        if (waitForSwitch && this.managedDataSwitch) {
          continue;
        }
      }

      if (this.startPromise) {
        return this.startPromise;
      }

      // Fresh health check: skip the probe entirely so back-to-back commands
      // never pay a round-trip (or a busy-loop stall) per action.
      const lastCheckAge = this.status.lastHealthcheckAt
        ? Date.now() - new Date(this.status.lastHealthcheckAt).getTime()
        : Number.POSITIVE_INFINITY;
      if (
        this.status.lifecycle === 'ready' &&
        this.status.port &&
        this.process !== this.terminatingChild &&
        (!this.process || (isChildProcessAlive(this.process) && (!this.spawnedChildren.has(this.process) || !this.process.pid || isOsPidAlive(this.process.pid)))) &&
        lastCheckAge < SIDECAR_DEFAULTS.healthCheckTtlMs
      ) {
        return this.getStatus();
      }

      if (this.status.port) {
        const probedPort = this.status.port;
        const probedProcess = this.process;
        const stopMarkBeforeProbe = this.requestedStops;
        const standaloneStopMarkBeforeProbe = this.standaloneStops;
        const healthy = await this.client.probeHealth(probedPort);
        // Re-check lifecycle invariants after awaiting probeHealth: a switch,
        // scope restart, stop(), or concurrent launch may have started while
        // the health request was in flight.
        if (waitForSwitch && this.managedDataSwitch) {
          continue;
        }
        const activeTermination = this.currentTerminatingPromise();
        if (activeTermination) {
          await activeTermination.catch(() => undefined);
          if (this.standaloneStops !== standaloneStopMarkBeforeProbe) {
            throw new SidecarStartInterruptedError();
          }
          continue;
        }
        if (this.managedDataScopeRestartPending) {
          continue;
        }
        if (this.startPromise) {
          return this.startPromise;
        }
        if (this.standaloneStops !== standaloneStopMarkBeforeProbe) {
          // A standalone stop() completed while probeHealth was in flight;
          // do not secretly spawn a replacement after the caller asked to stop.
          throw new SidecarStartInterruptedError();
        }
        if (this.requestedStops !== stopMarkBeforeProbe) {
          // A managed-data switch stopped and replaced the sidecar during
          // probeHealth; re-evaluate instead of failing the caller.
          continue;
        }
        if (this.process !== probedProcess || this.status.port !== probedPort) {
          continue;
        }
        if (healthy) {
          this.missedHealthProbes = 0;
          this.updateStatus({
            ...this.status,
            lifecycle: 'ready',
            lastHealthcheckAt: new Date().toISOString(),
            detailCode: 'ready',
            detail: undefined,
          });
          return this.getStatus();
        }

        if (isChildProcessAlive(this.process)) {
          if (this.shouldTolerateMissedHealthProbe()) {
            this.updateStatus({
              ...this.status,
              // A slow provider turn can occupy the sidecar long enough for a health
              // probe to miss. Keep the live process routable so follow-up commands
              // are not rejected before it has a chance to finish the active request.
              lifecycle: 'ready',
              lastHealthcheckAt: new Date().toISOString(),
              detailCode: 'healthProbeMissed',
              detail: undefined,
            });
            return this.getStatus();
          }

          // The child is alive but wedged: it missed enough probes that routing
          // to it only turns commands into timeouts. Exactly one process may
          // write the data directory, so the replacement waits for this one to
          // exit — stop() refuses (and this call fails) if it does not.
          this.logSidecarLine(
            `[sidecar] no health answer after ${this.missedHealthProbes} checks; restarting the unresponsive process`,
          );
          await this.stop();
          if (waitForSwitch && this.managedDataSwitch) {
            continue;
          }
          if (this.startPromise) {
            return this.startPromise;
          }
        }
      }

      if (this.process && !isChildProcessAlive(this.process)) {
        this.process = undefined;
        this.removeHostExitHook();
      }

      this.lastLaunchStoppedBySwitch = false;
      const startPromise = this.start();
      this.startPromise = startPromise;
      try {
        return await startPromise;
      } catch (error) {
        if (error instanceof SidecarStartInterruptedError && this.lastLaunchStoppedBySwitch) {
          // The switch that stopped this launch restarts the sidecar itself; nobody else may observe
          // the rejected launch meanwhile, so release it before waiting for the switch to finish.
          if (this.startPromise === startPromise) {
            this.startPromise = undefined;
          }
          await this.waitForManagedDataSwitch();
          continue;
        }
        throw error;
      } finally {
        if (this.startPromise === startPromise) {
          this.startPromise = undefined;
        }
      }
    }
  }

  /** Count one missed probe; true while the live child should still be kept. */
  private shouldTolerateMissedHealthProbe(): boolean {
    this.missedHealthProbes += 1;
    return this.missedHealthProbes < SIDECAR_DEFAULTS.maxMissedHealthProbes;
  }

  async stop(): Promise<void> {
    // Record the stop intent BEFORE awaiting startPromise so a launch still
    // inside resolveLaunchPort() aborts instead of spawning an orphan child.
    this.requestedStops += 1;
    if (!this.managedDataSwitch) {
      this.standaloneStops += 1;
    }
    if (!this.process && this.startPromise) {
      await this.startPromise.catch(() => undefined);
      if (this.process) {
        await this.stop();
        return;
      }
    }
    if (!this.process) {
      this.removeHostExitHook();
      this.updateStatus({
        ...this.status,
        lifecycle: 'stopped',
        detailCode: 'notRunning',
        detail: undefined,
      });
      return;
    }

    const child = this.process;
    const termination = this.terminateChild(child);
    this.terminatingChild = child;
    this.terminatingPromise = termination;
    let didExit: boolean;
    try {
      didExit = await termination;
    } finally {
      if (this.terminatingPromise === termination) {
        this.terminatingPromise = undefined;
        this.terminatingChild = undefined;
      }
    }

    if (!didExit) {
      this.updateStatus({
        ...this.status,
        lifecycle: 'error',
        detailCode: 'stopTimedOut',
        detail: undefined,
      });
      throw new Error('Sidecar did not stop before the workspace data operation timed out.');
    }
    if (this.process === child) {
      this.process = undefined;
      this.removeHostExitHook();
    }
    this.clearPidRecord(child.pid);
    if (this.startPromise) {
      await this.startPromise.catch(() => undefined);
    }

    this.updateStatus({
      lifecycle: 'stopped',
      host: SIDECAR_DEFAULTS.host,
      canStart: this.status.canStart,
      detailCode: 'stopped',
    });
  }

  async restart(): Promise<SidecarStatus> {
    if (this.restartPromise) return this.restartPromise;
    const pending = (async () => {
      await this.stop();
      return this.ensureRunning();
    })();
    this.restartPromise = pending;
    try { return await pending; } finally { if (this.restartPromise === pending) this.restartPromise = undefined; }
  }

  dispose(): void {
    if (!isChildProcessAlive(this.process)) this.removeHostExitHook();
    void this.stop().catch(() => undefined);
    this.disposeSidecarOutput();
    this.statusEmitter.dispose();
  }

  private readonly handleHostProcessExit = (): void => {
    const child = this.process;
    if (!child || !isChildProcessAlive(child) || !this.spawnedChildren.has(child)) {
      return;
    }
    if (process.platform !== 'win32' && this.detachedChildren.has(child) && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL');
        return;
      } catch {
        // Fall through to direct child.kill().
      }
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // Best effort during synchronous Node process exit.
    }
  };

  private ensureHostExitHook(): void {
    if (!this.hostExitHookRegistered) {
      this.hostExitHookRegistered = true;
      process.on('exit', this.handleHostProcessExit);
    }
  }

  private removeHostExitHook(): void {
    if (this.hostExitHookRegistered) {
      this.hostExitHookRegistered = false;
      process.removeListener('exit', this.handleHostProcessExit);
    }
  }

  private assertStartNotInterrupted(stopMark: number): void {
    if (this.requestedStops === stopMark) {
      return;
    }
    this.lastLaunchStoppedBySwitch = this.managedDataSwitch !== undefined;
    this.updateStatus({
      lifecycle: 'stopped',
      host: SIDECAR_DEFAULTS.host,
      canStart: this.status.canStart,
      detailCode: 'stopped',
    });
    throw new SidecarStartInterruptedError();
  }

  /** Buffer one line of status output through the capped tail and surface it promptly. */
  private logSidecarLine(line: string): void {
    this.recordSidecarOutput(`${line}\n`);
    this.flushSidecarOutput();
  }

  /** Accumulate raw sidecar output into the capped tail; flushes are throttled. */
  private recordSidecarOutput(text: string): void {
    this.outputTail = `${this.outputTail}${text}`.slice(
      -SidecarProcessManager.outputTailLimitChars,
    );
    this.pendingOutputChunk = `${this.pendingOutputChunk}${text}`.slice(
      -SidecarProcessManager.outputTailLimitChars,
    );
    if (!this.outputFlushTimer && !this.outputChannelClosed) {
      this.outputFlushTimer = setTimeout(() => {
        this.outputFlushTimer = undefined;
        this.flushSidecarOutput();
      }, SidecarProcessManager.outputFlushIntervalMs);
    }
  }

  private flushSidecarOutput(): void {
    if (this.outputChannelClosed || !this.pendingOutputChunk) {
      return;
    }
    const chunk = this.pendingOutputChunk;
    this.pendingOutputChunk = '';
    try {
      // Append incremental chunks while within the cap to avoid rewriting the
      // entire 256 KB buffer on every line; compact with replace() only when
      // the channel exceeds the bounded tail limit.
      if (
        typeof this.outputChannel.append === 'function' &&
        this.outputChannelChars + chunk.length <= SidecarProcessManager.outputTailLimitChars
      ) {
        this.outputChannel.append(chunk);
        this.outputChannelChars += chunk.length;
      } else {
        this.outputChannel.replace(this.outputTail);
        this.outputChannelChars = this.outputTail.length;
      }
    } catch {
      // The channel dies with its window ("Channel has been closed") while the
      // extension host can briefly outlive it. Stop writing instead of
      // turning every streamed chunk into an unhandled error.
      this.disposeSidecarOutput();
    }
  }

  private disposeSidecarOutput(): void {
    this.outputChannelClosed = true;
    if (this.outputFlushTimer) {
      clearTimeout(this.outputFlushTimer);
      this.outputFlushTimer = undefined;
    }
  }

  private async start(): Promise<SidecarStatus> {
    // Phase-A metric: engine process starts must stay at zero during pure UI
    // activity (visibility toggles, view switches, state syncs).
    recordSidecarStart();
    const stopMark = this.requestedStops;
    if (this.managedDataRootPath) {
      this.migrateGlobalStorageToLibraryRootIfNeeded();
    }
    if (this.buildLaunchCandidates(SIDECAR_DEFAULTS.portStart).length === 0) {
      const status: SidecarStatus = {
        lifecycle: 'unavailable',
        host: SIDECAR_DEFAULTS.host,
        canStart: false,
        ...this.getUnavailableLaunchStatus(),
      };
      this.updateStatus(status);
      return status;
    }
    const racedPorts = new Set<number>();
    await this.reclaimOrphanedSidecar();
    let port: number | undefined;
    let lastError: Error | undefined;
    while (true) {
      this.assertStartNotInterrupted(stopMark);
      try {
        port = await this.resolveLaunchPort(racedPorts);
      } catch (error) {
        this.assertStartNotInterrupted(stopMark);
        lastError = error instanceof Error ? error : new Error(String(error));
        break;
      }
      this.assertStartNotInterrupted(stopMark);
      const candidates = this.buildLaunchCandidates(port);
      if (candidates.length === 0) {
        const status: SidecarStatus = {
          lifecycle: 'unavailable',
          host: SIDECAR_DEFAULTS.host,
          canStart: false,
          ...this.getUnavailableLaunchStatus(),
        };
        this.updateStatus(status);
        return status;
      }

      let portRace = false;
      for (const candidate of candidates) {
        this.assertStartNotInterrupted(stopMark);
        try {
          return await this.launchCandidate(candidate, port, stopMark);
        } catch (error) {
          if (error instanceof SidecarStartInterruptedError) {
            throw error;
          }
          lastError = error instanceof Error ? error : new Error(String(error));
          this.logSidecarLine(
            `[sidecar] launch failed for ${candidate.command}: ${lastError.message}`,
          );
          if (isChildProcessAlive(this.process)) {
            break;
          }
          this.assertStartNotInterrupted(stopMark);
          // Another extension host may bind after our availability probe.
          // Only retry a new port once this attempt's child has stopped.
          portRace = /EADDRINUSE|address already in use|WinError 10048/i.test(lastError.message)
            || !(await isPortAvailable(port));
          this.assertStartNotInterrupted(stopMark);
          if (portRace) {
            racedPorts.add(port);
            break;
          }
        }
      }
      if (!portRace) {
        break;
      }
    }

    const status: SidecarStatus = {
      lifecycle: 'error',
      host: SIDECAR_DEFAULTS.host,
      port,
      canStart: true,
      detailCode: 'startFailed',
      detail: lastError?.message,
    };
    this.updateStatus(status);
    return status;
  }

  private async launchCandidate(
    candidate: LaunchCandidate,
    port: number,
    stopMark = this.requestedStops,
  ): Promise<SidecarStatus> {
    this.assertStartNotInterrupted(stopMark);
    // §三十六: spawn → ready latency for the perceived startup track.
    const sidecarSpawnStartedAt = Date.now();
    // TR-077: every sidecar launch gets a fresh per-instance token; the child
    // enforces it and every HTTP client we own presents it.
    this.instanceToken = randomUUID();
    this.client.setInstanceToken(this.instanceToken);

    this.logSidecarLine(
      `[sidecar] starting (${candidate.label}): ${candidate.command} ${candidate.args.join(' ')}`,
    );

    const detached = process.platform !== 'win32';
    const child = spawn(candidate.command, candidate.args, {
      cwd: candidate.cwd,
      env: {
        ...process.env,
        PATH: augmentLaunchPath(process.env.PATH),
        // Do not leak an embedding Python environment into the PyInstaller
        // sidecar; PYTHONHOME/PYTHONPATH can hide its bundled stdlib.
        PYTHONHOME: undefined,
        PYTHONPATH: undefined,
        PYTHONEXECUTABLE: undefined,
        TRAINER_HOST: SIDECAR_DEFAULTS.host,
        PYTHONUNBUFFERED: '1',
        TRAINER_PORT: String(port),
        TRAINER_SIDECAR_TOKEN: this.instanceToken ?? '',
        TRAINER_PARENT_PID: String(process.pid),
        TRAINER_PARENT_WATCH_STDIN: '1',
        TRAINER_DATA_DIR: this.resolveSidecarDataDirectory(),
        TRAINER_ENABLE_NETWORK_FETCH: vscode.workspace
          .getConfiguration('trainer')
          .get<boolean>('research.networkEnabled', true)
          ? 'true'
          : 'false',
        ...candidate.env,
      },
      stdio: 'pipe',
      detached,
      windowsHide: true,
    });
    this.spawnedChildren.add(child);
    if (detached) {
      this.detachedChildren.add(child);
    }
    child.stdin?.on('error', () => undefined);
    this.ensureHostExitHook();

    // Keep the last chunk of stderr so launch failures surface the actual
    // Python/import/port errors instead of a bare exit code.
    let stderrTail = '';
    child.stdout.on('data', (chunk) => {
      this.recordSidecarOutput(chunk.toString());
    });
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      this.recordSidecarOutput(text);
      stderrTail = `${stderrTail}${text}`.slice(-800);
    });

    const commandLine = `${candidate.command} ${candidate.args.join(' ')}`;
    this.process = child;
    this.writePidRecord(port, child.pid);
    this.missedHealthProbes = 0;
    this.updateStatus({
      lifecycle: 'starting',
      host: SIDECAR_DEFAULTS.host,
      port,
      pid: child.pid,
      commandLine,
      canStart: true,
      detailCode: 'waitingForHealth',
    });

    const exitPromise = new Promise<never>((_, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => {
        reject(new Error(`Sidecar exited before readiness (code=${code}, signal=${signal})`));
      });
    });

    const healthAbort = new AbortController();
    let healthError: unknown;
    try {
      await Promise.race([this.waitForHealth(port, healthAbort.signal), exitPromise]);
      if (!isChildProcessAlive(child)) {
        healthError = new Error(
          `Sidecar exited before readiness (code=${child.exitCode}, signal=${child.signalCode})`,
        );
      }
    } catch (error) {
      healthError = error;
    } finally {
      healthAbort.abort();
    }

    if (healthError) {
      const detail = enrichMacQuarantineHint(healthError instanceof Error ? healthError.message : String(healthError), candidate.command);
      const tail = stderrTail.trim();
      const enrichedDetail = tail ? `${detail}\nSidecar output: ${tail}` : detail;
      const didExit = await this.terminateChild(child);
      child.removeAllListeners('exit');
      child.removeAllListeners('error');
      child.on('error', () => undefined);
      if (this.requestedStops !== stopMark) {
        if (!didExit) {
          const message = `Sidecar failed to stop after interruption: ${enrichedDetail}`;
          this.updateStatus({
            lifecycle: 'error',
            host: SIDECAR_DEFAULTS.host,
            port,
            pid: child.pid,
            commandLine,
            canStart: true,
            detailCode: 'stopFailedAfterInterrupt',
            detail: enrichedDetail,
          });
          throw new Error(message);
        }
        // stop() arrived while this launch was still waiting for its health check: the process was
        // replaced on purpose. That is not a failed start and must not be reported as one.
        this.lastLaunchStoppedBySwitch = this.managedDataSwitch !== undefined;
        if (this.process === child) {
          this.process = undefined;
          this.removeHostExitHook();
        }
        this.updateStatus({
          lifecycle: 'stopped',
          host: SIDECAR_DEFAULTS.host,
          canStart: this.status.canStart,
          detailCode: 'stopped',
        });
        throw new SidecarStartInterruptedError();
      }
      if (!didExit) {
        const message = `Sidecar failed to start and did not stop cleanly: ${enrichedDetail}`;
        this.updateStatus({
          lifecycle: 'error',
          host: SIDECAR_DEFAULTS.host,
          port,
          pid: child.pid,
          commandLine,
          canStart: true,
          detailCode: 'startFailedDirtyStop',
          detail: enrichedDetail,
        });
        throw new Error(message);
      }
      if (this.process === child) {
        this.process = undefined;
        this.removeHostExitHook();
      }
      throw new Error(enrichedDetail);
    }

    child.removeAllListeners('exit');
    child.removeAllListeners('error');
    child.on('error', () => undefined);
    child.once('exit', (code, signal) => {
      this.clearPidRecord(child.pid);
      if (this.process === child) {
        this.process = undefined;
        this.removeHostExitHook();
        this.updateStatus({
          lifecycle: 'stopped',
          host: SIDECAR_DEFAULTS.host,
          canStart: true,
          detailCode: 'exited',
          detail: `code=${code}, signal=${signal}`,
        });
      }
    });

    recordSidecarReadyMs(Date.now() - sidecarSpawnStartedAt);
    const status: SidecarStatus = {
      lifecycle: 'ready',
      host: SIDECAR_DEFAULTS.host,
      port,
      pid: child.pid,
      commandLine,
      canStart: true,
      detailCode: 'ready',
      lastHealthcheckAt: new Date().toISOString(),
    };
    this.updateStatus(status);
    return status;
  }

  private async resolveLaunchPort(racedPorts: ReadonlySet<number>): Promise<number> {
    const { port: configuredPort, explicit } = this.readConfiguredSidecarPort();
    if (configuredPort !== undefined) {
      if (!racedPorts.has(configuredPort) && await isPortAvailable(configuredPort)) {
        return configuredPort;
      }
      this.logSidecarLine(`[sidecar] configured port ${configuredPort} is unavailable; using a managed fallback port.`);
      if (explicit && !this.didNotifyPortFallback) {
        // Only notify when the user explicitly configured a custom port (not the package.json default 8765).
        this.didNotifyPortFallback = true;
        void vscode.window?.showWarningMessage?.(
          sidecarPortFallbackMessage(configuredPort, resolveHostCommandLanguage()),
        );
      }
    }
    return findAvailablePort(SIDECAR_DEFAULTS.portStart, SIDECAR_DEFAULTS.portEnd, racedPorts);
  }

  private readConfiguredSidecarPort(): { port: number | undefined; explicit: boolean } {
    const config = vscode.workspace?.getConfiguration?.('trainer');
    const inspected = config?.inspect?.<unknown>('sidecar.port');
    const explicitRaw = inspected
      ? (inspected.workspaceFolderValue ?? inspected.workspaceValue ?? inspected.globalValue)
      : undefined;
    const rawPort = inspected ? (explicitRaw ?? inspected.defaultValue) : config?.get<unknown>('sidecar.port');
    const valid = typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65_535;
    return { port: valid ? rawPort : undefined, explicit: valid && (inspected ? explicitRaw !== undefined : true) };
  }

  private async terminateChild(child: ChildProcessWithoutNullStreams): Promise<boolean> {
    const sendSignal = (signal?: NodeJS.Signals): void => {
      const effectiveSignal = signal ?? 'SIGTERM';
      if (this.spawnedChildren.has(child) && child.pid) {
        void killProcessTree(child.pid, effectiveSignal);
      }
      if (process.platform !== 'win32' && this.detachedChildren.has(child) && child.pid) {
        try {
          process.kill(-child.pid, effectiveSignal);
          return;
        } catch (error) {
          if (isEsrchError(error) && !isChildProcessAlive(child)) {
            return;
          }
        }
      }
      child.kill(signal);
    };

    return new Promise<boolean>((resolve) => {
      let settled = false;
      let escalateTimer: NodeJS.Timeout | undefined;
      const finish = (value: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        if (escalateTimer) {
          clearTimeout(escalateTimer);
        }
        child.removeListener('exit', onExit);
        resolve(value);
      };
      const onExit = () => finish(true);
      const timeout = setTimeout(() => {
        if (!isChildProcessAlive(child)) {
          finish(true);
          return;
        }
        // Some sidecars ignore SIGTERM while shutting down; escalate to SIGKILL
        // so a stuck process cannot keep holding the launch port.
        try {
          sendSignal('SIGKILL');
        } catch (error) {
          finish(!isChildProcessAlive(child) || isEsrchError(error));
          return;
        }
        if (!isChildProcessAlive(child)) {
          finish(true);
          return;
        }
        escalateTimer = setTimeout(() => finish(!isChildProcessAlive(child)), 3_000);
      }, 5_000);
      child.once('exit', onExit);
      if (!isChildProcessAlive(child)) {
        if (process.platform !== 'win32' && this.detachedChildren.has(child) && child.pid) {
          try {
            process.kill(-child.pid, 'SIGTERM');
          } catch {
            // Process group already gone.
          }
        }
        finish(true);
        return;
      }
      try {
        sendSignal();
      } catch (error) {
        finish(!isChildProcessAlive(child) || isEsrchError(error));
        return;
      }
      if (!isChildProcessAlive(child)) {
        finish(true);
      }
    });
  }

  private async waitForHealth(port: number, signal?: AbortSignal): Promise<void> {
    const startedAt = Date.now();
    while (!signal?.aborted && Date.now() - startedAt < SIDECAR_DEFAULTS.startupTimeoutMs) {
      if (
        await this.client.probeHealth(
          port,
          SIDECAR_DEFAULTS.healthPath,
          SIDECAR_DEFAULTS.healthProbeTimeoutMs,
          signal,
        )
      ) {
        return;
      }
      if (signal?.aborted) {
        return;
      }
      // Tight poll: a localhost health check is sub-millisecond, so a 50ms
      // poll keeps detected readiness tightly aligned with actual server startup.
      await delayWithAbort(50, signal);
    }
    if (signal?.aborted) {
      return;
    }

    throw new Error(
      'Timed out waiting for the sidecar health check. The first launch after installing a new Trainer build can take longer; open Settings and restart the sidecar, then check the Trainer output channel if it still fails.',
    );
  }

  private async stopForManagedDataTransfer(): Promise<void> {
    if (this.process || this.startPromise || this.status.lifecycle === 'starting') {
      await this.stop();
    }
  }

  private getConfiguredManagedDataFolder(workspaceFolder?: string): string | undefined {
    const storageKey = this.getManagedDataFolderStorageKey(workspaceFolder);
    return this.getConfiguredManagedDataFolderForStorageKey(storageKey);
  }

  private getConfiguredManagedDataFolderForStorageKey(storageKey: string): string | undefined {
    const workspaceState = this.extensionContext.workspaceState;
    if (workspaceState?.get) {
      return normalizeOptionalDirectoryPath(workspaceState.get<string>(storageKey));
    }
    const globalState = this.extensionContext.globalState;
    if (globalState?.get) {
      return normalizeOptionalDirectoryPath(globalState.get<string>(storageKey));
    }
    return normalizeOptionalDirectoryPath(this.managedDataFolderFallback.get(storageKey));
  }

  private async persistConfiguredManagedDataFolder(
    workspaceFolder: string | undefined,
    configuredPath: string | undefined,
  ): Promise<void> {
    const storageKey = this.getManagedDataFolderStorageKey(workspaceFolder);
    await this.persistConfiguredManagedDataFolderForStorageKey(storageKey, configuredPath);
  }

  private async persistConfiguredManagedDataFolderForStorageKey(
    storageKey: string,
    configuredPath: string | undefined,
  ): Promise<void> {
    const normalizedPath = normalizeOptionalDirectoryPath(configuredPath);
    const workspaceState = this.extensionContext.workspaceState;
    if (workspaceState?.update) {
      await workspaceState.update(storageKey, normalizedPath);
      return;
    }
    const globalState = this.extensionContext.globalState;
    if (globalState?.update) {
      await globalState.update(storageKey, normalizedPath);
      return;
    }
    this.managedDataFolderFallback.set(storageKey, normalizedPath);
  }

  private getManagedDataFolderStorageKey(workspaceFolder?: string): string {
    if (this.managedDataRootId) {
      return `${STORAGE_KEYS.managedDataFolderByWorkspacePrefix}:root:${encodeURIComponent(
        this.managedDataRootId,
      )}`;
    }
    return this.getLegacyManagedDataFolderStorageKey(
      workspaceFolder ?? this.managedDataLegacyWorkspaceFolder,
    );
  }

  private getLegacyManagedDataFolderStorageKey(workspaceFolder?: string): string {
    return `${STORAGE_KEYS.managedDataFolderByWorkspacePrefix}:${
      workspaceFolder ? normalizeDirectoryPath(workspaceFolder) : '__default__'
    }`;
  }

  private resolveDefaultSidecarDataDirectory(): string {
    if (this.managedDataRootPath && isUsableLocalDataDirectory(this.managedDataRootPath)) {
      const libraryRuntimePath = path.join(this.managedDataRootPath, '.trainer', 'runtime');
      fs.mkdirSync(libraryRuntimePath, { recursive: true });
      return libraryRuntimePath;
    }
    const globalStoragePath = this.extensionContext.globalStorageUri.fsPath;
    const sidecarDataPath = this.managedDataRootId
      ? path.join(globalStoragePath, 'sidecar', 'roots', encodeURIComponent(this.managedDataRootId))
      : path.join(globalStoragePath, 'sidecar');
    fs.mkdirSync(sidecarDataPath, { recursive: true });
    return sidecarDataPath;
  }

  private migrateGlobalStorageToLibraryRootIfNeeded(): void {
    if (!this.managedDataRootPath || !isUsableLocalDataDirectory(this.managedDataRootPath)) {
      return;
    }
    const targetRuntimeDir = path.join(this.managedDataRootPath, '.trainer', 'runtime');
    if (hasTrainerDatabaseFile(targetRuntimeDir)) {
      return;
    }
    const globalStoragePath = this.extensionContext?.globalStorageUri?.fsPath;
    if (!globalStoragePath) {
      return;
    }
    const candidates = [
      this.managedDataRootId
        ? path.join(globalStoragePath, 'sidecar', 'roots', encodeURIComponent(this.managedDataRootId))
        : undefined,
      path.join(globalStoragePath, 'sidecar'),
    ].filter((candidate): candidate is string => Boolean(candidate));

    const source = candidates.find(
      (candidate) =>
        !pathsEqual(candidate, targetRuntimeDir) &&
        !isNestedPath(candidate, targetRuntimeDir) &&
        !isNestedPath(targetRuntimeDir, candidate) &&
        hasTrainerDatabaseFile(candidate),
    );
    if (!source) {
      return;
    }

    fs.mkdirSync(targetRuntimeDir, { recursive: true });
    if (directoryIsEmpty(targetRuntimeDir)) {
      this.migrateManagedDataFolder(source, targetRuntimeDir);
      return;
    }
    for (const childName of fs.readdirSync(source)) {
      const childSource = path.join(source, childName);
      const childTarget = path.join(targetRuntimeDir, childName);
      if (!fs.existsSync(childTarget)) {
        fs.cpSync(childSource, childTarget, { recursive: true });
      }
    }
  }

  private async migrateLegacyManagedDataFolderPointer(
    rootId: string,
    legacyWorkspaceFolder: string | undefined,
  ): Promise<void> {
    const rootStorageKey = `${STORAGE_KEYS.managedDataFolderByWorkspacePrefix}:root:${encodeURIComponent(
      rootId,
    )}`;
    if (this.getConfiguredManagedDataFolderForStorageKey(rootStorageKey)) {
      return;
    }

    const legacyStorageKey = this.getLegacyManagedDataFolderStorageKey(legacyWorkspaceFolder);
    const legacyConfiguredPath = this.getConfiguredManagedDataFolderForStorageKey(legacyStorageKey);
    if (!legacyConfiguredPath) {
      return;
    }

    await this.persistConfiguredManagedDataFolderForStorageKey(rootStorageKey, legacyConfiguredPath);
    await this.persistConfiguredManagedDataFolderForStorageKey(legacyStorageKey, undefined);
  }

  private migrateManagedDataFolder(sourcePath: string, targetPath: string): ManagedDataFolderChangeResult['migration'] {
    if (pathsEqual(sourcePath, targetPath)) {
      return 'not_needed';
    }
    if (!fs.existsSync(sourcePath)) {
      return 'source_missing';
    }
    if (isNestedPath(sourcePath, targetPath) || isNestedPath(targetPath, sourcePath)) {
      return 'skipped_nested_target';
    }
    if (!directoryIsEmpty(targetPath)) {
      return 'skipped_nonempty_target';
    }

    for (const childName of fs.readdirSync(sourcePath)) {
      const childSource = path.join(sourcePath, childName);
      const childTarget = path.join(targetPath, childName);
      fs.cpSync(childSource, childTarget, { recursive: true });
    }
    return 'copied';
  }

  private buildLaunchCandidates(port: number): LaunchCandidate[] {
    const bundledCandidates: LaunchCandidate[] = [];
    const bundledBinary = this.resolveBundledBinary();
    if (bundledBinary) {
      bundledCandidates.push({
        label: 'bundled-binary',
        command: bundledBinary,
        args: ['--host', SIDECAR_DEFAULTS.host, '--port', String(port)],
        cwd: path.dirname(bundledBinary),
      });
    }

    if (!this.canUseDevelopmentSourceSidecar()) {
      return bundledCandidates;
    }

    const serverDir = this.resolveServerDirectory();
    if (!serverDir) {
      return bundledCandidates;
    }

    const launcherScript = path.join(serverDir, 'run_sidecar.py');
    if (!fs.existsSync(launcherScript)) {
      return bundledCandidates;
    }

    if (this.isBundledServerDirectory(serverDir) && bundledCandidates.length === 0) {
      return [];
    }

    const sourceCandidates: LaunchCandidate[] = [];
    const localPython = this.resolveProjectPython(serverDir);
    if (localPython) {
      sourceCandidates.push({
        label: 'workspace-venv',
        command: localPython,
        args: [launcherScript, '--host', SIDECAR_DEFAULTS.host, '--port', String(port)],
        cwd: serverDir,
      });
    }

    resolveBareCommandCandidates('uv').forEach((command, index) => {
      sourceCandidates.push({
        label: index === 0 ? 'uv-run' : `uv-run-${index + 1}`,
        command,
        args: ['run', '--directory', serverDir, 'python', 'run_sidecar.py', '--host', SIDECAR_DEFAULTS.host, '--port', String(port)],
        cwd: serverDir,
      });
    });
    sourceCandidates.push(
      ...systemPythonCommands().map(({ label, command }) => ({
        label,
        command,
        args: [launcherScript, '--host', SIDECAR_DEFAULTS.host, '--port', String(port)],
        cwd: serverDir,
      })),
    );

    const preferSourceCandidates =
      sourceCandidates.length > 0 && !this.isBundledServerDirectory(serverDir);
    return preferSourceCandidates
      ? [...sourceCandidates, ...bundledCandidates]
      : [...bundledCandidates, ...sourceCandidates];
  }

  private resolveServerDirectory(): string | undefined {
    const bundledServer = path.join(this.extensionContext.extensionPath, 'bundled', 'server');
    const candidates = this.canUseDevelopmentSourceSidecar()
      ? [
          vscode.workspace.workspaceFolders?.[0]
            ? path.join(vscode.workspace.workspaceFolders[0].uri.fsPath, 'server')
            : undefined,
          path.resolve(this.extensionContext.extensionPath, '..', 'server'),
          bundledServer,
        ]
      : [bundledServer];

    for (const candidate of candidates) {
      if (candidate && fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
        if (!this.isBundledServerDirectory(candidate) && !fs.existsSync(path.join(candidate, 'run_sidecar.py'))) {
          continue;
        }
        return candidate;
      }
    }

    return undefined;
  }

  private canUseDevelopmentSourceSidecar(): boolean {
    return this.extensionContext.extensionMode === vscode.ExtensionMode.Development;
  }

  private resolveProjectPython(serverDir: string): string | undefined {
    const candidates = process.platform === 'win32'
      ? [
          path.join(serverDir, '.venv', 'Scripts', 'python.exe'),
          path.join(serverDir, '.venv-mac', 'Scripts', 'python.exe'),
        ]
      : [
          path.join(serverDir, '.venv-mac', 'bin', 'python'),
          path.join(serverDir, '.venv', 'bin', 'python'),
        ];

    return candidates.find((candidate) => fs.existsSync(candidate));
  }

  private isBundledServerDirectory(serverDir: string): boolean {
    const bundledServer = path.join(this.extensionContext.extensionPath, 'bundled', 'server');
    return path.resolve(serverDir) === path.resolve(bundledServer);
  }

  private resolveBundledBinary(): string | undefined {
    const platformKey = `${process.platform}-${process.arch}`;
    const bundledBinDir = path.join(
      this.extensionContext.extensionPath,
      'bundled',
      'bin',
      platformKey,
    );
    const executableName = process.platform === 'win32' ? 'trainer-sidecar.exe' : 'trainer-sidecar';
    const manifestPath = path.join(bundledBinDir, SIDECAR_BINARY_MANIFEST_FILE);
    if (!hasTrustedBundledBinaryManifest(manifestPath, platformKey, executableName)) {
      return undefined;
    }
    const candidates = [
      path.join(bundledBinDir, executableName),
      path.join(bundledBinDir, 'trainer-sidecar', executableName),
    ];

    return candidates.find((candidate) => {
      if (!fs.existsSync(candidate)) {
        return false;
      }

      try {
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    });
  }

  private getPidFilePath(): string {
    return path.join(this.resolveSidecarDataDirectory(), SIDECAR_PID_FILE);
  }

  private writePidRecord(port: number, pid: number | undefined): void {
    if (!Number.isInteger(pid) || (pid ?? 0) <= 0) {
      return;
    }
    try {
      const pidFile = this.getPidFilePath();
      fs.mkdirSync(path.dirname(pidFile), { recursive: true });
      const record: SidecarPidRecord = {
        pid: pid as number,
        parentPid: process.pid,
        port,
        startedAt: new Date().toISOString(),
      };
      fs.writeFileSync(pidFile, JSON.stringify(record), 'utf8');
    } catch {
      // Best-effort orphan tracking only.
    }
  }

  private clearPidRecord(pid?: number): void {
    try {
      const pidFile = this.getPidFilePath();
      if (!fs.existsSync(pidFile)) {
        return;
      }
      if (pid !== undefined) {
        const parsed = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as Partial<SidecarPidRecord>;
        if (parsed.pid !== undefined && parsed.pid !== pid) {
          return;
        }
      }
      fs.unlinkSync(pidFile);
    } catch {
      // Ignore cleanup errors on shutdown.
    }
  }

  private async reclaimOrphanedSidecar(): Promise<void> {
    let record: Partial<SidecarPidRecord> | undefined;
    const pidFile = this.getPidFilePath();
    try {
      if (!fs.existsSync(pidFile)) {
        return;
      }
      record = JSON.parse(fs.readFileSync(pidFile, 'utf8')) as Partial<SidecarPidRecord>;
    } catch {
      return;
    }
    const orphanPid = record?.pid;
    const oldParentPid = record?.parentPid;
    const orphanPort = record?.port;
    if (
      !Number.isInteger(orphanPid) ||
      !Number.isInteger(oldParentPid) ||
      !Number.isInteger(orphanPort) ||
      (orphanPid as number) <= 0 ||
      (orphanPid as number) === process.pid ||
      (oldParentPid as number) === process.pid
    ) {
      return;
    }
    // Never touch another live VS Code window's sidecar.
    if (isOsPidAlive(oldParentPid as number) || !isOsPidAlive(orphanPid as number)) {
      if (!isOsPidAlive(orphanPid as number)) {
        this.clearPidRecord(orphanPid as number);
      }
      return;
    }
    const healthy = await this.client.probeHealth(orphanPort as number).catch(() => false);
    if (!healthy) {
      return;
    }
    this.logSidecarLine(`[sidecar] reclaiming orphaned process pid=${orphanPid} on port=${orphanPort}.`);
    try {
      if (process.platform !== 'win32') {
        try {
          process.kill(-(orphanPid as number), 'SIGTERM');
        } catch {
          process.kill(orphanPid as number, 'SIGTERM');
        }
      } else {
        process.kill(orphanPid as number, 'SIGTERM');
      }
    } catch {
      // Process may have exited between probes.
    }
    await delayWithAbort(250);
    this.clearPidRecord(orphanPid as number);
  }

  private resolveSidecarDataDirectory(): string {
    return this.getManagedDataFolderSnapshot(
      this.managedDataLegacyWorkspaceFolder ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
    )
      .effectivePath;
  }

  /**
   * Why no launch candidate exists. The learner-facing sentence comes from the
   * copy table; only the missing runtime target travels as technical text.
   */
  private getUnavailableLaunchStatus(): { detailCode: SidecarDetailCode; detail?: string } {
    const serverDir = this.resolveServerDirectory();
    if (serverDir && this.isBundledServerDirectory(serverDir) && !this.resolveBundledBinary()) {
      const targetPlatform = `${process.platform}-${process.arch}`;
      const targetLabel = describeNativeRuntimeTarget(targetPlatform);
      return { detailCode: 'launchRuntimeMissing', detail: targetLabel };
    }
    return { detailCode: 'launchUnavailable' };
  }

  private updateStatus(status: SidecarStatus): void {
    this.status = status;
    this.statusEmitter.fire(this.getStatus());
  }
}

function isChildProcessAlive(child: ChildProcessWithoutNullStreams | undefined): boolean {
  return child !== undefined && child.exitCode === null && (child.signalCode ?? null) === null;
}

function isEsrchError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ESRCH'
  );
}

function delayWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function hasTrainerDatabaseFile(directory: string): boolean {
  return (
    fs.existsSync(path.join(directory, 'trainer.sqlite3')) ||
    fs.existsSync(path.join(directory, 'trainer.db'))
  );
}

function isUsableLocalDataDirectory(candidate?: string): boolean {
  const normalized = String(candidate || '').trim();
  if (!normalized || normalized.includes('://')) {
    return false;
  }
  if (
    process.platform === 'win32' &&
    (normalized.startsWith('/') || normalized.startsWith('\\')) &&
    !normalized.startsWith('\\\\')
  ) {
    return false;
  }
  try {
    fs.mkdirSync(normalized, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

function systemPythonCommands(): Array<Pick<LaunchCandidate, 'label' | 'command'>> {
  if (process.platform === 'win32') {
    return [{ label: 'system-python', command: 'python' }];
  }

  // A GUI-launched VS Code inherits a minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin)
  // that hides Homebrew and other user-installed interpreters. Probe the
  // well-known absolute locations first so the sidecar still starts without
  // launching VS Code from a terminal.
  const candidates: Array<Pick<LaunchCandidate, 'label' | 'command'>> = [];
  const absoluteCandidates: Array<Pick<LaunchCandidate, 'label' | 'command'>> = [
    { label: 'homebrew-python3.12', command: '/opt/homebrew/bin/python3.12' },
    { label: 'homebrew-python3', command: '/opt/homebrew/bin/python3' },
    { label: 'usrlocal-python3.12', command: '/usr/local/bin/python3.12' },
    { label: 'usrlocal-python3', command: '/usr/local/bin/python3' },
    { label: 'usrbin-python3', command: '/usr/bin/python3' },
  ];
  for (const candidate of absoluteCandidates) {
    try {
      if (fs.existsSync(candidate.command)) {
        candidates.push(candidate);
      }
    } catch {
      // Unreadable locations are skipped; bare commands below still apply
      // when Trainer runs with a full terminal PATH.
    }
  }
  candidates.push(
    { label: 'system-python3.12', command: 'python3.12' },
    { label: 'system-python3', command: 'python3' },
  );
  return candidates;
}

function resolveBareCommandCandidates(command: string): string[] {
  if (process.platform === 'win32') {
    return [command];
  }
  const candidates = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']
    .map((directory) => path.join(directory, command))
    .filter((candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    });
  candidates.push(command);
  return candidates;
}

function augmentLaunchPath(currentPath: string | undefined): string {
  if (process.platform === 'win32') {
    return currentPath ?? '';
  }
  // GUI-launched VS Code misses Homebrew and user-local bin directories;
  // append them so bare launch candidates (`python3`, `uv`) can resolve.
  const entries = (currentPath ?? '').split(path.delimiter).filter(Boolean);
  for (const directory of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/local/sbin']) {
    if (!entries.includes(directory)) {
      entries.push(directory);
    }
  }
  return entries.join(path.delimiter);
}

function describeNativeRuntimeTarget(targetPlatform: string): string {
  const labels: Record<string, string> = {
    'win32-x64': 'Windows x64',
    'win32-arm64': 'Windows ARM64',
    'darwin-x64': 'macOS Intel',
    'darwin-arm64': 'macOS Apple Silicon',
    'linux-x64': 'Linux x64',
    'linux-arm64': 'Linux ARM64',
  };
  return labels[targetPlatform] ?? targetPlatform;
}

function hasTrustedBundledBinaryManifest(
  manifestPath: string,
  platformKey: string,
  entryName: string,
): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!isRecord(parsed) || parsed.manifestVersion !== 1) {
      return false;
    }
    if (parsed.platform !== platformKey || parsed.entryName !== entryName) {
      return false;
    }
    if (!isRecord(parsed.sourceSnapshot)) {
      return false;
    }
    const { fileCount, sha256 } = parsed.sourceSnapshot;
    return (
      typeof fileCount === 'number' &&
      Number.isInteger(fileCount) &&
      fileCount >= 0 &&
      typeof sha256 === 'string' &&
      /^[a-f0-9]{64}$/i.test(sha256)
    );
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizeOptionalDirectoryPath(value: string | undefined): string | undefined {
  if (!value?.trim()) {
    return undefined;
  }
  return normalizeDirectoryPath(value);
}

function normalizeOptionalRootId(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized || undefined;
}

function normalizeDirectoryPath(value: string): string {
  return path.resolve(value.trim());
}

function pathsEqual(left: string, right: string): boolean {
  return comparableDirectoryPath(left) === comparableDirectoryPath(right);
}

function isNestedPath(basePath: string, candidatePath: string): boolean {
  const relative = path.relative(comparableDirectoryPath(basePath), comparableDirectoryPath(candidatePath));
  return (
    Boolean(relative) &&
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function comparableDirectoryPath(value: string): string {
  const normalized = normalizeDirectoryPath(value);
  if (process.platform === 'win32') {
    return normalized.toLowerCase();
  }
  return posixCanonicalPathForComparison(normalized);
}

function posixCanonicalPathForComparison(normalized: string): string {
  try {
    return fs.realpathSync(normalized);
  } catch {
    // The leaf may not exist yet (a migration target); canonicalize the
    // closest existing ancestor so aliases still compare as one directory.
    let current = normalized;
    for (let depth = 0; depth < 32; depth += 1) {
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
      try {
        const realParent = fs.realpathSync(current);
        const suffix = path.relative(current, normalized);
        return suffix ? path.join(realParent, suffix) : realParent;
      } catch {
        continue;
      }
    }
    return normalized;
  }
}

function directoryIsEmpty(targetPath: string): boolean {
  if (!fs.existsSync(targetPath)) {
    return true;
  }
  try {
    return fs.readdirSync(targetPath).length === 0;
  } catch {
    return false;
  }
}

async function findAvailablePort(
  start: number,
  end: number,
  racedPorts: ReadonlySet<number>,
): Promise<number> {
  for (let port = start; port <= end; port += 1) {
    if (!racedPorts.has(port) && await isPortAvailable(port)) {
      return port;
    }
  }

  throw new Error(`No free port found in ${start}-${end}.`);
}

async function isPortAvailable(port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, SIDECAR_DEFAULTS.host);
  });
}
