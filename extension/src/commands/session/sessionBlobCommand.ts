import type { CommandContext } from '../../core/commandContext';
import type { CommandExecutionResult } from '../../core/types';
import { hostCommandCopy, resolveHostCommandLanguage } from '../hostCommandCopy';
import { getRuntimeWorkspaceContext } from '../workspaceContext';
import { sessionHostCopy } from './sessionHostCopy';

export const INTERNAL_FETCH_SESSION_BLOB_COMMAND = 'trainer.internal.fetchSessionBlob';

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export async function fetchSessionBlobCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  const raw = (payload && typeof payload === 'object' ? payload : {}) as {
    blobId?: unknown;
  };
  const blobId = typeof raw.blobId === 'string' ? raw.blobId.trim().toLowerCase() : '';
  if (!SHA256_HEX_RE.test(blobId)) {
    return { ok: false, message: hostCommandCopy(lang, 'sessionsLoadFailed') };
  }
  const workspaceId = getRuntimeWorkspaceContext(context).workspaceId;
  if (!workspaceId) {
    return { ok: false, message: hostCommandCopy(lang, 'sessionsLoadFailed') };
  }
  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sessionHostCopy(lang, 'coachServiceUnreachable') };
  }
  try {
    const query = new URLSearchParams({ workspace_id: workspaceId }).toString();
    const response = await context.sidecarClient.getJson<{ content?: unknown }>(
      status.port,
      `/session/blobs/${encodeURIComponent(blobId)}?${query}`,
    );
    if (typeof response?.content !== 'string') {
      return { ok: false, message: hostCommandCopy(lang, 'sessionsLoadFailed') };
    }
    return { ok: true, data: { blobId, content: response.content } };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : hostCommandCopy(lang, 'sessionsLoadFailed'),
    };
  }
}
