import { composerDockDraftScope } from "../lib/composerDock";
import { appUiCopy } from "../lib/i18n/appUiCopy";
import {
  COACH_DRAFT_APPLIED_LIMIT,
  normalizeLearningSection,
  normalizeSidebarView,
  type ActiveWorkbenchView,
  type HostMessage,
} from "../lib/types";
import { sanitizeVisibleData, sanitizeVisibleText } from "../lib/visibleText";
import { postMessage } from "../lib/vscode";
import { composerSessionKeyFor, switchComposerScope } from "./bootstrapNormalizer";
import { persistCurrentLayoutSnapshot, setLiveActiveView } from "./layoutPersistence";
import { useLibraryStore } from "./libraryStore";
import { useSettingsStore } from "./settingsStore";
import {
  applyLayoutToStores,
  composeBootstrapData,
  composePersistedLayout,
} from "./snapshotBridge";
import { operationBannerState } from "./streamingMerge";
import { useTrainingStore } from "./trainingStore";
import { useWorkspaceStore } from "./workspaceStore";

export function applyCoachDraftPrefillMessage(
  message: Extract<HostMessage, { type: "ui/coachDraftPrefill" }>,
): void {
  const ws = useWorkspaceStore.getState();
  const draft = sanitizeVisibleText(message.text).trim();
  const workspaceId = ws.syncCursor.workspaceId || ws.memory.workspace?.workspaceId;
  if (message.workspaceId && message.workspaceId !== workspaceId) return;
  const draftId = typeof message.draftId === "string" ? message.draftId.trim() : "";
  const alreadyApplied = Boolean(draftId) && ws.appliedDraftIds.includes(draftId);
  if (draft && !alreadyApplied) {
    const currentView = ws.activeView;
    const targetView =
      !message.source || currentView === "settings"
        ? "coach"
        : currentView === "training" || currentView === "progress"
          ? "plan"
          : currentView;
    setLiveActiveView(targetView);
    const data = composeBootstrapData();
    const layout = composePersistedLayout();
    const targetScope = composerDockDraftScope(targetView, composerSessionKeyFor(data));
    const drafts = layout.composerDraftScope
      ? { ...layout.composerDrafts, [layout.composerDraftScope]: layout.composerDraft }
      : { ...(layout.composerDrafts ?? {}) };
    const existingDraft = String(drafts[targetScope] ?? "").trim();
    const nextDraft =
      existingDraft && !existingDraft.includes(draft)
        ? `${existingDraft}\n\n${draft}`
        : existingDraft || draft;
    drafts[targetScope] = nextDraft;
    const nextLayout = persistCurrentLayoutSnapshot({
      activeView: targetView,
      ...(!message.source ? { learningDrawerOpen: false } : {}),
      composerDraftScope: targetScope,
      composerDrafts: drafts,
      composerDraft: nextDraft,
      ...(message.source && draftId
        ? {
            composerBrowserSources: {
              ...layout.composerBrowserSources,
              [targetScope]: { ...message.source, id: draftId, prefill: draft },
            },
          }
        : {}),
      ...(draftId
        ? { appliedDraftIds: [...ws.appliedDraftIds, draftId].slice(-COACH_DRAFT_APPLIED_LIMIT) }
        : {}),
    });
    applyLayoutToStores(nextLayout);
  }
  if (draftId) {
    postMessage({ type: "ui/coachDraftPrefillApplied", payload: { draftId } });
  }
}

