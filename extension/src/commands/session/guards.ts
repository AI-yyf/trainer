import type { CommandContext } from "../../core/commandContext";
import { trainerSessionBlockReason } from "../../core/runtimeRehydration";
import { canConverseBeforeAdmission } from "../../../../shared/src/workspaceAuthority";
import type { CommandExecutionResult, ProviderConfig } from "../../core/types";
import { getRuntimeWorkspaceId } from "../workspaceContext";
import { describeProviderImageInputState, describeProviderSendState, providerBaseUrlIsLocalService, providerTransportIsConfigured } from "../../../../shared/src/providerStatus";
import { normalizeProviderProtocol, providerProtocolFamily, sameProviderRequestIdentity } from "../../../../shared/src/providerProtocols";
import { stripHostLastTestSecrets } from "../../../../shared/src/hostLastTestGovernance";
import { evaluateProviderModelPolicy, type ProviderModelPolicyEvaluation } from "../../../../shared/src/providerModelPolicy";
import { normalizeTrainerStreamingState, normalizeTurnMemoryUpdates, type TrainerStreamingState } from "../../../../shared/src/protocol";
import { normalizeLatestTokenUsage } from "../../../../shared/src/snapshotMapper";
import { operationReliabilityLooksSuccessful, readOperationReliability, type OperationReliabilityOutcome, type OperationReliabilityPhase } from "../../../../shared/src/operationReliabilityGovernance";
import { isComposerLanguage, type ComposerLanguage } from "../../../../shared/src/types";
import { sanitizeErrorSurfaceText } from "../../../../shared/src/errorSurfaceSanitizer";
import { normalizeProviderCapabilityTruth } from "../../../../shared/src/providerTest";
import { invalidateActiveTrainingCardStream } from "../trainingCommands";
import { sessionHostActionPhrase, sessionHostCopy } from "./sessionHostCopy";
import type { ProviderSendConfig, ProviderFailureMeta, StreamAgentCompletionMeta, SidecarFailureShape, FriendlyStreamFailureCategory } from "./contextPayload";

export const activeCoachStreamContexts = new WeakSet<CommandContext>();

export type ActiveCoachStream = {
  messageId: string;
  abortController: AbortController;
  sidecarPort: number;
  generation: number;
};

export const activeCoachStreams = new WeakMap<CommandContext, ActiveCoachStream>();

export function hasActiveCoachStream(context: CommandContext): boolean {
  return activeCoachStreamContexts.has(context) || activeCoachStreams.has(context);
}

export const streamGenerations = new WeakMap<CommandContext, number>();

export function nextStreamGeneration(context: CommandContext): number {
  const generation = (streamGenerations.get(context) ?? 0) + 1;
  streamGenerations.set(context, generation);
  return generation;
}

export function isCurrentCoachStream(
  context: CommandContext,
  stream: ActiveCoachStream,
): boolean {
  return (
    streamGenerations.get(context) === stream.generation &&
    activeCoachStreams.get(context) === stream &&
    !stream.abortController.signal.aborted
  );
}

export function isWorkspaceInvalidatedCoachStream(
  context: CommandContext,
  stream: ActiveCoachStream,
): boolean {
  return (
    streamGenerations.get(context) !== stream.generation ||
    activeCoachStreams.get(context) !== stream
  );
}

/**
 * Invalidates active Trainer SSE streams before workspace/session switches or
 * deletion, and clears local streaming state so a failed switch never locks the composer.
 */
export async function invalidateActiveTrainerStreams(
  context: CommandContext,
  options?: { awaitCancel?: boolean; resetStreamingState?: boolean },
): Promise<void> {
  nextStreamGeneration(context);

  const activeCoach = activeCoachStreams.get(context);
  activeCoachStreamContexts.delete(context);
  let cancelPromise: Promise<unknown> | undefined;
  if (activeCoach) {
    activeCoachStreams.delete(context);
    activeCoach.abortController.abort();
    cancelPromise = context.sidecarClient
      .postJson(activeCoach.sidecarPort, '/v1/coach/stream/control', { op: 'cancel', stream_id: activeCoach.messageId }, { timeoutMs: options?.awaitCancel ? 1500 : 2000 })
      .catch(() => undefined);
  }
  if (options?.resetStreamingState && (activeCoach || currentStreamingState(context).isStreaming)) {
    await updateStreamingState(context, (state) => ({
      ...state,
      isStreaming: false,
      streamError: undefined,
      completionStopReason: state.isStreaming ? 'cancelled' : state.completionStopReason,
    }));
  }
  if (options?.awaitCancel && cancelPromise) {
    await cancelPromise;
  }

  invalidateActiveTrainingCardStream(context);
}

export function trainerWorkspaceSessionGate(
  context: CommandContext,
  conversationPayload?: unknown,
): CommandExecutionResult | undefined {
  if (canConverseBeforeAdmission(context.getHostState().bootstrap.memory?.workspace?.trainerWorkspace?.status, conversationPayload)) return undefined;
  const blockReason = trainerSessionBlockReason(context);
  return blockReason ? { ok: false, message: blockReason } : undefined;
}

