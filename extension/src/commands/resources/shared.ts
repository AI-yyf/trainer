import * as vscode from "vscode";
import type { CommandContext } from "../../core/commandContext";
import type { BootstrapData, CommandExecutionResult, ResourceDetailRecordView } from "../../core/types";
import { mergeMemorySummarySnapshot } from "../../core/workbenchData";
import { trainerSessionBlockReason } from "../../core/runtimeRehydration";
import { getRuntimeWorkspaceId, withWorkspaceQuery } from "../workspaceContext";
import type { ComposerLanguage } from "../../../../shared/src/types";
import { hostCommandCopy, resolveHostCommandLanguage } from "../hostCommandCopy";

export const MAX_RESOURCE_UPLOADS = 100;

export type ResourceSourceMode = 'pdf' | 'files' | 'folder' | 'workspace' | 'url';

export const RESOURCE_FILTER_EXTENSIONS = [
  'pdf',
  'doc',
  'docx',
  'ppt',
  'pptx',
  'xls',
  'xlsx',
  'csv',
  'tsv',
  'epub',
  'eml',
  'zip',
  'png',
  'svg',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'mp3',
  'wav',
  'm4a',
  'mp4',
  'mov',
  'webm',
  'md',
  'markdown',
  'txt',
  'rst',
  'py',
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'json',
  'yaml',
  'yml',
  'toml',
  'ipynb',
  'html',
  'css',
  'scss',
  'less',
  'vue',
  'svelte',
  'astro',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'cc',
  'cpp',
  'h',
  'hpp',
  'cs',
  'php',
  'rb',
  'sh',
  'zsh',
  'bash',
  'ps1',
  'sql',
];

export const SUPPORTED_RESOURCE_EXTENSIONS = new Set(RESOURCE_FILTER_EXTENSIONS.map((extension) => `.${extension}`));

export const RESOURCE_UPLOAD_KINDS = new Set([
  'pdf',
  'epub',
  'docx',
  'pptx',
  'html',
  'image',
  'text',
  'markdown',
  'code',
  'url',
  'video',
] as const);

export type ResourceUploadKind =
  | 'pdf'
  | 'epub'
  | 'docx'
  | 'pptx'
  | 'html'
  | 'image'
  | 'text'
  | 'markdown'
  | 'code'
  | 'url'
  | 'video';

type ResourceDeletionFailureReason = 'request_failed' | 'not_confirmed';

type ResourceRestorationFailureReason = 'request_failed' | 'not_confirmed';

export interface ResourceDeletionRequest {
  resourceIds: string[];
  isBatch: boolean;
}

export interface ResourceDeletionFailure {
  resourceId: string;
  reason: ResourceDeletionFailureReason;
}

export interface ResourceDeletionBatchResult {
  requestedResourceIds: string[];
  deletedResourceIds: string[];
  failedResourceIds: string[];
  failures: ResourceDeletionFailure[];
  summaryRefreshed: boolean;
}

export interface ResourceRestorationFailure {
  resourceId: string;
  reason: ResourceRestorationFailureReason;
}

export interface ResourceRestorationBatchResult {
  requestedResourceIds: string[];
  restoredResourceIds: string[];
  failedResourceIds: string[];
  failures: ResourceRestorationFailure[];
  summaryRefreshed: boolean;
}

export interface ResourceUploadBatchResult {
  uploads: unknown[];
  failedCount: number;
}

interface ResourceIndexBatchResult {
  indexed: unknown[];
  failedCount: number;
}

export type ResourceRecordObserver = (record: unknown) => Promise<void>;

// A webview can post more than one destructive command before its next state sync.
// Keep deletion plus the resulting snapshot reconciliation ordered per extension host.
export const resourceDeletionQueues = new WeakMap<CommandContext, Promise<void>>();

export const resourceSearchRequestOwners = new WeakMap<CommandContext, symbol>();

export const RESOURCE_SEARCH_REQUEST_ID_PATTERN = /^[a-z0-9-]{1,96}$/i;

export interface InlineResourceUpload {
  kind: ResourceUploadKind;
  name: string;
  source: string;
  content?: string;
  contentEncoding?: 'utf-8' | 'base64';
  tags: string[];
  sourceType: 'file' | 'folder' | 'url';
  sourceItems: string[];
}

