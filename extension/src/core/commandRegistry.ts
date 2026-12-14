import * as vscode from 'vscode';
import { sanitizeErrorSurfaceText } from '../../../shared/src/errorSurfaceSanitizer';

function redactSecretsIfNeeded(raw: string): string {
  if (!/(?:bearer\s+\S+|sk-[a-z0-9_-]{8,}|api[_-]?key\s*[:=]\s*\S+)/i.test(raw)) {
    return raw;
  }
  return sanitizeErrorSurfaceText(raw);
}

import type { CommandContext } from './commandContext';
import { showCommandFailureToastWithActions } from './commandRecoveryActions';
import { COMMAND_IDS } from './constants';
import { resolveCommandProgressTitle } from './hostProgressCopy';
import { trainerSessionBlockReason } from './runtimeRehydration';
import type { CommandExecutionResult } from './types';
import { hostCommandCopy, resolveHostCommandLanguage } from '../commands/hostCommandCopy';

type CommandHandler = (
  context: CommandContext,
  payload?: unknown,
) => Promise<CommandExecutionResult> | CommandExecutionResult;

const WORKSPACE_ADMISSION_REQUIRED_COMMAND_IDS = new Set<string>([
  COMMAND_IDS.generatePlan,
  COMMAND_IDS.stageMaterialGenerate,
  COMMAND_IDS.updatePlan,
  COMMAND_IDS.clearPlan,
  COMMAND_IDS.resetTraining,
  COMMAND_IDS.clearReviews,
  COMMAND_IDS.goalControl,
  COMMAND_IDS.generateSkillDraft,
  COMMAND_IDS.createGlobalPlan,
  COMMAND_IDS.linkCurrentProjectPlan,
  COMMAND_IDS.taskSpecify,
  COMMAND_IDS.nextTask,
  COMMAND_IDS.evaluateCurrentFile,
  COMMAND_IDS.evaluateSelection,
  COMMAND_IDS.uploadResource,
  COMMAND_IDS.saveResearchBrief,
  COMMAND_IDS.captureResource,
  COMMAND_IDS.organizeResource,
  COMMAND_IDS.linkResourceToLearning,
  COMMAND_IDS.markdownOnlyMigration,
  COMMAND_IDS.libraryFoldersCreate,
  COMMAND_IDS.libraryFoldersRename,
  COMMAND_IDS.libraryFoldersDelete,
  COMMAND_IDS.indexResources,
  COMMAND_IDS.deleteResource,
  COMMAND_IDS.restoreResource,
  COMMAND_IDS.restoreSandboxPath,
  COMMAND_IDS.createSandboxFile,
  COMMAND_IDS.createSandboxDirectory,
  COMMAND_IDS.renameSandboxPath,
  COMMAND_IDS.deleteSandboxPath,
  COMMAND_IDS.deleteSandboxPaths,
  COMMAND_IDS.chooseSandboxRoot,
  COMMAND_IDS.resetSandboxRoot,
  COMMAND_IDS.chooseManagedDataFolder,
  COMMAND_IDS.resetManagedDataFolder,
  COMMAND_IDS.moveManagedDataUnderRoot,
  COMMAND_IDS.evidenceEnqueue,
  COMMAND_IDS.evidenceAdopt,
  COMMAND_IDS.evidenceReject,
  COMMAND_IDS.evidenceDefer,
  COMMAND_IDS.evidenceRefreshQueue,
  COMMAND_IDS.trainingRestoreOrchestration,
  COMMAND_IDS.debugRestoreView,
  COMMAND_IDS.trainingCardStatusTransition,
  COMMAND_IDS.trainingCardMarkImportant,
  COMMAND_IDS.trainingCardSetPriority,
  COMMAND_IDS.trainingCardMerge,
  COMMAND_IDS.trainingGenerateCard,
  COMMAND_IDS.trainingFlashcardCreate,
  COMMAND_IDS.trainingFlashcardAnswer,
  COMMAND_IDS.trainingPracticeReturn,
  COMMAND_IDS.trainingReflect,
  COMMAND_IDS.trainingAttemptStart,
  COMMAND_IDS.trainingAttemptUpdate,
  COMMAND_IDS.trainingAttemptEvidence,
  COMMAND_IDS.trainingAttemptClose,
  COMMAND_IDS.trainingReturn,
  COMMAND_IDS.trainingReliabilityControl,
  COMMAND_IDS.trainingReviewQueueAction,
  COMMAND_IDS.reviewQueueAction,
]);

/** Resource changes name their admission block in resource terms (see workspaceAdmissionGate). */
const WORKSPACE_ADMISSION_RESOURCE_COMMAND_IDS = new Set<string>([
  COMMAND_IDS.uploadResource,
  COMMAND_IDS.saveResearchBrief,
  COMMAND_IDS.captureResource,
  COMMAND_IDS.organizeResource,
  COMMAND_IDS.linkResourceToLearning,
  COMMAND_IDS.markdownOnlyMigration,
  COMMAND_IDS.libraryFoldersCreate,
  COMMAND_IDS.libraryFoldersRename,
  COMMAND_IDS.libraryFoldersDelete,
  COMMAND_IDS.indexResources,
  COMMAND_IDS.deleteResource,
  COMMAND_IDS.restoreResource,
  COMMAND_IDS.restoreSandboxPath,
  COMMAND_IDS.createSandboxFile,
  COMMAND_IDS.createSandboxDirectory,
  COMMAND_IDS.renameSandboxPath,
  COMMAND_IDS.deleteSandboxPath,
  COMMAND_IDS.deleteSandboxPaths,
]);

