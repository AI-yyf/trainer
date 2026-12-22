import { trainerCommands } from "../../../../../shared/src/commands";
import { nonEmptyString, omitUndefined } from "../chromeSidePanelHelpers";
import type {
  BootstrapData,
  ComposerLanguage,
  ResourceDetailRecord,
  ResourceSearchState,
} from "../types";
import type { SidePanelAuthAndClient } from "./authAndClient";
import { CAPTURE_OK_STATUSES } from "./chromeStorage";
import { handleResourceExportCommand } from "./resourceExportHandlers";
import type { BrowserPairedAuth, SidePanelCoreServices, SidePanelMutableState } from "./types";

export function createResourceCommandHandlers(
  state: SidePanelMutableState,
  services: SidePanelCoreServices,
  authClient: SidePanelAuthAndClient,
  fetchBootstrapSnapshot: (
    requestedSessionId?: string,
    optionsOverride?: { createNewSession?: boolean; follow?: boolean; allowAutoPair?: boolean },
  ) => Promise<BootstrapData | undefined>,
) {
  const runResourcePost = async (
    opKind: string,
    operationId: string | undefined,
    path: string,
    body: Record<string, unknown>,
    messages: { ok: string; fail: string },
    includeSession = true,
  ): Promise<void> => {
    const auth = await authClient.requirePairedAuth(() =>
      services.emitResourceOperationResult(opKind, operationId, false, services.activeBridgeCopy().notConnected),
    );
    if (!auth) return;
    const response = await authClient.fetchSidecar(auth, path, {
      method: "POST",
      body: { op: opKind, ...body },
      includeSession,
    });
    if (response?.ok) {
      await fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
      services.emitResourceOperationResult(opKind, operationId, true, messages.ok);
    } else {
      services.emitResourceOperationResult(opKind, operationId, false, messages.fail);
    }
  };

  const runRuntimeCapture = async (
    opKind: "upload" | "capture",
    operationId: string | undefined,
    message: Record<string, unknown>,
    onlyEmitWithOperationId = false,
  ): Promise<void> => {
    const captureOutcome = await services.sendToRuntime(message);
    await fetchBootstrapSnapshot(state.activeSessionId);
    if (onlyEmitWithOperationId && !operationId) return;
    const ok = CAPTURE_OK_STATUSES.has(String(captureOutcome.status ?? ""));
    services.emitResourceOperationResult(
      opKind,
      operationId,
      ok,
      String(captureOutcome.message ?? (ok ? "Captured" : "Capture failed")),
    );
  };

  const fetchFolderTree = async (auth: BrowserPairedAuth): Promise<{ ok: boolean; tree: unknown }> => {
    const response = await authClient.fetchSidecar(auth, "/v1/library/groups", { cache: "no-store" });
    return { ok: Boolean(response?.ok), tree: await authClient.readResponseJson(response) };
  };

  const handleResourceCommand = async (
    commandId: string,
    payload: Record<string, unknown>,
    opId: string | undefined,
    language: ComposerLanguage,
  ): Promise<boolean> => {
    switch (commandId) {
      case trainerCommands.searchResources: {
        const operationId = String(opId ?? payload.requestId ?? `search-${Date.now()}`);
        const query = String(payload.query ?? "").trim();
        if (!state.currentAuth) {
          services.emitResourceOperationResult("search", operationId, false, "Not connected");
          return true;
        }
        if (!query) {
          services.emitResourceOperationResult("search", operationId, false, "Search query is empty");
          return true;
        }
        const projectOnly = payload.projectOnly === true || payload.workspaceOnly === true;
        const response = await authClient.fetchSidecar(state.currentAuth, "/v1/library/search", {
          method: "POST",
          includeSession: true,
          body: omitUndefined({
            workspace_only: projectOnly,
            project_id: projectOnly && state.currentAuth.workspaceId ? state.currentAuth.workspaceId : undefined,
            query,
            top_k: typeof payload.topK === "number" ? payload.topK : 10,
          }),
        });
        if (!response?.ok) {
          services.emitResourceOperationResult(
            "search",
            operationId,
            false,
            authClient.formatHttpFailure("Resource search failed", response),
          );
          return true;
        }
        const result = (await authClient.readResponseJson<Record<string, unknown>>(response, {})) ?? {};
        const hitsRaw = Array.isArray(result.hits) ? result.hits : [];
        const resourceSearch: ResourceSearchState = {
          requestId: operationId,
          workspaceId: state.currentAuth.workspaceId,
          query,
          total: typeof result.total === "number" ? result.total : hitsRaw.length,
          filters: {},
          hits: hitsRaw as ResourceDetailRecord[],
        };
        services.emitStatePatch({ resourceSearch }, state.currentAuth.workspaceId);
        services.emitResourceOperationResult("search", operationId, true, "OK");
        return true;
      }
      case trainerCommands.uploadResource: {
        const inlineUploads = Array.isArray(payload.uploads)
          ? payload.uploads.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
          : [];
        if (inlineUploads.length > 0) {
          const auth = await authClient.requirePairedAuth(() =>
            services.emitResourceOperationResult("upload", opId, false, services.activeBridgeCopy().notConnected),
          );
          if (!auth) return true;
          let failedCount = 0;
          for (const item of inlineUploads) {
            const response = await authClient.fetchSidecar(auth, "/v1/library/resources/upload", {
              method: "POST",
              body: { ...item },
              includeSession: true,
            });
            if (!response?.ok) failedCount += 1;
          }
          await fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
          const allOk = failedCount === 0;
          services.emitResourceOperationResult("upload", opId, allOk, allOk ? "Saved" : "Save failed");
          return true;
        }
        // Importing a local file needs the VS Code app: the browser panel has
        // no native file picker. Capturing the current tab would be a
        // different action under the learner's click, so say so instead.
        services.emitResourceOperationResult(
          "upload",
          opId,
          false,
          services.activeBridgeCopy().unsupportedActionInBrowser,
        );
        services.emitOperationStatus("error", services.activeBridgeCopy().unsupportedActionInBrowser);
        return true;
      }
      case trainerCommands.markdownOnlyMigration: {
        const operationId = nonEmptyString(payload.operationId) ?? opId;
        services.emitHostMessage({
          type: "library/migration",
          payload: {
            ...(operationId ? { operationId } : {}),
            ok: false,
            message: services.activeBridgeCopy().unsupportedActionInBrowser,
          },
        });
        return true;
      }
      case trainerCommands.saveResearchBrief:
        await runResourcePost(
          "save-research-brief",
          opId,
          "/v1/library/resources/action",
          {
            op: "research_brief_draft",
            researchGoal: String(payload.researchGoal ?? payload.research_goal ?? ""),
            reply: String(payload.reply ?? ""),
            resourceIds: Array.isArray(payload.resourceIds) ? payload.resourceIds : [],
            responseLanguage: language,
            save: true,
          },
          { ok: "OK", fail: "Brief save failed" },
          false,
        );
        return true;
      case trainerCommands.libraryFoldersList:
      case trainerCommands.libraryFoldersCreate:
      case trainerCommands.libraryFoldersRename:
      case trainerCommands.libraryFoldersDelete: {
        const operationId = String(payload.operationId || `folders-${Date.now()}`);
        const auth = await authClient.requirePairedAuth(() =>
          services.answerLibraryFolders(operationId, false, services.activeBridgeCopy().notConnected),
        );
        if (!auth) return true;
        if (commandId === trainerCommands.libraryFoldersList) {
          const listed = await fetchFolderTree(auth);
          services.answerLibraryFolders(
            operationId,
            listed.ok,
            listed.ok ? "" : "Folder list failed",
            listed.ok ? listed.tree : undefined,
          );
          return true;
        }
        const isRename = commandId === trainerCommands.libraryFoldersRename;
        const response = await authClient.fetchSidecar(
          auth,
          isRename ? "/v1/library/groups/rename" : "/v1/library/groups",
          {
            method: commandId === trainerCommands.libraryFoldersDelete ? "DELETE" : "POST",
            includeSession: true,
            body: omitUndefined({
              path: String(payload.path ?? ""),
              new_path: isRename ? String(payload.new_path ?? payload.newPath ?? "") : undefined,
            }),
          },
        );
        if (!response?.ok) {
          services.answerLibraryFolders(operationId, false, "Folder update failed");
          return true;
        }
        const updated = await fetchFolderTree(auth);
        if (commandId !== trainerCommands.libraryFoldersCreate) {
          await fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
        }
        services.answerLibraryFolders(operationId, true, "", updated.tree);
        return true;
      }
      case trainerCommands.organizeResource:
        await runResourcePost(
          "organize",
          opId,
          "/v1/library/resources/organize",
          omitUndefined({
            resource_id: String(payload.resource_id ?? payload.resourceId ?? ""),
            action: String(payload.action ?? ""),
            title: typeof payload.title === "string" ? payload.title : undefined,
            tags: Array.isArray(payload.tags) ? payload.tags : undefined,
            group: typeof payload.group === "string" ? payload.group : undefined,
          }),
          { ok: "OK", fail: "Organize failed" },
        );
        return true;
      case trainerCommands.deleteResource:
      case trainerCommands.restoreResource: {
        const opKind = commandId === trainerCommands.deleteResource ? "delete" : "restore";
        const auth = await authClient.requirePairedAuth(() =>
          services.emitResourceOperationResult(opKind, opId, false, services.activeBridgeCopy().notConnected),
        );
        if (!auth) return true;
        const ids = Array.isArray(payload.resourceIds)
          ? payload.resourceIds.map((item) => String(item).trim()).filter(Boolean)
          : payload.resourceId
            ? [String(payload.resourceId).trim()]
            : [];
        let allOk = ids.length > 0;
        for (const id of ids) {
          const res = await authClient.fetchSidecar(auth, `/v1/library/resources/${opKind}`, {
            method: "POST",
            includeSession: true,
            body: { resource_id: id },
          });
          if (!res?.ok) allOk = false;
        }
        await fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
        services.emitResourceOperationResult(opKind, opId, allOk, allOk ? "OK" : "Failed");
        return true;
      }
      case trainerCommands.refreshResourceTrash: {
        const auth = await authClient.requirePairedAuth();
        if (auth) await fetchBootstrapSnapshot(state.activeSessionId, { follow: false });
        return true;
      }
      case trainerCommands.captureResource:
      case "trainer.browserCapture.captureActiveTab": {
        const url = nonEmptyString(payload.url);
        if (url && /^data:application\/pdf;base64,/i.test(url)) {
          const base64 = url.slice(url.indexOf(",") + 1).trim();
          const name = nonEmptyString(payload.title) ?? "uploaded-paper.pdf";
          await runResourcePost(
            "upload",
            opId,
            "/v1/library/resources/upload",
            omitUndefined({
              kind: "pdf",
              name,
              content: base64,
              content_encoding: "base64",
              auto_index: true,
              target_dir: nonEmptyString(payload.target_dir ?? payload.targetDir),
            }),
            { ok: "Saved", fail: "Save failed" },
          );
          return true;
        }
        await runRuntimeCapture(
          "capture",
          opId,
          url
            ? {
                type: "trainer:capture",
                url,
                title: typeof payload.title === "string" ? payload.title : "",
                // The whole request travels: "link only" and "this selection"
                // are different captures, and the learning binding decides
                // where the result lands.
                kind: nonEmptyString(payload.kind),
                captureMode: nonEmptyString(payload.capture_mode ?? payload.captureMode),
                selection: typeof payload.selection === "string" ? payload.selection : undefined,
                bindFocusId: nonEmptyString(payload.bind_focus_id ?? payload.bindFocusId),
                bindPlanId: nonEmptyString(payload.bind_plan_id ?? payload.bindPlanId),
                bindPlanRevision:
                  typeof payload.bind_plan_revision === "number"
                    ? payload.bind_plan_revision
                    : typeof payload.bindPlanRevision === "number"
                      ? payload.bindPlanRevision
                      : undefined,
                download: payload.download === true,
                targetDir: typeof payload.target_dir === "string" ? payload.target_dir : undefined,
              }
            : { type: "trainer:capture-tab" },
          true,
        );
        return true;
      }
      case "trainer.browserCapture.status":
        services.emitHostMessage({
          type: "browserCapture/statusResult",
          payload: {
            prepared: true,
            paired: Boolean(state.currentAuth),
            capturedCount: state.latestBootstrap?.resources.length ?? null,
          },
        });
        return true;
      default:
        return handleResourceExportCommand(commandId, payload, opId, language, state, services, authClient);
    }
  };

  return { handleResourceCommand };
}