export function resourceMutationAdmissionBlock(context: CommandContext): CommandExecutionResult | undefined {
  const status = context.getHostState().bootstrap.memory?.workspace?.trainerWorkspace?.status;
  if (!status || status === 'managed') {
    return undefined;
  }

  const blocked = (message: string): CommandExecutionResult => ({
    ok: false,
    curated: true,
    message,
  });
  const language = resourceResponseLanguage(context);
  if (status === 'browse') {
    return blocked(hostCommandCopy(language, 'resourceBrowseOnly'));
  }
  if (status === 'ignored') {
    return blocked(hostCommandCopy(language, 'resourceProjectIgnored'));
  }

  return blocked(
    trainerSessionBlockReason(context) ??
      hostCommandCopy(language, 'resourceChooseAdmissionFallback'),
  );
}

export function resourceResponseLanguage(context: CommandContext, explicit?: unknown): ComposerLanguage {
  return resolveHostCommandLanguage(context, explicit);
}

export function preservedTrashListMessage(context: CommandContext): string {
  return hostCommandCopy(resourceResponseLanguage(context), 'trashCurrentListPreserved');
}

export async function typedResourcePathFallback(
  kind: 'file' | 'folder',
  language: ComposerLanguage,
): Promise<string[] | undefined> {
  // Mirrors the workspace-admission typed-path fallback: when the native
  // dialog never appears, ask for a full path instead of failing silently.
  const typed = await vscode.window.showInputBox({
    title: hostCommandCopy(language, kind === 'file' ? 'resourcePickerTitleFile' : 'resourcePickerTitleFolder'),
    prompt: hostCommandCopy(language, kind === 'file' ? 'resourcePickerPromptFile' : 'resourcePickerPromptFolder'),
    placeHolder: kind === 'file' ? '/Users/<you>/notes/lecture.pdf' : '/Users/<you>/notes',
    ignoreFocusOut: true,
  });
  const trimmed = typed?.trim();
  // A typed path is passed through even when it does not exist yet: the
  // per-file upload then reports the concrete failure instead of silence.
  return trimmed ? [trimmed] : undefined;
}

const WORKSPACE_IMPORT_COPY: Record<
  ComposerLanguage,
  {
    selectFromWorkspace: string;
    noLocalWorkspaceFolder: string;
    pickTitle: string;
    pickPlaceholder: string;
    detailFormat: (detail: string) => string;
  }
> = {
  'zh-CN': {
    selectFromWorkspace: '从当前项目选择',
    noLocalWorkspaceFolder: '当前尚未打开本地项目文件夹。',
    pickTitle: '选择当前项目文件复制到资料库',
    pickPlaceholder: '勾选需要加入 Trainer 资料库的代码或文档（不会改动原项目）',
    detailFormat: (detail) => `（${detail}）`,
  },
  'en-US': {
    selectFromWorkspace: 'Select from workspace',
    noLocalWorkspaceFolder: 'No local workspace folder is currently open.',
    pickTitle: 'Select workspace files to copy into Library',
    pickPlaceholder: 'Check project files to copy into Trainer Library (read-only on project)',
    detailFormat: (detail) => ` (${detail})`,
  },
  'es-ES': {
    selectFromWorkspace: 'Seleccionar del proyecto',
    noLocalWorkspaceFolder: 'No hay ninguna carpeta de proyecto local abierta.',
    pickTitle: 'Seleccionar archivos del proyecto para copiar a la biblioteca',
    pickPlaceholder: 'Marca los archivos a copiar en la biblioteca de Trainer (solo lectura)',
    detailFormat: (detail) => ` (${detail})`,
  },
  'fr-FR': {
    selectFromWorkspace: 'Choisir depuis le projet',
    noLocalWorkspaceFolder: 'Aucun dossier de projet local n’est actuellement ouvert.',
    pickTitle: 'Choisir les fichiers du projet à copier dans la bibliothèque',
    pickPlaceholder: 'Cochez les fichiers à copier dans Trainer (lecture seule sur le projet)',
    detailFormat: (detail) => ` (${detail})`,
  },
  'de-DE': {
    selectFromWorkspace: 'Aus aktuellem Projekt wählen',
    noLocalWorkspaceFolder: 'Derzeit ist kein lokaler Projektordner geöffnet.',
    pickTitle: 'Projektdateien zum Kopieren in die Bibliothek auswählen',
    pickPlaceholder: 'Dateien für die Trainer-Bibliothek auswählen (Projekt bleibt schreibgeschützt)',
    detailFormat: (detail) => ` (${detail})`,
  },
  'ja-JP': {
    selectFromWorkspace: '現在のプロジェクトから選択',
    noLocalWorkspaceFolder: '現在開いているローカルプロジェクトフォルダがありません。',
    pickTitle: 'ライブラリにコピーするプロジェクトファイルを選択',
    pickPlaceholder: 'Trainer ライブラリへコピーするファイルを選択（元のプロジェクトは変更されません）',
    detailFormat: (detail) => `（${detail}）`,
  },
  'ko-KR': {
    selectFromWorkspace: '현재 프로젝트에서 선택',
    noLocalWorkspaceFolder: '현재 열려 있는 로컬 프로젝트 폴더가 없습니다.',
    pickTitle: '자료실로 복사할 프로젝트 파일 선택',
    pickPlaceholder: 'Trainer 자료실에 복사할 파일을 선택하세요 (원본 프로젝트는 수정되지 않음)',
    detailFormat: (detail) => ` (${detail})`,
  },
  'pt-BR': {
    selectFromWorkspace: 'Selecionar do projeto',
    noLocalWorkspaceFolder: 'Nenhuma pasta de projeto local está aberta no momento.',
    pickTitle: 'Selecionar arquivos do projeto para copiar à biblioteca',
    pickPlaceholder: 'Marque os arquivos para copiar à biblioteca do Trainer (somente leitura)',
    detailFormat: (detail) => ` (${detail})`,
  },
};

