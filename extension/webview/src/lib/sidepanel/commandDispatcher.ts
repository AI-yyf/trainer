import { trainerCommands } from "../../../../../shared/src/commands";
import { asRecord } from "../../../../../shared/src/snapshotMapper";
import {
  nonEmptyString,
  omitUndefined,
  resolveCurrentLanguage,
  resolveUsageWindowDays,
} from "../chromeSidePanelHelpers";
import {
  buildPlanLaneRequest,
  buildUserApiCommandRequest,
  isExtendedTrainingCommand,
  isPlanLaneCommand,
} from "../sidePanelCommandRoutes";
import type {
  BootstrapData,
  CoachSessionSummary,
  ComposerLanguage,
  LocalUsageInsights,
} from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import { GOAL_CONTROL_ACTIONS } from "./chromeStorage";
import type { HumanCentricSync } from "./humanCentricSync";
import type { createResourceCommandHandlers } from "./resourceCommandHandlers";
import { handleSidePanelNonCodeEvaluation } from "./rubricEvalHandler";
import type { SidePanelStreamRunner } from "./streamRunner";
import { handleTrainingCommand } from "./trainingCommandHandler";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

export function createCommandDispatcher(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
  humanSync: HumanCentricSync,
  streamRunner: SidePanelStreamRunner,
  resourceHandlers: ReturnType<typeof createResourceCommandHandlers>,
  deps: {
    fetchBootstrapSnapshot: (
      requestedSessionId?: string,
      optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
    ) => Promise<BootstrapData | undefined>;
    dispatchAction: (rawMessage: unknown) => Promise<void>;
  },
) {
  const publishSessionListOrReload = async (sessions: unknown): Promise<void> => {
    if (Array.isArray(sessions)) {
      services.emitHostMessage({
        type: "session/list",
        payload: { ok: true, sessions: sessions as CoachSessionSummary[] },
      });
      return;
    }
    await handleCommandExecute(trainerCommands.listCoachSessions, {});
  };

  const executePlanLaneCommand = async (
    commandId: string,
    payload: Record<string, unknown>,
    language: ComposerLanguage,
  ): Promise<void> => {
    const auth = await authClient.requirePairedAuth();
    const planLane = auth
      ? buildPlanLaneRequest(commandId, payload, state.activeSessionId, state.latestBootstrap, language)
      : null;
    if (!auth || !planLane) return;
    const response = await authClient.fetchSidecar(auth, planLane.lanePath, {
      method: "POST",
      body: planLane.body,
    });
    if (response?.ok) {
      await deps.fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
      services.emitOperationStatus("success", "OK");
    } else {
      services.emitOperationStatus("error", authClient.formatHttpFailure("Plan update failed", response));
    }
  };

  const handleCommandExecute = async (commandId: unknown, rawPayload: unknown): Promise<void> => {
    const payload = asRecord(rawPayload) ?? {};
    const language = resolveCurrentLanguage(state.persistedState);
    if (typeof commandId !== "string" || !commandId) {
      services.emitUnsupportedCommandStatus(
        typeof commandId === "string" ? commandId : `<${typeof commandId}>`,
      );
      return;
    }
    const opId =
      typeof payload.__trainerResourceOperationId === "string"
        ? payload.__trainerResourceOperationId
        : undefined;

    switch (commandId) {
      case trainerCommands.listCoachSessions:
      case "trainer.session.list": {
        const auth = await authClient.requirePairedAuth(() =>
          services.emitHostMessage({ type: "session/list", payload: { ok: false, sessions: [] } }),
        );
        if (!auth) return;
        const response = await authClient.fetchSidecar(auth, "/v1/coach/sessions", { cache: "no-store" });
        const body = await authClient.readResponseJson<unknown>(response, []);
        const sessions: CoachSessionSummary[] = Array.isArray(body)
          ? body
          : Array.isArray((body as { sessions?: unknown })?.sessions)
            ? (body as { sessions: CoachSessionSummary[] }).sessions
            : [];
        services.emitHostMessage({ type: "session/list", payload: { ok: Boolean(response?.ok), sessions } });
        return;
      }
      case trainerCommands.newCoachSession:
      case "trainer.session.new":
        if (state.activeStreamAbort) await streamRunner.handleCancelStream();
        await deps.fetchBootstrapSnapshot("", { createNewSession: true });
        return;
      case trainerCommands.activateCoachSession:
      case "trainer.session.select":
        if (state.activeStreamAbort) await streamRunner.handleCancelStream();
        await deps.fetchBootstrapSnapshot(String(payload.sessionId ?? payload.session_id ?? "").trim());
        return;
      case "trainer.session.rename": {
        const targetSessionId = String(
          payload.sessionId ?? payload.session_id ?? state.activeSessionId ?? "",
        ).trim();
        const nextTitle = String(payload.title ?? payload.summary ?? "").trim();
        const auth = await authClient.requirePairedAuth();
        if (!auth) return;
        if (!targetSessionId || !nextTitle) {
          services.emitOperationStatus("error", "Session id and title are required.");
          return;
        }
        const response = await authClient.fetchSidecar(
          auth,
          `/v1/coach/sessions/${encodeURIComponent(targetSessionId)}`,
          { method: "PATCH", body: { title: nextTitle, summary: nextTitle } },
        );
        if (!response?.ok) {
          services.emitOperationStatus("error", authClient.formatHttpFailure("Rename session failed", response));
          return;
        }
        const body = await authClient.readResponseJson<{ sessions?: CoachSessionSummary[] }>(response, {});
        await publishSessionListOrReload(body?.sessions);
        return;
      }
      case "trainer.session.delete": {
        const targetSessionId = String(payload.sessionId ?? payload.session_id ?? "").trim();
        const auth = await authClient.requirePairedAuth();
        if (!auth) return;
        if (!targetSessionId) {
          services.emitOperationStatus("error", "Session id is required.");
          return;
        }
        if (state.activeStreamAbort && targetSessionId === state.activeSessionId) {
          await streamRunner.handleCancelStream();
        }
        const query = state.activeSessionId
          ? `?${new URLSearchParams({ active_session_id: state.activeSessionId }).toString()}`
          : "";
        const response = await authClient.fetchSidecar(
          auth,
          `/v1/coach/sessions/${encodeURIComponent(targetSessionId)}${query}`,
          { method: "DELETE" },
        );
        if (!response?.ok) {
          services.emitOperationStatus("error", authClient.formatHttpFailure("Delete session failed", response));
          return;
        }
        const body = await authClient.readResponseJson<{
          active_session_id?: string | null;
          sessions?: CoachSessionSummary[];
        }>(response, {});
        await publishSessionListOrReload(body?.sessions);
        const nextActiveId =
          typeof body?.active_session_id === "string" ? body.active_session_id.trim() : "";
        if (targetSessionId === state.activeSessionId || nextActiveId !== state.activeSessionId) {
          state.sessionSwitchEpoch += 1;
          await authClient.saveStoredSessionId(nextActiveId);
          await deps.fetchBootstrapSnapshot(nextActiveId || "", {
            createNewSession: !nextActiveId,
            follow: false,
          });
        }
        return;
      }
      case trainerCommands.goalControl: {
        const rawAction = String(payload.action ?? "").trim();
        if (!GOAL_CONTROL_ACTIONS.has(rawAction)) {
          services.emitUnsupportedCommandStatus(commandId);
          return;
        }
        const action = rawAction === "clear" ? "complete" : rawAction;
        const auth = await authClient.requirePairedAuth();
        if (!auth) return;
        const response = await authClient.fetchSidecar(auth, "/v1/learning/goal/action", {
          method: "POST",
          includeSession: true,
          body: omitUndefined({
            action,
            title: nonEmptyString(payload.title),
            goal_id: nonEmptyString(payload.goalId),
          }),
        });
        if (response?.ok) await deps.fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
        else services.emitOperationStatus("error", authClient.formatHttpFailure("Goal update failed", response));
        return;
      }
      case trainerCommands.remoteCompanionState:
      case "trainer.remoteCompanion.state":
        services.emitHostMessage({ type: "remoteCompanion/state", payload: { state: "not_installed" } });
        return;
      case trainerCommands.refreshTelemetryStatus: {
        const res = state.currentAuth
          ? await authClient.fetchSidecarJson<Record<string, unknown>>(state.currentAuth, "/v1/learning/state?kind=telemetry_status", { cache: "no-store" })
          : undefined;
        services.emitStatePatch({ telemetryOptIn: Boolean(res?.opt_in ?? res?.optIn ?? res?.enabled) }, state.currentAuth?.workspaceId);
        return;
      }
      case trainerCommands.setTelemetryOptIn: {
        const auth = await authClient.requirePairedAuth();
        if (!auth) return;
        const enabled = payload.enabled === true;
        const response = await authClient.fetchSidecar(auth, "/v1/learning/memory/action", {
          method: "POST", body: { op: "telemetry_consent", opt_in: enabled, source: "settings" },
        });
        const optIn = asRecord(await authClient.readResponseJson(response))?.opt_in === true;
        if (!response?.ok || optIn !== enabled) {
          services.emitOperationStatus("error", authClient.formatHttpFailure("Telemetry update failed", response));
          return;
        }
        services.emitStatePatch({ telemetryOptIn: optIn }, auth.workspaceId);
        services.emitOperationStatus("success", "OK");
        return;
      }
      case trainerCommands.evidenceRefreshQueue: {
        const requestId = typeof payload.__trainerTrainingPersistenceId === "string" ? payload.__trainerTrainingPersistenceId : undefined;
        const auth = await authClient.requirePairedAuth(
          requestId
            ? () => services.emitHostMessage({ type: "training/persistenceAck", payload: { requestId, commandId, ok: false, message: services.activeBridgeCopy().notConnected } })
            : undefined,
        );
        if (!auth) return;
        const action = nonEmptyString(payload.action);
        const concept = nonEmptyString(payload.concept);
        if (action && concept) {
          await authClient.fetchSidecar(auth, "/v1/learning/training/attempts", {
            method: "POST", includeSession: true,
            body: { op: "evidence_enqueue", source: "review_queue_action", summary: `${action} ${concept}`, concepts: [concept] },
          });
        }
        const q = new URLSearchParams({ kind: "evidence_queue", ...(auth.workspaceId ? { workspace_id: auth.workspaceId } : {}) });
        const response = await authClient.fetchSidecar(auth, `/v1/learning/state?${q.toString()}`, { cache: "no-store" });
        const data = await authClient.readResponseJson(response, {});
        if (requestId) services.emitHostMessage({ type: "training/persistenceAck", payload: { requestId, commandId, ok: Boolean(response?.ok), data } });
        if (response?.ok) await deps.fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
        else services.emitOperationStatus("error", authClient.formatHttpFailure("Evidence refresh failed", response));
        return;
      }
      case trainerCommands.openResource: {
        const resourceId = nonEmptyString(payload.resourceId ?? payload.resource_id);
        if (!resourceId) {
          services.emitOperationStatus("error", services.activeBridgeCopy().unsupportedActionInBrowser);
          return;
        }
        await deps.dispatchAction({ type: "resource/open", payload: { ...payload, resourceId } });
        services.emitOperationStatus("success", "OK");
        return;
      }
      case trainerCommands.refreshWorkspaceAuthority:
        if (state.currentAuth) {
          await deps.fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
        }
        return;
      case trainerCommands.generateSkillDraft: {
        const requestId = nonEmptyString(payload.requestId) ?? opId ?? `skill-draft-${Date.now()}`;
        const description = nonEmptyString(payload.description) ?? "";
        const { auth } = await authClient.loadPairedAuth(true);
        if (!auth) {
          services.emitHostMessage({ type: "skills/draftResult", payload: { requestId, ok: false, message: services.activeBridgeCopy().notConnected } });
          return;
        }
        if (description.length < 2 || description.length > 2000) {
          services.emitHostMessage({ type: "skills/draftResult", payload: { requestId, ok: false, message: "Describe the skill in 2-2000 characters." } });
          return;
        }
        const response = await authClient.fetchSidecar(auth, "/v1/providers/action", {
          method: "POST", body: { op: "skill_draft", description, response_language: language },
        });
        const body = asRecord(await response?.json().catch(() => undefined));
        const trigger = nonEmptyString(body?.trigger), title = nonEmptyString(body?.title);
        const detail = nonEmptyString(body?.detail), prompt = nonEmptyString(body?.prompt);
        if (response?.ok && trigger && title && detail && prompt) {
          services.emitHostMessage({ type: "skills/draftResult", payload: { requestId, ok: true, draft: { trigger, title, detail, prompt, source: body?.source === "template" ? "template" : "model" } } });
          return;
        }
        const errDetail = nonEmptyString(asRecord(body?.detail)?.message) ?? nonEmptyString(body?.detail) ?? authClient.formatHttpFailure("Skill generation failed.", response);
        services.emitHostMessage({ type: "skills/draftResult", payload: { requestId, ok: false, message: errDetail } });
        return;
      }
      case trainerCommands.refreshLocalUsage: {
        const requestId = nonEmptyString(payload.requestId) ?? opId ?? `local-usage-${Date.now()}`;
        const windowDays = resolveUsageWindowDays(payload.windowDays ?? payload.window_days);
        const { auth } = await authClient.loadPairedAuth(true);
        if (!auth) {
          services.emitHostMessage({ type: "insights/localUsageResult", payload: { requestId, ok: false, message: services.activeBridgeCopy().notConnected } });
          return;
        }
        const response = await authClient.fetchSidecar(auth, `/v1/learning/state?kind=insights_local_usage&window_days=${windowDays}`, { cache: "no-store" });
        const insights = asRecord(await authClient.readResponseJson(response));
        if (response?.ok && insights) {
          services.emitHostMessage({ type: "insights/localUsageResult", payload: { requestId, ok: true, insights: insights as unknown as LocalUsageInsights } });
          return;
        }
        services.emitHostMessage({ type: "insights/localUsageResult", payload: { requestId, ok: false, message: authClient.formatHttpFailure("Local usage data is unavailable right now.", response) } });
        return;
      }
      case trainerCommands.refreshMemory:
        await deps.fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
        return;
      case trainerCommands.userIdentityRefresh: {
        const auth = await authClient.requirePairedAuth();
        if (!auth) return;
        await humanSync.syncHumanCentricUserData(auth);
        services.emitOperationStatus("success", "OK");
        return;
      }
      case trainerCommands.evaluateSelection:
        if (payload.nonCodeSubmission === true && typeof payload.content === "string") {
          await handleSidePanelNonCodeEvaluation(payload, { state, services, authClient, fetchBootstrapSnapshot: deps.fetchBootstrapSnapshot });
          return;
        }
        break;
      default:
        break;
    }

    if (await resourceHandlers.handleResourceCommand(commandId, payload, opId, language)) {
      return;
    }

    const userApiReq = buildUserApiCommandRequest(commandId, payload);
    if (userApiReq) {
      if (userApiReq.kind === "error") services.emitOperationStatus("error", userApiReq.message);
      else await humanSync.executeUserApi(userApiReq.path, userApiReq);
      return;
    }

    if (isPlanLaneCommand(commandId)) {
      await executePlanLaneCommand(commandId, payload, language);
      return;
    }
    if (isExtendedTrainingCommand(commandId, payload)) {
      await handleTrainingCommand(commandId, payload, {
        state,
        services,
        authClient,
        fetchBootstrapSnapshot: deps.fetchBootstrapSnapshot,
      });
      return;
    }

    if (
      commandId.startsWith("trainer.provider.") ||
      commandId.startsWith("trainer.workspace.") ||
      commandId === "trainer.config.openWorkspace"
    ) {
      await authClient.openInVsCode("settings");
      services.emitOperationStatus("info", services.activeBridgeCopy().openedSettingsInVsCode);
      return;
    }

    services.emitUnsupportedCommandStatus(commandId);
  };

  return { handleCommandExecute };
}
