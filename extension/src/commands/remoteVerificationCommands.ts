import * as path from 'node:path';
import * as vscode from 'vscode';

import type { RemoteProcessSpec, RemoteVerificationArtifact } from '../../../shared/src/remoteProtocol';
import { assertRemoteVerificationFileScope, captureRemoteVerificationArtifact, finishRemoteVerificationArtifact,
  type CapturedRemoteArtifact } from '../testing/remoteVerificationArtifact';
import { deriveCompanionInstallState } from '../../../shared/src/companionInstallState';
import type { ComposerLanguage } from '../../../shared/src/types';
import { hostCommandCopy, resolveHostCommandLanguage } from './hostCommandCopy';
import type { CommandContext } from '../core/commandContext';
import { resolveUsableTextEditor } from '../core/editorContextHelpers';
import type { CommandExecutionResult, HostMessage } from '../core/types';
import {
  attestationIdempotencyKey,
  buildTestRunAttestationBody,
  dispatchTestRunAttestation,
  resolveAttestationWorkspaceId,
  resolveLivePracticeCardId,
  truncateTestsOutput,
  type TrainingAttestationRuntime,
} from '../testing/trainingAttestation';

/**
 * Attestation runtime with the undelivered notice wired: a failed delivery
 * posts the marker message the webview scopes to Training (localized there).
 */
interface VerificationScope {
  workspaceId?: string;
  sessionId?: string;
  cardId?: string;
}
function captureVerificationScope(context: CommandContext, cardId?: string): VerificationScope {
  return { workspaceId: resolveAttestationWorkspaceId(context.getHostState()),
    sessionId: context.getSessionId(), cardId: cardId ?? resolveLivePracticeCardId(context.getHostState()) };
}
function verificationScopeIsCurrent(context: CommandContext, scope: VerificationScope): boolean {
  return scope.workspaceId === resolveAttestationWorkspaceId(context.getHostState()) &&
    scope.sessionId === context.getSessionId() && (!scope.cardId || scope.cardId === resolveLivePracticeCardId(context.getHostState()));
}

function attestationRuntimeWithUndeliveredNotice(context: CommandContext, scope: VerificationScope): TrainingAttestationRuntime {
  return {
    sidecarClient: context.sidecarClient,
    sidecarManager: context.sidecarManager,
    outputChannel: context.outputChannel,
    getHostState: () => context.getHostState(),
    getSessionId: () => context.getSessionId(),
    notifyAttestationUndelivered: () => {
      if (!verificationScopeIsCurrent(context, scope)) return;
      void context.workbench.postMessage({
        type: 'operation/status',
        payload: { tone: 'error', code: 'attestation_undelivered', message: '' },
      });
    },
  };
}

function parseSpec(record: Record<string, unknown>): RemoteProcessSpec | undefined {
  const executable = typeof record.executable === 'string' ? record.executable.trim() : '';
  if (!executable) {
    return undefined;
  }
  const args = Array.isArray(record.args)
    ? record.args.map((entry) => String(entry))
    : [];
  return {
    executable,
    args,
    ...(typeof record.cwd === 'string' && record.cwd.trim() ? { cwd: record.cwd.trim() } : {}),
    ...(typeof record.timeoutMs === 'number' && record.timeoutMs > 0
      ? { timeout_ms: Math.floor(record.timeoutMs) }
      : {}),
  };
}

function describeSpec(spec: RemoteProcessSpec): string {
  return [spec.executable, ...spec.args].join(' ');
}

/**
 * Run one explicit verification process in the REMOTE workspace via the
 * Companion (protocol v2: structured ProcessSpec, streaming lifecycle) and
 * attest the outcome to the sidecar as host-trusted evidence.
 *
 * Honesty contract: only a completed run (numeric exit code, state
 * "completed") is attested. A companion/transport failure, a timeout, a user
 * cancellation, or a disconnect records NO evidence — an interrupted run must
 * never become "failed", and nothing here can create "passed" without a real
 * remote execution.
 */