export function workspaceImportCopy(language?: ComposerLanguage) {
  return WORKSPACE_IMPORT_COPY[language ?? 'en-US'] ?? WORKSPACE_IMPORT_COPY['en-US'];
}

export function normalizeRequestedTargetFolder(payload: unknown): string | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const record = payload as { targetFolder?: unknown; collectionPath?: unknown };
  const raw =
    typeof record.targetFolder === 'string'
      ? record.targetFolder
      : typeof record.collectionPath === 'string'
        ? record.collectionPath
        : '';
  const segments = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== '.' && segment !== '..');
  return segments.length > 0 ? segments.slice(0, 3).join('/') : undefined;
}

/** A web capture fetches, cleans and indexes a remote page: give it room. */
export const RESOURCE_CAPTURE_TIMEOUT_MS = 120_000;

/** First-time parse + chunk + embed can exceed the generic 15s request budget
 *  (measured on Windows hosted runners: the server finished at ~15s but the
 *  client had already counted the index as failed). Keep a bounded but real
 *  long-operation budget; a genuinely hung sidecar still aborts. */
export const RESOURCE_INDEX_TIMEOUT_MS = 120_000;

type LibraryCopyKey =
  | 'captureStartedBody'
  | 'captureInvalidUrl'
  | 'captureFetchFailed'
  | 'captureNotConfirmed'
  | 'organizeBlocked'
  | 'organizeNotFound'
  | 'organizeInvalid'
  | 'exportNotFound'
  | 'exportNoSnapshot'
  | 'exportSaveCancelled'
  | 'exportSaveFailed'
  | 'exportSucceeded'
  | 'serviceUnavailable'
  | 'migrationFailed'
  | 'migrationConfirmationRequired'
  | 'openMissingSource'
  | 'openMissingFile'
  | 'openCaptureRequired';

/**
 * Curated, path-free library copy in the workspace response language.
 */
