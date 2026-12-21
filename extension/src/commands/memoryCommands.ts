import type { CommandContext } from '../core/commandContext';
import type { BootstrapData, CommandExecutionResult } from '../core/types';
import { mapWorkspaceAuthority, mergeMemorySummarySnapshot } from '../core/workbenchData';
import { normalizeUserRelationshipMaturity } from '../../../shared/src/models';
import {
  asRecord as asSnapshotRecord,
  mergeCanonicalUserProfile,
  normalizeCrossDomainCapabilityOverview,
  normalizeGlobalUserProfile,
  normalizeIdentityFilesSnapshot,
  normalizePersonalMemoryItems,
} from '../../../shared/src/snapshotMapper';
import { normalizeTrainerCustomSkills } from '../../../shared/src/skillCatalog';
import {
  captureRuntimeIdentity,
  getRuntimeWorkspaceId,
  runtimeIdentityChanged,
  withWorkspaceQuery,
} from './workspaceContext';
import {
  asNonEmptyString,
  asNumber,
  asRecord,
  buildMemorySummaryQueryPath,
  resolveLatestTrainingNextHopFromSummary,
} from './trainingRestoreGovernance';
import { resolveHostCommandLanguage } from './hostCommandCopy';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import {
  providerMemoryHostCopy,
  type ProviderMemoryHostCopyKey,
} from './providerMemoryHostCopy';

type DebugRestorePayload = {
  sessionId?: string;
  workspaceId?: string;
  activeView?: string;
  trainingSubmode?: string;
  trainingRestoreTarget?: string;
  resourceSurface?: string;
  resourceId?: string;
  resourceDetailId?: string;
  sandboxPath?: string;
  previewPath?: string;
  workspaceLabel?: string;
  resumeReason?: string;
  focusArea?: string;
  currentStageTitle?: string;
  latestSummary?: string;
};

type TrainingRestoreOrchestrationPayload = {
  runId?: string;
  note?: string;
  sessionId?: string;
  workspaceId?: string;
};

export async function refreshMemoryCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const language = resolveHostCommandLanguage(context);
  const silent = Boolean(
    payload && typeof payload === 'object' && (payload as { silent?: unknown }).silent === true,
  );
  if (!(await context.trustGuard.ensureTrusted('refresh Trainer memory'))) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'trustRequiredRefreshMemory'),
    };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, language) ?? providerMemoryHostCopy(language, 'sidecarUnavailable') };
  }

  const generation = context.getHostState().bootstrap.runtimeDataGeneration;
  const workspaceId = getRuntimeWorkspaceId(context);
  const sessionId = context.getSessionId();
  const summary = await context.sidecarClient.getJson<unknown>(
    status.port,
    withWorkspaceQuery('/v1/learning/memory?view=summary', context),
  );
  if (context.getHostState().bootstrap.runtimeDataGeneration !== generation
    || getRuntimeWorkspaceId(context) !== workspaceId || context.getSessionId() !== sessionId) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'memoryChangedWhileRefreshing'),
    };
  }
  await patchFromSummary(context, summary);
  await refreshHumanCentricUserState(context, status.port);
  await context.workbench.syncState();
  return { ok: true, message: silent ? '' : providerMemoryHostCopy(language, 'memoryRefreshed'), data: summary };
}

export async function refreshWorkspaceAuthorityCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const language = resolveHostCommandLanguage(context);
  const trustGuard = context.trustGuard as
    | {
        ensureTrusted?: (reason: string) => Promise<boolean>;
      }
    | undefined;
  if (trustGuard?.ensureTrusted && !(await trustGuard.ensureTrusted('refresh workspace authority'))) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'trustRequiredRefreshAuthority'),
    };
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, language) ?? providerMemoryHostCopy(language, 'sidecarUnavailable') };
  }

  const workspaceId = getRuntimeWorkspaceId(context);
  const generation = context.getHostState().bootstrap.runtimeDataGeneration;
  const authority = await context.sidecarClient.getJson<unknown>(
    status.port,
    buildWorkspaceAuthorityRequestPath(context),
  );
  if (getRuntimeWorkspaceId(context) !== workspaceId
    || context.getHostState().bootstrap.runtimeDataGeneration !== generation) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'workspaceChangedWhileRefreshingAuthority'),
    };
  }
  const sandboxState = mergeSandboxStateFromAuthority(context, authority);

  await context.patchWorkbenchData({
    memory: {
      ...context.getHostState().bootstrap.memory,
      sandboxState,
    },
  });
  await context.workbench.syncState();

  return {
    ok: true,
    message: providerMemoryHostCopy(language, 'workspaceAuthorityRefreshed'),
    data: authority,
  };
}

export async function trainingRestoreOrchestrationCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const language = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('restore governed Trainer state'))) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'trustRequiredRestoreGovernedState'),
    };
  }

  const request = normalizeTrainingRestoreOrchestrationPayload(payload);
  const workspaceId = request.workspaceId ?? getRuntimeWorkspaceId(context);
  const sessionId = request.sessionId ?? context.getSessionId();
  const note = request.note;
  // T-0034: a slow restore must not re-stamp a stale summary into whatever
  // workspace the runtime has switched to mid-flight.
  const runtimeIdentity = captureRuntimeIdentity(context);

  const summary = await fetchMemorySummary(context, workspaceId, sessionId);
  if (runtimeIdentityChanged(context, runtimeIdentity)) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'dataChangedWhileRestoring'),
    };
  }
  await patchFromSummary(context, summary);
  await context.workbench.syncState();
  await context.workbench.postMessage({
    type: 'ui/restoreView',
    payload: {
      activeView: 'training',
      trainingSubmode: resolveTrainingSubmode(summary, undefined),
      trainingRestoreTarget: undefined,
      resumeReason: note,
    },
  });

  return {
    ok: true,
    message: providerMemoryHostCopy(language, 'trainingStateRestored'),
    data: summary,
  };
}

export async function debugRestoreViewCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const language = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('restore the Trainer workbench view'))) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'trustRequiredRestoreWorkbenchView'),
    };
  }

  const request = normalizeDebugRestorePayload(payload);
  const workspaceId = request.workspaceId ?? resolveWorkspaceId(context);
  const requestedSessionId = request.sessionId ?? context.getSessionId();
  const runtimeIdentity = captureRuntimeIdentity(context);

  const summary = await fetchMemorySummary(context, workspaceId, requestedSessionId);
  if (runtimeIdentityChanged(context, runtimeIdentity)) {
    return {
      ok: false,
      message: providerMemoryHostCopy(language, 'dataChangedWhileRestoring'),
    };
  }
  await patchFromSummary(context, summary);

  const resolvedSessionId = requestedSessionId ?? context.getSessionId();
  await context.setSessionId(resolvedSessionId);

  const restorePayload: Record<string, unknown> = {
    sessionId: resolvedSessionId,
    activeView: request.activeView ?? 'training',
    trainingSubmode: resolveTrainingSubmode(summary, request.trainingSubmode),
    trainingRestoreTarget: request.trainingRestoreTarget,
    resourceSurface: request.resourceSurface,
    resourceId: request.resourceId,
    resourceDetailId: request.resourceDetailId,
    sandboxPath: request.sandboxPath,
    previewPath: request.previewPath,
    workspaceLabel: request.workspaceLabel,
    resumeReason: request.resumeReason,
    focusArea: request.focusArea,
    currentStageTitle: request.currentStageTitle,
    latestSummary: request.latestSummary,
  };

  if (request.trainingRestoreTarget === 'next_hop') {
    restorePayload.latestTrainingNextHop = resolveLatestTrainingNextHopFromSummary(summary);
  }

  await (context.workbench.revealActiveSurface
    ? context.workbench.revealActiveSurface()
    : (context.workbench as { show?: () => Promise<void> }).show?.());
  await context.workbench.syncState();
  await context.workbench.postMessage({
    type: 'ui/restoreView',
    payload: restorePayload,
  });

  return {
    ok: true,
    message: providerMemoryHostCopy(language, 'workbenchViewRestored'),
    data: summary,
  };
}

