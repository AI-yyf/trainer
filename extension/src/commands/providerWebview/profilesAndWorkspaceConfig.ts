import {
  normalizeProviderProtocol,
  OPENAI_COMPATIBLE_PROTOCOL,
  providerProtocolFamily,
} from '../../../../shared/src/providerProtocols';
import { normalizeProviderRequestDefaults } from '../../../../shared/src/providerRequestDefaults';
import { providerTransportIsConfigured } from '../../../../shared/src/providerStatus';
import { asNumber, asString } from '../../../../shared/src/snapshotMapper';
import type { CommandContext } from '../../core/commandContext';
import { TrainerFileStore } from '../../core/trainerFileStore';
import type { CommandExecutionResult, ProviderConfig } from '../../core/types';
import { applyDerivedHostState } from '../../core/workbenchData';
import { providerMemoryHostCopy } from '../providerMemoryHostCopy';
import { resolveProviderResponseLanguage } from './lookupConfigHelpers';
import {
  normalizeProfileHistory,
  normalizeProtocolCatalog,
  normalizeProviderProfilesList,
  resolveCurrentProfileSnapshot,
  resolveWorkspaceRootUri,
} from './profileNormalizers';
import { defaultCapabilities, type ProviderDashboardSnapshot } from './typesAndState';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';

export async function openWorkspaceConfigCommand(
  context: CommandContext,
): Promise<CommandExecutionResult<{ path: string }>> {
  const workspaceRootUri =
    vscode.workspace.workspaceFolders?.[0]?.uri ??
    resolveWorkspaceRootUri(context);
  if (!workspaceRootUri) {
    return {
      ok: false,
      message: providerMemoryHostCopy(
        resolveProviderResponseLanguage(context),
        'openWorkspaceBeforeConfig',
      ),
    };
  }

  const providerStoreWithPath = context.providerStore as unknown as {
    getManagedWorkspaceConfigPath?: (rootPath?: string) => string | undefined;
  };
  let managedPath = providerStoreWithPath.getManagedWorkspaceConfigPath?.(workspaceRootUri.fsPath);
  if (!managedPath) {
    const resolvedRoot = path.resolve(workspaceRootUri.fsPath);
    const hash = createHash('sha256').update(resolvedRoot).digest('hex').slice(0, 16);
    managedPath = path.join(new TrainerFileStore().root, 'workspaces', `${hash}.trainer.json`);
  }
  const configUri = vscode.Uri.file(managedPath);

  try {
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(path.dirname(managedPath)));
  } catch {
    // Directory may already exist.
  }

  try {
    await vscode.workspace.fs.stat(configUri);
  } catch {
    let seededFromLegacy: string | undefined;
    if (vscode.workspace.isTrusted !== false) {
      const legacyPath = path.join(workspaceRootUri.fsPath, '.vscode', 'trainer.json');
      try {
        if (fs.existsSync(legacyPath)) {
          const rawLegacy = fs.readFileSync(legacyPath, 'utf8');
          const parsedLegacy = JSON.parse(rawLegacy) as Record<string, unknown>;
          if (parsedLegacy && typeof parsedLegacy === 'object' && Object.keys(parsedLegacy).length > 0) {
            seededFromLegacy = `${JSON.stringify(parsedLegacy, null, 2)}\n`;
          }
        }
      } catch {
        // Ignore unreadable legacy workspace file and fall back to fresh defaults.
      }
    }
    const provider = context.providerStore.getConfig();
    const initialConfig = JSON.stringify(
      {
        provider: provider
          ? {
              name: provider.name,
              protocol: normalizeProviderProtocol(provider.protocol) ?? OPENAI_COMPATIBLE_PROTOCOL,
              baseUrl: provider.baseUrl,
              model: provider.model,
              capabilities: provider.capabilities,
              requestDefaults: normalizeProviderRequestDefaults(
                {
                  name: provider.name,
                  baseUrl: provider.baseUrl,
                  model: provider.model,
                  protocol: normalizeProviderProtocol(provider.protocol) ?? OPENAI_COMPATIBLE_PROTOCOL,
                  capabilities: provider.capabilities,
                  modelCapabilities: provider.modelCapabilities?.[provider.model],
                },
                provider.requestDefaults ?? {},
              ),
              thinkingConfig: provider.thinkingConfig,
            }
          : {
              name: 'custom-openai-compatible',
              protocol: OPENAI_COMPATIBLE_PROTOCOL,
              baseUrl: 'http://localhost:1234/v1',
              // P0: no placeholder model. The user fills the model in this
              // file (or in Settings) — Trainer never assumes one.
              model: '',
              capabilities: defaultCapabilities,
              requestDefaults: {},
            },
        behavior: {
          answerMode: 'auto',
          contextDetail: 'balanced',
          includeCurrentFile: true,
          includeSelection: true,
          includeDiagnostics: true,
          includeRelatedFiles: true,
          followCurrentFile: true,
          language: 'zh-CN',
        },
      },
      null,
      2,
    );
    await vscode.workspace.fs.writeFile(
      configUri,
      Buffer.from(seededFromLegacy ?? `${initialConfig}\n`, 'utf8'),
    );
  }

  const document = await vscode.workspace.openTextDocument(configUri);
  await vscode.window.showTextDocument(document, { preview: false });

  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'workspaceConfigOpened',
    ),
    data: { path: configUri.fsPath },
  };
}