export function libraryCopy(key: LibraryCopyKey, language?: ComposerLanguage, detail?: string): string {
  const lang = language ?? 'en-US';
  const formatDetail = detail ? workspaceImportCopy(lang).detailFormat(detail) : '';
  switch (key) {
    case 'captureStartedBody':
      return hostCommandCopy(lang, 'libCaptureStarted');
    case 'captureInvalidUrl':
      return hostCommandCopy(lang, 'libCaptureInvalidUrl');
    case 'captureFetchFailed':
      return hostCommandCopy(lang, 'libCaptureFetchFailed', { detail: formatDetail });
    case 'captureNotConfirmed':
      return hostCommandCopy(lang, 'libCaptureNotConfirmed');
    case 'organizeBlocked':
      return hostCommandCopy(lang, 'libOrganizeBlocked');
    case 'organizeNotFound':
      return hostCommandCopy(lang, 'libOrganizeNotFound');
    case 'organizeInvalid':
      return hostCommandCopy(lang, 'libOrganizeInvalid');
    case 'exportNotFound':
      return hostCommandCopy(lang, 'libOrganizeNotFound');
    case 'exportNoSnapshot':
      return hostCommandCopy(lang, 'libExportNoSnapshot');
    case 'exportSaveCancelled':
      return hostCommandCopy(lang, 'libExportCancelled');
    case 'exportSaveFailed':
      return hostCommandCopy(lang, 'libExportFailed', { detail: formatDetail });
    case 'exportSucceeded':
      return hostCommandCopy(lang, 'libExportSucceeded', { name: detail ?? '' });
    case 'serviceUnavailable':
      return hostCommandCopy(lang, 'libServiceUnavailable');
    case 'migrationFailed':
      return hostCommandCopy(lang, 'libMigrationFailed', { detail: formatDetail });
    case 'migrationConfirmationRequired':
      return hostCommandCopy(lang, 'libMigrationConfirmationRequired');
    case 'openMissingSource':
      return hostCommandCopy(lang, 'libOpenMissingSource');
    case 'openMissingFile':
      return hostCommandCopy(lang, 'libOpenMissingFile');
    case 'openCaptureRequired':
      return hostCommandCopy(lang, 'libOpenCaptureRequired');
  }
}

export function libraryFailure(
  key: LibraryCopyKey,
  language?: ComposerLanguage,
  detail?: string,
): CommandExecutionResult {
  return {
    ok: false,
    curated: true,
    message: libraryCopy(key, language, detail),
  };
}

export async function refreshResourceLearningState(context: CommandContext, port: number): Promise<void> {
  const workspaceId = getRuntimeWorkspaceId(context);
  const summary = await context.sidecarClient.getJson<unknown>(
    port,
    withWorkspaceQuery('/v1/learning/memory?view=summary', context, workspaceId),
  );
  if (workspaceId === getRuntimeWorkspaceId(context)) {
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(context.getHostState().bootstrap, summary, workspaceId),
    );
  }
}

export function errorSidecarDetail(error: unknown): string | undefined {
  const metadata = (error as { metadata?: { detail?: unknown; code?: unknown } }).metadata;
  const detail = typeof metadata?.detail === 'string' ? metadata.detail.trim() : '';
  const code = typeof metadata?.code === 'string' ? metadata.code.trim() : '';
  if (detail) {
    return detail;
  }
  if (code) {
    return code;
  }
  const message = error instanceof Error ? error.message : String(error);
  // Keep the surfaced detail short and path-free: a fetch/timeout class, not a raw stack.
  return /timed out/i.test(message)
    ? 'timed out'
    : /fetch|network|ECONN|ENOTFOUND|getaddrinfo/i.test(message)
      ? 'fetch_failed'
      : undefined;
}

export async function indexUploadedResources(
  context: CommandContext,
  port: number,
  workspaceId: string,
  uploads: unknown[],
  onIndexed?: ResourceRecordObserver,
): Promise<ResourceIndexBatchResult> {
  const indexed: unknown[] = [];
  let failedCount = 0;
  for (const upload of uploads) {
    const resourceId =
      upload && typeof upload === 'object' && 'id' in upload
        ? (upload as { id?: unknown }).id
        : undefined;
    if (typeof resourceId !== 'string' || !resourceId) {
      failedCount += 1;
      continue;
    }
    let response: unknown;
    try {
      response = await context.sidecarClient.postJson<unknown>(port, '/v1/library/resources/action', {
        op: 'index', session_id: context.getSessionId(),
        workspace_id: workspaceId,
        resource_id: resourceId,
        enable_network: isUrlResourceUpload(upload),
      }, { timeoutMs: RESOURCE_INDEX_TIMEOUT_MS });
    } catch {
      failedCount += 1;
      continue;
    }
    indexed.push(response);
    await onIndexed?.(response);
  }
  return { indexed, failedCount };
}