function resolveWorkspaceId(context: CommandContext): string {
  return getRuntimeWorkspaceId(context);
}

async function fetchMemorySummary(
  context: CommandContext,
  workspaceId: string,
  sessionId: string | undefined,
): Promise<unknown> {
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    throw new Error(sidecarStatusMessage(status, resolveHostCommandLanguage(context)) ?? providerMemoryHostCopy(resolveHostCommandLanguage(context), 'sidecarUnavailable'));
  }

  return context.sidecarClient.getJson<unknown>(
    status.port,
    buildMemorySummaryQueryPath(workspaceId, sessionId),
  );
}

async function patchFromSummary(context: CommandContext, summary: unknown): Promise<void> {
  await context.patchWorkbenchData(
    mergeMemorySummarySnapshot(
      context.getHostState().bootstrap,
      summary,
      getRuntimeWorkspaceId(context),
    ),
  );
}

function buildWorkspaceAuthorityRequestPath(context: CommandContext): string {
  const params = new URLSearchParams();
  params.set('workspace_id', getRuntimeWorkspaceId(context));
  const sessionId = context.getSessionId();
  if (sessionId) {
    params.set('session_id', sessionId);
  }
  // Host-attested VS Code trust + remote identity (never omit — fail-closed defaults otherwise).
  const workspace = context.getHostState().workspace;
  params.set('workspace_trusted', workspace.trusted ? 'true' : 'false');
  params.set('remote_name', workspace.remoteName ?? '');
  return `/v1/workspace/state?kind=authority&${params.toString()}`;
}

function mergeSandboxStateFromAuthority(
  context: CommandContext,
  value: unknown,
): BootstrapData['memory']['sandboxState'] {
  const record = asRecord(value);
  const authorityRecord = asRecord(record?.authority) ?? record ?? {};
  const currentSandboxState = asRecord(context.getHostState().bootstrap.memory.sandboxState) ?? {};
  const rootPath =
    asNonEmptyString(authorityRecord.activeWorkspaceRoot) ??
    asNonEmptyString(authorityRecord.active_workspace_root) ??
    asNonEmptyString(authorityRecord.rootUri) ??
    asNonEmptyString(authorityRecord.root_uri) ??
    asNonEmptyString(authorityRecord.rootPath) ??
    asNonEmptyString(authorityRecord.root_path) ??
    asNonEmptyString(currentSandboxState.rootPath) ??
    asNonEmptyString(currentSandboxState.workspaceRootPath);
  const authoritySource =
    asNonEmptyString(authorityRecord.authoritySource) ??
    asNonEmptyString(authorityRecord.authority_source) ??
    (rootPath ? 'workspace_authority_service' : undefined);
  const activeWorkspaceRoot =
    asNonEmptyString(authorityRecord.activeWorkspaceRoot) ??
    asNonEmptyString(authorityRecord.active_workspace_root) ??
    rootPath;
  const workspaceRootPath =
    asNonEmptyString(authorityRecord.workspaceRootPath) ??
    asNonEmptyString(authorityRecord.workspace_root_path) ??
    rootPath ??
    asNonEmptyString(currentSandboxState.workspaceRootPath);
  const trashRootPath =
    asNonEmptyString(authorityRecord.trashRoot) ??
    asNonEmptyString(authorityRecord.trash_root) ??
    asNonEmptyString(authorityRecord.trashRootPath) ??
    asNonEmptyString(authorityRecord.trash_root_path) ??
    asNonEmptyString(currentSandboxState.trashRootPath);
  const authority = {
    activeWorkspaceRoot,
    rootUri:
      asNonEmptyString(authorityRecord.rootUri) ??
      asNonEmptyString(authorityRecord.root_uri) ??
      activeWorkspaceRoot,
    authoritySource,
    remoteName:
      asNonEmptyString(authorityRecord.remoteName) ??
      asNonEmptyString(authorityRecord.remote_name),
    authorityMode:
      asNonEmptyString(authorityRecord.authorityMode) ??
      asNonEmptyString(authorityRecord.authority_mode),
    permissionLevel:
      asNonEmptyString(authorityRecord.permissionLevel) ??
      asNonEmptyString(authorityRecord.permission_level),
    permissionLabel:
      asNonEmptyString(authorityRecord.permissionLabel) ??
      asNonEmptyString(authorityRecord.permission_label),
    allowedOperations: toStringArray(
      authorityRecord.allowedOperations ?? authorityRecord.allowed_operations,
    ),
    ledgerEntryCount:
      asNumber(authorityRecord.ledgerEntryCount) ?? asNumber(authorityRecord.ledger_entry_count),
    checkpointCount:
      asNumber(authorityRecord.checkpointCount) ?? asNumber(authorityRecord.checkpoint_count),
    trashRoot: trashRootPath,
  };

  return {
    ...currentSandboxState,
    rootPath,
    workspaceRootPath,
    activeWorkspaceRoot,
    trashRootPath,
    authoritySource,
    authority: mapWorkspaceAuthority(authorityRecord, authority),
  } as BootstrapData['memory']['sandboxState'];
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const items = value
    .map((item) => asNonEmptyString(item))
    .filter((item): item is string => Boolean(item));
  return items.length > 0 ? items : undefined;
}

