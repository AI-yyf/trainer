import * as path from 'node:path';
import * as vscode from 'vscode';

import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult } from '../../core/types';
import { hostCommandCopy, resolveHostCommandLanguage } from '../hostCommandCopy';

import { getRuntimeWorkspaceId } from '../workspaceContext';

import {
  chatExportCopy,
  extractSnapshotExportMessages,
  formatChatConversationMarkdown,
  sanitizeExportFilename,
} from '../../../../shared/src/chatExport';

export async function exportChatCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {};
  const language = resolveHostCommandLanguage(context, record.language);
  let markdown = typeof record.markdown === 'string' ? record.markdown : '';
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
  const explicitTitle =
    typeof record.title === 'string' && record.title.trim()
      ? record.title.trim().slice(0, 240)
      : undefined;
  let title = explicitTitle ?? chatExportCopy(language).conversationFallback;

  if (!markdown.trim() && sessionId) {
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle !== 'ready' || !status.port) {
      return {
        ok: false,
        curated: true,
        message: hostCommandCopy(language, 'sidecarUnavailable'),
      };
    }
    try {
      const params = new URLSearchParams({
        session_id: sessionId,
        fields: 'full',
      });
      const workspaceId = getRuntimeWorkspaceId(context);
      if (workspaceId) {
        params.set('workspace_id', workspaceId);
      }
      const snapshotPayload = await context.sidecarClient.getJson<unknown>(
        status.port,
        `/v1/coach/snapshot?view=snapshot&${params.toString()}`,
        { timeoutMs: 15_000 },
      );
      const messages = extractSnapshotExportMessages(snapshotPayload);
      const formatted = formatChatConversationMarkdown(messages, explicitTitle, language);
      if (formatted.markdown) {
        markdown = formatted.markdown;
        title = formatted.title;
      }
    } catch (error) {
      const detailText = error instanceof Error && error.message ? ` (${error.message})` : '';
      return {
        ok: false,
        curated: true,
        message: hostCommandCopy(language, 'chatExportFailed', { detail: detailText }),
      };
    }
  }

  if (!markdown.trim()) {
    return {
      ok: false,
      curated: true,
      message: hostCommandCopy(language, 'chatExportEmpty'),
    };
  }
  const format =
    typeof record.format === 'string' && record.format.trim().toLowerCase() === 'pdf'
      ? 'pdf'
      : 'markdown';
  const rawFilename =
    typeof record.filename === 'string' && record.filename.trim()
      ? record.filename.trim()
      : title;
  const suggestedName = sanitizeExportFilename(rawFilename, format === 'pdf' ? 'pdf' : 'md');

  const workspaceRoot =
    vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
    (vscode.workspace.workspaceFile ? path.dirname(vscode.workspace.workspaceFile.fsPath) : undefined);
  const defaultUri = workspaceRoot
    ? vscode.Uri.file(path.join(workspaceRoot, suggestedName))
    : undefined;

  let bytes: Uint8Array;
  if (format === 'pdf') {
    const status = await context.sidecarManager.ensureRunning();
    if (status.lifecycle !== 'ready' || !status.port) {
      return {
        ok: false,
        curated: true,
        message: hostCommandCopy(language, 'sidecarUnavailable'),
      };
    }
    try {
      const rendered = await context.sidecarClient.postBytes(
        status.port,
        '/v1/library/export/render',
        {
          markdown,
          title,
          format: 'pdf',
          filename: suggestedName,
        },
        { timeoutMs: 45_000 },
      );
      bytes = rendered.bytes;
    } catch (error) {
      const detailText = error instanceof Error && error.message ? ` (${error.message})` : '';
      return {
        ok: false,
        curated: true,
        message: hostCommandCopy(language, 'chatExportFailed', { detail: detailText }),
      };
    }
  } else {
    bytes = Buffer.from(markdown, 'utf8');
  }

  const target = await vscode.window.showSaveDialog({
    defaultUri,
    saveLabel: hostCommandCopy(language, 'exportSaveLabel'),
    filters: format === 'pdf' ? { PDF: ['pdf'] } : { Markdown: ['md'] },
  });
  if (!target) {
    return {
      ok: true,
      cancelled: true,
      curated: true,
      message: hostCommandCopy(language, 'chatExportCancelled'),
    };
  }

  try {
    await vscode.workspace.fs.writeFile(target, bytes);
  } catch (error) {
    const detailText = error instanceof Error && error.message ? ` (${error.message})` : '';
    return {
      ok: false,
      curated: true,
      message: hostCommandCopy(language, 'chatExportFailed', { detail: detailText }),
    };
  }

  const savedName = path.basename(target.fsPath) || suggestedName;
  return {
    ok: true,
    curated: true,
    message: hostCommandCopy(language, 'chatExportSucceeded', { name: savedName }),
    data: { path: target.fsPath, format },
  };
}
