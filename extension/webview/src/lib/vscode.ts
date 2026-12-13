import { z } from "zod";
import { trainerCommands } from "../../../../shared/src/commands";
import { stripProviderSnapshotSecrets } from "../../../../shared/src/hostLastTestGovernance";
import { resourceVersionCheckBases,resourceVersionCheckStatuses } from "../../../../shared/src/models";
import { normalizeTrainerCustomSkills } from "../../../../shared/src/skillCatalog";
import { SUPPORTED_LANGUAGES } from "../../../../shared/src/types";
import type { WebviewOperationIdentity,WebviewSyncCursor } from "../../../../shared/src/webviewSync";

import { appUiCopy } from "./i18n/appUiCopy";
import {
  isBrowserSidePanelSurface,
  registerWorkbenchHostTransport,
  resolveWorkbenchHostTransport,
} from "./hostTransport";
import type {
  CoachDefaults,
  ComposerLanguage,
  DebugVisibleWorkbenchFacts,
  HostMessage,
  LocalUsageInsights,
  PersistedWorkbenchState,
  WebviewAction,
} from "./types";
import { COACH_DRAFT_APPLIED_LIMIT,normalizeSidebarView,normalizeTeachingStyle } from "./types";

export { isBrowserSidePanelSurface, registerWorkbenchHostTransport, resolveWorkbenchHostTransport };

interface VsCodeApi {
  getState(): PersistedWorkbenchState | undefined;
  setState(state: PersistedWorkbenchState): void;
  postMessage(
    message:
      | WebviewAction
      | { type: "webview/ready"; payload?: { language?: ComposerLanguage } }
      | { type: "debug/visibleFacts"; payload: DebugVisibleWorkbenchFacts }
      | { type: "debug/error"; payload: { source: string; message: string; stack?: string } },
  ): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
    __TRAINER_BOOTSTRAP__?: unknown;
    __TRAINER_SURFACE__?: string;
    __TRAINER_BROWSER_PREVIEW__?: boolean;
    __TRAINER_PREVIEW_STORAGE_KEY__?: string;
    __TRAINER_PREVIEW_ACTIVE_VIEW__?: string;
    __TRAINER_PREVIEW_APPLY_HOST_MESSAGE__?: (message: unknown) => void;
    __TRAINER_WEBVIEW_READY__?: boolean;
  }
}

const syncEnvelopeSchema = z.object({
  generation: z.number().int().positive(), revision: z.number().int().positive(),
  baseRevision: z.number().int().nonnegative(), messageId: z.string().min(1),
  workspaceId: z.string(), sessionId: z.string(),
});

const operationIdentitySchema = z.object({
  requestId: z.string().min(1).max(128), generation: z.number().int().nonnegative(),
  workspaceId: z.string(), sessionId: z.string(), targetId: z.string().optional(), commandId: z.string().optional(), revision: z.number().int().nonnegative(),
});
const scopeSchema = z.object({ generation: z.number().int().nonnegative(), revision: z.number().int().nonnegative(),
  messageId: z.string(), workspaceId: z.string(), sessionId: z.string() });
const operationPhaseSchema = z.enum(["pending", "running", "succeeded", "failed", "interrupted", "cancelled"]);