function normalizeDebugRestorePayload(payload: unknown): DebugRestorePayload {
  const record = asRecord(payload);
  return {
    sessionId: asNonEmptyString(record?.sessionId),
    workspaceId: asNonEmptyString(record?.workspaceId),
    activeView: asNonEmptyString(record?.activeView),
    trainingSubmode: asNonEmptyString(record?.trainingSubmode),
    trainingRestoreTarget: asNonEmptyString(record?.trainingRestoreTarget),
    resourceSurface: asNonEmptyString(record?.resourceSurface),
    resourceId: asNonEmptyString(record?.resourceId),
    resourceDetailId: asNonEmptyString(record?.resourceDetailId),
    sandboxPath: asNonEmptyString(record?.sandboxPath),
    previewPath: asNonEmptyString(record?.previewPath),
    workspaceLabel: asNonEmptyString(record?.workspaceLabel),
    resumeReason: asNonEmptyString(record?.resumeReason),
    focusArea: asNonEmptyString(record?.focusArea),
    currentStageTitle: asNonEmptyString(record?.currentStageTitle),
    latestSummary: asNonEmptyString(record?.latestSummary),
  };
}

function normalizeTrainingRestoreOrchestrationPayload(
  payload: unknown,
): TrainingRestoreOrchestrationPayload {
  const record = asRecord(payload);
  return {
    runId: asNonEmptyString(record?.runId),
    note: asNonEmptyString(record?.note),
    sessionId: asNonEmptyString(record?.sessionId),
    workspaceId: asNonEmptyString(record?.workspaceId),
  };
}

function resolveTrainingSubmode(
  summary: unknown,
  fallback: string | undefined,
): string | undefined {
  return (
    asNonEmptyString(asRecord(asRecord(asRecord(summary)?.memory)?.workspace)?.latest_training_submode) ??
    fallback
  );
}

