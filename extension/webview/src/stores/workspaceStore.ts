import { createDomainStore } from "./createDomainStore";
import {
  emptyWebviewSyncCursor,
  type WebviewOperationIdentity,
  type WebviewOperationPhase,
  type WebviewSyncCursor,
  type WebviewSyncStatus,
} from "../../../../shared/src/webviewSync";
import { createNeutralBootstrapData } from "../lib/neutralBootstrap";
import type { OperationMessageSurface } from "../lib/operationMessageGovernance";
import type {
  ActiveWorkbenchView,
  BootstrapData,
  LearningSection,
  LearningSurfaceAlignment,
  SidePanelProjectsPayload,
} from "../lib/types";
import { normalizeLearningSection, normalizeSidebarView } from "../lib/types";
import { postMessage } from "../lib/vscode";
import { composerDockDraftScope } from "../lib/composerDock";
import { composerSessionKeyFor, switchComposerScope } from "./bootstrapNormalizer";
import {
  persistCurrentLayoutSnapshot,
  rememberSurfaceScrollPosition,
  setLiveActiveView,
} from "./layoutPersistence";
import { operationBannerState } from "./streamingMerge";
import type {
  OperationMessage,
  PageContextState,
  WorkbenchLatestTokenUsage,
  WorkbenchMemoryState,
} from "./types";

export interface WorkspaceStoreState {
  runtimeDataGeneration?: string;
  sessionHistoryRestored?: boolean;
  liveResourceFocus?: boolean;
  telemetryOptIn?: boolean;
  workspaceName: string;
  sessionLabel: string;
  workspace?: BootstrapData["workspace"];
  connection: BootstrapData["connection"];
  liveContext: BootstrapData["liveContext"];
  profile: BootstrapData["profile"];
  globalUserProfile?: BootstrapData["globalUserProfile"];
  userRelationshipMaturity?: BootstrapData["userRelationshipMaturity"];
  memory: WorkbenchMemoryState;
  coachingState?: BootstrapData["coachingState"];
  learnerState?: BootstrapData["learnerState"];
  affectState?: BootstrapData["affectState"];
  teachingDecision?: BootstrapData["teachingDecision"];
  toneDecision?: BootstrapData["toneDecision"];
  implementationGuide?: BootstrapData["implementationGuide"];
  projectIdeas?: BootstrapData["projectIdeas"];
  projectAdaptationGuide?: BootstrapData["projectAdaptationGuide"];
  projectSources?: BootstrapData["projectSources"];
  principleNotes?: BootstrapData["principleNotes"];
  coachTurn?: BootstrapData["coachTurn"];
  coachFocus?: BootstrapData["coachFocus"];
  coachOrientation?: BootstrapData["coachOrientation"];
  workspaceProjection?: BootstrapData["workspaceProjection"];
  nextStepHint?: BootstrapData["nextStepHint"];
  suggestedActions: BootstrapData["suggestedActions"];
  latestTokenUsage?: WorkbenchLatestTokenUsage;
  activeView: ActiveWorkbenchView;
  learningDrawerOpen: boolean;
  learningSection: LearningSection;
  learningSurfaceAlignment: LearningSurfaceAlignment;
  appliedDraftIds: string[];
  sidePanelProjects: SidePanelProjectsPayload | null;
  pageContext: PageContextState;
  operationMessage?: OperationMessage;
  operationMessageSurface: OperationMessageSurface;
  latestOperationRequests: Record<string, string>;
  operations: Record<string, { identity: WebviewOperationIdentity; phase: WebviewOperationPhase }>;
  syncCursor: WebviewSyncCursor;
  syncStatus: WebviewSyncStatus;
  hasReceivedHostState: boolean;
  dockStaySendSurface: "plan" | "resources" | null;
  dockReturnNotice: "plan" | "resources" | null;
  setActiveView: (
    view: ActiveWorkbenchView,
    options?: {
      onSwitchScope?: (scope: string) => void;
      onPreserveReviewQueue?: (keep: boolean) => void;
      currentLayout?: () => Parameters<typeof switchComposerScope>[0];
    },
  ) => void;
  openLearningDrawer: (section?: LearningSection) => void;
  closeLearningDrawer: () => void;
  setLearningSection: (section: LearningSection) => void;
  setLearningSurfaceAlignment: (alignment: LearningSurfaceAlignment) => void;
  setPageContextIncludePage: (includePage: boolean) => void;
  clearPageSelection: () => void;
  requestSidePanelProjects: () => void;
  pinSidePanelProject: (workspaceId: string) => void;
  markDockStaySend: (surface: "plan" | "resources") => void;
  clearDockReturnNotice: () => void;
  setOperationMessage: (message?: OperationMessage, surface?: OperationMessageSurface) => void;
  clearOperationMessage: (expected: OperationMessage) => void;
  rememberSurfaceScroll: (key: string, position: number) => void;
}

export function createInitialWorkspaceSlice(): Omit<
  WorkspaceStoreState,
  | "setActiveView"
  | "openLearningDrawer"
  | "closeLearningDrawer"
  | "setLearningSection"
  | "setLearningSurfaceAlignment"
  | "setPageContextIncludePage"
  | "clearPageSelection"
  | "requestSidePanelProjects"
  | "pinSidePanelProject"
  | "markDockStaySend"
  | "clearDockReturnNotice"
  | "setOperationMessage"
  | "clearOperationMessage"
  | "rememberSurfaceScroll"