function providerSendGuard(
  context: CommandContext,
  providerConfig?: ProviderSendConfig,
  apiKey?: string,
  responseLanguage?: string,
): { blocked: boolean; message?: string } {
  const language = resolveProviderGuardLanguage(context, responseLanguage);
  if (providerConfig) {
    const modelPolicy = evaluateProviderModelPolicy(providerConfig.model, providerConfig);
    if (!modelPolicy.allowed) {
      return {
        blocked: true,
        message: providerModelPolicySendGuardMessage(modelPolicy, language),
      };
    }
  }

  const currentView = context.getHostState().bootstrap.providerConfig;
  const hasCurrentProviderShape =
    currentView.configured !== undefined ||
    currentView.apiKeyConfigured !== undefined ||
    currentView.modelListStatus !== undefined ||
    Boolean(currentView.name || currentView.baseUrl || currentView.model);
  const provider =
    hasCurrentProviderShape
      ? {
          ...currentView,
          configured: providerTransportIsConfigured({
            name: currentView.name ?? providerConfig?.name,
            baseUrl: currentView.baseUrl ?? providerConfig?.baseUrl,
            model: currentView.model ?? providerConfig?.model,
          }),
          apiKeyConfigured:
            currentView.apiKeyConfigured ??
            (providerUsesWorkspaceSecret(providerConfig) || Boolean(apiKey?.trim())),
          model: currentView.model ?? providerConfig?.model ?? '',
          availableModels: currentView.availableModels ?? [],
          modelListStatus: currentView.modelListStatus ?? 'idle',
        }
      : {
          name: currentView.name ?? providerConfig?.name,
          baseUrl: currentView.baseUrl ?? providerConfig?.baseUrl,
          configured: providerTransportIsConfigured({
            name: currentView.name ?? providerConfig?.name,
            baseUrl: currentView.baseUrl ?? providerConfig?.baseUrl,
            model: currentView.model ?? providerConfig?.model,
          }),
          apiKeyConfigured:
            providerUsesWorkspaceSecret(providerConfig) || Boolean(apiKey?.trim()),
          model: currentView.model ?? providerConfig?.model ?? '',
          resolvedModel: currentView.resolvedModel ?? providerConfig?.model,
          availableModels: currentView.availableModels ?? [],
          modelListStatus: currentView.modelListStatus ?? 'idle',
          modelListDetail: currentView.modelListDetail,
          modelErrorCategory: currentView.modelErrorCategory,
          modelRetryable: currentView.modelRetryable,
          lastTestResult: currentView.lastTestResult,
        };
  const sendState = describeProviderSendState(
    provider,
    language,
  );

  // P0 send semantics: a blocked send state means required configuration is
  // missing (or the operation lacks permission). Test history and model-list
  // states are diagnostics — the real request is its own proof, and its
  // failures are surfaced in the conversation (request_failed).
  if (sendState.blocked) {
    return {
      blocked: true,
      message: sendState.reason,
    };
  }

  return {
    blocked: false,
    message: sendState.reason,
  };
}

function providerModelPolicySendGuardMessage(
  evaluation: ProviderModelPolicyEvaluation,
  language: ComposerLanguage,
): string {
  if (evaluation.reason === 'allowed') {
    return 'This connection is ready to send.';
  }

  const model = evaluation.model || 'the current model';
  const messages: Record<
    Exclude<ProviderModelPolicyEvaluation['reason'], 'allowed'>,
    Record<ComposerLanguage, string>
  > = {
    empty: {
      'zh-CN': '这个连接还没有选择模型。请到“设置”中选择一个模型后再发送。',
      'en-US': 'This connection does not have a model selected yet. Open Settings and choose one before sending.',
      'es-ES': 'Esta conexión todavía no tiene un modelo seleccionado. Abre Configuración y elige uno antes de enviar.',
      'fr-FR': 'Cette connexion n’a pas encore de modèle sélectionné. Ouvrez les paramètres et choisissez-en un avant d’envoyer.',
      'de-DE': 'Für diese Verbindung ist noch kein Modell ausgewählt. Öffne die Einstellungen und wähle vor dem Senden eines aus.',
      'ja-JP': 'この接続にはまだモデルが選ばれていません。送信する前に設定でモデルを選んでください。',
      'ko-KR': '이 연결에는 아직 선택된 모델이 없습니다. 보내기 전에 설정에서 모델을 선택하세요.',
      'pt-BR': 'Esta conexão ainda não tem um modelo selecionado. Abra Configurações e escolha um antes de enviar.',
    },
    denied: {
      'zh-CN': `当前模型“${model}”已被这个连接禁用。请到“设置”中选择其他模型后再发送。`,
      'en-US': `The current model, “${model}”, is blocked for this connection. Open Settings and choose another model before sending.`,
      'es-ES': `El modelo actual, “${model}”, está bloqueado para esta conexión. Abre Configuración y elige otro modelo antes de enviar.`,
      'fr-FR': `Le modèle actuel, « ${model} », est bloqué pour cette connexion. Ouvrez les paramètres et choisissez un autre modèle avant d’envoyer.`,
      'de-DE': `Das aktuelle Modell „${model}“ ist für diese Verbindung gesperrt. Öffne die Einstellungen und wähle vor dem Senden ein anderes Modell aus.`,
      'ja-JP': `現在のモデル「${model}」はこの接続では使えません。送信する前に設定で別のモデルを選んでください。`,
      'ko-KR': `현재 모델 “${model}”은(는) 이 연결에서 사용할 수 없습니다. 보내기 전에 설정에서 다른 모델을 선택하세요.`,
      'pt-BR': `O modelo atual, “${model}”, está bloqueado para esta conexão. Abra Configurações e escolha outro modelo antes de enviar.`,
    },
    not_allowed: {
      'zh-CN': `当前模型“${model}”不在这个连接允许使用的模型列表中。请到“设置”中选择允许的模型后再发送。`,
      'en-US': `The current model, “${model}”, is not enabled for this connection. Open Settings and choose a model from the allowed list before sending.`,
      'es-ES': `El modelo actual, “${model}”, no está habilitado para esta conexión. Abre Configuración y elige un modelo de la lista permitida antes de enviar.`,
      'fr-FR': `Le modèle actuel, « ${model} », n’est pas activé pour cette connexion. Ouvrez les paramètres et choisissez un modèle de la liste autorisée avant d’envoyer.`,
      'de-DE': `Das aktuelle Modell „${model}“ ist für diese Verbindung nicht freigegeben. Öffne die Einstellungen und wähle vor dem Senden ein Modell aus der erlaubten Liste.`,
      'ja-JP': `現在のモデル「${model}」はこの接続では許可されていません。送信する前に設定で許可されたモデルを選んでください。`,
      'ko-KR': `현재 모델 “${model}”은(는) 이 연결에서 허용되지 않았습니다. 보내기 전에 설정에서 허용된 모델을 선택하세요.`,
      'pt-BR': `O modelo atual, “${model}”, não está habilitado para esta conexão. Abra Configurações e escolha um modelo da lista permitida antes de enviar.`,
    },
  };
  return messages[evaluation.reason][language];
}

