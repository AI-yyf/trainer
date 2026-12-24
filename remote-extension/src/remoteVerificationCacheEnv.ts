import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface RedirectedCacheEnv {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
}

/**
 * Redirect verifier/compiler caches into an owned temp directory so
 * `<ProjectRoot>` stays byte-clean even when Linux `bwrap` is unavailable.
 */
export function buildRedirectedVerificationCacheEnv(
  baseEnv: NodeJS.ProcessEnv,
  useBwrapTmpfs: boolean,
): RedirectedCacheEnv {
  if (useBwrapTmpfs) {
    return { env: { ...baseEnv, TMPDIR: '/tmp' }, cleanup: () => undefined };
  }
  const cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-remote-verify-cache-'));
  const sub = (name: string) => {
    const dir = path.join(cacheRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  return {
    env: {
      ...baseEnv,
      TMPDIR: sub('tmp'),
      RUFF_CACHE_DIR: sub('ruff'),
      MYPY_CACHE_DIR: sub('mypy'),
      PYTHONPYCACHEPREFIX: sub('pycache'),
      GOCACHE: sub('gocache'),
      CARGO_TARGET_DIR: sub('cargo-target'),
    },
    cleanup: () => {
      try {
        fs.rmSync(cacheRoot, { recursive: true, force: true });
      } catch {
        // best-effort temp cleanup
      }
    },
  };
}