export async function refreshProviderProfilesCommand(
  context: CommandContext,
): Promise<CommandExecutionResult<ProviderDashboardSnapshot>> {
  const providerStore = context.providerStore as typeof context.providerStore & {
    getProfileRegistrySnapshot?: () => {
      activeProfileId?: string;
      profiles?: unknown[];
      switchHistory?: unknown[];
    };
    getApiKey?: () => Promise<string | undefined>;
  };
  const currentConfig = context.providerStore.getConfig() as (ProviderConfig & Record<string, unknown>) | undefined;
  const localRegistry = providerStore.getProfileRegistrySnapshot?.();
  const profiles = localRegistry?.profiles ?? currentConfig?.providerProfiles ?? [];
  const switchHistory = localRegistry?.switchHistory ?? currentConfig?.profileHistory ?? [];
  const dashboard: ProviderDashboardSnapshot = {
    active_profile_id: localRegistry?.activeProfileId ?? currentConfig?.profileId,
    profiles,
    switch_history: switchHistory,
    profile_count: Array.isArray(profiles) ? profiles.length : 0,
  };
  const currentProfile = resolveCurrentProfileSnapshot(dashboard);
  const storedApiKey = providerStore.getApiKey ? await providerStore.getApiKey() : undefined;
  const currentView = context.getHostState().bootstrap.providerConfig;
  const providerConfigured = providerTransportIsConfigured({
    name: currentConfig?.name ?? asString(currentProfile?.name) ?? currentView.name,
    baseUrl: currentConfig?.baseUrl ?? asString(currentProfile?.baseUrl) ?? currentView.baseUrl,
    model: currentConfig?.model ?? asString(currentProfile?.model) ?? currentView.model,
  });
  const currentProtocol = normalizeProviderProtocol(
    currentConfig?.protocol ?? currentView.protocol ?? asString(currentProfile?.protocol),
  );
  const providerPatch = {
    ...currentView,
    configured: providerConfigured,
    name: currentConfig?.name ?? currentView.name,
    baseUrl: currentConfig?.baseUrl ?? currentView.baseUrl,
    model: currentConfig?.model ?? currentView.model,
    protocol: currentProtocol,
    protocolFamily: providerProtocolFamily(currentProtocol),
    apiKeyConfigured: providerConfigured && Boolean(storedApiKey?.trim() || currentView.apiKeyConfigured),
    capabilities: currentConfig?.capabilities ?? currentView.capabilities,
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name: currentConfig?.name ?? currentView.name,
        baseUrl: currentConfig?.baseUrl ?? currentView.baseUrl,
        model: currentConfig?.model ?? currentView.model,
        protocol: currentProtocol,
        capabilities: currentConfig?.capabilities ?? currentView.capabilities,
        modelCapabilities:
          currentConfig?.modelCapabilities?.[currentConfig?.model ?? currentView.model] ??
          currentView.modelCapabilities?.[currentConfig?.model ?? currentView.model],
      },
      currentConfig?.requestDefaults ?? currentView.requestDefaults ?? {},
    ),
    thinkingConfig: currentConfig?.thinkingConfig ?? currentView.thinkingConfig,
    availableModels:
      Array.isArray(currentConfig?.availableModels)
        ? (currentConfig.availableModels as string[])
        : currentView.availableModels,
    resolvedModel: currentConfig?.model ?? currentView.resolvedModel,
    modelListStatus: providerConfigured ? currentView.modelListStatus ?? 'idle' : 'idle',
    profileId:
      asString(currentConfig?.profileId) ??
      asString(dashboard.active_profile_id) ??
      asString(currentProfile?.id),
    profileLabel:
      asString(currentConfig?.profileLabel) ??
      asString(currentProfile?.label),
    profileMode:
      asString(currentConfig?.profileMode) ??
      asString(currentProfile?.mode),
    profileCount:
      asNumber(currentConfig?.profileCount) ??
      asNumber(dashboard.profile_count) ??
      (Array.isArray(dashboard.profiles) ? dashboard.profiles.length : 0),
    providerProfiles:
      currentConfig?.providerProfiles ??
      normalizeProviderProfilesList(dashboard.profiles),
    profileHistory:
      currentConfig?.profileHistory ??
      normalizeProfileHistory(dashboard.switch_history),
    providerDashboard: {
      currentProfile,
      templateCount:
        asNumber(dashboard.template_count) ??
        (Array.isArray(dashboard.templates) ? dashboard.templates.length : 0),
      taskBindingCount:
        asNumber(dashboard.task_binding_count) ??
        (Array.isArray(dashboard.task_binding_resolutions)
          ? dashboard.task_binding_resolutions.length
          : 0),
      protocolCatalog: normalizeProtocolCatalog(dashboard.protocol_catalog),
      diagnostics: dashboard.diagnostics ?? undefined,
    },
  };

  await context.patchWorkbenchData({
    providerConfig: providerPatch as unknown as ReturnType<typeof applyDerivedHostState>['providerConfig'],
  });
  await context.workbench.syncState();

  return {
    ok: true,
    message: providerMemoryHostCopy(
      resolveProviderResponseLanguage(context),
      'providerProfilesRefreshed',
    ),
    data: dashboard,
  };
}
