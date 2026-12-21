import { resourceLibraryText as localize } from "../../../lib/i18n/segments/resourcesInlineText";
import {
  addLibraryFolderPath,
  libraryFolderName,
  libraryFolderParentPath,
  normalizeLibraryFolderPath,
  removeLibraryFolderPath,
  renameLibraryFolderPath,
} from "../../../lib/libraryFolders";
import type { ResourceRecord } from "../../../lib/types";
import {
  directoryCollectionNodeId,
  findTreeNodeByFolderPath,
  localizeValue,
  type ResourceMutationOutcome,
  thrownReasonText,
} from "../resourceWorkbenchHelpers";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceMutationsAndMenusResult } from "./useResourceMutationsAndMenus";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";
import { useEffect } from "react";

export function useFolderPromptsAndOrganize(
  core: UseResourceCoreStateResult,
  tree: UseResourceTreeAndSearchResult,
  menus: UseResourceMutationsAndMenusResult,
) {
  const {
    activeFolderPath,
    activeTreeItemId,
    canWriteResources,
    folderDeleteBusy,
    folderDeletePath,
    folderListInFlightRef,
    folderPrompt,
    folderPromptState,
    language,
    libraryFolders,
    onCreateLibraryFolder,
    onDeleteLibraryFolder,
    onListLibraryFolders,
    onOrganizeResource,
    onRefreshDeletedResources,
    onRenameLibraryFolder,
    resources,
    sandboxState,
    setActiveFolderPath,
    setExpandedCollectionIds,
    setExpandedFolderPaths,
    setFolderDeleteBusy,
    setFolderDeletePath,
    setFolderMutationState,
    setFolderPrompt,
    setFolderPromptState,
    setLibraryFolders,
    setLibraryFoldersState,
    setPendingTreeFocusId,
    setSelectedFolderPath,
  } = core;
  const { libraryFolderTree, resourceTree } = tree;
  const { refreshResources, runOrganizeAction } = menus;
  const loadLibraryFolders = (options?: { quiet?: boolean }) => {
    if (!onListLibraryFolders || folderListInFlightRef.current) {
      return;
    }
    const quiet = options?.quiet === true;
    folderListInFlightRef.current = true;
    if (!quiet) {
      setLibraryFoldersState({ phase: "loading" });
    }
    void Promise.resolve()
      .then(() => onListLibraryFolders())
      .then((result) => {
        if (result.ok) {
          setLibraryFolders(result.folders);
          setLibraryFoldersState({ phase: "ready" });
          return;
        }
        if (quiet) {
          setLibraryFoldersState((current) =>
            current.phase === "ready"
              ? current
              : { phase: result.folders.length > 0 ? "ready" : "idle", message: result.message },
          );
          return;
        }
        setLibraryFoldersState({
          phase: result.folders.length > 0 ? "ready" : "failed",
          message: result.message,
        });
      })
      .catch((error: unknown) => {
        if (quiet) {
          return;
        }
        setLibraryFoldersState({ phase: "failed", message: thrownReasonText(error) });
      })
      .finally(() => {
        folderListInFlightRef.current = false;
      });
  };

  useEffect(() => {
    if (
      onListLibraryFolders &&
      libraryFolders === undefined &&
      !folderListInFlightRef.current
    ) {
      loadLibraryFolders({ quiet: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial and recovery silent Finder sync
  }, [onListLibraryFolders, libraryFolders, sandboxState?.sandboxRootPath, sandboxState?.rootPath, resources.length]);

  const openFolderCreatePrompt = (
    parentPath = activeFolderPath,
    moveResourceId?: string,
  ) => {
    if (!canWriteResources || !onCreateLibraryFolder) {
      return;
    }
    setFolderPromptState(undefined);
    setFolderPrompt({
      mode: parentPath ? "subfolder" : "create",
      parentPath: normalizeLibraryFolderPath(parentPath),
      value: "",
      moveResourceId,
    });
  };

  const openResourceRenamePrompt = (resource: ResourceRecord) => {
    if (!canWriteResources || !onOrganizeResource) {
      return;
    }
    setFolderPromptState(undefined);
    setFolderPrompt({
      mode: "rename-resource",
      parentPath: "",
      resourceId: resource.id,
      value: resource.title,
    });
  };

  const submitFolderPrompt = () => {
    const prompt = folderPrompt;
    if (!prompt || folderPromptState?.phase === "busy") {
      return;
    }
    if (prompt.mode === "rename-resource") {
      const nextTitle = prompt.value.trim();
      if (!nextTitle) {
        setFolderPromptState({ phase: "failed", message: localize(language, "folderPromptInvalid") });
        return;
      }
      const targetResourceId = prompt.resourceId;
      setPendingTreeFocusId(activeTreeItemId);
      setFolderPrompt(undefined);
      setFolderPromptState(undefined);
      if (targetResourceId) {
        runOrganizeAction({ action: "rename", title: nextTitle }, targetResourceId);
      }
      return;
    }
    const name = prompt.value.trim().replace(/^\/+|\/+$/g, "");
    if (!name || name.includes("..")) {
      setFolderPromptState({ phase: "failed", message: localize(language, "folderPromptInvalid") });
      return;
    }
    const normalizedParent = normalizeLibraryFolderPath(prompt.parentPath);
    const targetPath =
      prompt.mode === "rename"
        ? normalizeLibraryFolderPath(`${libraryFolderParentPath(prompt.path ?? "")}/${name}`)
        : normalizeLibraryFolderPath(`${normalizedParent}/${name}`);
    if (!targetPath) {
      setFolderPromptState({ phase: "failed", message: localize(language, "folderPromptInvalid") });
      return;
    }
    const rename = prompt.mode === "rename";
    if (rename ? !onRenameLibraryFolder : !onCreateLibraryFolder) {
      setFolderPromptState({
        phase: "failed",
        message: localizeValue(
          language,
          "folderFailed",
          localize(language, "foldersUnavailable"),
        ),
      });
      return;
    }
    setFolderPromptState({ phase: "busy", message: localize(language, rename ? "folderRenameBusy" : "folderCreateBusy") });
    const previousFolders = libraryFolders;
    const rollback = () => setLibraryFolders(previousFolders);
    const runFolderWrite = (): Promise<ResourceMutationOutcome> => {
      if (rename) {
        return onRenameLibraryFolder
          ? onRenameLibraryFolder(prompt.path ?? "", targetPath)
          : Promise.resolve({ ok: false, message: "" });
      }
      return onCreateLibraryFolder
        ? onCreateLibraryFolder(targetPath)
        : Promise.resolve({ ok: false, message: "" });
    };
  void Promise.resolve()
    .then(() => runFolderWrite())
    .then((outcome) => {
      if (!outcome.ok) {
        if (outcome.unconfirmed) {
          // The write may still have landed: reconcile with the host instead
          // of leaving a tree the user must refresh by hand.
          loadLibraryFolders({ quiet: true });
        } else {
          rollback();
        }
        setFolderPromptState({
          phase: "failed",
          message: outcome.unconfirmed
            ? localize(language, "folderUnconfirmed")
            : localizeValue(language, "folderFailed", outcome.message),
        });
        return;
      }
        // Immediate, local application: the folder is in the tree before any
        // refresh — a refresh only confirms the same fact.
        setLibraryFolders((current) =>
          prompt.mode === "rename"
            ? renameLibraryFolderPath(current ?? libraryFolderTree, prompt.path ?? "", targetPath)
            : addLibraryFolderPath(current ?? libraryFolderTree, targetPath),
        );
        if (prompt.mode === "rename") {
          setSelectedFolderPath(targetPath);
          setActiveFolderPath((current) =>
            current === prompt.path || current.startsWith(`${prompt.path}/`)
              ? `${targetPath}${current.slice((prompt.path ?? "").length)}`
              : current,
          );
          setExpandedFolderPaths((current) =>
            current.map((path) =>
              path === prompt.path || path.startsWith(`${prompt.path}/`)
                ? `${targetPath}${path.slice((prompt.path ?? "").length)}`
                : path,
            ),
          );
          const sourcePrefix = `collection:directory:${(prompt.path ?? "")
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/")}`;
          const targetPrefix = `collection:directory:${targetPath
            .split("/")
            .map((segment) => encodeURIComponent(segment))
            .join("/")}`;
          setExpandedCollectionIds((current) => {
            const next = new Set<string>();
            for (const id of current) {
              if (id === sourcePrefix || id.startsWith(`${sourcePrefix}/`)) {
                next.add(`${targetPrefix}${id.slice(sourcePrefix.length)}`);
              } else {
                next.add(id);
              }
            }
            return next;
          });
        } else {
          setSelectedFolderPath(targetPath);
          if (normalizedParent) {
            setExpandedFolderPaths((current) =>
              current.includes(normalizedParent) ? current : [...current, normalizedParent],
            );
            setExpandedCollectionIds((current) => {
              const parentNode = findTreeNodeByFolderPath(resourceTree, normalizedParent);
              if (!parentNode) {
                return current;
              }
              const next = new Set(current);
              next.add(parentNode.id);
              return next;
            });
          }
        }
        setFolderMutationState({
          phase: "ok",
          message: localizeValue(
            language,
            prompt.mode === "rename" ? "folderRenamed" : "folderCreated",
            targetPath,
          ),
        });
        setPendingTreeFocusId(directoryCollectionNodeId(targetPath));
        setFolderPrompt(undefined);
        setFolderPromptState(undefined);
        if (prompt.mode === "rename") {
          // A rename moves the resources inside the folder: refresh through the
          // Library's existing index action so their paths follow, and confirm
          // the folder listing in the background.
          refreshResources();
          loadLibraryFolders({ quiet: true });
        }
        if (prompt.moveResourceId) {
          runOrganizeAction({ action: "set_group", group: targetPath }, prompt.moveResourceId);
        }
      })
      .catch((error: unknown) => {
        rollback();
        setFolderPromptState({
          phase: "failed",
          message: localizeValue(language, "folderFailed", thrownReasonText(error)),
        });
      });
  };

  const openFolderRenamePrompt = (folderPath: string) => {
    if (!canWriteResources || !onRenameLibraryFolder) {
      return;
    }
    const normalized = normalizeLibraryFolderPath(folderPath);
    if (!normalized) {
      return;
    }
    setSelectedFolderPath(normalized);
    setFolderPromptState(undefined);
    setFolderPrompt({
      mode: "rename",
      parentPath: libraryFolderParentPath(normalized),
      path: normalized,
      value: libraryFolderName(normalized) || normalized,
    });
  };

  const requestFolderDelete = (path: string) => {
    if (!canWriteResources || !onDeleteLibraryFolder) {
      return;
    }
    setFolderDeletePath(path);
  };

  const confirmFolderDelete = () => {
    const path = folderDeletePath;
    if (!path || !onDeleteLibraryFolder || folderDeleteBusy) {
      return;
    }
    setFolderDeleteBusy(true);
    void Promise.resolve()
      .then(() => onDeleteLibraryFolder(path))
      .then((outcome) => {
        if (!outcome.ok) {
          setFolderMutationState({
            phase: "failed",
            message: outcome.unconfirmed
              ? localize(language, "folderUnconfirmed")
              : localizeValue(language, "folderFailed", outcome.message),
          });
          return;
        }
        // Trash semantics: the folder (and the resources inside it) left the
        // library; the local tree drops the subtree immediately and the
        // existing index refresh brings the moved records into the snapshot.
        setLibraryFolders((current) => removeLibraryFolderPath(current ?? libraryFolderTree, path));
        setSelectedFolderPath((current) => (current === path ? null : current));
        setActiveFolderPath((current) =>
          current === path || current.startsWith(`${path}/`)
            ? libraryFolderParentPath(path)
            : current,
        );
        setExpandedFolderPaths((current) => current.filter((entry) => entry !== path));
        setFolderMutationState({
          phase: "ok",
          message: localizeValue(language, "folderDeleted", path),
        });
        setFolderDeletePath(null);
        onRefreshDeletedResources?.();
        loadLibraryFolders({ quiet: true });
      })
      .catch((error: unknown) => {
        setFolderMutationState({
          phase: "failed",
          message: localizeValue(language, "folderFailed", thrownReasonText(error)),
        });
      })
      .finally(() => {
        setFolderDeleteBusy(false);
      });
  };

  return {
    confirmFolderDelete,
    openFolderCreatePrompt,
    openFolderRenamePrompt,
    openResourceRenamePrompt,
    requestFolderDelete,
    submitFolderPrompt,
  };
}

export type UseFolderPromptsAndOrganizeResult = ReturnType<typeof useFolderPromptsAndOrganize>;
