import type {
  AutoPairCandidate,
  AutoReloadAttempt,
  AutoReloadDecision,
  BootstrapPairSeed,
  BrowserHomeDescriptor,
  BundleMarker,
  CaptureKind,
  CaptureTarget,
  CopyDictionary,
  DraftQueueItem,
  HistoryEntry,
  LocaleCode,
  PairedAuth,
  PairResult,
  QueueItem,
  SidecarStatus,
  VersionComparison,
} from "./capture";

export interface TrainerCaptureApi {
  API: Record<string, string>;
  COPY: Record<LocaleCode, CopyDictionary>;
  LIMITS: { historyDisplay: number; historyStore: number; queue: number; askQuestion: number };
  SIDECAR: {
    host: string;
    defaultBaseUrl: string;
    managedPortStart: number;
    managedPortEnd: number;
    standalonePersonalPort: number;
    probeTimeoutMs: number;
  };
  STORAGE_KEYS: Record<string, string>;
  pendingQuestionKey(tabId?: number | null): string;
  DEFAULT_TARGET_DIR: string;
  CAPTURE_KINDS: readonly string[];
  HOST_DEEP_LINK: string;
  resolveLocale(language?: string): LocaleCode;
  resolveLanguageTag(language?: string): string;
  copyFor(language?: string): CopyDictionary;
  formatCopy(template: string, values?: Record<string, unknown>): string;
  isTrackingParam(name?: string): boolean;
  httpUrlOnly(url?: string): boolean;
  isPublicHttpUrl(rawUrl?: string): boolean;
  normalizeCaptureUrl(rawUrl?: string): string;
  buildDedupKey(target?: CaptureTarget | null): string;
  normalizeKind(value?: string): CaptureKind;
  isRepoKind(kind?: string): boolean;
  githubRepoLabel(url?: string): string | null;
  repoLabel(url?: string): string | null;
  detectKind(url?: string): CaptureKind;
  buildDeepLink(resourceId?: string): string;
  normalizeBaseUrl(value?: string): string;
  isVsCodeManagedBaseUrl(baseUrl?: string): boolean;
  normalizeRuntimeMode(
    value?: string,
    options?: { baseUrl?: string; workspaceId?: string; standaloneBaseUrl?: string },
  ): string;
  isStandaloneCandidate(candidate?: Record<string, unknown> | AutoPairCandidate | null): boolean;
  compareSidecarVersion(sidecarVersion?: string, expectedVersion?: string): VersionComparison;
  formatVersionMismatchNotice(comparison?: VersionComparison | null, copy?: CopyDictionary): string;
  evaluateUnpackedAutoReload(input?: Record<string, unknown>): AutoReloadDecision;
  buildProbeCandidates(options?: Record<string, unknown>): string[];
  createClientCaptureId(now?: number, random?: () => number): string;
  createCoachDraftId(now?: number, random?: () => number): string;
  normalizePairCode(value?: string): string;
  isValidPairCode(value?: string): boolean;
  isValidBootstrapToken(value?: string): boolean;
  normalizePairSecret(value?: string): string;
  parseBootstrapPairSeed(raw: unknown, nowMs?: number): BootstrapPairSeed | null;
  supportsDownload(kind?: string): boolean;
  isDownloadTarget(target?: { download?: boolean; kind?: string } | null): boolean;
  normalizeTargetDir(value?: string | null): string;
  targetDirIsValid(value?: string | null): boolean;
  historySavedPath(entry?: { savedPath?: string } | null): string;
  createQueueItem(input?: CaptureTarget): QueueItem;
  enqueueCapture(
    queue: QueueItem[],
    item: QueueItem,
    limit?: number,
  ): { queue: QueueItem[]; added: boolean; dropped: QueueItem[]; rejectedFull: boolean };
  dequeueCapture(queue: QueueItem[], clientCaptureId: string): QueueItem[];
  removeQueueItem(queue: QueueItem[], clientCaptureId: string): QueueItem[];
  clearQueue(): QueueItem[];
  markQueueAttempt(queue: QueueItem[], clientCaptureId: string, error?: string, at?: string): QueueItem[];
  takeNextQueueItem(queue: QueueItem[]): QueueItem | null;
  summarizeQueue(queue: QueueItem[]): { count: number; next: QueueItem | null };
  rotateQueueItem(queue: QueueItem[], clientCaptureId: string): QueueItem[];
  createDraftQueueItem(input?: Record<string, unknown>): DraftQueueItem | null;
  enqueueDraft(
    queue: DraftQueueItem[],
    item: DraftQueueItem | null,
    limit?: number,
  ): { queue: DraftQueueItem[]; added: boolean; rejectedFull: boolean };
  dequeueDraft(queue: DraftQueueItem[], clientDraftId: string): DraftQueueItem[];
  markDraftAttempt(queue: DraftQueueItem[], clientDraftId: string, error?: string, at?: string): DraftQueueItem[];
  takeNextDraft(queue: DraftQueueItem[]): DraftQueueItem | null;
  rotateDraft(queue: DraftQueueItem[], clientDraftId: string): DraftQueueItem[];
  findLocalDuplicate(
    sources: { queue?: Array<{ dedupKey?: string }>; history?: Array<{ dedupKey?: string; status?: string }> } | null,
    dedupKey?: string,
  ): { where: "queue" | "history"; entry: Record<string, unknown> } | null;
  buildCapturePayload(input?: CaptureTarget | QueueItem): Record<string, unknown>;
  buildCoachDraftPayload(input?: Record<string, unknown>): Record<string, unknown> | null;
  normalizeCaptureResponse(body: unknown): {
    resourceId: string;
    deduped: boolean;
    deepLink: string;
    savedPath: string;
  };
  normalizeStatusPayload(body: unknown): SidecarStatus;
  captureLabel(target?: { title?: string | null; url?: string } | null): string;
  kindCopyKey(kind?: string): string;
  statusCopyKey(status?: string): string;
  describeHttpError(status: number, body: unknown, copy?: CopyDictionary): string;
  describeTransportError(error: unknown, copy?: CopyDictionary): string;
  formatTimestamp(value: string | number | Date): string;
  isRetryableStatus(status: number, transportError?: string): boolean;
  extensionVersion(): string;
  browserLocale(): string;
  activeCopy(): CopyDictionary;
  discoverSidecar(options?: Record<string, unknown>): Promise<{
    found: boolean;
    baseUrl: string;
    baseUrls: string[];
    needsAuth: boolean;
    candidates: string[];
  }>;
  pairSidecar(baseUrl: string, code: string): Promise<PairResult>;
  autoPairSidecar(baseUrl: string, options?: Record<string, unknown>): Promise<PairResult>;
  fetchAutoPairCandidate(baseUrl: string, options?: Record<string, unknown>): Promise<AutoPairCandidate | null>;
  rankAutoPairCandidates(candidates: AutoPairCandidate[], options?: { expectedVersion?: string }): AutoPairCandidate[];
  revokePairing(baseUrl: string, credential: string): Promise<{ ok: boolean; message: string }>;
  fetchStatus(baseUrl: string, credential: string): Promise<{
    ok: boolean;
    status?: SidecarStatus | number;
    unauthorized?: boolean;
    retryable?: boolean;
    transportError?: string;
    message?: string;
    httpStatus?: number;
  }>;
  sendCapture(baseUrl: string, credential: string, payload: Record<string, unknown>): Promise<{
    ok: boolean;
    status: number;
    resourceId?: string;
    deduped?: boolean;
    deepLink?: string;
    savedPath?: string;
    unauthorized?: boolean;
    retryable?: boolean;
    transportError?: string;
    message?: string;
  }>;
  sendCoachDraft(baseUrl: string, credential: string, payload: Record<string, unknown>): Promise<{
    ok: boolean;
    status: number;
    accepted?: boolean;
    unauthorized?: boolean;
    message?: string;
  }>;
  loadAuth(): Promise<PairedAuth>;
  saveAuth(
    baseUrl: string,
    credential: string,
    workspaceId?: string,
    workspaceFocusAt?: number,
    bindingSecret?: string,
  ): Promise<PairedAuth>;
  clearAuth(): Promise<void>;
  clearStaleCredential(): Promise<void>;
  loadHistory(): Promise<HistoryEntry[]>;
  recordHistory(entry: HistoryEntry, limit?: number): Promise<HistoryEntry[]>;
  loadQueue(): Promise<QueueItem[]>;
  saveQueue(queue: QueueItem[]): Promise<void>;
  loadDraftQueue(): Promise<DraftQueueItem[]>;
  saveDraftQueue(queue: DraftQueueItem[]): Promise<void>;
  loadWorkspaceName(): Promise<string>;
  saveWorkspaceName(name: string): Promise<string>;
  loadTargetDir(): Promise<string>;
  loadConnection(): Promise<"ok" | "offline" | "unknown">;
  saveConnection(state: string): Promise<string>;
  loadStatusCache(): Promise<SidecarStatus>;
  saveStatusCache(status: SidecarStatus): Promise<void>;
  loadNotice(): Promise<string>;
  saveNotice(message: string): Promise<string>;
  clearNotice(): Promise<string | void>;
  readBootstrapPairSeed(): Promise<BootstrapPairSeed | null>;
  readBrowserHome(): Promise<BrowserHomeDescriptor | null>;
  markBootstrapSeedConsumed(code: string): Promise<void>;
  readOwnBundleMarker(options?: { bypassCache?: boolean }): Promise<BundleMarker>;
  getExtensionInstallType(): Promise<string>;
  loadAutoReloadAttempt(): Promise<AutoReloadAttempt | null>;
  saveAutoReloadAttempt(attempt: AutoReloadAttempt | null): Promise<boolean>;
  clearAutoReloadAttempt(): Promise<void>;
}
