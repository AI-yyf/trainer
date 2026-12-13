import * as vscode from 'vscode';
import * as path from 'node:path';

import type {
  RemoteCompanionCapabilities,
  RemoteCompanionRequest,
  RemoteCompanionResponse,
  RemoteProcessSpec,
  RemoteProcessState,
  RemoteSearchRequest,
  RemoteSnapshotOptions,
  RemoteSnapshotResult,
  RemoteVerificationResult,
  RemoteVerificationSessionRef,
  RemoteVerificationStatus,
} from '../../../shared/src/remoteProtocol';
import { detectRemoteWorkspaceTypeFromContext } from '../../../shared/src/remoteWorkspace';
import {
  assertRemoteResponse,
  companionCapabilitiesToWorkspaceCapabilities,
  decodeRemoteContent,
  type WorkspaceCapabilities,
  type WorkspaceDiagnostic,
  type WorkspaceDirectoryEntry,
  type WorkspaceEnvironment,
  type WorkspaceFileStat,
  type WorkspaceGateway,
  type WorkspaceLocation,
  type WorkspaceSearchMatch,
} from './workspaceGateway';

const COMPANION_CAPABILITIES_COMMAND = 'trainer.remote.capabilities';
const COMPANION_REQUEST_COMMAND = 'trainer.remote.request';

export class RemoteWorkspaceGateway implements WorkspaceGateway {
  private inflightCapabilities?: Promise<RemoteCompanionCapabilities | undefined>;

  constructor(private readonly remoteName?: string) {}

  private fetchCompanionCapabilities(): Promise<RemoteCompanionCapabilities | undefined> {
    if (!this.inflightCapabilities) {
      this.inflightCapabilities = Promise.resolve(
        vscode.commands.executeCommand<RemoteCompanionCapabilities>(COMPANION_CAPABILITIES_COMMAND),
      ).finally(() => {
        this.inflightCapabilities = undefined;
      });
    }
    return this.inflightCapabilities;
  }