function isUrlResourceUpload(upload: unknown): boolean {
  return (
    upload !== null &&
    typeof upload === 'object' &&
    'kind' in upload &&
    (upload as { kind?: unknown }).kind === 'url'
  );
}

export function buildResourceIndexMessage(input: {
  indexedCount: number;
  failedCount: number;
  summaryRefreshed: boolean;
  language?: ComposerLanguage;
}): string {
  const { indexedCount, failedCount, summaryRefreshed, language } = input;
  const lang = language ?? 'en-US';
  if (indexedCount === 0 && failedCount === 0) {
    return hostCommandCopy(lang, 'indexAllUpToDate');
  }

  const indexedSummary = hostCommandCopy(lang, 'indexDoneCount', {
    count: indexedCount,
    resources: formatResourceCount(indexedCount),
  });
  const failedSummary =
    failedCount > 0
      ? ` ${hostCommandCopy(lang, 'indexFailedTail', {
          count: failedCount,
          resources: formatResourceCount(failedCount),
        })}`
      : '';
  const summaryRefreshNotice = summaryRefreshed
    ? ''
    : ` ${hostCommandCopy(lang, 'indexSummaryNotRefreshed')}`;
  return `${indexedSummary}${failedSummary}${summaryRefreshNotice}`.trim();
}

export function formatFileCount(count: number): string {
  return `${count} file${count === 1 ? '' : 's'}`;
}

export function normalizeResourceDetailRecord(value: unknown): ResourceDetailRecordView | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  const id = asString(record.id) ?? asString(record.resource_id) ?? asString(record.resourceId);
  const title =
    asString(record.title) ??
    asString(record.name) ??
    asString(record.resource_title) ??
    asString(record.resourceTitle);
  if (!id || !title) {
    return undefined;
  }

  return {
    id,
    title,
    kind: normalizeResourceKind(
      asString(record.kind) ?? asString(record.preview_kind) ?? asString(record.previewKind),
    ),
    status: normalizeResourceStatus(
      asString(record.status) ??
        asString(record.parse_status) ??
        asString(record.parseStatus) ??
        asString(record.index_status) ??
        asString(record.indexStatus),
    ),
    summary:
      asString(record.summary) ??
      asString(record.match_summary) ??
      asString(record.matchSummary) ??
      '',
    source: asString(record.source) ?? asString(record.path),
    collectionPath: asString(record.collection_path) ?? asString(record.collectionPath),
    collectionRoot: asString(record.collection_root) ?? asString(record.collectionRoot),
    canonicalSource: asString(record.canonical_source) ?? asString(record.canonicalSource),
    sourceType: asString(record.source_type) ?? asString(record.sourceType),
    fileType: asString(record.file_type) ?? asString(record.fileType),
    projectScope: asString(record.project_scope) ?? asString(record.projectScope),
    trustState: asString(record.trust_state) ?? asString(record.trustState),
    trustScore: asNumber(record.trust_score) ?? asNumber(record.trustScore),
    freshness: normalizeFreshness(asString(record.freshness)),
    indexState: asString(record.index_state) ?? asString(record.indexState),
    citationId: asString(record.citation_id) ?? asString(record.citationId),
    versionId: asString(record.version_id) ?? asString(record.versionId),
    contentHash: asString(record.content_hash) ?? asString(record.contentHash),
    previewTier:
      normalizePreviewTier(asString(record.preview_tier) ?? asString(record.previewTier)) ?? undefined,
    previewKind: asString(record.preview_kind) ?? asString(record.previewKind),
    rankScore: asNumber(record.rank_score) ?? asNumber(record.rankScore),
    rankReasons: asStringArray(record.rank_reasons ?? record.rankReasons),
    matchSummary: asString(record.match_summary) ?? asString(record.matchSummary),
    canInjectTrainingCard:
      asBoolean(record.can_inject_training_card) ?? asBoolean(record.canInjectTrainingCard),
    qualityFlags: asStringArray(record.quality_flags ?? record.qualityFlags),
    sandboxPath: asString(record.sandbox_path) ?? asString(record.sandboxPath),
    sandboxOrigin: asString(record.sandbox_origin) ?? asString(record.sandboxOrigin),
    sandboxSyncedAt: asString(record.sandbox_synced_at) ?? asString(record.sandboxSyncedAt),
    sandboxDirty: asBoolean(record.sandbox_dirty) ?? asBoolean(record.sandboxDirty),
    extractedArtifactPath:
      asString(record.extracted_artifact_path) ?? asString(record.extractedArtifactPath),
    canonicalMarkdownPath:
      asString(record.canonical_markdown_path) ?? asString(record.canonicalMarkdownPath),
    canonicalOriginalPath:
      asString(record.canonical_original_path) ?? asString(record.canonicalOriginalPath),
    parser: asString(record.parser),
    parserVersion: asString(record.parser_version) ?? asString(record.parserVersion),
    pageCount: asNumber(record.page_count) ?? asNumber(record.pageCount),
    slideCount: asNumber(record.slide_count) ?? asNumber(record.slideCount),
    location: asRecord(record.location),
    updatedAt: asString(record.updated_at) ?? asString(record.updatedAt),
    sourceItems: asStringArray(record.source_items ?? record.sourceItems),
    tags: asStringArray(record.tags),
    warnings: asStringArray(record.warnings),
  };
}