function workspaceAdmissionGate(
  commandId: string,
  context: CommandContext,
): CommandExecutionResult | undefined {
  if (!WORKSPACE_ADMISSION_REQUIRED_COMMAND_IDS.has(commandId)) {
    return undefined;
  }

  const blockReason = trainerSessionBlockReason(context);
  if (!blockReason) {
    return undefined;
  }
  if (!WORKSPACE_ADMISSION_RESOURCE_COMMAND_IDS.has(commandId)) {
    return { ok: false, message: blockReason };
  }

  const status = context.getHostState().bootstrap.memory?.workspace?.trainerWorkspace?.status;
  const language = resolveHostCommandLanguage(context);
  const reason =
    status === 'browse'
      ? hostCommandCopy(language, 'resourceBrowseOnly')
      : status === 'ignored'
        ? hostCommandCopy(language, 'resourceProjectIgnored')
        : status === 'project-found'
          ? blockReason
          : hostCommandCopy(language, 'resourceChooseAdmissionFallback');
  return { ok: false, curated: true, message: reason };
}

export class CommandRegistry implements vscode.Disposable {
  private readonly handlers = new Map<string, CommandHandler>();
  private readonly disposables: vscode.Disposable[] = [];
  private context?: CommandContext;

  constructor(private readonly outputChannel: vscode.OutputChannel) {}

  private appendLog(line: string): void {
    try {
      this.outputChannel.appendLine(line);
    } catch {
      // VS Code can dispose its output channel while a command is finishing.
    }
  }

  setContext(context: CommandContext): void {
    this.context = context;
  }

  register(extensionContext: vscode.ExtensionContext, commandId: string, handler: CommandHandler): void {
    this.handlers.set(commandId, handler);
    const disposable = vscode.commands.registerCommand(commandId, async (payload?: unknown) => {
      const result = await this.execute(commandId, payload);
      // The webview renders failures inline, but a palette/shortcut
      // invocation has no caller to read the return value. Without this the
      // command failed silently and the only trace was the output channel.
      if (result && result.ok === false && result.surfaced !== true && !result.cancelled) {
        const language = resolveHostCommandLanguage(this.context);
        const message =
          (result.message ?? '').trim() ||
          hostCommandCopy(language, 'commandCouldNotComplete');
        showCommandFailureToastWithActions(message, this.context, language, result);
      }
      return result;
    });
    this.disposables.push(disposable);
    extensionContext.subscriptions.push(disposable);
  }

  async execute(commandId: string, payload?: unknown): Promise<CommandExecutionResult> {
    if (!this.context) {
      return {
        ok: false,
        message: hostCommandCopy(resolveHostCommandLanguage(), 'commandContextNotReady'),
      };
    }

    const handler = this.handlers.get(commandId);
    if (!handler) {
      return {
        ok: false,
        message: hostCommandCopy(resolveHostCommandLanguage(this.context), 'unknownCommand', {
          commandId,
        }),
      };
    }

    const workspaceGate = workspaceAdmissionGate(commandId, this.context);
    if (workspaceGate) {
      return workspaceGate;
    }

    const run = async (): Promise<CommandExecutionResult> => {
      try {
        this.appendLog(`[command] ${commandId}`);
        const result = await handler(this.context!, payload);
        if (result && result.ok === false) {
          this.appendLog(
            `[command:failed] ${commandId}: ${(result.message ?? '').trim() || 'no message'}`,
          );
        }
        await this.context!.workbench.syncState();
        return result;
      } catch (error) {
        const rawMessage = error instanceof Error ? error.message : String(error);
        const safeMessage =
          redactSecretsIfNeeded(rawMessage).trim() ||
          hostCommandCopy(resolveHostCommandLanguage(this.context), 'commandCouldNotComplete');
        this.appendLog(`[command:error] ${commandId}: ${safeMessage}`);
        return { ok: false, message: safeMessage };
      }
    };

    // Both invocation paths land here: palette/shortcut commands and webview
    // posts both used to show only the webview banner (or nothing). A VS Code
    // notification progress is visible in either case and names the actual
    // step instead of a generic "working" line.
    const progressTitle = resolveCommandProgressTitle(
      commandId,
      resolveHostCommandLanguage(this.context),
    );
    if (progressTitle && vscode.window?.withProgress) {
      return vscode.window.withProgress(
        {
          location: vscode.ProgressLocation?.Notification ?? 15,
          title: progressTitle,
          cancellable: false,
        },
        run,
      );
    }
    return run();
  }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    this.handlers.clear();
  }
}
