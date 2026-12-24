import fs from 'node:fs';
import path from 'node:path';

import { resolveTrainerHomeDir } from './trainerHomeDir';

export const LIBRARY_ROOT_REGISTRY_FILENAME = 'library-root.json';

export interface LibraryRootBindingRecord {
  schemaVersion: 1;
  libraryRootPath: string;
  updatedAt: string;
  updatedBy: string;
}

export function resolveLibraryRootRegistryPath(homeDir?: string): string {
  return path.join(homeDir ? path.resolve(homeDir) : resolveTrainerHomeDir(), LIBRARY_ROOT_REGISTRY_FILENAME);
}

export function readBoundLibraryRoot(homeDir?: string): string | undefined {
  const registryPath = resolveLibraryRootRegistryPath(homeDir);
  try {
    if (!fs.existsSync(registryPath)) {
      return undefined;
    }
    const parsed = JSON.parse(fs.readFileSync(registryPath, 'utf8')) as Partial<LibraryRootBindingRecord>;
    if (
      !parsed
      || typeof parsed !== 'object'
      || typeof parsed.libraryRootPath !== 'string'
      || !parsed.libraryRootPath.trim()
    ) {
      return undefined;
    }
    const candidate = path.resolve(parsed.libraryRootPath.trim());
    return fs.existsSync(candidate) && fs.statSync(candidate).isDirectory() ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export function writeBoundLibraryRoot(
  rootPath: string,
  options: { updatedBy?: string; homeDir?: string } = {},
): string {
  const normalizedRoot = path.resolve(rootPath);
  const registryPath = resolveLibraryRootRegistryPath(options.homeDir);
  const dir = path.dirname(registryPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore on read-only/virtual fs
    }
  }
  const payload: LibraryRootBindingRecord = {
    schemaVersion: 1,
    libraryRootPath: normalizedRoot,
    updatedAt: new Date().toISOString(),
    updatedBy: options.updatedBy ?? 'vscode',
  };
  const tempPath = `${registryPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(tempPath, 0o600);
    } catch {
      // ignore
    }
  }
  fs.renameSync(tempPath, registryPath);
  return registryPath;
}
