import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';

/** Bring the coach forward with the review queue open: where due reviews are answered. */
export async function openReviewQueueCommand(context: CommandContext): Promise<CommandExecutionResult> {
  await context.workbench.show();
  await context.workbench.syncState();
  await context.workbench.postMessage({ type: 'ui/openReviewQueue' });
  return { ok: true };
}
