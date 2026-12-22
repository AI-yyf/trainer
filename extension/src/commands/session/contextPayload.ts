import * as path from "node:path";
import * as vscode from "vscode";
import type { CommandContext } from "../../core/commandContext";
import { estimateDocumentCharLength, looksLikeBinaryText, MAX_CONTEXT_FILE_CHARS, MAX_CONTEXT_SELECTION_CHARS, MAX_IMPORT_HEAD_CHARS, readBoundedDocumentHead, readBoundedSelectionText } from "../../core/documentContextSafety";
import { resolveUsableTextEditor } from "../../core/editorContextHelpers";
import type { CoachSettingsPayload, LatestTokenUsage, MessageAttachmentPayload, ProviderConfig, SessionMessagePayload, StreamMessagePayload, TurnMemoryUpdate } from "../../core/types";
import { normalizeRecoveredPlanResumeTurn } from "../../../../shared/src/planOrientationGovernance";
import { normalizeResourceSearchMode } from "../../../../shared/src/resourceSearch";
import { shouldAttachCurrentFile } from "../../../../shared/src/sendIntelligence";
import { isComposerLanguage } from "../../../../shared/src/types";
import { normalizeTrainerCustomSkills } from "../../../../shared/src/skillCatalog";
import { hostLanguageFeatures } from "../../host/languageFeatures";
import { asNonEmptyString, asRecord as asTrainingRecord } from "../trainingRestoreGovernance";

type ResourceComposerIntentPayload = {
  mode: 'locate' | 'analyze' | 'download' | 'organize' | 'cards';
  resourceIds?: string[];
};

type ResourceComposerSessionMessagePayload = SessionMessagePayload & {
  resourceComposerIntent?: ResourceComposerIntentPayload;
};

type ResourceComposerStreamMessagePayload = StreamMessagePayload & {
  resourceComposerIntent?: ResourceComposerIntentPayload;
};

export type ProviderSendConfig = Pick<
  ProviderConfig,
  'name' | 'baseUrl' | 'model' | 'credentialMode' | 'allowedModels' | 'deniedModels'
>;

export type ProviderFailureMeta = {
  category?: string;
  statusCode?: number;
  retryable?: boolean;
  detail: string;
};

export type StreamAgentCompletionMeta = {
  agentic: boolean;
  summary?: string;
  nextStep?: string;
  stopReason?: string;
  toolCount?: number;
  nextStepRequiresConfirmation?: boolean;
  latestTokenUsage?: LatestTokenUsage;
  memoryUpdates?: TurnMemoryUpdate[];
  reasoningDurationMs?: number;
  truncated?: boolean;
};

export type CoachCheckpointScope = {
  workspaceId: string;
  sessionId: string;
};

export type LatestCoachCheckpoint = {
  checkpointId: string;
  sessionId: string;
  createdAt?: string;
  nextStep?: string;
};

type ResumeProjectLanePayload = {
  workspaceId: string;
  workspacePath?: string;
  workspaceLabel?: string;
  resumeSessionId?: string;
  sessionId?: string;
  targetView?: string;
  activeView?: string;
  targetTrainingSubmode?: string;
  trainingSubmode?: string;
  trainingRestoreTarget?: string;
  resourceSurface?: string;
  resourceId?: string;
  sandboxPath?: string;
  resourceDetailId?: string;
  previewPath?: string;
  resumeReason?: string;
  focusArea?: string;
  currentStageTitle?: string;
  latestSummary?: string;
};

export interface SidecarFailureShape {
  statusCode: number;
  metadata: Record<string, unknown>;
  message: string;
}

export type FriendlyStreamFailureCategory =
  | 'invalid_key_or_permission'
  | 'model_unsupported'
  | 'rate_limit'
  | 'timeout'
  | 'network'
  | 'unknown';

