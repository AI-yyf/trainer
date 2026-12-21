import * as fs from 'node:fs';
import * as path from 'node:path';

export function hasTrainerDatabaseFile(directory: string): boolean {
  return (
    fs.existsSync(path.join(directory, 'trainer.sqlite3')) ||
    fs.existsSync(path.join(directory, 'trainer.db'))
  );
}

/**
 * Pure read-only usability check for a local managed-data folder.
 * Walks up to the nearest existing ancestor and verifies it is a writable directory
 * without creating directories as a side effect.
 */
export function isUsableLocalDataDirectory(candidate?: string): boolean {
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
    let probe = path.resolve(normalized);
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) {
        return false;
      }
      probe = parent;
    }
    if (!fs.statSync(probe).isDirectory()) {
      return false;
    }
    fs.accessSync(probe, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function normalizeDirectoryPath(value: string): string {
  return path.resolve(value.trim());
}

export function pathsEqual(left: string, right: string): boolean {
  return comparableDirectoryPath(left) === comparableDirectoryPath(right);
}

export function isNestedPath(basePath: string, candidatePath: string): boolean {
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

export function directoryIsEmpty(targetPath: string): boolean {
  if (!fs.existsSync(targetPath)) {
    return true;
  }
  try {
    return fs.readdirSync(targetPath).length === 0;
  } catch {
    return false;
  }
}

export function isEsrchError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ESRCH'
  );
}

export function isOsPidAlive(pid: number): boolean {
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
