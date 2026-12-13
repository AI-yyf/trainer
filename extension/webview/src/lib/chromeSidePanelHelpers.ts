import { trainerCommands } from "../../../../shared/src/commands";
import type { WebviewSyncEnvelope } from "../../../../shared/src/webviewSync";
import type {
  BootstrapData,
  ComposerLanguage,
  LatestTokenUsage,
  PersistedWorkbenchState,
  ResourceTrainingHandoffResult,
  SessionMessageRequest,
  StreamMessageRequest,
} from "./types";

export const ALLOWED_BROWSER_INTENTS = new Set(["coach", "plan", "task", "next_task"]);
const RESOURCE_TRAINING_HANDOFF_REQUEST_ID_KEY = "__trainerResourceTrainingHandoffId";

export const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const pickString = (record: Record<string, unknown>, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    if (typeof record[key] === "string") return record[key] as string;
  }
  return undefined;
};

export const omitUndefined = (record: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
};

export function isHttpUrl(url: string | undefined): url is string {
  const trimmed = nonEmptyString(url);
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isSupportedPageUrl(url: string | undefined): url is string {
  const trimmed = nonEmptyString(url);
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "file:";
  } catch {
    return false;
  }
}

export function trainingPersistenceRequestId(rawPayload: Record<string, unknown>): string | undefined {
  const value = rawPayload.__trainerTrainingPersistenceId;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function resourceTrainingHandoffRequest(
  commandId: string,
  rawPayload: Record<string, unknown>,
): { requestId: string; resourceId: string } | undefined {
  if (commandId !== trainerCommands.trainingGenerateCard) return undefined;
  const requestId = nonEmptyString(rawPayload[RESOURCE_TRAINING_HANDOFF_REQUEST_ID_KEY]);
  const resourceId = nonEmptyString(rawPayload.resourceId ?? rawPayload.resource_id);
  if (!requestId || !resourceId || !/^[a-z0-9-]{1,96}$/i.test(requestId)) return undefined;
  return { requestId, resourceId };
}

export function classifyResourceHandoffReason(
  detail: string,
  outcome: ResourceTrainingHandoffResult["outcome"],
): ResourceTrainingHandoffResult["reason"] | undefined {
  const normalized = detail.toLowerCase();
  if (normalized.includes("resource") && /(not found|missing|deleted)/.test(normalized)) {
    return "resource_missing";
  }
  if (/(provider|api key|connection|sidecar|service unavailable|\b503\b)/.test(normalized)) {
    return "connection";
  }
  if (/(index|fresh|trust|source|generated_card_blocked|\b409\b|conflict)/.test(normalized)) {
    return "resource_needs_refresh";
  }
  return outcome === "ready" || outcome === "not-current" ? undefined : "unavailable";
}

export function resolveUsageWindowDays(value: unknown): number {
  const parsed = typeof value === "number" ? Math.trunc(value) : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return 30;
  return Math.min(365, Math.max(1, parsed));
}

export const isTrainingPersistenceCommand = (commandId: string, rawPayload: Record<string, unknown>): boolean =>
  commandId.startsWith("trainer.training.") ||
  commandId.startsWith("trainer.trainingCard.") ||
  commandId.startsWith("trainer.evidence.") ||
  trainingPersistenceRequestId(rawPayload) !== undefined ||
  resourceTrainingHandoffRequest(commandId, rawPayload) !== undefined;

export function resolveCurrentLanguage(persisted: PersistedWorkbenchState | undefined): ComposerLanguage {
  if (persisted?.composerLanguage) return persisted.composerLanguage;
  if (typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh")) return "zh-CN";
  return "en-US";
}

export function finalizeBootstrapPayload(
  base: BootstrapData,
  options: {
    thinkingConfigFallback?: unknown;
    latestTokenUsage?: LatestTokenUsage;
    overlay?: Partial<BootstrapData>;
  },
): BootstrapData {
  const providerConfig =
    options.thinkingConfigFallback &&
    typeof options.thinkingConfigFallback === "object" &&
    !base.providerConfig.thinkingConfig
      ? {
          ...base.providerConfig,
          thinkingConfig: options.thinkingConfigFallback as BootstrapData["providerConfig"]["thinkingConfig"],
        }
      : base.providerConfig;
  const merged: BootstrapData = {
    ...base,
    ...options.overlay,
    providerConfig,
    memory: options.overlay?.memory ?? base.memory,
  };
  return options.latestTokenUsage
    ? ({ ...merged, ...({ latestTokenUsage: options.latestTokenUsage } as Record<string, unknown>) } as BootstrapData)
    : merged;
}

export async function consumeSseFrames(
  body: ReadableStream<Uint8Array>,
  onFrame: (frameText: string) => Promise<void> | void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  const drainFrames = async (flushEof = false): Promise<void> => {
    buffer = flushEof
      ? buffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
      : buffer.replace(/\r\n/g, "\n").replace(/\r(?!$)/g, "\n");
    for (let boundary = buffer.indexOf("\n\n"); boundary >= 0; boundary = buffer.indexOf("\n\n")) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (frame.trim().length > 0) await onFrame(frame);
    }
    if (flushEof && !signal?.aborted && buffer.trim().length > 0) {
      const tail = buffer;
      buffer = "";
      await onFrame(tail);
    }
  };
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        await drainFrames(true);
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      await drainFrames();
    }
  } finally {
    try { reader.releaseLock(); } catch { /* already released */ }
  }
}

