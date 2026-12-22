import type { CompanionInstallState } from "../../../../shared/src/companionInstallState";
import type {
  TrainerOperationCode,
  TrainerResourceOperationKind,
} from "../../../../shared/src/protocol";
import type { ProviderEndpointSpeedTestResult } from "../../../../shared/src/providerStatus";
import type {
  WebviewOperationIdentity,
  WebviewOperationPhase,
  WebviewSyncAck,
  WebviewSyncCursor,
  WebviewSyncEnvelope,
  WebviewSyncStatus,
} from "../../../../shared/src/webviewSync";
import type {
  BootstrapData,
  ResearchCitationPin,
  ResourceCaptureReceipt,
  ResourceTrainingHandoffResult,
  ResourceVersionCheckResult,
  TrainingNextHop,
} from "./sharedModelTypes";
import type {
  BrowserComposerSource,
  CoachSessionSummary,
  CoachSettingsRequest,
  LocalUsageInsights,
  MessageAttachment,
  SessionMessageRequest,
  StreamAgentStepEvent,
  StreamAgentToolCallEvent,
  StreamAgentToolResultEvent,
  StreamChunkEvent,
  StreamCompleteEvent,
  StreamErrorEvent,
  StreamMessageRequest,
  StreamProcessNoteEvent,
  StreamReasoningEvent,
  TrainingPersistenceAck,
} from "./streamAndRequestTypes";

export * from "./sharedModelTypes";
export * from "./streamAndRequestTypes";
export type { ProviderEndpointSpeedTestResult };
export type { ProviderProbeUsage } from "../../../../shared/src/providerTest";

interface RestoreViewPayload {
  sessionId?: string;
  activeView?: string;
  focusProviderApiKey?: boolean;
  trainingSubmode?: string;
  trainingRestoreTarget?: "next_hop";
  trainingCardId?: string;
  latestTrainingNextHop?: TrainingNextHop;
  resourceSurface?: string;
  resourceId?: string;
  resourceDetailId?: string;
  sandboxPath?: string;
  previewPath?: string;
  workspaceLabel?: string;
  resumeReason?: string;
  focusArea?: string;
  currentStageTitle?: string;
  latestSummary?: string;
}

export interface DebugVisibleTrainingFacts {
  surface: "training";
  activeView: string;
  restoreKind?: string;
  surfaceMode?: string;
  activeSubmode?: string;
  visibleTitle?: string;
  visibleSummary?: string;
  visibleMeta?: string;
  visibleCaption?: string;
  latestReviewQueueActionSummary?: string;
  latestReviewQueueEventType?: string;
  latestReviewQueueAttemptKind?: string;
  latestReviewQueueAuthoritySource?: string;
  latestReviewQueueCurrentSubmode?: string;
  nextHopVisible?: boolean;
  nextHopTitle?: string;
  nextHopStatus?: string;
  nextHopContinueIn?: string;
  nextHopCandidateType?: string;
  nextHopTargetKind?: string;
  nextHopTargetId?: string;
  nextHopPlanEvidenceId?: string;
  singleCardImmersive?: boolean;
  routeStripCollapsedByDefault?: boolean;
  cardOnlyMode?: boolean;
  secondaryPanelsCollapsedByDefault?: boolean;
}

export interface DebugVisibleResourcesFacts {
  surface: "resources";
  activeView: string;
  activeSurface?: string;
  visibleTitle?: string;
  visibleSummary?: string;
  visibleMeta?: string;
  resourceDetailVisible?: boolean;
  resourceDetailId?: string;
  resourceDetailTitle?: string;
  selectedResourceId?: string;
  selectedSandboxPath?: string;
  previewPath?: string;
  capabilityHeadline?: string;
  capabilityFacts?: string[];
  networkCapabilityFacts?: string[];
  degradationNote?: string;
  skillGateStatusText?: string;
  skillGateOperationText?: string;
  permissionState?: string;
  networkExecutionStatus?: string;
  networkReasonCode?: string;
  diagnosticsDefaultOpen?: boolean;
  singleWorkbenchSurface?: boolean;
  compactMode?: boolean;
  modebarHiddenInCompact?: boolean;
  detailPaneVisible?: boolean;
  sandboxPaneVisible?: boolean;
  previewPaneVisible?: boolean;
}

export interface DebugVisibleWorkbenchFacts {
  activeView: string;
  training?: DebugVisibleTrainingFacts;
  resources?: DebugVisibleResourcesFacts;
}

export interface SidePanelProject {
  workspaceId: string;
  workspaceName: string;
  focused: boolean;
}