export function normalizeResumeProjectLanePayload(payload: unknown): ResumeProjectLanePayload | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }

  const record = payload as Record<string, unknown>;
  const workspaceId = typeof record.workspaceId === 'string' ? record.workspaceId : undefined;
  if (!workspaceId) {
    return undefined;
  }

  return {
    workspaceId,
    workspacePath: typeof record.workspacePath === 'string' ? record.workspacePath : undefined,
    workspaceLabel: typeof record.workspaceLabel === 'string' ? record.workspaceLabel : undefined,
    resumeSessionId:
      typeof record.resumeSessionId === 'string' ? record.resumeSessionId : undefined,
    sessionId: typeof record.sessionId === 'string' ? record.sessionId : undefined,
    targetView: typeof record.targetView === 'string' ? record.targetView : undefined,
    activeView: typeof record.activeView === 'string' ? record.activeView : undefined,
    targetTrainingSubmode:
      typeof record.targetTrainingSubmode === 'string'
        ? record.targetTrainingSubmode
        : undefined,
    trainingSubmode:
      typeof record.trainingSubmode === 'string' ? record.trainingSubmode : undefined,
    trainingRestoreTarget:
      typeof record.trainingRestoreTarget === 'string' ? record.trainingRestoreTarget : undefined,
    resourceSurface:
      typeof record.resourceSurface === 'string' ? record.resourceSurface : undefined,
    resourceId: typeof record.resourceId === 'string' ? record.resourceId : undefined,
    sandboxPath: typeof record.sandboxPath === 'string' ? record.sandboxPath : undefined,
    resourceDetailId:
      typeof record.resourceDetailId === 'string' ? record.resourceDetailId : undefined,
    previewPath: typeof record.previewPath === 'string' ? record.previewPath : undefined,
    resumeReason: typeof record.resumeReason === 'string' ? record.resumeReason : undefined,
    focusArea: typeof record.focusArea === 'string' ? record.focusArea : undefined,
    currentStageTitle:
      typeof record.currentStageTitle === 'string' ? record.currentStageTitle : undefined,
    latestSummary:
      typeof record.latestSummary === 'string' ? record.latestSummary : undefined,
  };
}

export function extractTextPayload(payload: unknown): string | undefined {
  if (typeof payload === 'string') {
    return payload;
  }
  return extractSessionPayload(payload)?.text;
}

