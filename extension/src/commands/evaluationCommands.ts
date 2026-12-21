import * as vscode from 'vscode';
import * as path from 'node:path';
import * as fs from 'node:fs';

import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import { mergeEvaluationResultSnapshot, mergeMemorySummarySnapshot } from '../core/workbenchData';
import { getRuntimeWorkspaceContext, getRuntimeWorkspaceId, withWorkspaceQuery } from './workspaceContext';
import { describeProviderSendState, providerBaseUrlIsLocalService } from '../../../shared/src/providerStatus';
import { normalizeTrainingFilePath, trainingFileMatchesEditorPath } from '../../../shared/src/trainingFilePaths';
import { extractCardRubricPayload, type CardRubricPayload } from '../../../shared/src/rubricContract';
import { documentSafetyCopy, looksLikeBinaryText, MAX_EVALUATION_FILE_CHARS, nonEditableActivePaneMessage, readBoundedSelectionText, readSafeDocumentForEvaluation } from '../core/documentContextSafety';
import { findFirstExistingFileAsync, resolveUsableTextEditor } from '../core/editorContextHelpers';
import { hostCommandCopy, resolveHostCommandLanguage } from './hostCommandCopy';
import { evaluateNonCodeSubmissionCommand, isNonCodeTrainingSubmissionPayload } from './nonCodeEvaluation';
import { sidecarStatusMessage } from '../core/sidecarStatusCopy';
import { trainingHostCopy } from './trainingHostCopy';

function leftoverTrainingEvaluateHttpFailure(
  context: CommandContext,
  error: unknown,
): CommandExecutionResult | undefined {
  if (typeof error !== "object" || error === null || ("statusCode" in error ? error.statusCode : undefined) !== 409) return undefined;
  const metadata = "metadata" in error ? error.metadata : undefined;
  const metadataDetail = typeof metadata === "object" && metadata !== null && "detail" in metadata ? metadata.detail : undefined;
  const detail = `${typeof metadataDetail === "string" ? metadataDetail : ""} ${error instanceof Error ? error.message : String(error)}`.toLowerCase();
  if (!/leftover-not-live|does not match live selected_card_id/.test(detail)) return undefined;
  return { ok: false, message: trainingHostCopy(resolveHostCommandLanguage(context), "evaluationLeftoverNotLive") };
}

export async function evaluateCurrentFileCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('evaluate the current file'))) {
    return { ok: false, message: trainingHostCopy(lang, 'trustRequiredEvaluateFiles') };
  }

  const evaluationPayload = extractEvaluationPayload(payload);
  const editor = resolveUsableTextEditor(context.trustGuard);
  const editorWorkspaceFolder = editor
    ? vscode.workspace?.getWorkspaceFolder?.(editor.document.uri)?.uri.fsPath
    : undefined;
  const runtimeWorkspace = getRuntimeWorkspaceContext(context);
  const workspaceFolder =
    editorWorkspaceFolder ??
    runtimeWorkspace.canonicalProjectPath ??
    vscode.workspace?.workspaceFolders?.[0]?.uri.fsPath ??
    context.getHostState().workspace?.workspaceFolder;
  const targetDocument = await resolveTrainingVerifyDocument({
    filesToTouch: evaluationPayload.filesToTouch,
    editor,
    workspaceFolder,
  });
  if (!targetDocument) {
    const nonEditableNotice = evaluationPayload.filesToTouch.length === 0
      ? nonEditableActivePaneMessage(vscode.window?.activeTextEditor, lang)
      : undefined;
    const message = nonEditableNotice
      ?? (evaluationPayload.filesToTouch.length > 0
        ? trainingHostCopy(lang, 'noReadableTrainingTarget')
        : trainingHostCopy(lang, 'noActiveEditor'));
    vscode.window.showWarningMessage(
      nonEditableNotice
        ?? (evaluationPayload.filesToTouch.length > 0
          ? trainingHostCopy(lang, 'openTrainingCardFileFirst')
          : trainingHostCopy(lang, 'openFileBeforeEvaluation')),
    );
    return { ok: false, message, surfaced: true };
  }

  const safeDoc = readSafeDocumentForEvaluation(targetDocument, lang);
  if (!safeDoc.ok) {
    vscode.window.showWarningMessage(safeDoc.message);
    return { ok: false, message: safeDoc.message, surfaced: true };
  }
  return evaluateDocument(context, targetDocument, safeDoc.text, 'current_file', payload);
}

