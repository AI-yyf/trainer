/**
 * Serializable workspace gateway and remote companion protocol.
 *
 * This module intentionally has no VS Code or Node imports. The local Trainer
 * extension and the workspace companion both map their host APIs to these
 * JSON-safe DTOs.
 */

type WorkspaceGatewayKind = "local" | "remote";

export type WorkspaceUriDto = {
  scheme: string;
  authority: string;
  path: string;
  query: string;
  fragment: string;
};

type WorkspaceFileType = "file" | "directory" | "unknown";

export type WorkspaceGatewayCapability =
  | "stat"
  | "read"
  | "list"
  | "find"
  | "search"
  | "hash"
  | "diagnostics"
  | "environment"
  | "verify";

export type WorkspaceGatewayCapabilities = {
  kind: WorkspaceGatewayKind;
  stat: boolean;
  read: boolean;
  list: boolean;
  find: boolean;
  search: boolean;
  hash: boolean;
  diagnostics: boolean;
  environment: boolean;
  verify: boolean;
  remoteName?: string;
};

export type WorkspaceStatDto = {
  uri: WorkspaceUriDto;
  type: WorkspaceFileType;
  size: number;
  ctime: number;
  mtime: number;
};

export type WorkspaceReadEncoding = "utf8" | "base64";

export type WorkspaceReadDto = {
  uri: WorkspaceUriDto;
  content: string;
  encoding: WorkspaceReadEncoding;
  size: number;
  truncated: boolean;
  binary: boolean;
};

type WorkspaceListEntryDto = {
  name: string;
  uri: WorkspaceUriDto;
  type: WorkspaceFileType;
};

export type WorkspaceListDto = {
  uri: WorkspaceUriDto;
  entries: WorkspaceListEntryDto[];
};

export type WorkspaceFindOptions = {
  include: string;
  exclude?: string;
  maxResults?: number;
  root?: WorkspaceUriDto;
};

export type WorkspaceFindDto = {
  uris: WorkspaceUriDto[];
};

export type WorkspaceSearchOptions = WorkspaceFindOptions & {
  query: string;
  caseSensitive?: boolean;
  maxMatches?: number;
  maxMatchesPerFile?: number;
};

type WorkspaceSearchMatchDto = {
  uri: WorkspaceUriDto;
  line: number;
  column: number;
  preview: string;
};

export type WorkspaceSearchDto = {
  query: string;
  matches: WorkspaceSearchMatchDto[];
  filesScanned: number;
};

export type WorkspaceHashAlgorithm = "sha256";

export type WorkspaceHashDto = {
  uri: WorkspaceUriDto;
  algorithm: WorkspaceHashAlgorithm;
  hash: string;
  size: number;
};

type WorkspaceDiagnosticSeverity =
  | "error"
  | "warning"
  | "information"
  | "hint"
  | "unknown";

type WorkspaceDiagnosticRangeDto = {
  start: { line: number; character: number };
  end: { line: number; character: number };
};

export type WorkspaceDiagnosticDto = {
  message: string;
  severity: WorkspaceDiagnosticSeverity;
  source?: string;
  code?: string | number;
  range: WorkspaceDiagnosticRangeDto;
};

export type WorkspaceDiagnosticsDto = {
  uri: WorkspaceUriDto;
  diagnostics: WorkspaceDiagnosticDto[];
};

export type WorkspaceEnvironmentDto = {
  kind: WorkspaceGatewayKind;
  isRemote: boolean;
  remoteName?: string;
  scheme?: string;
  authority?: string;
  workspaceTrusted: boolean;
  platform: "darwin" | "win32" | "linux" | "unknown";
};

type WorkspaceVerificationRequest = {
  requestId: string;
  operation: "verify";
  capability: WorkspaceGatewayCapability;
};

type WorkspaceStatRequest = {
  requestId: string;
  operation: "stat";
  uri: WorkspaceUriDto;
};

type WorkspaceReadRequest = {
  requestId: string;
  operation: "read";
  uri: WorkspaceUriDto;
  encoding?: WorkspaceReadEncoding;
  maxBytes?: number;
};