export function formatActiveTabLabel(tab: { url: string; title: string }): string {
  try {
    const parsed = new URL(tab.url);
    const host = parsed.hostname || (parsed.protocol === "file:" ? "local-file" : "");
    return tab.title && host ? `${tab.title} (${host})` : tab.title || tab.url;
  } catch {
    return tab.title || tab.url;
  }
}

export function computeReconnectDelayMs(attempt: number, baseMs = 1500, maxMs = 30_000): number {
  const exponent = Math.max(0, Math.min(10, Math.trunc(attempt)));
  return Math.min(maxMs, baseMs * 2 ** exponent);
}

export function buildStreamRequestBody(
  request: StreamMessageRequest | SessionMessageRequest,
  messageId: string,
  pageContext: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const resourceIds = Array.isArray(request.resourceIds)
    ? request.resourceIds.map((id) => String(id).trim()).filter(Boolean)
    : [];
  const resourceComposerIntent =
    request.resourceComposerIntent && typeof request.resourceComposerIntent === "object"
      ? omitUndefined({
          mode: request.resourceComposerIntent.mode,
          resource_ids:
            Array.isArray(request.resourceComposerIntent.resourceIds) &&
            request.resourceComposerIntent.resourceIds.length > 0
              ? request.resourceComposerIntent.resourceIds
              : undefined,
        })
      : undefined;
  const answerMode =
    request.answerMode === "auto"
      ? "auto"
      : request.answerMode === "coach-first"
        ? "guided"
        : request.answerMode === "balanced" || request.answerMode === "direct"
          ? request.answerMode
          : undefined;
  const extra = request as unknown as Record<string, unknown>;
  const rawIntent = typeof extra.intent === "string" ? extra.intent.trim().toLowerCase() : "";
  const safeIntent = ALLOWED_BROWSER_INTENTS.has(rawIntent) ? rawIntent : undefined;
  const attachments = Array.isArray(request.attachments)
    ? request.attachments
        .filter((item) => item && item.kind === "image" && item.dataBase64)
        .slice(0, 4)
        .map((item) =>
          omitUndefined({
            id: item.id,
            kind: "image",
            mime_type: item.mimeType,
            data_base64: item.dataBase64,
            name: item.name || undefined,
          }),
        )
    : [];

  return omitUndefined({
    message: request.text,
    stream_id: messageId,
    request_id: request.requestId ?? messageId,
    response_language: request.responseLanguage || undefined,
    page_context: pageContext,
    resource_ids: resourceIds.length > 0 ? resourceIds : undefined,
    resource_composer_intent: resourceComposerIntent,
    answer_mode: answerMode,
    intent: safeIntent,
    goal_mode: extra.goalMode === true ? true : undefined,
    goal_text: extra.goalMode === true ? nonEmptyString(extra.goalText) : undefined,
    closed_book_assessment:
      typeof extra.closedBookAssessment === "boolean"
        ? extra.closedBookAssessment
        : undefined,
    assessment_revealed_answer: extra.assessmentRevealedAnswer === true ? true : undefined,
    attachments: attachments.length > 0 ? attachments : undefined,
  });
}

