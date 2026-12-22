import * as path from 'node:path';
import * as vscode from 'vscode';

import type { RemoteSnapshotResult } from '../../../../shared/src/remoteProtocol';
import type { WorkspaceGateway } from '../../workspace/workspaceGateway';

export const MAX_SNAPSHOT_BINARY_BYTES = 16 * 1024 * 1024;
export const MAX_SNAPSHOT_TOTAL_BINARY_BYTES = 24 * 1024 * 1024;
export const SNAPSHOT_BINARY_EXT_RE = /\.(?:pdf|docx|xlsx|pptx|sqlite|db|png|jpe?g|webp|gif|zip)$/i;

export type WorkspaceSnapshotContentEntry = {
  content: string;
  language_id?: string;
  content_encoding?: 'utf8' | 'base64';
  byte_length?: number;
};

export function isBinarySnapshotPath(filePath: string): boolean {
  return SNAPSHOT_BINARY_EXT_RE.test(filePath);
}

export function isRemoteSnapshotUriWithinRoot(uri: vscode.Uri, root: vscode.Uri): boolean {
  const relative = path.posix.relative(root.path, uri.path);
  return (
    uri.scheme === root.scheme &&
    uri.authority === root.authority &&
    !uri.query &&
    !uri.fragment &&
    Boolean(
      relative &&
        relative !== '..' &&
        !relative.startsWith('../') &&
        !path.posix.isAbsolute(relative),
    )
  );
}

export function resolveActiveRemotePdfUri(
  activePdf: { uri?: string; filePath: string } | undefined,
  folderUri: vscode.Uri,
): vscode.Uri | undefined {
  if (!activePdf) return undefined;
  try {
    const cleanUri = activePdf.uri ? activePdf.uri.split('#')[0].split('?')[0] : '';
    const candidate = cleanUri
      ? vscode.Uri.parse(cleanUri, true)
      : folderUri.with({ path: activePdf.filePath });
    return isRemoteSnapshotUriWithinRoot(candidate, folderUri) ? candidate : undefined;
  } catch {
    return undefined;
  }
}

export function mapRemoteSnapshotContentEntry(
  entry: RemoteSnapshotResult['contents'][number],
  languageId: string | undefined,
): WorkspaceSnapshotContentEntry | undefined {
  if (!entry.content) return undefined;
  if (entry.contentEncoding === 'base64') {
    return {
      content: entry.content,
      language_id: languageId,
      content_encoding: 'base64',
      ...(typeof entry.byteLength === 'number' ? { byte_length: entry.byteLength } : {}),
    };
  }
  if (!entry.content.trim()) return undefined;
  return { content: entry.content, language_id: languageId };
}

export async function readExplicitBinarySnapshotEntry(
  uri: vscode.Uri,
  gateway: WorkspaceGateway | undefined,
  usedBinaryBytes: number,
  languageId: string | undefined,
): Promise<{ entry: WorkspaceSnapshotContentEntry; byteLength: number } | undefined> {
  try {
    const bytes = await (gateway ? gateway.readFile(uri) : vscode.workspace.fs.readFile(uri));
    if (
      bytes.byteLength <= 0 ||
      bytes.byteLength > MAX_SNAPSHOT_BINARY_BYTES ||
      usedBinaryBytes + bytes.byteLength > MAX_SNAPSHOT_TOTAL_BINARY_BYTES
    ) {
      return undefined;
    }
    return {
      byteLength: bytes.byteLength,
      entry: {
        content: Buffer.from(bytes).toString('base64'),
        language_id: languageId,
        content_encoding: 'base64',
        byte_length: bytes.byteLength,
      },
    };
  } catch {
    return undefined;
  }
}
