import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

import type {
  RemoteCompanionCapabilities,
  RemoteCompanionRequest,
  RemoteCompanionResponse,
  RemoteDiagnostic,
  RemoteDirectoryEntry,
  RemoteEnvironment,
  RemoteFileStat,
  RemoteProcessSpec,
  RemoteSearchMatch,
  RemoteSearchRequest,
  RemoteSnapshotOptions,
  RemoteSnapshotResult,
} from '../../shared/src/remoteProtocol';
import { createVerificationSessionManager } from './verificationSessions';
import { resolveVerificationWorkspaceRoots, wrapLinuxBwrapVerification } from './linuxBwrapSandbox';
import { buildRedirectedVerificationCacheEnv } from './remoteVerificationCacheEnv';
const COMPANION_VERSION: string = (() => { try { return String((require('../../../package.json') as { version?: string }).version || '1.6.8'); } catch { return '1.6.8'; } })();

const MAX_READ_BYTES = 1_000_000;
const MAX_SEARCH_RESULTS = 200;
const MAX_SEARCH_FILE_BYTES = 500_000;

const verificationSessions = createVerificationSessionManager({
  spawnVerification: spawnVerificationProcess,
  environment: () => environment(),
});

export function activate(context: vscode.ExtensionContext): void {
  const capabilitiesCommand = vscode.commands.registerCommand(
    'trainer.remote.capabilities',
    () => describeCapabilities(),
  );
  const requestCommand = vscode.commands.registerCommand(
    'trainer.remote.request',
    (request: unknown) => handleRequest(request),
  );
  context.subscriptions.push(capabilitiesCommand, requestCommand);
}

export function deactivate(): void {
  // Losing the companion host means running verifications can no longer be
  // observed: mark them connection_lost and kill their trees so nothing
  // keeps executing unobserved on the remote machine.
  verificationSessions.disposeAll();
}

/**
 * Platform process control for the session manager. `shell: false` always —
 * the spec's executable and args are passed to the OS verbatim.
 */
function spawnVerificationProcess(
  spec: RemoteProcessSpec,
  cwd: string | undefined,
) {
  const detached = process.platform !== 'win32';
  const roots = resolveVerificationWorkspaceRoots(vscode.workspace.workspaceFolders, cwd);
  const wrapped = wrapLinuxBwrapVerification(spec.executable, spec.args, cwd, roots);
  const baseEnv = spec.env ? { ...process.env, ...spec.env } : process.env;
  const cacheEnv = buildRedirectedVerificationCacheEnv(baseEnv, wrapped.executable !== spec.executable);
  let child: ReturnType<typeof spawn>;
  try { child = spawn(wrapped.executable, wrapped.args, { cwd, env: cacheEnv.env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], detached }); }
  catch (err) { cacheEnv.cleanup(); throw err; }
  const stdoutChunks: Array<(chunk: string) => void> = [];
  const stderrChunks: Array<(chunk: string) => void> = [];
  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    for (const listener of stdoutChunks) {
      listener(chunk);
    }
  });
  child.stderr?.on('data', (chunk: string) => {
    for (const listener of stderrChunks) {
      listener(chunk);
    }
  });
  let sigkillTimer: ReturnType<typeof setTimeout> | undefined;
  child.once('close', () => {
    cacheEnv.cleanup();
    if (sigkillTimer !== undefined) {
      clearTimeout(sigkillTimer);
      sigkillTimer = undefined;
    }
  });
  const killTree = () => {
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      return;
    }
    const targetPid = child.pid;
    try {
      process.kill(-targetPid, 'SIGTERM');
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        return;
      }
    }
    if (sigkillTimer === undefined) {
      sigkillTimer = setTimeout(() => {
        sigkillTimer = undefined;
        if (child.exitCode !== null || child.signalCode !== null) {
          return;
        }
        try {
          process.kill(-targetPid, 'SIGKILL');
        } catch {
          try {
            child.kill('SIGKILL');
          } catch {
            // Child already terminated.
          }
        }
      }, 1500);
      sigkillTimer.unref?.();
    }
  };
  return {
    pid: child.pid,
    killTree,
    exited: new Promise<{ code: number | null; error?: string }>((resolve, reject) => {
      child.on('error', (error: Error) => reject(error));
      child.on('close', (code: number | null) => resolve({ code }));
    }),
    onStdout: (listener: (chunk: string) => void) => {
      stdoutChunks.push(listener);
    },
    onStderr: (listener: (chunk: string) => void) => {
      stderrChunks.push(listener);
    },
  };
}

function describeCapabilities(): RemoteCompanionCapabilities {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const folder = folders[0];
  return {
    protocol_version: 2, companion_version: COMPANION_VERSION,
    available: Boolean(folder),
    workspace_uri: folder?.uri.toString(),
    workspace_uris: folders.map((item) => item.uri.toString()),
    remote_name: vscode.env.remoteName || undefined,
    capabilities: {
      stat: Boolean(folder),
      read_file: Boolean(folder),
      list_directory: Boolean(folder),
      find_files: Boolean(folder),
      search_text: Boolean(folder),
      hash_artifact: Boolean(folder),
      diagnostics: Boolean(folder),
      environment: Boolean(folder),
      verify: Boolean(folder),
    },
  };
}