export function buildTrainingLaneRequest(
  commandId: string,
  rawPayload: Record<string, unknown>,
  activeSessionId: string,
  requestId: string,
  language: ComposerLanguage,
): { lanePath: string; body: Record<string, unknown> } | null {
  const cardId = rawPayload.cardId ?? rawPayload.card_id;
  if (commandId === trainerCommands.trainingAttemptStart) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({ op: "start", card_id: cardId, session_id: activeSessionId || undefined }),
    };
  }
  if (commandId === trainerCommands.trainingAttemptUpdate) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({
        op: "update",
        attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id,
        card_id: cardId,
        answer_draft: rawPayload.answerDraft ?? rawPayload.answer_draft,
        assistance_level:
          typeof rawPayload.assistanceLevel === "string"
            ? rawPayload.assistanceLevel
            : typeof rawPayload.assistance_level === "string"
              ? rawPayload.assistance_level
              : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingAttemptEvidence) {
    return {
      lanePath: "/training/attempts",
      body: omitUndefined({
        op: "evidence",
        attempt_id: rawPayload.attemptId ?? rawPayload.attempt_id,
        artifact_hash: rawPayload.artifactHash ?? rawPayload.artifact_hash,
        result: String(rawPayload.result ?? ""),
        runner_version: rawPayload.runnerVersion ?? rawPayload.runner_version,
        execution_location: rawPayload.executionLocation ?? rawPayload.execution_location,
        limitations: Array.isArray(rawPayload.limitations) ? rawPayload.limitations : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingFlashcardAnswer) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "flashcard_answer",
        card_id: cardId,
        learner_answer: rawPayload.learnerAnswer ?? rawPayload.answer ?? "",
        selected_option_index:
          typeof rawPayload.selectedOptionIndex === "number" ? rawPayload.selectedOptionIndex : undefined,
        selected_option_indices: Array.isArray(rawPayload.selectedOptionIndices)
          ? rawPayload.selectedOptionIndices
          : undefined,
        fill_blank_answers: Array.isArray(rawPayload.fillBlankAnswers) ? rawPayload.fillBlankAnswers : undefined,
        sort_order: Array.isArray(rawPayload.sortOrder) ? rawPayload.sortOrder : undefined,
        assistance_level: typeof rawPayload.assistanceLevel === "string" ? rawPayload.assistanceLevel : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingPracticeReturn || commandId === trainerCommands.trainingReturn) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "practice_return",
        card_id: cardId,
        passed: rawPayload.passed !== false,
        summary: String(rawPayload.summary ?? rawPayload.note ?? ""),
        next_step: String(rawPayload.nextStep ?? ""),
        focus_area: String(rawPayload.focusArea ?? ""),
        evidence_source: "learner_return",
        assistance_level: typeof rawPayload.assistanceLevel === "string" ? rawPayload.assistanceLevel : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingCardLibrary) {
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        // `action` is the card library's own verb; `op` is the route's.
        op: "library",
        card_id: cardId,
        action: String(rawPayload.action ?? ""),
        prompt: typeof rawPayload.prompt === "string" ? rawPayload.prompt : undefined,
        acceptance_criteria: Array.isArray(rawPayload.acceptanceCriteria)
          ? rawPayload.acceptanceCriteria
          : Array.isArray(rawPayload.acceptance_criteria)
            ? rawPayload.acceptance_criteria
            : undefined,
      }),
    };
  }
  if (commandId === trainerCommands.trainingGenerateCard) {
    const requestedSubmode = typeof rawPayload.submode === "string" ? rawPayload.submode.trim() : undefined;
    const rawCardType = pickString(rawPayload, "cardType", "card_type")?.trim();
    const resolvedCardType =
      requestedSubmode === "flash"
        ? "flash"
        : rawCardType === "flashcard"
          ? "flash"
          : rawCardType || "practice";
    return {
      lanePath: "/training/cards",
      body: omitUndefined({
        op: "generate",
        session_id: activeSessionId || undefined,
        source: String(rawPayload.source ?? "coach_reply"),
        card_type: resolvedCardType,
        submode: requestedSubmode || undefined,
        prompt: typeof rawPayload.prompt === "string" ? rawPayload.prompt : undefined,
        context_hint: pickString(rawPayload, "contextHint", "context_hint"),
        focus_area: pickString(rawPayload, "focusArea", "focus_area"),
        resource_id: pickString(rawPayload, "resourceId", "resource_id"),
        expected_resource_version: rawPayload.expectedResourceVersion ?? rawPayload.expected_resource_version,
        plan_binding: rawPayload.planBinding ?? rawPayload.plan_binding,
        response_language: typeof rawPayload.responseLanguage === "string" ? rawPayload.responseLanguage : language,
        request_id: requestId,
      }),
    };
  }
  return null;
}

export function nextSidePanelSyncEnvelope(
  state: { generation: number; revision: number },
  workspaceId: string,
  sessionId: string,
): WebviewSyncEnvelope {
  const baseRevision = state.revision;
  state.revision += 1;
  return {
    generation: state.generation,
    revision: state.revision,
    baseRevision,
    messageId: `sidepanel-sync-${state.generation}-${state.revision}`,
    workspaceId: workspaceId || "browser-workspace",
    sessionId: sessionId || "browser-session",
  };
}
