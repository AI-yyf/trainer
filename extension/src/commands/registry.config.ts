import {
  createProviderProfileFromDraftCommand,
  clearProviderCommand,
  configureProviderCommand,
  createProviderProfileFromTemplateCommand,
  startProviderTrialCommand,
  switchProviderProfileCommand,
  testProviderCommand,
} from './providerCommands';
import {
  openWorkspaceConfigCommand,
  primeProviderModelsState,
  refreshProviderProfilesCommand,
  refreshProviderModelsCommand,
  saveProviderFromWebviewCommand,
  providerSpeedTestCommand,
  setProviderThinkingCommand,
  switchProviderModelCommand,
} from './providerWebviewCommands';
import { evaluateCurrentFileCommand, evaluateSelectionCommand } from './evaluationCommands';
import { goalControlCommand } from './goalCommands';
import {
  debugRestoreViewCommand,
  recordUserFeedbackCommand,
  refreshMemoryCommand,
  refreshWorkspaceAuthorityCommand,
  trainingRestoreOrchestrationCommand,
  userIdentityRefreshCommand,
  userMemoryConfirmCommand,
  userMemoryCreateCommand,
  userMemoryDeleteCommand,
  userMemoryUpdateCommand,
  userProfileSaveCommand,
  userSkillsSaveCommand,
  userSoulSaveCommand,
} from './memoryCommands';
import { openViewInEditorCommand, openWorkbenchCommand } from './openWorkbench';
import { generateSkillDraftCommand } from './skillCommands';
import { refreshLocalUsageCommand } from './insightsCommands';
import { openCoachScenarioCommand } from './coachScenarioCommands';
import { refreshTelemetryStatusCommand, setTelemetryOptInCommand } from './telemetryCommands';
import {
  chooseSandboxRootCommand,
  createSandboxFileCommand,
  createSandboxDirectoryCommand,
  chooseManagedDataFolderCommand,
  deleteSandboxPathsCommand,
  deleteSandboxPathCommand,
  deleteResourceCommand,
  confirmResourceOrganizationCommand,
  cancelResourceOrganizationCommand,
  restoreResourceCommand,
  refreshResourceTrashCommand,
  indexResourcesCommand,
  openResourceCommand,
  refreshSandboxCommand,
  revealSandboxPathCommand,
  renameSandboxPathCommand,
  resetManagedDataFolderCommand,
  moveManagedDataUnderRootCommand,
  resetSandboxRootCommand,
  restoreSandboxPathCommand,
  searchResourcesCommand,
  uploadResourceCommand,
  saveResearchBriefCommand,
  captureResourceCommand,
  linkResourceToLearningCommand,
  checkResourceVersionsCommand,
  organizeResourceCommand,
  exportResourceCommand,
  markdownOnlyMigrationCommand,
} from './resourceCommands';
import {
  libraryFoldersListCommand,
  libraryFoldersCreateCommand,
  libraryFoldersRenameCommand,
  libraryFoldersDeleteCommand,
} from './libraryFolderCommands';
import { projectStructureCommand } from './projectStructureCommands';
import {
  createGlobalPlanCommand,
  generatePlanCommand,
  linkCurrentProjectPlanCommand,
  nextTaskCommand,
  activateCoachSessionCommand,
  deleteSessionCommand,
  listCoachSessionsCommand,
  renameSessionCommand,
  restartSessionCommand,
  restartSidecarCommand,
  replayLatestCoachCheckpointCommand,
  resumeLatestCoachCheckpointCommand,
  saveCoachSettingsCommand,
  sendMessageCommand,
  sendStreamMessageCommand,
  cancelStreamMessageCommand,
  steerStreamMessageCommand,
  specifyTaskCommand,
  stopSidecarCommand,
  updatePlanCommand,
  exportChatCommand,
} from './sessionCommands';
import { generateStageMaterialCommand } from './stageMaterialCommands';
import { openWorkspaceFileCommand } from './workspaceFileCommands';
import { askCoachAboutEditorSelectionCommand } from './editorSelectionCommands';
import { openReviewQueueCommand } from './trainingCommands';
import { installRemoteCompanionCommand } from './remoteCompanionCommands';
import {
  remoteCompanionStateCommand,
  remoteVerifyActiveFileCommand,
  remoteVerifyCancelCommand,
  remoteVerifyCommand,
} from './remoteVerificationCommands';
import {
  browserCapturePairingCodeCommand,
  browserCookieStatusCommand,
  importBrowserCookiesCommand,
  launchBrowserCaptureCommand,
  installBrowserCaptureCommand,
  installBrowserCaptureForBrowserCommand,
  browserCaptureStatusCommand,
  openBrowserExtensionsPageCommand,
  openBrowserLoginProfileCommand,
  revokeBrowserCapturePairingCommand,
} from './browserCaptureCommands';
import {
  flashcardCreateCommand,
  evidenceAdoptCommand,
  evidenceDeferCommand,
  evidenceEnqueueCommand,
  evidenceRefreshQueueCommand,
  evidenceRejectCommand,
  trainingCardMarkImportantCommand,
  trainingCardLibraryCommand,
  trainingCardMergeCommand,
  trainingCardSetPriorityCommand,
  trainingCardStatusTransitionCommand,
  trainingDependencySkillMapActionCommand,
  trainingFlashcardAnswerCommand,
  trainingGenerateCardCommand,
  trainingPracticeReturnCommand,
  trainingAttemptCloseCommand,
  trainingAttemptEvidenceCommand,
  trainingAttemptProjectionCommand,
  trainingAttemptRecoverCommand,
  trainingAttemptStartCommand,
  trainingAttemptUpdateCommand,
  trainingReflectCommand,
  trainingReliabilityControlCommand,
  trainingReviewArtifactActionCommand,
  trainingReviewQueueActionCommand,
  trainingReturnCommand,
  trainingScenarioLabActionCommand,
  trainingTheoryDrillAnswerCommand,
} from './trainingCommands';
import { COMMAND_IDS } from '../core/constants';
import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import {
  adoptWorkspaceProjectCommand,
  backupTrainerWorkspaceCommand,
  browseWorkspaceProjectCommand,
  chooseTrainerWorkspaceRootCommand,
  trustWorkspaceWindowCommand,
  chooseWorkspaceProjectCommand,
  connectRemoteProjectCommand,
  createStudyProjectCommand,
  ignoreWorkspaceProjectCommand,
  deleteWorkspaceProjectCommand,
  retryWorkspaceAdmissionCommand,
  continueWorkspaceAdmissionCommand,
  abandonWorkspaceAdmissionCommand,
  migrateTrainerWorkspaceRootCommand,
  restoreTrainerWorkspaceBackupCommand,
} from './workspaceAdmissionCommands';