export async function refreshHumanCentricUserState(
  context: CommandContext,
  port = context.sidecarManager.getStatus().port,
): Promise<void> {
  if (!port || typeof context.sidecarClient?.getJson !== 'function') {
    return;
  }
  const [profileRes, memoryRes, identityRes, capabilityRes] = await Promise.allSettled([
    context.sidecarClient.getJson<unknown>(port, '/v1/learning/user?section=profile'),
    context.sidecarClient.getJson<unknown>(port, '/v1/learning/user?section=memory'),
    context.sidecarClient.getJson<unknown>(port, '/v1/learning/user?section=identity_files&include_content=true'),
    context.sidecarClient.getJson<unknown>(port, '/v1/learning/user?section=capability'),
  ]);

  const current = context.getHostState().bootstrap;
  const profileRecord =
    profileRes.status === 'fulfilled' ? asSnapshotRecord(profileRes.value) : undefined;
  const memoryRecord =
    memoryRes.status === 'fulfilled' ? asSnapshotRecord(memoryRes.value) : undefined;
  const identityRaw =
    identityRes.status === 'fulfilled' ? identityRes.value : undefined;
  const capabilityRecord =
    capabilityRes.status === 'fulfilled' ? asSnapshotRecord(capabilityRes.value) : undefined;

  const globalUserProfile =
    normalizeGlobalUserProfile(profileRecord?.profile ?? profileRecord) ??
    current.memory.globalUserProfile ??
    current.globalUserProfile;
  const personalMemoryItems =
    normalizePersonalMemoryItems(memoryRecord?.items) ?? current.memory.personalMemoryItems;
  const identityFiles =
    normalizeIdentityFilesSnapshot(identityRaw) ?? current.memory.identityFiles;
  const capabilityOverview = normalizeCrossDomainCapabilityOverview(capabilityRecord);
  const userRelationshipMaturity =
    normalizeUserRelationshipMaturity(
      profileRecord?.userRelationshipMaturity ??
        profileRecord?.user_relationship_maturity ??
        memoryRecord?.userRelationshipMaturity ??
        memoryRecord?.user_relationship_maturity ??
        capabilityOverview?.userRelationshipMaturity,
    ) ??
    current.memory.userRelationshipMaturity ??
    current.userRelationshipMaturity;

  const nextProfile = mergeCanonicalUserProfile({
    snapshotProfile: current.profile,
    globalUserProfile,
    projectOverride: current.memory.projectProfileOverride,
    memoryWorkspace: current.memory.workspace,
    fallback: current.profile,
  });

  await context.patchWorkbenchData({
    profile: nextProfile,
    ...(globalUserProfile ? { globalUserProfile } : {}),
    ...(userRelationshipMaturity ? { userRelationshipMaturity } : {}),
    memory: {
      ...current.memory,
      ...(globalUserProfile ? { globalUserProfile } : {}),
      ...(personalMemoryItems ? { personalMemoryItems } : {}),
      ...(userRelationshipMaturity ? { userRelationshipMaturity } : {}),
      ...(identityFiles ? { identityFiles } : {}),
      ...(capabilityOverview
        ? {
            globalMemory: {
              ...current.memory.globalMemory,
              capabilityProfile: capabilityOverview.capabilityProfile,
              growthHistory: capabilityOverview.growthHistory,
              teachingInsights: capabilityOverview.teachingInsights,
              longTermGoals: capabilityOverview.longTermGoals,
              preferences: capabilityOverview.preferences,
            },
          }
        : {}),
    },
  });
}

async function ensureTrustedRunningSidecar(
  context: CommandContext,
  reason: string,
  copyKey: ProviderMemoryHostCopyKey,
): Promise<{ ok: true; port: number } | { ok: false; result: CommandExecutionResult }> {
  const trustGuard = context.trustGuard as
    | { ensureTrusted?: (reason: string) => Promise<boolean> }
    | undefined;
  if (trustGuard?.ensureTrusted && !(await trustGuard.ensureTrusted(reason))) {
    return {
      ok: false,
      result: {
        ok: false,
        message: providerMemoryHostCopy(resolveHostCommandLanguage(context), copyKey),
      },
    };
  }
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return {
      ok: false,
      result: {
        ok: false,
        message: sidecarStatusMessage(status, resolveHostCommandLanguage(context)) ?? providerMemoryHostCopy(
          resolveHostCommandLanguage(context),
          'sidecarUnavailable',
        ),
      },
    };
  }
  return { ok: true, port: status.port };
}