async function handleRequest(value: unknown): Promise<RemoteCompanionResponse> {
  if (!isRecord(value) || value.protocol_version !== 2 || typeof value.operation !== 'string') {
    return failure('invalid_request', 'Remote request has an invalid protocol shape.');
  }
  try {
    switch (value.operation) {
      case 'capabilities':
        return { ok: true, capabilities: describeCapabilities() };
      case 'stat':
        return { ok: true, stat: await statUri(value.uri) };
      case 'read_file':
        return { ok: true, content_base64: encode(await readFile(value.uri)) };
      case 'list_directory':
        return { ok: true, entries: await listDirectory(value.uri) };
      case 'find_files':
        return { ok: true, files: await findFiles(value.query) };
      case 'search_text':
        return { ok: true, matches: await searchText(value.query) };
      case 'hash_artifact':
        return { ok: true, artifact_hash: await hashArtifact(value.uri) };
      case 'diagnostics':
        return { ok: true, diagnostics: await diagnostics(value.uri) };
      case 'environment':
        return { ok: true, environment: await environment(value.uri) };
      case 'snapshot':
        return { ok: true, snapshot: await buildSnapshot(value.snapshot_options) };
      case 'verify_start': {
        // VS Code does not tell a command handler which extension called it, so
        // this cannot authenticate the caller. Workspace trust is the one
        // signal the companion does have: an untrusted workspace must not be
        // able to start a process here.
        if (!vscode.workspace.isTrusted) {
          return failure('workspace_untrusted', 'Remote verification needs a trusted workspace.');
        }
        return {
          ok: true,
          verification_session: await verifyStart(value.spec),
        };
      }
      case 'verify_status': {
        const status = verificationSessions.status(
          requireSessionId(value.session_id),
          boundedInteger(value.stdout_offset, 0, Number.MAX_SAFE_INTEGER, 0),
          boundedInteger(value.stderr_offset, 0, Number.MAX_SAFE_INTEGER, 0),
        );
        return { ok: true, verification_status: status };
      }
      case 'verify_cancel': {
        const status = verificationSessions.cancel(requireSessionId(value.session_id));
        return {
          ok: true,
          verification_cancelled: { session_id: status.session_id, state: status.state },
        };
      }
      default:
        return failure('unsupported_operation', `Unsupported remote operation: ${value.operation}.`);
    }
  } catch (error) {
    return failure('operation_failed', error instanceof Error ? error.message : String(error));
  }
}

class WorkspaceScopeError extends Error {}

const SKIPPABLE_ENTRY_ERROR_CODES = new Set(['ENOENT', 'ELOOP', 'ENOTDIR', 'EACCES', 'EPERM']);

function isSkippableEntryError(error: unknown): boolean {
  if (error instanceof WorkspaceScopeError) {
    return true;
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  return SKIPPABLE_ENTRY_ERROR_CODES.has(code);
}

function uriPathToLocalFsPath(uriPath: string): string {
  if (process.platform === 'win32' && /^\/[A-Za-z]:(?:\/|$)/.test(uriPath)) {
    return uriPath.slice(1);
  }
  return uriPath;
}

function normalizeUriPathForComparison(uriPath: string): string {
  if (process.platform === 'win32' && /^\/[A-Za-z]:(?:\/|$)/.test(uriPath)) {
    return `/${uriPath[1].toLowerCase()}${uriPath.slice(2)}`;
  }
  return uriPath;
}

function normalizeIncomingUriForFolder(
  uri: vscode.Uri,
  folder: vscode.WorkspaceFolder,
): vscode.Uri | undefined {
  if (uri.scheme === folder.uri.scheme && uri.authority === folder.uri.authority) {
    return uri;
  }
  // In VS Code Remote-SSH / WSL / Dev Containers, the local UI host holds
  // `vscode-remote://<remoteName>+<host>/...` URIs while the workspace
  // extension host running on the remote machine sees `file:///...` folders.
  // Accept UI-host remote URIs ONLY when they match this remote host's active
  // remoteName prefix, then normalize to `file://` so lexical + fs.realpath
  // containment below still fail closed on any path escape.
  const activeRemoteName = String(vscode.env.remoteName ?? '').trim().toLowerCase();
  if (
    folder.uri.scheme === 'file' &&
    uri.scheme === 'vscode-remote' &&
    activeRemoteName &&
    uri.authority.toLowerCase().startsWith(`${activeRemoteName}+`)
  ) {
    return vscode.Uri.file(uriPathToLocalFsPath(uri.path));
  }
  return undefined;
}

async function resolveUri(value: unknown): Promise<vscode.Uri> {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('A workspace URI is required.');
  }
  const parsed = vscode.Uri.parse(value, true);
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (folders.length === 0) {
    throw new Error('No workspace folder is open.');
  }
  let matchedCandidate: { folder: vscode.WorkspaceFolder; target: vscode.Uri } | undefined;
  let hadCompatibleAuthority = false;
  const foldersBySpecificity = [...folders].sort(
    (left, right) => right.uri.path.length - left.uri.path.length,
  );
  for (const folder of foldersBySpecificity) {
    const candidate = normalizeIncomingUriForFolder(parsed, folder);
    if (!candidate) {
      continue;
    }
    hadCompatibleAuthority = true;
    const relative = path.posix.relative(
      normalizeUriPathForComparison(folder.uri.path),
      normalizeUriPathForComparison(candidate.path),
    );
    if (relative.startsWith('../') || relative === '..' || path.posix.isAbsolute(relative)) {
      continue;
    }
    matchedCandidate = { folder, target: candidate };
    break;
  }
  if (!hadCompatibleAuthority) {
    throw new WorkspaceScopeError('Remote request URI belongs to a different workspace authority.');
  }
  if (!matchedCandidate) {
    throw new WorkspaceScopeError('Remote request URI is outside the active workspace.');
  }
  const { folder, target } = matchedCandidate;
  if (target.scheme === 'file') {
    // The workspace root itself may be a legitimate alias (for example
    // /tmp on macOS). Compare both real paths rather than rejecting aliases
    // or trusting a lexically contained symlink that points outside.
    const [rootPath, filePath] = await Promise.all([
      fs.realpath(folder.uri.fsPath), fs.realpath(target.fsPath),
    ]);
    const canonicalRelative = path.relative(rootPath, filePath);
    if (canonicalRelative === '..' || canonicalRelative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(canonicalRelative)) {
      throw new WorkspaceScopeError('Remote request URI is outside the canonical active workspace.');
    }
  }
  return target;
}

