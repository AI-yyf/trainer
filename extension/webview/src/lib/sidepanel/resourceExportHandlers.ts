import { trainerCommands } from "../../../../../shared/src/commands";
import { asRecord } from "../../../../../shared/src/snapshotMapper";
import { nonEmptyString } from "../chromeSidePanelHelpers";
import {
  coachConversationMarkdown,
  exportChatStatusText,
  sanitizeExportFilename,
  triggerBlobDownload,
} from "../shareUtils";
import { mapSidecarSnapshotToBootstrapData } from "../sidecarSnapshotMapper";
import type { ComposerLanguage } from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import type { SidePanelCoreServices, SidePanelMutableState } from "./types";

export async function handleResourceExportCommand(
  commandId: string,
  payload: Record<string, unknown>,
  opId: string | undefined,
  language: ComposerLanguage,
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
): Promise<boolean> {
  if (commandId === trainerCommands.exportResource) {
    const resourceId = String(payload.resource_id ?? payload.resourceId ?? "").trim();
    const format = String(payload.format ?? "markdown").trim().toLowerCase() === "pdf" ? "pdf" : "markdown";
    const auth = await authClient.requirePairedAuth(() =>
      services.emitResourceOperationResult("export", opId, false, services.activeBridgeCopy().notConnected),
    );
    if (!auth) return true;
    if (!resourceId) {
      services.emitResourceOperationResult("export", opId, false, exportChatStatusText(language, "failed"));
      return true;
    }
    const response = await authClient.fetchSidecar(
      auth,
      `/v1/library/resources/export?${new URLSearchParams({ resource_id: resourceId, format }).toString()}`,
      { cache: "no-store" },
    );
    if (!response?.ok) {
      services.emitResourceOperationResult(
        "export",
        opId,
        false,
        authClient.formatHttpFailure(exportChatStatusText(language, "failed"), response),
      );
      return true;
    }
    const blob = await response.blob();
    const resourceTitle =
      state.latestBootstrap?.resources.find((item) => item.id === resourceId)?.title ?? resourceId;
    const fileName = sanitizeExportFilename(resourceTitle, format === "pdf" ? "pdf" : "md");
    const downloaded = triggerBlobDownload(blob, fileName);
    services.emitResourceOperationResult(
      "export",
      opId,
      downloaded,
      exportChatStatusText(language, downloaded ? "exported" : "failed", fileName),
    );
    return true;
  }

  if (commandId === trainerCommands.exportChat) {
    const auth = await authClient.requirePairedAuth();
    if (!auth) return true;
    const format = String(payload.format ?? "markdown").trim().toLowerCase() === "pdf" ? "pdf" : "markdown";
    let title = String(payload.title ?? "").trim() || "Trainer Notes";
    let markdown = typeof payload.markdown === "string" ? payload.markdown : "";
    const sessionId = nonEmptyString(payload.sessionId ?? payload.session_id);
    if (!markdown.trim() && sessionId) {
      const snapPayload = asRecord(
        await authClient.fetchSidecarJson(
          auth,
          `/v1/coach/snapshot?${new URLSearchParams({ view: "snapshot", session_id: sessionId }).toString()}`,
          { cache: "no-store" },
        ),
      );
      const innerSnap = asRecord(snapPayload?.snapshot) ?? snapPayload;
      if (innerSnap) {
        const mapped = mapSidecarSnapshotToBootstrapData(innerSnap, {
          workspaceId: auth.workspaceId,
          workspaceName: auth.workspaceName,
          paired: true,
          activeTab: null,
        });
        if (mapped.conversation.length > 0) {
          const built = coachConversationMarkdown(mapped.conversation, title, language);
          markdown = built.markdown;
          title = built.title;
        }
      }
    }
    if (!markdown.trim()) {
      services.emitOperationStatus("info", exportChatStatusText(language, "empty"));
      return true;
    }
    const fileName = sanitizeExportFilename(
      nonEmptyString(payload.filename) ?? title,
      format === "pdf" ? "pdf" : "md",
    );
    if (format === "markdown") {
      const ok = triggerBlobDownload(
        new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
        fileName,
      );
      services.emitOperationStatus(
        ok ? "success" : "error",
        exportChatStatusText(language, ok ? "exported" : "failed", fileName),
      );
      return true;
    }
    const response = await authClient.fetchSidecar(auth, "/v1/library/export/render", {
      method: "POST",
      body: { title, markdown, format: "pdf", filename: fileName },
    });
    if (!response?.ok) {
      services.emitOperationStatus("error", exportChatStatusText(language, "failed"));
      return true;
    }
    const pdfBlob = await response.blob();
    const ok = triggerBlobDownload(pdfBlob, fileName);
    services.emitOperationStatus(
      ok ? "success" : "error",
      exportChatStatusText(language, ok ? "exported" : "failed", fileName),
    );
    return true;
  }

  return false;
}