export async function userProfileSaveCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'update your coaching profile',
    'trustRequiredUpdateCoachingProfile',
  );
  if (!guard.ok) {
    return guard.result;
  }
  const body = asRecord(payload) ?? {};
  const response = asSnapshotRecord(
    await context.sidecarClient.postJson<unknown>(guard.port, '/v1/learning/user/action', { op: 'profile_put', ...body }),
  );
  const current = context.getHostState().bootstrap;
  const globalUserProfile = normalizeGlobalUserProfile(response?.profile ?? response);
  const maturity = normalizeUserRelationshipMaturity(
    response?.userRelationshipMaturity ?? response?.user_relationship_maturity,
  );
  const nextProfile = mergeCanonicalUserProfile({
    snapshotProfile: current.profile,
    globalUserProfile,
    projectOverride: current.memory.projectProfileOverride,
    memoryWorkspace: current.memory.workspace,
    fallback: current.profile,
  });
  await context.patchWorkbenchData({
    profile: nextProfile,
    ...(globalUserProfile ? { globalUserProfile } : {}),
    ...(maturity ? { userRelationshipMaturity: maturity } : {}),
    memory: {
      ...current.memory,
      ...(globalUserProfile ? { globalUserProfile } : {}),
      ...(maturity ? { userRelationshipMaturity: maturity } : {}),
      ...(globalUserProfile?.customSkills
        ? {
            workspace: {
              ...current.memory.workspace,
              coachDefaults: {
                ...(current.memory.workspace?.coachDefaults ?? {}),
                customSkills: globalUserProfile.customSkills,
              },
            },
          }
        : {}),
    },
  });
  await refreshHumanCentricUserState(context, guard.port);
  await context.workbench.syncState();
  return { ok: true, data: response };
}

export async function userSkillsSaveCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'save personal skills',
    'trustRequiredSavePersonalSkills',
  );
  if (!guard.ok) {
    return guard.result;
  }
  const request = asRecord(payload) ?? {};
  const skills = normalizeTrainerCustomSkills(request.skills ?? request.customSkills) ?? [];
  const response = asSnapshotRecord(
    await context.sidecarClient.postJson<unknown>(guard.port, '/v1/learning/user/action', { op: 'skills_put', skills }),
  );
  const savedSkills =
    normalizeTrainerCustomSkills(response?.skills ?? response?.customSkills) ?? skills;
  const current = context.getHostState().bootstrap;
  const currentGlobal = current.memory.globalUserProfile ?? current.globalUserProfile;
  const nextGlobal = currentGlobal
    ? { ...currentGlobal, customSkills: savedSkills }
    : undefined;
  await context.patchWorkbenchData({
    ...(nextGlobal ? { globalUserProfile: nextGlobal } : {}),
    memory: {
      ...current.memory,
      ...(nextGlobal ? { globalUserProfile: nextGlobal } : {}),
      workspace: {
        ...current.memory.workspace,
        coachDefaults: {
          ...(current.memory.workspace?.coachDefaults ?? {}),
          customSkills: savedSkills,
        },
      },
    },
  });
  await context.workbench.syncState();
  return { ok: true, data: response };
}

export async function userMemoryCreateCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'save personal memory',
    'trustRequiredSavePersonalMemory',
  );
  if (!guard.ok) {
    return guard.result;
  }
  const body = asRecord(payload) ?? {};
  const response = await context.sidecarClient.postJson<unknown>(guard.port, '/v1/learning/user/action', {
    op: 'memory_create', ...body,
    provenance: body.provenance ?? 'explicit_user',
  });
  await refreshHumanCentricUserState(context, guard.port);
  await context.workbench.syncState();
  return { ok: true, data: response };
}

