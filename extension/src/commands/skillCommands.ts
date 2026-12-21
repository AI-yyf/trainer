import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import { hostCommandCopy } from './hostCommandCopy';

export async function generateSkillDraftCommand(
  context: CommandContext, payload?: unknown,
): Promise<CommandExecutionResult> {
  const input = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const requestId = typeof input.requestId === 'string' ? input.requestId.trim() : '';
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  const language = context.getHostState().bootstrap.memory.workspace?.responseLanguage ?? 'en-US';
  if (payload === undefined) {
    await context.workbench.show();
    await context.workbench.postMessage({ type: 'ui/restoreView', payload: { activeView: 'settings' } });
    return { ok: true, message: hostCommandCopy(language, 'skillDraftDescribeInSettings') };
  }
  const failure = hostCommandCopy(language, 'skillDraftFailed');
  if (!/^[a-z0-9-]{1,96}$/i.test(requestId)) {
    return { ok: false, message: hostCommandCopy(language, 'skillDraftGenerateInSettings') };
  }
  try {
    if (description.length < 2 || description.length > 2000) throw new Error('Invalid skill description');
    if (!(await context.trustGuard.ensureTrusted('draft a Trainer skill'))) throw new Error('Workspace trust is required');
    const provider = context.providerStore.getConfig();
    if (!provider) throw new Error('A saved provider is required');
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle !== 'ready' || !status.port) throw new Error('Sidecar unavailable');
    const apiKey = await context.providerStore.getApiKey();
    const draft = await context.sidecarClient.postJson<unknown>(status.port, '/v1/providers/action', {
      op: 'skill_draft', provider, api_key: apiKey, description, response_language: language,
    }, { timeoutMs: 55_000 });
    await context.workbench.postMessage({ type: 'skills/draftResult', payload: { requestId, ok: true, draft } });
    return { ok: true, message: hostCommandCopy(language, 'skillDraftReady') };
  } catch (error) {
    context.outputChannel.appendLine(`[skill-draft] ${error instanceof Error ? error.name : 'Request failed'}`);
    await context.workbench.postMessage({ type: 'skills/draftResult', payload: { requestId, ok: false, message: failure } });
    return { ok: false, message: failure };
  }
}