export async function remoteVerifyCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const workspace = context.getHostState().workspace;
  const record = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const lang = resolveHostCommandLanguage(context, record.responseLanguage);
  const requestedCard = typeof record.cardId === 'string' && record.cardId.trim() ? record.cardId.trim() : undefined;
  const scope = captureVerificationScope(context, requestedCard);
  if (!workspace.isRemoteWorkspace && !workspace.remoteName) {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'remoteVerifyWindowRequired'),
    };
  }
  if (!(await context.trustGuard.ensureTrusted('run remote verification'))) {
    return { ok: false, message: hostCommandCopy(lang, 'remoteVerifyTrustRequired') };
  }
  const spec = parseSpec(record);
  if (!spec) {
    return { ok: false, message: hostCommandCopy(lang, 'remoteVerifyExecutableRequired') };
  }

  const capabilities = await context.workspaceGateway.capabilities();
  if (!capabilities.companionAvailable || !capabilities.verify) {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'remoteVerifyCompanionUnavailableRunInstall'),
    };
  }

  if (!verificationScopeIsCurrent(context, scope)) return { ok: false, message: hostCommandCopy(lang, 'remoteVerifyScopeChangedBeforeStart') };
  const described = describeSpec(spec);
  let stdout = '';
  let stderr = '';
  let exitCode: number | null = null;
  let passed = false;
  // Companion-side session id: the stable run identity behind the attestation
  // idempotency key, so a delivery retry can never double-record evidence.
  let companionRunId = '';
  let captured: CapturedRemoteArtifact | undefined;
  let artifact: RemoteVerificationArtifact | undefined;
  if (scope.cardId) {
    try { captured = await captureRemoteVerificationArtifact(context,
      typeof record.artifactUri === 'string' ? record.artifactUri : resolveUsableTextEditor(context.trustGuard)?.document.uri); }
    catch { context.outputChannel.appendLine('[remote] verification artifact could not be bound; evidence will not be recorded.'); }
  }
  if (!verificationScopeIsCurrent(context, scope)) return { ok: false, message: hostCommandCopy(lang, 'remoteVerifyScopeChangedBeforeStart') };
  try {
    const verification = await context.workspaceGateway.runVerification(spec, {
      onStart: (session) => {
        companionRunId = session.session_id;
      },
      onChunk: (chunk) => {
        if (chunk.stream === 'stdout') {
          stdout = (stdout + chunk.text).slice(-100_000);
        } else {
          stderr = (stderr + chunk.text).slice(-100_000);
        }
        context.outputChannel.appendLine(`[remote:${chunk.stream}] ${chunk.text.trimEnd()}`);
      },
    });
    if (verification.state !== 'completed') {
      const reason =
        verification.state === 'timed_out'
          ? hostCommandCopy(lang, 'remoteVerifyReasonTimedOut')
          : verification.state === 'cancelled'
            ? hostCommandCopy(lang, 'remoteVerifyReasonCancelled')
            : hostCommandCopy(lang, 'remoteVerifyReasonConnectionLost');
      context.outputChannel.appendLine(`[remote] verification interrupted: ${verification.state}`);
      return {
        ok: false,
        message: hostCommandCopy(lang, 'remoteVerifyInterruptedReason', { reason }),
        data: { spec, state: verification.state, stdout, stderr },
      };
    }
    exitCode = verification.exit_code ?? null;
    passed = verification.result === 'passed' && exitCode === 0;
    if (verificationScopeIsCurrent(context, scope)) {
      try { artifact = await finishRemoteVerificationArtifact(context, captured, companionRunId, verification); }
      catch { context.outputChannel.appendLine('[remote] verification artifact changed or became unavailable; no evidence was recorded.'); }
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    context.outputChannel.appendLine(`[remote] verification did not complete: ${detail}`);
    return {
      ok: false,
      message: hostCommandCopy(lang, 'remoteVerifyFailedDetail', { detail }),
    };
  }
  if (exitCode === null) {
    return {
      ok: false,
      message: hostCommandCopy(lang, 'remoteVerifyNoExitCode'),
    };
  }

  const cardId = scope.cardId;
  let attestation: 'delivered' | 'undelivered' | 'not_requested' | 'stale_scope' | 'artifact_unavailable' = 'not_requested';
  if (!verificationScopeIsCurrent(context, scope)) attestation = 'stale_scope';
  else if (cardId && !artifact) attestation = 'artifact_unavailable';
  else if (cardId && artifact) {
    const body = buildTestRunAttestationBody({
      card: { cardId }, passed,
      summary: remoteVerificationSummary(
        passed ? 'attestation_summary_passed' : 'attestation_summary_failed',
        lang,
        exitCode,
        { spec: described },
      ),
      testsOutput: truncateTestsOutput(`${stdout}\n${stderr}`.trim()),
      sessionId: scope.sessionId, workspaceId: scope.workspaceId,
      idempotencyKey: attestationIdempotencyKey({ cardId, runId: companionRunId }),
      verificationArtifact: artifact,
    });
    attestation = await dispatchTestRunAttestation(attestationRuntimeWithUndeliveredNotice(context, scope), body);
  }
  const statusWord = hostCommandCopy(lang, passed ? 'statusWordPassed' : 'statusWordFailed');
  return {
    ok: passed,
    ...(attestation === 'undelivered' ? { code: 'attestation_undelivered' as const } : {}),
    message: attestation === 'delivered'
      ? hostCommandCopy(lang, 'remoteVerifyOutcomeDelivered', { status: statusWord, code: exitCode })
      : attestation === 'undelivered' ? ''
      : attestation === 'stale_scope' ? hostCommandCopy(lang, 'remoteVerifyOutcomeStale')
      : attestation === 'artifact_unavailable' ? hostCommandCopy(lang, 'remoteVerifyOutcomeArtifactUnavailable')
      : hostCommandCopy(lang, 'remoteVerifyOutcomeNoCard', { status: statusWord, code: exitCode }),
    data: { spec, exit_code: exitCode, passed, stdout, stderr, attestation },
  };
}