export function extractSessionPayload(payload: unknown): ResourceComposerSessionMessagePayload | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }

  const text = 'text' in payload ? (payload as { text?: unknown }).text : undefined;
  if (typeof text !== 'string') {
    return undefined;
  }

  const asRecord = payload as Record<string, unknown>;
  const rawTeachingStyle = asRecord.teachingStyle;
  const normalizedTeachingStyle =
    rawTeachingStyle === 'auto' ||
    rawTeachingStyle === 'guided' ||
    rawTeachingStyle === 'concept-first' ||
    rawTeachingStyle === 'hands-on' ||
    rawTeachingStyle === 'challenging'
      ? rawTeachingStyle
      : undefined;
  const extractedGoals = extractGoals(asRecord.goals);
  const coachDefaultsRecord =
    asRecord.coachDefaults && typeof asRecord.coachDefaults === 'object'
      ? (asRecord.coachDefaults as Record<string, unknown>)
      : undefined;
  const workspaceMemoryRecord =
    coachDefaultsRecord?.workspaceMemoryToggles &&
    typeof coachDefaultsRecord.workspaceMemoryToggles === 'object'
      ? (coachDefaultsRecord.workspaceMemoryToggles as Record<string, unknown>)
      : undefined;
  return {
    text,
    intent:
      asRecord.intent === 'coach' ||
      asRecord.intent === 'next_task' ||
      asRecord.intent === 'review' ||
      asRecord.intent === 'plan' ||
      asRecord.intent === 'task'
        ? (asRecord.intent as SessionMessagePayload['intent'])
        : undefined,
    intentSource:
      asRecord.intentSource === 'explicit' ||
      asRecord.intentSource === 'inferred' ||
      asRecord.intentSource === 'none'
        ? (asRecord.intentSource as SessionMessagePayload['intentSource'])
        : undefined,
    goals: extractedGoals,
    formalPlanMutation:
      asRecord.formalPlanMutation === true ? true : undefined,
    activeView:
      asRecord.activeView === 'coach' ||
      asRecord.activeView === 'plan' ||
      asRecord.activeView === 'resources' ||
      asRecord.activeView === 'training' ||
      asRecord.activeView === 'settings'
        ? (asRecord.activeView as SessionMessagePayload['activeView'])
        : undefined,
    resourceIds:
      Array.isArray(asRecord.resourceIds)
        ? asRecord.resourceIds.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        : undefined,
    resourceComposerIntent: extractResourceComposerIntent(asRecord.resourceComposerIntent),
    includeCurrentFile:
      typeof asRecord.includeCurrentFile === 'boolean' ? asRecord.includeCurrentFile : undefined,
    includeSelection:
      typeof asRecord.includeSelection === 'boolean' ? asRecord.includeSelection : undefined,
    includeDiagnostics:
      typeof asRecord.includeDiagnostics === 'boolean' ? asRecord.includeDiagnostics : undefined,
    includeRelatedFiles:
      typeof asRecord.includeRelatedFiles === 'boolean' ? asRecord.includeRelatedFiles : undefined,
    contextDetail:
      asRecord.contextDetail === 'focused' ||
      asRecord.contextDetail === 'balanced' ||
      asRecord.contextDetail === 'full'
        ? asRecord.contextDetail
        : undefined,
    responseLanguage:
      isComposerLanguage(asRecord.responseLanguage) ? asRecord.responseLanguage : undefined,
    answerMode:
      asRecord.answerMode === 'auto' ||
      asRecord.answerMode === 'coach-first' ||
      asRecord.answerMode === 'balanced' ||
      asRecord.answerMode === 'direct'
        ? asRecord.answerMode
        : undefined,
    closedBookAssessment:
      typeof asRecord.closedBookAssessment === 'boolean'
        ? asRecord.closedBookAssessment
        : undefined,
    assessmentRevealedAnswer:
      typeof asRecord.assessmentRevealedAnswer === 'boolean'
        ? asRecord.assessmentRevealedAnswer
        : undefined,
    goalMode: asRecord.goalMode === true ? true : undefined,
    goalText:
      typeof asRecord.goalText === 'string' && asRecord.goalText.trim()
        ? asRecord.goalText.trim()
        : undefined,
    teachingStyle: normalizedTeachingStyle,
    coachDefaults: coachDefaultsRecord
      ? {
          memoryScope:
            coachDefaultsRecord.memoryScope === 'project' ||
            coachDefaultsRecord.memoryScope === 'personal' ||
            coachDefaultsRecord.memoryScope === 'session'
              ? coachDefaultsRecord.memoryScope
              : undefined,
          workingSetMode:
            coachDefaultsRecord.workingSetMode === 'focused' ||
            coachDefaultsRecord.workingSetMode === 'balanced' ||
            coachDefaultsRecord.workingSetMode === 'broad'
              ? coachDefaultsRecord.workingSetMode
              : undefined,
          reviewCadence:
            coachDefaultsRecord.reviewCadence === 'light' ||
            coachDefaultsRecord.reviewCadence === 'steady' ||
            coachDefaultsRecord.reviewCadence === 'active'
              ? coachDefaultsRecord.reviewCadence
              : undefined,
          reviewReminderMode:
            coachDefaultsRecord.reviewReminderMode === 'due' ||
            coachDefaultsRecord.reviewReminderMode === 'ahead' ||
            coachDefaultsRecord.reviewReminderMode === 'digest'
              ? coachDefaultsRecord.reviewReminderMode
              : undefined,
          workspaceMemoryToggles: workspaceMemoryRecord
            ? {
                decisions:
                  typeof workspaceMemoryRecord.decisions === 'boolean'
                    ? workspaceMemoryRecord.decisions
                    : undefined,
                patterns:
                  typeof workspaceMemoryRecord.patterns === 'boolean'
                    ? workspaceMemoryRecord.patterns
                    : undefined,
                resources:
                  typeof workspaceMemoryRecord.resources === 'boolean'
                    ? workspaceMemoryRecord.resources
                    : undefined,
              }
            : undefined,
          customSkills: Array.isArray(coachDefaultsRecord.customSkills)
            ? normalizeTrainerCustomSkills(coachDefaultsRecord.customSkills)
            : undefined,
        }
      : undefined,
    attachments: extractAttachmentsPayload(asRecord.attachments),
    useAgentLoop:
      typeof asRecord.useAgentLoop === 'boolean' ? asRecord.useAgentLoop : undefined,
    requestId:
      typeof asRecord.requestId === 'string' && asRecord.requestId.trim()
        ? asRecord.requestId.trim()
        : undefined,
    planRuntimeRecovery: normalizeRecoveredPlanResumeTurn(asRecord.planRuntimeRecovery),
  };
}

function extractResourceComposerIntent(value: unknown): ResourceComposerIntentPayload | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const mode =
    record.mode === 'locate' ||
    record.mode === 'analyze' ||
    record.mode === 'download' ||
    record.mode === 'organize' ||
    record.mode === 'cards'
      ? record.mode
      : undefined;
  if (!mode) {
    return undefined;
  }
  const resourceIds = Array.isArray(record.resourceIds)
    ? record.resourceIds
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => isOpaqueResourceId(item))
        .filter((item, index, values) => values.indexOf(item) === index)
        .slice(0, 12)
    : undefined;
  return {
    mode,
    resourceIds: resourceIds && resourceIds.length > 0 ? resourceIds : undefined,
  };
}

function isOpaqueResourceId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 160 &&
    !value.includes('\0') &&
    !value.includes('/') &&
    !value.includes('\\') &&
    !value.includes('..')
  );
}