export function normalizeSandboxPreview(value: unknown): Record<string, unknown> & { path: string } {
  const record = asRecord(value) ?? {};
  const structuredData = asRecord(record.structured_data) ?? asRecord(record.structuredData);
  const metadata = asRecord(record.metadata);
  const pathValue = asString(record.path) ?? '';
  const previewTier = asString(record.preview_tier) ?? asString(record.previewTier);
  const previewKind = asString(record.preview_kind) ?? asString(record.previewKind);
  const renderedFrom = asString(record.rendered_from) ?? asString(record.renderedFrom);
  const assetUri = asString(record.asset_uri) ?? asString(record.assetUri);

  return {
    path: pathValue,
    relativePath: asString(record.relative_path) ?? asString(record.relativePath),
    relative_path: asString(record.relative_path) ?? asString(record.relativePath),
    title: asString(record.title),
    fileKind: asString(record.file_kind) ?? asString(record.fileKind),
    file_kind: asString(record.file_kind) ?? asString(record.fileKind),
    previewTier,
    preview_tier: previewTier,
    previewKind,
    preview_kind: previewKind,
    languageHint: asString(record.language_hint) ?? asString(record.languageHint),
    language_hint: asString(record.language_hint) ?? asString(record.languageHint),
    renderedFrom,
    rendered_from: renderedFrom,
    content: asString(record.content),
    excerpt: asString(record.excerpt),
    html: asString(record.html),
    isBinary: asBoolean(record.is_binary) ?? asBoolean(record.isBinary),
    is_binary: asBoolean(record.is_binary) ?? asBoolean(record.isBinary),
    isEditable: asBoolean(record.is_editable) ?? asBoolean(record.isEditable),
    is_editable: asBoolean(record.is_editable) ?? asBoolean(record.isEditable),
    canNativeOpen: asBoolean(record.can_native_open) ?? asBoolean(record.canNativeOpen),
    can_native_open: asBoolean(record.can_native_open) ?? asBoolean(record.canNativeOpen),
    structuredData,
    structured_data: structuredData,
    metadata,
    assetUri,
    asset_uri: assetUri,
  };
}

export function normalizeSandboxState(value: unknown): Record<string, unknown> {
  const record = asRecord(value) ?? {};
  const selectedPath = asString(record.selectedPath) ?? asString(record.selected_path) ?? undefined;
  const preview = extractSandboxStatePreview(value);
  return {
    ...record,
    rootPath: asString(record.rootPath) ?? asString(record.root_path),
    sandboxRootPath:
      asString(record.sandboxRootPath) ?? asString(record.sandbox_root_path) ?? undefined,
    workspaceRootPath:
      asString(record.workspaceRootPath) ?? asString(record.workspace_root_path) ?? undefined,
    activeWorkspaceRoot:
      asString(record.activeWorkspaceRoot) ?? asString(record.active_workspace_root) ?? undefined,
    trashRootPath: asString(record.trashRootPath) ?? asString(record.trash_root_path) ?? undefined,
    managedRoots:
      asStringArray(record.managedRoots ?? record.managed_roots) ?? undefined,
    selectedPath,
    selected_path: selectedPath,
    preview,
    authority: asRecord(record.authority) ?? undefined,
    capabilitySummary:
      asRecord(record.capabilitySummary) ?? asRecord(record.capability_summary) ?? undefined,
  };
}

