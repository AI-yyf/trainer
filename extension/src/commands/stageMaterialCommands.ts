import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult, StageMaterialItem } from '../core/types';
import { normalizeStageMaterials } from '../../../shared/src/models';
import { getRuntimeWorkspaceId } from './workspaceContext';
import { hostCommandCopy } from './hostCommandCopy';

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function generateStageMaterialCommand(
  context: CommandContext, payload: unknown,
): Promise<CommandExecutionResult> {
  const input = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const planId = readNonEmptyString(input.planId);
  const stageId = readNonEmptyString(input.stageId);
  const workspaceId = getRuntimeWorkspaceId(context);
  const language = context.getHostState().bootstrap.memory.workspace?.responseLanguage ?? 'en-US';
  const failure = hostCommandCopy(language, 'stageMaterialFailed');
  if (!planId || !stageId) return { ok: false, message: failure };
  try {
    if (readNonEmptyString(input.workspaceId) && input.workspaceId !== workspaceId) throw new Error('Workspace changed');
    if (!(await context.trustGuard.ensureTrusted('generate stage learning materials'))) throw new Error('Workspace trust required');
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle !== 'ready' || !status.port) throw new Error('Sidecar unavailable');
    const provider = context.providerStore.getConfig();
    if (!provider) throw new Error('Saved provider required');
    const apiKey = await context.providerStore.getApiKey();
    const response = await context.sidecarClient.postJson<{ materials?: StageMaterialItem[] }>(
      status.port,
      `/plan/${encodeURIComponent(planId)}/stages/${encodeURIComponent(stageId)}/material/generate`,
      { workspace_id: workspaceId, session_id: context.getSessionId(),
        provider, api_key: apiKey, response_language: language },
      { timeoutMs: 100_000 },
    );
    const materials = normalizeStageMaterials({ [stageId]: response?.materials })[stageId] ?? [];
    if (materials.length === 0) throw new Error('No materials returned');
    if (getRuntimeWorkspaceId(context) !== workspaceId
      || context.getHostState().bootstrap.plan.id !== planId) {
      return { ok: false, cancelled: true, message: hostCommandCopy(language, 'stageMaterialPlanChanged') };
    }
    await context.patchWorkbenchData({ stageMaterials: {
      ...context.getHostState().bootstrap.stageMaterials, [stageId]: materials,
    } });
    const templates = materials.some(item => item.generationSource === 'template');
    return { ok: true, message: templates
      ? hostCommandCopy(language, 'stageMaterialTemplatesOnly')
      : hostCommandCopy(language, 'stageMaterialGenerated', { count: materials.length }),
      data: { stageId, materials } };
  } catch (error) {
    context.outputChannel.appendLine(`[stage-material] ${error instanceof Error ? error.name : 'Request failed'}`);
    return { ok: false, message: failure };
  } finally {
    await context.workbench.postMessage({ type: 'stageMaterials/settled', payload: { workspaceId, planId, stageId } });
  }
}