export function resourceComposerIntentWire(
  intent: ResourceComposerIntentPayload | undefined,
): { mode: ResourceComposerIntentPayload['mode']; resource_ids: string[] } | undefined {
  if (!intent) {
    return undefined;
  }
  return {
    mode: intent.mode,
    resource_ids: intent.resourceIds ?? [],
  };
}

const IMAGE_MIME_ALIASES: Record<string, string> = { 'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'image/x-png': 'image/png', 'image/x-webp': 'image/webp' };
const DATA_URL_B64_RE = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i;

function normalizeImageMimeAndBase64(rawMime: string | undefined, rawBase64: string | undefined): { mimeType: string; dataBase64?: string } {
  let mime = (rawMime ?? '').trim().toLowerCase().split(';')[0]?.trim() || 'image/png';
  let dataBase64 = typeof rawBase64 === 'string' ? rawBase64.trim() : undefined;
  const match = dataBase64 ? DATA_URL_B64_RE.exec(dataBase64) : null;
  if (match) { mime = match[1].toLowerCase(); dataBase64 = match[2].replace(/\s+/g, ''); }
  else if (dataBase64) { dataBase64 = dataBase64.replace(/\s+/g, ''); }
  return { mimeType: IMAGE_MIME_ALIASES[mime] ?? mime, dataBase64: dataBase64 || undefined };
}

function extractAttachmentsPayload(value: unknown): MessageAttachmentPayload[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const normalized: MessageAttachmentPayload[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === 'string' ? r.id : undefined;
    if (!id) continue;
    const kind = r.kind === 'file' ? 'file' : 'image';
    const rawMime = typeof r.mimeType === 'string' ? r.mimeType : typeof r.mime_type === 'string' ? r.mime_type : undefined;
    const rawB64 = typeof r.dataBase64 === 'string' ? r.dataBase64 : typeof r.data_base64 === 'string' ? r.data_base64 : undefined;
    const { mimeType, dataBase64 } = kind === 'image' ? normalizeImageMimeAndBase64(rawMime, rawB64) : { mimeType: rawMime ?? 'application/octet-stream', dataBase64: rawB64 };
    normalized.push({
      id, kind, mimeType, dataBase64,
      sourcePath: typeof r.sourcePath === 'string' ? r.sourcePath : typeof r.source_path === 'string' ? r.source_path : undefined,
      name: typeof r.name === 'string' ? r.name : undefined, caption: typeof r.caption === 'string' ? r.caption : undefined,
      byteSize: typeof r.byteSize === 'number' ? r.byteSize : typeof r.byte_size === 'number' ? r.byte_size : undefined,
    });
  }
  return normalized.length > 0 ? normalized : undefined;
}

export function normalizeAttachments(attachments: MessageAttachmentPayload[] | undefined): Array<Record<string, unknown>> | undefined {
  if (!attachments || attachments.length === 0) return undefined;
  return attachments.map((a) => {
    const clean = a.kind === 'image' ? normalizeImageMimeAndBase64(a.mimeType, a.dataBase64) : { mimeType: a.mimeType, dataBase64: a.dataBase64 };
    return { id: a.id, kind: a.kind, mimeType: clean.mimeType, dataBase64: clean.dataBase64, sourcePath: a.sourcePath, name: a.name, caption: a.caption, byteSize: a.byteSize };
  });
}

/** The branch a side question is asked on, when the message carries one. */
export function extractBranchFrom(payload: unknown): { anchorMessageId?: string } | undefined {
  const record = asTrainingRecord(asTrainingRecord(payload)?.branchFrom);
  if (!record) {
    return undefined;
  }
  return { anchorMessageId: asNonEmptyString(record?.anchorMessageId ?? record?.anchor_message_id) };
}

export function extractStreamPayload(payload: unknown): ResourceComposerStreamMessagePayload | undefined {
  const sessionPayload = extractSessionPayload(payload);
  if (!sessionPayload) {
    return undefined;
  }

  return {
    ...sessionPayload,
    stream: true,
    sessionId:
      payload && typeof payload === 'object' && 'sessionId' in payload
        ? String((payload as { sessionId?: unknown }).sessionId)
        : undefined,
  };
}

export function extractGoals(payload: unknown): string[] | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  if ('goals' in payload && Array.isArray((payload as { goals?: unknown }).goals)) {
    return (payload as { goals: unknown[] }).goals.filter(
      (goal): goal is string => typeof goal === 'string' && goal.trim().length > 0,
    );
  }
  return undefined;
}

