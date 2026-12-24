import os from 'node:os';
import path from 'node:path';

export const TRAINER_HOME_DIR_ENV = 'TRAINER_HOME_DIR';
export const TRAINER_FILE_STORE_ROOT_ENV = 'TRAINER_FILE_STORE_ROOT';

export function resolveTrainerHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env[TRAINER_HOME_DIR_ENV]?.trim() || env[TRAINER_FILE_STORE_ROOT_ENV]?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.join(os.homedir(), '.trainer');
}

export function resolveTrainerBrowserHomeDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveTrainerHomeDir(env), 'browser');
}