export function providerImageInputGuard(
  context: CommandContext,
  providerConfig?: {
    model?: string;
    credentialMode?: string;
    protocol?: ProviderConfig['protocol'];
    capabilities?: {
      vision?: boolean;
      tools?: boolean;
    };
  },
  apiKey?: string,
  responseLanguage?: string,
): { blocked: boolean; message?: string } {
  const currentView = context.getHostState().bootstrap.providerConfig;
  const hasCurrentProviderShape =
    currentView.configured !== undefined ||
    currentView.apiKeyConfigured !== undefined ||
    currentView.modelListStatus !== undefined ||
    Boolean(currentView.name || currentView.baseUrl || currentView.model);
  const provider =
    hasCurrentProviderShape
      ? {
          ...currentView,
          configured: providerTransportIsConfigured({
            name: currentView.name,
            baseUrl: currentView.baseUrl,
            model: currentView.model ?? providerConfig?.model,
          }),
          apiKeyConfigured:
            currentView.apiKeyConfigured ??
            (providerUsesWorkspaceSecret(providerConfig) || Boolean(apiKey?.trim())),
          model: currentView.model ?? providerConfig?.model ?? '',
          availableModels: currentView.availableModels ?? [],
          modelListStatus: currentView.modelListStatus ?? 'idle',
          capabilities: currentView.capabilities ?? providerConfig?.capabilities,
        }
      : {
          configured: providerTransportIsConfigured({
            name: currentView.name,
            baseUrl: currentView.baseUrl,
            model: providerConfig?.model ?? currentView.model,
          }),
          apiKeyConfigured:
            providerUsesWorkspaceSecret(providerConfig) || Boolean(apiKey?.trim()),
          model: providerConfig?.model ?? '',
          resolvedModel: currentView.resolvedModel ?? providerConfig?.model,
          availableModels: currentView.availableModels ?? [],
          modelListStatus: currentView.modelListStatus ?? 'idle',
          modelListDetail: currentView.modelListDetail,
          modelErrorCategory: currentView.modelErrorCategory,
          modelRetryable: currentView.modelRetryable,
          protocol: currentView.protocol ?? providerConfig?.protocol,
          capabilities: currentView.capabilities ?? providerConfig?.capabilities,
        };
  const imageState = describeProviderImageInputState(
    provider,
    resolveProviderGuardLanguage(context, responseLanguage),
  );
  return {
    blocked: !imageState.supported,
    message: imageState.reason ?? imageState.detail,
  };
}

export function resolveProviderGuardLanguage(
  context: CommandContext,
  responseLanguage?: string,
): ComposerLanguage {
  if (isComposerLanguage(responseLanguage)) {
    return responseLanguage;
  }

  const workspaceLanguage = context.getHostState().bootstrap.memory.workspace?.responseLanguage;
  return isComposerLanguage(workspaceLanguage) ? workspaceLanguage : 'en-US';
}

export function streamAlreadyInProgressMessage(language: ComposerLanguage): string {
  const messages: Record<ComposerLanguage, string> = {
    'zh-CN': 'Trainer 正在处理上一条消息。等它结束后再发送。',
    'en-US': 'Trainer is still working on the previous message. Send the next one when it finishes.',
    'es-ES': 'Trainer sigue trabajando en el mensaje anterior. Envía el siguiente cuando termine.',
    'fr-FR': 'Trainer traite encore le message précédent. Envoyez le suivant une fois terminé.',
    'de-DE': 'Trainer bearbeitet noch die vorherige Nachricht. Sende die nächste, wenn sie fertig ist.',
    'ja-JP': 'Trainer は前のメッセージを処理中です。完了してから次のメッセージを送ってください。',
    'ko-KR': 'Trainer가 이전 메시지를 처리하고 있습니다. 완료된 뒤 다음 메시지를 보내세요.',
    'pt-BR': 'O Trainer ainda está trabalhando na mensagem anterior. Envie a próxima quando terminar.',
  };
  return messages[language];
}

export function frozenPlanGenerationMessage(language: ComposerLanguage): string {
  const messages: Record<ComposerLanguage, string> = {
    'zh-CN': '这条计划已冻结。先恢复为可编辑状态，再生成新的版本。',
    'en-US': 'This plan is frozen. Resume it before creating a new version.',
    'es-ES': 'Este plan esta congelado. Reanúdalo antes de crear una nueva versión.',
    'fr-FR': 'Ce plan est gelé. Reprenez-le avant de créer une nouvelle version.',
    'de-DE': 'Dieser Plan ist eingefroren. Setzen Sie ihn fort, bevor Sie eine neue Version erstellen.',
    'ja-JP': 'この計画は固定されています。新しい版を作る前に、再開してください。',
    'ko-KR': '이 계획은 고정되어 있습니다. 새 버전을 만들기 전에 다시 시작하세요.',
    'pt-BR': 'Este plano está congelado. Retome-o antes de criar uma nova versão.',
  };
  return messages[language];
}

