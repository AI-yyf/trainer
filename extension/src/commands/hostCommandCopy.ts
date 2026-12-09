import { isComposerLanguage, type ComposerLanguage } from '../../../shared/src/types';
import type { CommandContext } from '../core/commandContext';
import { getWebviewPreferredLanguage } from './hostLanguageState';
import { ADMISSION_AND_REMOTE_HOST_COPY } from './hostCopy/admissionAndRemoteCopy';
import { BROWSER_SESSION_AND_SHELL_HOST_COPY } from './hostCopy/browserSessionAndShellCopy';
import { FILES_AND_EDITOR_HOST_COPY } from './hostCopy/filesAndEditorCopy';
import { RESOURCES_AND_SANDBOX_HOST_COPY } from './hostCopy/resourcesAndSandboxCopy';
import { hostUiLanguage } from './providerHostCopy';

/**
 * The editor API, loaded lazily.
 *
 * This module is a pure copy table. Requiring `vscode` at load time made every
 * command module that imports it unusable outside the editor, including the
 * restored behavioural tests that load those modules directly.
 */
type VscodeApi = typeof import('vscode');

function vscodeApi(): VscodeApi | undefined {
  try {
    return require('vscode') as VscodeApi;
  } catch {
    return undefined;
  }
}


export const HOST_COMMAND_COPY = {
  ...ADMISSION_AND_REMOTE_HOST_COPY,
  ...RESOURCES_AND_SANDBOX_HOST_COPY,
  ...FILES_AND_EDITOR_HOST_COPY,
  ...BROWSER_SESSION_AND_SHELL_HOST_COPY,
} as const satisfies Record<string, Record<ComposerLanguage, string>>;

type HostCommandCopyKey = keyof typeof HOST_COMMAND_COPY;

function readSettingResponseLanguage(): string | undefined {
  try {
    return vscodeApi()?.workspace?.getConfiguration?.('trainer')?.get<string>('coach.responseLanguage');
  } catch {
    return undefined;
  }
}

export function resolveHostCommandLanguage(
  context?: Pick<CommandContext, 'getHostState'> | null,
  explicitLanguage?: unknown,
): ComposerLanguage {
  if (isComposerLanguage(explicitLanguage)) return explicitLanguage;
  const workspaceLanguage = context?.getHostState?.()?.bootstrap?.memory?.workspace?.responseLanguage;
  if (isComposerLanguage(workspaceLanguage)) return workspaceLanguage;
  const configured = readSettingResponseLanguage();
  if (isComposerLanguage(configured)) return configured;
  const preferred = getWebviewPreferredLanguage();
  if (preferred) return preferred;
  try {
    return hostUiLanguage() ?? 'en-US';
  } catch {
    return 'en-US';
  }
}

export function hostCommandCopy(
  language: ComposerLanguage | undefined,
  key: HostCommandCopyKey,
  params?: Record<string, string | number>,
): string {
  const entry = HOST_COMMAND_COPY[key];
  let text: string = entry[language ?? 'en-US'] ?? entry['en-US'];
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