export async function getCurrentFilePayload(
  context: CommandContext,
  payload?: SessionMessagePayload,
  message?: string,
): Promise<
  | {
      path: string;
      language_id: string;
      content: string;
      content_excerpt?: string;
      content_line_span?: string;
      content_strategy?: string;
      page_number?: number;
      cursor_line?: number;
      selection_text?: string;
      selection_range?: string;
      diagnostics?: string[];
      recent_files?: string[];
      recent_edited_files?: string[];
      related_files?: Array<{ path: string; reason: string; excerpt?: string; line_span?: string }>;
      document_symbols?: string[];
      symbol_definitions?: string[];
    }
  | undefined> {
  const editor = resolveUsableTextEditor(context.trustGuard);
  if (!editor) {
    if (!(payload?.includeCurrentFile ?? shouldAttachCurrentFile(message ?? payload?.text ?? '', payload?.intent))) return undefined;
    const { PdfStudyEditorProvider, buildActivePdfFilePayload } = await import('../../features/pdf/pdfjsViewer');
    return buildActivePdfFilePayload(PdfStudyEditorProvider.getActivePdfContext());
  }

  const selection = editor.selection;
  const includeCurrentFile =
    payload?.includeCurrentFile ??
    shouldAttachCurrentFile(message ?? payload?.text ?? '', payload?.intent);
  const includeSelection = payload?.includeSelection ?? true;
  const hasSelection = includeSelection && Boolean(selection) && !selection.isEmpty;
  if (!includeCurrentFile && !hasSelection) {
    return undefined;
  }

  const selectionOnly = !includeCurrentFile;
  const includeDiagnostics = payload?.includeDiagnostics ?? true;
  const includeRelatedFiles = payload?.includeRelatedFiles ?? true;
  const workingSetMode = payload?.coachDefaults?.workingSetMode;
  const contextDetail =
    payload?.contextDetail ??
    (workingSetMode === 'focused' ? 'focused' : workingSetMode === 'broad' ? 'full' : 'balanced');
  const primaryExcerpt = buildPrimaryExcerpt(editor.document, selection, contextDetail);
  const rawDiags = !selectionOnly && includeDiagnostics
    ? [...vscode.languages.getDiagnostics(editor.document.uri)].sort((a, b) => a.severity - b.severity)
    : undefined;
  const diagnostics = rawDiags?.map((item) => `[${diagnosticSeverityLabel(item.severity)}] line ${item.range.start.line + 1}: ${item.message}`);
  if (rawDiags && rawDiags.length > 20 && diagnostics) diagnostics.splice(19, diagnostics.length - 19, `[info] ... ${rawDiags.length - 19} more diagnostics omitted`);
  const [relatedFiles, languageContext] = await Promise.all([
    !selectionOnly && includeRelatedFiles
      ? resolveRelatedFiles(context, editor.document, contextDetail, workingSetMode)
      : Promise.resolve(undefined),
    !selectionOnly
      ? hostLanguageFeatures.collectEditorLanguageContext(editor.document.uri, selection)
      : Promise.resolve({}),
  ]);
  const workspace = !selectionOnly ? context.getHostState().workspace : undefined;
  const boundedContent = selectionOnly ? primaryExcerpt.excerpt : readBoundedDocumentHead(editor.document, MAX_CONTEXT_FILE_CHARS).text;
  const rawSelectionText = hasSelection ? readBoundedSelectionText(editor.document, selection, MAX_CONTEXT_SELECTION_CHARS).text : undefined;
  if (looksLikeBinaryText(boundedContent) || (rawSelectionText && looksLikeBinaryText(rawSelectionText))) return undefined;
  return {
    path: editor.document.uri.fsPath,
    language_id: editor.document.languageId,
    content: boundedContent,
    content_excerpt: primaryExcerpt.excerpt,
    content_line_span: primaryExcerpt.lineSpan,
    content_strategy: primaryExcerpt.strategy,
    selection_text: rawSelectionText,
    selection_range: hasSelection ? `${selection.start.line + 1}:${selection.start.character + 1}-${selection.end.line + 1}:${selection.end.character + 1}` : undefined,
    diagnostics: diagnostics && diagnostics.length > 0 ? diagnostics.slice(0, 20) : undefined,
    recent_files: workspace?.recentFiles?.slice(0, 5),
    recent_edited_files: workspace?.recentEditedFiles?.slice(0, 5),
    related_files: relatedFiles,
    ...languageContext,
  };
}