> {
  const neutral = createNeutralBootstrapData("offline");
  return {
    runtimeDataGeneration: neutral.runtimeDataGeneration,
    sessionHistoryRestored: neutral.sessionHistoryRestored,
    liveResourceFocus: neutral.liveResourceFocus,
    telemetryOptIn: neutral.telemetryOptIn,
    workspaceName: neutral.workspaceName,
    sessionLabel: neutral.sessionLabel,
    workspace: neutral.workspace,
    connection: neutral.connection,
    liveContext: neutral.liveContext,
    profile: neutral.profile,
    globalUserProfile: neutral.globalUserProfile,
    userRelationshipMaturity: neutral.userRelationshipMaturity,
    memory: neutral.memory,
    coachingState: neutral.coachingState,
    learnerState: neutral.learnerState,
    affectState: neutral.affectState,
    teachingDecision: neutral.teachingDecision,
    toneDecision: neutral.toneDecision,
    implementationGuide: neutral.implementationGuide,
    projectIdeas: neutral.projectIdeas,
    projectAdaptationGuide: neutral.projectAdaptationGuide,
    projectSources: neutral.projectSources,
    principleNotes: neutral.principleNotes,
    coachTurn: neutral.coachTurn,
    coachFocus: neutral.coachFocus,
    coachOrientation: neutral.coachOrientation,
    workspaceProjection: neutral.workspaceProjection,
    nextStepHint: neutral.nextStepHint,
    suggestedActions: neutral.suggestedActions,
    latestTokenUsage: undefined,
    activeView: "coach",
    learningDrawerOpen: false,
    learningSection: "goal",
    learningSurfaceAlignment: "left",
    appliedDraftIds: [],
    sidePanelProjects: null,
    pageContext: { includePage: false },
    operationMessage: undefined,
    operationMessageSurface: "global",
    latestOperationRequests: {},
    operations: {},
    syncCursor: emptyWebviewSyncCursor(),
    syncStatus: "current",
    hasReceivedHostState: false,
    dockStaySendSurface: null,
    dockReturnNotice: null,
  };
}

export const useWorkspaceStore = createDomainStore<WorkspaceStoreState>((set) => ({
  ...createInitialWorkspaceSlice(),
  setActiveView: (activeView, options) =>
    set((state) => {
      const legacySection = normalizeLearningSection(activeView);
      const normalized = normalizeSidebarView(activeView);
      setLiveActiveView(normalized);
      options?.onPreserveReviewQueue?.(activeView === "training" || legacySection === "practice");
      const nextDrawerOpen = Boolean(legacySection);
      const nextSection = legacySection ?? state.learningSection ?? "goal";
      if (options?.onSwitchScope) {
        options.onSwitchScope(composerDockDraftScope(normalized, composerSessionKeyFor(state)));
      }
      persistCurrentLayoutSnapshot({
        activeView: normalized,
        learningDrawerOpen: nextDrawerOpen,
        learningSection: nextSection,
      });
      return {
        activeView: normalized,
        learningDrawerOpen: nextDrawerOpen,
        learningSection: nextSection,
      };
    }),
  openLearningDrawer: (section) =>
    set((state) => {
      const nextSection = section ?? state.learningSection ?? "goal";
      persistCurrentLayoutSnapshot({ learningDrawerOpen: true, learningSection: nextSection });
      return { learningDrawerOpen: true, learningSection: nextSection };
    }),
  closeLearningDrawer: () =>
    set(() => {
      persistCurrentLayoutSnapshot({ learningDrawerOpen: false });
      return { learningDrawerOpen: false };
    }),
  setLearningSection: (section) =>
    set(() => {
      persistCurrentLayoutSnapshot({ learningSection: section });
      return { learningSection: section };
    }),
  setLearningSurfaceAlignment: (learningSurfaceAlignment) =>
    set(() => {
      persistCurrentLayoutSnapshot({ learningSurfaceAlignment });
      return { learningSurfaceAlignment };
    }),
  setPageContextIncludePage: (includePage) =>
    set((state) => ({
      pageContext: { ...(state.pageContext ?? {}), includePage },
    })),
  clearPageSelection: () => {
    postMessage({ type: "ui/dismissPageSelection" });
    set((state) => {
      const { selection: _selection, ...rest } = state.pageContext ?? {};
      return {
        pageContext: { ...rest, includePage: state.pageContext?.includePage ?? false },
      };
    });
  },
  requestSidePanelProjects: () => postMessage({ type: "ui/requestSidePanelProjects" }),
  pinSidePanelProject: (workspaceId) =>
    postMessage({ type: "ui/pinSidePanelProject", payload: { workspaceId } }),
  markDockStaySend: (surface) => set({ dockStaySendSurface: surface, dockReturnNotice: null }),
  clearDockReturnNotice: () => set({ dockReturnNotice: null }),
  setOperationMessage: (operationMessage, surface) =>
    set(operationBannerState(operationMessage, surface)),
  clearOperationMessage: (expected) =>
    set((state) =>
      state.operationMessage === expected
        ? { operationMessage: undefined, operationMessageSurface: "global" as const }
        : {},
    ),
  rememberSurfaceScroll: (key, position) => {
    rememberSurfaceScrollPosition(key, position);
  },
}));