type WorkspaceListRequest = {
  requestId: string;
  operation: "list";
  uri: WorkspaceUriDto;
};

type WorkspaceFindRequest = WorkspaceFindOptions & {
  requestId: string;
  operation: "find";
};

type WorkspaceSearchRequest = WorkspaceSearchOptions & {
  requestId: string;
  operation: "search";
};

type WorkspaceHashRequest = {
  requestId: string;
  operation: "hash";
  uri: WorkspaceUriDto;
  algorithm?: WorkspaceHashAlgorithm;
};

type WorkspaceDiagnosticsRequest = {
  requestId: string;
  operation: "diagnostics";
  uri: WorkspaceUriDto;
};

type WorkspaceEnvironmentRequest = {
  requestId: string;
  operation: "environment";
};

export type WorkspaceGatewayRequest =
  | WorkspaceStatRequest
  | WorkspaceReadRequest
  | WorkspaceListRequest
  | WorkspaceFindRequest
  | WorkspaceSearchRequest
  | WorkspaceHashRequest
  | WorkspaceDiagnosticsRequest
  | WorkspaceEnvironmentRequest
  | WorkspaceVerificationRequest;

export type WorkspaceGatewayResult =
  | WorkspaceStatDto
  | WorkspaceReadDto
  | WorkspaceListDto
  | WorkspaceFindDto
  | WorkspaceSearchDto
  | WorkspaceHashDto
  | WorkspaceDiagnosticsDto
  | WorkspaceEnvironmentDto
  | WorkspaceGatewayVerificationResult;

type WorkspaceGatewayError = {
  code: string;
  message: string;
};

export type WorkspaceGatewayResponse<T extends WorkspaceGatewayResult = WorkspaceGatewayResult> = {
  requestId: string;
  operation: WorkspaceGatewayRequest["operation"];
  ok: boolean;
  result?: T;
  error?: WorkspaceGatewayError;
};

export type WorkspaceGatewayVerificationResult = {
  ok: boolean;
  capability: WorkspaceGatewayCapability;
  kind: WorkspaceGatewayKind;
  checkedAt: string;
  detail: string;
  errorCode?: string;
};

/* ------------------------------------------------------------------------- *
 * Remote workspace companion contract
 * ------------------------------------------------------------------------- */

type RemoteCompanionCapabilityFlags = {
  stat: boolean;
  read_file: boolean;
  list_directory: boolean;
  find_files: boolean;
  search_text: boolean;
  hash_artifact: boolean;
  diagnostics: boolean;
  environment: boolean;
  verify: boolean;
};

export type RemoteCompanionCapabilities = {
  protocol_version: 2; companion_version?: string;
  available: boolean;
  workspace_uri?: string;
  workspace_uris?: string[];
  remote_name?: string;
  capabilities: RemoteCompanionCapabilityFlags;
};

export type RemoteFileStat = {
  uri: string;
  /** VS Code FileType bitmask, kept numeric for JSON compatibility. */
  type: number;
  size: number;
  mtime: number;
};

export type RemoteDirectoryEntry = {
  name: string;
  /** VS Code FileType bitmask, kept numeric for JSON compatibility. */
  type: number;
};

export type RemoteSearchRequest = {
  pattern?: string;
  exclude?: string;
  max_results?: number;
  text?: string;
};

export type RemoteSearchMatch = {
  uri: string;
  line: number;
  text: string;
};

export type RemoteDiagnostic = {
  uri: string;
  severity: number;
  message: string;
  line: number;
  character: number;
};

export type RemoteEnvironment = {
  remote_name?: string;
  workspace_uri?: string;
  /** Canonical filesystem root observed by the workspace host, never the UI host. */
  canonical_workspace_uri?: string;
  os: string;
  arch: string;
  node_version: string;
  workspace_name?: string;
};

/**
 * An explicit process to run in the remote workspace. Protocol v2 never
 * accepts raw shell strings: the executable and every argument travel as
 * separate fields so spaces, quotes, and complex pytest targets survive the
 * bridge exactly as the caller wrote them. No shell is involved — `shell:
 * false` always.
 */