/** Native Testing API reruns read the document again; cached display rows are not proof. */
export async function evaluatePublishedFileCommand(context: CommandContext, uri: vscode.Uri): Promise<unknown> {
  if (!(await context.trustGuard.ensureTrusted('run Trainer file verification'))) throw new Error('Workspace trust required');
  const document = await vscode.workspace.openTextDocument(uri);
  const state = context.getHostState();
  const training = state.bootstrap.workspaceTrainingState;
  const cardId = training?.selectedCardId;
  const routed = training?.activeTrainingCardRouting?.selectedCard;
  const card = routed?.cardId === cardId && routed
    ? routed
    : training?.trainingCardCandidates?.find(candidate => candidate.cardId === cardId);
  const files = card?.filesToTouch ?? [];
  const workspaceFolder =
    vscode.workspace?.getWorkspaceFolder?.(document.uri)?.uri.fsPath ??
    state.workspace.workspaceFolder;
  const matches = files.some(file => trainingFileMatchesEditorPath({
    filePath: file,
    editorPath: document.uri.fsPath,
    workspaceFolder,
  }));
  const livePractice = cardId && training?.selectedCardType === 'practice'
    && !['fed_back', 'archived', 'reviewed', 'skipped'].includes(training.selectedCardStatus ?? '') && matches;
  const safeDoc = readSafeDocumentForEvaluation(document, resolveHostCommandLanguage(context));
  if (!safeDoc.ok) throw new Error(safeDoc.message);
  const result = await evaluateDocument(context, document, safeDoc.text, 'current_file',
    livePractice ? { source: 'training', trainingPhase: 'verify', cardId, cardTitle: card?.title,
      acceptanceCriteria: card?.acceptanceCriteria?.length ? card.acceptanceCriteria : card?.verificationSteps,
      learnerDeliverables: card?.learnerDeliverables,
      expectedSymbols: card?.expectedSymbols, filesToTouch: files } : undefined);
  if (!result.ok || !result.data) throw new Error('File verification could not complete');
  return result.data;
}

export async function evaluateSelectionCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (!(await context.trustGuard.ensureTrusted('evaluate the current selection'))) {
    return { ok: false, message: trainingHostCopy(lang, 'trustRequiredEvaluateSelection') };
  }

  const evaluationPayload = extractEvaluationPayload(payload);
  if (isNonCodeTrainingSubmissionPayload(payload)) {
    return evaluateNonCodeSubmissionCommand(context, payload);
  }
  if (evaluationPayload.source === 'training') {
    return {
      ok: false,
      message: trainingHostCopy(lang, 'trainingVerifyNeedsCurrentFile'),
    };
  }

  const editor = resolveUsableTextEditor(context.trustGuard);
  if (!editor) {
    const reason = nonEditableActivePaneMessage(vscode.window?.activeTextEditor, lang) ?? trainingHostCopy(lang, 'noActiveEditor');
    return { ok: false, message: reason };
  }
  const { text: selectedText, truncated } = readBoundedSelectionText(editor.document, editor.selection, MAX_EVALUATION_FILE_CHARS);
  if (!selectedText.trim()) return { ok: false, message: trainingHostCopy(lang, 'noSelectionToEvaluate') };
  if (truncated) return { ok: false, message: documentSafetyCopy(lang, 'fileTooLargeToEvaluate') };
  if (looksLikeBinaryText(selectedText)) return { ok: false, message: documentSafetyCopy(lang, 'binarySelectionUnsupported') };
  return evaluateDocument(context, editor.document, selectedText, 'snippet', payload);
}

