import { normalizeProviderProtocol } from '../../../../shared/src/providerProtocols';
import { normalizeProviderRequestDefaults } from '../../../../shared/src/providerRequestDefaults';
import {
  asStringArray as asOptionalStringArray,
  asRecord,
  asString,
} from '../../../../shared/src/snapshotMapper';
import type { CommandContext } from '../../core/commandContext';
import type { ProviderDashboardSnapshot } from './typesAndState';
import * as vscode from 'vscode';

export function resolveWorkspaceRootUri(context: CommandContext): vscode.Uri | undefined {
  const workspaceRoot =
    context.getHostState().workspace.activeWorkspaceRoot ??
    context.getHostState().workspace.workspaceFolder;
  if (!workspaceRoot) {
    return undefined;
  }
  if (typeof vscode.Uri?.file === "function") {
    return vscode.Uri.file(workspaceRoot);
  }
  return { fsPath: workspaceRoot } as vscode.Uri;
}

export function resolveCurrentProfileSnapshot(
  dashboard: ProviderDashboardSnapshot,
): Record<string, unknown> | undefined {
  const currentProfile = asRecord(dashboard.current_profile);
  if (currentProfile) {
    return normalizeProviderProfileEntry(currentProfile);
  }

  const activeProfileId = asString(dashboard.active_profile_id);
  const profiles = Array.isArray(dashboard.profiles) ? dashboard.profiles : [];
  const matchedProfile = profiles.find((profile) => {
    const record = asRecord(profile);
    return record && asString(record.id) === activeProfileId;
  });
  return normalizeProviderProfileEntry(asRecord(matchedProfile));
}

export function normalizeProviderProfilesList(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((entry) => normalizeProviderProfileEntry(asRecord(entry)))
    .filter((entry): entry is Record<string, unknown> => Boolean(entry));
}

function normalizeProviderProfileEntry(
  profile: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!profile) {
    return undefined;
  }

  return {
    ...profile,
    id: asString(profile.id),
    label: asString(profile.label),
    protocol: asString(profile.protocol),
    mode: asString(profile.mode),
    credentialMode: asString(profile.credentialMode),
    baseUrl: asString(profile.baseUrl),
    apiKeyRef: asString(profile.apiKeyRef),
    model: asString(profile.model),
    requestDefaults: normalizeProviderRequestDefaults(
      {
        name: asString(profile.label) ?? asString(profile.name),
        baseUrl: asString(profile.baseUrl),
        model: asString(profile.model),
        protocol: normalizeProviderProtocol(asString(profile.protocol)),
        capabilities: asRecord(profile.capabilities) as { thinking?: boolean } | undefined,
        modelCapabilities: asRecord(asRecord(profile.modelCapabilities)?.[asString(profile.model) ?? '']) as
          | { thinking?: boolean }
          | undefined,
      },
      profile.requestDefaults ?? profile.request_defaults,
    ),
  };
}

export function normalizeProfileHistory(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized: Array<Record<string, unknown>> = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) {
      continue;
    }
    normalized.push({
      ...record,
      entryId: asString(record.entryId),
      fromProfileId: asString(record.fromProfileId),
      toProfileId: asString(record.toProfileId),
      reason: asString(record.reason),
      timestamp: asString(record.timestamp),
    });
  }
  return normalized;
}

export function normalizeProtocolCatalog(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) {
    return [];
  }
  const normalized: Array<Record<string, unknown>> = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) {
      continue;
    }
    normalized.push({
      ...record,
      protocol: asString(record.protocol),
      protocolFamily: asString(record.protocol_family),
      clientKind: asString(record.client_kind),
      completionLabel: asString(record.completion_label),
      endpointHint: asString(record.endpoint_hint),
      testMode: asString(record.test_mode),
    });
  }
  return normalized;
}

export const asStringArray = (value: unknown): string[] => asOptionalStringArray(value) ?? [];