export function extractSandboxStatePreview(
  value: unknown,
): BootstrapData['memory']['sandboxPreview'] {
  const previewRecord = asRecord(asRecord(value)?.preview);
  return previewRecord ? normalizeSandboxPreview(previewRecord) : undefined;
}

export function normalizeDeletedResources(
  value: unknown,
  expectedWorkspaceId: string,
): NonNullable<BootstrapData['deletedResources']> {
  const record = asRecord(value);
  if (!record || Array.isArray(value)) {
    throw new Error('Resource Trash response must be an object.');
  }
  const workspaceId = asString(record.workspace_id) ?? asString(record.workspaceId);
  if (!workspaceId || workspaceId !== expectedWorkspaceId) {
    throw new Error('Resource Trash response workspace did not match the active workspace.');
  }
  const items = Array.isArray(record.items) ? record.items : undefined;
  if (!items) {
    throw new Error('Resource Trash response did not include items.');
  }

  const seenIds = new Set<string>();
  const deletedResources: NonNullable<BootstrapData['deletedResources']> = [];
  for (const item of items) {
    const deletedResource = normalizeDeletedResource(item);
    if (!deletedResource) {
      throw new Error('Resource Trash response included an invalid item.');
    }
    if (seenIds.has(deletedResource.resourceId)) {
      throw new Error('Resource Trash response included duplicate resource IDs.');
    }
    seenIds.add(deletedResource.resourceId);
    deletedResources.push(deletedResource);
  }
  return deletedResources;
}

function normalizeDeletedResource(
  value: unknown,
): NonNullable<BootstrapData['deletedResources']>[number] | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  const resourceId = (
    asString(record.resource_id) ??
    asString(record.resourceId)
  )?.trim();
  const title = (
    asString(record.title) ??
    asString(record.resource_title) ??
    asString(record.resourceTitle) ??
    asString(record.name)
  )?.trim();
  if (!resourceId || !title) {
    return undefined;
  }

  return {
    resourceId,
    title,
    deletedAt: asString(record.deleted_at) ?? asString(record.deletedAt),
    collectionPath: asString(record.collection_path) ?? asString(record.collectionPath),
    recoverable: asBoolean(record.recoverable) ?? false,
  };
}

export function formatResourceCount(count: number): string {
  return `${count} resource${count === 1 ? '' : 's'}`;
}

export function normalizeStringRecord(value: unknown): Record<string, string> {
  const record = asRecord(value);
  if (!record) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(record)
      .map(([key, item]) => [key, asString(item)])
      .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

export function normalizeWorkbenchAssetUri(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value;
  }
  if (value && typeof value === 'object' && 'toString' in value) {
    const rendered = value.toString();
    return typeof rendered === 'string' && rendered.trim().length > 0 ? rendered : undefined;
  }
  return undefined;
}

function normalizeResourceKind(value: string | undefined): ResourceDetailRecordView['kind'] {
  if (
    value === 'pdf' ||
    value === 'epub' ||
    value === 'docx' ||
    value === 'pptx' ||
    value === 'html' ||
    value === 'image' ||
    value === 'markdown' ||
    value === 'text' ||
    value === 'code' ||
    value === 'url' ||
    value === 'video'
  ) {
    return value;
  }
  if (value === 'document') {
    return 'pdf';
  }
  return 'text';
}

function normalizeResourceStatus(value: string | undefined): ResourceDetailRecordView['status'] {
  if (value === 'ready' || value === 'indexed' || value === 'parsed') {
    return 'ready';
  }
  if (value === 'indexing' || value === 'queued' || value === 'pending') {
    return 'indexing';
  }
  if (value === 'attention' || value === 'failed' || value === 'warning') {
    return 'attention';
  }
  return 'ready';
}

function normalizePreviewTier(
  value: string | undefined,
): ResourceDetailRecordView['previewTier'] | undefined {
  return value === 'rich' || value === 'converted' || value === 'metadata' ? value : undefined;
}

function normalizeFreshness(
  value: string | undefined,
): ResourceDetailRecordView['freshness'] | undefined {
  return value === 'fresh' || value === 'stale' || value === 'unknown' ? value : undefined;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const items = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  return items.length > 0 ? items : undefined;
}
