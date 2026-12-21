import type { CommandContext } from '../../core/commandContext';
import { buildTrainerRuntimeStatus, rehydrateWorkbenchRuntime } from '../../core/runtimeRehydration';
import type { CommandExecutionResult } from '../../core/types';
import { resolveHostCommandLanguage } from '../hostCommandCopy';
import { sessionHostCopy } from './sessionHostCopy';

export async function restartSidecarCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('start the Trainer sidecar'))) {
    return { ok: false, message: sessionHostCopy(lang, 'trustRequiredStartSidecar') };
  }

  const status = await context.sidecarManager.restart();
  await rehydrateWorkbenchRuntime(context, {
    ensureSidecar: false,
    syncWorkbench: true,
  });
  const runtimeStatus = buildTrainerRuntimeStatus(context, status);
  await context.workbench.postMessage({
    type: 'operation/status',
    payload: runtimeStatus,
  });
  return {
    ok: status.lifecycle === 'ready',
    message: runtimeStatus.message,
    data: status,
  };
}

export async function stopSidecarCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  await context.sidecarManager.stop();
  await context.workbench.syncState();
  return {
    ok: true,
    message: sessionHostCopy(lang, 'sidecarStopped'),
  };
}
