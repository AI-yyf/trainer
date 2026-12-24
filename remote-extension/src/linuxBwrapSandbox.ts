import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

let cachedBwrapPath: string | null | undefined;

const CORE_OS_DIRS = ['/usr', '/bin', '/sbin', '/lib', '/lib64', '/lib32'] as const;
const CORE_ETC_ENTRIES = [
  '/etc/alternatives',
  '/etc/ld.so.cache',
  '/etc/ld.so.conf',
  '/etc/ld.so.conf.d',
  '/etc/localtime',
  '/etc/timezone',
  '/etc/ssl',
  '/etc/ca-certificates',
  '/etc/pki',
  '/etc/locale.alias',
  '/etc/default/locale',
  '/etc/terminfo',
  '/etc/protocols',
  '/etc/services',
  '/etc/nsswitch.conf',
  '/etc/magic',
  '/etc/mime.types',
] as const;

const FORBIDDEN_PREFIX_ROOTS = new Set([
  '/',
  '/home',
  '/root',
  '/Users',
  '/tmp',
  '/private/tmp',
  '/var',
  '/etc',
]);

function detectUsableLinuxBwrap(): string | null {
  if (cachedBwrapPath !== undefined) {
    return cachedBwrapPath;
  }
  if (process.platform !== 'linux') {
    cachedBwrapPath = null;
    return null;
  }
  const candidates = ['/usr/bin/bwrap', '/bin/bwrap', 'bwrap'];
  for (const candidate of candidates) {
    if (candidate.startsWith('/') && !fs.existsSync(candidate)) {
      continue;
    }
    const trueBin = fs.existsSync('/bin/true') ? '/bin/true' : '/usr/bin/true';
    const probeArgs = ['--die-with-parent', '--unshare-net', '--unshare-pid', '--unshare-ipc'];
    for (const sysRoot of CORE_OS_DIRS) {
      try {
        const stat = fs.lstatSync(sysRoot);
        if (stat.isSymbolicLink()) probeArgs.push('--symlink', fs.readlinkSync(sysRoot), sysRoot);
        else if (stat.isDirectory()) probeArgs.push('--ro-bind', sysRoot, sysRoot);
      } catch {
        // ignore absent multilib directory
      }
    }
    probeArgs.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--', trueBin);
    const probe = spawnSync(candidate, probeArgs, {
      stdio: 'ignore',
      timeout: 3000,
    });
    if (probe.status === 0) {
      cachedBwrapPath = candidate;
      return candidate;
    }
  }
  cachedBwrapPath = null;
  return null;
}

function isWithinLexical(candidate: string, root: string): boolean {
  const normCand = path.posix.resolve(candidate);
  const normRoot = path.posix.resolve(root);
  return normCand === normRoot || normCand.startsWith(normRoot === '/' ? '/' : `${normRoot}/`);
}

function resolveExecutablePrefix(executable: string, roRoots: readonly string[]): string[] {
  if (!executable || !path.posix.isAbsolute(executable)) {
    return [];
  }
  const exeDir = path.posix.dirname(path.posix.resolve(executable));
  const candidates = path.posix.basename(exeDir) === 'bin' && path.posix.dirname(exeDir) !== '/'
    ? [path.posix.dirname(exeDir), exeDir]
    : [exeDir];
  const homeDir = os.homedir();
  const normHome = homeDir ? path.posix.resolve(homeDir) : '';
  return candidates.filter((cand) => {
    if (FORBIDDEN_PREFIX_ROOTS.has(cand) || cand === '/usr' || cand.startsWith('/usr/')) {
      return false;
    }
    if (normHome && isWithinLexical(cand, normHome)) {
      return false;
    }
    if (roRoots.some((root) => isWithinLexical(cand, root) || isWithinLexical(root, cand))) {
      return false;
    }
    return fs.existsSync(cand);
  });
}

