import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Crash-safe, Windows-lock-resilient filesystem helpers for staging
 * `~/.trainer/browser-capture`.
 *
 * Every file update writes to a sibling `.tmp` file first and swaps it into
 * place via `fs.renameSync` (retrying briefly on Windows `EBUSY`/`EPERM`/`EACCES`
 * while Chrome reads or reloads the unpacked directory).
 */

export const PREVIOUS_SIDEPANEL_ASSETS_FILE = '.trainer-prev-assets.json';

export const BUNDLE_JUNK_PATTERNS = [
  /^\.DS_Store$/,
  /^\._/,
  /\.map$/,
  /\.zip$/,
  /\.tmp$/,
  /~$/,
  /^\.trainer-prev-assets\.json$/,
];

const RETRYABLE_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EMFILE', 'ENFILE']);
const HASHED_SIDEPANEL_ASSET_RE =
  /^sidepanel\/assets\/.+-[A-Za-z0-9_-]{6,}\.(?:js|css|woff2?|ttf|wasm)$/i;
const SLEEP_BUFFER = typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : null;

export function isBundleJunk(name: string): boolean {
  return BUNDLE_JUNK_PATTERNS.some((pattern) => pattern.test(name));
}

/** Relative file paths of one capture bundle tree, junk and stray archives excluded. */
export function collectCaptureBundleFiles(rootDir: string, prefix = ''): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const files: string[] = [];
  for (const name of fs.readdirSync(rootDir).sort()) {
    if (isBundleJunk(name)) {
      continue;
    }
    const absolute = path.join(rootDir, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    const stats = fs.statSync(absolute);
    if (stats.isDirectory()) {
      files.push(...collectCaptureBundleFiles(absolute, relative));
    } else if (stats.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

export function filesHaveIdenticalBytes(sourcePath: string, targetPath: string): boolean {
  try {
    const srcStat = fs.statSync(sourcePath);
    const dstStat = fs.statSync(targetPath);
    if (srcStat.size !== dstStat.size) {
      return false;
    }
    return Buffer.compare(fs.readFileSync(sourcePath), fs.readFileSync(targetPath)) === 0;
  } catch {
    return false;
  }
}

export interface AtomicFsOps {
  mkdirSync?: typeof fs.mkdirSync;
  copyFileSync?: typeof fs.copyFileSync;
  writeFileSync?: typeof fs.writeFileSync;
  renameSync?: typeof fs.renameSync;
  rmSync?: typeof fs.rmSync;
  chmodSync?: typeof fs.chmodSync;
  readdirSync?: typeof fs.readdirSync;
  rmdirSync?: typeof fs.rmdirSync;
  sleepSync?: (ms: number) => void;
  maxRetries?: number;
}

function sleepBrieflySync(ms: number): void {
  if (ms <= 0) {
    return;
  }
  if (SLEEP_BUFFER && typeof Atomics !== 'undefined' && typeof Atomics.wait === 'function') {
    try {
      Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
      return;
    } catch {
      // Fall through to bounded spin when Atomics.wait is disallowed on main thread.
    }
  }
  const deadline = Date.now() + Math.min(ms, 50);
  while (Date.now() < deadline) {
    // Bounded short wait for transient OS file locks.
  }
}

function isRetryableFsError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && RETRYABLE_FS_CODES.has(code);
}

function runWithFsRetry<T>(operation: () => T, ops: AtomicFsOps = {}): T {
  const maxRetries = Math.max(1, Math.trunc(ops.maxRetries ?? 6));
  const sleep = ops.sleepSync ?? sleepBrieflySync;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxRetries; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      lastError = error;
      if (!isRetryableFsError(error) || attempt === maxRetries - 1) {
        throw error;
      }
      sleep(Math.min(10 * (attempt + 1), 50));
    }
  }
  throw lastError;
}

function siblingTempPath(targetPath: string): string {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const nonce = crypto.randomBytes(4).toString('hex');
  return path.join(dir, `.${base}.${process.pid}.${nonce}.tmp`);
}

function safeUnlink(targetPath: string, rmSync: typeof fs.rmSync): void {
  try {
    rmSync(targetPath, { force: true });
  } catch {
    // Best-effort temp cleanup.
  }
}

/**
 * Copy `sourcePath` into `targetPath` atomically via a sibling `.tmp` file so
 * Chrome or the sidecar never observes a half-written manifest, script, or JSON.
 */
export function copyFileAtomicWithRetry(
  sourcePath: string,
  targetPath: string,
  ops: AtomicFsOps = {},
): void {
  const mkdirSync = ops.mkdirSync ?? fs.mkdirSync;
  const copyFileSync = ops.copyFileSync ?? fs.copyFileSync;
  const renameSync = ops.renameSync ?? fs.renameSync;
  const rmSync = ops.rmSync ?? fs.rmSync;
  mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = siblingTempPath(targetPath);
  try {
    runWithFsRetry(() => copyFileSync(sourcePath, tempPath), ops);
    runWithFsRetry(() => renameSync(tempPath, targetPath), ops);
  } catch (error) {
    safeUnlink(tempPath, rmSync);
    throw error;
  }
}