export async function ensureCoachProviderReady(
  context: CommandContext,
  action: string,
  options?: {
    responseLanguage?: string;
  },
): Promise<CommandExecutionResult | undefined> {
  const language = resolveProviderGuardLanguage(context, options?.responseLanguage);
  const localizedAction = sessionHostActionPhrase(language, action);
  const providerConfig = context.providerStore.getConfig();
  const apiKey = await context.providerStore.getApiKey();
  if (!providerConfig) {
    return {
      ok: false,
      message: sessionHostCopy(language, 'providerReadyNeeded', { action: localizedAction }),
    };
  }

  if (
    !providerUsesWorkspaceSecret(providerConfig) &&
    !providerBaseUrlIsLocalService(providerConfig.baseUrl) &&
    !apiKey?.trim()
  ) {
    return {
      ok: false,
      message: sessionHostCopy(language, 'providerAndKeyReadyNeeded', { action: localizedAction }),
    };
  }

  // P0: no pre-send /provider/test preflight. A complete configuration sends
  // the real request directly; a real failure is classified and surfaced in
  // the conversation (request_failed) with recovery actions.
  const sendGuard = providerSendGuard(
    context,
    providerConfig,
    apiKey,
    options?.responseLanguage,
  );
  if (sendGuard.blocked) {
    return {
      ok: false,
      message: sendGuard.message ?? sessionHostCopy(language, 'providerStateNotReady', { action: localizedAction }),
    };
  }

  return undefined;
}

export function currentStreamingState(context: CommandContext): TrainerStreamingState {
  return normalizeTrainerStreamingState(context.getStreamingState());
}

export async function updateStreamingState(
  context: CommandContext,
  updater: (state: TrainerStreamingState) => TrainerStreamingState,
): Promise<TrainerStreamingState> {
  const next = updater(currentStreamingState(context));
  await context.setStreamingState(next);
  return next;
}

export function normalizeErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function userFacingErrorText(error: unknown, language?: string): string {
  return sanitizeErrorSurfaceText(normalizeErrorText(error), language);
}

/**
 * Read a sidecar HTTP failure structurally rather than with instanceof: the
 * extension ships one httpClient copy, but tests and bundled host variants can
 * load a second copy, and the status/detail are what the caller acts on.
 */
function sidecarFailureShape(error: unknown): SidecarFailureShape | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }
  const candidate = error as { statusCode?: unknown; metadata?: unknown; message?: unknown };
  if (typeof candidate.statusCode !== 'number') {
    return undefined;
  }
  return {
    statusCode: candidate.statusCode,
    metadata:
      candidate.metadata && typeof candidate.metadata === 'object'
        ? (candidate.metadata as Record<string, unknown>)
        : {},
    message: typeof candidate.message === 'string' ? candidate.message : '',
  };
}

/** Stable marker webview maps to local 8-lang live-plan gate copy (never raw sidecar prose). */
export function livePlanTaskGateCommandFailure(error: unknown): CommandExecutionResult | undefined {
  const failure = sidecarFailureShape(error);
  if (!failure || failure.statusCode !== 409) {
    return undefined;
  }
  const detail = `${failure.metadata.detail ?? ''} ${failure.message}`.toLowerCase();
  // Only live-plan leftover/no-live gates — not frozen-plan or other 409 conflicts.
  if (!/leftover-not-live|no live learning plan/.test(detail)) {
    return undefined;
  }
  const kind = /leftover/.test(detail) ? 'leftover' : 'no_live';
  return {
    ok: false,
    code: 'live_plan_task_gate',
    gateKind: kind,
    message: '',
  };
}

function extractStatusCode(detail: string): number | undefined {
  const match = detail.match(/\((\d{3})\)/);
  if (match) {
    const value = Number.parseInt(match[1] ?? '', 10);
    if (Number.isFinite(value)) {
      return value;
    }
  }
  const looseMatch = detail.match(/\b(401|403|408|429|500|502|503|504)\b/);
  if (looseMatch) {
    const value = Number.parseInt(looseMatch[1] ?? '', 10);
    if (Number.isFinite(value)) {
      return value;
    }
  }
  return undefined;
}

export function classifyProviderFailure(detail: string): ProviderFailureMeta {
  const normalized = detail.trim();
  const lowered = normalized.toLowerCase();
  const statusCode = extractStatusCode(normalized);

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /invalid[_\s-]?api[_\s-]?key|incorrect api key|unauthorized|forbidden|permission denied|not authorized|invalid_key_or_permission/.test(
      lowered,
    )
  ) {
    return {
      category: 'invalid_key_or_permission',
      statusCode: statusCode ?? (lowered.includes('403') ? 403 : 401),
      retryable: false,
      detail: normalized,
    };
  }

  if (
    /model_unsupported|unsupported model|model_not_found|does not exist.*model|not supported model/.test(
      lowered,
    )
  ) {
    return {
      category: 'model_unsupported',
      statusCode: statusCode ?? 400,
      retryable: false,
      detail: normalized,
    };
  }

  if (statusCode === 429 || /rate limit|too many requests/.test(lowered)) {
    return {
      category: 'rate_limit',
      statusCode: statusCode ?? 429,
      retryable: true,
      detail: normalized,
    };
  }

  if (statusCode === 408 || /timeout|timed out/.test(lowered)) {
    return {
      category: 'timeout',
      statusCode: statusCode ?? 408,
      retryable: true,
      detail: normalized,
    };
  }


  if (
    /empty_response|empty content|no final coaching reply content|reasoning-only content|final reply content/.test(
      lowered,
    )
  ) {
    return {
      category: 'empty_response',
      statusCode,
      retryable: false,
      detail: normalized,
    };
  }

  if (
    /network|connection refused|failed to fetch|name or service not known|sidecar request failed \(5\d{2}\)|could not reach the provider endpoint|econnrefused|enotfound/.test(
      lowered,
    )
  ) {
    return {
      category: 'network',
      statusCode,
      retryable: true,
      detail: normalized,
    };
  }

  if (/malformed response|invalid json|unexpected response/.test(lowered)) {
    return {
      category: 'malformed_response',
      statusCode,
      retryable: false,
      detail: normalized,
    };
  }

  return {
    detail: normalized,
    statusCode,
  };
}

