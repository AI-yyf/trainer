import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { deflateRawSync } from 'node:zlib';

import type { ComposerLanguage } from '../../../shared/src/types';
import { BROWSER_CAPTURE } from '../core/constants';
import { browserCaptureHostCopy } from './hostCopy';

/**
 * Filesystem + platform helpers behind `trainer.browserCapture.install`.
 *
 * Kept free of the `vscode` module so the copy/open behaviour is unit-testable
 * without an extension host. The command layer owns every user-visible step
 * (information bars, clipboard, error surfacing).
 */

interface CaptureBundleMarker {
  schemaVersion: number;
  name?: string;
  version?: string;
  fileCount?: number;
  contentHash?: string;
}

export interface BootstrapPairSeed {
  schemaVersion: 1;
  code: string;
  baseUrl: string;
  workspaceId: string;
  workspaceName?: string;
  issuedAt: number;
  expiresAt: number;
}

const BUNDLE_JUNK_PATTERNS = [/^\.DS_Store$/, /^\._/, /\.map$/, /\.zip$/, /\.tmp$/, /~$/];

export function resolveInstalledCaptureDir(homeDir: string): string {
  return path.join(homeDir, BROWSER_CAPTURE.installedRelativeDir);
}

export function resolveInstalledCaptureZipPath(homeDir: string): string {
  return path.join(homeDir, BROWSER_CAPTURE.installedZipRelativePath);
}

/**
 * Resolve the `.zip` archive path alongside a staged capture install directory
 * (`~/.trainer/browser-capture` -> `~/.trainer/trainer-browser-capture.zip`).
 */
export function resolveCaptureZipPath(targetDir: string): string {
  return path.join(path.dirname(targetDir), BROWSER_CAPTURE.zipFileName);
}

/**
 * Resolve the learner-facing `.zip` output location:
 * - Honors `TRAINER_BROWSER_CAPTURE_ZIP_PATH` (absolute) when explicitly set.
 * - Keeps automated/test runs isolated beside `targetDir` when
 *   `TRAINER_BROWSER_CAPTURE_INSTALL_DIR` is overridden.
 * - Otherwise writes directly to `~/Desktop/trainer-browser-capture.zip`
 *   (falling back to `~/Downloads`, then `~/.trainer`) so the archive is
 *   immediately visible and draggable without hunting inside hidden folders.
 */
export function resolveCaptureZipOutputPath({
  targetDir,
  homeDir = os.homedir(),
  env = process.env,
  existsSync = fs.existsSync,
  statSync = fs.statSync,
}: {
  targetDir: string;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
  existsSync?: (candidate: string) => boolean;
  statSync?: (candidate: string) => { isDirectory(): boolean };
}): string {
  const configuredZip = String(env.TRAINER_BROWSER_CAPTURE_ZIP_PATH ?? '').trim();
  if (configuredZip) {
    if (!path.isAbsolute(configuredZip)) {
      throw new Error(
        'TRAINER_BROWSER_CAPTURE_ZIP_PATH must be an absolute .zip path so the capture archive cannot land in an ambiguous location.',
      );
    }
    return path.resolve(configuredZip);
  }
  if (String(env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR ?? '').trim()) {
    return resolveCaptureZipPath(targetDir);
  }
  for (const visibleDir of ['Desktop', 'Downloads']) {
    const candidateDir = path.join(homeDir, visibleDir);
    try {
      if (existsSync(candidateDir) && statSync(candidateDir).isDirectory()) {
        return path.join(candidateDir, BROWSER_CAPTURE.zipFileName);
      }
    } catch {
      // Fall through to the next visible directory candidate.
    }
  }
  return resolveCaptureZipPath(targetDir);
}