async function statUri(value: unknown): Promise<RemoteFileStat> {
  const uri = await resolveUri(value);
  const stat = await vscode.workspace.fs.stat(uri);
  return { uri: uri.toString(), type: stat.type, size: stat.size, mtime: stat.mtime };
}

async function readFile(value: unknown): Promise<Uint8Array> {
  const uri = await resolveUri(value);
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (bytes.byteLength > MAX_READ_BYTES) {
    throw new Error(`Remote file exceeds the ${MAX_READ_BYTES} byte limit.`);
  }
  return bytes;
}

async function listDirectory(value: unknown): Promise<RemoteDirectoryEntry[]> {
  const uri = await resolveUri(value);
  const entries = await vscode.workspace.fs.readDirectory(uri);
  return entries.map(([name, type]) => ({ name, type }));
}

async function findFiles(value: unknown): Promise<string[]> {
  const query = isRecord(value) ? value : {};
  const pattern = typeof query.pattern === 'string' && query.pattern.trim() ? query.pattern : '**/*';
  const exclude = typeof query.exclude === 'string' ? query.exclude : '{**/node_modules/**,**/.git/**,**/dist/**}';
  const maxResults = boundedInteger(query.max_results, 1, MAX_SEARCH_RESULTS, 100);
  const files = await vscode.workspace.findFiles(pattern, exclude, maxResults);
  const scoped: string[] = [];
  for (const uri of files) {
    try {
      await resolveUri(uri.toString());
      scoped.push(uri.toString());
    } catch (error) {
      if (!isSkippableEntryError(error)) throw error;
    }
  }
  return scoped;
}

async function searchText(value: unknown): Promise<RemoteSearchMatch[]> {
  const query = isRecord(value) ? value : {};
  const needle = typeof query.text === 'string' ? query.text : '';
  if (!needle.trim()) {
    throw new Error('A non-empty search text is required.');
  }
  const files = await findFiles(query);
  const matches: RemoteSearchMatch[] = [];
  for (const serializedUri of files) {
    if (matches.length >= MAX_SEARCH_RESULTS) break;
    const uri = vscode.Uri.parse(serializedUri, true);
    let bytes: Uint8Array;
    try {
      bytes = await readFile(uri.toString());
    } catch {
      continue;
    }
    if (bytes.byteLength > MAX_SEARCH_FILE_BYTES || bytes.includes(0)) continue;
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const lines = text.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (matches.length < MAX_SEARCH_RESULTS && line.toLocaleLowerCase().includes(needle.toLocaleLowerCase())) {
        matches.push({ uri: serializedUri, line: index + 1, text: line.slice(0, 400) });
      }
    });
  }
  return matches;
}