export const resourceVersionResultsSchema = z.array(z.object({
  resource_id: z.string(),
  version_id: z.string(),
  content_hash: z.string(),
  status: z.enum(resourceVersionCheckStatuses),
  basis: z.enum(resourceVersionCheckBases).nullish(),
})).max(4);
const hostMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("remoteVerification/started"), payload: z.object({
    sessionId: z.string(), cardId: z.string().min(1).optional(),
    spec: z.object({ executable: z.string(), args: z.array(z.string()) }),
  }) }),
  z.object({ type: z.literal("remoteVerification/stream"), payload: z.object({
    sessionId: z.string(), cardId: z.string().min(1).optional(),
    stream: z.enum(["stdout", "stderr"]), text: z.string(),
  }) }),
  z.object({ type: z.literal("remoteVerification/finished"), payload: z.object({
    sessionId: z.string(), cardId: z.string().min(1).optional(),
    state: z.enum(["completed", "cancelled", "timed_out", "spawn_failed", "connection_lost"]),
    exitCode: z.number().nullable(), passed: z.boolean().optional(), summary: z.string(),
  }) }),
  z.object({ type: z.literal("remoteCompanion/state"), payload: z.object({
    state: z.enum(["not_installed", "installing", "await_reload", "preparing", "ready", "version_incompatible", "connection_lost", "upgrade_available"]),
    remoteName: z.string().optional(),
  }) }),
  z.object({ type: z.literal("operation/lifecycle"), payload: z.object({
    identity: operationIdentitySchema, phase: operationPhaseSchema,
  }) }),
  z.object({ type: z.literal("state/syncStatus"), payload: z.object({
    status: z.enum(["current", "recovering", "stale"]), generation: z.number().int().positive(),
  }) }),
  z.object({ type: z.literal("stageMaterials/settled"), payload: z.object({
    workspaceId: z.string(), planId: z.string(), stageId: z.string(),
  }) }),
  z.object({ type: z.literal("skills/draftResult"), payload: z.object({
    requestId: z.string(), ok: z.boolean(), message: z.string().optional(),
    draft: z.object({ trigger: z.string(), title: z.string(), detail: z.string(), prompt: z.string(),
      source: z.enum(["model", "template"]) }).optional(),
  }) }),
  z.object({ type: z.literal("browserCapture/statusResult"), payload: z.object({
    prepared: z.boolean(), paired: z.boolean(),
    capturedCount: z.number().nullable().optional(), version: z.string().optional(),
    zipPath: z.string().optional(), targetDir: z.string().optional(),
  }) }),
  z.object({ type: z.literal("browserCapture/installResult"), payload: z.object({
    ok: z.boolean(),
    zipPath: z.string().optional(),
    zipFileName: z.string().optional(),
    targetDir: z.string().optional(),
    version: z.string().optional(),
    revealed: z.boolean().optional(),
    openedBrowser: z.string().optional(),
    extensionsUrl: z.string().optional(),
    handshakeSeeded: z.boolean().optional(),
    message: z.string().optional(),
  }) }),
  z.object({
    type: z.literal("resource/projectStructure"),
    payload: z.object({
      requestId: z.string(),
      ok: z.boolean(),
      message: z.string().optional(),
      structure: z
        .object({
          resource_id: z.string().nullable().optional(),
          commit_sha: z.string().nullable().optional(),
          branch: z.string().nullable().optional(),
          file_count: z.number().int(),
          symbol_count: z.number().int(),
          module_count: z.number().int(),
          modules: z.array(
            z.object({
              module: z.string(),
              file_count: z.number().int(),
              symbol_count: z.number().int(),
              languages: z.array(z.string()).optional(),
            }),
          ),
          entry_points: z.array(z.string()),
          callgraph: z.object({
            edge_count: z.number().int(),
            unresolved_caller_count: z.number().int(),
          }),
          analysis: z.array(
            z.object({
              provider: z.string(),
              available: z.boolean(),
              reason: z.string(),
              confidence: z.string(),
              edge_count: z.number().int(),
            }),
          ),
          limitations: z.array(z.string()),
        })
        .optional(),
    }),
  }),
  z.object({ type: z.literal("insights/localUsageResult"), payload: z.object({
    requestId: z.string(), ok: z.boolean(), message: z.string().optional(),
    insights: z.object({
      window_days: z.number().int(), window_start: z.string(), window_end: z.string(),
      total_events: z.number().int(), active_days: z.number().int(), streak_days: z.number().int(),
      totals: z.record(z.string(), z.number()),
      daily: z.array(z.object({
        date: z.string(), practice_submissions: z.number().int(),
        stage_advances: z.number().int(), evidence_adopted: z.number().int(),
        resources_indexed: z.number().int(), any_activity: z.boolean(),
      })),
      last_activity_at: z.string().nullable(),
    }).optional(),
  }) }),
  z.object({
    type: z.literal("bootstrap"),
    sync: syncEnvelopeSchema.optional(),
    payload: z.any(),
  }),
  z.object({
    type: z.literal("state/patch"),
    sync: syncEnvelopeSchema.optional(),
    payload: z.any(),
  }),
  z.object({
    type: z.literal("operation/status"),
    payload: z.object({
      tone: z.enum(["info", "success", "error"]),
      message: z.string(),
      code: z.enum([
        "operation_completed",
        "operation_scope_changed",
        "plan_revision_conflict",
        "live_plan_task_gate",
        "training_card_generation_failed",
        "training_verification_target_mismatch",
        "attestation_undelivered",
      ]).optional(),
      curated: z.boolean().optional(),
      currentRevision: z.string().optional(),
      gateKind: z.enum(["no_live", "leftover"]).optional(),
      resourceOperation: z.object({
        kind: z.enum([
          "delete",
          "restore",
          "search",
          "index",
          "upload",
          "save-research-brief",
          "capture",
          "link-learning",
          "check-versions",
          "organize",
          "export",
        ]),
        requestId: z.string(),
      }).optional(),
      openInVsCode: z.string().optional(),
      phase: z.string().optional(),
      surface: z.enum(["global", "stream"]).optional(),
      resourceCapture: z.object({
        resourceId: z.string(),
        title: z.string().optional(),
        deduped: z.boolean(),
        focusBinding: z.string().optional(),
        versionId: z.string().optional(),
        contentHash: z.string().optional(),
      }).optional(),
      resourceVersionResults: resourceVersionResultsSchema.optional(),
      providerTest: z
        .object({
          ok: z.boolean().nullish().transform((value) => value ?? undefined),
          errorCategory: z.string().nullish().transform((value) => value ?? undefined),
          statusCode: z.number().nullish().transform((value) => value ?? undefined),
          retryable: z.boolean().nullish().transform((value) => value ?? undefined),
        })
        .optional(),
    }),
  }),
  z.object({
    type: z.literal("training/resourceHandoff"),
    payload: z.object({
      requestId: z.string(),
      resourceId: z.string(),
      outcome: z.enum(["ready", "blocked", "not-current", "failed"]),
      reason: z.string().optional(),
      generatedCardId: z.string().optional(),
      selectedCardId: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("training/persistenceAck"),
    payload: z.object({
      requestId: z.string(),
      commandId: z.string(),
      ok: z.boolean(),
      data: z.any().optional(),
      message: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("provider/speedTest"),
    payload: z.object({
      results: z.array(
        z.object({
          url: z.string(),
          latencyMs: z.number().nullable(),
          status: z.number().nullable(),
          error: z.string().nullable(),
        }),
      ),
    }),
  }),
  z.object({
    type: z.literal("session/list"),
    payload: z.object({
      ok: z.boolean(),
      sessions: z.array(
        z.object({
          session_id: z.string(),
          title: z.string().nullish().transform((value) => value ?? undefined),
          summary: z.string(),
          message_count: z.number(),
          updated_at: z.string().nullable().optional(),
          is_active: z.boolean().optional(),
          latest_user_message: z.string().optional(),
          latest_assistant_message: z.string().optional(),
          // Which main line a branch was asked from, and at which message:
          // the thread and the history drawer say so from these two.
          parent_session_id: z.string().optional(),
          branch_anchor_message_id: z.string().nullable().optional(),
        }),
      ),
      message: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("ui/restoreView"),
    payload: z.any(),
  }),
  z.object({
    type: z.literal("ui/openReviewQueue"),
  }),
  z.object({
    type: z.literal("ui/pageContext"),
    payload: z.object({
      selection: z.string().optional(),
      title: z.string().optional(),
      url: z.string().optional(),
      includePage: z.boolean().optional(),
    }),
  }),
  z.object({
    type: z.literal("stream/steerRejected"),
    payload: z.object({ text: z.string(), reason: z.string().optional() }),
  }),
  z.object({
    type: z.literal("ui/sessionForked"),
    payload: z.object({
      sessionId: z.string(),
      parentSessionId: z.string(),
      anchorMessageId: z.string().optional(),
    }),
  }),
  z.object({
    type: z.literal("ui/sidePanelProjects"),
    payload: z.object({
      connection: z.enum(["connected", "offline", "needs-pairing"]),
      workspaceId: z.string(),
      workspaceName: z.string(),
      pinnedWorkspaceId: z.string(),
      projects: z
        .array(
          z.object({
            workspaceId: z.string(),
            workspaceName: z.string(),
            focused: z.boolean(),
          }),
        )
        .optional(),
    }),
  }),
  z.object({
    type: z.literal("ui/coachPrompt"),
    payload: z.object({
      draft: z.string(),
      source: z.enum(["commandPalette", "recovery"]).optional(),
      // An editor selection is a question the learner already asked; it is
      // sent at once rather than left waiting in the composer.
      submit: z.boolean().optional(),
      closedBookAssessment: z.boolean().optional(),
    }),
  }),
  z.object({
    type: z.literal("stream/start"),
    payload: z.object({
      messageId: z.string(),
    }),
  }),
  z.object({
    type: z.literal("stream/chunk"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      chunk: z.string(),
    }),
  }),
  z.object({
    type: z.literal("stream/reasoning"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      delta: z.string(),
      durationMs: z.number().nullish().transform((value) => value ?? undefined),
      step: z.number().nullish().transform((value) => value ?? undefined),
      reset: z.boolean().nullish().transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    type: z.literal("stream/process_note"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      step: z.number().nullish().transform((value) => value ?? undefined),
      text: z.string(),
      promotedFromText: z.boolean().nullish().transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    type: z.literal("stream/complete"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      tokens: z.number().nullish().transform((value) => value ?? undefined),
      agentic: z.boolean().nullish().transform((value) => value ?? undefined),
      summary: z.string().nullish().transform((value) => value ?? undefined),
      nextStep: z.string().nullish().transform((value) => value ?? undefined),
      stopReason: z.string().nullish().transform((value) => value ?? undefined),
      toolCount: z.number().nullish().transform((value) => value ?? undefined),
      nextStepRequiresConfirmation: z.boolean().nullish().transform((value) => value ?? undefined),
      reliabilityPhase: z.string().nullish().transform((value) => value ?? undefined),
      reliabilityOutcome: z.string().nullish().transform((value) => value ?? undefined),
      latestTokenUsage: z
        .object({
          promptTokens: z.number(),
          completionTokens: z.number(),
          cachedTokens: z.number(),
          totalTokens: z.number(),
          model: z.string().nullish().transform((value) => value ?? undefined),
          updatedAt: z.string().nullish().transform((value) => value ?? undefined),
        })
        .nullish()
        .transform((value) => value ?? undefined),
      memoryUpdates: z
        .array(
          z.object({
            id: z.string(),
            kind: z.string(),
            content: z.string(),
            action: z.enum(["added", "updated"]),
          }),
        )
        .nullish()
        .transform((value) => value ?? undefined),
      reasoningDurationMs: z.number().nullish().transform((value) => value ?? undefined),
      truncated: z.boolean().nullish().transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    type: z.literal("stream/error"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      error: z.string(),
      category: z.string().nullish().transform((value) => value ?? undefined),
      statusCode: z.number().nullish().transform((value) => value ?? undefined),
      retryable: z.boolean().nullish().transform((value) => value ?? undefined),
      reliabilityPhase: z.string().nullish().transform((value) => value ?? undefined),
      reliabilityOutcome: z.string().nullish().transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    type: z.literal("stream/cancelled"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      partialContent: z.string().nullish().transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    type: z.literal("stream/tool_call"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      id: z.string(),
      name: z.string(),
      arguments: z.unknown().optional(),
      step: z.number().nullish().transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    type: z.literal("stream/tool_result"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      id: z.string(),
      name: z.string(),
      ok: z.boolean(),
      result: z.unknown().optional(),
      step: z.number().nullish().transform((value) => value ?? undefined),
      durationMs: z.number().nullish().transform((value) => value ?? undefined),
    }),
  }),
  z.object({
    type: z.literal("stream/step"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      index: z.number(),
      stop_reason: z.union([z.string(), z.null()]).optional(),
    }),
  }),
  z.object({
    type: z.literal("stream/stage"),
    payload: z.object({
      messageId: z.string().nullish().transform((value) => value ?? undefined),
      kind: z
        .enum(["starting", "prepare", "think", "reason", "retrieve", "download", "organize", "cards", "finalize"])
        .nullish()
        .transform((value) => value ?? undefined),
      toolName: z.string().nullish().transform((value) => value ?? undefined),
      // Said once by the agent loop's first status: the reply can take an
      // interjection while it streams. Without it here the composer never
      // offers steering in VS Code — the schema strips what it does not name.
      agentic: z.boolean().nullish().transform((value) => value ?? undefined),
    }),
  }),
  // Library folder answers (list/create/rename/delete), correlated by the
  // request's operationId. Without this entry the schema silently dropped the
  // host's answers and every folder operation timed out as "unconfirmed".
  z.object({
    type: z.literal("library/folders"),
    payload: z.object({
      operationId: z.string().optional(),
      ok: z.boolean(),
      folders: z.unknown().optional(),
      message: z.string().optional(),
    }),
  }),
  // Markdown-only library migration answers, correlated by the request's
  // operationId. Without this entry the schema silently dropped the host's
  // answer and every migration request timed out as "unconfirmed".
  z.object({
    type: z.literal("library/migration"),
    payload: z.object({
      operationId: z.string().optional(),
      ok: z.boolean(),
      message: z.string().optional(),
      summary: z.unknown().optional(),
    }),
  }),
  // Deep link (vscode://.../library/<id>): flat by contract with
  // `extension/src/browserCapture/deepLink.ts`.
  z.object({
    type: z.literal("ui/openResource"),
    resourceId: z.string(),
  }),
  // Browser-captured coach draft: flat by contract with
  // `extension/src/browserCapture/draftPoller.ts`. `draftId` is optional so a
  // receipt-less prefill still applies (it just cannot be acknowledged).
  z.object({
    type: z.literal("ui/coachDraftPrefill"),
    text: z.string(),
    draftId: z.string().optional(),
    workspaceId: z.string().optional(),
    source: z.object({ url: z.string(), title: z.string(), selection: z.string() }).optional(),
  }),
  z.object({
    type: z.literal("resourceOrganization/pending"),
    payload: z.object({
      pending: z.boolean(),
      operationCount: z.number().optional(),
    }),
  }),
]);

const DEFAULT_COACH_DEFAULTS: CoachDefaults = {
  memoryScope: "personal",
  workingSetMode: "balanced",
  reviewCadence: "steady",
  reviewReminderMode: "due",
  workspaceMemoryToggles: {
    decisions: true,
    patterns: true,
    resources: true,
  },
};

export function getInjectedBootstrapState<T>(): T | undefined {
  return typeof window !== "undefined" ? (window.__TRAINER_BOOTSTRAP__ as T | undefined) : undefined;
}

export function getPersistedState():
  | PersistedWorkbenchState
  | undefined {
  const state = resolveWorkbenchHostTransport().getState();
  return state ? normalizePersistedState(state) : undefined;
}

export function setPersistedState(state: PersistedWorkbenchState): void {
  const normalizedState = normalizePersistedState(state);
  resolveWorkbenchHostTransport().setState(normalizedState);
}

export function persistBrowserPreviewProviderConfig(providerConfig: unknown): void {
  if (typeof window === "undefined" || !window.__TRAINER_BROWSER_PREVIEW__ || !window.__TRAINER_PREVIEW_STORAGE_KEY__) {
    return;
  }
  const safeProviderConfig = stripProviderSnapshotSecrets(providerConfig);
  try {
    const storageKey = window.__TRAINER_PREVIEW_STORAGE_KEY__;
    const raw = window.localStorage.getItem(storageKey);
    const current = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({ ...current, previewProviderConfig: safeProviderConfig }),
    );
    const bootstrap = window.__TRAINER_BOOTSTRAP__;
    if (bootstrap && typeof bootstrap === "object" && !Array.isArray(bootstrap)) {
      window.__TRAINER_BOOTSTRAP__ = { ...bootstrap, providerConfig: safeProviderConfig };
    }
  } catch {
    // Browser preview remains usable when storage is unavailable.
  }
}

let hostSyncScope: WebviewSyncCursor | undefined;
let operationRequestSequence = 0;
export function adoptHostSyncScope(scope: WebviewSyncCursor): void { hostSyncScope = scope; }

/**
 * Actions only the Browser Side Panel handles. The VS Code host has no handler
 * for them and logs every one it receives as an unknown message, so they are
 * dropped on the VS Code Webview transport instead of being posted.
 *
 * The surface decides, not the transport id alone: the browser preview reaches
 * the VS Code transport through its own `acquireVsCodeApi` stand-in while
 * reporting the Browser Side Panel surface (`?sidepanel=1`), and on that surface
 * these actions are the side panel's own — the preview host answers them.
 */
const SIDE_PANEL_ONLY_ACTIONS: ReadonlySet<WebviewAction["type"]> = new Set([
  "ui/dismissPageSelection",
  "ui/requestSidePanelProjects",
  "ui/pinSidePanelProject",
]);

export function postMessage(action: WebviewAction): WebviewOperationIdentity | undefined {
  const transport = resolveWorkbenchHostTransport();
  if (
    isVsCodeWebviewTransport() &&
    !isBrowserSidePanelSurface() &&
    SIDE_PANEL_ONLY_ACTIONS.has(action.type)
  ) {
    return undefined;
  }
  if (transport.isNativeHost) {
    const scope = hostSyncScope;
    const tracked =
      scope &&
      action.type !== "state/ack" &&
      action.type !== "request/bootstrap" &&
      action.type !== "ui/liveFollow" &&
      action.type !== "ui/coachDraftPrefillApplied";
    if (tracked && !action.operation) {
      const payload = "payload" in action && action.payload && typeof action.payload === "object"
        ? action.payload as Record<string, unknown> : undefined;
      const commandPayload = payload?.payload && typeof payload.payload === "object"
        ? payload.payload as Record<string, unknown> : payload;
      const target = commandPayload?.cardId ?? commandPayload?.resourceId ?? commandPayload?.planId ?? commandPayload?.expectedCardId;
      const operation: WebviewOperationIdentity = { generation: scope.generation, workspaceId: scope.workspaceId,
        sessionId: scope.sessionId, revision: scope.revision,
        commandId: typeof payload?.commandId === "string" ? payload.commandId : action.type,
        requestId: `webview-${Date.now()}-${++operationRequestSequence}`,
        ...(typeof target === "string" ? { targetId: target } : {}),
      };
      transport.postMessage({ ...action, operation });
      return operation;
    } else transport.postMessage(action);
    return action.operation;
  }

  transport.postMessage(action);
  return action.operation;
}

function detectWebviewPreferredLanguage(): ComposerLanguage | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  const raw = (window.navigator?.language || "").toLowerCase();
  if (raw.startsWith("zh")) return "zh-CN";
  if (raw.startsWith("es")) return "es-ES";
  if (raw.startsWith("fr")) return "fr-FR";
  if (raw.startsWith("de")) return "de-DE";
  if (raw.startsWith("ja")) return "ja-JP";
  if (raw.startsWith("ko")) return "ko-KR";
  if (raw.startsWith("pt")) return "pt-BR";
  if (raw.startsWith("en")) return "en-US";
  return undefined;
}

export function announceReady(): void {
  const transport = resolveWorkbenchHostTransport();
  if (transport.isNativeHost) {
    const language = detectWebviewPreferredLanguage();
    transport.postMessage(language ? { type: "webview/ready", payload: { language } } : { type: "webview/ready" });
  }
}

export function reportWebviewError(error: {
  source: string;
  message: string;
  stack?: string;
}): void {
  const transport = resolveWorkbenchHostTransport();
  if (transport.isNativeHost) {
    transport.postMessage({
      type: "debug/error",
      payload: error,
    });
  }
}

export function postDebugVisibleFacts(payload: DebugVisibleWorkbenchFacts): void {
  const transport = resolveWorkbenchHostTransport();
  if (transport.isNativeHost) {
    transport.postMessage({
      type: "debug/visibleFacts",
      payload,
    });
  }
}

export function subscribeToHostMessages(
  listener: (message: HostMessage) => void,
): () => void {
  const deliver = (value: unknown) => {
    const parsed = hostMessageSchema.safeParse(value);
    if (!parsed.success) {
      // Still dropped, but no longer silently: the two incidents recorded at
      // the library/folders and library/migration entries above left nothing
      // in the console to say a host answer had been discarded here. Only the
      // type and the failing field paths are logged, never the payload.
      console.warn(
        "[trainer] dropped a host message that failed validation",
        "type:",
        value && typeof value === "object" ? (value as { type?: unknown }).type : typeof value,
        "issues:",
        parsed.error.issues.map((issue) => issue.path.join(".")),
      );
      return;
    }
    const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
    if (parsed.data.type === "bootstrap" && parsed.data.payload) {
      window.__TRAINER_BOOTSTRAP__ = parsed.data.payload;
    }
    const scope = scopeSchema.safeParse(raw.scope);
    const operation = operationIdentitySchema.safeParse(raw.operation);
    const operationPhase = operationPhaseSchema.safeParse(raw.operationPhase);
    listener({ ...parsed.data,
      ...(scope.success ? { scope: scope.data } : {}),
      ...(operation.success ? { operation: operation.data } : {}),
      ...(operationPhase.success ? { operationPhase: operationPhase.data } : {}),
    } as HostMessage);
  };

  return resolveWorkbenchHostTransport().subscribe(deliver);
}

export function requestNativeSkillDraft(description: string): Promise<{
  trigger: string; title: string; detail: string; prompt: string; source: "model" | "template";
}> {
  const requestId = `skill-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  return new Promise((resolve, reject) => {
    const unsubscribe = subscribeToHostMessages((message) => {
      if (message.type !== "skills/draftResult" || message.payload.requestId !== requestId) return;
      window.clearTimeout(timeoutId);
      unsubscribe();
      if (message.payload.ok && message.payload.draft) resolve(message.payload.draft);
      else reject(new Error(message.payload.message ?? "Skill generation failed."));
    });
    const timeoutId = window.setTimeout(() => {
      unsubscribe();
      reject(new Error("Skill generation timed out. Please retry."));
    }, 60_000);
    try {
      postMessage({ type: "command/execute", payload: {
        commandId: trainerCommands.generateSkillDraft, payload: { requestId, description },
      } });
    } catch (error) {
      window.clearTimeout(timeoutId);
      unsubscribe();
      reject(error);
    }
  });
}

export function inVsCodeWebview(): boolean {
  return resolveWorkbenchHostTransport().isNativeHost;
}

/**
 * True only for the VS Code Webview transport.
 *
 * `inVsCodeWebview()` cannot answer this: it reports `isNativeHost`, which the
 * Browser Side Panel transport also sets (that surface is backed by a real
 * host bridge too), so it is true inside Chromium as well. Actions that only
 * the Browser Side Panel handles must be gated on this instead, or they reach
 * the VS Code host and are logged there as unknown messages.
 */
export function isVsCodeWebviewTransport(): boolean {
  return resolveWorkbenchHostTransport().id === "vscode-webview";
}

/**
 * Request the local usage insights snapshot (P1 #12, §6.1). A read-only
 * ledger aggregation served by the sidecar; coarse counts only, nothing
 * leaves the machine. Rejects with a displayable message on failure.
 */
export function requestLocalUsageInsights(windowDays: number, language: ComposerLanguage): Promise<LocalUsageInsights> {
  const requestId = `insights-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  return new Promise((resolve, reject) => {
    const unsubscribe = subscribeToHostMessages((message) => {
      if (message.type !== "insights/localUsageResult" || message.payload.requestId !== requestId) return;
      window.clearTimeout(timeoutId);
      unsubscribe();
      if (message.payload.ok && message.payload.insights) resolve(message.payload.insights);
      else reject(new Error(message.payload.message ?? appUiCopy(language, "本地用量数据暂时不可用。")));
    });
    const timeoutId = window.setTimeout(() => {
      unsubscribe();
      reject(new Error(appUiCopy(language, "本地用量统计超时，请重试。")));
    }, 15_000);
    try {
      postMessage({ type: "command/execute", payload: {
        commandId: trainerCommands.refreshLocalUsage, payload: { requestId, windowDays },
      } });
    } catch (error) {
      window.clearTimeout(timeoutId);
      unsubscribe();
      reject(error);
    }
  });
}

/**
 * Which host surface this bundle instance runs on. The sidebar view is the
 * default; the host marks the open-in-editor panel (`__TRAINER_SURFACE__`)
 * so the shell can swap the expand control for a "back to sidebar" control.
 */
export function getWorkbenchSurface(): "sidebar" | "editor" {
  return resolveWorkbenchHostTransport().surface === "editor" ? "editor" : "sidebar";
}

/** Editor-panel surface only: ask the host to collapse back into the sidebar. */
export function requestCollapseToSidebar(): void {
  postMessage({ type: "ui/collapseToSidebar" });
}

function normalizePersistedState(state: PersistedWorkbenchState): PersistedWorkbenchState {
  return {
    ...state,
    themePreference: state.themePreference ?? "system",
    learningSurfaceAlignment: state.learningSurfaceAlignment === "right" ? "right" : "left",
    activeView: normalizeSidebarView(state.activeView),
    composerLanguage: SUPPORTED_LANGUAGES.includes(state.composerLanguage)
      ? state.composerLanguage
      : "en-US",
    composerAnswerMode:
      state.composerAnswerMode === "auto" ||
      state.composerAnswerMode === "coach-first" ||
      state.composerAnswerMode === "balanced" ||
      state.composerAnswerMode === "direct"
        ? state.composerAnswerMode
        : "auto",
    teachingStyle: normalizeTeachingStyle(state.teachingStyle),
    includeCurrentFile: state.includeCurrentFile ?? true,
    includeSelection: state.includeSelection ?? true,
    includeDiagnostics: state.includeDiagnostics ?? true,
    includeRelatedFiles: state.includeRelatedFiles ?? true,
    contextDetail:
      state.contextDetail === "focused" || state.contextDetail === "full"
        ? state.contextDetail
        : "balanced",
    followCurrentFile: state.followCurrentFile ?? true,
    coachDefaults: {
      memoryScope:
        state.coachDefaults?.memoryScope === "project" ||
        state.coachDefaults?.memoryScope === "personal" ||
        state.coachDefaults?.memoryScope === "session"
          ? state.coachDefaults.memoryScope
          : DEFAULT_COACH_DEFAULTS.memoryScope,
      workingSetMode:
        state.coachDefaults?.workingSetMode === "focused" || state.coachDefaults?.workingSetMode === "broad"
          ? state.coachDefaults.workingSetMode
          : DEFAULT_COACH_DEFAULTS.workingSetMode,
      reviewCadence:
        state.coachDefaults?.reviewCadence === "light" || state.coachDefaults?.reviewCadence === "active"
          ? state.coachDefaults.reviewCadence
          : DEFAULT_COACH_DEFAULTS.reviewCadence,
      reviewReminderMode:
        state.coachDefaults?.reviewReminderMode === "ahead" || state.coachDefaults?.reviewReminderMode === "digest"
          ? state.coachDefaults.reviewReminderMode
          : DEFAULT_COACH_DEFAULTS.reviewReminderMode,
      workspaceMemoryToggles: {
        decisions:
          state.coachDefaults?.workspaceMemoryToggles?.decisions ??
          DEFAULT_COACH_DEFAULTS.workspaceMemoryToggles.decisions,
        patterns:
          state.coachDefaults?.workspaceMemoryToggles?.patterns ??
          DEFAULT_COACH_DEFAULTS.workspaceMemoryToggles.patterns,
        resources:
          state.coachDefaults?.workspaceMemoryToggles?.resources ??
          DEFAULT_COACH_DEFAULTS.workspaceMemoryToggles.resources,
      },
      // Preserve absence so a stale persisted state never overwrites newer
      // server-side skills with an empty list on the next turn payload.
      ...(state.coachDefaults?.customSkills === undefined
        ? {}
        : { customSkills: normalizeTrainerCustomSkills(state.coachDefaults.customSkills) }),
    },
    composerDraft: state.composerDraft ?? "",
    appliedDraftIds: Array.isArray(state.appliedDraftIds)
      ? state.appliedDraftIds
          .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          .slice(-COACH_DRAFT_APPLIED_LIMIT)
      : undefined,
    previewProviderConfig: stripProviderSnapshotSecrets(state.previewProviderConfig),
  };
}
