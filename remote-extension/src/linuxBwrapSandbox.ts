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
 * kernel read-only mount over the resolved workspace root (and `cwd` when
 * outside or distinct) when `bwrap` is usable.
 */
export function wrapLinuxBwrapVerification(
  executable: string,
  args: string[],
  cwd: string | undefined,
  workspaceRoot?: string,
): { executable: string; args: string[] } {
  if (!cwd && !workspaceRoot) {
    return { executable, args };
  }
  const bwrap = detectUsableLinuxBwrap();
  if (!bwrap) {
    return { executable, args };
  }
  const roPaths: string[] = [];
  for (const raw of [workspaceRoot, cwd]) {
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
  if (roPaths.length === 0) {
    return { executable, args };
  }
  const bindArgs = roPaths.flatMap((dir) => ['--ro-bind', dir, dir]);
  return {
    executable: bwrap,
    args: [
      '--die-with-parent',
      '--unshare-net',
      '--dev-bind',
      '/',
      '/',
      ...bindArgs,
      '--',
      executable,
      ...args,
    ],
  };
}