interface CommandRegistration {
  commandId: string;
  register: (
    ctx: CommandContext,
    payload?: unknown,
  ) => CommandExecutionResult | Promise<CommandExecutionResult>;
}

/**
 * Declarative command registration table. Order matters: entries are registered
 * in array order and must match the historical registration order exactly.
 */
export function buildCommandRegistrations(context: CommandContext): CommandRegistration[] {
  return [
    { commandId: COMMAND_IDS.openWorkbench, register: (ctx) => openWorkbenchCommand(ctx) },
    {
      commandId: COMMAND_IDS.openViewInEditor,
      register: (ctx, payload) => openViewInEditorCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.configureProvider, register: (ctx) => configureProviderCommand(ctx) },
    { commandId: COMMAND_IDS.saveProvider, register: (ctx, payload) => saveProviderFromWebviewCommand(ctx, payload) },
    { commandId: COMMAND_IDS.providerSpeedTest, register: (ctx, payload) => providerSpeedTestCommand(ctx, payload) },
    { commandId: COMMAND_IDS.clearProvider, register: (ctx) => clearProviderCommand(ctx) },
    {
      commandId: COMMAND_IDS.testProvider,
      register: (ctx, payload) =>
        testProviderCommand(ctx, payload as Parameters<typeof testProviderCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.refreshProviderModels,
      register: (ctx, payload) =>
        refreshProviderModelsCommand(ctx, payload as Parameters<typeof refreshProviderModelsCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.primeProviderModels,
      register: (ctx) => primeProviderModelsState(ctx).then(() => ({ ok: true })),
    },
    {
      commandId: COMMAND_IDS.useProviderTemplate,
      register: (ctx, payload) =>
        createProviderProfileFromTemplateCommand(
          ctx,
          payload as Parameters<typeof createProviderProfileFromTemplateCommand>[1],
        ),
    },
    {
      commandId: COMMAND_IDS.switchProviderProfile,
      register: (ctx, payload) =>
        switchProviderProfileCommand(ctx, payload as Parameters<typeof switchProviderProfileCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.switchProviderModel,
      register: (ctx, payload) =>
        switchProviderModelCommand(ctx, payload as Parameters<typeof switchProviderModelCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.setProviderThinking,
      register: (ctx, payload) =>
        setProviderThinkingCommand(ctx, payload as Parameters<typeof setProviderThinkingCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.saveProviderProfile,
      register: (ctx, payload) =>
        createProviderProfileFromDraftCommand(
          ctx,
          payload as Parameters<typeof createProviderProfileFromDraftCommand>[1],
        ),
    },
    { commandId: COMMAND_IDS.refreshProviderProfiles, register: (ctx) => refreshProviderProfilesCommand(ctx) },
    { commandId: COMMAND_IDS.openWorkspaceConfig, register: (ctx) => openWorkspaceConfigCommand(ctx) },
    { commandId: COMMAND_IDS.restartSidecar, register: (ctx) => restartSidecarCommand(ctx) },
    { commandId: COMMAND_IDS.stopSidecar, register: (ctx) => stopSidecarCommand(ctx) },
    { commandId: COMMAND_IDS.sendMessage, register: (ctx, payload) => sendMessageCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.sendStreamMessage,
      register: (ctx, payload) => sendStreamMessageCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.cancelStreamMessage,
      register: (ctx, payload) => cancelStreamMessageCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.steerStreamMessage,
      register: (ctx, payload) => steerStreamMessageCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.resumeLatestCoachCheckpoint, register: (ctx) => resumeLatestCoachCheckpointCommand(ctx) },
    { commandId: COMMAND_IDS.replayLatestCoachCheckpoint, register: (ctx) => replayLatestCoachCheckpointCommand(ctx) },
    { commandId: COMMAND_IDS.listCoachSessions, register: (ctx) => listCoachSessionsCommand(ctx) },
    {
      commandId: COMMAND_IDS.activateCoachSession,
      register: (ctx, payload) =>
        activateCoachSessionCommand(ctx, payload as Parameters<typeof activateCoachSessionCommand>[1]),
    },
    { commandId: COMMAND_IDS.newCoachSession, register: (ctx) => restartSessionCommand(ctx) },
    { commandId: COMMAND_IDS.coachRemoteBoundary, register: (ctx) => openCoachScenarioCommand(ctx, 'remoteBoundary') },
    { commandId: COMMAND_IDS.installRemoteCompanion, register: (ctx) => installRemoteCompanionCommand(ctx) },
    { commandId: COMMAND_IDS.remoteVerify, register: (ctx, payload) => remoteVerifyCommand(ctx, payload) },
    { commandId: COMMAND_IDS.remoteVerifyActiveFile, register: (ctx, payload) => remoteVerifyActiveFileCommand(ctx, payload) },
    { commandId: COMMAND_IDS.remoteVerifyCancel, register: (ctx) => remoteVerifyCancelCommand(ctx) },
    { commandId: COMMAND_IDS.remoteCompanionState, register: (ctx) => remoteCompanionStateCommand(ctx) },
    { commandId: COMMAND_IDS.coachDebugLoop, register: (ctx) => openCoachScenarioCommand(ctx, 'debugLoop') },
    {
      commandId: COMMAND_IDS.coachFunctionContract,
      register: (ctx) => openCoachScenarioCommand(ctx, 'functionContract'),
    },
    {
      commandId: COMMAND_IDS.coachConceptMastery,
      register: (ctx) => openCoachScenarioCommand(ctx, 'conceptMastery'),
    },
    {
      commandId: COMMAND_IDS.coachVocabularyRecall,
      register: (ctx) => openCoachScenarioCommand(ctx, 'vocabularyRecall'),
    },
    {
      commandId: COMMAND_IDS.coachMathDerivation,
      register: (ctx) => openCoachScenarioCommand(ctx, 'mathDerivation'),
    },
    {
      commandId: COMMAND_IDS.coachWritingRevision,
      register: (ctx) => openCoachScenarioCommand(ctx, 'writingRevision'),
    },
    {
      commandId: COMMAND_IDS.coachReadingTransfer,
      register: (ctx) => openCoachScenarioCommand(ctx, 'readingTransfer'),
    },
    { commandId: COMMAND_IDS.generatePlan, register: (ctx, payload) => generatePlanCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.stageMaterialGenerate,
      register: (ctx, payload) => generateStageMaterialCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.updatePlan, register: (ctx, payload) => updatePlanCommand(ctx, payload) },
    { commandId: COMMAND_IDS.createGlobalPlan, register: (ctx, payload) => createGlobalPlanCommand(ctx, payload) },
    { commandId: COMMAND_IDS.linkCurrentProjectPlan, register: (ctx) => linkCurrentProjectPlanCommand(ctx) },
    { commandId: COMMAND_IDS.taskSpecify, register: (ctx, payload) => specifyTaskCommand(ctx, payload) },
    { commandId: COMMAND_IDS.nextTask, register: (ctx, payload) => nextTaskCommand(ctx, payload) },
    { commandId: COMMAND_IDS.uploadResource, register: (ctx, payload) => uploadResourceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.saveResearchBrief, register: (ctx, payload) => saveResearchBriefCommand(ctx, payload) },
    { commandId: COMMAND_IDS.indexResources, register: (ctx) => indexResourcesCommand(ctx) },
    { commandId: COMMAND_IDS.searchResources, register: (ctx, payload) => searchResourcesCommand(ctx, payload) },
    { commandId: COMMAND_IDS.deleteResource, register: (ctx, payload) => deleteResourceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.libraryFoldersList, register: (ctx, payload) => libraryFoldersListCommand(ctx, payload) },
    { commandId: COMMAND_IDS.projectStructure, register: (ctx, payload) => projectStructureCommand(ctx, payload) },
    { commandId: COMMAND_IDS.libraryFoldersCreate, register: (ctx, payload) => libraryFoldersCreateCommand(ctx, payload) },
    { commandId: COMMAND_IDS.libraryFoldersRename, register: (ctx, payload) => libraryFoldersRenameCommand(ctx, payload) },
    { commandId: COMMAND_IDS.libraryFoldersDelete, register: (ctx, payload) => libraryFoldersDeleteCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.confirmResourceOrganization,
      register: (ctx, payload) => confirmResourceOrganizationCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.cancelResourceOrganization, register: (ctx) => cancelResourceOrganizationCommand(ctx) },
    { commandId: COMMAND_IDS.restoreResource, register: (ctx, payload) => restoreResourceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.refreshResourceTrash, register: (ctx) => refreshResourceTrashCommand(ctx) },
    { commandId: COMMAND_IDS.openResource, register: (ctx, payload) => openResourceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.openWorkspaceFile, register: (ctx, payload) => openWorkspaceFileCommand(ctx, payload) },
    { commandId: COMMAND_IDS.editorExplainSelection, register: (ctx) => askCoachAboutEditorSelectionCommand(ctx, 'explain') },
    { commandId: COMMAND_IDS.editorDiagnoseSelection, register: (ctx) => askCoachAboutEditorSelectionCommand(ctx, 'diagnose') },
    { commandId: COMMAND_IDS.editorQuizSelection, register: (ctx) => askCoachAboutEditorSelectionCommand(ctx, 'quiz') },
    { commandId: COMMAND_IDS.openReviewQueue, register: (ctx) => openReviewQueueCommand(ctx) },
    { commandId: COMMAND_IDS.connectRemoteProject, register: (ctx) => connectRemoteProjectCommand(ctx) },
    { commandId: COMMAND_IDS.createSandboxFile, register: (ctx, payload) => createSandboxFileCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.createSandboxDirectory,
      register: (ctx, payload) => createSandboxDirectoryCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.renameSandboxPath, register: (ctx, payload) => renameSandboxPathCommand(ctx, payload) },
    { commandId: COMMAND_IDS.deleteSandboxPath, register: (ctx, payload) => deleteSandboxPathCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.deleteSandboxPaths,
      register: (ctx, payload) => deleteSandboxPathsCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.restoreSandboxPath,
      register: (ctx, payload) => restoreSandboxPathCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.refreshSandbox, register: (ctx) => refreshSandboxCommand(ctx) },
    { commandId: COMMAND_IDS.revealSandboxPath, register: (ctx, payload) => revealSandboxPathCommand(ctx, payload) },
    { commandId: COMMAND_IDS.chooseSandboxRoot, register: (ctx) => chooseSandboxRootCommand(ctx) },
    { commandId: COMMAND_IDS.resetSandboxRoot, register: (ctx) => resetSandboxRootCommand(ctx) },
    { commandId: COMMAND_IDS.chooseManagedDataFolder, register: (ctx) => chooseManagedDataFolderCommand(ctx) },
    { commandId: COMMAND_IDS.resetManagedDataFolder, register: (ctx) => resetManagedDataFolderCommand(ctx) },
    { commandId: COMMAND_IDS.moveManagedDataUnderRoot, register: (ctx) => moveManagedDataUnderRootCommand(ctx) },
    { commandId: COMMAND_IDS.chooseTrainerWorkspaceRoot, register: (ctx) => chooseTrainerWorkspaceRootCommand(ctx) },
    { commandId: COMMAND_IDS.trustWorkspaceWindow, register: (ctx) => trustWorkspaceWindowCommand(ctx) },
    { commandId: COMMAND_IDS.startProviderTrial, register: (ctx) => startProviderTrialCommand(ctx) },
    { commandId: COMMAND_IDS.setTelemetryOptIn, register: (ctx, payload) => setTelemetryOptInCommand(ctx, payload) },
    { commandId: COMMAND_IDS.refreshTelemetryStatus, register: (ctx) => refreshTelemetryStatusCommand(ctx) },
    { commandId: COMMAND_IDS.migrateTrainerWorkspaceRoot, register: (ctx) => migrateTrainerWorkspaceRootCommand(ctx) },
    { commandId: COMMAND_IDS.backupTrainerWorkspace, register: (ctx) => backupTrainerWorkspaceCommand(ctx) },
    {
      commandId: COMMAND_IDS.restoreTrainerWorkspaceBackup,
      register: (ctx) => restoreTrainerWorkspaceBackupCommand(ctx),
    },
    {
      commandId: COMMAND_IDS.adoptWorkspaceProject,
      register: (ctx, payload) =>
        adoptWorkspaceProjectCommand(ctx, payload as Parameters<typeof adoptWorkspaceProjectCommand>[1]),
    },
    { commandId: COMMAND_IDS.chooseWorkspaceProject, register: (ctx) => chooseWorkspaceProjectCommand(ctx) },
    {
      commandId: COMMAND_IDS.createStudyProject,
      register: (ctx, payload) =>
        createStudyProjectCommand(ctx, payload as Parameters<typeof createStudyProjectCommand>[1]),
    },
    { commandId: COMMAND_IDS.browseWorkspaceProject, register: (ctx) => browseWorkspaceProjectCommand(ctx) },
    { commandId: COMMAND_IDS.ignoreWorkspaceProject, register: (ctx) => ignoreWorkspaceProjectCommand(ctx) },
    {
      commandId: COMMAND_IDS.deleteWorkspaceProject,
      register: (ctx, payload) =>
        deleteWorkspaceProjectCommand(ctx, payload as Parameters<typeof deleteWorkspaceProjectCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.retryWorkspaceAdmission,
      register: (ctx, payload) =>
        retryWorkspaceAdmissionCommand(ctx, payload as Parameters<typeof retryWorkspaceAdmissionCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.continueWorkspaceAdmission,
      register: (ctx, payload) =>
        continueWorkspaceAdmissionCommand(ctx, payload as Parameters<typeof continueWorkspaceAdmissionCommand>[1]),
    },
    { commandId: COMMAND_IDS.abandonWorkspaceAdmission, register: (ctx) => abandonWorkspaceAdmissionCommand(ctx) },
    {
      commandId: COMMAND_IDS.evaluateCurrentFile,
      register: (ctx, payload) => evaluateCurrentFileCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.evaluateSelection,
      register: (ctx, payload) => evaluateSelectionCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.refreshMemory,
      register: (ctx, payload) => refreshMemoryCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.goalControl, register: (ctx, payload) => goalControlCommand(ctx, payload) },
    { commandId: COMMAND_IDS.generateSkillDraft, register: (ctx, payload) => generateSkillDraftCommand(ctx, payload) },
    { commandId: COMMAND_IDS.recordUserFeedback, register: (ctx, payload) => recordUserFeedbackCommand(ctx, payload) },
    { commandId: COMMAND_IDS.refreshWorkspaceAuthority, register: (ctx) => refreshWorkspaceAuthorityCommand(ctx) },
    { commandId: COMMAND_IDS.saveCoachSettings, register: (ctx, payload) => saveCoachSettingsCommand(ctx, payload) },
    { commandId: COMMAND_IDS.evidenceEnqueue, register: (ctx, payload) => evidenceEnqueueCommand(ctx, payload) },
    { commandId: COMMAND_IDS.evidenceAdopt, register: (ctx, payload) => evidenceAdoptCommand(ctx, payload) },
    { commandId: COMMAND_IDS.evidenceReject, register: (ctx, payload) => evidenceRejectCommand(ctx, payload) },
    { commandId: COMMAND_IDS.evidenceDefer, register: (ctx, payload) => evidenceDeferCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.evidenceRefreshQueue,
      register: (ctx, payload) => evidenceRefreshQueueCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingRestoreOrchestration,
      register: (ctx, payload) => trainingRestoreOrchestrationCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.debugRestoreView, register: (ctx, payload) => debugRestoreViewCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.trainingCardMarkImportant,
      register: (ctx, payload) => trainingCardMarkImportantCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingCardSetPriority,
      register: (ctx, payload) => trainingCardSetPriorityCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingCardLibrary,
      register: (ctx, payload) => trainingCardLibraryCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingCardMerge,
      register: (ctx, payload) => trainingCardMergeCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingCardStatusTransition,
      register: (ctx, payload) => trainingCardStatusTransitionCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingGenerateCard,
      register: (ctx, payload) => trainingGenerateCardCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingFlashcardCreate,
      register: (ctx, payload) => flashcardCreateCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingFlashcardAnswer,
      register: (ctx, payload) => trainingFlashcardAnswerCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingTheoryDrillAnswer,
      register: (ctx, payload) => trainingTheoryDrillAnswerCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingPracticeReturn,
      register: (ctx, payload) => trainingPracticeReturnCommand(ctx, payload),
    },
    { commandId: COMMAND_IDS.trainingReflect, register: (ctx, payload) => trainingReflectCommand(ctx, payload) },
    { commandId: COMMAND_IDS.trainingAttemptStart, register: (ctx, payload) => trainingAttemptStartCommand(ctx, payload) },
    { commandId: COMMAND_IDS.trainingAttemptUpdate, register: (ctx, payload) => trainingAttemptUpdateCommand(ctx, payload) },
    { commandId: COMMAND_IDS.trainingAttemptEvidence, register: (ctx, payload) => trainingAttemptEvidenceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.trainingAttemptRecover, register: (ctx, payload) => trainingAttemptRecoverCommand(ctx, payload) },
    { commandId: COMMAND_IDS.trainingAttemptClose, register: (ctx, payload) => trainingAttemptCloseCommand(ctx, payload) },
    { commandId: COMMAND_IDS.trainingAttemptProjection, register: (ctx, payload) => trainingAttemptProjectionCommand(ctx, payload) },
    { commandId: COMMAND_IDS.trainingReturn, register: (ctx, payload) => trainingReturnCommand(ctx, payload) },
    {
      commandId: COMMAND_IDS.trainingReliabilityControl,
      register: (ctx, payload) => trainingReliabilityControlCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingDependencySkillMapAction,
      register: (ctx, payload) => trainingDependencySkillMapActionCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingReviewQueueAction,
      register: (ctx, payload) => trainingReviewQueueActionCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingReviewArtifactAction,
      register: (ctx, payload) => trainingReviewArtifactActionCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.trainingScenarioLabAction,
      register: (ctx, payload) => trainingScenarioLabActionCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.theoryDrillSubmitAnswer,
      register: (ctx, payload) => trainingTheoryDrillAnswerCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.reviewQueueAction,
      register: (ctx, payload) => trainingReviewQueueActionCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.scenarioLabAction,
      register: (ctx, payload) => trainingScenarioLabActionCommand(ctx, payload),
    },
    // Browser capture lane: VSIX-bundled extension install, pairing code
    // issuance, and revocation of the browser-side credential.
    { commandId: COMMAND_IDS.browserCaptureLaunch, register: (ctx, payload) => launchBrowserCaptureCommand(ctx, payload) },
    { commandId: COMMAND_IDS.browserCaptureInstall, register: (ctx) => installBrowserCaptureCommand(ctx) },
    { commandId: COMMAND_IDS.browserCaptureInstallForBrowser, register: (ctx) => installBrowserCaptureForBrowserCommand(ctx) },
    {
      commandId: COMMAND_IDS.browserCaptureOpenExtensionsPage,
      register: (ctx) => openBrowserExtensionsPageCommand(ctx),
    },
    {
      commandId: COMMAND_IDS.browserCaptureStatus,
      register: (ctx) => browserCaptureStatusCommand(ctx),
    },
    {
      commandId: COMMAND_IDS.browserCapturePairingCode,
      register: (ctx) => browserCapturePairingCodeCommand(ctx),
    },
    {
      commandId: COMMAND_IDS.browserCaptureRevokePairing,
      register: (ctx) => revokeBrowserCapturePairingCommand(ctx),
    },
    // Library capture/organize/export: internal bridge commands the webview's
    // "add by URL" form, reader organize fields and export action post as
    // `command/execute`. Registered last so the historical order above stays
    // byte-identical.
    { commandId: COMMAND_IDS.captureResource, register: (ctx, payload) => captureResourceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.linkResourceToLearning, register: (ctx, payload) => linkResourceToLearningCommand(ctx, payload) },
    { commandId: COMMAND_IDS.checkResourceVersions, register: (ctx, payload) => checkResourceVersionsCommand(ctx, payload) },
    { commandId: COMMAND_IDS.organizeResource, register: (ctx, payload) => organizeResourceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.exportResource, register: (ctx, payload) => exportResourceCommand(ctx, payload) },
    { commandId: COMMAND_IDS.markdownOnlyMigration, register: (ctx, payload) => markdownOnlyMigrationCommand(ctx, payload) },
    // Local usage insights bridge: a read-only webview → sidecar round trip,
    // registered last so the historical order above stays byte-identical.
    { commandId: COMMAND_IDS.refreshLocalUsage, register: (ctx, payload) => refreshLocalUsageCommand(ctx, payload) },
    // Human-centric identity, personal memory, SOUL.md, and global skills
    { commandId: COMMAND_IDS.userProfileSave, register: (ctx, payload) => userProfileSaveCommand(ctx, payload) },
    { commandId: COMMAND_IDS.userSkillsSave, register: (ctx, payload) => userSkillsSaveCommand(ctx, payload) },
    { commandId: COMMAND_IDS.userMemoryCreate, register: (ctx, payload) => userMemoryCreateCommand(ctx, payload) },
    { commandId: COMMAND_IDS.userMemoryUpdate, register: (ctx, payload) => userMemoryUpdateCommand(ctx, payload) },
    { commandId: COMMAND_IDS.userMemoryConfirm, register: (ctx, payload) => userMemoryConfirmCommand(ctx, payload) },
    { commandId: COMMAND_IDS.userMemoryDelete, register: (ctx, payload) => userMemoryDeleteCommand(ctx, payload) },
    { commandId: COMMAND_IDS.userIdentityRefresh, register: (ctx) => userIdentityRefreshCommand(ctx) },
    { commandId: COMMAND_IDS.userSoulSave, register: (ctx, payload) => userSoulSaveCommand(ctx, payload) },
    // Session history rename & delete commands (registered last to preserve historical order).
    {
      commandId: COMMAND_IDS.renameSession,
      register: (ctx, payload) =>
        renameSessionCommand(ctx, payload as Parameters<typeof renameSessionCommand>[1]),
    },
    {
      commandId: COMMAND_IDS.deleteSession,
      register: (ctx, payload) =>
        deleteSessionCommand(ctx, payload as Parameters<typeof deleteSessionCommand>[1]),
    },
    // Persistent browser login profile command (registered last to preserve historical order).
    {
      commandId: COMMAND_IDS.browserOpenLoginProfile,
      register: (ctx, payload) => openBrowserLoginProfileCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.browserImportCookies,
      register: (ctx, payload) => importBrowserCookiesCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.browserCookieStatus,
      register: (ctx, payload) => browserCookieStatusCommand(ctx, payload),
    },
    {
      commandId: COMMAND_IDS.browserClearCookies,
      register: (ctx, payload) =>
        importBrowserCookiesCommand(ctx, {
          ...(payload && typeof payload === 'object' && !Array.isArray(payload)
            ? (payload as Record<string, unknown>)
            : {}),
          mode: 'clear',
        }),
    },
    {
      commandId: COMMAND_IDS.exportChat,
      register: (ctx, payload) => exportChatCommand(ctx, payload),
    },
  ];
}