function normalizeWorkspaceRoots(
  cwd: string | undefined,
  workspaceRoots: string | readonly string[] | undefined,
): string[] {
  const rawList: Array<string | undefined> = Array.isArray(workspaceRoots)
    ? [...workspaceRoots, cwd]
    : [typeof workspaceRoots === 'string' ? workspaceRoots : undefined, cwd];
  const roPaths: string[] = [];
  for (const raw of rawList) {
    if (!raw || !fs.existsSync(raw)) continue;
    let resolved = raw;
    try {
      resolved = fs.realpathSync(raw);
    } catch {
      resolved = raw;
    }
    for (const candidate of [resolved, raw]) {
      if (!roPaths.includes(candidate)) roPaths.push(candidate);
    }
  }
  return roPaths;
}

/**
 * Pure empty-rootfs Linux `bwrap` argument builder (testable on all OSes).
 * Never emits `--dev-bind / /`; mounts only minimal OS dirs, `/etc/*`,
 * safe executable prefixes, `/dev`, `/proc`, isolated `/tmp`, and read-only
 * workspace roots.
 */
export function buildLinuxBwrapVerificationArgs(
  bwrapPath: string,
  executable: string,
  args: string[],
  cwd: string | undefined,
  workspaceRoots?: string | readonly string[],
): { executable: string; args: string[] } | null {
  const roPaths = normalizeWorkspaceRoots(cwd, workspaceRoots);
  if (roPaths.length === 0) {
    return null;
  }
  const bwrapArgs: string[] = [
    '--die-with-parent',
    '--unshare-net',
    '--unshare-pid',
    '--unshare-ipc',
  ];
  const mounted = new Set<string>();
  for (const sysRoot of CORE_OS_DIRS) {
    if (mounted.has(sysRoot) || !fs.existsSync(sysRoot)) continue;
    try {
      const stat = fs.lstatSync(sysRoot);
      if (stat.isSymbolicLink()) {
        bwrapArgs.push('--symlink', fs.readlinkSync(sysRoot), sysRoot);
        mounted.add(sysRoot);
      } else if (stat.isDirectory()) {
        bwrapArgs.push('--ro-bind', sysRoot, sysRoot);
        mounted.add(sysRoot);
      }
    } catch {
      // Skip unreadable optional system entries.
    }
  }
  for (const etcEntry of CORE_ETC_ENTRIES) {
    if (!mounted.has(etcEntry) && fs.existsSync(etcEntry)) {
      bwrapArgs.push('--ro-bind', etcEntry, etcEntry);
      mounted.add(etcEntry);
    }
  }
  for (const prefix of resolveExecutablePrefix(executable, roPaths)) {
    if (!mounted.has(prefix)) {
      bwrapArgs.push('--ro-bind', prefix, prefix);
      mounted.add(prefix);
    }
  }
  bwrapArgs.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp');
  for (const dir of roPaths) {
    bwrapArgs.push('--ro-bind', dir, dir);
  }
  if (cwd && fs.existsSync(cwd)) {
    bwrapArgs.push('--chdir', cwd);
  }
  bwrapArgs.push('--', executable, ...args);
  return { executable: bwrapPath, args: bwrapArgs };
}

export function resolveVerificationWorkspaceRoots(
  folders: ReadonlyArray<{ uri: { scheme?: string; fsPath?: string } }> | undefined,
  cwd: string | undefined,
): string[] {
  const roots = (folders ?? [])
    .filter((folder) => folder.uri.scheme === 'file' && folder.uri.fsPath)
    .map((folder) => folder.uri.fsPath as string);
  if (!cwd) {
    return roots;
  }
  const matching = roots
    .filter((root) => cwd === root || cwd.startsWith(root.endsWith(path.sep) ? root : `${root}${path.sep}`))
    .sort((a, b) => b.length - a.length);
  return [...matching, ...roots.filter((root) => !matching.includes(root))];
}

/**
 * Wrap remote Linux verification inside an empty-rootfs `bwrap` sandbox with
 * `--unshare-net` and kernel read-only mounts over every resolved workspace root.
 */
export function wrapLinuxBwrapVerification(
  executable: string,
  args: string[],
  cwd: string | undefined,
  workspaceRoots?: string | readonly string[],
): { executable: string; args: string[] } {
  const bwrap = detectUsableLinuxBwrap();
  if (!bwrap) {
    return { executable, args };
  }
  return buildLinuxBwrapVerificationArgs(bwrap, executable, args, cwd, workspaceRoots) ?? {
    executable,
    args,
  };
}