async function resolveRelatedFiles(
  context: CommandContext,
  document: vscode.TextDocument,
  contextDetail: 'focused' | 'balanced' | 'full',
  workingSetMode?: 'focused' | 'balanced' | 'broad',
): Promise<Array<{ path: string; reason: string; excerpt?: string; line_span?: string }> | undefined> {
  const language = document.languageId;
  const matches = new Map<string, { uri: vscode.Uri; reason: string }>();
  const useRemoteGateway =
    document.uri.scheme !== 'file' &&
    Boolean((await context.workspaceGateway?.capabilities().catch(() => undefined))?.companionAvailable);
  if (document.uri.scheme && document.uri.scheme !== 'file' && !useRemoteGateway) return undefined;

  const importHead = readBoundedDocumentHead(document, MAX_IMPORT_HEAD_CHARS).text;
  if (!importHead || looksLikeBinaryText(importHead)) return undefined;
  for (const reference of extractImportReferences(importHead, language)) {
    const resolved = await resolveImportReference(
      document.uri,
      language,
      reference,
      useRemoteGateway ? context : undefined,
    );
    if (!resolved || resolved.uri.toString() === document.uri.toString()) {
      continue;
    }
    const key = resolved.uri.toString();
    if (!matches.has(key)) {
      matches.set(key, { uri: resolved.uri, reason: reference.reason });
    }
  }

  if (matches.size === 0) {
    return undefined;
  }

  const limit = workingSetMode === 'focused' ? 2 : workingSetMode === 'broad' ? 6 : 4;
  const related: Array<{ path: string; reason: string; excerpt?: string; line_span?: string }> = [];
  for (const { uri, reason } of Array.from(matches.values()).slice(0, limit)) {
    const excerpt = await buildRelatedFileExcerpt(
      uri,
      contextDetail,
      useRemoteGateway ? context : undefined,
    );
    related.push({
      path: vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/'),
      reason,
      ...excerpt,
    });
  }
  return related.length > 0 ? related : undefined;
}

function buildPrimaryExcerpt(
  document: vscode.TextDocument,
  selection: vscode.Selection,
  contextDetail: 'focused' | 'balanced' | 'full',
): { excerpt: string; lineSpan: string; strategy: string } {
  const totalLines = document.lineCount;
  const maxChars = contextDetail === 'full' ? 12000 : contextDetail === 'focused' ? 3500 : 6000;

  if (!selection.isEmpty) {
    const before = contextDetail === 'focused' ? 6 : contextDetail === 'full' ? 16 : 10;
    const after = contextDetail === 'focused' ? 12 : contextDetail === 'full' ? 32 : 20;
    const startLine = Math.max(0, selection.start.line - before);
    const endLine = Math.min(totalLines - 1, selection.end.line + after);
    return {
      excerpt: collectDocumentLines(document, startLine, endLine, maxChars),
      lineSpan: `${startLine + 1}-${endLine + 1}`,
      strategy: `selection-window:${contextDetail}`,
    };
  }

  if (contextDetail !== 'full' && (estimateDocumentCharLength(document) > 12000 || totalLines > 200)) {
    const endLine = Math.min(totalLines - 1, contextDetail === 'focused' ? 79 : 119);
    return {
      excerpt: collectDocumentLines(document, 0, endLine, maxChars),
      lineSpan: `1-${endLine + 1}`,
      strategy: `head-window:${contextDetail}`,
    };
  }

  const endLine = Math.max(0, contextDetail === 'full' ? totalLines - 1 : Math.min(totalLines - 1, 199));
  return {
    excerpt: collectDocumentLines(document, 0, endLine, contextDetail === 'full' ? 24000 : maxChars),
    lineSpan: `1-${endLine + 1}`,
    strategy: contextDetail === 'full' ? 'full-file' : `wide-window:${contextDetail}`,
  };
}

