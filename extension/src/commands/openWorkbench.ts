import * as vscode from 'vscode';

import type { CommandContext } from '../core/commandContext';
import { COMMAND_IDS } from '../core/constants';
import { normalizeWorkbenchPanelView } from '../host/webviewHostController';
import type { CommandExecutionResult } from '../core/types';
import { resolveHostCommandLanguage } from './hostCommandCopy';
import { trainingHostCopy } from './trainingHostCopy';

export async function openWorkbenchCommand(context: CommandContext): Promise<CommandExecutionResult> {
  await context.workbench.show();

  if (vscode.workspace?.isTrusted || context.getHostState().workspace.trusted) {
    // Kick the sidecar off but never block the panel on it: cold starts can
    // take tens of seconds and the UI is fully usable while it warms up.
    void context.sidecarManager.ensureRunning().catch((error: unknown) => {
      // A failed warm-up used to be swallowed here, so the panel opened into a
      // dead state with no explanation. Say it once, with a way to recover.
      const detail = error instanceof Error ? error.message : String(error);
      context.outputChannel.appendLine(`[sidecar] startup failed: ${detail}`);
      const lang = resolveHostCommandLanguage(context);
      const retryLabel = trainingHostCopy(lang, 'sidecarStartRetry');
      const showLogLabel = trainingHostCopy(lang, 'sidecarStartShowLog');
      void vscode.window
        ?.showWarningMessage?.(
          trainingHostCopy(lang, 'sidecarStartFailed'),
          retryLabel,
          showLogLabel,
        )
        .then((choice) => {
          if (choice === retryLabel) {
            void vscode.commands.executeCommand(COMMAND_IDS.restartSidecar);
          } else if (choice === showLogLabel) {
            context.outputChannel.show(true);
          }
        });
    });
  }

  await context.workbench.syncState();
  return {
    ok: true,
    message: trainingHostCopy(resolveHostCommandLanguage(context), 'coachSidebarOpened'),
  };
}

export async function openViewInEditorCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const rawView = payload && typeof payload === 'object' ? (payload as { view?: unknown }).view : undefined;
  const view = normalizeWorkbenchPanelView(rawView) ?? 'coach';
  const lang = resolveHostCommandLanguage(context);
  if (!context.workbench.openInEditor) {
    return {
      ok: false,
      message: trainingHostCopy(lang, 'cannotOpenEditorPanel'),
    };
  }
  await context.workbench.openInEditor(view);
  return {
    ok: true,
    message: trainingHostCopy(lang, 'viewOpenedFullWidth'),
  };
}