export async function userMemoryUpdateCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'update personal memory',
    'trustRequiredUpdatePersonalMemory',
  );
  if (!guard.ok) {
    return guard.result;
  }
  const body = asRecord(payload) ?? {};
  const id = asNonEmptyString(body.id ?? body.memoryId);
  if (!id) {
    return {
      ok: false,
      message: providerMemoryHostCopy(resolveHostCommandLanguage(context), 'memoryItemIdRequired'),
    };
  }
  const { id: _id, memoryId: _memoryId, ...updates } = body;
  const response = await context.sidecarClient.postJson<unknown>(
    guard.port,
    '/v1/learning/user/action',
    { op: 'memory_update', memory_id: id, ...updates },
  );
  await refreshHumanCentricUserState(context, guard.port);
  await context.workbench.syncState();
  return { ok: true, data: response };
}

export async function userMemoryConfirmCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'confirm personal memory',
    'trustRequiredConfirmPersonalMemory',
  );
  if (!guard.ok) {
    return guard.result;
  }
  const body = asRecord(payload) ?? {};
  const id = asNonEmptyString(body.id ?? body.memoryId);
  if (!id) {
    return {
      ok: false,
      message: providerMemoryHostCopy(resolveHostCommandLanguage(context), 'memoryItemIdRequired'),
    };
  }
  const response = await context.sidecarClient.postJson<unknown>(
    guard.port,
    '/v1/learning/user/action',
    { op: 'memory_confirm', memory_id: id, provenance: 'explicit_user' },
  );
  await refreshHumanCentricUserState(context, guard.port);
  await context.workbench.syncState();
  return { ok: true, data: response };
}

export async function userMemoryDeleteCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'delete personal memory',
    'trustRequiredDeletePersonalMemory',
  );
  if (!guard.ok) {
    return guard.result;
  }
  const body = asRecord(payload) ?? {};
  const id = asNonEmptyString(body.id ?? body.memoryId);
  if (!id) {
    return {
      ok: false,
      message: providerMemoryHostCopy(resolveHostCommandLanguage(context), 'memoryItemIdRequired'),
    };
  }
  const response = await context.sidecarClient.postJson<unknown>(
    guard.port,
    '/v1/learning/user/action',
    { op: 'memory_delete', memory_id: id },
  );
  await refreshHumanCentricUserState(context, guard.port);
  await context.workbench.syncState();
  return { ok: true, data: response };
}

export async function userIdentityRefreshCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'refresh identity files',
    'trustRequiredRefreshIdentityFiles',
  );
  if (!guard.ok) {
    return guard.result;
  }
  await refreshHumanCentricUserState(context, guard.port);
  await context.workbench.syncState();
  return { ok: true };
}

export async function userSoulSaveCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const guard = await ensureTrustedRunningSidecar(
    context,
    'save SOUL.md',
    'trustRequiredSaveSoulFile',
  );
  if (!guard.ok) {
    return guard.result;
  }
  const body = asRecord(payload) ?? {};
  const content = typeof body.content === 'string' ? body.content : '';
  const response = asSnapshotRecord(
    await context.sidecarClient.postJson<unknown>(guard.port, '/v1/learning/user/action', { op: 'soul_put', content }),
  );
  const current = context.getHostState().bootstrap;
  const identityFiles =
    normalizeIdentityFilesSnapshot(response?.identityFiles ?? response?.identity_files) ??
    current.memory.identityFiles;
  await context.patchWorkbenchData({
    memory: {
      ...current.memory,
      ...(identityFiles ? { identityFiles } : {}),
    },
  });
  await refreshHumanCentricUserState(context, guard.port);
  await context.workbench.syncState();
  return { ok: true, data: response };
}