async function evaluateDocument(
  context: CommandContext,
  document: vscode.TextDocument,
  code: string,
  target: 'current_file' | 'snippet',
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const lang = resolveHostCommandLanguage(context);
  if (target === 'snippet') {
    const providerConfig = context.providerStore.getConfig();
    const apiKey = await context.providerStore.getApiKey();
    if (
      !providerConfig ||
      (!apiKey?.trim() &&
        providerConfig.credentialMode !== 'workspace_secret' &&
        !providerBaseUrlIsLocalService(providerConfig.baseUrl))
    ) {
      return {
        ok: false,
        message: trainingHostCopy(lang, 'providerAndKeyRequiredForEvaluation'),
      };
    }

    const sendState = describeProviderSendState(context.getHostState().bootstrap.providerConfig, lang);
    if (sendState.blocked) {
      return {
        ok: false,
        message: sendState.reason ?? trainingHostCopy(lang, 'evaluationBlockedUntilProviderReady'),
      };
    }
  }

  const status = await context.sidecarManager.ensureRunning();
  if (status.lifecycle !== 'ready' || !status.port) {
    return { ok: false, message: sidecarStatusMessage(status, lang) ?? hostCommandCopy(lang, 'sidecarUnavailable') };
  }

  const evaluationPayload = extractEvaluationPayload(payload);
  const diagnostics = vscode.languages.getDiagnostics(document.uri).map(
    (diagnostic) =>
      `[${diagnosticSeverityLabel(diagnostic.severity)}] line ${diagnostic.range.start.line + 1}: ${diagnostic.message}`,
  );

  const verificationPython = await resolveVerificationPython(context, document.uri);
  try {
    const response = await context.sidecarClient.postJson<unknown>(status.port, '/v1/verify/evaluate', {
      target,
      session_id: context.getSessionId(),
      workspace_id: getRuntimeWorkspaceId(context),
      task_spec_id: evaluationPayload.taskSpecId ?? (evaluationPayload.source === 'training'
        ? undefined : context.getHostState().bootstrap.task.id),
      file_path: document.uri.fsPath,
      language_id: document.languageId,
      ...(verificationPython ? { verification_python: verificationPython } : {}),
      content: code,
      diagnostics,
      evaluation_source: evaluationPayload.source,
      training_card_id: evaluationPayload.cardId,
      training_card_title: evaluationPayload.cardTitle,
      ...(evaluationPayload.trainingPhase
        ? { training_phase: evaluationPayload.trainingPhase }
        : {}),
      ...(evaluationPayload.acceptanceCriteria.length > 0
        ? { acceptance_criteria: evaluationPayload.acceptanceCriteria }
        : {}),
      ...(evaluationPayload.learnerDeliverables.length > 0
        ? { learner_deliverables: evaluationPayload.learnerDeliverables }
        : {}),
      ...(evaluationPayload.expectedSymbols.length > 0
        ? { expected_symbols: evaluationPayload.expectedSymbols }
        : {}),
      ...(evaluationPayload.rubric.rubricItems ? { rubric_items: evaluationPayload.rubric.rubricItems } : {}),
      ...(evaluationPayload.rubric.cardConfig ? { card_config: evaluationPayload.rubric.cardConfig } : {}),
      ...(evaluationPayload.rubric.anchorText ? { anchor_text: evaluationPayload.rubric.anchorText } : {}),
      ...(evaluationPayload.rubric.subjectFamily ? { subject_family: evaluationPayload.rubric.subjectFamily } : {}),
    }, { timeoutMs: 75_000 });

    await context.patchWorkbenchData(
      mergeEvaluationResultSnapshot(
        context.getHostState().bootstrap,
        response,
        getRuntimeWorkspaceId(context),
      ),
    );
    context.tests.publishReport(response, document.uri);

    const memoryRefreshError = await refreshMemorySummaryAfterEvaluation(context, status.port);
    await context.workbench?.syncState?.();
    if (evaluationPayload.source !== 'training') {
      const evalRecord =
        response && typeof response === 'object' ? (response as Record<string, unknown>) : undefined;
      const evalPassed = evalRecord?.passed === true;
      const rawName = document.uri.fsPath || document.fileName || 'file';
      const fileName = rawName.split(/[\\/]/).pop() || rawName;
      const summaryText =
        typeof evalRecord?.summary === 'string' && evalRecord.summary.trim()
          ? evalRecord.summary.trim()
          : '';
      const passLabelByLocale: Record<string, [string, string]> = {
        'zh-CN': [`${fileName} 验证通过。`, `${fileName} 存在未通过项。`],
        'en-US': [`${fileName} passed verification.`, `${fileName} needs fixes.`],
        'es-ES': [`${fileName} superó la verificación.`, `${fileName} requiere correcciones.`],
        'fr-FR': [`${fileName} a réussi la vérification.`, `${fileName} nécessite des corrections.`],
        'de-DE': [`${fileName} hat die Prüfung bestanden.`, `${fileName} benötigt Korrekturen.`],
        'ja-JP': [`${fileName} の検証に合格しました。`, `${fileName} に修正が必要です。`],
        'ko-KR': [`${fileName} 검증을 통과했습니다.`, `${fileName}에 수정이 필요합니다.`],
        'pt-BR': [`${fileName} passou na verificação.`, `${fileName} precisa de ajustes.`],
      };
      const [passedLabel, failedLabel] = passLabelByLocale[lang] ?? passLabelByLocale['en-US'];
      const toastText = `Trainer: ${evalPassed ? passedLabel : failedLabel}${summaryText ? ` ${summaryText}` : ''}`;
      if (evalPassed) {
        void vscode.window?.showInformationMessage?.(toastText);
      } else {
        void vscode.window?.showWarningMessage?.(toastText);
      }
    }

    return {
      ok: true,
      message: memoryRefreshError
        ? trainingHostCopy(lang, 'evaluationCompletedRefreshPending', {
            error: memoryRefreshError,
          })
        : trainingHostCopy(lang, 'evaluationCompleted'),
      data: response,
    };
  } catch (error) {
    const leftover = leftoverTrainingEvaluateHttpFailure(context, error);
    if (leftover) {
      return leftover;
    }
    throw error;
  }
}