  private resolveTargetHostFolder(rawUri?: string): vscode.WorkspaceFolder | undefined {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!rawUri || folders.length <= 1) {
      return folders[0];
    }
    try {
      const parsed = vscode.Uri.parse(rawUri, true);
      const sorted = [...folders].sort((left, right) => right.uri.path.length - left.uri.path.length);
      const matched = sorted.find((folder) => {
        if (parsed.scheme !== folder.uri.scheme || parsed.authority !== folder.uri.authority) {
          return false;
        }
        const rel = path.posix.relative(
          normalizeUriPathForComparison(folder.uri.path),
          normalizeUriPathForComparison(parsed.path),
        );
        return !rel.startsWith('../') && rel !== '..' && !path.posix.isAbsolute(rel);
      });
      if (matched) {
        return matched;
      }
    } catch {
      // Fall through to primary folder so authority/scope validation rejects cleanly.
    }
    return folders[0];
  }

  location(): WorkspaceLocation | undefined {
    const activeUri = vscode.window?.activeTextEditor?.document.uri.toString(true);
    const folder = this.resolveTargetHostFolder(activeUri);
    if (!folder) return undefined;
    return {
      uri: folder.uri,
      scheme: folder.uri.scheme,
      authority: folder.uri.authority,
      path: folder.uri.path,
      displayPath: folder.uri.fsPath || folder.uri.path,
      remoteType: detectRemoteWorkspaceTypeFromContext({
        uri: { scheme: folder.uri.scheme, authority: folder.uri.authority },
        remoteName: this.remoteName || vscode.env.remoteName,
      }),
    };
  }

  async capabilities(): Promise<WorkspaceCapabilities> {
    try {
      const response = await this.fetchCompanionCapabilities();
      if (!response || response.protocol_version !== 2) {
        throw new Error('Remote companion returned an invalid capability response.');
      }
      return companionCapabilitiesToWorkspaceCapabilities(response);
    } catch {
      return {
        kind: 'remote',
        stat: true,
        read: true,
        list: false,
        find: false,
        search: false,
        hash: false,
        diagnostics: false,
        environment: false,
        verify: false,
        remoteName: this.remoteName || vscode.env.remoteName || undefined,
        companionAvailable: false,
      };
    }
  }

  async stat(uri: vscode.Uri): Promise<WorkspaceFileStat> {
    const response = await this.request({ operation: 'stat', uri: uri.toString(true) });
    if (!response.stat) throw new Error('Remote companion omitted file stat.');
    return response.stat;
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    return decodeRemoteContent(await this.request({ operation: 'read_file', uri: uri.toString(true) }));
  }

  async readText(uri: vscode.Uri, maxChars = 80_000): Promise<string> {
    const bytes = await this.readFile(uri);
    if (bytes.includes(0)) throw new Error('Workspace file is binary.');
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes).slice(0, maxChars);
  }

  async listDirectory(uri: vscode.Uri): Promise<WorkspaceDirectoryEntry[]> {
    const response = await this.request({ operation: 'list_directory', uri: uri.toString(true) });
    return response.entries ?? [];
  }

  async findFiles(query: RemoteSearchRequest): Promise<vscode.Uri[]> {
    const response = await this.request({ operation: 'find_files', query });
    return (response.files ?? []).map((value) => vscode.Uri.parse(value, true));
  }

  async searchText(query: RemoteSearchRequest): Promise<WorkspaceSearchMatch[]> {
    const response = await this.request({ operation: 'search_text', query });
    return response.matches ?? [];
  }

  async hashArtifact(uri: vscode.Uri): Promise<string> {
    const response = await this.request({ operation: 'hash_artifact', uri: uri.toString(true) });
    if (!response.artifact_hash) throw new Error('Remote companion omitted artifact hash.');
    return response.artifact_hash;
  }

  async diagnostics(uri?: vscode.Uri): Promise<WorkspaceDiagnostic[]> {
    const response = await this.request({ operation: 'diagnostics', uri: uri?.toString(true) });
    return response.diagnostics ?? [];
  }

  async environment(uri?: vscode.Uri): Promise<WorkspaceEnvironment> {
    const response = await this.request({
      operation: 'environment',
      ...(uri ? { uri: uri.toString(true) } : {}),
    });
    if (!response.environment) throw new Error('Remote companion omitted environment.');
    return response.environment;
  }

  async snapshot(options: RemoteSnapshotOptions): Promise<RemoteSnapshotResult> {
    const response = await this.request({ operation: 'snapshot', snapshot_options: options });
    if (!response.snapshot) {
      throw new Error('Remote companion omitted snapshot result.');
    }
    return response.snapshot;
  }

  async verifyStart(spec: RemoteProcessSpec): Promise<RemoteVerificationSessionRef> {
    const response = await this.request({ operation: 'verify_start', spec });
    if (!response.verification_session) {
      throw new Error('Remote companion omitted the verification session handle.');
    }
    return response.verification_session;
  }

  async verifyStatus(
    sessionId: string,
    stdoutOffset = 0,
    stderrOffset = 0,
  ): Promise<RemoteVerificationStatus> {
    const response = await this.request({
      operation: 'verify_status',
      session_id: sessionId,
      stdout_offset: stdoutOffset,
      stderr_offset: stderrOffset,
    });
    if (!response.verification_status) {
      throw new Error('Remote companion omitted the verification status.');
    }
    return response.verification_status;
  }

  async verifyCancel(sessionId: string): Promise<RemoteVerificationSessionRef> {
    const response = await this.request({ operation: 'verify_cancel', session_id: sessionId });
    if (!response.verification_cancelled) {
      throw new Error('Remote companion omitted the cancellation handle.');
    }
    return response.verification_cancelled;
  }

  /**
   * Runs one verification spec to a terminal state, streaming output chunks
   * through `onChunk` and honouring `signal` (cancel → the session is
   * cancelled on the companion, the result reports `cancelled` — never a
   * fabricated pass/fail).
   */
  async runVerification(
    spec: RemoteProcessSpec,
    hooks: {
      onChunk?: (chunk: { stream: 'stdout' | 'stderr'; text: string }) => void;
      onStart?: (session: RemoteVerificationSessionRef) => void;
      signal?: { aborted: boolean };
      pollIntervalMs?: number;
    } = {},
  ): Promise<RemoteVerificationResult> {
    const session = await this.verifyStart(spec);
    hooks.onStart?.(session);
    const pollIntervalMs = hooks.pollIntervalMs ?? 400;
    let stdoutOffset = 0;
    let stderrOffset = 0;
    let stdout = '';
    let stderr = '';
    let lastStatus: RemoteVerificationStatus | undefined;
    for (;;) {
      if (hooks.signal?.aborted) {
        let cancelled: RemoteVerificationSessionRef;
        try { cancelled = await this.verifyCancel(session.session_id); }
        catch { return this.composeResult('connection_lost', spec, stdout, stderr, lastStatus); }
        try { lastStatus = await this.verifyStatus(session.session_id, stdoutOffset, stderrOffset); }
        catch {
          // Cancellation was acknowledged; an unavailable terminal poll must
          // preserve that state and only the remote facts already observed.
          return this.composeResult(cancelled.state, spec, stdout, stderr, lastStatus);
        }
        return this.composeResult(cancelled.state, spec, stdout, stderr, lastStatus);
      }
      let status: RemoteVerificationStatus;
      try {
        status = await this.verifyStatus(session.session_id, stdoutOffset, stderrOffset);
      } catch (error) {
        // Bridge hiccup: report unknown outcome instead of inventing a result.
        return this.composeResult(
          'connection_lost' satisfies RemoteProcessState,
          spec,
          stdout,
          stderr,
          lastStatus,
        );
      }
      lastStatus = status;
      if (status.stdout_chunk) {
        hooks.onChunk?.({ stream: 'stdout', text: status.stdout_chunk });
        stdout = (stdout + status.stdout_chunk).slice(-100_000);
      }
      if (typeof status.stdout_total === 'number' && Number.isFinite(status.stdout_total)) {
        stdoutOffset = Math.max(stdoutOffset, Math.floor(status.stdout_total));
      } else if (status.stdout_chunk) {
        stdoutOffset += status.stdout_chunk.length;
      }
      if (status.stderr_chunk) {
        hooks.onChunk?.({ stream: 'stderr', text: status.stderr_chunk });
        stderr = (stderr + status.stderr_chunk).slice(-100_000);
      }
      if (typeof status.stderr_total === 'number' && Number.isFinite(status.stderr_total)) {
        stderrOffset = Math.max(stderrOffset, Math.floor(status.stderr_total));
      } else if (status.stderr_chunk) {
        stderrOffset += status.stderr_chunk.length;
      }
      if (status.state !== 'running') {
        return {
          ...(status.result ? { result: status.result } : {}),
          spec,
          state: status.state,
          execution_location: this.executionLocation(),
          started_at: status.started_at,
          finished_at: status.finished_at ?? new Date().toISOString(),
          exit_code: status.exit_code ?? null,
          stdout,
          stderr,
          environment: status.environment,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  private executionLocation(): string {
    const remoteName = this.remoteName || vscode.env.remoteName;
    return remoteName ? `remote:${remoteName}` : 'workspace';
  }

  private composeResult(
    state: RemoteProcessState,
    spec: RemoteProcessSpec,
    stdout: string,
    stderr: string,
    lastStatus?: RemoteVerificationStatus,
  ): RemoteVerificationResult {
    // No `result` field: an interrupted run has no outcome evidence.
    return {
      spec,
      state,
      execution_location: this.executionLocation(),
      started_at: lastStatus?.started_at ?? new Date().toISOString(),
      finished_at: lastStatus?.finished_at ?? new Date().toISOString(),
      exit_code: null,
      stdout,
      stderr,
      environment: lastStatus?.environment ?? {
        remote_name: this.remoteName || vscode.env.remoteName,
        os: 'unknown', arch: 'unknown', node_version: 'unknown',
      },
    };
  }

  private async request(
    request: Omit<RemoteCompanionRequest, 'protocol_version'>,
  ): Promise<RemoteCompanionResponse> {
    // The UI host sees vscode-remote: URIs; the workspace host sees file: URIs.
    // Translate only within this window's admitted workspace and the root
    // advertised by its Companion. The public protocol stays unchanged.
    const folderHint = request.uri ?? request.spec?.cwd ?? request.snapshot_options?.active_uri;
    const hostRoot = this.resolveTargetHostFolder(folderHint)?.uri;
    const capabilities = await this.fetchCompanionCapabilities();
    if (!hostRoot || !capabilities?.available || !capabilities.workspace_uri) {
      throw new Error('Remote companion workspace is unavailable.');
    }
    const companionPrimaryRoot = vscode.Uri.parse(capabilities.workspace_uri, true);
    const advertisedCompanionRoots = Array.isArray(capabilities.workspace_uris)
      ? capabilities.workspace_uris
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .map((entry) => vscode.Uri.parse(entry, true))
      : undefined;
    const folders = vscode.workspace.workspaceFolders ?? [];
    const primaryHostRoot = folders[0]?.uri ?? hostRoot;
    const hostFolders = folders.length > 0 ? folders.map((folder) => folder.uri) : [hostRoot];
    const folderPairs = hostFolders.map((folderUri, index) => {
      if (advertisedCompanionRoots && advertisedCompanionRoots.length === hostFolders.length) {
        return {
          host: folderUri,
          companion: advertisedCompanionRoots[index],
        };
      }
      return {
        host: folderUri,
        companion:
          folderUri.toString() === primaryHostRoot.toString()
            ? companionPrimaryRoot
            : deriveCompanionFolderUri(companionPrimaryRoot, folderUri),
      };
    });
    const hostPairsBySpecificity = [...folderPairs].sort(
      (left, right) => right.host.path.length - left.host.path.length,
    );
    const companionPairsBySpecificity = [...folderPairs].sort(
      (left, right) => right.companion.path.length - left.companion.path.length,
    );
    const translateAcrossPairs = (
      value: string,
      pairs: Array<{ from: vscode.Uri; to: vscode.Uri }>,
    ): string => {
      const uri = vscode.Uri.parse(value, true);
      let hadCompatibleAuthority = false;
      for (const { from, to } of pairs) {
        if (uri.scheme !== from.scheme || uri.authority !== from.authority) {
          continue;
        }
        hadCompatibleAuthority = true;
        const relative = path.posix.relative(
          normalizeUriPathForComparison(from.path),
          normalizeUriPathForComparison(uri.path),
        );
        if (relative === '..' || relative.startsWith('../') || path.posix.isAbsolute(relative)) {
          continue;
        }
        return vscode.Uri.joinPath(to, relative).toString(true);
      }
      if (!hadCompatibleAuthority) {
        throw new Error('Remote request URI belongs to a different workspace authority.');
      }
      throw new Error('Remote request URI is outside the active workspace.');
    };
    const toCompanion = (value: string): string =>
      translateAcrossPairs(
        value,
        hostPairsBySpecificity.map((pair) => ({ from: pair.host, to: pair.companion })),
      );
    const translateOptional = (value: string | undefined): string | undefined => {
      if (!value) return undefined;
      try {
        return toCompanion(value);
      } catch {
        return undefined;
      }
    };
    const outgoing = {
      ...request,
      ...(request.uri ? { uri: toCompanion(request.uri) } : {}),
      ...(request.spec?.cwd ? { spec: { ...request.spec, cwd: toCompanion(request.spec.cwd) } } : {}),
      ...(request.snapshot_options
        ? {
            snapshot_options: {
              ...request.snapshot_options,
              extra_uris: request.snapshot_options.extra_uris
                ?.map((entry) => translateOptional(entry))
                .filter((entry): entry is string => Boolean(entry)),
              active_uri: translateOptional(request.snapshot_options.active_uri),
            },
          }
        : {}),
    };
    const response = await vscode.commands.executeCommand<RemoteCompanionResponse>(
      COMPANION_REQUEST_COMMAND,
      { protocol_version: 2, ...outgoing },
    );
    const result = assertRemoteResponse(response);
    const toHost = (uri: string): string =>
      translateAcrossPairs(
        uri,
        companionPairsBySpecificity.map((pair) => ({ from: pair.companion, to: pair.host })),
      );
    return {
      ...result,
      ...(result.stat ? { stat: { ...result.stat, uri: toHost(result.stat.uri) } } : {}),
      ...(result.files ? { files: result.files.map(toHost) } : {}),
      ...(result.matches ? { matches: result.matches.map(match => ({ ...match, uri: toHost(match.uri) })) } : {}),
      ...(result.diagnostics ? { diagnostics: result.diagnostics.map(item => ({ ...item, uri: toHost(item.uri) })) } : {}),
      ...(result.snapshot
        ? {
            snapshot: {
              files: result.snapshot.files.map((item) => ({ ...item, uri: toHost(item.uri) })),
              contents: result.snapshot.contents.map((item) => ({ ...item, uri: toHost(item.uri) })),
            },
          }
        : {}),
    };
  }
}

function deriveCompanionFolderUri(
  companionPrimaryRoot: vscode.Uri,
  hostFolderUri: vscode.Uri,
): vscode.Uri {
  if (companionPrimaryRoot.scheme !== 'file') {
    return hostFolderUri;
  }
  const normalizedPath = hostFolderUri.path.startsWith('/')
    ? hostFolderUri.path
    : `/${hostFolderUri.path}`;
  // Preserve remote URI path conventions independently of the local UI host OS
  // (e.g. a Windows UI host connected to a Linux SSH workspace must produce
  // `file:///srv/repo`, never a local-drive `file:///C:/srv/repo`).
  if (typeof companionPrimaryRoot.with === 'function') {
    return companionPrimaryRoot.with({ path: normalizedPath });
  }
  const encodedPath = normalizedPath
    .split('/')
    .map((segment, index) => (index === 1 && /^[A-Za-z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join('/');
  return vscode.Uri.parse(`file://${encodedPath}`, true);
}

function normalizeUriPathForComparison(uriPath: string): string {
  if (/^\/[A-Za-z]:(?:\/|$)/.test(uriPath)) {
    return `/${uriPath[1].toLowerCase()}${uriPath.slice(2)}`;
  }
  return uriPath;
}
