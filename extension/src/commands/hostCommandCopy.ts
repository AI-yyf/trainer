import { isComposerLanguage, type ComposerLanguage } from '../../../shared/src/types';
import type { CommandContext } from '../core/commandContext';
import { getWebviewPreferredLanguage } from './hostLanguageState';
import { hostUiLanguage } from './providerHostCopy';
import deDE from '../../l10n/bundle.l10n.de.json';
import enUS from '../../l10n/bundle.l10n.json';
import esES from '../../l10n/bundle.l10n.es.json';
import frFR from '../../l10n/bundle.l10n.fr.json';
import jaJP from '../../l10n/bundle.l10n.ja.json';
import koKR from '../../l10n/bundle.l10n.ko.json';
import ptBR from '../../l10n/bundle.l10n.pt-br.json';
import zhCN from '../../l10n/bundle.l10n.zh-cn.json';

/**
 * The editor API, loaded lazily.
 *
 * This module is a pure copy lookup. Requiring `vscode` at load time made every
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

type HostCommandCopyKey = keyof typeof enUS;

/**
 * One `@vscode/l10n` bundle per trainer language, keyed by the same stable keys
 * the hand-written tables used, so every call site keeps its compile-time key
 * check.
 *
 * The lookup cannot go through `l10n.t()`: that follows the editor's display
 * language, while these strings follow the learner's `responseLanguage` (see
 * `resolveHostCommandLanguage`). Typing the record against the English bundle
 * turns a locale that lost a key into a compile error; the i18n gate rejects a
 * locale that gained one.
 */
const HOST_COMMAND_BUNDLES: Record<ComposerLanguage, typeof enUS> = {
  'zh-CN': zhCN,
  'en-US': enUS,
  'es-ES': esES,
  'fr-FR': frFR,
  'de-DE': deDE,
  'ja-JP': jaJP,
  'ko-KR': koKR,
  'pt-BR': ptBR,
};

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
  const bundle = HOST_COMMAND_BUNDLES[language ?? 'en-US'] ?? enUS;
  let text: string = bundle[key] ?? enUS[key] ?? '';
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