async function refreshMemorySummaryAfterEvaluation(
  context: CommandContext,
  port: number,
): Promise<string | undefined> {
  try {
    const summary = await context.sidecarClient.getJson<unknown>(
      port,
      withWorkspaceQuery('/v1/learning/memory?view=summary', context),
    );
    await context.patchWorkbenchData(
      mergeMemorySummarySnapshot(
        context.getHostState().bootstrap,
        summary,
        getRuntimeWorkspaceId(context),
      ),
    );
    return undefined;
  } catch (error) {
    const message = formatErrorMessage(error);
    context.outputChannel?.appendLine?.(
      `[evaluation] Memory summary refresh failed after evaluation: ${message}`,
    );
    return message;
  }
}

function extractEvaluationPayload(payload: unknown): {
  source?: string;
  cardId?: string;
  cardTitle?: string;
  taskSpecId?: string;
  trainingPhase?: string;
  acceptanceCriteria: string[];
  learnerDeliverables: string[];
  expectedSymbols: string[];
  filesToTouch: string[];
  rubric: CardRubricPayload;
} {
  if (!payload || typeof payload !== 'object') {
    return {
      acceptanceCriteria: [],
      learnerDeliverables: [],
      expectedSymbols: [],
      filesToTouch: [],
      rubric: {},
    };
  }
  const record = payload as Record<string, unknown>;
  return {
    source: typeof record.source === 'string' ? record.source : undefined,
    cardId: typeof record.cardId === 'string' ? record.cardId : undefined,
    cardTitle: typeof record.cardTitle === 'string' ? record.cardTitle : undefined,
    taskSpecId: typeof record.taskSpecId === 'string' ? record.taskSpecId : undefined,
    trainingPhase:
      typeof (record.trainingPhase ?? record.training_phase) === 'string'
        ? String(record.trainingPhase ?? record.training_phase)
        : undefined,
    acceptanceCriteria: extractStringArray(record.acceptanceCriteria ?? record.acceptance_criteria),
    learnerDeliverables: extractStringArray(record.learnerDeliverables ?? record.learner_deliverables),
    expectedSymbols: extractStringArray(record.expectedSymbols ?? record.expected_symbols),
    filesToTouch: extractStringArray(record.filesToTouch ?? record.files_to_touch)
      .map(normalizeTrainingFilePath)
      .filter((filePath) => filePath.length > 0),
    rubric: extractCardRubricPayload(record),
  };
}

