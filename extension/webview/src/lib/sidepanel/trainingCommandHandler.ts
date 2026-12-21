import { asRecord } from "../../../../../shared/src/snapshotMapper";
import {
  classifyResourceHandoffReason,
  nonEmptyString,
  resolveCurrentLanguage,
  resourceTrainingHandoffRequest,
  trainingPersistenceRequestId,
} from "../chromeSidePanelHelpers";
import { continueInVsCodeTarget } from "../continueInVsCode";
import { buildExtendedTrainingLaneRequest } from "../sidePanelCommandRoutes";
import type { BootstrapData, ResourceTrainingHandoffResult } from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

export async function handleTrainingCommand(
  commandId: string,
  rawPayload: Record<string, unknown>,
  deps: {
    state: SidePanelMutableState;
    services: SidePanelCoreServices;
    authClient: SidePanelAuthAndClient;
    fetchBootstrapSnapshot: (
      requestedSessionId?: string,
      optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
    ) => Promise<BootstrapData | undefined>;
  },
): Promise<void> {
  const { state, services, authClient } = deps;
  const handoff = resourceTrainingHandoffRequest(commandId, rawPayload);
  const persistenceId = trainingPersistenceRequestId(rawPayload);
  const requestId = persistenceId ?? handoff?.requestId ?? `training-${Date.now()}`;
  const emitAck = (
    ok: boolean,
    extra?: { message?: string; continueInVsCode?: boolean; data?: unknown },
  ): void => {
    if (persistenceId || !handoff) {
      services.emitHostMessage({
        type: "training/persistenceAck",
        payload: { requestId, commandId, ok, ...extra },
      });
    }
  };
  const emitHandoff = (result: ResourceTrainingHandoffResult): void => {
    services.emitHostMessage({ type: "training/resourceHandoff", payload: result });
  };
  const emitHandoffFailure = (detail: string): void => {
    if (!handoff) return;
    const reason = classifyResourceHandoffReason(detail, "failed");
    const outcome: ResourceTrainingHandoffResult["outcome"] =
      reason === "resource_missing" || reason === "resource_needs_refresh" ? "blocked" : "failed";
    emitHandoff({
      ...handoff,
      outcome,
      ...(reason ? { reason } : {}),
    });
  };

  const auth = state.currentAuth ?? (await authClient.loadPairedAuth(true)).auth;
  if (!auth) {
    emitHandoffFailure("Sidecar connection unavailable");
    emitAck(false, { message: services.activeBridgeCopy().notConnected });
    return;
  }

  const lane = buildExtendedTrainingLaneRequest(
    commandId,
    rawPayload,
    state.activeSessionId,
    requestId,
    resolveCurrentLanguage(state.persistedState),
  );
  if (!lane) {
    emitHandoffFailure("Action unavailable in browser side panel");
    emitAck(false, {
      message: services.activeBridgeCopy().unsupportedTrainingInBrowser,
      continueInVsCode: true,
    });
    services.emitOperationStatus("info", services.activeBridgeCopy().unsupportedTrainingInBrowser, {
      openInVsCode: continueInVsCodeTarget(rawPayload),
    });
    return;
  }

  try {
    const response = await authClient.fetchSidecarRaw(auth, `/browser/chat${lane.lanePath}`, {
      method: "POST",
      body: lane.body,
    });
    const responseData = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const detailRecord = asRecord(responseData.detail);
      const detailText =
        nonEmptyString(detailRecord?.message) ??
        nonEmptyString(responseData.detail) ??
        nonEmptyString(responseData.reason) ??
        `HTTP ${response.status}`;
      emitHandoffFailure(detailText);
      emitAck(false, { data: responseData, message: detailText });
      return;
    }
    emitAck(true, { data: responseData });
    const refreshed = await deps.fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
    if (handoff) {
      const card = asRecord(responseData.card);
      const activeRouting = asRecord(responseData.active_routing ?? responseData.activeRouting);
      const generatedCardId = nonEmptyString(
        card?.card_id ?? card?.cardId ?? responseData.generatedCardId ?? responseData.generated_card_id,
      );
      const selectedCardId = nonEmptyString(
        activeRouting?.selected_card_id ??
          activeRouting?.selectedCardId ??
          refreshed?.workspaceTrainingState?.selectedCardId ??
          refreshed?.workspaceTrainingState?.activeTrainingCardRouting?.selectedCardId,
      );
      const generationSucceeded =
        typeof responseData.success === "boolean" ? responseData.success : Boolean(generatedCardId);
      const outcome: ResourceTrainingHandoffResult["outcome"] =
        generationSucceeded && generatedCardId && (!selectedCardId || selectedCardId === generatedCardId)
          ? "ready"
          : generationSucceeded && selectedCardId
            ? "not-current"
            : "blocked";
      const reason = classifyResourceHandoffReason(nonEmptyString(responseData.reason) ?? "", outcome);
      emitHandoff({
        ...handoff,
        outcome,
        ...(reason ? { reason } : {}),
        ...(generatedCardId ? { generatedCardId } : {}),
        ...(selectedCardId ? { selectedCardId } : {}),
      });
    }
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error);
    emitHandoffFailure(errorText);
    emitAck(false, { message: errorText });
  }
}
