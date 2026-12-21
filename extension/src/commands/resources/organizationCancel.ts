import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult } from '../../core/types';
import { v1Post } from '../../core/v1Contract';
import { getRuntimeWorkspaceId } from '../workspaceContext';

/** Cancel/absent confirmation — clear host + server pending; stamp must fail-closed. */
export async function cancelResourceOrganizationCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const {
    cancelResourceOrganizationConfirm,
    isResourceOrganizationConfirmInFlight,
  } = await import('../session/organizationHooks');
  const { cancelStreamMessageCommand } = await import('../sessionCommands');
  const abortConfirmTurn = isResourceOrganizationConfirmInFlight(context);
  cancelResourceOrganizationConfirm(context);
  await context.workbench.postMessage({
    type: 'resourceOrganization/pending',
    payload: { pending: false },
  });
  // Clear server pending before stream abort so an in-flight stamped organize
  // cannot consume pending after the learner cancelled.
  try {
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle === 'ready' && status.port) {
      await v1Post(
        context.sidecarClient,
        status.port,
        '/v1/library/organization/cancel',
        {
          session_id: context.getSessionId(),
          workspace_id: getRuntimeWorkspaceId(context),
        },
        { timeoutMs: 5000 },
      );
    }
  } catch {
    // Host pending already cleared. Server clear is best-effort; stamp stays fail-closed
    // without host arm, and without server pending once cancel reaches the sidecar.
  }
  if (abortConfirmTurn) {
    try {
      await cancelStreamMessageCommand(context);
    } catch {
      // Local + server pending already cleared; stream abort is best-effort.
    }
  }
  return { ok: true };
}