interface PythonEnvironmentApi {
  environments?: { getActiveEnvironmentPath(resource?: vscode.Uri): { path: string } };
}

interface PythonEnvironmentsApi {
  getEnvironment(resource?: vscode.Uri): Promise<{ execInfo?: { run?: { executable?: string } } } | undefined>;
}

async function resolveVerificationPython(context: CommandContext, resource: vscode.Uri): Promise<string | undefined> {
  let active: string | undefined;
  const environments = vscode.extensions?.getExtension<PythonEnvironmentsApi>('ms-python.vscode-python-envs');
  if (environments && vscode.workspace?.getConfiguration?.('python', resource).get<boolean>('useEnvironmentsExtension') !== false) {
    try {
      const api = environments.isActive ? environments.exports : await environments.activate();
      active = (await api.getEnvironment?.(resource))?.execInfo?.run?.executable;
    } catch (error) {
      context.outputChannel?.appendLine(`[verification-python] ${error instanceof Error ? error.name : 'Environment lookup failed'}`);
    }
  }
  const python = vscode.extensions?.getExtension<PythonEnvironmentApi>('ms-python.python');
  if (!active && python) {
    try {
      const api = python.isActive ? python.exports : await python.activate();
      active = api.environments?.getActiveEnvironmentPath(resource).path;
    } catch (error) {
      context.outputChannel?.appendLine(`[verification-python] ${error instanceof Error ? error.name : 'Environment lookup failed'}`);
    }
  }
  const workspace = context.getHostState().workspace;
  const root = vscode.workspace?.getWorkspaceFolder?.(resource)?.uri.fsPath
    ?? workspace.activeWorkspaceRoot ?? workspace.workspaceFolder;
  const configured = vscode.workspace?.getConfiguration?.('python', resource).get<string>('defaultInterpreterPath');
  const candidates = [active,
    ...(root ? ['.venv', 'venv', 'server/.venv'].flatMap(folder => [
      path.join(root, folder, 'bin', 'python'), path.join(root, folder, 'Scripts', 'python.exe'),
    ]) : []),
    configured && root ? configured.replace(/\$\{workspaceFolder\}/g, () => root) : configured];
  const selected = await findFirstExistingFileAsync(candidates);
  context.outputChannel?.appendLine(`[verification-python] ${selected ?? 'No workspace interpreter found'}`);
  return selected;
}

function isAbsoluteFsPath(value: string): boolean {
  return /^(?:[a-zA-Z]:[\\/]|\/|\\\\)/.test(value);
}

function joinWorkspacePath(workspaceFolder: string, relativePath: string): string {
  const root = workspaceFolder.replace(/[\\/]+$/, '');
  const leaf = relativePath.replace(/^[\\/]+/, '');
  return `${root}/${leaf}`.replace(/\\/g, '/');
}

