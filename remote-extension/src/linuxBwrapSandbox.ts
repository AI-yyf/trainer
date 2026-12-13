import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';

let cachedBwrapPath: string | null | undefined;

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
    const probe = spawnSync(candidate, ['--ro-bind', '/', '/', '--', trueBin], {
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

/**
 * Wrap remote Linux verification inside `bwrap` with `--unshare-net` and a
 * kernel read-only mount over the workspace `cwd` when `bwrap` is usable.
 */
export function wrapLinuxBwrapVerification(
  executable: string,
  args: string[],
  cwd: string | undefined,
): { executable: string; args: string[] } {
  if (!cwd) {
    return { executable, args };
  }
  const bwrap = detectUsableLinuxBwrap();
  if (!bwrap) {
    return { executable, args };
  }
  return {
    executable: bwrap,
    args: [
      '--die-with-parent',
      '--unshare-net',
      '--dev-bind',
      '/',
      '/',
      '--ro-bind',
      cwd,
      cwd,
      '--',
      executable,
      ...args,
    ],
  };
}