export type RemoteProcessSpec = {
  executable: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  /** Kill the process tree after this many milliseconds; 0/undefined = no timeout. */
  timeout_ms?: number;
};

/** Forward-only lifecycle for a remote verification session. */
export type RemoteProcessState =
  | "running"
  | "completed"
  | "cancelled"
  | "timed_out"
  | "spawn_failed"
  | "connection_lost";

export type RemoteVerificationSessionRef = {
  session_id: string;
  state: RemoteProcessState;
};

/**
 * One poll of a verification session: incremental output chunks plus the
 * forward-only state. Terminal states keep answering with empty chunks and
 * the final fields (idempotent completion).
 */
export type RemoteVerificationStatus = {
  session_id: string;
  state: RemoteProcessState;
  /** Present once the process reached a terminal state. */
  result?: "passed" | "failed";
  exit_code?: number | null;
  started_at: string;
  finished_at?: string;
  /** Bytes [offset, ...) of buffered output, base64-free UTF-8 text. */
  stdout_chunk: string;
  stderr_chunk: string;
  stdout_total: number;
  stderr_total: number;
  environment: RemoteEnvironment;
  spec: RemoteProcessSpec;
  /** Human-readable detail for spawn_failed / timed_out. */
  error?: string;
};

export type RemoteSnapshotOptions = {
  pattern?: string;
  exclude?: string;
  list_limit?: number;
  content_file_limit?: number;
  content_char_limit?: number;
  per_file_char_limit?: number;
  extra_uris?: string[];
  active_uri?: string;
};

export type RemoteSnapshotResult = {
  files: Array<{ uri: string; size: number }>;
  contents: Array<{ uri: string; content: string; contentEncoding?: 'utf8' | 'base64'; byteLength?: number }>;
};

type RemoteCompanionOperation =
  | "capabilities"
  | "stat"
  | "read_file"
  | "list_directory"
  | "find_files"
  | "search_text"
  | "hash_artifact"
  | "diagnostics"
  | "environment"
  | "snapshot"
  | "verify_start"
  | "verify_status"
  | "verify_cancel";

/** Request envelope used by the companion command bridge. */
export type RemoteCompanionRequest = {
  protocol_version: 2;
  operation: RemoteCompanionOperation;
  uri?: string;
  query?: RemoteSearchRequest;
  snapshot_options?: RemoteSnapshotOptions;
  spec?: RemoteProcessSpec;
  session_id?: string;
  stdout_offset?: number;
  stderr_offset?: number;
};

type RemoteCompanionError = {
  code: string;
  detail: string;
};

/** Response envelope used by the companion command bridge. */
export type RemoteCompanionResponse = {
  ok: boolean;
  error?: RemoteCompanionError;
  capabilities?: RemoteCompanionCapabilities;
  stat?: RemoteFileStat;
  content_base64?: string;
  entries?: RemoteDirectoryEntry[];
  files?: string[];
  matches?: RemoteSearchMatch[];
  artifact_hash?: string;
  diagnostics?: RemoteDiagnostic[];
  environment?: RemoteEnvironment;
  snapshot?: RemoteSnapshotResult;
  /** verify_start: the session handle. */
  verification_session?: RemoteVerificationSessionRef;
  /** verify_status: incremental output + forward-only state. */
  verification_status?: RemoteVerificationStatus;
  /** verify_cancel: the session handle after cancellation. */
  verification_cancelled?: RemoteVerificationSessionRef;
};

/**
 * Final aggregated outcome, composed by the host from status polls.
 * `result` exists only when `state === "completed"` — a cancelled or
 * disconnected run must never be reported as passed/failed.
 */
export type RemoteVerificationResult = {
  result?: "passed" | "failed";
  spec: RemoteProcessSpec;
  state: RemoteProcessState;
  execution_location: string;
  started_at: string;
  finished_at: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  environment: RemoteEnvironment;
};

/** Host-observed remote verification identity, attached only after stable gateway hashes. */
export interface RemoteVerificationArtifact {
  workspace_uri: string;
  artifact_uri: string;
  sha256: string;
  companion_session_id: string;
  execution_location: 'remote';
}
