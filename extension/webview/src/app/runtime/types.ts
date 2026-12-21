import type { useAppFoundation } from "../hooks/useAppFoundation";
import type { useTrainingAttemptAndComposerModes } from "../useTrainingAttemptAndComposerModes";
import type { useTrainingWorkbenchDerivedState } from "../useTrainingWorkbenchDerivedState";
import type { useWorkbenchHostMessageHandler } from "../useWorkbenchHostMessageHandler";
import type { useWorkbenchLifecycleEffects } from "../useWorkbenchLifecycleEffects";
import type { useWorkbenchRuntimeDerivedState } from "../useWorkbenchRuntimeDerivedState";
import type { useWorkbenchSurfaceRenderers } from "../useWorkbenchSurfaceRenderers";
import type {
  createWorkbenchSubmitHandler,
  useWorkbenchTurnSenderAndHistory,
} from "../useWorkbenchTurnSubmissionController";
import type { useAdmissionAndSkillSharing } from "./useAdmissionAndSkillSharing";
import type { useProviderComposerSetup } from "./useProviderComposerSetup";
import type { useSettingsAndArbitration } from "./useSettingsAndArbitration";

export type FoundationStage = ReturnType<typeof useAppFoundation>;
export type AfterHostStage = FoundationStage & ReturnType<typeof useWorkbenchHostMessageHandler>;
export type AfterProviderStage = AfterHostStage & ReturnType<typeof useProviderComposerSetup>;
export type AfterLifecycleStage = AfterProviderStage & ReturnType<typeof useWorkbenchLifecycleEffects>;
export type AfterRuntimeDerivedStage = AfterLifecycleStage & ReturnType<typeof useWorkbenchRuntimeDerivedState>;
export type AfterTrainingDerivedStage = AfterRuntimeDerivedStage & ReturnType<typeof useTrainingWorkbenchDerivedState>;
export type AfterSettingsStage = AfterTrainingDerivedStage & ReturnType<typeof useSettingsAndArbitration>;
export type AfterTurnSenderStage = AfterSettingsStage & ReturnType<typeof useWorkbenchTurnSenderAndHistory>;
export type AfterTrainingAttemptStage = AfterTurnSenderStage & ReturnType<typeof useTrainingAttemptAndComposerModes>;
export type AfterAdmissionStage = AfterTrainingAttemptStage & ReturnType<typeof useAdmissionAndSkillSharing>;
export type AfterSurfacesStage = AfterAdmissionStage & ReturnType<typeof useWorkbenchSurfaceRenderers>;
export type WorkbenchRuntime = AfterSurfacesStage & ReturnType<typeof createWorkbenchSubmitHandler>;