function candidateUrisForTrainingFiles(
  filesToTouch: string[],
  workspaceFolder: string | undefined,
): vscode.Uri[] {
  const uris: vscode.Uri[] = [];
  for (const filePath of filesToTouch) {
    const normalized = normalizeTrainingFilePath(filePath);
    if (!normalized) {
      continue;
    }
    if (isAbsoluteFsPath(normalized)) {
      uris.push(vscode.Uri.file(normalized));
      continue;
    }
    if (workspaceFolder) {
      uris.push(vscode.Uri.file(joinWorkspacePath(workspaceFolder, normalized)));
    }
  }
  return uris;
}

async function resolveTrainingVerifyDocument(input: {
  filesToTouch: string[];
  editor: vscode.TextEditor | undefined;
  workspaceFolder: string | undefined;
}): Promise<vscode.TextDocument | undefined> {
  const normalizedFiles = input.filesToTouch
    .map(normalizeTrainingFilePath)
    .filter((filePath) => filePath.length > 0);
  if (normalizedFiles.length === 0) {
    return input.editor?.document;
  }
  const editorPath = input.editor?.document.uri.fsPath;
  if (
    editorPath &&
    normalizedFiles.some((filePath) =>
      trainingFileMatchesEditorPath({
        filePath,
        editorPath,
        workspaceFolder: input.workspaceFolder,
      }),
    )
  ) {
    return input.editor?.document;
  }
  if (editorPath && input.workspaceFolder) {
    // Compare real paths when VS Code opened the project through a filesystem alias.
    const resolved = await Promise.all([
      fs.promises.realpath(input.workspaceFolder),
      fs.promises.realpath(editorPath),
    ]).catch(() => undefined);
    if (resolved && normalizedFiles.some((filePath) => trainingFileMatchesEditorPath({
      filePath, editorPath: resolved[1], workspaceFolder: resolved[0],
    }))) {
      return input.editor?.document;
    }
  }
  for (const filePath of normalizedFiles) {
    if (filePath.split("/").includes("..")) {
      continue;
    }
    const leafOnly = !filePath.includes("/") && !isAbsoluteFsPath(filePath);
    if (isAbsoluteFsPath(filePath)) {
      if (
        !trainingFileMatchesEditorPath({
          filePath,
          editorPath: filePath,
          workspaceFolder: input.workspaceFolder,
        })
      ) {
        continue;
      }
      try {
        return await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      } catch {
        continue;
      }
    }
    if (!leafOnly) {
      for (const uri of candidateUrisForTrainingFiles([filePath], input.workspaceFolder)) {
        try {
          return await vscode.workspace.openTextDocument(uri);
        } catch {
          continue;
        }
      }
    }
    // A leaf-only card (`queue_lock.py`) must resolve to exactly one on-disk
    // match. Never open a same-named file at the workspace root first, and
    // never guess when several files share the leaf name.
    const searchPattern =
      input.workspaceFolder && typeof vscode.RelativePattern === 'function'
        ? new vscode.RelativePattern(input.workspaceFolder, `**/${filePath}`)
        : `**/${filePath}`;
    const matches = await vscode.workspace.findFiles(searchPattern, '**/node_modules/**', 5);
    const exact = matches.filter((uri) =>
      trainingFileMatchesEditorPath({
        filePath,
        editorPath: uri.fsPath,
        workspaceFolder: input.workspaceFolder,
      }),
    );
    if (exact.length === 1) {
      try {
        return await vscode.workspace.openTextDocument(exact[0]);
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

function extractStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      continue;
    }
    const normalized = item.replace(/\s+/g, ' ').trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function diagnosticSeverityLabel(severity: vscode.DiagnosticSeverity): string {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return 'Error';
    case vscode.DiagnosticSeverity.Warning:
      return 'Warning';
    case vscode.DiagnosticSeverity.Information:
      return 'Info';
    case vscode.DiagnosticSeverity.Hint:
      return 'Hint';
    default:
      return 'Unknown';
  }
}