export async function patchProviderFailureState(
  context: CommandContext,
  failure: ProviderFailureMeta,
  requestConfig?: ProviderConfig,
  requestApiKey?: string,
): Promise<void> {
  const providerConfig = requestConfig ?? context.providerStore.getConfig();
  if (requestConfig && !sameProviderRequestIdentity(requestConfig, context.providerStore.getConfig())) return;
  const apiKey = await context.providerStore.getApiKey();
  if (requestConfig && !sameProviderRequestIdentity(requestConfig, context.providerStore.getConfig())) return;
  if (requestApiKey !== undefined && apiKey?.trim() !== requestApiKey.trim()) return;
  const currentView = context.getHostState().bootstrap.providerConfig;

  if (!providerConfig) {
    return;
  }

  const cache = context.providerStore.getModelCache(providerConfig);
  const preserveModels =
    failure.category !== 'invalid_key_or_permission' &&
    failure.category !== 'model_unsupported' &&
    context.providerStore.isModelCacheFresh(cache) &&
    context.providerStore.isModelCacheCompatible(providerConfig, cache, apiKey);

  await context.providerStore.saveModelCache(providerConfig, {
    availableModels: preserveModels ? cache?.availableModels ?? [] : [],
    resolvedModel: preserveModels ? cache?.resolvedModel : undefined,
    lastError: failure.detail,
    lastErrorCategory: failure.category,
    lastStatusCode: failure.statusCode,
    retryable: failure.retryable,
    source: preserveModels ? 'cache' : 'live',
    apiKey,
  });
  if (!sameProviderRequestIdentity(providerConfig, context.providerStore.getConfig())) return;
  if (requestApiKey !== undefined && (await context.providerStore.getApiKey())?.trim() !== requestApiKey.trim()) return;

  await context.patchWorkbenchData({
    providerConfig: {
      ...currentView,
      configured: true,
      name: providerConfig.name,
      baseUrl: providerConfig.baseUrl,
      model: providerConfig.model,
      ...protocolPatch(providerConfig),
      apiKeyConfigured: true,
      capabilities: providerConfig.capabilities,
      availableModels: preserveModels ? cache?.availableModels ?? [] : [],
      resolvedModel: preserveModels ? cache?.resolvedModel : undefined,
      modelListStatus: 'error',
      modelListDetail: failure.detail,
      cacheFetchedAt: preserveModels ? cache?.fetchedAt : undefined,
      cacheExpiresAt: preserveModels ? cache?.expiresAt : undefined,
      cacheSource: preserveModels && cache ? 'cache' : 'live',
      modelErrorCategory: failure.category,
      modelStatusCode: failure.statusCode,
      modelRetryable: failure.retryable,
      lastTestResult: currentView.lastTestResult,
    },
  });
}

export function providerUsesWorkspaceSecret(
  providerConfig:
    | { credentialMode?: string }
    | undefined,
): boolean {
  return providerConfig?.credentialMode === 'workspace_secret';
}

function protocolPatch(providerConfig: Pick<ProviderConfig, 'protocol'>): {
  protocol?: ProviderConfig['protocol'];
  protocolFamily?: string;
} {
  const protocol = normalizeProviderProtocol(providerConfig.protocol);
  return {
    protocol,
    protocolFamily: providerProtocolFamily(protocol),
  };
}

export function buildCoachProviderRequestBody(
  context: CommandContext,
  providerConfig: { apiKeyRef?: string; credentialMode?: string } | undefined,
  apiKey: string | undefined,
): Record<string, unknown> {
  const lastTest = currentProviderLastTestResult(
    context,
    providerConfig as ProviderConfig | undefined,
  );
  const strippedLastTest =
    lastTest && typeof lastTest === 'object'
      ? stripHostLastTestSecrets({ ...(lastTest as unknown as Record<string, unknown>) })
      : undefined;
  return {
    workspace_id: getRuntimeWorkspaceId(context),
    api_key_ref: providerConfig?.apiKeyRef,
    api_key: apiKey,
    apiKey,
    last_test_result: strippedLastTest,
    lastTestResult: strippedLastTest,
  };
}

function currentProviderLastTestResult(
  context: CommandContext,
  _providerConfig: ProviderConfig | undefined,
) {
  return context.getHostState().bootstrap.providerConfig.lastTestResult;
}

function usableReplyFailureMessage(responseLanguage: ComposerLanguage = 'en-US'): string {
  const localized: Record<ComposerLanguage, string> = {
    'zh-CN': '这次没有收到可用回复。请检查连接后再试。',
    'en-US': 'No usable reply arrived this time. Check the connection and try again.',
    'es-ES': 'Esta vez no llego una respuesta util. Revisa la conexion e intentalo de nuevo.',
    'fr-FR': 'Aucune reponse exploitable n est arrivee cette fois. Verifiez la connexion, puis reessayez.',
    'de-DE': 'Dieses Mal ist keine nutzbare Antwort eingetroffen. Pruefen Sie die Verbindung und versuchen Sie es erneut.',
    'ja-JP': '今回は利用できる回答を受け取れませんでした。接続を確認して、もう一度試してください。',
    'ko-KR': '이번에는 사용할 수 있는 답변을 받지 못했습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
    'pt-BR': 'Nenhuma resposta utilizavel chegou desta vez. Verifique a conexao e tente novamente.',
  };
  return localized[responseLanguage];
}

const FRIENDLY_STREAM_FAILURE_MESSAGES: Record<
  FriendlyStreamFailureCategory,
  Record<ComposerLanguage, string>