export function resolveManagedBrowserProfileDir({
  homeDir = os.homedir(),
  env = process.env,
}: {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const configured = String(env.TRAINER_BROWSER_PROFILE_DIR ?? '').trim();
  if (!configured) {
    return path.join(homeDir, BROWSER_CAPTURE.browserProfileRelativeDir);
  }
  if (!path.isAbsolute(configured)) {
    throw new Error(
      'TRAINER_BROWSER_PROFILE_DIR must be an absolute directory so the managed browser profile cannot land in an ambiguous location.',
    );
  }
  return path.resolve(configured);
}

/**
 * Managed install location. `TRAINER_BROWSER_CAPTURE_INSTALL_DIR` (absolute)
 * redirects it so automated runs — VSIX end-to-end harnesses, unit tests —
 * never touch the developer's real `~/.trainer/browser-capture`.
 */
export function resolveCaptureInstallDir({
  homeDir = os.homedir(),
  env = process.env,
}: {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
} = {}): string {
  const configured = String(env.TRAINER_BROWSER_CAPTURE_INSTALL_DIR ?? '').trim();
  if (!configured) {
    return resolveInstalledCaptureDir(homeDir);
  }
  if (!path.isAbsolute(configured)) {
    throw new Error(
      'TRAINER_BROWSER_CAPTURE_INSTALL_DIR must be an absolute directory so the capture install cannot land in an ambiguous location.',
    );
  }
  return path.resolve(configured);
}

function isBundleJunk(name: string): boolean {
  return BUNDLE_JUNK_PATTERNS.some((pattern) => pattern.test(name));
}

/** Relative file paths of one capture bundle tree, junk and stray archives excluded. */
function collectCaptureBundleFiles(rootDir: string, prefix = ''): string[] {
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

export function readCaptureBundleMarker(bundleDir: string): CaptureBundleMarker | undefined {
  const markerPath = path.join(bundleDir, BROWSER_CAPTURE.versionFileName);
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    return {
      schemaVersion: Number(record.schemaVersion ?? 0),
      name: typeof record.name === 'string' ? record.name : undefined,
      version: typeof record.version === 'string' ? record.version : undefined,
      fileCount: typeof record.fileCount === 'number' ? record.fileCount : undefined,
      ...(typeof record.contentHash === 'string' ? { contentHash: record.contentHash } : {}),
    };
  } catch {
    return undefined;
  }
}

export class CaptureBundleSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CaptureBundleSourceError';
  }
}