export interface SidePanelProjectsPayload {
  connection: "connected" | "offline" | "needs-pairing";
  workspaceId: string;
  workspaceName: string;
  pinnedWorkspaceId: string;
  projects?: SidePanelProject[];
}

export type WebviewAction = WebviewActionBody & { operation?: WebviewOperationIdentity };
type WebviewActionBody =
  | { type: "state/ack"; payload: WebviewSyncAck }
  | { type: "request/bootstrap" }
  | { type: "settings/primeProviderModels" }
  | { type: "command/execute"; payload: { commandId: string; payload?: unknown } }
  | { type: "provider/cancelTest"; payload: { requestId: string } } | { type: "session/fetchBlob"; payload: { requestId: string; blobId: string } }
  | { type: "session/sendMessage"; payload: SessionMessageRequest }
  | { type: "session/sendStreamMessage"; payload: StreamMessageRequest }
  | { type: "session/cancelStreamMessage"; payload?: { messageId?: string } }
  | { type: "session/steerStreamMessage"; payload?: { text: string } }
  | { type: "ui/dismissPageSelection" }
  | { type: "ui/captureScreenshot" }
  | { type: "ui/openInVsCode"; payload?: { target?: string } }
  | { type: "ui/requestSidePanelProjects" }
  | { type: "ui/pinSidePanelProject"; payload?: { workspaceId?: string } }
  | { type: "workspace/openFile"; payload: { path: string; line?: number; endLine?: number } }
  | { type: "settings/saveCoach"; payload: CoachSettingsRequest }
  | { type: "ui/liveFollow"; payload: { enabled: boolean } }
  | { type: "ui/coachDraftPrefillApplied"; payload: { draftId: string } }
  | { type: "plan/generate" }
  | { type: "plan/freeze"; payload: { frozen: boolean } }
  | { type: "task/next" }
  | {
      type: "resource/upload";
      payload?: {
        mode?: "files" | "folder" | "workspace" | "url";
        __trainerResourceOperationId?: string;
      };
    }
  | {
      type: "resource/open";
      payload: {
        resourceId: string;
        line?: number;
        page?: number;
        openSource?: boolean;
        researchCitation?: ResearchCitationPin;
      };
    }
  | { type: "ui/focus"; payload: { target: "conversation" | "task" | "evaluation" } }
  | { type: "ui/collapseToSidebar" };

export interface HostProviderTestSummary {
  ok?: boolean;
  errorCategory?: string;
  statusCode?: number;
  retryable?: boolean;
}

export interface LibraryMigrationSummary {
  status?: "preview" | "confirmation_required" | "complete" | "partial";
  workspace_id?: string;
  dry_run?: boolean;
  resources?: number;
  originals_to_delete?: number;
  records_to_mark?: number;
  convertible?: number;
  originals_kept?: number;
  kept_originals?: string[];
  manifest?: Array<Record<string, unknown>>;
  manifest_path?: string;
  failures?: Array<Record<string, unknown>>;
}

export interface LibraryMigrationHostAnswer {
  ok: boolean;
  message: string;
  summary?: LibraryMigrationSummary;
  unconfirmed?: boolean;
}

