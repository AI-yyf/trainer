import { spawnSync as nodeSpawnSync, type SpawnSyncReturns } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ResolvedProviderConfig } from '../core/types';

export const KEYCHAIN_SERVICE_NAME = 'trainer.standalone.provider';
export const KEYCHAIN_SYNC_ACCOUNT = 'vscode-sync';
const SENSITIVE_HEADER_RE = /(?:auth|token|secret|cookie|api[-_]?key|credential)/i;

export interface MirrorSpawnFn {
  (
    command: string,
    args: readonly string[],
    options: { input: string; encoding: 'utf8'; timeout: number; stdio: ['pipe', 'pipe', 'pipe'] },
  ): Pick<SpawnSyncReturns<string>, 'status'>;
}

export interface BrowserProviderMirrorOptions {
  browserHome?: string;
  platform?: NodeJS.Platform;
  debounceMs?: number;
  getFollowEnabled?: () => boolean;
  getResolvedConfig: () => Promise<ResolvedProviderConfig | undefined> | ResolvedProviderConfig | undefined;
  spawnFn?: MirrorSpawnFn;
  log?: (message: string) => void;
}

function stripSensitiveHeaders(defaults: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!defaults || typeof defaults !== 'object') {
    return undefined;
  }
  const cloned: Record<string, unknown> = { ...defaults };
  for (const key of ['extra_headers', 'extraHeaders'] as const) {
    const raw = cloned[key];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      continue;
    }
    const filtered: Record<string, unknown> = {};
    for (const [headerName, headerVal] of Object.entries(raw as Record<string, unknown>)) {
      if (!SENSITIVE_HEADER_RE.test(headerName)) {
        filtered[headerName] = headerVal;
      }
    }
    if (Object.keys(filtered).length > 0) {
      cloned[key] = filtered;
    } else {
      delete cloned[key];
    }
  }
  return cloned;
}

function writeFileAtomic0600(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // ignore on read-only/virtual fs
    }
  }
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(tempPath, 0o600);
    } catch {
      // ignore
    }
  }
  fs.renameSync(tempPath, targetPath);
}

function escapeSecurityArg(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function storeKeyInOsVault(
  apiKey: string,
  platform: NodeJS.Platform,
  spawnFn: MirrorSpawnFn,
): boolean {
  if (!apiKey || /[\r\n]/.test(apiKey)) {
    return false;
  }
  try {
    if (platform === 'darwin') {
      const cmd = `add-generic-password -U -s "${KEYCHAIN_SERVICE_NAME}" -a "${KEYCHAIN_SYNC_ACCOUNT}" -w "${escapeSecurityArg(apiKey)}"\n`;
      const res = spawnFn('/usr/bin/security', ['-i'], {
        input: cmd,
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return res.status === 0;
    }
    if (platform === 'linux') {
      const res = spawnFn(
        'secret-tool',
        ['store', '--label=Trainer Standalone Provider', 'service', KEYCHAIN_SERVICE_NAME, 'account', KEYCHAIN_SYNC_ACCOUNT],
        {
          input: apiKey,
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      return res.status === 0;
    }
  } catch {
    return false;
  }
  return false;
}

function readExistingJson(filePath: string): { exists: boolean; parsed?: Record<string, unknown>; raw?: string } {
  if (!fs.existsSync(filePath)) {
    return { exists: false };
  }
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    return {
      exists: true,
      raw,
      parsed: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined,
    };
  } catch {
    return { exists: true };
  }
}

export async function mirrorProviderOnce(options: BrowserProviderMirrorOptions, lastFingerprint: { value: string }): Promise<'written' | 'skipped-unchanged' | 'skipped-independent' | 'skipped-disabled' | 'skipped-empty'> {
  if (options.getFollowEnabled && !options.getFollowEnabled()) {
    return 'skipped-disabled';
  }
  const resolved = await options.getResolvedConfig();
  if (!resolved || !resolved.baseUrl?.trim() || !resolved.model?.trim()) {
    return 'skipped-empty';
  }
  const browserHome = options.browserHome ?? path.join(os.homedir(), '.trainer', 'browser');
  const targetPath = path.join(browserHome, 'provider.json');
  const backupPath = path.join(browserHome, 'provider.independent.json');
  const existing = readExistingJson(targetPath);
  if (existing.parsed?.syncMode === 'independent') {
    return 'skipped-independent';
  }

  const sanitizedDefaults = stripSensitiveHeaders(resolved.requestDefaults);
  const apiKey = (resolved.apiKey ?? '').trim();
  const payloadBase: Record<string, unknown> = {
    syncMode: 'vscode-mirror',
    baseUrl: resolved.baseUrl.trim(),
    model: resolved.model.trim(),
    protocol: resolved.protocol ?? 'openai_chat_completions_compatible',
    ignoreSystemProxy: Boolean(resolved.ignoreSystemProxy),
    ...(resolved.capabilities ? { capabilities: resolved.capabilities } : {}),
    ...(resolved.contextWindowTokens ? { contextWindowTokens: resolved.contextWindowTokens } : {}),
    ...(resolved.maxOutputTokens ? { maxOutputTokens: resolved.maxOutputTokens } : {}),
    ...(resolved.modelTokenLimits ? { modelTokenLimits: resolved.modelTokenLimits } : {}),
    ...(resolved.modelCapabilities ? { modelCapabilities: resolved.modelCapabilities } : {}),
    ...(sanitizedDefaults ? { requestDefaults: sanitizedDefaults } : {}),
    ...(resolved.thinkingConfig ? { thinkingConfig: resolved.thinkingConfig } : {}),
  };
  const fingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify({ ...payloadBase, apiKey }))
    .digest('hex');
  if (fingerprint === lastFingerprint.value && existing.exists) {
    return 'skipped-unchanged';
  }

  if (existing.exists && existing.raw && !existing.parsed?.syncMode && !fs.existsSync(backupPath)) {
    writeFileAtomic0600(backupPath, existing.raw);
  }

  const platform = options.platform ?? process.platform;
  const spawnFn: MirrorSpawnFn =
    options.spawnFn ??
    ((command, args, opts) => nodeSpawnSync(command, args as string[], opts));
  const storedInVault = apiKey ? storeKeyInOsVault(apiKey, platform, spawnFn) : false;
  const finalPayload: Record<string, unknown> = storedInVault
    ? {
        ...payloadBase,
        apiKey: '',
        apiKeyStorage: 'keychain',
        apiKeyAccount: KEYCHAIN_SYNC_ACCOUNT,
      }
    : {
        ...payloadBase,
        apiKey,
      };
  writeFileAtomic0600(targetPath, `${JSON.stringify(finalPayload, null, 2)}\n`);
  lastFingerprint.value = fingerprint;
  return 'written';
}

export function createBrowserProviderMirror(options: BrowserProviderMirrorOptions): {
  schedule: () => void;
  flush: () => Promise<void>;
  dispose: () => void;
} {
  const debounceMs = options.debounceMs ?? 1500;
  const lastFingerprint = { value: '' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const run = async (): Promise<void> => {
    if (disposed) {
      return;
    }
    try {
      await mirrorProviderOnce(options, lastFingerprint);
    } catch (err) {
      options.log?.(`[browser-mirror] failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const schedule = (): void => {
    if (disposed) {
      return;
    }
    if (timer) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = undefined;
      void run();
    }, debounceMs);
    timer.unref?.();
  };

  // Run once on activation without blocking startup.
  void run();

  return {
    schedule,
    flush: async () => {
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      await run();
    },
    dispose: () => {
      disposed = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}