> = {
  invalid_key_or_permission: {
    'zh-CN': '模型连接需要更新。请到“设置”检查 API key 和访问权限。',
    'en-US': 'This model connection needs an updated API key or permission.',
    'es-ES': 'Esta conexión necesita una API key o permisos actualizados.',
    'fr-FR': "Cette connexion a besoin d'une clé API ou d'une autorisation à jour.",
    'de-DE': 'Diese Verbindung braucht einen aktuellen API-Schlüssel oder die nötige Berechtigung.',
    'ja-JP': 'この接続には、有効な API キーまたはアクセス権が必要です。',
    'ko-KR': '이 연결에는 유효한 API 키 또는 접근 권한이 필요합니다.',
    'pt-BR': 'Esta conexão precisa de uma chave de API ou permissão atualizada.',
  },
  model_unsupported: {
    'zh-CN': '当前模型暂时不可用。请到“设置”选择可用模型。',
    'en-US': 'This model is not available on the current connection. Choose another model in Settings.',
    'es-ES': 'Este modelo no está disponible en la conexión actual. Elige otro modelo en Configuración.',
    'fr-FR': "Ce modèle n'est pas disponible avec cette connexion. Choisissez-en un autre dans les paramètres.",
    'de-DE': 'Dieses Modell ist in der aktuellen Verbindung nicht verfügbar. Wählen Sie in den Einstellungen ein anderes Modell.',
    'ja-JP': 'このモデルは現在の接続では使えません。設定で別のモデルを選んでください。',
    'ko-KR': '이 모델은 현재 연결에서 사용할 수 없습니다. 설정에서 다른 모델을 선택하세요.',
    'pt-BR': 'Este modelo não está disponível na conexão atual. Escolha outro modelo em Configurações.',
  },
  rate_limit: {
    'zh-CN': '模型服务正在限流，请稍后再试。',
    'en-US': 'The model service is busy right now. Try again in a moment.',
    'es-ES': 'El servicio del modelo está ocupado ahora. Vuelve a intentarlo en un momento.',
    'fr-FR': 'Le service du modèle est occupé. Réessayez dans un instant.',
    'de-DE': 'Der Modelldienst ist gerade beschäftigt. Versuchen Sie es gleich noch einmal.',
    'ja-JP': 'モデルサービスが混み合っています。少し待ってからもう一度試してください。',
    'ko-KR': '모델 서비스가 지금 혼잡합니다. 잠시 후 다시 시도해 주세요.',
    'pt-BR': 'O serviço do modelo está ocupado agora. Tente novamente em alguns instantes.',
  },
  timeout: {
    'zh-CN': '模型响应太慢，这次没能完成。请稍后再试。',
    'en-US': 'The model took too long to respond. Try again in a moment.',
    'es-ES': 'El modelo tardó demasiado en responder. Vuelve a intentarlo en un momento.',
    'fr-FR': 'Le modèle a mis trop de temps à répondre. Réessayez dans un instant.',
    'de-DE': 'Die Modellantwort hat zu lange gedauert. Versuchen Sie es gleich noch einmal.',
    'ja-JP': 'モデルの応答に時間がかかりすぎました。少し待ってからもう一度試してください。',
    'ko-KR': '모델 응답이 너무 오래 걸렸습니다. 잠시 후 다시 시도해 주세요.',
    'pt-BR': 'O modelo demorou demais para responder. Tente novamente em alguns instantes.',
  },
  network: {
    'zh-CN': '暂时连不上模型服务。请检查连接后再试。',
    'en-US': 'Trainer could not reach the model service. Check the connection and try again.',
    'es-ES': 'Trainer no puede conectarse al servicio del modelo. Revisa la conexión e intentalo de nuevo.',
    'fr-FR': 'Trainer ne peut pas joindre le service du modèle. Vérifiez la connexion, puis réessayez.',
    'de-DE': 'Trainer kann den Modelldienst nicht erreichen. Prüfen Sie die Verbindung und versuchen Sie es erneut.',
    'ja-JP': 'モデルサービスに接続できません。接続を確認して、もう一度試してください。',
    'ko-KR': '모델 서비스에 연결할 수 없습니다. 연결을 확인한 뒤 다시 시도해 주세요.',
    'pt-BR': 'Trainer não consegue se conectar ao serviço do modelo. Verifique a conexão e tente novamente.',
  },
  unknown: {
    'zh-CN': '这次没能完成回复。请稍后再试。',
    'en-US': 'Trainer could not complete this reply. Try again in a moment.',
    'es-ES': 'Trainer no pudo completar esta respuesta. Vuelve a intentarlo en un momento.',
    'fr-FR': "Trainer n'a pas pu terminer cette réponse. Réessayez dans un instant.",
    'de-DE': 'Trainer konnte diese Antwort nicht abschliessen. Versuchen Sie es gleich noch einmal.',
    'ja-JP': '今回は返信を完了できませんでした。少し待ってからもう一度試してください。',
    'ko-KR': '이번 답변을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.',
    'pt-BR': 'Trainer não conseguiu concluir esta resposta. Tente novamente em alguns instantes.',
  },
};

export function friendlyStreamFailureMessage(
  failure: ProviderFailureMeta,
  responseLanguage: ComposerLanguage,
): string {
  switch (failure.category) {
    case 'empty_response':
      return usableReplyFailureMessage(responseLanguage);
    case 'invalid_key_or_permission':
    case 'model_unsupported':
    case 'rate_limit':
    case 'timeout':
    case 'network':
      return FRIENDLY_STREAM_FAILURE_MESSAGES[failure.category][responseLanguage];
    default:
      return FRIENDLY_STREAM_FAILURE_MESSAGES.unknown[responseLanguage];
  }
}

