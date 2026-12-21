export type LocaleCode = "zh" | "en" | "es" | "fr" | "de" | "ja" | "ko" | "pt";

export type CaptureKind = "web" | "pdf" | "github_repo" | "gitee_repo" | "gitlab_repo";

export type CaptureMode = "link" | "selection" | "snapshot";

export type CopyDictionary = Record<string, string>;

export interface VersionComparison {
  compatible: boolean;
  state: "unknown" | "unversioned" | "match" | "outdated" | "newer" | "mismatch";
  sidecarVersion: string;
  expectedVersion: string;
}

export interface AutoReloadAttempt {
  fromVersion?: string;
  fromHash?: string;
  targetVersion?: string;
  targetHash?: string;
  attemptedAt?: number;
  attemptCount?: number;
}

export interface AutoReloadDecision {
  shouldReload: boolean;
  reason: string;
  targetVersion: string;
  targetHash: string;
}

export interface BundleMarker {
  version: string;
  contentHash: string;
}

export interface BootstrapPairSeed {
  code: string;
  baseUrl: string;
  workspaceId: string;
  workspaceName: string;
  expiresAt: number;
}

export interface BrowserHomeDescriptor {
  baseUrl: string;
  workspaceId: string;
  workspaceName: string;
  seed: BootstrapPairSeed | null;
}

export interface PairedAuth {
  baseUrl: string;
  credential: string;
  bindingSecret: string;
  bindingSecrets: Record<string, string>;
  workspaceId: string;
  workspaceFocusAt: number;
  workspaceName?: string;
}

export interface SidecarStatus {
  workspaceId: string;
  workspaceName: string;
  downloadTarget: string;
  libraryCount: number;
  sidecarVersion?: string;
  stagedExtensionVersion?: string;
  stagedExtensionHash?: string;
  runtimeMode?: string;
}

export interface CaptureTarget {
  url?: string;
  kind?: string;
  title?: string | null;
  selection?: string;
  captureMode?: CaptureMode;
  bindFocusId?: string;
  bind_focus_id?: string;
  bindPlanId?: string;
  bind_plan_id?: string;
  bindPlanRevision?: number;
  bind_plan_revision?: number;
  download?: boolean;
  targetDir?: string;
  workspaceId?: string;
  workspaceName?: string;
  clientCaptureId?: string;
  dedupKey?: string;
  source?: string;
  invalid?: string;
  createdAt?: string;
  attempts?: number;
}

export interface QueueItem {
  clientCaptureId: string;
  dedupKey: string;
  url: string;
  kind: CaptureKind;
  workspaceId: string;
  workspaceName: string;
  captureMode: CaptureMode;
  title: string;
  selection: string;
  bindFocusId: string;
  bindPlanId: string;
  bindPlanRevision?: number;
  download: boolean;
  targetDir: string;
  createdAt: string;
  attempts: number;
  lastError: string;
  lastAttemptAt: string;
}

export interface DraftQueueItem {
  clientDraftId: string;
  selection: string;
  url: string;
  title: string;
  question: string;
  sourceKind: string;
  workspaceId: string;
  createdAt: string;
  attempts: number;
  lastError: string;
  lastAttemptAt: string;
}

export interface HistoryEntry {
  url: string;
  kind: CaptureKind;
  title: string;
  status: string;
  message: string;
  resourceId: string;
  deepLink: string;
  download: boolean;
  savedPath: string;
  targetDir: string;
  dedupKey: string;
  at: string;
}

export interface AutoPairCandidate {
  baseUrl: string;
  workspaceId: string;
  workspaceName: string;
  hasSession: boolean;
  lastHostFocusAt: string;
  focusAt: number;
  sidecarVersion?: string;
  runtimeMode?: string;
}

export interface PairSuccessResult {
  ok: true;
  credential: string;
  baseUrl: string;
  workspaceId: string;
  workspaceName: string;
  bindingSecret?: string;
  sidecarVersion?: string;
  stagedExtensionVersion?: string;
  stagedExtensionHash?: string;
  runtimeMode?: string;
}

export interface PairFailureResult {
  ok: false;
  reason: string;
  status?: number;
  code?: string;
  needsPairing?: boolean;
  message: string;
}

export type PairResult = PairSuccessResult | PairFailureResult;

export interface PanelActivitySnapshot {
  name: string;
  streaming: boolean;
  hasDraft: boolean;
  hidden: boolean;
  hiddenSince: number;
  updatedAt: number;
}

export interface PendingUpdateNotice {
  version: string;
  hash: string;
}

export interface PopupState {
  paired?: boolean;
  needsPairing?: boolean;
  autoPairDisabled?: boolean;
  openPanelOnActionClick?: boolean;
  pinnedWorkspaceId?: string;
  pinnedWorkspaceName?: string;
  connected?: boolean;
  offline?: boolean;
  baseUrl?: string;
  runtimeMode?: string;
  sidecarVersion?: string;
  extensionVersion?: string;
  versionMismatch?: boolean;
  versionStatus?: VersionComparison["state"];
  autoUpdatePending?: boolean;
  autoUpdateVersion?: string;
  workspaceName?: string;
  libraryCount?: number;
  downloadTarget?: string;
  targetDir?: string;
  queueCount?: number;
  unscopedCount?: number;
  fencedCount?: number;
  queue?: QueueItem[];
  drafts?: DraftQueueItem[];
  history?: HistoryEntry[];
  notice?: string;
}

export type { TrainerCaptureApi } from "./api";