/**
 * Write `data` into `targetPath` atomically via a sibling `.tmp` file with
 * optional POSIX permissions and bounded Windows lock retries.
 */
export function writeFileAtomicWithRetry(
  targetPath: string,
  data: string | Buffer,
  options: { mode?: number; encoding?: BufferEncoding } = {},
  ops: AtomicFsOps = {},
): void {
  const mkdirSync = ops.mkdirSync ?? fs.mkdirSync;
  const writeFileSync = ops.writeFileSync ?? fs.writeFileSync;
  const renameSync = ops.renameSync ?? fs.renameSync;
  const rmSync = ops.rmSync ?? fs.rmSync;
  const chmodSync = ops.chmodSync ?? fs.chmodSync;
  mkdirSync(path.dirname(targetPath), { recursive: true });
  const tempPath = siblingTempPath(targetPath);
  try {
    runWithFsRetry(() => {
      if (typeof data === 'string') {
        writeFileSync(tempPath, data, {
          encoding: options.encoding ?? 'utf8',
          ...(options.mode !== undefined ? { mode: options.mode } : {}),
        });
      } else {
        writeFileSync(tempPath, data, options.mode !== undefined ? { mode: options.mode } : undefined);
      }
    }, ops);
    runWithFsRetry(() => renameSync(tempPath, targetPath), ops);
    if (options.mode !== undefined) {
      try {
        chmodSync(targetPath, options.mode);
      } catch {
        // Ignore chmod failures on filesystems that do not support POSIX modes.
      }
    }
  } catch (error) {
    safeUnlink(tempPath, rmSync);
    throw error;
  }
}

/**
 * Best-effort file removal with bounded retries on transient OS file locks.
 * Returns `true` when the file was removed (or already absent), `false` if it
 * remained locked after all retries.
 */
export function removeFileWithRetry(targetPath: string, ops: AtomicFsOps = {}): boolean {
  const rmSync = ops.rmSync ?? fs.rmSync;
  try {
    runWithFsRetry(() => rmSync(targetPath, { force: true }), ops);
    return true;
  } catch (error) {
    if (isRetryableFsError(error)) {
      return false;
    }
    throw error;
  }
}

/** Remove empty directories walking up from `startDir` until `stopAtDir`. */
export function pruneEmptyParentDirs(
  startDir: string,
  stopAtDir: string,
  ops: AtomicFsOps = {},
): void {
  const readdirSync = ops.readdirSync ?? fs.readdirSync;
  const rmdirSync = ops.rmdirSync ?? fs.rmdirSync;
  const root = path.resolve(stopAtDir);
  let cursor = path.resolve(startDir);
  while (cursor !== root && cursor.startsWith(`${root}${path.sep}`)) {
    try {
      if (readdirSync(cursor).length > 0) {
        break;
      }
      rmdirSync(cursor);
    } catch {
      break;
    }
    cursor = path.dirname(cursor);
  }
}

export function isHashedSidepanelAsset(relativePath: string): boolean {
  const normalized = String(relativePath || '').replace(/\\/g, '/');
  return HASHED_SIDEPANEL_ASSET_RE.test(normalized);
}

/**
 * Read the list of previous-generation hashed sidepanel chunks kept for one
 * reload grace window so an already-open Side Panel never fails dynamic imports
 * while reload is deferred.
 */
export function readDeferredStaleAssets(targetDir: string): string[] {
  const ledgerPath = path.join(targetDir, PREVIOUS_SIDEPANEL_ASSETS_FILE);
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [];
    }
    const assets = (parsed as { assets?: unknown }).assets;
    if (!Array.isArray(assets)) {
      return [];
    }
    return assets
      .filter((entry): entry is string => typeof entry === 'string' && isHashedSidepanelAsset(entry))
      .sort();
  } catch {
    return [];
  }
}

export function writeDeferredStaleAssets(
  targetDir: string,
  assets: ReadonlyArray<string>,
  ops: AtomicFsOps = {},
): void {
  const ledgerPath = path.join(targetDir, PREVIOUS_SIDEPANEL_ASSETS_FILE);
  const filtered = [...new Set(assets.filter((entry) => isHashedSidepanelAsset(entry)))].sort();
  if (filtered.length === 0) {
    removeFileWithRetry(ledgerPath, ops);
    return;
  }
  writeFileAtomicWithRetry(
    ledgerPath,
    `${JSON.stringify({ schemaVersion: 1, assets: filtered }, null, 2)}\n`,
    { encoding: 'utf8' },
    ops,
  );
}