async function persistProviderLastTestResult(
  context: CommandContext,
  providerConfig: ProviderConfig | undefined,
  result: {
    ok: boolean;
    status: string;
    detail: string;
    checkedAt: string;
    providerName: string;
    baseUrl: string;
    model: string;
    errorCategory?: string;
    retryable?: boolean;
    statusCode?: number;
    responseLanguage?: ComposerLanguage;
    protocol?: NonNullable<ProviderConfig['protocol']>;
    protocolFamily?: string;
    capabilityEvidence?: ReturnType<typeof normalizeProviderCapabilityTruth>['capabilityEvidence'];
    toolsReady?: boolean;
    toolProbeStatus?: ReturnType<typeof normalizeProviderCapabilityTruth>['toolProbeStatus'];
    streamingReady?: boolean;
    streamProbeStatus?: ReturnType<typeof normalizeProviderCapabilityTruth>['streamProbeStatus'];
  },
): Promise<void> {
  if (providerConfig && !sameProviderRequestIdentity(providerConfig, context.providerStore.getConfig())) return;
  const workspaceId = getRuntimeWorkspaceId(context);
  const currentView = context.getHostState().bootstrap.providerConfig;
  const protocol = normalizeProviderProtocol(
    result.protocol ?? providerConfig?.protocol ?? currentView.protocol,
  );
  const normalizedResult = {
    ...result,
    protocol,
    protocolFamily: result.protocolFamily ?? providerProtocolFamily(protocol),
  };
  if (providerConfig && typeof context.providerStore.saveLastTestResult === 'function') {
    await context.providerStore.saveLastTestResult(providerConfig, normalizedResult, {
      workspaceId,
    });
  }
  if (getRuntimeWorkspaceId(context) !== workspaceId ||
    providerConfig && !sameProviderRequestIdentity(providerConfig, context.providerStore.getConfig())) return;
  await context.patchWorkbenchData({
    providerConfig: {
      ...currentView,
      lastTestResult: stripHostLastTestSecrets({
        ...(normalizedResult as unknown as Record<string, unknown>),
      }) as unknown as typeof normalizedResult,
    },
  });
}

function detailForUnusableReply(completionMeta: StreamAgentCompletionMeta): string {
  const summary = completionMeta.summary?.trim();
  const nextStep = completionMeta.nextStep?.trim();
  if (summary && nextStep) {
    return `${summary} Next step: ${nextStep}`;
  }
  if (summary) {
    return summary;
  }
  return 'Provider replied with reasoning-only content and no final coaching reply content.';
}

export function unusableReplyFailure(
  completionMeta: StreamAgentCompletionMeta,
): ProviderFailureMeta | undefined {
  const stopReason = completionMeta.stopReason?.trim().toLowerCase();
  if (
    stopReason !== 'empty_response' &&
    stopReason !== 'reasoning_only' &&
    stopReason !== 'truncated' &&
    stopReason !== 'truncated_or_empty'
  ) {
    return undefined;
  }
  return {
    category: stopReason,
    statusCode: 200,
    retryable: false,
    detail: detailForUnusableReply(completionMeta),
  };
}

export function extractUnusableReplyFailureFromResponse(
  response: unknown,
): ProviderFailureMeta | undefined {
  return unusableReplyFailure(extractStreamAgentCompletion(response));
}

export function resolveStreamOperationReliability(
  response: unknown,
  completionMeta: StreamAgentCompletionMeta,
  replyFailure: ProviderFailureMeta | undefined,
): { phase: OperationReliabilityPhase; outcome: OperationReliabilityOutcome } {
  const record = readOperationReliability(response);
  const phase = record?.phase ?? 'acked';
  let outcome: OperationReliabilityOutcome = record?.outcome ?? 'success';
  const looksSuccessful = operationReliabilityLooksSuccessful({
    phase,
    outcome,
    stopReason: completionMeta.stopReason,
  });
  if (replyFailure || !looksSuccessful) {
    if (outcome === 'success' || outcome === '') {
      outcome = 'failure';
    }
  }
  return { phase, outcome };
}

export async function markProviderReplyUnusable(
  context: CommandContext,
  providerConfig: ProviderConfig | undefined,
  failure: ProviderFailureMeta,
  responseLanguage = resolveProviderGuardLanguage(context),
  requestApiKey?: string,
): Promise<void> {
  if (!failure.category || providerConfig && !sameProviderRequestIdentity(providerConfig, context.providerStore.getConfig())) {
    return;
  }
  if (requestApiKey !== undefined && (await context.providerStore.getApiKey())?.trim() !== requestApiKey.trim()) return;
  await patchProviderFailureState(context, failure, providerConfig, requestApiKey);
  if (providerConfig && !sameProviderRequestIdentity(providerConfig, context.providerStore.getConfig())) return;
  if (requestApiKey !== undefined && (await context.providerStore.getApiKey())?.trim() !== requestApiKey.trim()) return;
  const currentView = context.getHostState().bootstrap.providerConfig;
  await persistProviderLastTestResult(context, providerConfig, {
    ok: false,
    status: failure.category,
    detail: failure.detail,
    checkedAt: new Date().toISOString(),
    providerName: providerConfig?.name ?? currentView.name ?? 'Provider',
    baseUrl: providerConfig?.baseUrl ?? currentView.baseUrl ?? '',
    model: providerConfig?.model ?? currentView.model ?? '',
    errorCategory: failure.category,
    retryable: failure.retryable,
    statusCode: failure.statusCode,
    responseLanguage,
  });
}

export function isRetryableTimeoutFailure(error: unknown): boolean {
  return classifyProviderFailure(normalizeErrorText(error)).category === 'timeout';
}