/**
 * Streaming + cancel registry for the webview-facing remote verification.
 * One active session at a time per window: starting a new run while one is
 * active is rejected instead of silently racing two processes.
 */
interface ActiveRemoteVerification {
  sessionId?: string;
  signal: { aborted: boolean };
}
let activeRemoteVerification: ActiveRemoteVerification | undefined;

const PYTESTABLE_EXTENSIONS = new Set(['.py']);
const TS_VERIFY_EXTENSIONS = new Set(['.ts', '.tsx']);
const JS_VERIFY_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs']);

/** Localized one-line outcome summaries for streaming remote verification. */
type RemoteVerificationSummaryKind =
  | 'passed' | 'failed' | 'timed_out' | 'cancelled' | 'interrupted'
  | 'artifact_unavailable' | 'attestation_undelivered'
  | 'attestation_summary_passed' | 'attestation_summary_failed'
  | 'remote_attestation_summary_passed' | 'remote_attestation_summary_failed';

const REMOTE_VERIFICATION_SUMMARY_COPY: Record<
  ComposerLanguage,
  Record<RemoteVerificationSummaryKind, string>
> = {
  'zh-CN': {
    artifact_unavailable: '运行已完成，但文件或哈希未确认；没有记录验证证据。',
    attestation_undelivered: '运行已完成 (exit {exit})，但训练结果回传失败，未记录验证证据。',
    passed: '已验证通过 (exit {exit})',
    failed: '已验证未通过 (exit {exit})',
    timed_out: '远程验证超时,执行结果未知。',
    cancelled: '远程验证已停止,执行结果未知。',
    interrupted: '远程验证已中断,执行结果未知。',
    attestation_summary_passed: '远程验证通过：{spec} (exit {exit})',
    attestation_summary_failed: '远程验证未通过：{spec} (exit {exit})',
    remote_attestation_summary_passed: '远程验证在 {remote} 上通过：{file} (exit {exit})',
    remote_attestation_summary_failed: '远程验证在 {remote} 上未通过：{file} (exit {exit})',
  },
  'en-US': {
    artifact_unavailable: 'The run completed, but the artifact or hash could not be confirmed; no verification evidence was recorded.',
    attestation_undelivered: 'The run finished (exit {exit}), but recording training verification evidence failed.',
    passed: 'Verification passed (exit {exit})',
    failed: 'Verification failed (exit {exit})',
    timed_out: 'The remote verification timed out; its outcome is unknown.',
    cancelled: 'The remote verification was stopped; its outcome is unknown.',
    interrupted: 'The remote verification was interrupted; its outcome is unknown.',
    attestation_summary_passed: 'Remote verify passed: {spec} (exit {exit})',
    attestation_summary_failed: 'Remote verify failed: {spec} (exit {exit})',
    remote_attestation_summary_passed: 'Remote verify passed on {remote}: {file} (exit {exit})',
    remote_attestation_summary_failed: 'Remote verify failed on {remote}: {file} (exit {exit})',
  },
  'es-ES': {
    artifact_unavailable: 'La ejecución terminó, pero no se pudo confirmar el archivo o su hash; no se registró evidencia de verificación.',
    attestation_undelivered: 'La ejecución terminó (exit {exit}), pero falló el registro de evidencia de verificación.',
    passed: 'Verificado como superado (exit {exit})',
    failed: 'Verificado como fallido (exit {exit})',
    timed_out: 'La verificación remota agotó el tiempo; su resultado es desconocido.',
    cancelled: 'La verificación remota se detuvo; su resultado es desconocido.',
    interrupted: 'La verificación remota se interrumpió; su resultado es desconocido.',
    attestation_summary_passed: 'Verificación remota aprobada: {spec} (exit {exit})',
    attestation_summary_failed: 'Verificación remota reprobada: {spec} (exit {exit})',
    remote_attestation_summary_passed: 'Verificación remota aprobada en {remote}: {file} (exit {exit})',
    remote_attestation_summary_failed: 'Verificación remota reprovada en {remote}: {file} (exit {exit})',
  },
  'fr-FR': {
    artifact_unavailable: 'L’exécution est terminée, mais le fichier ou son empreinte n’a pas pu être confirmé ; aucune preuve de vérification n’a été enregistrée.',
    attestation_undelivered: 'L’exécution est terminée (exit {exit}), mais l’enregistrement de la preuve de vérification a échoué.',
    passed: 'Vérifié : réussi (exit {exit})',
    failed: 'Vérifié : échoué (exit {exit})',
    timed_out: 'La vérification distante a expiré ; son résultat est inconnu.',
    cancelled: 'La vérification distante a été arrêtée ; son résultat est inconnu.',
    interrupted: 'La vérification distante a été interrompue ; son résultat est inconnu.',
    attestation_summary_passed: 'Vérification distante réussie : {spec} (exit {exit})',
    attestation_summary_failed: 'Vérification distante échouée : {spec} (exit {exit})',
    remote_attestation_summary_passed: 'Vérification distante réussie sur {remote} : {file} (exit {exit})',
    remote_attestation_summary_failed: 'Vérification distante échouée sur {remote} : {file} (exit {exit})',
  },
  'de-DE': {
    artifact_unavailable: 'Der Lauf ist beendet, aber Datei oder Hash konnten nicht bestätigt werden; es wurde kein Verifizierungsnachweis gespeichert.',
    attestation_undelivered: 'Der Lauf ist beendet (exit {exit}), aber der Verifizierungsnachweis konnte nicht gespeichert werden.',
    passed: 'Verifiziert: bestanden (exit {exit})',
    failed: 'Verifiziert: fehlgeschlagen (exit {exit})',
    timed_out: 'Die Remote-Verifizierung hat Zeitüberschreitung; das Ergebnis ist unbekannt.',
    cancelled: 'Die Remote-Verifizierung wurde gestoppt; das Ergebnis ist unbekannt.',
    interrupted: 'Die Remote-Verifizierung wurde unterbrochen; das Ergebnis ist unbekannt.',
    attestation_summary_passed: 'Remote-Verifizierung bestanden: {spec} (exit {exit})',
    attestation_summary_failed: 'Remote-Verifizierung fehlgeschlagen: {spec} (exit {exit})',
    remote_attestation_summary_passed: 'Remote-Verifizierung bestanden auf {remote}: {file} (exit {exit})',
    remote_attestation_summary_failed: 'Remote-Verifizierung fehlgeschlagen auf {remote}: {file} (exit {exit})',
  },
  'ja-JP': {
    artifact_unavailable: '実行は完了しましたが、ファイルまたはハッシュを確認できず、検証証拠は記録されませんでした。',
    attestation_undelivered: '実行は完了しました (exit {exit}) が、検証証拠の記録に失敗しました。',
    passed: '検証をパスしました (exit {exit})',
    failed: '検証はパスしませんでした (exit {exit})',
    timed_out: 'リモート検証がタイムアウトし、結果は不明です。',
    cancelled: 'リモート検証は停止され、結果は不明です。',
    interrupted: 'リモート検証は中断され、結果は不明です。',
    attestation_summary_passed: 'リモート検証が合格しました: {spec} (exit {exit})',
    attestation_summary_failed: 'リモート検証が不合格でした: {spec} (exit {exit})',
    remote_attestation_summary_passed: 'リモート検証が {remote} で合格しました: {file} (exit {exit})',
    remote_attestation_summary_failed: 'リモート検証が {remote} で不合格でした: {file} (exit {exit})',
  },
  'ko-KR': {
    artifact_unavailable: '실행은 완료되었지만 파일 또는 해시를 확인하지 못해 검증 증거가 기록되지 않았습니다.',
    attestation_undelivered: '실행이 완료되었으나 (exit {exit}), 검증 증거 기록에 실패했습니다.',
    passed: '검증 통과 (exit {exit})',
    failed: '검증 실패 (exit {exit})',
    timed_out: '원격 검증이 시간 초과되어 결과를 알 수 없습니다.',
    cancelled: '원격 검증이 중지되어 결과를 알 수 없습니다.',
    interrupted: '원격 검증이 중단되어 결과를 알 수 없습니다.',
    attestation_summary_passed: '원격 검증이 통과했습니다: {spec} (exit {exit})',
    attestation_summary_failed: '원격 검증이 실패했습니다: {spec} (exit {exit})',
    remote_attestation_summary_passed: '원격 검증이 {remote}에서 통과했습니다: {file} (exit {exit})',
    remote_attestation_summary_failed: '원격 검증이 {remote}에서 실패했습니다: {file} (exit {exit})',
  },
  'pt-BR': {
    artifact_unavailable: 'A execução terminou, mas o arquivo ou hash não pôde ser confirmado; nenhuma evidência de verificação foi registrada.',
    attestation_undelivered: 'A execução terminou (exit {exit}), mas falhou ao registrar a evidência de verificação.',
    passed: 'Verificado como aprovado (exit {exit})',
    failed: 'Verificado como reprovado (exit {exit})',
    timed_out: 'A verificação remota excedeu o tempo; o resultado é desconhecido.',
    cancelled: 'A verificação remota foi cancelada; o resultado é desconhecido.',
    interrupted: 'A verificação remota foi interrompida; o resultado é desconhecido.',
    attestation_summary_passed: 'Verificação remota aprovada: {spec} (exit {exit})',
    attestation_summary_failed: 'Verificação remota reprovada: {spec} (exit {exit})',
    remote_attestation_summary_passed: 'Verificação remota aprovada em {remote}: {file} (exit {exit})',
    remote_attestation_summary_failed: 'Verificação remota reprovada em {remote}: {file} (exit {exit})',
  },
};