async function hashArtifact(value: unknown): Promise<string> {
  const bytes = await readFile(value);
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

async function diagnostics(value: unknown): Promise<RemoteDiagnostic[]> {
  let uri: vscode.Uri | undefined;
  if (typeof value === 'string' && value.trim()) {
    try {
      uri = await resolveUri(value);
    } catch (error) {
      if (error instanceof WorkspaceScopeError || !isSkippableEntryError(error)) {
        throw error;
      }
      return [];
    }
  }
  const records: Array<[vscode.Uri, vscode.Diagnostic[]]> = uri
    ? [[uri, vscode.languages.getDiagnostics(uri)]]
    : vscode.languages.getDiagnostics();
  const scoped: RemoteDiagnostic[] = [];
  for (const [itemUri, items] of records) {
    try { await resolveUri(itemUri.toString()); }
    catch (error) { if (isSkippableEntryError(error)) continue; throw error; }
    scoped.push(...items.map((item) => ({
      uri: itemUri.toString(), severity: item.severity, message: item.message,
      line: item.range.start.line + 1, character: item.range.start.character + 1,
    })));
  }
  return scoped;
}

async function environment(value?: unknown): Promise<RemoteEnvironment> {
  let folder = vscode.workspace.workspaceFolders?.[0];
  if (typeof value === 'string' && value.trim()) {
    const resolved = await resolveUri(value);
    const folders = [...(vscode.workspace.workspaceFolders ?? [])].sort(
      (left, right) => right.uri.path.length - left.uri.path.length,
    );
    const matched = folders.find((candidate) => {
      const normalized = normalizeIncomingUriForFolder(resolved, candidate);
      if (!normalized) {
        return false;
      }
      const relative = path.posix.relative(
        normalizeUriPathForComparison(candidate.uri.path),
        normalizeUriPathForComparison(normalized.path),
      );
      return !relative.startsWith('../') && relative !== '..' && !path.posix.isAbsolute(relative);
    });
    if (matched) {
      folder = matched;
    }
  }
  return {
    remote_name: vscode.env.remoteName || undefined,
    workspace_uri: folder?.uri.toString(),
    ...(folder?.uri.scheme === 'file' ? {
      canonical_workspace_uri: vscode.Uri.file(await fs.realpath(folder.uri.fsPath)).toString(),
    } : {}),
    os: process.platform,
    arch: process.arch,
    node_version: process.version,
    workspace_name: vscode.workspace.name || undefined,
  };
}

const DENIED_VERIFY_BINARIES = new Set([
  'sh', 'bash', 'zsh', 'dash', 'fish', 'csh', 'tcsh', 'ksh',
  'cmd', 'powershell', 'pwsh',
  'rm', 'rmdir', 'mv', 'cp', 'chmod', 'chown', 'ln', 'dd', 'mkfs', 'tee', 'touch', 'truncate',
  'git', 'curl', 'wget', 'scp', 'rsync', 'ssh', 'sudo', 'su', 'launchctl', 'open', 'osascript',
  'kill', 'pkill', 'killall', 'sed', 'awk', 'perl',
]);

// A verification run promises to leave the workspace as it found it. The
// runners below are the ones whose arguments cannot name code to execute: a
// package manager runs the scripts and packages its arguments name, a build
// tool runs the recipes, build scripts and generators the workspace defines,
// and a compiler writes its output. None of that is a check, so none of it is
// on this list — the host only ever asks for a pytest run.
const ALLOWED_VERIFY_RUNNERS = new Set([
  'pytest', 'python', 'python3', 'node',
  'vitest', 'jest', 'mocha', 'ctest',
  'tsc', 'eslint', 'ruff', 'mypy', 'pyright',
]);

/**
 * Options that make an otherwise read-only checker write to the workspace.
 * Node and Python have their own validators; this covers the rest.
 */
const DENIED_CHECKER_OPTIONS = new Set([
  '--fix', '--fix-only', '--fix-type', '--unsafe-fixes', '--add-noqa',
  '--out', '--outdir', '--outfile', '--output', '--output-file', '--outputfile',
  '--declaration', '--declarationdir', '--emitdeclarationonly', '--build', '--watch',
  '--incremental', '--tsbuildinfo', '--update', '--updatesnapshot', '--write',
  '--write-file', '--save', '--apply', '--report-dir', '--report-directory',
  '--report-filename', '--coverage-dir', '--coverage-directory',
  '--junitxml', '--junit-xml', '--cov-report', '--txt-report', '--html-report', '--createstub',
  '--basetemp', '--cache-dir', '--override-ini', '-o', '-b', '-w', '-d',
]);

const TRUSTED_POSIX_VERIFY_DIRS = new Set([
  '/usr/bin',
  '/usr/local/bin',
  '/opt/homebrew/bin',
]);

const ALLOWED_VERIFY_ENV_KEYS = new Set([
  'CI',
  'COLORTERM',
  'COLUMNS',
  'FORCE_COLOR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LINES',
  'NO_COLOR',
  'PYTHONIOENCODING',
  'PYTHONUNBUFFERED',
  'PYTHONUTF8',
  'TERM',
  'TZ',
]);

function normalizeVerifyBinaryName(executable: string): string {
  const base = path.posix.basename(executable.replace(/\\/g, '/')).trim().toLowerCase();
  return base.replace(/\.(?:exe|cmd|bat)$/, '');
}

function isTrustedVerifyExecutablePath(executable: string): boolean {
  const normalizedInput = executable.trim();
  if (!normalizedInput || normalizedInput.includes('\0')) {
    return false;
  }
  const hasPathSeparator =
    normalizedInput.includes('/') ||
    normalizedInput.includes('\\') ||
    /^[A-Za-z]:/.test(normalizedInput);
  if (!hasPathSeparator) {
    return (
      /^[A-Za-z0-9._+-]+$/.test(normalizedInput) &&
      normalizedInput !== '.' &&
      normalizedInput !== '..'
    );
  }
  if (normalizedInput.split(/[\\/]/).includes('..')) {
    return false;
  }
  if (!path.isAbsolute(normalizedInput)) {
    return false;
  }
  const resolved = path.resolve(normalizedInput);
  const resolvedExecPath = path.resolve(process.execPath);
  const sameAsExecPath =
    process.platform === 'win32'
      ? resolved.toLowerCase() === resolvedExecPath.toLowerCase()
      : resolved === resolvedExecPath;
  if (sameAsExecPath) {
    return true;
  }
  if (process.platform !== 'win32') {
    const dir = path.posix.dirname(resolved.replace(/\\/g, '/'));
    if (TRUSTED_POSIX_VERIFY_DIRS.has(dir)) {
      return true;
    }
  }
  return false;
}

const DENIED_NODE_LONG_OPTIONS = new Set([
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--test-reporter',
  '--test-reporter-destination',
  '--redirect-warnings',
  '--env-file',
  '--env-file-if-exists',
  '--diagnostic-dir',
  '--cpu-prof',
  '--cpu-prof-dir',
  '--cpu-prof-name',
  '--heap-prof',
  '--heap-prof-dir',
  '--heap-prof-name',
  '--report-on-fatalerror',
  '--report-on-signal',
  '--report-uncaught-exception',
  '--report-directory',
  '--report-filename',
  '--run',
  '--eval',
  '--print',
]);

const PYTHON_BOOL_SHORT_FLAGS = new Set('bBdEhIiOPqRsStuvVx?');
const PYTHON_ALLOWED_MODULES = new Set([
  'pytest',
  'unittest',
  'ruff',
  'pyright',
  'mypy',
  'doctest',
  'flake8',
  'black',
  'isort',
]);

function normalizeNodeLongOptionName(arg: string): string {
  const eqIndex = arg.indexOf('=');
  const rawName = eqIndex >= 0 ? arg.slice(0, eqIndex) : arg;
  return `--${rawName.slice(2).replace(/_/g, '-')}`;
}

function validateNodeVerificationArgs(args: string[]): void {
  let hasAllowedMode = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--') {
      break;
    }
    if (arg.startsWith('--')) {
      const normalizedOption = normalizeNodeLongOptionName(arg);
      if (DENIED_NODE_LONG_OPTIONS.has(normalizedOption)) {
        throw new Error(
          `Verification node option is not allowed: ${normalizedOption}.`,
        );
      }
      if (
        normalizedOption === '--test' ||
        normalizedOption === '--check' ||
        normalizedOption === '--version'
      ) {
        hasAllowedMode = true;
      }
      continue;
    }
    if (arg.startsWith('-') && arg.length > 1) {
      if (/^-[a-zA-Z]*[r]/.test(arg)) {
        throw new Error(
          'Verification node preload or file-redirect flags (-r/--require/--import/--loader) are not allowed.',
        );
      }
      if (/^-[a-zA-Z]*[ep]/.test(arg)) {
        throw new Error(
          'Verification inline eval (-e/-p/--eval/--print) is not allowed.',
        );
      }
      if (arg === '-c' || arg === '-v') {
        hasAllowedMode = true;
      }
      continue;
    }
  }
  if (!hasAllowedMode) {
    throw new Error(
      'Verification node run requires an explicit allowlisted mode (--test, --check, or --version); arbitrary scripts are not allowed.',
    );
  }
}