/** §十九: plan_revision_conflict 409 → honest 8-language conflict message. */
export function planRevisionConflictResult(error: unknown): CommandExecutionResult | undefined {
  const failure = sidecarFailureShape(error);
  if (!failure || failure.statusCode !== 409) {
    return undefined;
  }
  const detail = `${failure.metadata.detail ?? ''} ${failure.message}`;
  if (!detail.includes('plan_revision_conflict') && !detail.includes('expected_revision')) {
    return undefined;
  }
  let currentRevision: number | undefined;
  try {
    const parsed = typeof failure.metadata.detail === 'string'
      ? JSON.parse(failure.metadata.detail)
      : failure.metadata.detail;
    if (parsed && typeof parsed === 'object' && 'current_revision' in parsed) {
      currentRevision = Number((parsed as Record<string, unknown>).current_revision) || undefined;
    }
  } catch {
    // best-effort detail parse
  }
  return {
    ok: false,
    code: 'plan_revision_conflict',
    ...(currentRevision !== undefined ? { currentRevision: String(currentRevision) } : {}),
    message: '',
    data: { plan_revision_conflict: true, current_revision: currentRevision },
  };
}

export function extractStreamAgentCompletion(response: unknown): StreamAgentCompletionMeta {
  if (!response || typeof response !== 'object') {
    return { agentic: false };
  }

  const responseRecord = response as Record<string, unknown>;
  const snapshotRecord =
    typeof responseRecord.snapshot === 'object' && responseRecord.snapshot
      ? (responseRecord.snapshot as Record<string, unknown>)
      : undefined;
  const replyRecord =
    typeof responseRecord.reply === 'object' && responseRecord.reply
      ? (responseRecord.reply as Record<string, unknown>)
      : undefined;
  const replyMetadata =
    typeof replyRecord?.metadata === 'object' && replyRecord.metadata
      ? (replyRecord.metadata as Record<string, unknown>)
      : undefined;
  const latestTokenUsage = normalizeLatestTokenUsage(
    responseRecord.latest_token_usage ??
      responseRecord.latestTokenUsage ??
      snapshotRecord?.latest_token_usage ??
      snapshotRecord?.latestTokenUsage ??
      responseRecord.usage ??
      replyMetadata?.usage,
  );
  const memoryUpdates = normalizeTurnMemoryUpdates(
    responseRecord.memory_updates ?? responseRecord.memoryUpdates,
  );
  const rawReasoningDuration =
    responseRecord.reasoning_duration_ms ??
    responseRecord.reasoningDurationMs ??
    replyMetadata?.reasoning_duration_ms ??
    replyMetadata?.reasoningDurationMs;
  const reasoningDurationMs =
    typeof rawReasoningDuration === 'number' && Number.isFinite(rawReasoningDuration) && rawReasoningDuration >= 0
      ? Math.round(rawReasoningDuration)
      : undefined;
  const coachTurn =
    typeof responseRecord.coach_turn === 'object' && responseRecord.coach_turn
      ? (responseRecord.coach_turn as Record<string, unknown>)
      : undefined;
  // Grounding downgrade carrier for the terminal frame (§2.5⑤): the turn is
  // marked when agent_meta says so, or when the delivered coach turn itself is
  // flagged (a clean agent_meta must not hide a downgraded next step).
  const nextStepRequiresConfirmation =
    responseRecord.next_step_requires_confirmation === true ||
    coachTurn?.requires_confirmation === true ||
    coachTurn?.requiresConfirmation === true;
  const agent =
    typeof responseRecord.agent === 'object' && responseRecord.agent
      ? (responseRecord.agent as Record<string, unknown>)
      : typeof responseRecord.agent_meta === 'object' && responseRecord.agent_meta
        ? (responseRecord.agent_meta as Record<string, unknown>)
        : undefined;
  const agentFlag =
    agent?.next_step_requires_confirmation === true ||
    agent?.nextStepRequiresConfirmation === true;
  const truncated =
    responseRecord.truncated === true ||
    replyMetadata?.truncated === true ||
    agent?.truncated === true;
  if (!agent) {
    return {
      agentic: false,
      nextStepRequiresConfirmation: nextStepRequiresConfirmation || agentFlag || undefined,
      ...(latestTokenUsage ? { latestTokenUsage } : {}),
      ...(memoryUpdates ? { memoryUpdates } : {}),
      ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
      ...(truncated ? { truncated: true } : {}),
    };
  }

  const rawToolEvents = Array.isArray(agent.tool_events) ? agent.tool_events : [];
  const toolCount = rawToolEvents.filter((item) => {
    return Boolean(item && typeof item === 'object' && (item as Record<string, unknown>).type === 'tool_call');
  }).length;
  const summary =
    typeof agent.summary === 'string' && agent.summary.trim().length > 0
      ? agent.summary.trim()
      : undefined;
  const nextStep =
    typeof agent.next_step === 'string' && agent.next_step.trim().length > 0
      ? agent.next_step.trim()
      : typeof agent.nextStep === 'string' && agent.nextStep.trim().length > 0
        ? agent.nextStep.trim()
        : undefined;
  const stopReason =
    typeof agent.stop_reason === 'string' && agent.stop_reason.trim().length > 0
      ? agent.stop_reason.trim()
      : typeof agent.stopReason === 'string' && agent.stopReason.trim().length > 0
        ? agent.stopReason.trim()
        : undefined;

  return {
    agentic: Boolean(agent.agentic),
    summary,
    nextStep,
    stopReason,
    toolCount: toolCount > 0 ? toolCount : undefined,
    nextStepRequiresConfirmation:
      nextStepRequiresConfirmation ||
      agent.next_step_requires_confirmation === true ||
      agent.nextStepRequiresConfirmation === true ||
      undefined,
    ...(latestTokenUsage ? { latestTokenUsage } : {}),
    ...(memoryUpdates ? { memoryUpdates } : {}),
    ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
    ...(truncated ? { truncated: true } : {}),
  };
}