export type HostMessage = HostMessageBody & { scope?: WebviewSyncCursor; operation?: WebviewOperationIdentity; operationPhase?: WebviewOperationPhase };
type HostMessageBody =
  | { type: "operation/lifecycle"; payload: { identity: WebviewOperationIdentity; phase: WebviewOperationPhase } }
  | { type: "state/syncStatus"; payload: { status: WebviewSyncStatus; generation: number } }
  | { type: "stageMaterials/settled"; payload: { workspaceId: string; planId: string; stageId: string } }
  | { type: "skills/draftResult"; payload: { requestId: string; ok: boolean; draft?: { trigger: string; title: string; detail: string; prompt: string; source: "model" | "template" }; message?: string } } | { type: "session/blob"; payload: { requestId: string; blobId: string; ok: boolean; content?: string; error?: string } }
  | { type: "insights/localUsageResult"; payload: { requestId: string; ok: boolean; insights?: LocalUsageInsights; message?: string } }
  | {
      type: "browserCapture/statusResult";
      payload: {
        prepared: boolean;
        paired: boolean;
        capturedCount?: number | null;
        version?: string;
        zipPath?: string;
        targetDir?: string;
      };
    }
  | {
      type: "browserCapture/installResult";
      payload: {
        ok: boolean;
        zipPath?: string;
        zipFileName?: string;
        targetDir?: string;
        version?: string;
        revealed?: boolean;
        openedBrowser?: string;
        extensionsUrl?: string;
        handshakeSeeded?: boolean;
        message?: string;
      };
    }
  | { type: "bootstrap"; payload: BootstrapData; sync?: WebviewSyncEnvelope }
  | { type: "state/patch"; payload: Partial<BootstrapData>; sync?: WebviewSyncEnvelope }
  | {
      type: "operation/status";
      payload: {
        tone: "info" | "success" | "error";
        message: string;
        code?: TrainerOperationCode;
        curated?: boolean;
        currentRevision?: string;
        gateKind?: "no_live" | "leftover";
        resourceOperation?: { kind: TrainerResourceOperationKind; requestId: string };
        phase?: string;
        surface?: "global" | "stream";
        providerTest?: HostProviderTestSummary;
        openInVsCode?: string;
        resourceCapture?: ResourceCaptureReceipt;
        resourceVersionResults?: ResourceVersionCheckResult[];
      };
    }
  | { type: "training/resourceHandoff"; payload: ResourceTrainingHandoffResult }
  | { type: "training/persistenceAck"; payload: TrainingPersistenceAck }
  | { type: "provider/speedTest"; payload: { results: ProviderEndpointSpeedTestResult[] } }
  | {
      type: "session/list";
      payload: { ok: boolean; sessions: CoachSessionSummary[]; message?: string };
    }
  | { type: "ui/restoreView"; payload: RestoreViewPayload }
  | { type: "ui/openReviewQueue" }
  | { type: "ui/pageContext"; payload: { selection?: string; title?: string; url?: string; includePage?: boolean } }
  | { type: "ui/screenshotCaptured"; payload: { dataUrl: string; title?: string; url?: string; directAttach?: boolean } }
  | { type: "ui/sessionForked"; payload: { sessionId: string; parentSessionId: string; anchorMessageId?: string } }
  | { type: "ui/sidePanelProjects"; payload: SidePanelProjectsPayload }
  | { type: "stream/steerRejected"; payload: { text: string; reason?: string } }
  | {
      type: "ui/coachPrompt";
      payload: {
        draft: string;
        source?: "commandPalette" | "recovery";
        submit?: boolean;
        preserveExistingDraft?: boolean;
        closedBookAssessment?: boolean;
        attachments?: MessageAttachment[];
      };
    }
  | { type: "ui/openResource"; resourceId: string }
  | { type: "ui/coachDraftPrefill"; text: string; draftId?: string; workspaceId?: string; source?: Omit<BrowserComposerSource, "id"> }
  | {
      type: "library/folders";
      payload: { operationId?: string; ok: boolean; folders?: unknown; message?: string };
    }
  | {
      type: "library/migration";
      payload: {
        operationId?: string;
        ok: boolean;
        message?: string;
        summary?: LibraryMigrationSummary;
      };
    }
  | {
      type: "resource/projectStructure";
      payload: { requestId: string; ok: boolean; message?: string; structure?: unknown };
    }
  | { type: "stream/start"; payload: { messageId: string } }
  | { type: "stream/chunk"; payload: StreamChunkEvent }
  | { type: "stream/reasoning"; payload: StreamReasoningEvent }
  | { type: "stream/process_note"; payload: StreamProcessNoteEvent }
  | { type: "stream/complete"; payload: StreamCompleteEvent }
  | { type: "stream/error"; payload: StreamErrorEvent }
  | { type: "stream/cancelled"; payload: { messageId?: string; partialContent?: string } }
  | { type: "stream/tool_call"; payload: StreamAgentToolCallEvent }
  | { type: "stream/tool_result"; payload: StreamAgentToolResultEvent }
  | { type: "stream/step"; payload: StreamAgentStepEvent }
  | {
      type: "stream/stage";
      payload: {
        messageId?: string;
        kind?: "starting" | "prepare" | "think" | "reason" | "retrieve" | "download" | "organize" | "cards" | "finalize";
        toolName?: string;
        agentic?: boolean;
      };
    }
  | {
      type: "resourceOrganization/pending";
      payload: { pending: boolean; operationCount?: number };
    }
  | {
      type: "remoteVerification/started";
      payload: { sessionId: string; cardId?: string; spec: { executable: string; args: string[] } };
    }
  | {
      type: "remoteVerification/stream";
      payload: { sessionId: string; cardId?: string; stream: "stdout" | "stderr"; text: string };
    }
  | {
      type: "remoteCompanion/state";
      payload: { state: CompanionInstallState; remoteName?: string };
    }
  | {
      type: "remoteVerification/finished";
      payload: {
        sessionId: string;
        cardId?: string;
        state: "completed" | "cancelled" | "timed_out" | "spawn_failed" | "connection_lost";
        exitCode: number | null;
        passed?: boolean;
        summary: string;
      };
    };

