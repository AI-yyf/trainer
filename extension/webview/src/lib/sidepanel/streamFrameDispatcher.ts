import { normalizeTurnMemoryUpdates } from "../../../../../shared/src/protocol";
import { asRecord, normalizeLatestTokenUsage } from "../../../../../shared/src/snapshotMapper";
import { parseToolCallArguments } from "../../../../../shared/src/turnProcessTimeline";
import {
  finalizeBootstrapPayload,
  finiteNumber,
  nonEmptyString,
  pickString,
} from "../chromeSidePanelHelpers";
import { buildPreservedHumanCentricOverlay } from "../sidePanelPagePolicy";
import { extractSidePanelCompleteExtras } from "../sidePanelStreamHelpers";
import { mapSidecarSnapshotToBootstrapData } from "../sidecarSnapshotMapper";
import type { BootstrapData } from "../types";
import type { SidePanelPageContextManager } from "./pageContextManager";
import type { BrowserPairedAuth, SidePanelCoreServices, SidePanelMutableState } from "./types";

export interface StreamTurnState {
  settledInlineSnapshot: boolean;
  sawTerminalFrame: boolean;
}

export async function dispatchStreamFrame(
  frame: string,
  ctx: {
    auth: BrowserPairedAuth;
    messageId: string;
    isStreamStillCurrent: () => boolean;
    turnState: StreamTurnState;
    state: SidePanelMutableState;
    services: SidePanelCoreServices;
    pageContext: SidePanelPageContextManager;
    syncHumanCentricUserData: (auth: BrowserPairedAuth) => Promise<void>;
  },
): Promise<void> {
  const { auth, messageId, isStreamStillCurrent, turnState, state, services, pageContext } = ctx;
  if (!isStreamStillCurrent()) return;
  let eventName = "message";
  let dataText = "";
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    else if (line.startsWith("data:")) {
      dataText += (dataText ? "\n" : "") + line.slice(5).trim();
    }
  }
  if (!dataText) return;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(dataText) as Record<string, unknown>;
  } catch {
    return;
  }

  const frameType = typeof parsed.type === "string" ? parsed.type : eventName;
  if (frameType === "stream_restart") {
    services.emitHostMessage({
      type: "stream/reasoning",
      payload: { messageId, delta: "", reset: true },
    });
  } else if (frameType === "reasoning_delta") {
    const delta = pickString(parsed, "delta", "chunk", "text") ?? "";
    const durationMs = finiteNumber(parsed.duration_ms ?? parsed.durationMs);
    const step = finiteNumber(parsed.step);
    if (delta) {
      services.emitHostMessage({
        type: "stream/reasoning",
        payload: {
          messageId,
          delta,
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(step !== undefined ? { step } : {}),
        },
      });
    }
  } else if (frameType === "process_note") {
    const text = nonEmptyString(parsed.text);
    const step = finiteNumber(parsed.step);
    const promotedFromText = parsed.promoted_from_text === true || parsed.promotedFromText === true;
    if (text) {
      services.emitHostMessage({
        type: "stream/process_note",
        payload: {
          messageId,
          text,
          ...(step !== undefined ? { step } : {}),
          ...(promotedFromText ? { promotedFromText: true } : {}),
        },
      });
    }
  } else if (typeof parsed.chunk === "string" && parsed.chunk.length > 0) {
    services.emitHostMessage({ type: "stream/chunk", payload: { messageId, chunk: parsed.chunk } });
  } else if (frameType === "stage") {
    services.emitHostMessage({
      type: "stream/stage",
      payload: {
        messageId,
        kind: parsed.kind as
          | "starting"
          | "prepare"
          | "think"
          | "reason"
          | "retrieve"
          | "download"
          | "organize"
          | "cards"
          | "finalize"
          | undefined,
        toolName: typeof parsed.tool_name === "string" ? parsed.tool_name : undefined,
      },
    });
  } else if (frameType === "status" && parsed.phase === "agent_loop") {
    services.emitHostMessage({ type: "stream/stage", payload: { messageId, agentic: true } });
  } else if (frameType === "status" && (parsed.phase === "preparing_context" || parsed.phase === "requesting_model")) {
    services.emitHostMessage({
      type: "stream/stage",
      payload: { messageId, kind: parsed.phase === "preparing_context" ? "prepare" : "think" },
    });
  } else if (frameType === "status" && parsed.phase === "model_reasoning") {
    services.emitHostMessage({ type: "stream/stage", payload: { messageId, kind: "reason" } });
  } else if (frameType === "status" && parsed.phase === "tool_intent") {
    const toolName = typeof parsed.name === "string" ? parsed.name.trim() : "";
    services.emitHostMessage({
      type: "stream/stage",
      payload: { messageId, ...(toolName ? { toolName } : {}) },
    });
  } else if (frameType === "tool_call" || frameType === "tool_result") {
    const baseTool = {
      messageId,
      id: String(parsed.id ?? `tool-${Date.now()}`),
      name: String(parsed.name ?? "tool"),
      step: typeof parsed.step === "number" ? parsed.step : undefined,
    };
    if (frameType === "tool_call") {
      services.emitHostMessage({
        type: "stream/tool_call",
        payload: { ...baseTool, arguments: parseToolCallArguments(parsed.arguments) ?? parsed.arguments },
      });
    } else {
      const durationMs = finiteNumber(parsed.duration_ms ?? parsed.durationMs);
      services.emitHostMessage({
        type: "stream/tool_result",
        payload: {
          ...baseTool,
          ok: parsed.ok !== false,
          result: parsed.result,
          ...(durationMs !== undefined ? { durationMs } : {}),
        },
      });
    }
  } else if (frameType === "step") {
    services.emitHostMessage({
      type: "stream/step",
      payload: {
        messageId,
        index: typeof parsed.index === "number" ? parsed.index : 0,
        stop_reason:
          typeof parsed.stop_reason === "string" || parsed.stop_reason === null ? parsed.stop_reason : undefined,
      },
    });
  } else if (frameType === "error") {
    turnState.sawTerminalFrame = parsed.terminal !== false;
    services.emitHostMessage({
      type: "stream/error",
      payload: {
        messageId,
        error: String(parsed.error ?? parsed.message ?? parsed.detail ?? services.activeBridgeCopy().streamFailed),
        retryable: typeof parsed.retryable === "boolean" ? parsed.retryable : true,
      },
    });
  } else if (frameType === "complete" || parsed.response) {
    turnState.sawTerminalFrame = true;
    const responseObj = asRecord(parsed.response);
    const inlineSnapshot = asRecord(responseObj?.snapshot);
    const latestTokenUsage = normalizeLatestTokenUsage(
      parsed.latest_token_usage ??
        parsed.latestTokenUsage ??
        responseObj?.latest_token_usage ??
        responseObj?.latestTokenUsage ??
        inlineSnapshot?.latest_token_usage ??
        inlineSnapshot?.latestTokenUsage,
    );
    const memoryUpdates = normalizeTurnMemoryUpdates(
      parsed.memory_updates ?? parsed.memoryUpdates ?? responseObj?.memory_updates ?? responseObj?.memoryUpdates,
      { defaultKind: "preference" },
    );
    const reasoningDurationMs = finiteNumber(
      parsed.reasoning_duration_ms ??
        parsed.reasoningDurationMs ??
        responseObj?.reasoning_duration_ms ??
        responseObj?.reasoningDurationMs,
    );
    if (inlineSnapshot) {
      const activeTab = await pageContext.readPassiveActiveTab();
      // Guard across the async boundary so cancellation or a session/project switch
      // cannot be overwritten by a stale completion snapshot.
      if (!isStreamStillCurrent()) return;
      const cfg = state.latestBootstrap?.providerConfig;
      const baseMapped = mapSidecarSnapshotToBootstrapData(inlineSnapshot, {
        workspaceId: auth.workspaceId,
        workspaceName: auth.workspaceName,
        paired: true,
        activeTab,
        workspaceProvider: cfg
          ? {
              configured: cfg.configured,
              name: cfg.name,
              model: cfg.model,
              protocol: cfg.protocol,
              apiKeyConfigured: cfg.apiKeyConfigured,
              capabilities: cfg.capabilities as unknown as Record<string, unknown>,
            }
          : undefined,
      });
      state.latestBootstrap = finalizeBootstrapPayload(baseMapped, {
        thinkingConfigFallback: cfg?.thinkingConfig,
        latestTokenUsage,
        overlay: buildPreservedHumanCentricOverlay(state.latestBootstrap, baseMapped),
      });
      turnState.settledInlineSnapshot = true;
      services.emitStatePatch(state.latestBootstrap, auth.workspaceId);
      if (memoryUpdates?.length) void ctx.syncHumanCentricUserData(auth);
    } else if (latestTokenUsage) {
      if (!isStreamStillCurrent()) return;
      services.emitStatePatch({ latestTokenUsage } as unknown as Partial<BootstrapData>, auth.workspaceId);
    }
    if (!isStreamStillCurrent()) return;
    const completeExtras = extractSidePanelCompleteExtras(parsed, responseObj);
    const completeTruncated =
      parsed.truncated === true ||
      responseObj?.truncated === true ||
      (typeof responseObj?.agent === "object" &&
        responseObj?.agent !== null &&
        (responseObj.agent as Record<string, unknown>).truncated === true);
    services.emitHostMessage({
      type: "stream/complete",
      payload: {
        messageId,
        tokens: typeof parsed.tokens === "number" ? parsed.tokens : 0,
        ...completeExtras,
        ...(latestTokenUsage ? { latestTokenUsage } : {}),
        ...(memoryUpdates ? { memoryUpdates } : {}),
        ...(reasoningDurationMs !== undefined ? { reasoningDurationMs } : {}),
        ...(completeTruncated ? { truncated: true } : {}),
      },
    });
  }
}