export function applyRestoreViewMessage(
  message: Extract<HostMessage, { type: "ui/restoreView" }>,
): void {
  const payload = sanitizeVisibleData(message.payload);
  const ws = useWorkspaceStore.getState();
  const training = useTrainingStore.getState();
  const library = useLibraryStore.getState();
  const rawRequestedView =
    payload.activeView === "practice"
      ? "training"
      : typeof payload.activeView === "string"
        ? payload.activeView
        : ws.activeView;
  const requestedSection = normalizeLearningSection(rawRequestedView);
  const requestedView = normalizeSidebarView(rawRequestedView);
  const restoredNextHop = payload.latestTrainingNextHop;
  if (rawRequestedView === "training") {
    const prevTs = training.workspaceTrainingState;
    useTrainingStore.setState({
      workspaceTrainingState: {
        ...prevTs,
        latestTrainingSubmode: payload.trainingSubmode ?? prevTs?.latestTrainingSubmode,
        latestLearningFocusArea: payload.focusArea ?? prevTs?.latestLearningFocusArea,
        latestTrainingNextHop: restoredNextHop ?? prevTs?.latestTrainingNextHop,
        selectedCardId: restoredNextHop?.targetId ?? prevTs?.selectedCardId,
        selectedCardType: restoredNextHop?.cardType ?? prevTs?.selectedCardType ?? "practice",
        selectedCardTitle:
          restoredNextHop?.cardTitle ?? restoredNextHop?.title ?? prevTs?.selectedCardTitle,
        selectedCardStatus: prevTs?.selectedCardStatus ?? "active",
      },
      trainingRestoreContext:
        payload.trainingRestoreTarget || restoredNextHop
          ? { target: payload.trainingRestoreTarget ?? (restoredNextHop ? "next_hop" : undefined) }
          : undefined,
    });
  }
  if (requestedView === "resources") {
    useLibraryStore.setState({
      resourceRestoreContext:
        payload.resourceSurface === "detail"
          ? {
              surface: "detail",
              resourceId: payload.resourceDetailId ?? payload.resourceId,
              focusArea: payload.focusArea,
              summary: payload.latestSummary,
            }
          : payload.resourceSurface === "sandbox"
            ? {
                surface: "sandbox",
                focusArea: payload.focusArea,
                sandboxPath: payload.sandboxPath,
                previewPath: payload.previewPath,
                summary: payload.latestSummary,
              }
            : library.resourceRestoreContext,
    });
  }
  useTrainingStore.setState({
    requestedTrainingCardId:
      typeof payload.trainingCardId === "string" && payload.trainingCardId.trim()
        ? payload.trainingCardId.trim()
        : null,
  });
  setLiveActiveView(requestedView as ActiveWorkbenchView);
  applyLayoutToStores(
    persistCurrentLayoutSnapshot({
      activeView: requestedView,
      learningDrawerOpen: Boolean(requestedSection),
      learningSection: requestedSection ?? ws.learningSection ?? "goal",
    }),
  );
}

export function applyCoachPromptMessage(
  message: Extract<HostMessage, { type: "ui/coachPrompt" }>,
): void {
  const draft = sanitizeVisibleText(message.payload.draft).trim();
  if (!draft) return;
  setLiveActiveView("coach");
  const ws = useWorkspaceStore.getState();
  const layout = composePersistedLayout();
  const coachScope = composerDockDraftScope(
    "coach",
    `${ws.memory.workspace?.resourceSandbox?.effectivePath ?? ws.memory.workspace?.workspaceId ?? ws.workspaceName}\u0000${ws.sessionLabel}`,
  );
  if (message.payload.submit === true) {
    applyLayoutToStores(
      persistCurrentLayoutSnapshot({
        ...switchComposerScope(layout, coachScope),
        activeView: "coach",
        learningDrawerOpen: false,
      }),
    );
    return;
  }
  const drafts = layout.composerDraftScope
    ? { ...layout.composerDrafts, [layout.composerDraftScope]: layout.composerDraft }
    : { ...(layout.composerDrafts ?? {}) };
  const preserveExisting = message.payload.preserveExistingDraft === true;
  const existingDraft = String(drafts[coachScope] ?? "");
  const nextDraft =
    preserveExisting && existingDraft.trim().length > 0
      ? existingDraft.includes(draft)
        ? existingDraft
        : `${existingDraft.trimEnd()}\n\n${draft}`
      : draft;
  drafts[coachScope] = nextDraft;
  applyLayoutToStores(
    persistCurrentLayoutSnapshot({
      activeView: "coach",
      learningDrawerOpen: false,
      composerDraftScope: coachScope,
      composerDrafts: drafts,
      composerDraft: nextDraft,
    }),
  );
}

export function applyOpenResourceMessage(
  message: Extract<HostMessage, { type: "ui/openResource" }>,
): void {
  const resourceId = String(message.resourceId ?? "").trim();
  if (!resourceId) return;
  const library = useLibraryStore.getState();
  const language = useSettingsStore.getState().composerLanguage;
  const exists = library.resources.some((resource) => resource.id === resourceId);
  setLiveActiveView("resources");
  if (!exists) {
    useWorkspaceStore.setState(
      operationBannerState(
        {
          tone: "info",
          message: appUiCopy(
            language,
            "\u8fd9\u6761\u8d44\u6599\u5df2\u4e0d\u5728\u8d44\u6599\u5e93\u4e2d\u3002\u53ef\u4ee5\u5237\u65b0\u8d44\u6599\u5e93\uff0c\u6216\u91cd\u65b0\u91c7\u96c6\u8fd9\u4e2a\u9875\u9762\u3002",
          ),
        },
        "resources",
      ),
    );
    useLibraryStore.setState({ resourceRestoreContext: undefined });
  } else {
    useWorkspaceStore.setState(operationBannerState(undefined));
    useLibraryStore.setState({ resourceRestoreContext: { surface: "detail", resourceId } });
  }
  applyLayoutToStores(
    persistCurrentLayoutSnapshot({ activeView: "resources", learningDrawerOpen: false }),
  );
}
