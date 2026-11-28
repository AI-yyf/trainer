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
} from '../../shared/src/remoteProtocol';
import { createVerificationSessionManager } from './verificationSessions';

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
  const child = spawn(spec.executable, spec.args, {
    cwd,
    env: spec.env ? { ...process.env, ...spec.env } : process.env,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached,
  });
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
  const killTree = () => {
    if (child.pid === undefined || child.exitCode !== null) {
      return;
    }
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      return;
    }
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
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
  const folder = vscode.workspace.workspaceFolders?.[0];
  return {
    protocol_version: 2,
    available: Boolean(folder),
    workspace_uri: folder?.uri.toString(),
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
      case 'verify_start':
        return {
          ok: true,
          verification_session: await verifyStart(value.spec),
        };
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
  for (const folder of folders) {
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
      if (!(error instanceof WorkspaceScopeError)) throw error;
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
  const uri = typeof value === 'string' && value.trim() ? await resolveUri(value) : undefined;
  const records: Array<[vscode.Uri, vscode.Diagnostic[]]> = uri
    ? [[uri, vscode.languages.getDiagnostics(uri)]]
    : vscode.languages.getDiagnostics();
  const scoped: RemoteDiagnostic[] = [];
  for (const [itemUri, items] of records) {
    try { await resolveUri(itemUri.toString()); }
    catch (error) { if (error instanceof WorkspaceScopeError) continue; throw error; }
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
    const folders = vscode.workspace.workspaceFolders ?? [];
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

const ALLOWED_VERIFY_RUNNERS = new Set([
  'pytest', 'python', 'python3', 'node', 'npm', 'npx', 'pnpm', 'yarn',
  'vitest', 'jest', 'mocha', 'tsc', 'eslint', 'ruff', 'mypy', 'pyright',
  'cargo', 'go', 'dotnet', 'mvn', 'gradle', 'ctest', 'make', 'cmake', 'bazel',
  'java', 'javac', 'rustc', 'gcc', 'g++', 'clang', 'clang++',
]);

const MUTATING_INLINE_PATTERNS: readonly RegExp[] = [
  /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|unlink|unlinkSync|rmSync|rm|rmdir|rmdirSync|mkdir|mkdirSync|rename|renameSync|copyFile|copyFileSync|createWriteStream)\b/,
  /\bchild_process\b/,
  /\b(?:os\.remove|os\.unlink|os\.rename|os\.replace|os\.rmdir|os\.makedirs|os\.mkdir|os\.system|subprocess|shutil)\b/,
  /\.(?:write_text|write_bytes)\b/,
  /\bopen\s*\([^)]*,\s*['"][wax+]/,
];

function normalizeVerifyBinaryName(executable: string): string {
  const base = path.posix.basename(executable.replace(/\\/g, '/')).trim().toLowerCase();
  return base.replace(/\.(?:exe|cmd|bat)$/, '');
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
  const isRuntime =
    binary === 'node' || binary === 'python' || binary === 'python3' || allowedVersionedPython;
  if (!isRuntime) {
    return;
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    let inlineCode: string | undefined;
    if (arg === '-e' || arg === '-c' || arg === '--eval') {
      inlineCode = args[i + 1];
    } else if (arg.startsWith('--eval=')) {
      inlineCode = arg.slice('--eval='.length);
    } else if (/^-[ec].+/.test(arg)) {
      inlineCode = arg.slice(2);
    }
    if (inlineCode && MUTATING_INLINE_PATTERNS.some((pattern) => pattern.test(inlineCode))) {
      throw new Error('Verification inline script contains disallowed mutating or process primitives.');
    }
  }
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
      const upper = key.toUpperCase();
      if (upper === 'LD_PRELOAD' || upper === 'DYLD_INSERT_LIBRARIES') {
        continue;
      }
      if (upper === 'NODE_OPTIONS' && /(?:--require|--import|-r\b)/.test(entry)) {
        continue;
      }
      env[key] = entry;
    }
  }
  env.PYTHONDONTWRITEBYTECODE = '1';
  const binary = normalizeVerifyBinaryName(executable);
  const runsPytest =
    binary === 'pytest' ||
    ((binary === 'python' || binary === 'python3' || /^python3(?:\.\d+)*$/.test(binary)) &&
      args.some((item, idx) => item === 'pytest' && args[idx - 1] === '-m'));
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
  validateVerificationSpec(executable, rawArgs);
  const cwdUri = typeof rawSpec.cwd === 'string' && rawSpec.cwd.trim()
    ? await resolveUri(rawSpec.cwd)
    : vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!cwdUri) throw new Error('Verification workspace is unavailable.');

  const { env, args } = buildNonPollutingVerifyEnv(rawSpec.env, executable, rawArgs);
  const spec: RemoteProcessSpec = {
    executable,
    args,
    cwd: cwdUri.fsPath,
    timeout_ms: typeof rawSpec.timeout_ms === 'number' && rawSpec.timeout_ms > 0
      ? Math.floor(rawSpec.timeout_ms)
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
