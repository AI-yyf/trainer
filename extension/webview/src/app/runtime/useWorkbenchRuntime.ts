import { useAppFoundation } from "../hooks/useAppFoundation";
import { useTrainingAttemptAndComposerModes } from "../useTrainingAttemptAndComposerModes";
import { useTrainingWorkbenchDerivedState } from "../useTrainingWorkbenchDerivedState";
import { useWorkbenchHostMessageHandler } from "../useWorkbenchHostMessageHandler";
import { useWorkbenchLifecycleEffects } from "../useWorkbenchLifecycleEffects";
import { useWorkbenchRuntimeDerivedState } from "../useWorkbenchRuntimeDerivedState";
import { useWorkbenchSurfaceRenderers } from "../useWorkbenchSurfaceRenderers";
import {
  createWorkbenchSubmitHandler,
  useWorkbenchTurnSenderAndHistory,
} from "../useWorkbenchTurnSubmissionController";
import type { WorkbenchRuntime } from "./types";
import { useAdmissionAndSkillSharing } from "./useAdmissionAndSkillSharing";
import { useProviderComposerSetup } from "./useProviderComposerSetup";
import { useSettingsAndArbitration } from "./useSettingsAndArbitration";

/**
 * Immutable staged workbench runtime composition.
 * Replaces the former mutable 12-stage Object.assign(ctx, ...) pipeline.
 */
export function useWorkbenchRuntime(): WorkbenchRuntime {
  const foundation = useAppFoundation();
  const afterHost = { ...foundation, ...useWorkbenchHostMessageHandler(foundation) };
  const afterProvider = { ...afterHost, ...useProviderComposerSetup(afterHost) };
  const afterLifecycle = { ...afterProvider, ...useWorkbenchLifecycleEffects(afterProvider) };
  const afterRuntimeDerived = {
    ...afterLifecycle,
    ...useWorkbenchRuntimeDerivedState(afterLifecycle),
  };
  const afterTrainingDerived = {
    ...afterRuntimeDerived,
    ...useTrainingWorkbenchDerivedState(afterRuntimeDerived),
  };
  const afterSettings = {
    ...afterTrainingDerived,
    ...useSettingsAndArbitration(afterTrainingDerived),
  };
  const afterTurnSender = {
    ...afterSettings,
    ...useWorkbenchTurnSenderAndHistory(afterSettings),
  };
  const afterTrainingAttempt = {
    ...afterTurnSender,
    ...useTrainingAttemptAndComposerModes(afterTurnSender),
  };
  const afterAdmission = {
    ...afterTrainingAttempt,
    ...useAdmissionAndSkillSharing(afterTrainingAttempt),
  };
  const afterSurfaces = {
    ...afterAdmission,
    ...useWorkbenchSurfaceRenderers(afterAdmission),
  };
  return { ...afterSurfaces, ...createWorkbenchSubmitHandler(afterSurfaces) };
}