function filesHaveIdenticalBytes(sourcePath: string, targetPath: string): boolean {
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

const EXCLUDED_WEBVIEW_SIDEPANEL_ASSET_PREFIXES = [
  'browserPreviewHarness-',
  'browserSidecar-',
  'preview-',
  'main-',
];

interface CaptureSourceEntry {
  relative: string;
  sourcePath: string;
}

function collectWebviewSidepanelFallbackEntries(
  sourceDir: string,
  explicitDistDir?: string,
): CaptureSourceEntry[] {
  // Packaged VSIX installs omit `browser-capture/sidepanel/` to avoid duplicating
  // the compiled React workbench; materialize it on install from sibling `webview/dist/`.
  if (fs.existsSync(path.join(sourceDir, 'sidepanel', 'sidepanel.html'))) {
    return [];
  }
  const distDir = explicitDistDir ?? path.resolve(sourceDir, '..', 'webview', 'dist');
  const sidepanelHtml = path.join(distDir, 'sidepanel.html');
  const assetsDir = path.join(distDir, 'assets');
  if (!fs.existsSync(sidepanelHtml) || !fs.existsSync(assetsDir)) {
    return [];
  }
  const entries: CaptureSourceEntry[] = [
    { relative: 'sidepanel/sidepanel.html', sourcePath: sidepanelHtml },
  ];
  for (const name of fs.readdirSync(assetsDir).sort()) {
    if (
      isBundleJunk(name) ||
      EXCLUDED_WEBVIEW_SIDEPANEL_ASSET_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      continue;
    }
    const assetPath = path.join(assetsDir, name);
    if (fs.statSync(assetPath).isFile()) {
      entries.push({ relative: `sidepanel/assets/${name}`, sourcePath: assetPath });
    }
  }
  return entries;
}

/**
 * Sync the managed install directory with the bundle that shipped inside the
 * VSIX: changed/new files are written, unchanged files skip redundant writes,
 * and files from an older version are pruned so a stale manifest cannot
 * resurrect a removed script.
 */
export function installCaptureBundle({
  sourceDir,
  targetDir,
  sidepanelDistDir,
}: {
  sourceDir: string;
  targetDir: string;
  sidepanelDistDir?: string;
}): { targetDir: string; fileCount: number; version?: string; contentHash?: string; updated: boolean } {
  const manifestRelative = 'manifest.json';
  if (!fs.existsSync(path.join(sourceDir, manifestRelative))) {
    throw new CaptureBundleSourceError(
      `Trainer Capture bundle is missing ${manifestRelative} in ${sourceDir}.`,
    );
  }

  const bundleEntries: CaptureSourceEntry[] = collectCaptureBundleFiles(sourceDir).map(
    (relative) => ({ relative, sourcePath: path.join(sourceDir, relative) }),
  );
  const existingRelatives = new Set(bundleEntries.map((entry) => entry.relative));
  for (const fallbackEntry of collectWebviewSidepanelFallbackEntries(sourceDir, sidepanelDistDir)) {
    if (!existingRelatives.has(fallbackEntry.relative)) {
      bundleEntries.push(fallbackEntry);
      existingRelatives.add(fallbackEntry.relative);
    }
  }

  fs.mkdirSync(targetDir, { recursive: true });

  // Write payload files and prune stale assets BEFORE updating manifest.json
  // and trainer-browser-capture.json, so any observer watching the marker or
  // reloading the unpacked extension never sees a half-synced tree.
  const deferredOrder = [manifestRelative, BROWSER_CAPTURE.versionFileName];
  const deferredSet = new Set(deferredOrder);
  const payloadEntries = bundleEntries.filter((entry) => !deferredSet.has(entry.relative));
  const deferredEntries = deferredOrder
    .map((relative) => bundleEntries.find((entry) => entry.relative === relative))
    .filter((entry): entry is CaptureSourceEntry => entry !== undefined);

  const copied = new Set<string>(existingRelatives);
  let updated = false;

  for (const entry of payloadEntries) {
    const to = path.join(targetDir, entry.relative);
    if (!filesHaveIdenticalBytes(entry.sourcePath, to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(entry.sourcePath, to);
      updated = true;
    }
  }

  for (const relative of collectCaptureBundleFiles(targetDir)) {
    if (!copied.has(relative) && relative !== 'browser-home.json') {
      fs.rmSync(path.join(targetDir, relative), { force: true });
      updated = true;
    }
  }

  for (const entry of deferredEntries) {
    const to = path.join(targetDir, entry.relative);
    if (!filesHaveIdenticalBytes(entry.sourcePath, to)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(entry.sourcePath, to);
      updated = true;
    }
  }

  const marker = readCaptureBundleMarker(sourceDir);
  return {
    targetDir,
    fileCount: copied.size,
    version: marker?.version,
    contentHash: marker?.contentHash,
    updated,
  };
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    crc = CRC32_TABLE[(crc ^ buffer[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface CaptureZipEntry {
  name: string;
  data: Buffer;
}

export type CaptureZipCompression = 'store' | 'deflate';

interface SerializedZipPart {
  localChunks: Buffer[];
  centralChunks: Buffer[];
  entryCount: number;
  endOffset: number;
}

function serializeZipEntries(
  entries: ReadonlyArray<CaptureZipEntry>,
  {
    startOffset = 0,
    compression = 'store',
    seen = new Set<string>(),
  }: {
    startOffset?: number;
    compression?: CaptureZipCompression;
    seen?: Set<string>;
  } = {},
): SerializedZipPart {
  const localChunks: Buffer[] = [];
  const centralChunks: Buffer[] = [];
  let offset = startOffset;
  let entryCount = 0;
  const method = compression === 'deflate' ? 8 : 0;

  for (const entry of entries) {
    const normalizedName = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (
      !normalizedName ||
      normalizedName.includes('..') ||
      seen.has(normalizedName)
    ) {
      throw new Error(`Invalid or duplicate ZIP entry path: ${entry.name}`);
    }
    seen.add(normalizedName);

    const nameBytes = Buffer.from(normalizedName, 'utf8');
    const data = entry.data;
    const payload = method === 8 ? deflateRawSync(data, { level: 1 }) : data;
    const checksum = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed to extract (2.0)
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // fixed 1980-01-01 DOS time
    local.writeUInt16LE(0x0021, 12); // fixed 1980-01-01 DOS date
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28); // extra field length
    localChunks.push(local, nameBytes, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4); // made by UNIX, 3.0
    central.writeUInt16LE(20, 6); // version needed to extract
    central.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x0021, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal file attributes
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file mode 0644
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, nameBytes);

    offset += local.length + nameBytes.length + payload.length;
    entryCount += 1;
  }

  return { localChunks, centralChunks, entryCount, endOffset: offset };
}

function buildEocd(entryCount: number, centralSize: number, centralOffset: number): Buffer {
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entryCount, 8);
  eocd.writeUInt16LE(entryCount, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  eocd.writeUInt16LE(0, 20);
  return eocd;
}

/**
 * Build a standard PKZIP 2.0 archive in pure Node with zero external CLI
 * dependencies. Defaults to PKZIP STORE (method 0) so local drag-and-drop
 * packaging finishes in tens of milliseconds without blocking the VS Code
 * Extension Host thread, while Chromium's `ZipFileInstaller` extracts it
 * directly on macOS, Windows, and Linux.
 */
export function buildCaptureZipBuffer(
  entries: ReadonlyArray<CaptureZipEntry>,
  { compression = 'store' }: { compression?: CaptureZipCompression } = {},
): Buffer {
  const serialized = serializeZipEntries(entries, { compression });
  const centralSize = serialized.centralChunks.reduce((total, chunk) => total + chunk.length, 0);
  const eocd = buildEocd(serialized.entryCount, centralSize, serialized.endOffset);
  return Buffer.concat([...serialized.localChunks, ...serialized.centralChunks, eocd]);
}

/**
 * Append dynamic entries (such as a freshly minted `bootstrap-pair.json`) onto
 * a cached base ZIP buffer in O(extra bytes) without re-reading or rehashing
 * the 200 static extension files.
 */
export function appendEntriesToZipBuffer(
  baseZip: Buffer,
  extraEntries: ReadonlyArray<CaptureZipEntry>,
  {
    compression = 'store',
    existingNames,
  }: {
    compression?: CaptureZipCompression;
    existingNames?: ReadonlySet<string>;
  } = {},
): Buffer {
  if (extraEntries.length === 0) {
    return baseZip;
  }
  const eocdOffset = baseZip.length - 22;
  if (eocdOffset < 0 || baseZip.readUInt32LE(eocdOffset) !== 0x06054b50) {
    throw new Error('Base buffer is not a valid PKZIP archive.');
  }
  const baseCount = baseZip.readUInt16LE(eocdOffset + 10);
  const baseCentralSize = baseZip.readUInt32LE(eocdOffset + 12);
  const baseCentralOffset = baseZip.readUInt32LE(eocdOffset + 16);
  const baseLocalPart = baseZip.subarray(0, baseCentralOffset);
  const baseCentralPart = baseZip.subarray(baseCentralOffset, baseCentralOffset + baseCentralSize);

  const seen = new Set<string>(existingNames ?? []);
  const extra = serializeZipEntries(extraEntries, {
    startOffset: baseCentralOffset,
    compression,
    seen,
  });
  const extraCentralSize = extra.centralChunks.reduce((total, chunk) => total + chunk.length, 0);
  const newEocd = buildEocd(
    baseCount + extra.entryCount,
    baseCentralSize + extraCentralSize,
    extra.endOffset,
  );
  return Buffer.concat([
    baseLocalPart,
    ...extra.localChunks,
    baseCentralPart,
    ...extra.centralChunks,
    newEocd,
  ]);
}

const DYNAMIC_CAPTURE_ZIP_FILES = new Set<string>([
  BROWSER_CAPTURE.bootstrapPairFileName,
  'browser-home.json',
]);

interface CachedStaticZipBase {
  fingerprint: string;
  buffer: Buffer;
  names: Set<string>;
}

let cachedStaticZipBase: CachedStaticZipBase | undefined;

function buildStaticBundleFingerprint(
  sourceDir: string,
  staticFiles: ReadonlyArray<string>,
  compression: CaptureZipCompression,
): string {
  const parts = [`${path.resolve(sourceDir)}|${compression}|${staticFiles.length}`];
  for (const relative of staticFiles) {
    const stat = fs.statSync(path.join(sourceDir, relative));
    parts.push(`${relative}:${stat.size}:${Math.trunc(stat.mtimeMs)}`);
  }
  return parts.join('\n');
}

/**
 * Package a staged capture extension directory (including `manifest.json` at
 * archive root and any pre-seeded `bootstrap-pair.json`) into a single `.zip`
 * archive that Chromium browsers accept via drag-and-drop on
 * `chrome://extensions` when Developer Mode is enabled.
 */
export function packageCaptureBundleZip({
  sourceDir,
  zipPath = resolveCaptureZipPath(sourceDir),
  compression = 'store',
  includeBrowserHome = false,
}: {
  sourceDir: string;
  zipPath?: string;
  compression?: CaptureZipCompression;
  includeBrowserHome?: boolean;
}): { zipPath: string; fileCount: number; byteLength: number } {
  const manifestRelative = 'manifest.json';
  if (!fs.existsSync(path.join(sourceDir, manifestRelative))) {
    throw new CaptureBundleSourceError(
      `Trainer Capture bundle is missing ${manifestRelative} in ${sourceDir}.`,
    );
  }

  const relativeFiles = collectCaptureBundleFiles(sourceDir)
    .filter((relative) => includeBrowserHome || relative !== 'browser-home.json')
    .sort((left, right) => {
      if (left === manifestRelative) return -1;
      if (right === manifestRelative) return 1;
      return left.localeCompare(right);
    });

  const staticFiles: string[] = [];
  const dynamicFiles: string[] = [];
  for (const relative of relativeFiles) {
    if (DYNAMIC_CAPTURE_ZIP_FILES.has(relative)) {
      dynamicFiles.push(relative);
    } else {
      staticFiles.push(relative);
    }
  }

  const fingerprint = buildStaticBundleFingerprint(sourceDir, staticFiles, compression);
  let base = cachedStaticZipBase;
  if (!base || base.fingerprint !== fingerprint) {
    const staticEntries: CaptureZipEntry[] = staticFiles.map((relative) => ({
      name: relative,
      data: fs.readFileSync(path.join(sourceDir, relative)),
    }));
    base = {
      fingerprint,
      buffer: buildCaptureZipBuffer(staticEntries, { compression }),
      names: new Set(staticFiles),
    };
    cachedStaticZipBase = base;
  }

  const dynamicEntries: CaptureZipEntry[] = dynamicFiles.map((relative) => ({
    name: relative,
    data: fs.readFileSync(path.join(sourceDir, relative)),
  }));
  const archive = appendEntriesToZipBuffer(base.buffer, dynamicEntries, {
    compression,
    existingNames: base.names,
  });

  const parentDir = path.dirname(zipPath);
  fs.mkdirSync(parentDir, { recursive: true });
  const tempPath = path.join(
    parentDir,
    `.${path.basename(zipPath)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    fs.writeFileSync(tempPath, archive, { mode: 0o600 });
    fs.renameSync(tempPath, zipPath);
    try {
      fs.chmodSync(zipPath, 0o600);
    } catch {
      // Ignore chmod failures on filesystems that do not support POSIX modes.
    }
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort temp cleanup.
    }
    throw error;
  }

  return {
    zipPath,
    fileCount: relativeFiles.length,
    byteLength: archive.length,
  };
}

/** Platform command that opens a directory in the OS file manager. */
export function resolveOpenFolderCommand(
  targetDir: string,
  platform: string = process.platform,
): { command: string; args: string[] } {
  if (platform === 'darwin') {
    return { command: 'open', args: [targetDir] };
  }
  if (platform === 'win32') {
    return { command: 'explorer', args: [targetDir] };
  }
  return { command: 'xdg-open', args: [targetDir] };
}

/**
 * Platform command that reveals and highlights a specific file (such as
 * `trainer-browser-capture.zip`) in the OS file manager so the user can drag
 * it directly into the browser's extensions page.
 */
export function resolveRevealFileCommand(
  filePath: string,
  platform: string = process.platform,
): { command: string; args: string[] } {
  if (platform === 'darwin') {
    return { command: 'open', args: ['-R', filePath] };
  }
  if (platform === 'win32') {
    return { command: 'explorer', args: [`/select,${filePath}`] };
  }
  return { command: 'xdg-open', args: [path.posix.dirname(filePath)] };
}

/**
 * Open the folder best-effort: the caller always gets the directory path back
 * in the information bar, so a headless Linux host without xdg-open degrades
 * to "select this path manually" instead of failing the install.
 */
export function openCaptureFolder(
  targetDir: string,
  {
    platform = process.platform,
    spawnFn = spawn,
  }: {
    platform?: string;
    spawnFn?: typeof spawn;
  } = {},
): { command: string; args: string[]; spawned: boolean } {
  const { command, args } = resolveOpenFolderCommand(targetDir, platform);
  try {
    const child = spawnFn(command, args, { detached: true, stdio: 'ignore' });
    child.unref?.();
    return { command, args, spawned: true };
  } catch {
    return { command, args, spawned: false };
  }
}

/** Reveal the packaged `.zip` archive in the OS file manager best-effort. */
export function revealCaptureZip(
  zipPath: string,
  {
    platform = process.platform,
    spawnFn = spawn,
  }: {
    platform?: string;
    spawnFn?: typeof spawn;
  } = {},
): { command: string; args: string[]; spawned: boolean } {
  const { command, args } = resolveRevealFileCommand(zipPath, platform);
  try {
    const child = spawnFn(command, args, { detached: true, stdio: 'ignore' });
    child.unref?.();
    return { command, args, spawned: true };
  } catch {
    return { command, args, spawned: false };
  }
}

/**
 * The install guide shown on the information bar, localized through the
 * browser-capture host copy table (en-US by default). When `zipPath` is
 * supplied, guides the learner to drag the `.zip` archive onto the extensions
 * page (with the unpacked directory kept as fallback).
 */
export function captureInstallGuide(steps: {
  targetDir: string;
  zipPath?: string;
  version?: string;
  language?: ComposerLanguage;
}): string {
  const label = steps.version ? `Trainer Capture ${steps.version}` : 'Trainer Capture';
  const language = steps.language ?? 'en-US';
  const loadStep = steps.zipPath
    ? browserCaptureHostCopy(language, 'installStepDragZip', {
        zip: steps.zipPath,
        dir: steps.targetDir,
      })
    : browserCaptureHostCopy(language, 'installStepLoadUnpacked', { dir: steps.targetDir });
  return [
    browserCaptureHostCopy(language, 'installReady', { label }),
    browserCaptureHostCopy(language, 'installStepExtensions'),
    browserCaptureHostCopy(language, 'installStepDeveloperMode'),
    loadStep,
    browserCaptureHostCopy(language, 'installStepPair'),
  ].join('\n');
}


/**
 * Write a pre-seeded single-use handshake file (`bootstrap-pair.json`) into
 * the managed runtime unpack directory (`~/.trainer/browser-capture`).
 * Never called on repository source trees.
 */
export function writeBootstrapPairSeed(targetDir: string, seed: BootstrapPairSeed): string {
  fs.mkdirSync(targetDir, { recursive: true });
  const seedPath = path.join(targetDir, BROWSER_CAPTURE.bootstrapPairFileName);
  const serialized = `${JSON.stringify(seed, null, 2)}\n`;
  fs.writeFileSync(seedPath, serialized, { encoding: 'utf8', mode: 0o600 });
  return seedPath;
}

export function readBootstrapPairSeedFile(targetDir: string): BootstrapPairSeed | undefined {
  const seedPath = path.join(targetDir, BROWSER_CAPTURE.bootstrapPairFileName);
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    const code = typeof record.code === 'string' ? record.code.trim() : '';
    const baseUrl = typeof record.baseUrl === 'string' ? record.baseUrl.trim() : '';
    const workspaceId = typeof record.workspaceId === 'string' ? record.workspaceId.trim() : '';
    const issuedAt = Number(record.issuedAt ?? 0);
    const expiresAt = Number(record.expiresAt ?? 0);
    if (!code || !baseUrl || !Number.isFinite(expiresAt) || expiresAt <= 0) {
      return undefined;
    }
    return {
      schemaVersion: 1,
      code,
      baseUrl,
      workspaceId,
      ...(typeof record.workspaceName === 'string' && record.workspaceName.trim()
        ? { workspaceName: record.workspaceName.trim() }
        : {}),
      issuedAt: Number.isFinite(issuedAt) ? issuedAt : 0,
      expiresAt,
    };
  } catch {
    return undefined;
  }
}

export const CAPTURE_ONBOARDING_PROMPTED_FLAG = 'browserCapture.onboardingPrompted';

interface CaptureOnboardingState {
  prompted: boolean;
  prepared: boolean;
  paired: boolean;
}

export function shouldPromptCaptureOnboarding(state: CaptureOnboardingState): boolean {
  return !state.prompted && !state.prepared && !state.paired;
}