function validatePythonVerificationArgs(args: string[]): void {
  let sawVersion = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--' || arg === '-' || !arg.startsWith('-')) {
      throw new Error(
        'Verification python run requires an allowlisted -m <module> runner; arbitrary scripts are not allowed.',
      );
    }
    if (arg === '--version') {
      sawVersion = true;
      continue;
    }
    if (arg === '--check-hash-based-pycs') {
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) {
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j] ?? '';
      if (ch === 'V') {
        sawVersion = true;
        continue;
      }
      if (ch === 'W' || ch === 'X') {
        if (j + 1 === arg.length) {
          i += 1;
        }
        break;
      }
      if (ch === 'c') {
        throw new Error(
          'Verification python inline eval (-c) is not allowed.',
        );
      }
      if (ch === 'm') {
        const attached = arg.slice(j + 1);
        const moduleName = (attached.length > 0 ? attached : (args[i + 1] ?? '')).trim();
        if (!PYTHON_ALLOWED_MODULES.has(moduleName)) {
          throw new Error(
            `Verification python -m module is not allowed: ${moduleName || '<empty>'}.`,
          );
        }
        const moduleArgs = attached.length > 0 ? args.slice(i + 1) : args.slice(i + 2);
        if ((moduleName === 'black' || moduleName === 'isort') && !moduleArgs.some((entry) => entry === '--check' || entry === '--diff')) {
          throw new Error(`Verification python -m ${moduleName} requires --check or --diff.`);
        }
        validateCheckerArgs(moduleName, moduleArgs);
        return;
      }
      if (!PYTHON_BOOL_SHORT_FLAGS.has(ch)) {
        continue;
      }
    }
  }
  if (!sawVersion) {
    throw new Error(
      'Verification python run requires an allowlisted -m <module> runner.',
    );
  }
}

