import { trainerCommands } from "../../../../shared/src/commands";
import { sanitizeErrorSurfaceText } from "../../../../shared/src/errorSurfaceSanitizer";
import { mapStreamStatusToReliabilityPhase } from "../../../../shared/src/operationReliabilityGovernance";
import {
  operationMatchesWebviewScope,
  webviewOperationTargetKey,
} from "../../../../shared/src/webviewSync";
import type { HostMessage } from "../lib/types";
import { sanitizeVisibleText } from "../lib/visibleText";
import { mergeBootstrapPatch, normalizeBootstrapData } from "./bootstrapNormalizer";
import { useCoachStore } from "./coachStore";
import { useSettingsStore } from "./settingsStore";
import { applyBootstrapSnapshotToStores, composeBootstrapData } from "./snapshotBridge";
import {
  adoptRecoveredStreamingOperationMessage,
  freshStreamingState,
  normalizeWorkbenchStreamingState,
  operationBannerState,
  unreadableVisibleText,
} from "./streamingMerge";
import type { ApplyHostMessageOptions, WorkbenchBootstrapInput } from "./types";
import { useWorkspaceStore } from "./workspaceStore";

export function patchWorkbenchData(patch: WorkbenchBootstrapInput): void {
  const prevData = composeBootstrapData();
  const nextData = normalizeBootstrapData(mergeBootstrapPatch(prevData, patch));
  const prevCoach = useCoachStore.getState();
  const prevWs = useWorkspaceStore.getState();
  const composerLanguage = useSettingsStore.getState().composerLanguage;
  const nextStreaming =
    patch.streamingState !== undefined
      ? normalizeWorkbenchStreamingState(nextData.streamingState)
      : prevCoach.streaming;
  applyBootstrapSnapshotToStores(nextData);
  if (patch.streamingState !== undefined) {
    useCoachStore.setState({ streaming: nextStreaming });
    useWorkspaceStore.setState(
      operationBannerState(
        adoptRecoveredStreamingOperationMessage(
          composerLanguage,
          nextStreaming,
          prevWs.operationMessage,
          prevCoach.streaming,
        ),
      ),
    );
  }
}

export function handleOperationLifecycleMessage(
  message: Extract<HostMessage, { type: "operation/lifecycle" }>,
): void {
  const ws = useWorkspaceStore.getState();
  const coach = useCoachStore.getState();
  const { identity, phase } = message.payload;
  if (!operationMatchesWebviewScope(identity, ws.syncCursor)) return;
  const previous = ws.operations[identity.requestId];
  if (
    previous &&
    (!["pending", "running"].includes(previous.phase) ||
      (previous.phase === "running" && phase === "pending"))
  ) {
    return;
  }
  const entries = Object.entries(ws.operations).slice(-127);
  const clearPendingOptimisticStream =
    coach.streaming.isStreaming &&
    !coach.streaming.streamMessageId &&
    (identity.commandId === trainerCommands.sendStreamMessage ||
      identity.commandId === trainerCommands.sendMessage) &&
    (phase === "failed" ||
      phase === "cancelled" ||
      phase === "interrupted" ||
      (identity.commandId === trainerCommands.sendMessage && phase === "succeeded"));
  useWorkspaceStore.setState({
    operations: { ...Object.fromEntries(entries), [identity.requestId]: { identity, phase } },
    latestOperationRequests:
      phase === "pending"
        ? {
            ...Object.fromEntries(Object.entries(ws.latestOperationRequests).slice(-127)),
            [webviewOperationTargetKey(identity)]: identity.requestId,
          }
        : ws.latestOperationRequests,
  });
  if (clearPendingOptimisticStream) {
    useCoachStore.setState({ streaming: freshStreamingState() });
  }
}

export function handleOperationStatusMessage(
  message: Extract<HostMessage, { type: "operation/status" }>,
  options?: ApplyHostMessageOptions,
): void {
  const coach = useCoachStore.getState();
  const language = useSettingsStore.getState().composerLanguage;
  const reliabilityPhase = mapStreamStatusToReliabilityPhase(message.payload.phase);
  const streamScopedStatus = message.payload.surface === "stream";
  const clearPendingOptimisticStream = Boolean(
    message.payload.tone === "error" &&
      coach.streaming.isStreaming &&
      !coach.streaming.streamMessageId,
  );
  if (clearPendingOptimisticStream) {
    useCoachStore.setState({ streaming: freshStreamingState() });
  } else if (reliabilityPhase) {
    useCoachStore.setState({
      streaming: {
        ...coach.streaming,
        reliabilityPhase,
        reliabilityOutcome:
          reliabilityPhase === "failed"
            ? "failure"
            : reliabilityPhase === "cancelled"
              ? "cancelled"
              : coach.streaming.reliabilityOutcome,
      },
    });
  }
  useWorkspaceStore.setState(
    operationBannerState(
      streamScopedStatus && message.payload.tone !== "error"
        ? undefined
        : {
            ...message.payload,
            message: sanitizeErrorSurfaceText(
              sanitizeVisibleText(message.payload.message, unreadableVisibleText(language)),
              language,
            ),
          },
      options?.operationSurface,
    ),
  );
}