function remoteVerificationSummary(
  kind: RemoteVerificationSummaryKind,
  language: ComposerLanguage | undefined,
  exitCode?: number | null,
  params?: Record<string, string | number>,
): string {
  const table = REMOTE_VERIFICATION_SUMMARY_COPY[language ?? 'en-US'] ?? REMOTE_VERIFICATION_SUMMARY_COPY['en-US'];
  const values: Record<string, string | number> = { exit: exitCode ?? '?', ...(params ?? {}) };
  let text = table[kind];
  for (const [name, value] of Object.entries(values)) {
    text = text.split(`{${name}}`).join(String(value));
  }
  return text;
}

/** Workspace response language for host-posted summaries. */
function remoteVerificationLanguage(context: CommandContext, payload?: unknown): ComposerLanguage {
  const explicit =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>).responseLanguage : undefined;
  return resolveHostCommandLanguage(context, explicit);
}

function buildActiveFileVerificationSpec(
  activeFile: { fsPath: string; path?: string; cwd?: string; languageId?: string },
): RemoteProcessSpec | undefined {
  const targetPath = activeFile.path || activeFile.fsPath;
  const normalized = targetPath.replace(/\\/g, '/');
  const extension = path.posix.extname(normalized).toLowerCase();
  const baseCwd = activeFile.cwd ? { cwd: activeFile.cwd } : {};
  if (PYTESTABLE_EXTENSIONS.has(extension)) {
    return { executable: 'python', args: ['-m', 'pytest', targetPath, '-q', '--no-header'], ...baseCwd, timeout_ms: 10 * 60_000 };
  }
  if (TS_VERIFY_EXTENSIONS.has(extension)) {
    return { executable: 'tsc', args: ['--noEmit'], ...baseCwd, timeout_ms: 5 * 60_000 };
  }
  if (JS_VERIFY_EXTENSIONS.has(extension)) {
    const isTestFile = /\.(?:test|spec)\.[cm]?jsx?$/i.test(normalized);
    return { executable: 'node', args: [isTestFile ? '--test' : '--check', targetPath], ...baseCwd, timeout_ms: 5 * 60_000 };
  }
  return undefined;
}

