import type { BootstrapData } from '../types';

export type UnknownRecord = Record<string, unknown>;
export type WorkspaceTrainingStateView = NonNullable<BootstrapData['workspaceTrainingState']>;
export type TrainingHandoffStateView = NonNullable<WorkspaceTrainingStateView['latestTrainingHandoff']>;
export type TrainingNextHopStateView = NonNullable<WorkspaceTrainingStateView['latestTrainingNextHop']>;
export type TrainingCardCandidateStateView = NonNullable<
  WorkspaceTrainingStateView['trainingCardCandidates']
>[number];
export type ActiveTrainingCardRoutingStateView = NonNullable<
  WorkspaceTrainingStateView['activeTrainingCardRouting']
>;
export type TrainingBlockedCardCandidateStateView = NonNullable<
  ActiveTrainingCardRoutingStateView['blockedCandidates']
>[number];
export type TrainingEventLedgerEntryStateView = NonNullable<
  WorkspaceTrainingStateView['trainingEventLedger']
>[number];
export type ReviewArtifactStateView = NonNullable<WorkspaceTrainingStateView['reviewArtifact']>;
export type ScenarioLabStateView = NonNullable<WorkspaceTrainingStateView['scenarioLab']>;
export type TheoryDrillStateView = NonNullable<WorkspaceTrainingStateView['theoryDrill']>;
export type TheoryDrillQuestionStateView = NonNullable<TheoryDrillStateView['questions']>[number];
export type SandboxAuthorityView = NonNullable<BootstrapData['memory']['sandboxState']>['authority'];
export type WorkspaceUnderstandingView = NonNullable<BootstrapData['memory']['workspaceUnderstanding']>;
export type FirstLookSummaryView = NonNullable<WorkspaceUnderstandingView['firstLookSummary']>;
export type TrainerWorkspaceAdmissionStateView = NonNullable<
  NonNullable<BootstrapData['memory']['workspace']>['trainerWorkspace']
>;
