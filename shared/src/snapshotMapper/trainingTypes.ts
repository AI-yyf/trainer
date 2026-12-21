import type { BootstrapData } from "../models";

export type WorkspaceTrainingStateView = NonNullable<BootstrapData["workspaceTrainingState"]>;
export type TrainingHandoffStateView = NonNullable<WorkspaceTrainingStateView["latestTrainingHandoff"]>;
export type TrainingNextHopStateView = NonNullable<WorkspaceTrainingStateView["latestTrainingNextHop"]>;
export type TrainingCardCandidateStateView = NonNullable<
  WorkspaceTrainingStateView["trainingCardCandidates"]
>[number];
export type ActiveTrainingCardRoutingStateView = NonNullable<
  WorkspaceTrainingStateView["activeTrainingCardRouting"]
>;
export type TrainingBlockedCardCandidateStateView = NonNullable<
  ActiveTrainingCardRoutingStateView["blockedCandidates"]
>[number];
export type TrainingEventLedgerEntryStateView = NonNullable<
  WorkspaceTrainingStateView["trainingEventLedger"]
>[number];