export async function remoteVerifyActiveFileCommand(context: CommandContext, payload?: unknown): Promise<CommandExecutionResult> {
  const workspace = context.getHostState().workspace;
  const scope = captureVerificationScope(context);
  const language = remoteVerificationLanguage(context, payload);
  if (payload && typeof payload === 'object' && Object.prototype.hasOwnProperty.call(payload, 'expectedCardId')) {
    const expectedCardId = (payload as Record<string, unknown>).expectedCardId;
    if (typeof expectedCardId !== 'string' || !expectedCardId.trim() || expectedCardId.trim() !== scope.cardId) {
      return { ok: false, code: 'training_verification_target_mismatch', message: '' };
    }
  }
  const editor = resolveUsableTextEditor(context.trustGuard);
  if (!workspace.isRemoteWorkspace && !workspace.remoteName) return { ok: false,
    message: hostCommandCopy(language, 'remoteVerifyWindowRequired') };
  if (!(await context.trustGuard.ensureTrusted('run remote verification'))) return { ok: false,
    message: hostCommandCopy(language, 'remoteVerifyTrustRequired') };
  if (activeRemoteVerification) return { ok: false,
    message: hostCommandCopy(language, 'remoteVerifyAlreadyRunning') };
  if (!editor) return { ok: false, message: hostCommandCopy(language, 'remoteVerifyOpenFileFirst') };
  const targetFolder = vscode.workspace?.getWorkspaceFolder?.(editor.document.uri);
  const spec = buildActiveFileVerificationSpec({
    fsPath: editor.document.uri.fsPath,
    path: editor.document.uri.path,
    cwd: targetFolder?.uri.toString(),
  });
  if (!spec) return { ok: false, message: hostCommandCopy(language, 'remoteVerifyPythonOnly') };
  const verificationFileName = path.posix.basename(editor.document.uri.path || editor.document.uri.fsPath);

  // Reserve before any further await; onStart can arrive much later than the user's second click.
  const run: ActiveRemoteVerification = { signal: { aborted: false } };
  activeRemoteVerification = run;
  let capabilities;
  try { capabilities = await context.workspaceGateway.capabilities(); }
  catch (error) {
    if (activeRemoteVerification === run) activeRemoteVerification = undefined;
    context.outputChannel.appendLine(`[remote] capabilities unavailable: ${error instanceof Error ? error.name : 'Request failed'}`);
    return { ok: false, message: hostCommandCopy(language, 'remoteVerifyCompanionReconnect') };
  }
  if (!capabilities.companionAvailable || !capabilities.verify || !verificationScopeIsCurrent(context, scope)) {
    if (activeRemoteVerification === run) activeRemoteVerification = undefined;
    return { ok: false, message: hostCommandCopy(language, 'remoteVerifyCompanionNotInWorkspace') };
  }
  try { await assertRemoteVerificationFileScope(context, editor.document.uri); }
  catch {
    if (activeRemoteVerification === run) activeRemoteVerification = undefined;
    return { ok: false, message: hostCommandCopy(language, 'remoteVerifyFileOutsideProject') };
  }
  let captured: CapturedRemoteArtifact | undefined;
  try {
    const environment = await context.workspaceGateway.environment(targetFolder?.uri);
    if (spec.executable === 'python') {
      spec.executable = environment.os === 'win32' ? 'python' : 'python3';
    }
    if (scope.cardId) captured = await captureRemoteVerificationArtifact(context, editor.document.uri);
  } catch {
    context.outputChannel.appendLine('[remote] remote environment or artifact unavailable; trusted evidence requires a stable hash.');
  }
  if (!verificationScopeIsCurrent(context, scope) || run.signal.aborted) {
    if (activeRemoteVerification === run) activeRemoteVerification = undefined;
    return { ok: false, message: hostCommandCopy(language, 'remoteVerifyCancelledBeforeStart') };
  }
  const post = (message: HostMessage) => {
    if (verificationScopeIsCurrent(context, scope)) void context.workbench.postMessage(message);
  };
  void context.workspaceGateway.runVerification(spec, {
    signal: run.signal,
    onStart: session => {
      run.sessionId = session.session_id;
      post({ type: 'remoteVerification/started', payload: { sessionId: session.session_id,
        ...(scope.cardId ? { cardId: scope.cardId } : {}),
        spec: { executable: spec.executable, args: spec.args } } });
    },
    onChunk: chunk => {
      if (run.sessionId) post({ type: 'remoteVerification/stream', payload: {
        sessionId: run.sessionId, ...(scope.cardId ? { cardId: scope.cardId } : {}), stream: chunk.stream, text: chunk.text } });
    },
  }).then(async verification => {
    const completed = verification.state === 'completed' && typeof verification.exit_code === 'number';
    const exitCode = completed ? verification.exit_code : null;
    const passed = completed && verification.result === 'passed' && exitCode === 0;
    let delivery: 'delivered' | 'undelivered' | 'not_requested' = 'not_requested';
    if (scope.cardId && completed && verificationScopeIsCurrent(context, scope)) {
      let artifact: RemoteVerificationArtifact | undefined;
      try { artifact = await finishRemoteVerificationArtifact(context, captured, run.sessionId ?? '', verification); }
      catch { context.outputChannel.appendLine('[remote] remote artifact hash unavailable after verification; no evidence was recorded.'); }
      if (artifact && verificationScopeIsCurrent(context, scope)) {
      const body = buildTestRunAttestationBody({ card: { cardId: scope.cardId }, passed,
        summary: remoteVerificationSummary(
          passed ? 'remote_attestation_summary_passed' : 'remote_attestation_summary_failed',
          language,
          exitCode,
          { remote: workspace.remoteName ?? 'remote', file: verificationFileName },
        ),
        testsOutput: truncateTestsOutput(`${verification.stdout}\n${verification.stderr}`.trim()),
        sessionId: scope.sessionId, workspaceId: scope.workspaceId,
        idempotencyKey: attestationIdempotencyKey({ cardId: scope.cardId, runId: run.sessionId ?? '' }),
        verificationArtifact: artifact,
      });
      delivery = await dispatchTestRunAttestation(attestationRuntimeWithUndeliveredNotice(context, scope), body);
      }
    }
    // The webview accepts only terminal states. A run that resolved without one
    // has no outcome evidence, so report the connection as lost instead of
    // posting a frame the workbench schema would drop and leave the card running.
    const state = verification.state === 'running' || (verification.state === 'completed' && !completed)
      ? 'connection_lost' : verification.state;
    const summary = completed
      ? remoteVerificationSummary(
          scope.cardId && delivery === 'not_requested'
            ? 'artifact_unavailable'
            : scope.cardId && delivery === 'undelivered'
              ? 'attestation_undelivered'
              : passed
                ? 'passed'
                : 'failed',
          language,
          exitCode,
        )
      : remoteVerificationSummary(
          state === 'timed_out' ? 'timed_out' : state === 'cancelled' ? 'cancelled' : 'interrupted',
          language,
        );
    post({ type: 'remoteVerification/finished', payload: { sessionId: run.sessionId ?? '', state,
      ...(scope.cardId ? { cardId: scope.cardId } : {}),
      exitCode, ...(completed ? { passed } : {}), summary } });
  }).catch(error => {
    context.outputChannel.appendLine(`[remote] verification interrupted: ${error instanceof Error ? error.name : 'Request failed'}`);
    post({ type: 'remoteVerification/finished', payload: { sessionId: run.sessionId ?? '',
      ...(scope.cardId ? { cardId: scope.cardId } : {}),
      state: 'connection_lost', exitCode: null, summary: remoteVerificationSummary('interrupted', language) } });
  }).finally(() => { if (activeRemoteVerification === run) activeRemoteVerification = undefined; });
  return { ok: true, message: hostCommandCopy(language, 'remoteVerifyStarting', { remote: workspace.remoteName ?? 'remote' }) };
}