function extractImportReferences(
  content: string,
  languageId: string,
): Array<{ specifier: string; reason: string }> {
  const results: Array<{ specifier: string; reason: string }> = [];
  const push = (specifier: string, reason: string) => {
    if (specifier.startsWith('.')) {
      results.push({ specifier, reason });
    }
  };

  if (languageId === 'python') {
    for (const match of content.matchAll(/^\s*from\s+([.\w]+)\s+import\s+/gm)) push(match[1], 'relative import');
    for (const match of content.matchAll(/^\s*import\s+([\w.]+)/gm)) results.push({ specifier: match[1], reason: 'import' });
    return results;
  }
  for (const match of content.matchAll(/from\s+["']([^"']+)["']|require\s*\(\s*["']([^"']+)["']\s*\)|import\s*\(\s*["']([^"']+)["']\s*\)|^\s*#include\s+"([^"]+)"|^\s*mod\s+(\w+)\s*;/gm)) {
    const spec = match[1] || match[2] || match[3] || match[4] || (match[5] ? `./${match[5]}.rs` : '');
    if (spec && (spec.startsWith('.') || Boolean(match[4]))) results.push({ specifier: spec, reason: 'import' });
  }
  return results;
}

async function resolveImportReference(
  documentUri: vscode.Uri,
  languageId: string,
  reference: { specifier: string; reason: string },
  remoteContext?: CommandContext,
): Promise<{ uri: vscode.Uri; reason: string } | undefined> {
  const baseDir = documentUri.with({ path: path.posix.dirname(documentUri.path) });
  const candidateBases =
    languageId === 'python'
      ? resolvePythonSpecifier(baseDir, reference.specifier)
      : [vscode.Uri.joinPath(baseDir, ...reference.specifier.split('/').filter(Boolean))];

  const extensions =
    languageId === 'python'
      ? ['.py', '/__init__.py']
      : ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '/index.ts', '/index.tsx', '/index.js'];

  for (const candidateBase of candidateBases) {
    for (const extension of extensions) {
      const candidateUri = candidateBase.with({
        path: `${candidateBase.path}${extension}`,
      });
      try {
        const stat = remoteContext
          ? await remoteContext.workspaceGateway.stat(candidateUri)
          : await vscode.workspace.fs.stat(candidateUri);
        if ((stat.type & vscode.FileType.File) !== 0) {
          return { uri: candidateUri, reason: reference.reason };
        }
      } catch {
        // Missing import candidates are expected while probing extensions.
      }
    }
  }

  return undefined;
}

function resolvePythonSpecifier(baseDir: vscode.Uri, specifier: string): vscode.Uri[] {
  const leadingDots = specifier.match(/^\.+/)?.[0].length ?? 0;
  const remainder = specifier.slice(leadingDots).replace(/\./g, '/');
  let resolvedBase = baseDir;
  for (let index = 1; index < leadingDots; index += 1) {
    resolvedBase = resolvedBase.with({ path: path.posix.dirname(resolvedBase.path) });
  }
  return [vscode.Uri.joinPath(resolvedBase, ...remainder.split('/').filter(Boolean))];
}

async function buildRelatedFileExcerpt(
  fileUri: vscode.Uri,
  contextDetail: 'focused' | 'balanced' | 'full',
  remoteContext?: CommandContext,
): Promise<{ excerpt?: string; line_span?: string }> {
  try {
    const rawBytes = remoteContext
      ? await remoteContext.workspaceGateway.readFile(fileUri)
      : await vscode.workspace.fs.readFile(fileUri);
    const content = new TextDecoder('utf-8', { fatal: false }).decode(rawBytes);
    const lines = content.split(/\r?\n/);
    const endLine = Math.min(lines.length, contextDetail === 'focused' ? 20 : contextDetail === 'full' ? 80 : 40);
    return {
      excerpt: truncateLargeBlock(
        lines.slice(0, endLine).join('\n'),
        contextDetail === 'focused' ? 1200 : contextDetail === 'full' ? 5000 : 2500,
      ),
      line_span: `1-${endLine}`,
    };
  } catch {
    return {};
  }
}

export function collectDocumentLines(
  document: vscode.TextDocument,
  startLine: number,
  endLine: number,
  maxChars: number,
): string {
  const parts: string[] = [];
  for (let line = startLine; line <= endLine; line += 1) {
    parts.push(document.lineAt(line).text);
  }
  return truncateLargeBlock(parts.join('\n'), maxChars);
}

