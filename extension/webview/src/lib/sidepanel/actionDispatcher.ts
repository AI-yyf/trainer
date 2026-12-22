import { handleSidePanelFetchBlob } from "../chromeSidePanelBlob";
import { isHttpUrl, nonEmptyString, omitUndefined } from "../chromeSidePanelHelpers";
import { registerInlinePdfBlobUrl } from "../sidePanelPagePolicy";
import type {
  BootstrapData,
  CoachSettingsRequest,
  SessionMessageRequest,
  StreamMessageRequest,
  WebviewAction,
} from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import { getChromeApi, UNANSWERED_ACTION_TYPES } from "./chromeStorage";
import type { SidePanelPageContextManager } from "./pageContextManager";
import type { SidePanelStreamRunner } from "./streamRunner";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

export function createActionDispatcher(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
  pageContext: SidePanelPageContextManager,
  streamRunner: SidePanelStreamRunner,
  deps: {
    fetchBootstrapSnapshot: (
      requestedSessionId?: string,
      optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
    ) => Promise<BootstrapData | undefined>;
    refreshSidePanelProjects: () => Promise<void>;
    pinSidePanelProject: (workspaceId: string) => Promise<void>;
    handleCommandExecute: (commandId: unknown, rawPayload: unknown) => Promise<void>;
  },
): (rawMessage: unknown) => Promise<void> {
  return async (rawMessage: unknown): Promise<void> => {
    if (!rawMessage || typeof rawMessage !== "object" || !("type" in rawMessage)) return;
    const action = rawMessage as WebviewAction | { type: string; payload?: unknown };
    switch (action.type) {
      case "webview/ready":
        return;
      case "request/bootstrap":
        await deps.fetchBootstrapSnapshot(state.activeSessionId || undefined);
        return;
      case "session/fetchBlob":
        await handleSidePanelFetchBlob(
          (action as { payload?: { requestId?: string; blobId?: string } }).payload,
          authClient.requirePairedAuth,
          authClient.fetchSidecarJson,
          services.emitHostMessage,
        );
        return;
      case "session/sendStreamMessage":
      case "session/sendMessage":
        await streamRunner.handleStreamingSend(
          (action as { payload: StreamMessageRequest | SessionMessageRequest }).payload,
        );
        return;
      case "session/cancelStreamMessage":
        await streamRunner.handleCancelStream(
          (action as { payload?: { messageId?: string } }).payload?.messageId,
        );
        return;
      case "ui/openInVsCode":
        await authClient.openInVsCode(
          (action as { payload?: { target?: string } }).payload?.target ?? "coach",
        );
        return;
      case "workspace/openFile": {
        const filePayload = (action as { payload?: { path?: string; line?: number } }).payload;
        const rawPath = String(filePayload?.path ?? "").trim().replace(/^\/+/, "");
        if (!rawPath) return authClient.openInVsCode("coach");
        const params = new URLSearchParams({ file: rawPath });
        if (typeof filePayload?.line === "number" && filePayload.line >= 1) {
          params.set("line", String(Math.floor(filePayload.line)));
        }
        await authClient.openInVsCode(`coach?${params.toString()}`);
        return;
      }
      case "ui/dismissPageSelection":
        state.stagedSelection = null;
        state.liveSelection = null;
        pageContext.emitPageContext();
        return;
      case "ui/captureScreenshot":
        await pageContext.captureVisibleScreenshot({ userGesture: true });
        return;
      case "ui/requestSidePanelProjects":
        await deps.refreshSidePanelProjects();
        return;
      case "ui/pinSidePanelProject":
        await deps.pinSidePanelProject(
          String((action as { payload?: { workspaceId?: unknown } }).payload?.workspaceId ?? ""),
        );
        return;
      case "session/steerStreamMessage": {
        const steerText = nonEmptyString((action as { payload?: { text?: string } }).payload?.text);
        if (steerText) await streamRunner.handleSteerStream(steerText);
        return;
      }
      case "plan/freeze":
        await deps.handleCommandExecute("plan/freeze", (action as { payload?: unknown }).payload);
        return;
      case "command/execute": {
        const cmd = (action as { payload?: { commandId?: unknown; payload?: unknown } }).payload;
        await deps.handleCommandExecute(cmd?.commandId, cmd?.payload);
        return;
      }
      case "settings/saveCoach": {
        const settings = (action as { payload?: CoachSettingsRequest }).payload;
        const auth = await authClient.requirePairedAuth(() =>
          services.emitOperationStatus("error", services.activeBridgeCopy().unsupportedActionInBrowser),
        );
        if (!auth) return;
        const userProfileUpdates = omitUndefined({
          teachingStyle: settings?.teachingStyle || undefined,
          answerPolicy: settings?.answerMode || undefined,
          responseLanguage: settings?.responseLanguage || undefined,
          customSkills: settings?.coachDefaults?.customSkills,
        });
        const wantsUserProfileUpdate = Object.keys(userProfileUpdates).length > 0;
        const userProfileRes = wantsUserProfileUpdate
          ? await authClient.fetchSidecar(auth, "/v1/learning/user/action", {
              method: "POST",
              body: { op: "profile_put", ...userProfileUpdates },
            })
          : null;
        const settingsRes = await authClient.fetchSidecar(auth, "/v1/learning/memory/action", {
          method: "POST",
          includeSession: true,
          body: {
            op: "settings",
            workspace_id: auth.workspaceId,
            response_language: settings?.responseLanguage,
            answer_mode: settings?.answerMode,
            resource_search_mode: settings?.resourceSearchMode,
            teaching_style: settings?.teachingStyle,
            coach_defaults: settings?.coachDefaults,
            follow_current_file: settings?.followCurrentFile,
            context_detail: settings?.contextDetail,
            include_current_file: settings?.includeCurrentFile,
            include_selection: settings?.includeSelection,
            include_diagnostics: settings?.includeDiagnostics,
            include_related_files: settings?.includeRelatedFiles,
          },
        });
        const userProfileOk = !wantsUserProfileUpdate || Boolean(userProfileRes?.ok);
        if (settingsRes?.ok && userProfileOk) {
          await deps.fetchBootstrapSnapshot(state.activeSessionId || undefined, { follow: false });
          services.emitOperationStatus("success", "OK");
        } else {
          services.emitOperationStatus(
            "error",
            !userProfileOk ? "Failed updating global coaching profile" : "Failed saving coach settings",
          );
        }
        return;
      }
      case "resource/upload": {
        // The same honest answer as the command path: a local file import is
        // a VS Code action, not a page capture.
        services.emitOperationStatus("error", services.activeBridgeCopy().unsupportedActionInBrowser);
        return;
      }
      case "resource/open": {
        const openPayload = (action as { payload: { resourceId: string; page?: number } }).payload;
        const requestedPage =
          typeof openPayload.page === "number" && Number.isFinite(openPayload.page) && openPayload.page >= 1
            ? Math.floor(openPayload.page)
            : undefined;
        const resource = state.latestBootstrap?.resources.find((item) => item.id === openPayload.resourceId);
        const externalUrl = resource?.canonicalSource ?? resource?.source;
        const looksLikePdf = Boolean(
          resource?.kind === "pdf" ||
            /\.pdf(?:$|[?#])/i.test(String(resource?.canonicalOriginalPath ?? "")) ||
            /\.pdf(?:$|[?#])/i.test(String(resource?.sandboxPath ?? "")) ||
            /\.pdf(?:$|[?#])/i.test(String(resource?.source ?? "")),
        );
        if (isHttpUrl(externalUrl) && getChromeApi()?.tabs?.create) {
          const targetUrl =
            requestedPage !== undefined &&
            !externalUrl.includes("#") &&
            (looksLikePdf || /\.pdf(?:$|[?])/i.test(externalUrl))
              ? `${externalUrl}#page=${requestedPage}`
              : externalUrl;
          void getChromeApi()?.tabs?.create?.({ url: targetUrl });
          return;
        }
        if (looksLikePdf && state.currentAuth && typeof URL.createObjectURL === "function") {
          const query = new URLSearchParams({
            resource_id: openPayload.resourceId,
            format: "pdf",
            disposition: "inline",
          });
          const resp = await authClient.fetchSidecar(state.currentAuth, `/v1/library/resources/export?${query.toString()}`);
          if (resp?.ok) {
            const pdfBlob = await resp.blob();
            const blobUrl = URL.createObjectURL(pdfBlob);
            registerInlinePdfBlobUrl(blobUrl, {
              resourceId: openPayload.resourceId,
              title: resource?.title || openPayload.resourceId,
              source: resource?.canonicalSource ?? resource?.canonicalOriginalPath ?? resource?.source,
            });
            const targetUrl = requestedPage !== undefined ? `${blobUrl}#page=${requestedPage}` : blobUrl;
            const tabs = getChromeApi()?.tabs;
            if (tabs?.create) void tabs.create({ url: targetUrl });
            else if (typeof window !== "undefined") window.open(targetUrl, "_blank", "noopener,noreferrer");
            return;
          }
        }
        const suffix = requestedPage !== undefined ? `?page=${requestedPage}` : "";
        await authClient.openInVsCode(`library/${encodeURIComponent(openPayload.resourceId)}${suffix}`);
        return;
      }
      default:
        if (!UNANSWERED_ACTION_TYPES.has(action.type)) services.emitUnsupportedCommandStatus(action.type);
        return;
    }
  };
}