export async function remoteVerifyCancelCommand(context: CommandContext): Promise<CommandExecutionResult> {
  if (activeRemoteVerification) activeRemoteVerification.signal.aborted = true;
  return { ok: true, message: hostCommandCopy(resolveHostCommandLanguage(context), 'remoteVerifyStopRequested') };
}


/**
 * One-shot companion install-state query for the Settings panel. User
 * initiated (the panel asks when it becomes visible); no background polling.
 */
export async function remoteCompanionStateCommand(
  context: CommandContext,
): Promise<CommandExecutionResult> {
  const workspace = context.getHostState().workspace;
  const remoteName = workspace.remoteName;
  let capabilities;
  try {
    capabilities = await context.workspaceGateway.capabilities();
  } catch {
    capabilities = undefined;
  }
  const state = deriveCompanionInstallState({
    capabilities: capabilities
      ? {
          protocol_version: (capabilities.protocolVersion ?? 0) as 2,
          available: Boolean(capabilities.companionAvailable),
          capabilities: {
            stat: Boolean(capabilities.stat),
            read_file: Boolean(capabilities.read),
            list_directory: Boolean(capabilities.list),
            find_files: Boolean(capabilities.find),
            search_text: Boolean(capabilities.search),
            hash_artifact: Boolean(capabilities.hash),
            diagnostics: Boolean(capabilities.diagnostics),
            environment: Boolean(capabilities.environment),
            verify: Boolean(capabilities.verify),
          },
        }
      : undefined,
    connectionLost: false,
  });
  return {
    ok: true,
    message: hostCommandCopy(resolveHostCommandLanguage(context), 'remoteCompanionStateReport', { state }),
    data: { state, remoteName },
  };
}