function pythonInvokesPytestModule(args: string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (arg === '--' || arg === '-' || !arg.startsWith('-')) {
      return false;
    }
    if (arg === '--check-hash-based-pycs') {
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) {
      continue;
    }
    for (let j = 1; j < arg.length; j += 1) {
      const ch = arg[j] ?? '';
      if (ch === 'W' || ch === 'X') {
        if (j + 1 === arg.length) {
          i += 1;
        }
        break;
      }
      if (ch === 'c') {
        return false;
      }
      if (ch === 'm') {
        const attached = arg.slice(j + 1);
        const moduleName = attached.length > 0 ? attached : (args[i + 1] ?? '');
        return moduleName === 'pytest';
      }
      if (!PYTHON_BOOL_SHORT_FLAGS.has(ch)) {
        continue;
      }
    }
  }
  return false;
}

/**
 * Options that turn a read-only checker into a writer. Node and Python have
 * their own validators; this covers every other runner on the allowlist.
 */
function validateCheckerArgs(binary: string, args: string[]): void {
  const sep = args.indexOf('--');
  const flagArgs = sep >= 0 ? args.slice(0, sep) : args;
  if (binary === 'ruff' && flagArgs.find((entry) => !entry.startsWith('-')) === 'format' && !flagArgs.some((entry) => entry === '--check' || entry === '--diff')) {
    throw new Error('Verification ruff format requires --check or --diff.');
  }
  if (binary === 'tsc' && !flagArgs.some((arg) => arg === '--noEmit' || arg === '--noEmit=true')) {
    throw new Error('Verification tsc run must pass --noEmit: a type check that emits is not a check.');
  }
  for (const arg of flagArgs) {
    if (!arg.startsWith('-')) continue;
    const normalized = arg.startsWith('--') ? `--${arg.slice(2, arg.indexOf('=') < 0 ? undefined : arg.indexOf('=')).replace(/_/g, '-').toLowerCase()}` : arg.toLowerCase();
    if (DENIED_CHECKER_OPTIONS.has(normalized)) throw new Error(`Verification option that writes to the workspace is not allowed: ${normalized}.`);
    if (!arg.startsWith('--') && /^-[a-zA-Z]*[uo]/.test(arg.toLowerCase())) throw new Error(`Verification option that writes to the workspace is not allowed: ${arg}.`);
  }
}

function validateVerificationSpec(executable: string, args: string[]): void {
  const binary = normalizeVerifyBinaryName(executable);
  if (!binary || DENIED_VERIFY_BINARIES.has(binary)) {
    throw new Error(`Verification executable is not allowed: ${binary || '<empty>'}.`);
  }
  const allowedVersionedPython = /^python3(?:\.\d+)*$/.test(binary);
  if (!ALLOWED_VERIFY_RUNNERS.has(binary) && !allowedVersionedPython) {
    throw new Error(`Verification executable is outside the verification allowlist: ${binary}.`);
  }
  if (!isTrustedVerifyExecutablePath(executable)) {
    throw new Error(`Verification executable path is not allowed: ${executable}.`);
  }
  if (binary === 'node') {
    validateNodeVerificationArgs(args);
    return;
  }
  if (binary === 'python' || binary === 'python3' || allowedVersionedPython) {
    validatePythonVerificationArgs(args);
    return;
  }
  validateCheckerArgs(binary, args);
}

function buildNonPollutingVerifyEnv(
  rawEnv: unknown,
  executable: string,
  args: string[],
): { env: Record<string, string>; args: string[] } {
  const env: Record<string, string> = {};
  if (isRecord(rawEnv)) {
    for (const [key, entry] of Object.entries(rawEnv)) {
      if (typeof key !== 'string' || typeof entry !== 'string') {
        continue;
      }
      if (/[\0\r\n]/.test(key) || /[\0\r\n]/.test(entry)) {
        continue;
      }
      const upper = key.toUpperCase();
      if (!ALLOWED_VERIFY_ENV_KEYS.has(upper)) {
        continue;
      }
      env[upper] = entry;
    }
  }
  env.PYTHONDONTWRITEBYTECODE = '1';
  const binary = normalizeVerifyBinaryName(executable);
  const runsPytest =
    binary === 'pytest' ||
    ((binary === 'python' || binary === 'python3' || /^python3(?:\.\d+)*$/.test(binary)) &&
      pythonInvokesPytestModule(args));
  if (!runsPytest) {
    return { env, args };
  }
  const hasCacheDir = args.some(
    (item) => item.includes('cache_dir=') || item.startsWith('--cache-clear'),
  );
  if (hasCacheDir) {
    return { env, args };
  }
  const tempCache = path.join(os.tmpdir(), 'trainer-remote-pytest-cache');
  return { env, args: [...args, '-o', `cache_dir=${tempCache}`] };
}

const MAX_SNAPSHOT_FILES = 600;
const MAX_SNAPSHOT_BINARY_BYTES = 16 * 1024 * 1024;
const MAX_SNAPSHOT_TOTAL_BINARY_BYTES = 24 * 1024 * 1024;
const SNAPSHOT_BINARY_EXT_RE = /\.(?:pdf|docx|xlsx|pptx|sqlite|db|png|jpe?g|webp|gif|zip)$/i;
const SNAPSHOT_PRIORITY_BASENAMES = new Set([
  'readme.md', 'readme', 'setup.py', 'pyproject.toml', 'requirements.txt',
  'package.json', 'cargo.toml', 'go.mod', 'cmakelists.txt', 'environment.yml',
]);

