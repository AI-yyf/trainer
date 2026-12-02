import * as path from 'node:path';
import * as vscode from 'vscode';

import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult } from '../../core/types';
import { hostCommandCopy, resolveHostCommandLanguage } from '../hostCommandCopy';

import { getRuntimeWorkspaceId } from '../workspaceContext';

function sanitizeExportFilename(raw: string, ext: '.md' | '.pdf'): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const base = (cleaned || 'trainer-notes').replace(/\.(md|markdown|pdf)$/i, '').trim() || 'trainer-notes';
  return `${base}${ext}`;
}

function formatSnapshotMessagesMarkdown(
  rawSnapshot: unknown,
  fallbackTitle: string,
  language: string,
): { title: string; markdown: string } | undefined {
  const outer =
    rawSnapshot && typeof rawSnapshot === 'object' && !Array.isArray(rawSnapshot)
      ? (rawSnapshot as Record<string, unknown>)
      : undefined;
  const inner =
    outer?.snapshot && typeof outer.snapshot === 'object' && !Array.isArray(outer.snapshot)
      ? (outer.snapshot as Record<string, unknown>)
      : outer;
  const messages = Array.isArray(inner?.messages) ? inner.messages : [];
  const isZh = language.toLowerCase().startsWith('zh');
  const userLabel = isZh ? '你' : 'You';
  const assistantLabel = 'Trainer';
  const title = fallbackTitle.trim() || (isZh ? '对话记录' : 'Conversation');
  const lines: string[] = [`# ${title}`, ''];
  let count = 0;
  for (const item of messages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const msg = item as Record<string, unknown>;
    const role = String(msg.role ?? '').trim();
    if (role !== 'user' && role !== 'assistant') {
      continue;
    }
    const content = String(msg.content ?? msg.body ?? '').trim();
    if (!content) {
      continue;
    }
    const speaker = role === 'user' ? userLabel : assistantLabel;
    lines.push(`## ${speaker}`, '', content, '');
    count += 1;
  }
  if (count === 0) {
    return undefined;
  }
  return { title, markdown: lines.join('\n').trim() };
}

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
  let title =
    typeof record.title === 'string' && record.title.trim()
      ? record.title.trim().slice(0, 240)
      : 'Trainer Study Notes';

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
        `/snapshot?${params.toString()}`,
        { timeoutMs: 15_000 },
      );
      const formatted = formatSnapshotMessagesMarkdown(snapshotPayload, title, language);
      if (formatted) {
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
  const ext = format === 'pdf' ? '.pdf' : '.md';
  const suggestedName = sanitizeExportFilename(rawFilename, ext);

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
        '/resource/export/render',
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