function truncateLargeBlock(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, Math.max(0, maxChars - 1))}...`;
}

export function normalizeAnswerMode(
  value: SessionMessagePayload['answerMode'] | undefined,
): 'auto' | 'guided' | 'balanced' | 'direct' | undefined {
  if (value === 'auto') {
    return 'auto';
  }
  if (value === 'balanced' || value === 'direct') {
    return value;
  }
  if (value === 'coach-first') {
    return 'guided';
  }
  return undefined;
}

export function usesSessionMessageRoute(
  payload: ResourceComposerSessionMessagePayload | undefined,
): boolean {
  return (
    (!payload?.intent || payload.intent === 'coach') &&
    (!payload?.activeView || payload.activeView === 'coach')
  );
}

export function diagnosticSeverityLabel(severity: vscode.DiagnosticSeverity): string {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return 'error';
    case vscode.DiagnosticSeverity.Warning:
      return 'warning';
    case vscode.DiagnosticSeverity.Information:
      return 'info';
    case vscode.DiagnosticSeverity.Hint:
    default:
      return 'hint';
  }
}

export function extractCoachSettingsPayload(payload: unknown): CoachSettingsPayload | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }

  const asRecord = payload as Record<string, unknown>;
  const coachDefaultsRecord =
    asRecord.coachDefaults && typeof asRecord.coachDefaults === 'object'
      ? (asRecord.coachDefaults as Record<string, unknown>)
      : undefined;
  const workspaceMemoryRecord =
    coachDefaultsRecord?.workspaceMemoryToggles &&
    typeof coachDefaultsRecord.workspaceMemoryToggles === 'object'
      ? (coachDefaultsRecord.workspaceMemoryToggles as Record<string, unknown>)
      : undefined;

  return {
    responseLanguage:
      isComposerLanguage(asRecord.responseLanguage) ? asRecord.responseLanguage : undefined,
    answerMode:
      asRecord.answerMode === 'auto' ||
      asRecord.answerMode === 'coach-first' ||
      asRecord.answerMode === 'balanced' ||
      asRecord.answerMode === 'direct'
        ? asRecord.answerMode
        : undefined,
    resourceSearchMode: extractResourceSearchMode(asRecord.resourceSearchMode),
    teachingStyle:
      asRecord.teachingStyle === 'auto' ||
      asRecord.teachingStyle === 'guided' ||
      asRecord.teachingStyle === 'concept-first' ||
      asRecord.teachingStyle === 'hands-on' ||
      asRecord.teachingStyle === 'challenging'
        ? asRecord.teachingStyle
        : undefined,
    followCurrentFile:
      typeof asRecord.followCurrentFile === 'boolean' ? asRecord.followCurrentFile : undefined,
    contextDetail:
      asRecord.contextDetail === 'focused' ||
      asRecord.contextDetail === 'balanced' ||
      asRecord.contextDetail === 'full'
        ? asRecord.contextDetail
        : undefined,
    includeCurrentFile:
      typeof asRecord.includeCurrentFile === 'boolean' ? asRecord.includeCurrentFile : undefined,
    includeSelection:
      typeof asRecord.includeSelection === 'boolean' ? asRecord.includeSelection : undefined,
    includeDiagnostics:
      typeof asRecord.includeDiagnostics === 'boolean' ? asRecord.includeDiagnostics : undefined,
    includeRelatedFiles:
      typeof asRecord.includeRelatedFiles === 'boolean' ? asRecord.includeRelatedFiles : undefined,
    coachDefaults: coachDefaultsRecord
      ? {
          memoryScope:
            coachDefaultsRecord.memoryScope === 'project' ||
            coachDefaultsRecord.memoryScope === 'personal' ||
            coachDefaultsRecord.memoryScope === 'session'
              ? coachDefaultsRecord.memoryScope
              : undefined,
          workingSetMode:
            coachDefaultsRecord.workingSetMode === 'focused' ||
            coachDefaultsRecord.workingSetMode === 'balanced' ||
            coachDefaultsRecord.workingSetMode === 'broad'
              ? coachDefaultsRecord.workingSetMode
              : undefined,
          reviewCadence:
            coachDefaultsRecord.reviewCadence === 'light' ||
            coachDefaultsRecord.reviewCadence === 'steady' ||
            coachDefaultsRecord.reviewCadence === 'active'
              ? coachDefaultsRecord.reviewCadence
              : undefined,
          reviewReminderMode:
            coachDefaultsRecord.reviewReminderMode === 'due' ||
            coachDefaultsRecord.reviewReminderMode === 'ahead' ||
            coachDefaultsRecord.reviewReminderMode === 'digest'
              ? coachDefaultsRecord.reviewReminderMode
              : undefined,
          workspaceMemoryToggles: workspaceMemoryRecord
            ? {
                decisions:
                  typeof workspaceMemoryRecord.decisions === 'boolean'
                    ? workspaceMemoryRecord.decisions
                    : undefined,
                patterns:
                  typeof workspaceMemoryRecord.patterns === 'boolean'
                    ? workspaceMemoryRecord.patterns
                    : undefined,
                resources:
                  typeof workspaceMemoryRecord.resources === 'boolean'
                    ? workspaceMemoryRecord.resources
                    : undefined,
              }
            : undefined,
          customSkills: Array.isArray(coachDefaultsRecord.customSkills)
            ? normalizeTrainerCustomSkills(coachDefaultsRecord.customSkills)
            : undefined,
        }
      : undefined,
  };
}

function extractResourceSearchMode(value: unknown): CoachSettingsPayload['resourceSearchMode'] {
  return value === 'lexical' ||
    value === 'trusted' ||
    value === 'semantic' ||
    value === 'coach'
    ? normalizeResourceSearchMode(value)
    : undefined;
}