function snapshotContentPriority(uriPath: string): number {
  const lower = uriPath.replace(/\\/g, '/').toLowerCase();
  const base = lower.split('/').pop() || lower;
  const depth = uriPath.split('/').filter(Boolean).length;
  if (SNAPSHOT_PRIORITY_BASENAMES.has(base)) {
    return depth;
  }
  if (lower.endsWith('.md')) {
    return 10 + depth;
  }
  if (lower.endsWith('.py') || lower.endsWith('.ts') || lower.endsWith('.tsx')) {
    return 20 + depth;
  }
  return 40 + depth;
}

async function buildSnapshot(value: unknown): Promise<RemoteSnapshotResult> {
  const options = isRecord(value) ? (value as RemoteSnapshotOptions) : {};
  const pattern = typeof options.pattern === 'string' && options.pattern.trim() ? options.pattern : '**/*';
  const exclude =
    typeof options.exclude === 'string'
      ? options.exclude
      : '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/.venv/**,**/venv/**,**/__pycache__/**}';
  const listLimit = boundedInteger(options.list_limit, 1, MAX_SNAPSHOT_FILES, 400);
  const contentFileLimit = boundedInteger(options.content_file_limit, 1, 128, 48);
  const contentCharLimit = boundedInteger(options.content_char_limit, 1_000, 1_000_000, 400_000);
  const perFileCharLimit = boundedInteger(options.per_file_char_limit, 500, 200_000, 24_000);

  const rawFiles = await vscode.workspace.findFiles(pattern, exclude, listLimit);
  const resolvedEntries: Array<{ serialized: string; uri: vscode.Uri }> = [];
  const seenUris = new Set<string>();

  const uriCompareKey = (uri: vscode.Uri): string =>
    `${uri.scheme}://${uri.authority}${normalizeUriPathForComparison(uri.path)}`;
  const tryAddUri = async (raw: string): Promise<vscode.Uri | undefined> => {
    try {
      const resolved = await resolveUri(raw);
      const serialized = resolved.toString();
      const key = uriCompareKey(resolved);
      if (!seenUris.has(key)) {
        seenUris.add(key);
        resolvedEntries.push({ serialized, uri: resolved });
      }
      return resolved;
    } catch (error) {
      if (error instanceof WorkspaceScopeError) {
        return undefined;
      }
      return undefined;
    }
  };

  for (const item of rawFiles) {
    await tryAddUri(item.toString());
  }

  const extraUris: vscode.Uri[] = [];
  if (Array.isArray(options.extra_uris)) {
    for (const extra of options.extra_uris) {
      if (typeof extra !== 'string' || !extra.trim()) continue;
      const resolved = await tryAddUri(extra);
      if (resolved) {
        extraUris.push(resolved);
      }
    }
  }

  let activeUri: vscode.Uri | undefined;
  if (typeof options.active_uri === 'string' && options.active_uri.trim()) {
    activeUri = await tryAddUri(options.active_uri);
  }

  const files: Array<{ uri: string; size: number }> = [];
  const STAT_BATCH = 16;
  for (let offset = 0; offset < resolvedEntries.length; offset += STAT_BATCH) {
    const slice = resolvedEntries.slice(offset, offset + STAT_BATCH);
    const stats = await Promise.all(
      slice.map(async (entry) => {
        if (typeof vscode.workspace.fs.stat !== 'function') {
          try {
            const bytes = await vscode.workspace.fs.readFile(entry.uri);
            return { uri: entry.serialized, size: bytes.byteLength };
          } catch {
            return undefined;
          }
        }
        try {
          const st = await vscode.workspace.fs.stat(entry.uri);
          return { uri: entry.serialized, size: Number(st.size ?? 0) };
        } catch {
          return undefined;
        }
      }),
    );
    for (const item of stats) {
      if (item) {
        files.push(item);
      }
    }
  }

  const prioritized: vscode.Uri[] = [...extraUris];
  if (activeUri && !prioritized.some((u) => uriCompareKey(u) === uriCompareKey(activeUri!))) {
    prioritized.push(activeUri);
  }
  const ranked = [...resolvedEntries]
    .map((entry) => entry.uri)
    .sort((left, right) => snapshotContentPriority(left.path) - snapshotContentPriority(right.path));
  for (const candidate of ranked) {
    if (prioritized.length >= contentFileLimit + extraUris.length) {
      break;
    }
    const key = uriCompareKey(candidate);
    if (!prioritized.some((existing) => uriCompareKey(existing) === key)) {
      prioritized.push(candidate);
    }
  }

  const explicitUriSet = new Set([...extraUris, ...(activeUri ? [activeUri] : [])].map((u) => uriCompareKey(u)));
  const contents: RemoteSnapshotResult['contents'] = [];
  let usedChars = 0;
  let usedBinaryBytes = 0;
  for (const targetUri of prioritized) {
    const uriKey = targetUri.toString();
    const isExplicit = explicitUriSet.has(uriCompareKey(targetUri));
    if (!isExplicit && usedChars >= contentCharLimit) {
      break;
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(targetUri);
      const isBinary = bytes.includes(0) || SNAPSHOT_BINARY_EXT_RE.test(targetUri.path);
      if (isExplicit && isBinary) {
        if (bytes.byteLength <= 0 || bytes.byteLength > MAX_SNAPSHOT_BINARY_BYTES || usedBinaryBytes + bytes.byteLength > MAX_SNAPSHOT_TOTAL_BINARY_BYTES) continue;
        contents.push({ uri: uriKey, content: Buffer.from(bytes).toString('base64'), contentEncoding: 'base64', byteLength: bytes.byteLength });
        usedBinaryBytes += bytes.byteLength;
        continue;
      }
      if (bytes.byteLength > MAX_READ_BYTES || bytes.includes(0) || usedChars >= contentCharLimit) continue;
      const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      if (!decoded.trim()) continue;
      const trimmed = decoded.length > perFileCharLimit ? decoded.slice(0, perFileCharLimit) : decoded;
      contents.push({ uri: uriKey, content: trimmed });
      usedChars += trimmed.length;
    } catch {
      continue;
    }
  }

  return { files, contents };
}

