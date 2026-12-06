import { isComposerLanguage, type ComposerLanguage } from '../../../shared/src/types';

let webviewPreferredLanguage: ComposerLanguage | undefined;

export function setWebviewPreferredLanguage(language: unknown): void {
  if (isComposerLanguage(language)) {
    webviewPreferredLanguage = language;
  }
}

export function getWebviewPreferredLanguage(): ComposerLanguage | undefined {
  return webviewPreferredLanguage;
}
