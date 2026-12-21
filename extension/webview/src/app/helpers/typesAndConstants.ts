import type {
  ResourceCaptureReceipt,
  ResourceVersionCheckResult,
} from "../../../../../shared/src/models";
import type {
  TrainerOperationMessage,
  TrainerResourceOperationKind,
} from "../../../../../shared/src/protocol";
import type { SidebarControlCommandId } from "../../../../../shared/src/sidebarCommands";
import type { TrainerSkillCatalogItem } from "../../../../../shared/src/skillCatalog";
import type { SettingsActionFeedback } from "../../components/settings/CoachSettingsView";
import type {
  CoachAnswerMode,
  ComposerLanguage,
  ResourceTrainingHandoffResult,
  TeachingStyle,
} from "../../lib/types";
import type { WorkbenchBootstrapState } from "../../stores";

export const COMPOSER_MODEL_PICKER_INITIAL_OPTION_LIMIT = 6;
export const COACH_SETTINGS_AUTOSAVE_DELAY_MS = 250;
export const RESOURCE_UPLOAD_LIMIT = 100;
export const RESOURCE_COMPOSER_MAX_IDS = 12;
export type WorkbenchDataSnapshot = WorkbenchBootstrapState;
export type WorkspaceSettingsSnapshot = NonNullable<WorkbenchBootstrapState["memory"]["workspace"]>;
export type DockedView = "plan" | "resources" | "training" | "progress" | "settings";
export type OperationMessage = TrainerOperationMessage;
export type ResourceOperationKind = TrainerResourceOperationKind;
export type ResourceMutationOperationKind = "delete" | "restore";
export type PendingResourceOperation = {
  kind: ResourceOperationKind;
  resolve: () => void;
  reject: (reason?: unknown) => void;
  timeoutId: number;
  /** The status text that settled this operation. */
  statusMessage?: string;
  onCapture?: (capture: ResourceCaptureReceipt) => void;
  onVersionResults?: (results: ResourceVersionCheckResult[]) => void;
};
export type PendingResourceTrainingHandoff = {
  resourceId: string;
  resolve: (result: ResourceTrainingHandoffResult) => void;
  timeoutId: number;
  /** Releases the state watcher that can settle this handoff without a host ack. */
  cleanup?: () => void;
};
export type ResourceOperationStatus = {
  kind: ResourceOperationKind;
  requestId: string;
  message: string;
};
export type SettingsFeedbackSlot = "provider" | "coachDefaults" | "workspaceControl";
type SettingsActionKind =
  | "save-provider"
  | "refresh-provider-models"
  | "test-provider"
  | "clear-provider"
  | "open-config"
  | "save-coach"
  | "reset-defaults"
  | "start-provider-trial";


export const coachFirstComposerPlaceholder: Record<ComposerLanguage, string> = {
  "zh-CN": "问教练",
  "en-US": "Ask the coach",
  "es-ES": "Empieza por contarme tu nivel, objetivo, proyecto o dónde te has atascado.",
  "fr-FR": "Commencez par me dire votre niveau, votre objectif, votre projet ou ce qui vous bloque.",
  "de-DE": "Sag mir zuerst dein Niveau, dein Ziel, dein Projekt oder wo du festhängst.",
  "ja-JP": "今のレベル、目標、プロジェクト、または困っていることを教えてください。",
  "ko-KR": "현재 수준, 목표, 프로젝트 또는 막힌 부분을 먼저 알려 주세요.",
  "pt-BR": "Comece me contando seu nível, objetivo, projeto ou onde está travado.",
};

export const RESOURCE_OPERATION_TIMEOUT_MS = 45_000;
export const RESOURCE_TRAINING_HANDOFF_TIMEOUT_MS = 45_000;

export interface SettingsActionState {
  kind: SettingsActionKind;
  targets: SettingsFeedbackSlot[];
  baselineMessageKey?: string;
  /** Correlates a long-running action with its explicit Cancel. */
  requestId?: string;
}

interface UtilityComposerPrompt {
  id: string;
  label: string;
  prompt: string;
}

export interface UtilityComposerModeOption<TMode extends string> {
  id: TMode;
  label: string;
  header: string;
  summary: string;
  hint: string;
  placeholder: string;
  accessibilityLabel: string;
  prompts: UtilityComposerPrompt[];
}

export type SettingsFeedbackState = Partial<Record<SettingsFeedbackSlot, SettingsActionFeedback>>;
export const DEFAULT_ANSWER_MODE: CoachAnswerMode = "auto";
export const DEFAULT_TEACHING_STYLE: TeachingStyle = "auto";

export const COACH_REPLY_BODY_MAX_CHARS = 4000;

export type LocalCommandSuggestion = {
  id: SidebarControlCommandId;
  command: string;
  title: string;
  description: string;
  run: () => void;
};

export type ComposerDeckKind = "command" | "skill";

export type LocalSkillSuggestion = TrainerSkillCatalogItem;