async function resolveProjectPythonExecutable(
  executable: string,
  cwdFsPath: string | undefined,
): Promise<string> {
  if (!cwdFsPath) {
    return executable;
  }
  const normalized = executable.replace(/\\/g, '/').trim();
  if (normalized.includes('/')) {
    return executable;
  }
  const lower = normalized.toLowerCase().replace(/\.exe$/, '');
  if (lower !== 'python' && lower !== 'python3') {
    return executable;
  }
  let realCwd: string;
  try {
    realCwd = await fs.realpath(cwdFsPath);
  } catch {
    return executable;
  }
  for (const venvName of ['.venv', 'venv']) {
    const venvDir = path.join(cwdFsPath, venvName);
    const pyvenvCfg = path.join(venvDir, 'pyvenv.cfg');
    let realVenvDir = '';
    try {
      const cfgStat = await fs.lstat(pyvenvCfg);
      if (!cfgStat.isFile()) {
        continue;
      }
      realVenvDir = await fs.realpath(venvDir);
      const rel = path.relative(realCwd, realVenvDir);
      if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        continue;
      }
    } catch {
      continue;
    }
    const candidates =
      process.platform === 'win32'
        ? [path.join(venvDir, 'Scripts', 'python.exe')]
        : [path.join(venvDir, 'bin', 'python3'), path.join(venvDir, 'bin', 'python')];
    for (const candidate of candidates) {
      try {
        const realBinDir = await fs.realpath(path.dirname(candidate));
        const binRel = path.relative(realVenvDir, realBinDir);
        if (binRel === '..' || binRel.startsWith(`..${path.sep}`) || path.isAbsolute(binRel)) {
          continue;
        }
        const realCandidate = await fs.realpath(candidate);
        if (!(await fs.stat(realCandidate)).isFile() || !/^python(?:\d+(?:\.\d+)*)?(?:\.exe)?$/i.test(path.basename(realCandidate))) continue;
        await fs.access(candidate, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
  }
  return executable;
}

/**
 * Starts a verification session in the remote workspace. The spec's cwd is
 * workspace-validated; args stay structured end to end (protocol v2 has no
 * shell-string path at all).
 */
async function verifyStart(value: unknown): Promise<RemoteCompanionResponse['verification_session']> {
  const rawSpec = isRecord(value) ? value : {};
  const executable = typeof rawSpec.executable === 'string' ? rawSpec.executable.trim() : '';
  const rawArgs = Array.isArray(rawSpec.args) ? rawSpec.args.map((entry) => String(entry)) : [];
  if (!executable) {
    throw new Error('Verification requires an explicit executable.');
  }
  const cwdUri = typeof rawSpec.cwd === 'string' && rawSpec.cwd.trim()
    ? await resolveUri(rawSpec.cwd)
    : vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!cwdUri) throw new Error('Verification workspace is unavailable.');
  validateVerificationSpec(executable, rawArgs);

  const resolvedExecutable =
    cwdUri.scheme === 'file'
      ? await resolveProjectPythonExecutable(executable, cwdUri.fsPath)
      : executable;
  const { env, args } = buildNonPollutingVerifyEnv(rawSpec.env, executable, rawArgs);
  const spec: RemoteProcessSpec = {
    executable: resolvedExecutable,
    args,
    cwd: cwdUri.fsPath,
    timeout_ms: typeof rawSpec.timeout_ms === 'number' && rawSpec.timeout_ms > 0
      ? Math.min(Math.floor(rawSpec.timeout_ms), 2_147_483_647)
      : undefined,
    env,
  };
  const status = await verificationSessions.startSession(spec);
  return { session_id: status.session_id, state: status.state };
}

function requireSessionId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('A verification session id is required.');
  }
  return value;
}

function encode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function boundedInteger(value: unknown, min: number, max: number, fallback: number): number {
  const numeric = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, Math.min(max, numeric));
}

function failure(code: string, detail: string): RemoteCompanionResponse {
  return { ok: false, error: { code, detail } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
