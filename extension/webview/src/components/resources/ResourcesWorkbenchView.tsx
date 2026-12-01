import { useEffect,useId,useMemo,useRef,useState,type KeyboardEvent } from "react";
import { Library } from "../../templates/Library";
import { ResourceReader } from "../../templates/ResourceReader";
import { SystemState } from "../../templates/SystemState";
import { templateCopy } from "../../templates/templateCopy";

import {
  coachOrientationTone,
  type CoachOrientationState,
} from "../../../../../shared/src/coachOrientationGovernance";
import type { ResearchBriefView } from "../../../../../shared/src/researchBrief";
import {
  resolveResourceOpenTarget,
} from "../../../../../shared/src/resourceOpen";
import type { ResourcesOrientationRecord } from "../../../../../shared/src/resourcesOrientationGovernance";
import { resolveCopy } from "../../lib/i18n/copy";
import { resolveResourceOrganizationConfirmCopy } from "../../lib/i18n/resourceComposerCopy";
import { useTranslation } from "../../lib/i18n/useTranslation";
import {
  addLibraryFolderPath,
  flattenLibraryFolders,
  libraryFolderName,
  libraryFolderParentPath,
  libraryFolderTreeFromResources,
  managedGroupSegmentsFromResource,
  mergeLibraryFolderTrees,
  normalizeLibraryFolderPath,
  removeLibraryFolderPath,
  renameLibraryFolderPath,
  type LibraryFolderListResult,
  type LibraryFolderNode
} from "../../lib/libraryFolders";
import type {
  ComposerLanguage,
  DebugVisibleResourcesFacts,
  DeletedResource,
  LibraryMigrationHostAnswer,
  LibraryMigrationSummary,
  ResourceRecord,
  ResourceSearchState,
  ResourceTrainingHandoffResult,
  SandboxState,
} from "../../lib/types";
import { CollapseSection } from "../common/CollapseSection";
import { WorkbenchSurfaceButton } from "../common/WorkbenchSurfaceButton";
import {
  ArrowRightIcon,
  CheckMarkIcon,
  ComposeIcon,
  EditRenameIcon,
  FolderIcon,
  LinkIcon,
  PageIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
  XMarkIcon
} from "../icons";
import {
  collectionPathSegments,
  collectionSegmentPrefix,
  INTERNAL_LAYOUT_SEGMENT_PATTERN,
  isUrl,
  pathSegments,
  resourcePathCandidates,
  resourceTreeSegments,
  toSandboxNodePaths,
  type SandboxNodePath
} from "./libraryPaths";
import { ResearchBriefLibrary } from "./ResearchBriefLibrary";
import { ResourceCaptureDialog } from "./ResourceCaptureDialog";
import {
  resourceFolderIconUrl,
  resourceFolderOpenIconUrl,
  resourceIconKey,
  resourceIconUrl,
} from "./resourceIconAssets";

import {
  compactResourceSearchPlaceholder,
  englishSingularResourceMutationText,
  resourceLibraryText as localize,
  projectStructureCopy,
  resourceRowOpenPreviewLabel,
  resourceRowOpenSourceLabel,
  resourceTrainingReadinessCopy,
  type ResourceTextKey,
} from "../../lib/i18n/segments/resourcesInlineText";
import { requestProjectStructure,type ProjectStructure } from "../../lib/vscode";
import {
  deletedResourceId,
  ResourcesTrashPanel
} from "./ResourcesTrashPanel";
export type { DeletedResource } from "../../lib/types";

export interface ResourceWriteAccess {
  allowed: boolean;
  reason?: string;
}

export interface ResourcesWorkbenchViewProps {
  language: ComposerLanguage;
  resources: ResourceRecord[];
  researchBriefs?: ResearchBriefView[];
  researchBriefToOpen?: { id: string };
  resourceSearch?: ResourceSearchState;
  deletedResources?: DeletedResource[];
  sandboxState?: SandboxState;
  restoreContext?: ResourceRestoreContext;
  isBrowserPreview?: boolean;
  isLiveBrowserPreview?: boolean;
  onSearchResources?: (request: ResourceSearchRequest) => void | Promise<void>;
  submittedSearchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  onClearSearch?: () => void;
  onImportFiles?: () => void;
  onImportFolder?: () => void;
  onImportWorkspace?: () => void;
  onImportToFolder?: (mode: "files" | "folder" | "workspace", targetFolder: string) => void;
  onImportUrl?: () => void;
  /**
   * In-library "add by URL": paste a link and file it through the capture
   * pipeline (fetch → clean → Markdown snapshot → index). When provided, the
   * add menu opens this form instead of the plain URL import prompt.
   */
  onCaptureResource?: (input: ResourceCaptureInput) => Promise<ResourceMutationOutcome>;
  /** Learning-focus options (plan stages) offered as the optional binding. */
  captureFocusOptions?: ResourceCaptureFocusOption[];
  /** User-driven organization of one library resource (rename/tags/group). */
  onOrganizeResource?: (
    resourceId: string,
    request: ResourceOrganizeInput,
  ) => Promise<ResourceMutationOutcome>;
  /** Export the resource's owned document as Markdown or PDF. */
  onExportResource?: (
    resourceId: string,
    format?: "markdown" | "pdf",
  ) => Promise<ResourceMutationOutcome>;
  /**
   * Markdown-only library migration. The view owns the two-step flow: a dry-run
   * preview first, then one explicit confirmation on the same surface.
   */
  onMigrateLibrary?: (request: { dryRun: boolean; confirm: boolean }) => Promise<LibraryMigrationHostAnswer>;
  /**
   * Real library folders (`GET /library/groups`): the tree the Library's
   * folder section renders and the pickers offer as a target. Absent means
   * the folders section falls back to the folders the resources already
   * describe.
   */
  onListLibraryFolders?: () => Promise<LibraryFolderListResult>;
  /** Create one real folder (`POST /library/groups`). */
  onCreateLibraryFolder?: (path: string) => Promise<ResourceMutationOutcome>;
  /** Rename/move one real folder (`POST /library/groups/rename`). */
  onRenameLibraryFolder?: (path: string, nextPath: string) => Promise<ResourceMutationOutcome>;
  /** Move one real folder to Trash (`DELETE /library/groups`). */
  onDeleteLibraryFolder?: (path: string) => Promise<ResourceMutationOutcome>;
  /** Reveal a downloaded file path through the host's existing file-manager action. */
  onRevealSavedPath?: (path: string) => void;
  onOpenResource?: (resourceId: string, options?: { line?: number; openSource?: boolean }) => void;
  onStartTrainingFromResource?: (resourceId: string) => Promise<ResourceTrainingHandoffResult>;
  onOpenTraining?: () => void;
  onAskCoach?: (resourceIds: string[]) => void;
  onJoinLearning?: (resourceIds: string[]) => void;
  onRefreshResources?: () => void | Promise<void>;
  onDeleteResources?: (resourceIds: string[]) => void | Promise<void>;
  onRestoreResources?: (resourceIds: string[]) => void | Promise<void>;
  onRefreshDeletedResources?: () => void | Promise<void>;
  /**
   * The App owns the cross-view conversation context.  The library reports the
   * resource currently open in the reader (explicit selection only, empty when
   * nothing is open) so switching views does not silently discard context.
   */
  initialResourceContextIds?: string[];
  onResourceSelectionChange?: (
    resourceIds: string[],
    reason?: "selection" | "unmount",
  ) => void;
  onRestoreContextChange?: (context?: ResourceRestoreContext) => void;
  resourceWriteAccess?: ResourceWriteAccess;
  deleteUnavailableReason?: string;
  restoreUnavailableReason?: string;
  orientation?: ResourcesOrientationRecord;
  leftoverNote?: string;
  onOrientationAction?: (action: string) => void;
  onDebugVisibleFacts?: (facts: DebugVisibleResourcesFacts) => void;
  organizationConfirm?: {
    operationCount?: number;
    onConfirm: () => void;
    onCancel: () => void;
  };
  /**
   * Host surface control: when provided (and the host can open editor tabs),
   * the library toolbar renders the "open full width in an editor tab" button.
   */
  onExpandToEditor?: () => void;
  expandToEditorLabel?: string;
  /** Stream-first resource dialogue props: top source shelf + embedded conversation stage. */
  anchoredResourceIds?: string[];
  onAnchoredResourceIdsChange?: (resourceIds: string[]) => void;
  conversationSlot?: React.ReactNode;
}

export interface ResourceRestoreContext {
  surface: "detail" | "sandbox";
  resourceId?: string;
  focusArea?: string;
  sandboxPath?: string;
  previewPath?: string;
  summary?: string;
}

export interface ResourceCaptureInput {
  url: string;
  /** An explicit capture kind. A local PDF or a scanned PDF has no URL to
      infer from, so the dialog states the kind it means. */
  kind?: "web" | "pdf" | "github_repo" | "gitee_repo" | "gitlab_repo";
  title?: string;
  focusId?: string;
  planBinding?: { planId: string; revision: number };
  browserSource?: { id: string; selection: string };
  /**
   * Also download the original bytes into the library's folder space
   * (`download` + `target_dir` in the capture contract): a PDF lands as the
   * original `.pdf`, a GitHub link lands as the repository directory.
   */
  download?: boolean;
  /** Target folder path inside the library ("" = library root). */
  targetDir?: string;
}

export interface ResourceCaptureFocusOption {
  id: string;
  label: string;
}

export interface ResourceOrganizeInput {
  action: "rename" | "set_tags" | "set_group";
  title?: string;
  tags?: string[];
  group?: string;
}

export interface ResourceMutationOutcome {
  ok: boolean;
  message: string;
  resourceId?: string;
  focusBinding?: string;
  versionId?: string;
  contentHash?: string;
  deduped?: boolean;
  /**
   * Path the requested download landed on (`saved_path` in the capture
   * contract); only set when the pipeline reported one.
   */
  savedPath?: string;
  /**
   * The request was handed to the host, but the workbench could not confirm
   * the result inside its bounded window — reported honestly, never as a
   * silent success.
   */
  unconfirmed?: boolean;
  /**
   * The host owns the remaining interaction (an OS save flow): the message
   * states the request, not a completed write.
   */
  requested?: boolean;
}

const RESOURCE_SEARCH_SCOPE_LABELS: Record<
  ComposerLanguage,
  { all: string; project: string; title: string }
> = {
  "zh-CN": { all: "全部资料", project: "仅当前项目", title: "切换全文搜索范围：全部资料库或仅限当前项目" },
  "en-US": { all: "All Library", project: "Current project", title: "Toggle search scope between full Library and current project" },
  "es-ES": { all: "Toda la biblioteca", project: "Proyecto actual", title: "Alternar el alcance entre toda la biblioteca y el proyecto actual" },
  "fr-FR": { all: "Toute la bibliothèque", project: "Projet actuel", title: "Basculer la recherche entre toute la bibliothèque et le projet actuel" },
  "de-DE": { all: "Gesamte Bibliothek", project: "Aktuelles Projekt", title: "Suchbereich zwischen gesamter Bibliothek und aktuellem Projekt umschalten" },
  "ja-JP": { all: "全ライブラリ", project: "現在のプロジェクト", title: "検索範囲をライブラリ全体と現在のプロジェクト間で切り替え" },
  "ko-KR": { all: "전체 자료실", project: "현재 프로젝트만", title: "검색 범위를 전체 자료실과 현재 프로젝트 간에 전환" },
  "pt-BR": { all: "Toda a biblioteca", project: "Projeto atual", title: "Alternar o escopo da busca entre toda a biblioteca e o projeto atual" },
};

export type ResourceSearchRequest = {
  query: string;
  requestId: string;
  projectOnly?: boolean;
};

type ResourceTrainingStartPhase = "loading" | ResourceTrainingHandoffResult["outcome"];

type ResourceTrainingStartState = {
  resourceId: string;
  phase: ResourceTrainingStartPhase;
  reason?: ResourceTrainingHandoffResult["reason"];
};

type ResourceTrainingReadiness = {
  tone: "ready" | "unavailable";
  message: string;
  canRefresh: boolean;
};

function resourceReadOnlyNotice(language: ComposerLanguage): string {
  return localize(language, "readOnlyNotice");
}


function localizeCount(language: ComposerLanguage, key: ResourceTextKey, count: number): string {
  const text =
    language === "en-US" && count === 1
      ? englishSingularResourceMutationText[key] ?? localize(language, key)
      : localize(language, key);
  return text.replace("{count}", String(count));
}

/** Fill the `{v}` slot used by the URL/organize/export feedback copy. */
function localizeValue(language: ComposerLanguage, key: ResourceTextKey, value: string): string {
  return localize(language, key).replace("{v}", value);
}

/** Copy with several named placeholders (`{resources}`, `{originals}`, ...). */
function localizeTemplate(
  language: ComposerLanguage,
  key: ResourceTextKey,
  values: Record<string, string>,
): string {
  return Object.entries(values).reduce(
    (text, [name, value]) => text.split(`{${name}}`).join(value),
    localize(language, key),
  );
}

/** Display-safe reason from a thrown value (library write feedback only). */
function thrownReasonText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

const collapseStoragePrefix = "trainer.collapse.";
const resourceCollectionStoragePrefix = `${collapseStoragePrefix}resources.collection.`;

function resourceCollectionPersistenceKey(collectionId: string): string {
  return `${collapseStoragePrefix}resources.collection.${collectionId}`;
}

function readPersistedExpandedCollectionIds(): Set<string> {
  const expanded = new Set<string>();
  try {
    const length = window.localStorage.length;
    for (let index = 0; index < length; index += 1) {
      const key = window.localStorage.key(index);
      if (
        key &&
        key.startsWith(resourceCollectionStoragePrefix) &&
        window.localStorage.getItem(key) === "1"
      ) {
        expanded.add(key.slice(resourceCollectionStoragePrefix.length));
      }
    }
  } catch {
    // Webview localStorage can be unavailable; collections then start collapsed.
  }
  return expanded;
}

function normalizeSearchText(value: string | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase();
}

type ResourceProvenanceFilter = "all" | "original_source" | "research_brief" | "coach_note";

function classifyResourceProvenance(resource: ResourceRecord): Exclude<ResourceProvenanceFilter, "all"> {
  const tokens = [
    resource.sourceType,
    resource.source,
    resource.canonicalSource,
    resource.collectionPath,
    ...(resource.tags ?? []),
  ]
    .filter((item): item is string => Boolean(item))
    .map((item) => item.toLowerCase());
  if (
    tokens.some(
      (token) =>
        token.includes("coach-reply") ||
        token.includes("coach_note") ||
        token.includes("personal-note") ||
        token.includes("coach-note"),
    )
  ) {
    return "coach_note";
  }
  if (
    tokens.some(
      (token) =>
        token.includes("research-brief") ||
        token.includes("research_brief") ||
        token.includes("brief"),
    )
  ) {
    return "research_brief";
  }
  return "original_source";
}

const PROVENANCE_FILTER_LABELS: Record<
  "zh" | "en",
  Record<ResourceProvenanceFilter, string>
> = {
  zh: {
    all: "全部",
    original_source: "原始资料",
    research_brief: "备课讲稿",
    coach_note: "个人笔记",
  },
  en: {
    all: "All",
    original_source: "Sources",
    research_brief: "Briefs",
    coach_note: "Notes",
  },
};

function sourceChain(resource: ResourceRecord): string[] {
  return Array.from(
    new Set(
      [resource.sourceType, resource.canonicalSource, resource.source]
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value)),
    ),
  );
}

/**
 * Internal layout vocabulary must never become user-visible copy: the
 * `local:`/`capture:` scheme tokens and the sandbox intake folders
 * (`sources`, `inbox`, hash context folders, per-resource id folders) are
 * storage facts, not names a learner chose.
 */
const INTERNAL_SOURCE_TOKEN_PATTERN = /^[a-z][a-z\d+.-]*:[a-z][\w.-]*$/i;
function compactSourceLabel(value: string): string {
  const source = value.trim();
  if (!source) {
    return source;
  }

  // A scheme token like `local:pdf` is an internal kind tag, not a source.
  if (INTERNAL_SOURCE_TOKEN_PATTERN.test(source) && !isUrl(source)) {
    return "";
  }

  if (isUrl(source)) {
    try {
      const url = new URL(source);
      const segments = pathSegments(url.pathname);
      return [url.hostname, ...segments.slice(-2)].join("/");
    } catch {
      return source.replace(/^https?:\/\//i, "");
    }
  }

  const segments = pathSegments(source);
  if (segments.length > 1) {
    // A path inside the managed intake layout reduces to the file itself.
    if (segments.slice(0, -1).some((segment) => INTERNAL_LAYOUT_SEGMENT_PATTERN.test(segment))) {
      return segments[segments.length - 1];
    }
    return segments.slice(-2).join("/");
  }
  return source;
}

type ResourceIndexNotice = {
  label: string;
  tone: "pending" | "indexing" | "failed";
};

function resourceIndexNotice(
  resource: ResourceRecord,
  language: ComposerLanguage,
): ResourceIndexNotice | undefined {
  if (resource.indexState === "pending") {
    return { label: localize(language, "pendingIndex"), tone: "pending" };
  }
  if (resource.status === "indexing" || resource.indexState === "indexing") {
    return { label: localize(language, "indexing"), tone: "indexing" };
  }
  if (resource.status === "attention" || resource.indexState === "failed") {
    return { label: localize(language, "indexFailed"), tone: "failed" };
  }
  return undefined;
}

function describeFreshness(freshness: ResourceRecord["freshness"], language: ComposerLanguage): string {
  if (freshness === "fresh") {
    return localize(language, "fresh");
  }
  if (freshness === "stale") {
    return localize(language, "stale");
  }
  return localize(language, "unknown");
}

/** Localized trust wording — the raw `trusted` state value is internal vocabulary. */
function resourceTrust(resource: ResourceRecord, language: ComposerLanguage): string | undefined {
  const trustState = resource.trustState?.trim().toLowerCase();
  if (trustState === "trusted") {
    return localize(language, "trustTrusted");
  }
  if (trustState) {
    return localize(language, "trustUnverified");
  }
  return typeof resource.trustScore === "number"
    ? `${Math.round(resource.trustScore * 100)}%`
    : undefined;
}

const resourceTrainingBlockingFlags = new Set([
  "network_disabled",
  "fetch_failed",
  "blocked_source",
  "no_content",
  "source_conflict",
]);

function resourceTrainingReadiness(
  resource: ResourceRecord,
  language: ComposerLanguage,
  input: {
    canStartTraining: boolean;
    canWriteResources: boolean;
    isBrowserPreview: boolean;
    hasTrainingAction: boolean;
    hasRefreshAction: boolean;
  },
): ResourceTrainingReadiness {
  const canRefresh =
    !resourceCanStartTraining(resource) &&
    input.canWriteResources &&
    !input.isBrowserPreview &&
    input.hasRefreshAction;

  if (resourceCanStartTraining(resource)) {
    if (input.canStartTraining) {
      return { tone: "ready", message: localize(language, "trainingEligible"), canRefresh: false };
    }
    if (!input.canWriteResources) {
      return { tone: "unavailable", message: localize(language, "readOnlyNotice"), canRefresh: false };
    }
    if (input.isBrowserPreview) {
      return {
        tone: "unavailable",
        message: localize(language, "browserPreviewMutationNotice"),
        canRefresh: false,
      };
    }
    if (!input.hasTrainingAction) {
      return { tone: "unavailable", message: localize(language, "unavailable"), canRefresh: false };
    }
    return {
      tone: "unavailable",
      message: resourceTrainingReadinessCopy[language]?.unavailable ?? resourceTrainingReadinessCopy["en-US"].unavailable,
      canRefresh: false,
    };
  }

  const flags = new Set((resource.qualityFlags ?? []).map((flag) => flag.trim().toLowerCase()));
  const reason =
    resource.status === "indexing" || resource.indexState !== "indexed"
      ? "indexing"
      : resource.freshness === "stale"
        ? "stale"
        : flags.has("fetch_failed") || flags.has("blocked_source") || flags.has("no_content")
          ? "source"
          : !resourceHasTrainingTrust(resource)
            ? "trust"
            : "unavailable";
  return {
    tone: "unavailable",
    message: resourceTrainingReadinessCopy[language]?.[reason] ?? resourceTrainingReadinessCopy["en-US"][reason],
    canRefresh,
  };
}

function resourceTrainingHandoffFailureMessage(
  language: ComposerLanguage,
  reason: ResourceTrainingHandoffResult["reason"],
): string | undefined {
  const copy: Record<ComposerLanguage, Partial<Record<NonNullable<ResourceTrainingHandoffResult["reason"]>, string>>> = {
    "zh-CN": {
      resource_missing: "\u8fd9\u4efd\u8d44\u6599\u5df2\u4e0d\u5728\u5f53\u524d\u8d44\u6599\u5e93\u4e2d\u3002\u5237\u65b0\u8d44\u6599\u5e93\u540e\u91cd\u65b0\u9009\u62e9\u5b83\u3002",
      resource_needs_refresh: "\u8fd9\u4efd\u8d44\u6599\u8fd8\u9700\u8981\u5b8c\u6210\u7d22\u5f15\u6216\u66f4\u65b0\u3002\u5237\u65b0\u7d22\u5f15\u540e\u518d\u8bd5\u3002",
      connection: "\u6a21\u578b\u8fde\u63a5\u6682\u65f6\u4e0d\u53ef\u7528\u3002\u5230\u201c\u8bbe\u7f6e\u201d\u68c0\u67e5\u8fde\u63a5\u540e\u518d\u8bd5\u3002",
      unavailable: "\u8bad\u7ec3\u5361\u6682\u65f6\u6ca1\u80fd\u51c6\u5907\u597d\u3002\u5237\u65b0\u8d44\u6599\u540e\u518d\u8bd5\u3002",
    },
    "en-US": {
      resource_missing: "This resource is no longer in the library. Refresh Resources, then select it again.",
      resource_needs_refresh: "This resource still needs indexing or an update. Refresh the index and try again.",
      connection: "The model connection is unavailable right now. Check it in Settings, then try again.",
      unavailable: "The training card could not be prepared yet. Refresh Resources and try again.",
    },
    "es-ES": {
      resource_missing: "Este recurso ya no está en la biblioteca. Actualiza Recursos y vuelve a seleccionarlo.",
      resource_needs_refresh: "Este recurso todavía necesita indexarse o actualizarse. Actualiza el índice e inténtalo de nuevo.",
      connection: "La conexión con el modelo no está disponible ahora. Revísala en Ajustes e inténtalo de nuevo.",
      unavailable: "La tarjeta de práctica aún no se pudo preparar. Actualiza Recursos e inténtalo de nuevo.",
    },
    "fr-FR": {
      resource_missing: "Cette ressource n'est plus dans la bibliothèque. Actualisez Ressources, puis resélectionnez-la.",
      resource_needs_refresh: "Cette ressource doit encore être indexée ou mise à jour. Actualisez l'index et réessayez.",
      connection: "La connexion au modèle est indisponible pour le moment. Vérifiez-la dans Paramètres, puis réessayez.",
      unavailable: "La carte d'exercice n'a pas encore pu être préparée. Actualisez Ressources et réessayez.",
    },
    "de-DE": {
      resource_missing: "Diese Ressource ist nicht mehr in der Bibliothek. Aktualisiere Ressourcen und wähle sie erneut.",
      resource_needs_refresh: "Diese Ressource muss noch indiziert oder aktualisiert werden. Aktualisiere den Index und versuche es erneut.",
      connection: "Die Modellverbindung ist gerade nicht verfügbar. Prüfe sie in den Einstellungen und versuche es erneut.",
      unavailable: "Die Übungskarte konnte noch nicht vorbereitet werden. Aktualisiere Ressourcen und versuche es erneut.",
    },
    "ja-JP": {
      resource_missing: "この資料はもう資料ライブラリにありません。資料を更新してから、もう一度選んでください。",
      resource_needs_refresh: "この資料はまだインデックスまたは更新が必要です。インデックスを更新してからもう一度お試しください。",
      connection: "モデル接続が現在使用できません。設定で確認してからもう一度お試しください。",
      unavailable: "トレーニングカードをまだ準備できませんでした。資料を更新してもう一度お試しください。",
    },
    "ko-KR": {
      resource_missing: "이 자료는 더 이상 자료 라이브러리에 없습니다. 자료를 새로 고친 후 다시 선택해 주세요.",
      resource_needs_refresh: "이 자료는 아직 인덱싱 또는 업데이트가 필요합니다. 인덱스를 새로 고친 후 다시 시도해 주세요.",
      connection: "모델 연결을 지금 사용할 수 없습니다. 설정에서 확인한 후 다시 시도해 주세요.",
      unavailable: "훈련 카드를 아직 준비하지 못했습니다. 자료를 새로 고친 후 다시 시도해 주세요.",
    },
    "pt-BR": {
      resource_missing: "Este recurso não está mais na biblioteca. Atualize Recursos e selecione-o novamente.",
      resource_needs_refresh: "Este recurso ainda precisa ser indexado ou atualizado. Atualize o índice e tente novamente.",
      connection: "A conexão com o modelo está indisponível no momento. Verifique em Configurações e tente novamente.",
      unavailable: "Não foi possível preparar o cartão de prática ainda. Atualize Recursos e tente novamente.",
    },
  };
  return reason ? copy[language]?.[reason] ?? copy["en-US"][reason] : undefined;
}

function resourceHasTrainingTrust(resource: ResourceRecord): boolean {
  const trustState = resource.trustState?.trim().toLowerCase();
  if (trustState && trustState !== "trusted") {
    return false;
  }
  const qualityFlags = (resource.qualityFlags ?? []).filter((flag) => flag.trim().length > 0);
  if (qualityFlags.length > 0) {
    return false;
  }
  return typeof resource.trustScore === "number" && resource.trustScore >= 0.75;
}

function resourceCanStartTraining(resource: ResourceRecord): boolean {
  const hasBlockingFlag = (resource.qualityFlags ?? []).some((flag) =>
    resourceTrainingBlockingFlags.has(flag.trim().toLowerCase()),
  );
  return (
    resource.status === "ready" &&
    resource.indexState === "indexed" &&
    resourceHasTrainingTrust(resource) &&
    resource.freshness === "fresh" &&
    !hasBlockingFlag
  );
}

function resourceTrainingStartCopy(
  language: ComposerLanguage,
  phase?: ResourceTrainingStartPhase,
): string {
  const copy: Record<ComposerLanguage, Record<ResourceTrainingStartPhase, string>> = {
    "zh-CN": {
      loading: "正在准备训练卡...",
      ready: "训练卡已准备好。",
      blocked: "这份资料暂时还不能生成训练卡。请先完成整理或更新。",
      "not-current": "训练卡已准备好，但现在有更优先的训练。先完成当前训练即可。",
      failed: "暂时无法准备训练卡，请稍后再试。",
    },
    "en-US": {
      loading: "Preparing a training card...",
      ready: "The training card is ready.",
      blocked: "This resource is not ready for a training card yet. Finish processing or refresh it first.",
      "not-current": "The card is ready, but another training card needs attention first.",
      failed: "The training card could not be prepared. Try again shortly.",
    },
    "es-ES": {
      loading: "Preparando una tarjeta de entrenamiento...",
      ready: "La tarjeta de entrenamiento esta lista.",
      blocked: "Este recurso aun no esta listo para una tarjeta. Termina de procesarlo o actualizalo primero.",
      "not-current": "La tarjeta esta lista, pero primero hay otra practica pendiente.",
      failed: "No se pudo preparar la tarjeta. Intentalo de nuevo en un momento.",
    },
    "fr-FR": {
      loading: "Preparation de la carte d'entrainement...",
      ready: "La carte d'entrainement est prete.",
      blocked: "Cette ressource n'est pas encore prete pour une carte. Terminez son traitement ou actualisez-la.",
      "not-current": "La carte est prete, mais une autre pratique est prioritaire.",
      failed: "La carte n'a pas pu etre preparee. Reessayez dans un instant.",
    },
    "de-DE": {
      loading: "Trainingskarte wird vorbereitet...",
      ready: "Die Trainingskarte ist bereit.",
      blocked: "Dieses Material ist noch nicht bereit fur eine Trainingskarte. Bitte erst verarbeiten oder aktualisieren.",
      "not-current": "Die Karte ist bereit, aber eine andere Ubung hat zuerst Vorrang.",
      failed: "Die Trainingskarte konnte nicht vorbereitet werden. Bitte gleich noch einmal versuchen.",
    },
    "ja-JP": {
      loading: "トレーニングカードを準備しています...",
      ready: "トレーニングカードの準備ができました。",
      blocked: "この資料はまだトレーニングカードに使えません。処理または更新を先に完了してください。",
      "not-current": "カードは準備できましたが、先に取り組む練習があります。",
      failed: "トレーニングカードを準備できませんでした。しばらくしてからもう一度お試しください。",
    },
    "ko-KR": {
      loading: "훈련 카드를 준비하고 있습니다...",
      ready: "훈련 카드가 준비되었습니다.",
      blocked: "이 자료는 아직 훈련 카드에 사용할 수 없습니다. 처리하거나 새로 고친 뒤 다시 시도하세요.",
      "not-current": "카드는 준비되었지만 먼저 진행할 훈련이 있습니다.",
      failed: "훈련 카드를 준비하지 못했습니다. 잠시 후 다시 시도하세요.",
    },
    "pt-BR": {
      loading: "Preparando um cartao de treinamento...",
      ready: "O cartao de treinamento esta pronto.",
      blocked: "Este recurso ainda nao esta pronto para um cartao. Conclua o processamento ou atualize primeiro.",
      "not-current": "O cartao esta pronto, mas ha outro treino mais urgente primeiro.",
      failed: "Nao foi possivel preparar o cartao. Tente novamente em instantes.",
    },
  };
  if (!phase) {
    return localize(language, "createReviewCard");
  }
  return copy[language][phase];
}

function resourceReuseSummary(language: ComposerLanguage): string {
  const labels: Record<ComposerLanguage, string> = {
    "zh-CN": "可作为 Coach 上下文、Plan 证据或 Training 学习素材。",
    "en-US": "Use it as Coach context, Plan evidence, or Training material.",
    "es-ES": "Sirve como contexto de Coach, evidencia de Plan o material de Training.",
    "fr-FR": "Utilisez-le comme contexte Coach, preuve de Plan ou materiel de Training.",
    "de-DE": "Nutze es als Coach-Kontext, Plan-Beleg oder Training-Material.",
    "ja-JP": "Coach の文脈、Plan の証拠、Training の素材として使えます。",
    "ko-KR": "Coach 맥락, Plan 증거, Training 자료로 사용할 수 있습니다.",
    "pt-BR": "Use como contexto do Coach, evidencia do Plan ou material de Training.",
  };

  return labels[language];
}

type ResourceTreeNode = {
  id: string;
  label: string;
  kind: "collection" | "resource";
  collectionKind?: "directory" | "logical";
  /** Relative folder path inside the library when this collection maps to a real folder. */
  folderPath?: string;
  resourceCount?: number;
  resource?: ResourceRecord;
  children: ResourceTreeNode[];
};

type ResourceMutationKind = "delete" | "restore";

type ResourceMutationResult = {
  kind: ResourceMutationKind;
  resourceIds: string[];
  status: "failed" | "succeeded";
};

type ResourceSearchRequestState =
  | { phase: "idle"; requestId?: undefined }
  | { phase: "debouncing" | "loading"; requestId?: string }
  | { phase: "failed"; requestId?: string };

function collectionLabel(segment: string, language: ComposerLanguage): string {
  if (segment === `${collectionSegmentPrefix}web-snapshots`) {
    return localize(language, "webSnapshots");
  }
  if (segment === `${collectionSegmentPrefix}references`) {
    return localize(language, "references");
  }
  if (segment === `${collectionSegmentPrefix}imported`) {
    return localize(language, "imported");
  }
  // r1-g2-1: one casing rule for folder-named groups — "Docs"/"docs"/"knowledge"
  // all display with a single leading capital instead of three rival styles.
  const trimmed = segment.trim().replace(/\s+/g, " ");
  return trimmed.length > 0
    ? trimmed.charAt(0).toLocaleUpperCase() + trimmed.slice(1)
    : trimmed;
}

function resourceTreeCollectionKind(
  resource: ResourceRecord,
  sandboxRoot: string | undefined,
  sandboxNodes: SandboxNodePath[],
): "directory" | "logical" {
  if (collectionPathSegments(resource.collectionPath, resource.collectionRoot).length > 0) {
    return "logical";
  }

  const candidates = new Set(resourcePathCandidates(resource, sandboxRoot));
  return sandboxNodes.some((node) => node.normalizedPaths.some((path) => candidates.has(path)))
    ? "directory"
    : "logical";
}

function sortResourceTree(nodes: ResourceTreeNode[]): ResourceTreeNode[] {
  return nodes
    .map((node) => ({ ...node, children: sortResourceTree(node.children) }))
    .sort((left, right) => {
      if (left.kind !== right.kind) {
        return left.kind === "collection" ? -1 : 1;
      }
      return left.label.localeCompare(right.label, undefined, { sensitivity: "base" });
    });
}

function buildResourceTree(
  resources: ResourceRecord[],
  sandboxState: SandboxState | undefined,
  language: ComposerLanguage,
  folderTree: LibraryFolderNode[] = [],
): ResourceTreeNode[] {
  const root: ResourceTreeNode = { id: "root", label: "", kind: "collection", children: [] };
  const sandboxRoot = sandboxState?.sandboxRootPath ?? sandboxState?.rootPath;
  const sandboxNodes = toSandboxNodePaths(sandboxState?.nodes, sandboxRoot);
  // Index collection nodes by normalized folder path so real empty/disk folders
  // and resource `collectionPath` entries merge into the exact same Finder folder.
  const folderNodesByPath = new Map<string, ResourceTreeNode>();

  const seedFolders = (nodes: LibraryFolderNode[], parentNode: ResourceTreeNode): void => {
    for (const folder of nodes) {
      const normalized = normalizeLibraryFolderPath(folder.path);
      if (!normalized) {
        continue;
      }
      const key = normalized.toLowerCase();
      let node = folderNodesByPath.get(key);
      if (!node) {
        const idSegments = normalized.split("/").map((seg) => encodeURIComponent(seg));
        node = {
          id: `collection:directory:${idSegments.join("/")}`,
          label: collectionLabel(folder.name, language),
          kind: "collection",
          collectionKind: "directory",
          folderPath: normalized,
          resourceCount: folder.resourceCount,
          children: [],
        };
        folderNodesByPath.set(key, node);
        parentNode.children.push(node);
      }
      if (folder.children.length > 0) {
        seedFolders(folder.children, node);
      }
    }
  };
  seedFolders(folderTree, root);

  // r1-g2-1: one leaf per resource id — the same resource arriving twice must
  // not inflate a group badge above the header total.
  const seenResourceIds = new Set<string>();

  for (const resource of resources) {
    if (seenResourceIds.has(resource.id)) {
      continue;
    }
    seenResourceIds.add(resource.id);
    const managedGroup = managedGroupSegmentsFromResource(resource);
    const segments =
      managedGroup && managedGroup.length > 0
        ? managedGroup
        : resourceTreeSegments(resource, sandboxRoot, sandboxNodes);
    const collectionKind =
      managedGroup && managedGroup.length > 0
        ? "logical"
        : resourceTreeCollectionKind(resource, sandboxRoot, sandboxNodes);
    const explicitGroup =
      managedGroup && managedGroup.length > 0
        ? [...managedGroup, resource.title]
        : collectionPathSegments(resource.collectionPath, resource.collectionRoot);
    let parent = root;
    const idSegments: string[] = [];
    const rawSegments: string[] = [];

    for (let index = 0; index < segments.length; index += 1) {
      const collectionSegment = segments[index].trim();
      if (!collectionSegment) {
        continue;
      }
      rawSegments.push(collectionSegment);
      const rawFolderPath =
        explicitGroup.length > 0 && index < explicitGroup.length
          ? normalizeLibraryFolderPath(rawSegments.join("/"))
          : "";
      const existingByPath = rawFolderPath
        ? folderNodesByPath.get(rawFolderPath.toLowerCase())
        : undefined;
      if (existingByPath) {
        idSegments.push(encodeURIComponent(collectionSegment));
        parent = existingByPath;
        continue;
      }
      idSegments.push(encodeURIComponent(collectionSegment));
      const effectiveKind = rawFolderPath ? "directory" : collectionKind;
      const id = `collection:${effectiveKind}:${idSegments.join("/")}`;
      let child = parent.children.find(
        (node) =>
          node.id === id ||
          (rawFolderPath && node.folderPath?.toLowerCase() === rawFolderPath.toLowerCase()),
      );
      if (!child) {
        child = {
          id,
          label: collectionLabel(collectionSegment, language),
          kind: "collection",
          collectionKind: effectiveKind,
          ...(rawFolderPath ? { folderPath: rawFolderPath } : {}),
          children: [],
        };
        if (rawFolderPath) {
          folderNodesByPath.set(rawFolderPath.toLowerCase(), child);
        }
        parent.children.push(child);
      }
      parent = child;
    }

    parent.children.push({
      id: `resource:${resource.id}`,
      label: resource.title,
      kind: "resource",
      resource,
      children: [],
    });
  }

  return compactUnaryCollections(pruneEmptyCollections(sortResourceTree(root.children)));
}

/** Keep real Finder folders even while empty; only prune empty virtual groupings. */
function pruneEmptyCollections(nodes: ResourceTreeNode[]): ResourceTreeNode[] {
  return nodes.flatMap((node) => {
    if (node.kind !== "collection") {
      return [node];
    }
    const children = pruneEmptyCollections(node.children);
    if (node.folderPath) {
      return [{ ...node, children }];
    }
    return children.length > 0 ? [{ ...node, children }] : [];
  });
}

function compactUnaryCollections(nodes: ResourceTreeNode[]): ResourceTreeNode[] {
  return nodes.map((node) => compactUnaryCollection(node));
}

function compactUnaryCollection(node: ResourceTreeNode): ResourceTreeNode {
  if (node.kind !== "collection") {
    return node;
  }
  let compacted: ResourceTreeNode = {
    ...node,
    children: compactUnaryCollections(node.children),
  };
  if (compacted.folderPath) {
    return compacted;
  }
  while (
    compacted.kind === "collection" &&
    compacted.children.length === 1 &&
    compacted.children[0].kind === "collection" &&
    !compacted.children[0].folderPath
  ) {
    const only = compacted.children[0];
    compacted = {
      ...only,
      id: compacted.id,
      label: `${compacted.label} / ${only.label}`,
      children: only.children,
    };
  }
  return compacted;
}

function findTreeNodeByFolderPath(
  nodes: ResourceTreeNode[],
  targetPath: string,
): ResourceTreeNode | undefined {
  const normalized = normalizeLibraryFolderPath(targetPath).toLowerCase();
  if (!normalized) {
    return undefined;
  }
  for (const node of nodes) {
    if (node.kind === "collection") {
      if (node.folderPath?.toLowerCase() === normalized) {
        return node;
      }
      const match = findTreeNodeByFolderPath(node.children, targetPath);
      if (match) {
        return match;
      }
    }
  }
  return undefined;
}

function filterResourceTree(
  nodes: ResourceTreeNode[],
  visibleResourceIds: Set<string>,
): ResourceTreeNode[] {
  return nodes.flatMap((node) => {
    if (node.kind === "resource") {
      return node.resource && visibleResourceIds.has(node.resource.id) ? [node] : [];
    }

    const children = filterResourceTree(node.children, visibleResourceIds);
    return children.length > 0 ? [{ ...node, children }] : [];
  });
}

function findResourceAncestorCollectionIds(
  nodes: ResourceTreeNode[],
  resourceId: string,
  ancestors: string[] = [],
): string[] | undefined {
  for (const node of nodes) {
    if (node.kind === "resource" && node.resource?.id === resourceId) {
      return ancestors;
    }
    if (node.kind === "collection") {
      const match = findResourceAncestorCollectionIds(node.children, resourceId, [...ancestors, node.id]);
      if (match) {
        return match;
      }
    }
  }
  return undefined;
}

function firstResourceAncestorCollectionIds(
  nodes: ResourceTreeNode[],
  ancestors: string[] = [],
): string[] | undefined {
  for (const node of nodes) {
    if (node.kind === "resource") {
      return ancestors;
    }
    const match = firstResourceAncestorCollectionIds(node.children, [...ancestors, node.id]);
    if (match) {
      return match;
    }
  }
  return undefined;
}

function collectionIds(nodes: ResourceTreeNode[]): string[] {
  return nodes.flatMap((node) =>
    node.kind === "collection" ? [node.id, ...collectionIds(node.children)] : [],
  );
}

function resourceIdsInTreeNode(node: ResourceTreeNode): string[] {
  if (node.kind === "resource") {
    return node.resource ? [node.resource.id] : [];
  }
  // r1-g2-1: badges count distinct resources, so the sum of the group badges
  // equals the header total even if a resource id appears in two subtrees.
  return Array.from(new Set(node.children.flatMap(resourceIdsInTreeNode)));
}

function visibleTreeItemIds(nodes: ResourceTreeNode[], expandedIds: Set<string>): string[] {
  return nodes.flatMap((node) => {
    if (node.kind !== "collection" || !expandedIds.has(node.id)) {
      return [node.id];
    }
    return [node.id, ...visibleTreeItemIds(node.children, expandedIds)];
  });
}

function ResourceKindIcon({ resource }: { resource: ResourceRecord }) {
  // The glyph is an alpha mask painted with the theme's icon colour; the SVG
  // only supplies the shape, so no resource icon pins a hue.
  return (
    <span
      className="resources-library-tree__file-icon"
      style={
        {
          "--resource-icon-url": `url("${resourceIconUrl(resource)}")`,
        } as React.CSSProperties
      }
      aria-hidden="true"
      data-resource-icon={resourceIconKey(resource)}
    />
  );
}

const NON_MARKDOWN_DOC_EXTENSION_PATTERN =
  /\.(?:pdf|docx|docm|doc|pptx|pptm|ppt|xlsx|xls|csv|tsv|txt|rst|html|htm|xhtml|epub|rtf)$/i;

function formatLibraryResourceTitle(resource: ResourceRecord): string {
  const title = resource.title;
  if (resource.kind === "image") {
    return title;
  }
  return NON_MARKDOWN_DOC_EXTENSION_PATTERN.test(title)
    ? title.replace(NON_MARKDOWN_DOC_EXTENSION_PATTERN, ".md")
    : title;
}

function resourceRowMeta(resource: ResourceRecord): string | undefined {
  const kind = resource.kind === "image" ? "IMAGE" : "MD";
  const rawContext = resource.collectionPath?.trim() || resource.source?.trim() || "";
  const context =
    resource.kind !== "image" && NON_MARKDOWN_DOC_EXTENSION_PATTERN.test(rawContext)
      ? rawContext.replace(NON_MARKDOWN_DOC_EXTENSION_PATTERN, ".md")
      : rawContext;
  const meta = [kind, context].filter(Boolean).join(" \u00b7 ");
  return meta ? meta.slice(0, 96) : undefined;
}

function resourceCurrentFolderPath(resource: ResourceRecord): string {
  const managed = managedGroupSegmentsFromResource(resource);
  if (managed && managed.length > 0) {
    return managed.join("/");
  }
  const cpath = normalizeLibraryFolderPath(resource.collectionPath ?? "");
  if (!cpath) {
    return "";
  }
  const segments = collectionPathSegments(resource.collectionPath, resource.collectionRoot);
  if (segments.length <= 1) {
    return "";
  }
  return segments.slice(0, -1).join("/");
}

interface ResourceTreeItemProps {
  node: ResourceTreeNode;
  depth: number;
  parentId?: string;
  language: ComposerLanguage;
  expandedIds: Set<string>;
  selectedResourceId: string | null;
  activeTreeItemId: string | null;
  dropTargetFolderPath: string | null;
  canDragResources?: boolean;
  editingFolderPath?: string;
  editingResourceId?: string;
  inlineRenameValue?: string;
  inlineRenameBusy?: boolean;
  onInlineRenameChange?: (value: string) => void;
  onInlineRenameSubmit?: () => void;
  onInlineRenameCancel?: () => void;
  cancelLabel?: string;
  onToggle: (id: string) => void;
  onOpen: (resource: ResourceRecord) => void;
  onAsk?: (resource: ResourceRecord) => void;
  onMenu: (resource: ResourceRecord, event: React.MouseEvent<HTMLElement>) => void;
  onRenameResource?: (resource: ResourceRecord) => void;
  onEnterFolder?: (folderPath: string) => void;
  onRenameFolder?: (folderPath: string) => void;
  onFolderMenu?: (folderPath: string, label: string, event: React.MouseEvent<HTMLElement>) => void;
  onQuickAddToFolder?: (folderPath: string) => void;
  quickAddFilesLabel?: string;
  onResourceDragStart?: (resource: ResourceRecord, event: React.DragEvent<HTMLElement>) => void;
  onResourceDragEnd?: () => void;
  onFolderDragOver?: (folderPath: string, event: React.DragEvent<HTMLElement>) => void;
  onFolderDragLeave?: (folderPath: string) => void;
  onFolderDrop?: (folderPath: string, event: React.DragEvent<HTMLElement>) => void;
  onActiveTreeItemChange: (id: string) => void;
  onMoveTreeFocus: (id: string) => void;
}

function selectRenameInputText(input: HTMLInputElement, isFile: boolean): void {
  const value = input.value;
  if (!isFile) {
    input.select();
    return;
  }
  const dotIndex = value.lastIndexOf(".");
  if (dotIndex > 0) {
    input.setSelectionRange(0, dotIndex);
  } else {
    input.select();
  }
}

function ResourceTreeItem({
  node,
  depth,
  parentId,
  language,
  expandedIds,
  selectedResourceId,
  activeTreeItemId,
  dropTargetFolderPath,
  canDragResources = false,
  editingFolderPath,
  editingResourceId,
  inlineRenameValue = "",
  inlineRenameBusy = false,
  onInlineRenameChange,
  onInlineRenameSubmit,
  onInlineRenameCancel,
  cancelLabel = "Cancel",
  onToggle,
  onOpen,
  onAsk,
  onMenu,
  onRenameResource,
  onEnterFolder,
  onRenameFolder,
  onFolderMenu,
  onQuickAddToFolder,
  quickAddFilesLabel,
  onResourceDragStart,
  onResourceDragEnd,
  onFolderDragOver,
  onFolderDragLeave,
  onFolderDrop,
  onActiveTreeItemChange,
  onMoveTreeFocus,
}: ResourceTreeItemProps) {
  if (node.kind === "resource" && node.resource) {
    const isSelected = selectedResourceId === node.resource.id;
    const displayTitle = formatLibraryResourceTitle(node.resource);
    const isEditingThisResource = editingResourceId === node.resource.id;
    return (
      <div
        className={`resources-library-tree__node resources-library-tree__node--resource resources-row ${
          isSelected ? "is-selected" : ""
        }${isEditingThisResource ? " is-renaming" : ""}`}
        role="treeitem"
        aria-level={depth + 1}
        aria-label={displayTitle}
        aria-current={isSelected ? "true" : undefined}
        data-resource-tree-item-id={node.id}
        tabIndex={activeTreeItemId === node.id ? 0 : -1}
        title={[displayTitle, resourceRowMeta(node.resource)].filter(Boolean).join(" — ")}
        draggable={canDragResources && !isEditingThisResource}
        onDragStart={(event) => {
          if (isEditingThisResource) {
            event.preventDefault();
            return;
          }
          onResourceDragStart?.(node.resource!, event);
        }}
        onDragEnd={() => onResourceDragEnd?.()}
        onFocus={() => onActiveTreeItemChange(node.id)}
        onMouseDown={(event) => {
          if ((event.target as HTMLElement | null)?.closest(".resources-inline-rename")) {
            return;
          }
          event.currentTarget.focus();
        }}
        onClick={() => {
          if (!isEditingThisResource) {
            onOpen(node.resource!);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onMenu(node.resource!, event);
        }}
        onKeyDown={(event) => {
          if (isEditingThisResource) {
            return;
          }
          if (event.key === "F2" && onRenameResource) {
            event.preventDefault();
            event.stopPropagation();
            onRenameResource(node.resource!);
            return;
          }
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpen(node.resource!);
          }
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            onMenu(node.resource!, event as unknown as React.MouseEvent<HTMLElement>);
          }
          if (event.key === "ArrowLeft" && parentId) {
            event.preventDefault();
            onMoveTreeFocus(parentId);
          }
        }}
        aria-keyshortcuts="Enter Space F2"
      >
        <span
          className="resources-library-tree__kind"
          data-resource-kind={resourceIconKey(node.resource)}
          aria-hidden="true"
        >
          <ResourceKindIcon resource={node.resource} />
        </span>
        <span className="resources-library-tree__copy">
          {isEditingThisResource ? (
            <form
              className="resources-inline-rename"
              data-inline-rename="resource"
              onClick={(event) => event.stopPropagation()}
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onInlineRenameSubmit?.();
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") {
                  event.preventDefault();
                  onInlineRenameCancel?.();
                }
              }}
            >
              <input
                type="text"
                className="resources-inline-rename__input"
                autoFocus
                value={inlineRenameValue}
                aria-label={localize(language, "organizeRenameLabel")}
                disabled={inlineRenameBusy}
                onFocus={(event) => selectRenameInputText(event.currentTarget, true)}
                onChange={(event) => onInlineRenameChange?.(event.target.value)}
              />
              <button
                type="submit"
                className="resources-inline-rename__btn resources-inline-rename__btn--confirm"
                aria-label={localize(language, "organizeRenameAction")}
                title={localize(language, "organizeRenameAction")}
                disabled={inlineRenameBusy || !inlineRenameValue.trim()}
              >
                <CheckMarkIcon size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="resources-inline-rename__btn"
                aria-label={cancelLabel}
                title={cancelLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  onInlineRenameCancel?.();
                }}
                disabled={inlineRenameBusy}
              >
                <XMarkIcon size={12} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <strong>{displayTitle}</strong>
          )}
        </span>
        {!isEditingThisResource ? (
          <span className="resources-library-tree__actions">
            {onRenameResource ? (
              <button
                className="resources-library-tree__preview"
                type="button"
                data-resource-rename="true"
                aria-label={`${localize(language, "folderRenameAction")}: ${displayTitle}`}
                title={localize(language, "folderRenameAction")}
                onClick={(event) => {
                  event.stopPropagation();
                  onRenameResource(node.resource!);
                }}
              >
                <EditRenameIcon size={14} aria-hidden="true" />
              </button>
            ) : null}
            {onAsk ? (
              <button
                className="resources-library-tree__preview"
                type="button"
                data-resource-quick-ask="true"
                aria-label={`${templateCopy[language].askCoach}: ${displayTitle}`}
                title={templateCopy[language].askCoach}
                onClick={(event) => {
                  event.stopPropagation();
                  onAsk(node.resource!);
                }}
              >
                <ComposeIcon size={14} aria-hidden="true" />
              </button>
            ) : null}
            <button
              className="resources-library-tree__open resources-library-tree__menu"
              type="button"
              aria-label={`${localize(language, "fileActionsTitle")}: ${displayTitle}`}
              title={localize(language, "fileActionsTitle")}
              onClick={(event) => {
                event.stopPropagation();
                onMenu(node.resource!, event);
              }}
            >
              <span aria-hidden="true">⋯</span>
            </button>
          </span>
        ) : null}
      </div>
    );
  }

  const isExpanded = expandedIds.has(node.id);
  const descendantResourceIds = resourceIdsInTreeNode(node);
  const firstChildId = node.children[0]?.id;
  const folderPath = node.folderPath;
  const isEditingThisFolder = Boolean(folderPath && editingFolderPath === folderPath);
  const isDropTarget = Boolean(folderPath && dropTargetFolderPath === folderPath);
  const isLogicalCollection = node.collectionKind === "logical";
  const collectionDescription = isLogicalCollection
    ? `${localize(language, "logicalCollection")}: ${node.label}`
    : node.label;
  return (
    <div
      className={`resources-library-tree__item${isDropTarget ? " is-drop-target" : ""}${isEditingThisFolder ? " is-renaming" : ""}`}
      role="group"
      aria-label={node.label}
      aria-description={`${descendantResourceIds.length}${isLogicalCollection ? ` · ${localize(language, "logicalCollection")}` : ""}`}
      data-resource-tree-item-id={node.id}
      data-folder-path={folderPath || undefined}
      tabIndex={-1}
      onDragOver={
        folderPath
          ? (event) => onFolderDragOver?.(folderPath, event)
          : undefined
      }
      onDragLeave={
        folderPath
          ? () => onFolderDragLeave?.(folderPath)
          : undefined
      }
      onDrop={
        folderPath
          ? (event) => onFolderDrop?.(folderPath, event)
          : undefined
      }
      onContextMenu={
        folderPath && onFolderMenu
          ? (event) => {
              const target = event.target as HTMLElement | null;
              if (target?.closest(".resources-library-tree__node--resource")) {
                return;
              }
              event.preventDefault();
              event.stopPropagation();
              onFolderMenu(folderPath, node.label, event);
            }
          : undefined
      }
      onKeyDown={(event) => {
        if (isEditingThisFolder) {
          return;
        }
        if (event.key === "F2" && folderPath && onRenameFolder) {
          const target = event.target as HTMLElement | null;
          if (!target?.closest(".resources-library-tree__node--resource")) {
            event.preventDefault();
            event.stopPropagation();
            onRenameFolder(folderPath);
            return;
          }
        }
        if (event.key === "ArrowRight") {
          event.preventDefault();
          event.stopPropagation();
          if (!isExpanded) {
            onToggle(node.id);
          } else if (firstChildId) {
            onMoveTreeFocus(firstChildId);
          }
        }
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          event.stopPropagation();
          if (isExpanded) {
            onToggle(node.id);
          } else if (parentId) {
            onMoveTreeFocus(parentId);
          }
        }
      }}
    >
      <CollapseSection
        level={depth === 0 ? 1 : depth === 1 ? 2 : 3}
        persistenceKey={resourceCollectionPersistenceKey(node.id)}
        title={
          isEditingThisFolder ? (
            <form
              className="resources-inline-rename"
              data-inline-rename="folder"
              onClick={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onInlineRenameSubmit?.();
              }}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Escape") {
                  event.preventDefault();
                  onInlineRenameCancel?.();
                }
              }}
            >
              <span
                className="resources-library-tree__folder-icon"
                style={{
                  "--folder-icon-url": `url("${isExpanded ? resourceFolderOpenIconUrl : resourceFolderIconUrl}")`,
                } as React.CSSProperties}
                aria-hidden="true"
              />
              <input
                type="text"
                className="resources-inline-rename__input"
                autoFocus
                value={inlineRenameValue}
                aria-label={localize(language, "folderNamePlaceholder")}
                disabled={inlineRenameBusy}
                onFocus={(event) => selectRenameInputText(event.currentTarget, false)}
                onChange={(event) => onInlineRenameChange?.(event.target.value)}
              />
              <button
                type="submit"
                className="resources-inline-rename__btn resources-inline-rename__btn--confirm"
                aria-label={localize(language, "folderRenameConfirm")}
                title={localize(language, "folderRenameConfirm")}
                disabled={inlineRenameBusy || !inlineRenameValue.trim()}
              >
                <CheckMarkIcon size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="resources-inline-rename__btn"
                aria-label={cancelLabel}
                title={cancelLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  onInlineRenameCancel?.();
                }}
                disabled={inlineRenameBusy}
              >
                <XMarkIcon size={12} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <span
              className="resources-library-tree__collection-label"
              title={collectionDescription}
              onDoubleClick={
                folderPath && onRenameFolder
                  ? (event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      onRenameFolder(folderPath);
                    }
                  : undefined
              }
            >
              {/* Folder glyphs are an alpha mask so they inherit the theme's
                  icon colour instead of shipping a fixed hue. */}
              <span
                className="resources-library-tree__folder-icon"
                style={{
                  "--folder-icon-url": `url("${isExpanded ? resourceFolderOpenIconUrl : resourceFolderIconUrl}")`,
                } as React.CSSProperties}
                aria-hidden="true"
              />
              <span>{node.label}</span>
            </span>
          )
        }
        subtitle={undefined}
        actions={
          folderPath && !isEditingThisFolder ? (
            <span className="resources-finder-folder-actions">
              {onRenameFolder ? (
                <button
                  className="resources-library-tree__preview"
                  type="button"
                  data-folder-rename="true"
                  aria-label={`${localize(language, "folderRenameAction")}: ${node.label}`}
                  title={localize(language, "folderRenameAction")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onRenameFolder(folderPath);
                  }}
                >
                  <EditRenameIcon size={12} aria-hidden="true" />
                </button>
              ) : null}
              {onEnterFolder ? (
                <button
                  className="resources-library-tree__preview"
                  type="button"
                  aria-label={`${localize(language, "finderOpenFolder")}: ${node.label}`}
                  title={localize(language, "finderOpenFolder")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onEnterFolder(folderPath);
                  }}
                >
                  <ArrowRightIcon size={12} aria-hidden="true" />
                </button>
              ) : null}
              {onFolderMenu ? (
                <button
                  className="resources-library-tree__open resources-library-tree__menu"
                  type="button"
                  aria-label={`${localize(language, "finderActions")}: ${node.label}`}
                  title={localize(language, "finderActions")}
                  onClick={(event) => {
                    event.stopPropagation();
                    onFolderMenu(folderPath, node.label, event);
                  }}
                >
                  <span aria-hidden="true">⋯</span>
                </button>
              ) : null}
            </span>
          ) : undefined
        }
        open={isExpanded}
        onToggle={() => {
          if (!isEditingThisFolder) {
            onToggle(node.id);
          }
        }}
      >
        {isExpanded ? (
          firstChildId ? (
            node.children.map((child) => (
              <ResourceTreeItem
                key={child.id}
                node={child}
                depth={depth + 1}
                parentId={node.id}
                language={language}
                expandedIds={expandedIds}
                selectedResourceId={selectedResourceId}
                activeTreeItemId={activeTreeItemId}
                dropTargetFolderPath={dropTargetFolderPath}
                canDragResources={canDragResources}
                editingFolderPath={editingFolderPath}
                editingResourceId={editingResourceId}
                inlineRenameValue={inlineRenameValue}
                inlineRenameBusy={inlineRenameBusy}
                onInlineRenameChange={onInlineRenameChange}
                onInlineRenameSubmit={onInlineRenameSubmit}
                onInlineRenameCancel={onInlineRenameCancel}
                cancelLabel={cancelLabel}
                onToggle={onToggle}
                onOpen={onOpen}
                onAsk={onAsk}
                onMenu={onMenu}
                onRenameResource={onRenameResource}
                onEnterFolder={onEnterFolder}
                onRenameFolder={onRenameFolder}
                onFolderMenu={onFolderMenu}
                onQuickAddToFolder={onQuickAddToFolder}
                quickAddFilesLabel={quickAddFilesLabel}
                onResourceDragStart={onResourceDragStart}
                onResourceDragEnd={onResourceDragEnd}
                onFolderDragOver={onFolderDragOver}
                onFolderDragLeave={onFolderDragLeave}
                onFolderDrop={onFolderDrop}
                onActiveTreeItemChange={onActiveTreeItemChange}
                onMoveTreeFocus={onMoveTreeFocus}
              />
            ))
          ) : folderPath ? (
            <p className="resources-empty resources-empty--compact resources-finder-empty-inline">
              <span>{localize(language, "finderEmptyFolder")}</span>
              {onQuickAddToFolder && quickAddFilesLabel ? (
                <button
                  type="button"
                  className="resources-finder-empty-action"
                  onClick={(event) => {
                    event.stopPropagation();
                    onQuickAddToFolder(folderPath);
                  }}
                >
                  + {quickAddFilesLabel}
                </button>
              ) : null}
            </p>
          ) : null
        ) : null}
      </CollapseSection>
    </div>
  );
}

function orientationStateLabel(state: CoachOrientationState, language: ComposerLanguage): string {
  const copy = resolveCopy(language);
  switch (state) {
    case "needs_setup":
      // For the resources pane this state means "the library is empty", not
      // "the workspace needs configuring" — say exactly that.
      return localize(language, "emptyTitle");
    case "waiting":
      return copy.orientationStateWaiting;
    case "working":
      return copy.orientationStateWorking;
    case "blocked":
      return copy.orientationStateBlocked;
    case "ready":
      return copy.orientationStateReady;
    case "interrupted":
      return copy.orientationStateInterrupted;
  }
}

export function ResourcesWorkbenchView({
  language,
  resources,
  researchBriefs,
  researchBriefToOpen,
  resourceSearch,
  deletedResources,
  sandboxState,
  restoreContext,
  isBrowserPreview = false,
  isLiveBrowserPreview = false,
  onSearchResources,
  submittedSearchQuery = "",
  onSearchQueryChange,
  onClearSearch,
  onImportFiles,
  onImportFolder,
  onImportWorkspace,
  onImportToFolder,
  onImportUrl: onImportUrlAction,
  onCaptureResource,
  captureFocusOptions,
  onOrganizeResource,
  onExportResource,
  onMigrateLibrary,
  onListLibraryFolders,
  onCreateLibraryFolder,
  onRenameLibraryFolder,
  onDeleteLibraryFolder,
  onRevealSavedPath,
  onOpenResource,
  onStartTrainingFromResource,
  onOpenTraining,
  onRefreshResources,
  onDeleteResources,
  onRestoreResources,
  onRefreshDeletedResources,
  initialResourceContextIds,
  onResourceSelectionChange,
  onRestoreContextChange,
  resourceWriteAccess,
  deleteUnavailableReason,
  restoreUnavailableReason,
  orientation,
  leftoverNote,
  onOrientationAction,
  onAskCoach,
  onJoinLearning,
  onDebugVisibleFacts,
  organizationConfirm,
  onExpandToEditor,
  expandToEditorLabel,
  anchoredResourceIds,
  onAnchoredResourceIdsChange,
  conversationSlot,
}: ResourcesWorkbenchViewProps) {
  const { t } = useTranslation();
  const treeRef = useRef<HTMLDivElement>(null);
  const deleteConfirmationFocusRef = useRef<HTMLButtonElement>(null);
  const importMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const importMenuRef = useRef<HTMLDivElement>(null);
  const importMenuId = useId();
  const [projectStructureState, setProjectStructureState] = useState<{
    resourceId?: string;
    status: "idle" | "loading" | "ready" | "error";
    data?: ProjectStructure;
    message?: string;
  }>({ status: "idle" });
  const [isImportMenuOpen, setIsImportMenuOpen] = useState(false);
  const [urlImportOpen, setUrlImportOpen] = useState(false);
  const [captureDialogOpen, setCaptureDialogOpen] = useState(false);
  const [captureDialogBusy, setCaptureDialogBusy] = useState(false);
  const [captureDialogMessage, setCaptureDialogMessage] = useState<string | undefined>(undefined);
  const [urlImportValue, setUrlImportValue] = useState("");
  const [urlImportFocusId, setUrlImportFocusId] = useState("");
  const [localSearchQuery, setLocalSearchQuery] = useState(submittedSearchQuery);
  useEffect(() => {
    setLocalSearchQuery(submittedSearchQuery);
  }, [submittedSearchQuery]);
  const [urlImportState, setUrlImportState] = useState<
    {
      phase: "idle" | "busy" | "ok" | "failed";
      message?: string;
      /** Capture succeeded but the download target could not be confirmed. */
      downloadUnconfirmed?: boolean;
      /** A concrete `saved_path` the pipeline reported. */
      savedPath?: string;
      /** Resource the capture landed on, for "open file". */
      resourceId?: string;
    } | undefined
  >(undefined);
  const [organizeState, setOrganizeState] = useState<
    { phase: "busy" | "ok" | "failed"; message: string } | undefined
  >(undefined);
  const [organizeRenameValue, setOrganizeRenameValue] = useState("");
  const [organizeTagsValue, setOrganizeTagsValue] = useState("");
  const [organizeGroupValue, setOrganizeGroupValue] = useState("");
  const [exportState, setExportState] = useState<
    { phase: "busy" | "ok" | "failed"; message: string } | undefined
  >(undefined);
  // The Markdown-only migration is a two-step flow: preview, then one
  // confirmation. The view keeps the preview so the confirmation always
  // follows the numbers the learner just read.
  const [migrationState, setMigrationState] = useState<
    | {
        phase: "preview" | "running" | "done" | "failed";
        summary?: LibraryMigrationSummary;
        message?: string;
      }
    | undefined
  >(undefined);
  const [libraryFolders, setLibraryFolders] = useState<LibraryFolderNode[] | undefined>(undefined);
  const [, setLibraryFoldersState] = useState<
    { phase: "idle" | "loading" | "ready" | "failed"; message?: string }
  >({ phase: "idle" });
  const [activeFolderPath, setActiveFolderPath] = useState<string>("");
  const [draggedResourceId, setDraggedResourceId] = useState<string | null>(null);
  const [dropTargetFolderPath, setDropTargetFolderPath] = useState<string | null>(null);
  // The reader's file-action section starts open (the actions stay reachable
  // and keyboard-discoverable); collapsing it is the reader's own choice.
  const [fileActionsOpen, setFileActionsOpen] = useState(true);
  const [, setExpandedFolderPaths] = useState<string[]>([]);
  const [, setSelectedFolderPath] = useState<string | null>(null);
  const [folderRowMenu, setFolderRowMenu] = useState<{
    folderPath: string;
    label: string;
    x: number;
    y: number;
  } | null>(null);
  const [rowMoveMenuOpen, setRowMoveMenuOpen] = useState(false);
  const [folderPrompt, setFolderPrompt] = useState<
    | {
        mode: "create" | "subfolder" | "rename" | "rename-resource";
        parentPath: string;
        path?: string;
        value: string;
        /** When set, a successful create also moves this resource into the new folder. */
        moveResourceId?: string;
        /** When mode is `rename-resource`, target resource id. */
        resourceId?: string;
      }
    | undefined
  >(undefined);
  const [folderPromptState, setFolderPromptState] = useState<
    { phase: "busy" | "failed"; message: string } | undefined
  >(undefined);
  const [folderDeletePath, setFolderDeletePath] = useState<string | null>(null);
  const [folderDeleteBusy, setFolderDeleteBusy] = useState(false);
  const [folderMutationState, setFolderMutationState] = useState<
    { phase: "ok" | "failed"; message: string } | undefined
  >(undefined);
  const folderListInFlightRef = useRef(false);
  const isStreamFirst = Boolean(conversationSlot);
  const [provenanceFilter, setProvenanceFilter] = useState<ResourceProvenanceFilter>("all");
  const [shelfExpanded, setShelfExpanded] = useState<boolean>(() => Boolean(submittedSearchQuery.trim()));
  const [selectedResourceId, setSelectedResourceId] = useState<string | null>(
    () =>
      restoreContext?.surface === "detail"
        ? restoreContext.resourceId ?? null
        : initialResourceContextIds?.[0] ?? null,
  );
  // Retired: library rows open the source directly. Kept as a runtime-false
  // constant while the old reader markup is removed in a follow-up.
  const RESOURCE_READER_ENABLED: boolean = false;
  const [rowMenu, setRowMenu] = useState<{
    resource: ResourceRecord;
    x: number;
    y: number;
  } | null>(null);

  const [deleteConfirmationResourceIds, setDeleteConfirmationResourceIds] = useState<string[] | null>(
    null,
  );
  const [pendingDeletedResourceIds, setPendingDeletedResourceIds] = useState<string[]>([]);
  const [pendingRestoredResourceIds, setPendingRestoredResourceIds] = useState<string[]>([]);
  const [isIndexRefreshing, setIsIndexRefreshing] = useState(false);
  const [trainingStartState, setTrainingStartState] = useState<ResourceTrainingStartState | null>(null);
  const [mutationResult, setMutationResult] = useState<ResourceMutationResult | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [expandedCollectionIds, setExpandedCollectionIds] = useState<Set<string>>(
    readPersistedExpandedCollectionIds,
  );
  const [searchCollapsedCollectionIds, setSearchCollapsedCollectionIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [activeTreeItemId, setActiveTreeItemId] = useState<string | null>(null);
  const [pendingTreeFocusId, setPendingTreeFocusId] = useState<string | null>(null);
  const [searchRequestState, setSearchRequestState] = useState<ResourceSearchRequestState>({
    phase: "idle",
  });
  const [searchRefreshRevision, setSearchRefreshRevision] = useState(0);
  const [searchProjectOnly, setSearchProjectOnly] = useState(false);
  const didRevealFirstResourcePath = useRef(false);
  const searchRequestSequenceRef = useRef(0);
  const indexRefreshInFlightRef = useRef(false);
  const canWriteResources = resourceWriteAccess?.allowed !== false;
  const resourceWriteBlockedReason = !canWriteResources
    ? resourceWriteAccess?.reason?.trim() || resourceReadOnlyNotice(language)
    : undefined;

  const setResourceDetail = (resourceId: string | null) => {
    setSelectedResourceId(resourceId);
    onRestoreContextChange?.(
      resourceId
        ? {
            surface: "detail",
            resourceId,
          }
        : undefined,
    );
  };

  const effectiveSearchQuery = onSearchQueryChange ? submittedSearchQuery : localSearchQuery;
  const handleSearchQueryChange = (nextQuery: string) => {
    setLocalSearchQuery(nextQuery);
    onSearchQueryChange?.(nextQuery);
  };
  const handleClearSearch = () => {
    setLocalSearchQuery("");
    onSearchQueryChange?.("");
    onClearSearch?.();
  };
  const trimmedQuery = effectiveSearchQuery.trim();
  const normalizedQuery = normalizeSearchText(trimmedQuery);
  const hasSearchQuery = Boolean(normalizedQuery);
  const trashSnapshotAvailable = deletedResources !== undefined;
  const trashedResources = deletedResources ?? [];
  const activeSearchRequestId = searchRequestState.requestId;
  const usesRemoteSearch = !isBrowserPreview || Boolean(onSearchResources);
  const currentServerSearch = useMemo(() => {
    if (
      !usesRemoteSearch ||
      !activeSearchRequestId ||
      !resourceSearch ||
      resourceSearch.requestId !== activeSearchRequestId ||
      normalizeSearchText(resourceSearch.query) !== normalizedQuery
    ) {
      return undefined;
    }
    return resourceSearch;
  }, [activeSearchRequestId, normalizedQuery, resourceSearch, usesRemoteSearch]);

  const provenanceFilteredResources = useMemo(
    () =>
      provenanceFilter === "all"
        ? resources
        : resources.filter((resource) => classifyResourceProvenance(resource) === provenanceFilter),
    [provenanceFilter, resources],
  );

  const visibleResources = useMemo(() => {
    if (!hasSearchQuery) {
      return provenanceFilteredResources;
    }
    if (usesRemoteSearch) {
      const hits = currentServerSearch?.hits ?? [];
      return provenanceFilter === "all"
        ? hits
        : hits.filter((resource) => classifyResourceProvenance(resource) === provenanceFilter);
    }
    return provenanceFilteredResources.filter((resource) =>
      [resource.title, resource.summary, ...sourceChain(resource), ...(resource.qualityFlags ?? [])]
        .map(normalizeSearchText)
        .some((value) => value.includes(normalizedQuery)),
    );
  }, [currentServerSearch, hasSearchQuery, normalizedQuery, provenanceFilter, provenanceFilteredResources, usesRemoteSearch]);

  const resourceTreeResources = useMemo(() => {
    if (!hasSearchQuery || !usesRemoteSearch) {
      return provenanceFilteredResources;
    }
    const hits = currentServerSearch?.hits ?? [];
    return provenanceFilter === "all"
      ? hits
      : hits.filter((resource) => classifyResourceProvenance(resource) === provenanceFilter);
  }, [currentServerSearch, hasSearchQuery, provenanceFilter, provenanceFilteredResources, usesRemoteSearch]);

  const derivedLibraryFolders = useMemo(
    () => libraryFolderTreeFromResources(resources),
    [resources],
  );
  const libraryFolderTree = useMemo(
    () => mergeLibraryFolderTrees(libraryFolders ?? [], derivedLibraryFolders),
    [derivedLibraryFolders, libraryFolders],
  );
  const libraryFolderEntries = useMemo(
    () => flattenLibraryFolders(libraryFolderTree),
    [libraryFolderTree],
  );

  const resourceTree = useMemo(
    () =>
      buildResourceTree(
        resourceTreeResources,
        sandboxState,
        language,
        hasSearchQuery ? [] : libraryFolderTree,
      ),
    [hasSearchQuery, language, libraryFolderTree, resourceTreeResources, sandboxState],
  );

  const selectedResource = useMemo(
    () => resources.find((resource) => resource.id === selectedResourceId),
    [resources, selectedResourceId],
  );

  const loadProjectStructure = (resourceId: string) => {
    setProjectStructureState({ resourceId, status: "loading" });
    void requestProjectStructure("", resourceId)
      .then((structure) => setProjectStructureState({ resourceId, status: "ready", data: structure }))
      // Host failure details stay out of ordinary UI copy (same policy as
      // search feedback): the panel shows the localized generic message.
      .catch(() => setProjectStructureState({ resourceId, status: "error" }));
  };
  const projectStructureForSelected =
    selectedResource && projectStructureState.resourceId === selectedResource.id
      ? projectStructureState
      : undefined;
  const selectedResourceCanStartTraining = Boolean(
    selectedResource &&
      resourceCanStartTraining(selectedResource) &&
      onStartTrainingFromResource &&
      !isBrowserPreview &&
      resourceWriteAccess?.allowed === true,
  );
  const selectedResourceTrainingState =
    selectedResource && trainingStartState?.resourceId === selectedResource.id
      ? trainingStartState
      : undefined;
  const selectedResourceTrainingReadiness = selectedResource
    ? resourceTrainingReadiness(selectedResource, language, {
        canStartTraining: selectedResourceCanStartTraining,
        canWriteResources,
        isBrowserPreview,
        hasTrainingAction: Boolean(onStartTrainingFromResource),
        hasRefreshAction: Boolean(onRefreshResources),
      })
    : undefined;
  const selectedResourceTrainingStatusMessage = selectedResourceTrainingState
    ? resourceTrainingHandoffFailureMessage(language, selectedResourceTrainingState.reason) ??
      resourceTrainingStartCopy(language, selectedResourceTrainingState.phase)
    : undefined;
  const selectedResourceTrainingIsAvailable =
    selectedResourceTrainingState?.phase === "ready" ||
    selectedResourceTrainingState?.phase === "not-current";
  const startTrainingFromSelectedResource = () => {
    if (
      !selectedResource ||
      !selectedResourceCanStartTraining ||
      !onStartTrainingFromResource ||
      selectedResourceTrainingIsAvailable
    ) {
      return;
    }
    setTrainingStartState({ resourceId: selectedResource.id, phase: "loading" });
    void onStartTrainingFromResource(selectedResource.id)
      .then((result) =>
        setTrainingStartState({
          resourceId: selectedResource.id,
          phase: result.outcome,
          reason: result.reason,
        }),
      )
      .catch(() =>
        setTrainingStartState({
          resourceId: selectedResource.id,
          phase: "failed",
          reason: "unavailable",
        }),
      );
  };
  const selectedResourceContextIds = useMemo(
    () => (selectedResourceId ? [selectedResourceId] : []),
    [selectedResourceId],
  );
  const effectiveAnchoredIds = anchoredResourceIds ?? initialResourceContextIds ?? selectedResourceContextIds;
  const anchoredResources = useMemo(
    () =>
      effectiveAnchoredIds
        .map((id) => resources.find((item) => item.id === id))
        .filter((item): item is ResourceRecord => Boolean(item)),
    [effectiveAnchoredIds, resources],
  );
  const updateAnchoredIds = (nextIds: string[]) => {
    const deduped = Array.from(new Set(nextIds.filter(Boolean)));
    if (onAnchoredResourceIdsChange) {
      onAnchoredResourceIdsChange(deduped);
    } else {
      onResourceSelectionChange?.(deduped, "selection");
    }
  };

  const didSyncInitialSelectionRef = useRef(false);
  useEffect(() => {
    if (isStreamFirst) {
      return;
    }
    if (!didSyncInitialSelectionRef.current) {
      didSyncInitialSelectionRef.current = true;
      if (!selectedResourceId && (initialResourceContextIds?.length ?? 0) > 0) {
        return;
      }
    }
    onResourceSelectionChange?.(selectedResourceContextIds, "selection");
  }, [initialResourceContextIds, isStreamFirst, onResourceSelectionChange, selectedResourceContextIds, selectedResourceId]);

  useEffect(() => {
    setTrainingStartState((current) =>
      current?.resourceId === selectedResourceId ? current : null,
    );
  }, [selectedResourceId]);

  useEffect(() => {
    if (!isImportMenuOpen) {
      return;
    }
    const closeWhenPointerLeavesMenu = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) {
        return;
      }
      if (
        importMenuRef.current?.contains(event.target) ||
        importMenuTriggerRef.current?.contains(event.target)
      ) {
        return;
      }
      setIsImportMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeWhenPointerLeavesMenu);
    return () => document.removeEventListener("pointerdown", closeWhenPointerLeavesMenu);
  }, [isImportMenuOpen]);

  const trashedResourceIds = useMemo(
    () => new Set(trashedResources.map(deletedResourceId).filter((resourceId): resourceId is string => Boolean(resourceId))),
    [trashedResources],
  );
  const isDeletePending = pendingDeletedResourceIds.length > 0;
  const isRestorePending = pendingRestoredResourceIds.length > 0;

  useEffect(() => {
    if (canWriteResources) {
      return;
    }
    setIsImportMenuOpen(false);
    setDeleteConfirmationResourceIds(null);
  }, [canWriteResources]);
  const deleteActionDisabled =
    !canWriteResources || isBrowserPreview || !onDeleteResources || isDeletePending || isRestorePending;
  const indexActionDisabled = !canWriteResources || !onRefreshResources || isIndexRefreshing;
  const refreshResourcesLabel = !canWriteResources
    ? resourceWriteBlockedReason ?? localize(language, "refresh")
    : isIndexRefreshing
      ? localize(language, "indexing")
      : localize(language, "refresh");
  const mutationStatus = isDeletePending
    ? { tone: "pending", label: localizeCount(language, "deletePending", pendingDeletedResourceIds.length) }
    : isRestorePending
      ? { tone: "pending", label: localizeCount(language, "restorePending", pendingRestoredResourceIds.length) }
      : mutationResult
        ? {
            tone: mutationResult.status,
            label:
              mutationResult.status === "succeeded"
                ? localizeCount(
                    language,
                    mutationResult.kind === "delete" ? "deleteSucceeded" : "restoreSucceeded",
                    mutationResult.resourceIds.length,
                  )
                : localize(language, "mutationFailed"),
          }
        : undefined;
  const searchFailure = searchRequestState.phase === "failed" ? searchRequestState : undefined;
  const isServerSearchPending =
    hasSearchQuery && usesRemoteSearch && !currentServerSearch && !searchFailure;
  const searchStatus = !hasSearchQuery
    ? undefined
    : !usesRemoteSearch
      ? undefined
      : searchFailure
        ? {
            tone: "failed",
            label: localize(language, "searchFailed"),
          }
        : isServerSearchPending
          ? { tone: "pending", label: localize(language, "searching") }
          : undefined;
  const shouldShowNoMatches =
    hasSearchQuery && !isServerSearchPending && !searchFailure && visibleResources.length === 0;
  const visibleResourceIds = useMemo(
    () => new Set(visibleResources.map((resource) => resource.id)),
    [visibleResources],
  );
  const visibleResourceTree = useMemo(
    () => filterResourceTree(resourceTree, visibleResourceIds),
    [resourceTree, visibleResourceIds],
  );
  const activeFolderNode = useMemo(
    () =>
      !hasSearchQuery && activeFolderPath
        ? findTreeNodeByFolderPath(visibleResourceTree, activeFolderPath)
        : undefined,
    [activeFolderPath, hasSearchQuery, visibleResourceTree],
  );
  const displayedResourceTree = activeFolderNode ? activeFolderNode.children : visibleResourceTree;
  const activeFolderBreadcrumbs = useMemo(() => {
    const normalized = normalizeLibraryFolderPath(activeFolderPath);
    if (!normalized) {
      return [];
    }
    const parts = normalized.split("/");
    return parts.map((name, index) => ({
      name: collectionLabel(name, language),
      path: parts.slice(0, index + 1).join("/"),
    }));
  }, [activeFolderPath, language]);
  useEffect(() => {
    if (activeFolderPath && !hasSearchQuery && !findTreeNodeByFolderPath(resourceTree, activeFolderPath)) {
      setActiveFolderPath("");
    }
  }, [activeFolderPath, hasSearchQuery, resourceTree]);
  const firstRowMarkedRef = useRef(false);
  useEffect(() => {
    if (!firstRowMarkedRef.current && displayedResourceTree.length > 0) {
      firstRowMarkedRef.current = true;
      performance.mark("trainer:resources-first-row");
    }
  }, [displayedResourceTree.length]);

  const selectedResourceAncestorIds = useMemo(
    () =>
      selectedResourceId
        ? findResourceAncestorCollectionIds(resourceTree, selectedResourceId) ?? []
        : [],
    [resourceTree, selectedResourceId],
  );
  const firstVisibleResourceAncestorIds = useMemo(
    () => firstResourceAncestorCollectionIds(visibleResourceTree) ?? [],
    [visibleResourceTree],
  );
  const renderedExpandedCollectionIds = useMemo(() => {
    if (!hasSearchQuery) {
      return expandedCollectionIds;
    }
    return new Set(
      collectionIds(visibleResourceTree).filter((id) => !searchCollapsedCollectionIds.has(id)),
    );
  }, [expandedCollectionIds, hasSearchQuery, searchCollapsedCollectionIds, visibleResourceTree]);
  const renderedTreeItemIds = useMemo(
    () => visibleTreeItemIds(displayedResourceTree, renderedExpandedCollectionIds),
    [displayedResourceTree, renderedExpandedCollectionIds],
  );
  const renderedResourceRowIds = useMemo(
    () => renderedTreeItemIds.filter((id) => id.startsWith("resource:")),
    [renderedTreeItemIds],
  );
  const resolvedActiveTreeItemId =
    activeTreeItemId && renderedResourceRowIds.includes(activeTreeItemId)
      ? activeTreeItemId
      : renderedResourceRowIds[0] ?? null;

  useEffect(() => {
    const sequence = ++searchRequestSequenceRef.current;
    if (!hasSearchQuery || !onSearchResources) {
      setSearchRequestState({ phase: "idle" });
      return;
    }
    if (!onSearchResources) {
      return;
    }

    setSearchRequestState({ phase: "debouncing" });
    const requestId = `resource-search-${Date.now().toString(36)}-${sequence}`;
    const timer = window.setTimeout(() => {
      if (sequence !== searchRequestSequenceRef.current) {
        return;
      }
      setSearchRequestState({ phase: "loading", requestId });
      try {
        void Promise.resolve(
          onSearchResources({ query: trimmedQuery, requestId, projectOnly: searchProjectOnly }),
        ).catch(() => {
          if (sequence !== searchRequestSequenceRef.current) {
            return;
          }
          setSearchRequestState({ phase: "failed", requestId });
        });
      } catch {
        setSearchRequestState({ phase: "failed", requestId });
      }
    }, 200);

    return () => window.clearTimeout(timer);
  }, [hasSearchQuery, onSearchResources, searchProjectOnly, searchRefreshRevision, trimmedQuery]);

  useEffect(() => {
    setSearchCollapsedCollectionIds(new Set());
  }, [normalizedQuery]);

  useEffect(() => {
    if (selectedResourceId && !resources.some((resource) => resource.id === selectedResourceId)) {
      setResourceDetail(null);
    }
  }, [onRestoreContextChange, resources, selectedResourceId]);

  useEffect(() => {
    if (restoreContext?.surface !== "detail" || !restoreContext.resourceId) {
      return;
    }
    if (resources.some((resource) => resource.id === restoreContext.resourceId)) {
      setSelectedResourceId(restoreContext.resourceId);
    }
  }, [resources, restoreContext]);

  useEffect(() => {
    if (restoreContext?.surface !== "sandbox") {
      return;
    }
    const path = restoreContext.previewPath ?? restoreContext.sandboxPath;
    const resource = resources.find((item) => item.sandboxPath === path);
    setSelectedResourceId(resource?.id ?? null);
  }, [resources, restoreContext]);

  useEffect(() => {
    if (!deleteConfirmationResourceIds) {
      return;
    }
    const availableIds = new Set(resources.map((resource) => resource.id));
    const remainingResourceIds = deleteConfirmationResourceIds.filter((resourceId) =>
      availableIds.has(resourceId),
    );
    if (remainingResourceIds.length === 0) {
      setDeleteConfirmationResourceIds(null);
    } else if (remainingResourceIds.length !== deleteConfirmationResourceIds.length) {
      setDeleteConfirmationResourceIds(remainingResourceIds);
    }
  }, [deleteConfirmationResourceIds, resources]);

  useEffect(() => {
    if (!deleteConfirmationResourceIds) {
      return;
    }
    const focusFrame = window.requestAnimationFrame(() => deleteConfirmationFocusRef.current?.focus());
    return () => window.cancelAnimationFrame(focusFrame);
  }, [deleteConfirmationResourceIds]);

  useEffect(() => {
    if (didRevealFirstResourcePath.current || visibleResourceTree.length === 0) {
      return;
    }
    setExpandedCollectionIds((current) => {
      const next = new Set(current);
      firstVisibleResourceAncestorIds.forEach((id) => next.add(id));
      return next;
    });
    didRevealFirstResourcePath.current = true;
  }, [firstVisibleResourceAncestorIds, visibleResourceTree.length]);

  useEffect(() => {
    if (!isDeletePending || !trashSnapshotAvailable) {
      return;
    }
    const activeResourceIds = new Set(resources.map((resource) => resource.id));
    const deletionConfirmed = pendingDeletedResourceIds.every(
      (resourceId) => !activeResourceIds.has(resourceId) && trashedResourceIds.has(resourceId),
    );
    if (!deletionConfirmed) {
      return;
    }
    setSelectedResourceId((current) =>
      current && pendingDeletedResourceIds.includes(current) ? null : current,
    );
    setPendingDeletedResourceIds([]);
    setMutationResult({
      kind: "delete",
      resourceIds: pendingDeletedResourceIds,
      status: "succeeded",
    });
    setTrashOpen(true);
  }, [
    isDeletePending,
    pendingDeletedResourceIds,
    resources,
    trashedResourceIds,
    trashSnapshotAvailable,
  ]);

  useEffect(() => {
    if (!isRestorePending || !trashSnapshotAvailable) {
      return;
    }
    const activeResourceIds = new Set(resources.map((resource) => resource.id));
    const restorationConfirmed = pendingRestoredResourceIds.every(
      (resourceId) => activeResourceIds.has(resourceId) && !trashedResourceIds.has(resourceId),
    );
    if (!restorationConfirmed) {
      return;
    }
    setPendingRestoredResourceIds([]);
    setMutationResult({
      kind: "restore",
      resourceIds: pendingRestoredResourceIds,
      status: "succeeded",
    });
  }, [
    isRestorePending,
    pendingRestoredResourceIds,
    resources,
    trashedResourceIds,
    trashSnapshotAvailable,
  ]);

  useEffect(() => {
    if (!selectedResourceId || selectedResourceAncestorIds.length === 0) {
      return;
    }
    setExpandedCollectionIds((current) => {
      const next = new Set(current);
      selectedResourceAncestorIds.forEach((id) => next.add(id));
      return next.size === current.size ? current : next;
    });
  }, [selectedResourceAncestorIds, selectedResourceId]);

  useEffect(() => {
    if (!pendingTreeFocusId) {
      return;
    }
    const treeItems = Array.from(
      treeRef.current?.querySelectorAll<HTMLElement>('[data-resource-tree-item-id]') ?? [],
    );
    const pendingTreeItem = treeItems.find(
      (item) => item.dataset.resourceTreeItemId === pendingTreeFocusId,
    );
    if (pendingTreeItem) {
      pendingTreeItem.focus();
    }
    if (pendingTreeItem || !renderedTreeItemIds.includes(pendingTreeFocusId)) {
      setPendingTreeFocusId(null);
    }
  }, [pendingTreeFocusId, renderedTreeItemIds]);

  /** One click opens the resource in the reader; the reader replaces the list. */
  const reportMutationFailure = (kind: ResourceMutationKind, resourceIds: string[]) => {
    if (kind === "delete") {
      setPendingDeletedResourceIds([]);
    } else {
      setPendingRestoredResourceIds([]);
    }
    setMutationResult({ kind, resourceIds, status: "failed" });
  };

  /** Per-resource delete: opens the existing confirm dialog for this one resource. */
  const requestResourceDelete = (resourceId: string) => {
    if (!canWriteResources || deleteActionDisabled || !onDeleteResources) {
      return;
    }
    setDeleteConfirmationResourceIds([resourceId]);
  };

  const confirmDeleteSelectedResources = () => {
    const resourceIds = deleteConfirmationResourceIds ?? [];
    if (resourceIds.length === 0 || !canWriteResources || deleteActionDisabled || !onDeleteResources) {
      setDeleteConfirmationResourceIds(null);
      return;
    }
    setDeleteConfirmationResourceIds(null);
    setPendingDeletedResourceIds(resourceIds);
    setMutationResult(null);
    try {
      const deleteRequest = onDeleteResources(resourceIds);
      if (hasSearchQuery && !isBrowserPreview) {
        void Promise.resolve(deleteRequest).then(() => {
          setSearchRefreshRevision((current) => current + 1);
        });
      }
      void Promise.resolve(deleteRequest).catch(() => reportMutationFailure("delete", resourceIds));
    } catch {
      reportMutationFailure("delete", resourceIds);
    }
  };

  const cancelDeleteSelectedResources = () => {
    setDeleteConfirmationResourceIds(null);
  };

  const restoreDeletedResource = (resourceId: string) => {
    if (!canWriteResources || isBrowserPreview || !onRestoreResources || isDeletePending || isRestorePending) {
      return;
    }
    const resourceIds = [resourceId];
    setPendingRestoredResourceIds(resourceIds);
    setMutationResult(null);
    try {
      const restoreRequest = onRestoreResources(resourceIds);
      if (hasSearchQuery && !isBrowserPreview) {
        void Promise.resolve(restoreRequest).then(() => {
          setSearchRefreshRevision((current) => current + 1);
        });
      }
      void Promise.resolve(restoreRequest).catch(() => reportMutationFailure("restore", resourceIds));
    } catch {
      reportMutationFailure("restore", resourceIds);
    }
  };

  const openResourceInVsCode = (
    resource: ResourceRecord,
    options?: { line?: number; openSource?: boolean },
  ) => {
    onOpenResource?.(resource.id, options);
  };

  const openResourceRowMenu = (
    resource: ResourceRecord,
    event: React.MouseEvent<HTMLElement>,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect?.();
    const x = Math.min(
      Math.max(8, event.clientX || rect?.left || 8),
      Math.max(8, window.innerWidth - 240),
    );
    const y = Math.min(
      Math.max(8, event.clientY || rect?.bottom || 8),
      Math.max(8, window.innerHeight - 280),
    );
    setFolderRowMenu(null);
    setRowMoveMenuOpen(false);
    setRowMenu({ resource, x, y });
  };
  const closeResourceRowMenu = () => {
    setRowMenu(null);
    setRowMoveMenuOpen(false);
  };
  const openFolderRowMenu = (
    folderPath: string,
    label: string,
    event: React.MouseEvent<HTMLElement>,
  ) => {
    const rect = event.currentTarget.getBoundingClientRect?.();
    const x = Math.min(
      Math.max(8, event.clientX || rect?.left || 8),
      Math.max(8, window.innerWidth - 240),
    );
    const y = Math.min(
      Math.max(8, event.clientY || rect?.bottom || 8),
      Math.max(8, window.innerHeight - 240),
    );
    setRowMenu(null);
    setRowMoveMenuOpen(false);
    setFolderRowMenu({ folderPath, label, x, y });
  };
  const closeFolderRowMenu = () => setFolderRowMenu(null);
  useEffect(() => {
    if (!rowMenu && !folderRowMenu) {
      return;
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest(".resources-row-menu")) {
        return;
      }
      closeResourceRowMenu();
      closeFolderRowMenu();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        closeResourceRowMenu();
        closeFolderRowMenu();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [folderRowMenu, rowMenu]);

  const handleResourceDragStart = (
    resource: ResourceRecord,
    event: React.DragEvent<HTMLElement>,
  ) => {
    if (!canWriteResources || !onOrganizeResource) {
      return;
    }
    setDraggedResourceId(resource.id);
    event.dataTransfer.effectAllowed = "move";
    try {
      event.dataTransfer.setData("text/x-trainer-resource-id", resource.id);
      event.dataTransfer.setData("text/plain", resource.id);
    } catch {
      // Some webviews restrict custom MIME writes; local state still tracks draggedResourceId.
    }
  };
  const handleResourceDragEnd = () => {
    setDraggedResourceId(null);
    setDropTargetFolderPath(null);
  };
  const handleFolderDragOver = (folderPath: string, event: React.DragEvent<HTMLElement>) => {
    if (!canWriteResources || !onOrganizeResource || !draggedResourceId) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (dropTargetFolderPath !== folderPath) {
      setDropTargetFolderPath(folderPath);
    }
  };
  const handleFolderDragLeave = (folderPath: string) => {
    setDropTargetFolderPath((current) => (current === folderPath ? null : current));
  };
  const handleFolderDrop = (targetFolderPath: string, event: React.DragEvent<HTMLElement>) => {
    if (!canWriteResources || !onOrganizeResource) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const droppedId =
      draggedResourceId ||
      event.dataTransfer.getData("text/x-trainer-resource-id") ||
      event.dataTransfer.getData("text/plain");
    setDraggedResourceId(null);
    setDropTargetFolderPath(null);
    if (!droppedId) {
      return;
    }
    runOrganizeAction({ action: "set_group", group: targetFolderPath }, droppedId);
  };

  const focusFirstImportMenuItem = () => {
    window.requestAnimationFrame(() => {
      importMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    });
  };

  const openImportMenu = (focusFirstItem = false) => {
    if (!canWriteResources) {
      return;
    }
    setIsImportMenuOpen(true);
    if (focusFirstItem) {
      focusFirstImportMenuItem();
    }
  };

  const toggleImportMenu = () => {
    if (!canWriteResources) {
      return;
    }
    setIsImportMenuOpen((open) => !open);
  };

  const closeImportMenu = (returnFocus = false) => {
    setIsImportMenuOpen(false);
    if (returnFocus) {
      window.requestAnimationFrame(() => importMenuTriggerRef.current?.focus());
    }
  };

  const handleImportMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") {
      return;
    }
    event.preventDefault();
    closeImportMenu(true);
  };

  const runImportAction = (action: (() => void) | undefined) => {
    closeImportMenu();
    if (!canWriteResources) {
      return;
    }
    if (activeFolderPath && onImportToFolder && action) {
      if (action === onImportFiles) {
        onImportToFolder("files", activeFolderPath);
        return;
      }
      if (action === onImportFolder) {
        onImportToFolder("folder", activeFolderPath);
        return;
      }
      if (action === onImportWorkspace) {
        onImportToFolder("workspace", activeFolderPath);
        return;
      }
    }
    action?.();
  };

  const openUrlImportForm = () => {
    if (!canWriteResources) {
      return;
    }
    setUrlImportState(undefined);
    setUrlImportOpen(true);
  };

  /**
   * The menu's URL action: with a capture lane it opens the paste-and-file form
   * (fetch → clean → Markdown snapshot → index); without one (a fixture
   * preview) it keeps the legacy host prompt. Shadowing the prop keeps the
   * menu's single URL entry point intact for keyboard/name guards.
   */
  const onImportUrl = onCaptureResource ? openUrlImportForm : onImportUrlAction;

  const closeUrlImportForm = () => {
    setUrlImportOpen(false);
    setUrlImportState(undefined);
    setUrlImportValue("");
    setUrlImportFocusId("");
  };

  const submitUrlImport = () => {
    if (!onCaptureResource || urlImportState?.phase === "busy") {
      return;
    }
    const url = urlImportValue.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      setUrlImportState({ phase: "failed", message: localize(language, "addUrlInvalid") });
      return;
    }
    setUrlImportState({
      phase: "busy",
      message: localize(language, "addUrlBusy"),
    });
    void Promise.resolve()
      .then(() =>
        onCaptureResource({
          url,
          focusId: urlImportFocusId || undefined,
          download: false,
        }),
      )
      .then((outcome) => {
        if (outcome.ok) {
          if (outcome.resourceId && activeFolderPath && onOrganizeResource) {
            void Promise.resolve(
              onOrganizeResource(outcome.resourceId, {
                action: "set_group",
                group: activeFolderPath,
              }),
            ).catch(() => undefined);
          }
          const captured = outcome.deduped
            ? localizeValue(language, "addUrlDeduped", outcome.message)
            : localizeValue(language, "addUrlSucceeded", outcome.message);
          setUrlImportState({
            phase: "ok",
            message: captured,
            resourceId: outcome.resourceId,
          });
          setUrlImportValue("");
          setUrlImportFocusId("");
          return;
        }
        setUrlImportState({
          phase: "failed",
          message: outcome.unconfirmed
            ? localize(language, "addUrlUnconfirmed")
            : localizeValue(language, "addUrlFailed", outcome.message),
        });
      })
      .catch((error: unknown) => {
        setUrlImportState({
          phase: "failed",
          message: localizeValue(
            language,
            "addUrlFailed",
            thrownReasonText(error),
          ),
        });
      });
  };

  // ------------------------------------------------------ real library folders
  // Finder logic: `/library/groups` folders merge seamlessly into the single
  // resource tree above, quiet-loading on mount so empty folders and nested
  // subfolders behave natively without a separate folder drawer or blocking error.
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

  const runOrganizeAction = (
    action: ResourceOrganizeInput,
    resourceId = selectedResourceId,
  ) => {
    if (!onOrganizeResource || !resourceId) {
      return;
    }
    setOrganizeState({ phase: "busy", message: localize(language, "organizeTitle") });
    void Promise.resolve()
      .then(() => onOrganizeResource(resourceId, action))
      .then((outcome) => {
        setOrganizeState({
          phase: outcome.ok ? "ok" : "failed",
          message: outcome.ok
            ? outcome.message || localize(language, "organizeSucceeded")
            : outcome.unconfirmed
              ? localize(language, "organizeUnconfirmed")
              : localizeValue(language, "organizeFailed", outcome.message),
        });
      })
      .catch((error: unknown) => {
        setOrganizeState({
          phase: "failed",
          message: localizeValue(
            language,
            "organizeFailed",
            thrownReasonText(error),
          ),
        });
      });
  };

  const migrationBusy = migrationState?.phase === "running";
  const migrationSummaryText = (summary?: LibraryMigrationSummary) =>
    localizeTemplate(language, "migrateLibrarySummary", {
      resources: String(summary?.resources ?? 0),
      originals: String(summary?.originals_to_delete ?? 0),
      records: String(summary?.records_to_mark ?? 0),
      // Originals without a canonical Markdown behind them are kept: the
      // preview says so instead of promising a deletion it will not do.
      kept: String(summary?.originals_kept ?? 0),
    });
  const previewLibraryMigration = () => {
    if (!onMigrateLibrary || migrationBusy) {
      return;
    }
    setMigrationState({ phase: "running" });
    void Promise.resolve()
      .then(() => onMigrateLibrary({ dryRun: true, confirm: false }))
      .then((answer) => {
        if (answer.unconfirmed) {
          setMigrationState({
            phase: "failed",
            message: localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        if (!answer.ok) {
          setMigrationState({
            phase: "failed",
            message: answer.message || localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        setMigrationState({ phase: "preview", summary: answer.summary });
      })
      .catch(() => {
        setMigrationState({
          phase: "failed",
          message: localize(language, "migrateLibraryUnconfirmed"),
        });
      });
  };
  const confirmLibraryMigration = () => {
    if (!onMigrateLibrary || migrationBusy) {
      return;
    }
    setMigrationState({ phase: "running", summary: migrationState?.summary });
    void Promise.resolve()
      .then(() => onMigrateLibrary({ dryRun: false, confirm: true }))
      .then((answer) => {
        if (answer.unconfirmed) {
          setMigrationState({
            phase: "failed",
            message: localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        if (!answer.ok) {
          setMigrationState({
            phase: "failed",
            message: answer.message || localize(language, "migrateLibraryUnconfirmed"),
          });
          return;
        }
        const summary = answer.summary;
        const failures = summary?.failures?.length ?? 0;
        setMigrationState({
          phase: "done",
          summary,
          message: failures > 0
            ? localizeTemplate(language, "migrateLibraryFailed", { n: String(failures) })
            : localizeTemplate(language, "migrateLibraryDone", {
                originals: String(summary?.originals_to_delete ?? 0),
                records: String(summary?.records_to_mark ?? 0),
              }),
        });
      })
      .catch(() => {
        setMigrationState({
          phase: "failed",
          message: localize(language, "migrateLibraryUnconfirmed"),
        });
      });
  };
  const cancelLibraryMigration = () => {
    setMigrationState(undefined);
  };

  const exportSelectedResource = (
    resourceId: string,
    title?: string,
    format: "markdown" | "pdf" = "markdown",
  ) => {
    if (!onExportResource || exportState?.phase === "busy") {
      return;
    }
    setExportState({ phase: "busy", message: localize(language, "exportBusy") });
    void Promise.resolve()
      .then(() => onExportResource(resourceId, format))
      .then((outcome) => {
        setExportState({
          phase: outcome.ok ? "ok" : "failed",
          message: outcome.ok
            ? outcome.requested
              ? outcome.message ||
                localizeValue(
                  language,
                  "exportRequested",
                  title ?? selectedResource?.title ?? resourceId,
                )
              : localizeValue(language, "exportSucceeded", outcome.message)
            : localizeValue(language, "exportFailed", outcome.message),
        });
      })
      .catch((error: unknown) => {
        setExportState({
          phase: "failed",
          message: localizeValue(
            language,
            "exportFailed",
            thrownReasonText(error),
          ),
        });
      });
  };

  const refreshResources = () => {
    if (!canWriteResources || !onRefreshResources || indexRefreshInFlightRef.current) {
      return;
    }
    indexRefreshInFlightRef.current = true;
    setIsIndexRefreshing(true);
    void Promise.resolve()
      .then(() => onRefreshResources())
      .catch(() => undefined)
      .finally(() => {
        indexRefreshInFlightRef.current = false;
        setIsIndexRefreshing(false);
      });
  };

  useEffect(() => {
    // Organize inputs follow the selected resource (title + tags are its
    // current values); the group field starts empty because the current
    // collection is shown as a path, not as an editable name.
    setOrganizeRenameValue(selectedResource?.title ?? "");
    setOrganizeTagsValue((selectedResource?.tags ?? []).join(", "));
    setOrganizeGroupValue("");
    setOrganizeState(undefined);
    setExportState(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- identity change is the trigger
  }, [selectedResource?.id, selectedResource?.title]);

  const toggleCollection = (id: string) => {
    if (hasSearchQuery) {
      setSearchCollapsedCollectionIds((current) => {
        const next = new Set(current);
        if (next.has(id)) {
          next.delete(id);
        } else {
          next.add(id);
        }
        return next;
      });
      return;
    }

    setExpandedCollectionIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const moveTreeFocus = (id: string) => {
    setActiveTreeItemId(id);
    setPendingTreeFocusId(id);
  };

  const handleTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && selectedResourceId) {
      event.preventDefault();
      setResourceDetail(null);
      return;
    }

    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      return;
    }

    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[data-resource-tree-item-id]'),
    );
    if (items.length === 0) {
      return;
    }
    event.preventDefault();
    if (event.key === "Home") {
      items[0]?.focus();
      return;
    }
    if (event.key === "End") {
      items[items.length - 1]?.focus();
      return;
    }
    const currentItem = (event.target as HTMLElement).closest<HTMLElement>(
      '[data-resource-tree-item-id]',
    );
    const currentIndex = currentItem ? items.indexOf(currentItem) : -1;
    if (currentIndex < 0 || items.length < 2) {
      return;
    }
    const delta = event.key === "ArrowDown" ? 1 : -1;
    const nextIndex = Math.min(Math.max(currentIndex + delta, 0), items.length - 1);
    items[nextIndex]?.focus();
  };

  const sandboxRoot = sandboxState?.sandboxRootPath ?? sandboxState?.rootPath;
  const selectedResourceSource = selectedResource ? sourceChain(selectedResource) : [];
  const selectedResourceSourceLabel = Array.from(
    new Set(selectedResourceSource.map(compactSourceLabel).filter(Boolean)),
  ).join(" / ");
  const selectedResourceOpenTarget = selectedResource
    ? resolveResourceOpenTarget(selectedResource)
    : { kind: "unavailable" as const, reason: "missing_source" as const };
  const selectedResourceIndexNotice = selectedResource
    ? resourceIndexNotice(selectedResource, language)
    : undefined;
  const selectedResourceTrust = selectedResource ? resourceTrust(selectedResource, language) : undefined;
  const selectedResourceFreshness = selectedResource?.freshness;
  // Facts trim: one Source line plus ONE merged status line (index · trust ·
  // freshness · preview). Unindexed resources surface the index notice (or
  // "not indexed") and the reader keeps the existing refresh action.
  const selectedResourceStatusSegments = selectedResource
    ? [
        selectedResourceIndexNotice
          ? selectedResourceIndexNotice.label
          : selectedResource.indexState === "indexed"
            ? localize(language, "indexed")
            : localize(language, "notIndexed"),
        selectedResourceTrust,
        selectedResourceFreshness && selectedResourceFreshness !== "unknown"
          ? describeFreshness(selectedResourceFreshness, language)
          : undefined,
      ].filter((value): value is string => Boolean(value))
    : [];
  const selectedResourceReuseSummary = selectedResource ? resourceReuseSummary(language) : undefined;
  const hasSelectedResourceFacts = Boolean(
    selectedResourceSource.length || selectedResourceStatusSegments.length || selectedResourceTrainingReadiness,
  );
  const selectedResourceWhy =
    selectedResourceIndexNotice
      ? selectedResourceIndexNotice.label
      : (selectedResourceSourceLabel || undefined);
  const leftoverStoredNote = leftoverNote?.trim() || "";
  const omitLeftoverLibrary = Boolean(leftoverStoredNote) && resources.length === 0
    && resourceWriteAccess?.allowed !== true;
  const orientationTone = orientation ? coachOrientationTone(orientation.state) : undefined;
  const orientationState = orientation
    ? orientationStateLabel(orientation.state, language)
    : undefined;
  const orientationCanAct = Boolean(
    orientation &&
      onOrientationAction &&
      orientation.primaryActionLabel &&
      orientation.primaryAction !== "wait" &&
      orientation.primaryAction !== "wait_index" &&
      orientation.primaryAction !== "select_resource",
  );
  // The orientation card owns the import CTA only when the library is
  // read-only; a writable library keeps the toolbar add icon so there is
  // exactly one primary action.
  const orientationOwnsImportCta = Boolean(orientationState) && !canWriteResources;

  useEffect(() => {
    const activeSurface =
      restoreContext?.surface === "sandbox"
        ? "sandbox"
        : selectedResource
          ? "detail"
          : "library";
    onDebugVisibleFacts?.({
      surface: "resources",
      activeView: "resources",
      activeSurface,
      visibleTitle: orientation?.objectLabel ?? selectedResource?.title ?? localize(language, "title"),
      visibleSummary: orientation?.why ?? selectedResource?.summary,
      resourceDetailVisible: false,
      resourceDetailId: undefined,
      resourceDetailTitle: undefined,
      selectedResourceId: selectedResource?.id,
      selectedSandboxPath: restoreContext?.sandboxPath ?? sandboxRoot,
      previewPath: restoreContext?.previewPath,
      singleWorkbenchSurface: true,
      compactMode: true,
      modebarHiddenInCompact: true,
      detailPaneVisible: false,
      // Sandbox restore is a logical scope; no sandbox content pane exists.
      sandboxPaneVisible: false,
      previewPaneVisible: false,
    });
  }, [language, onDebugVisibleFacts, orientation, restoreContext, sandboxRoot, selectedResource]);

  const isZhLocale = language === "zh-CN";
  const provenanceCopy = isZhLocale ? PROVENANCE_FILTER_LABELS.zh : PROVENANCE_FILTER_LABELS.en;
  const shelfOpen =
    !isStreamFirst ||
    shelfExpanded ||
    hasSearchQuery ||
    Boolean(folderPrompt) ||
    Boolean(folderDeletePath) ||
    resources.length === 0;

  return (
    <section
      className={`workbench-pane resources-pane resources-pane--library resources-knowledge resources-knowledge--workspace-tree${isStreamFirst ? ` resources-pane--stream-first ${shelfOpen ? "is-shelf-open" : "is-shelf-collapsed"}` : ""}`}
      data-resource-library-container="true"
      aria-label={localize(language, "title")}
      data-resources-leftover-not-live={leftoverStoredNote ? "true" : undefined}
    >
      <div className="workbench-pane__heading resources-knowledge__heading sr-only">
        <h2>{localize(language, "title")}</h2>
      </div>
      {/* The orientation card owns the only import CTA on an empty library, so
          the search/expand toolbar would be dead chrome until content exists. */}
      <Library hidden={false} toolbar={omitLeftoverLibrary ? null : (
      <div className="resources-source-shelf">
      <div className="resources-knowledge__toolbar">
        <div className="resources-knowledge__search">
          <input
            type="search"
            className="resources-knowledge__search-input"
            data-resource-search-input="true"
            value={effectiveSearchQuery}
            onChange={(event) => handleSearchQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && effectiveSearchQuery) {
                event.preventDefault();
                handleClearSearch();
              }
            }}
            placeholder={compactResourceSearchPlaceholder[language]}
            aria-label={localize(language, "searchPlaceholder")}
          />
          {hasSearchQuery ? (
            <button
              type="button"
              className="template-back resources-knowledge__search-clear"
              data-clear-resource-search
              onClick={handleClearSearch}
              title={localize(language, "searchPlaceholder")}
            >
              <span className="sr-only">{trimmedQuery}</span>
              <span aria-hidden="true">×</span>
            </button>
          ) : null}
        </div>
        <div className="resources-knowledge__actions" aria-label={localize(language, "title")}>
          <button
            type="button"
            className={`button button--ghost button--compact resources-shelf-scope${searchProjectOnly ? " is-active" : ""}`}
            data-resource-search-scope={searchProjectOnly ? "project" : "all"}
            aria-pressed={searchProjectOnly}
            title={(RESOURCE_SEARCH_SCOPE_LABELS[language] ?? RESOURCE_SEARCH_SCOPE_LABELS["en-US"]).title}
            onClick={() => setSearchProjectOnly((current) => !current)}
          >
            <span>
              {searchProjectOnly
                ? (RESOURCE_SEARCH_SCOPE_LABELS[language] ?? RESOURCE_SEARCH_SCOPE_LABELS["en-US"]).project
                : (RESOURCE_SEARCH_SCOPE_LABELS[language] ?? RESOURCE_SEARCH_SCOPE_LABELS["en-US"]).all}
            </span>
          </button>
          {isStreamFirst && resources.length > 0 ? (
            <button
              type="button"
              className={`button button--ghost button--compact resources-shelf-toggle${shelfOpen ? " is-open" : ""}`}
              data-resources-shelf-toggle="true"
              aria-expanded={shelfOpen}
              onClick={() => setShelfExpanded((open) => !open)}
            >
              <span>{isZhLocale ? `目录 (${resources.length})` : `Files (${resources.length})`}</span>
              <span aria-hidden="true">{shelfOpen ? "▴" : "▾"}</span>
            </button>
          ) : null}
          {/* One primary action per viewport: when the empty-state orientation
              card already carries the import CTA, the toolbar repeats it. */}
          {orientationOwnsImportCta ? null : (
          <div className="resources-knowledge__import-menu-wrap">
            <button
              ref={importMenuTriggerRef}
              className={`button ${orientationCanAct ? "button--ghost" : "button--accent"} button--compact resources-knowledge__add-resource resources-knowledge__add-resource--icon${canWriteResources && isImportMenuOpen ? " is-open" : ""}`}
              type="button"
              aria-haspopup="menu"
              aria-expanded={canWriteResources && isImportMenuOpen}
              aria-controls={canWriteResources && isImportMenuOpen ? importMenuId : undefined}
              disabled={!canWriteResources}
              aria-label={localize(language, "addResource")}
              title={resourceWriteBlockedReason ?? localize(language, "addResource")}
              onClick={toggleImportMenu}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  openImportMenu(true);
                } else if (event.key === "Escape" && isImportMenuOpen) {
                  event.preventDefault();
                  closeImportMenu();
                }
              }}
            >
              <PlusIcon size={14} aria-hidden="true" />
            </button>
          </div>
          )}
          {!orientationOwnsImportCta && canWriteResources && onCreateLibraryFolder ? (
            <button
              className="button button--ghost button--compact resources-knowledge__new-folder"
              type="button"
              aria-label={localize(language, "foldersNew")}
              title={localize(language, "foldersNew")}
              onClick={() => {
                if (isStreamFirst) {
                  setShelfExpanded(true);
                }
                openFolderCreatePrompt(activeFolderPath);
              }}
            >
              <FolderIcon size={14} aria-hidden="true" />
            </button>
          ) : null}
          {onExpandToEditor && expandToEditorLabel ? (
            <WorkbenchSurfaceButton
              mode="expand"
              label={expandToEditorLabel}
              onClick={onExpandToEditor}
            />
          ) : null}
        </div>
      </div>
      {isStreamFirst && (resources.length > 0 || provenanceFilter !== "all" || anchoredResources.length > 0) ? (
        <div className="resources-source-shelf__bar" data-resources-shelf-bar="true">
          <div className="resources-provenance-pills" role="tablist" aria-label={isZhLocale ? "资料分类" : "Resource types"}>
            {(["all", "original_source", "research_brief", "coach_note"] as const).map((filterKey) => (
              <button
                key={filterKey}
                type="button"
                role="tab"
                aria-selected={provenanceFilter === filterKey}
                className={`resources-provenance-pill${provenanceFilter === filterKey ? " is-active" : ""}`}
                data-provenance-filter={filterKey}
                onClick={() => {
                  setProvenanceFilter(filterKey);
                  if (filterKey !== "all" && !shelfOpen) {
                    setShelfExpanded(true);
                  }
                }}
              >
                {provenanceCopy[filterKey]}
              </button>
            ))}
          </div>
          {anchoredResources.length > 0 ? (
            <div className="resources-anchored-chips" role="list" aria-label={isZhLocale ? "已锁定资料" : "Anchored sources"}>
              {anchoredResources.map((item) => (
                <span key={item.id} className="resources-anchored-chip" role="listitem">
                  <span className="resources-anchored-chip__label" title={item.title}>
                    {formatLibraryResourceTitle(item)}
                  </span>
                  <button
                    type="button"
                    className="resources-anchored-chip__remove"
                    aria-label={`${isZhLocale ? "移除" : "Remove"} ${item.title}`}
                    onClick={() => updateAnchoredIds(effectiveAnchoredIds.filter((id) => id !== item.id))}
                  >
                    <XMarkIcon size={12} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      </div>
      )}>

      {migrationState ? (
        <section
          className="resources-knowledge__migration"
          aria-label={localize(language, "migrateLibraryTitle")}
          data-library-migration={migrationState.phase}
        >
          <strong>{localize(language, "migrateLibraryTitle")}</strong>
          {migrationState.phase === "running" ? (
            <p className="resources-knowledge__migration-note">{localize(language, "migrateLibraryRunning")}</p>
          ) : (
            <p className="resources-knowledge__migration-summary">
              {migrationSummaryText(migrationState.summary)}
            </p>
          )}
          <p className="resources-knowledge__migration-note">
            {localize(language, "migrateLibraryBackupNote")}
          </p>
          {migrationState.message ? (
            <p className="resources-knowledge__migration-message" role="status">
              {migrationState.message}
            </p>
          ) : null}
          {migrationState.phase === "preview" ? (
            <div className="resources-knowledge__migration-actions">
              <button
                className="button button--accent button--compact"
                type="button"
                onClick={confirmLibraryMigration}
                disabled={migrationBusy}
              >
                {localize(language, "migrateLibraryConfirm")}
              </button>
              <button
                className="button button--ghost button--compact"
                type="button"
                onClick={cancelLibraryMigration}
              >
                {localize(language, "migrateLibraryCancel")}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}

      {researchBriefs?.length ? <ResearchBriefLibrary briefs={researchBriefs} language={language} resources={resources} requestedBrief={researchBriefToOpen} /> : null}

      {leftoverStoredNote ? (
        <p
          className="sr-only"
          data-resources-leftover-note="true"
          role="status"
          aria-live="polite"
        >
          {leftoverStoredNote}
        </p>
      ) : null}

      {orientationState && (orientation?.state === "needs_setup" || orientationTone === "blocker" || (!canWriteResources && resources.length === 0)) ? (
        <SystemState kind={orientation?.state === "needs_setup" ? "empty" : orientationTone === "blocker" ? "recoverable-error" : "read-only"}
          title={orientationState}
          // Binding a learning folder names its own reason; the empty-library text would hide it.
          detail={orientation?.state === "needs_setup" && orientation.primaryAction !== "bind_learning_folder"
            ? localize(language, "emptyBody")
            : orientation?.why}
          // While the workspace is not admitted the binding step is the one action, whatever the
          // write flag says: the toolbar import cannot succeed until the step is done.
          action={orientation && orientationCanAct && (orientation.primaryAction === "bind_learning_folder" || !(orientation.state === "needs_setup" && canWriteResources))
            ? { label: orientation.primaryActionLabel, onClick: () => onOrientationAction?.(orientation.primaryAction) }
            : undefined} />
      ) : null}

      {isImportMenuOpen && canWriteResources ? (
        <div
          ref={importMenuRef}
          id={importMenuId}
          className="resources-knowledge__import-menu menu-list is-compact"
          role="menu"
          aria-label={localize(language, "addResource")}
          onKeyDown={handleImportMenuKeyDown}
        >
          {onImportWorkspace ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => runImportAction(onImportWorkspace)}
            >
              <span className="menu-list__icon" aria-hidden="true">
                <FolderIcon size={14} />
              </span>
              <span className="menu-list__body">
                <strong>{localize(language, "importWorkspace")}</strong>
              </span>
            </button>
          ) : null}
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            onClick={() => runImportAction(onImportFiles)}
          >
            <span className="menu-list__icon" aria-hidden="true">
              <UploadIcon size={14} />
            </span>
            <span className="menu-list__body">
              <strong>{t("addFiles")}</strong>
            </span>
          </button>
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            onClick={() => runImportAction(onImportFolder)}
          >
            <span className="menu-list__icon" aria-hidden="true">
              <FolderIcon size={14} />
            </span>
            <span className="menu-list__body">
              <strong>{t("addFolder")}</strong>
            </span>
          </button>
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            onClick={() => runImportAction(onImportUrl)}
            disabled={isBrowserPreview && !isLiveBrowserPreview}
            aria-label={
              isBrowserPreview && !isLiveBrowserPreview
                ? localize(language, "browserPreviewMutationNotice")
                : localize(language, "captureWebSnapshot")
            }
            title={
              isBrowserPreview && !isLiveBrowserPreview
                ? localize(language, "browserPreviewMutationNotice")
                : localize(language, "captureWebSnapshot")
            }
          >
            <span className="menu-list__icon" aria-hidden="true">
              <LinkIcon size={14} />
            </span>
            <span className="menu-list__body">
              <strong>{localize(language, "captureWebSnapshot")}</strong>
            </span>
          </button>
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            data-capture-entry="true"
            onClick={() => {
              closeImportMenu();
              setCaptureDialogMessage(undefined);
              setCaptureDialogOpen(true);
            }}
          >
            <span className="menu-list__icon" aria-hidden="true">
              <PlusIcon size={14} />
            </span>
            <span className="menu-list__body">
              <strong>{localize(language, "captureToLibrary")}</strong>
            </span>
          </button>
          {(canWriteResources && onCreateLibraryFolder) || onMigrateLibrary ? (
            <div className="resources-import-menu__divider" role="separator" />
          ) : null}
          {canWriteResources && onCreateLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                closeImportMenu();
                openFolderCreatePrompt(activeFolderPath);
              }}
            >
              <span className="menu-list__icon" aria-hidden="true">
                <FolderIcon size={14} />
              </span>
              <span className="menu-list__body">
                <strong>{localize(language, "foldersNew")}</strong>
              </span>
            </button>
          ) : null}
          {onMigrateLibrary ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              data-migrate-entry="true"
              onClick={() => {
                closeImportMenu();
                setMigrationState(undefined);
                previewLibraryMigration();
              }}
            >
              <span className="menu-list__icon" aria-hidden="true">
                <RefreshIcon size={14} />
              </span>
              <span className="menu-list__body">
                <strong>{localize(language, "migrateLibrary")}</strong>
              </span>
            </button>
          ) : null}
        </div>
      ) : null}

      {captureDialogOpen && onCaptureResource && canWriteResources ? (
        <ResourceCaptureDialog
          language={language}
          knowledgeBases={libraryFolders ?? []}
          busy={captureDialogBusy}
          message={captureDialogMessage}
          onClose={() => {
            if (!captureDialogBusy) {
              setCaptureDialogOpen(false);
              setCaptureDialogMessage(undefined);
            }
          }}
          onSubmit={async (request) => {
            setCaptureDialogBusy(true);
            setCaptureDialogMessage(undefined);
            try {
              const outcome = await onCaptureResource({
                url: request.url,
                kind: request.kind,
                title: request.title,
                download: request.download,
                targetDir: request.targetDir || undefined,
              });
              if (outcome.ok) {
                setCaptureDialogOpen(false);
                setCaptureDialogMessage(undefined);
                return;
              }
              setCaptureDialogMessage(outcome.message || undefined);
            } finally {
              setCaptureDialogBusy(false);
            }
          }}
        />
      ) : null}

      {urlImportOpen && onCaptureResource && canWriteResources ? (
        <form
          className="resources-knowledge__url-import"
          role="group"
          aria-label={localize(language, "addUrlTitle")}
          onSubmit={(event) => {
            event.preventDefault();
            submitUrlImport();
          }}
        >
          <label className="resources-knowledge__url-import-field">
            <span>{localize(language, "addUrlTitle")}</span>
            <input
              type="url"
              inputMode="url"
              autoFocus
              value={urlImportValue}
              onChange={(event) => setUrlImportValue(event.target.value)}
              placeholder={localize(language, "addUrlPlaceholder")}
              aria-label={localize(language, "addUrlPlaceholder")}
              disabled={urlImportState?.phase === "busy"}
            />
          </label>
          {captureFocusOptions && captureFocusOptions.length > 0 ? (
            <label className="resources-knowledge__url-import-field">
              <span>{localize(language, "addUrlFocusLabel")}</span>
              <select
                value={urlImportFocusId}
                onChange={(event) => setUrlImportFocusId(event.target.value)}
                aria-label={localize(language, "addUrlFocusLabel")}
                disabled={urlImportState?.phase === "busy"}
              >
                <option value="">{localize(language, "addUrlFocusNone")}</option>
                {captureFocusOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="resources-knowledge__url-import-actions">
            <button
              className="button button--accent button--compact"
              type="submit"
              disabled={urlImportState?.phase === "busy" || !urlImportValue.trim()}
              aria-busy={urlImportState?.phase === "busy"}
            >
              {localize(language, "addUrlSubmit")}
            </button>
            <button
              className="button button--ghost button--compact"
              type="button"
              onClick={closeUrlImportForm}
              disabled={urlImportState?.phase === "busy"}
            >
              {t("cancel")}
            </button>
            {urlImportState?.message ? (
              <span
                className="resources-knowledge__url-import-status"
                data-url-import-phase={urlImportState.phase}
                role="status"
                aria-live="polite"
              >
                {urlImportState.phase === "busy" ? (
                  <span className="trainer-spinner" aria-hidden="true" />
                ) : null}
                {urlImportState.message}
                {/* A requested download with no reported path states that
                    honestly instead of pointing at a guess. */}
                {urlImportState.downloadUnconfirmed ? (
                  <em className="resources-knowledge__url-import-note">
                    {localize(language, "addUrlDownloadPending")}
                  </em>
                ) : null}
              </span>
            ) : null}
            {/* A confirmed download offers the host's existing open/reveal
                actions outside the live region, so the status stays text. */}
            {urlImportState?.savedPath ? (
              <>
                {urlImportState.resourceId && onOpenResource ? (
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() => onOpenResource(urlImportState.resourceId!)}
                  >
                    {localize(language, "addUrlOpenFile")}
                  </button>
                ) : null}
                {onRevealSavedPath ? (
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() => onRevealSavedPath(urlImportState.savedPath!)}
                  >
                    {localize(language, "addUrlRevealFile")}
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </form>
      ) : null}

      {searchStatus ? <SystemState kind={searchStatus.tone === "failed" ? "recoverable-error" : searchStatus.tone === "pending" ? "processing" : "information"} title={searchStatus.label} /> : null}

      {organizationConfirm ? (
        <div
          className="resources-knowledge__organization-confirmation"
          role="group"
          aria-labelledby="resources-organization-confirmation-message"
        >
          {(() => {
            const organizationCopy = resolveResourceOrganizationConfirmCopy(language);
            const message =
              typeof organizationConfirm.operationCount === "number" &&
              organizationConfirm.operationCount > 0
                ? organizationCopy.messageWithCount.replace(
                    "{count}",
                    String(organizationConfirm.operationCount),
                  )
                : organizationCopy.message;
            return (
              <>
                <span id="resources-organization-confirmation-message">{message}</span>
                <div className="resources-knowledge__organization-confirmation-actions">
                  <button
                    className="button button--compact"
                    type="button"
                    aria-label={organizationCopy.cancel}
                    onClick={organizationConfirm.onCancel}
                  >
                    <span>{organizationCopy.cancel}</span>
                  </button>
                  <button
                    className="button button--primary button--compact resources-knowledge__confirm-organization-action"
                    type="button"
                    autoFocus
                    aria-label={organizationCopy.confirm}
                    onClick={organizationConfirm.onConfirm}
                  >
                    <span>{organizationCopy.confirm}</span>
                  </button>
                </div>
              </>
            );
          })()}
        </div>
      ) : null}

      {mutationStatus ? <SystemState kind={mutationStatus.tone === "failed" ? "recoverable-error" : mutationStatus.tone === "pending" ? "processing" : "success"} title={mutationStatus.label}
        action={mutationStatus.tone === "failed" && onRefreshDeletedResources ? { label: localize(language, "refreshTrash"), onClick: onRefreshDeletedResources } : undefined} /> : null}

      {omitLeftoverLibrary ? null : (
      <div className="resources-library-shell" hidden={!shelfOpen}>
      {!hasSearchQuery && activeFolderPath ? (
        <nav className="resources-finder-bar" aria-label={localize(language, "finderRoot")}>
          <div className="resources-finder-bar__crumbs">
            <button
              className="resources-finder-bar__back"
              type="button"
              aria-label={localize(language, "finderBack")}
              title={localize(language, "finderBack")}
              onClick={() => setActiveFolderPath(libraryFolderParentPath(activeFolderPath))}
            >
              ‹
            </button>
            <button
              className={`resources-finder-crumb${dropTargetFolderPath === "" ? " is-drop-target" : ""}`}
              type="button"
              onClick={() => setActiveFolderPath("")}
              onDragOver={(event) => handleFolderDragOver("", event)}
              onDragLeave={() => handleFolderDragLeave("")}
              onDrop={(event) => handleFolderDrop("", event)}
            >
              {localize(language, "finderRoot")}
            </button>
            {activeFolderBreadcrumbs.map((crumb, index) => {
              const isCurrent = index === activeFolderBreadcrumbs.length - 1;
              const isRenamingCurrent =
                isCurrent &&
                folderPrompt?.mode === "rename" &&
                folderPrompt.path === crumb.path;
              return (
                <span key={crumb.path} className="resources-finder-crumb-group">
                  <span className="resources-finder-sep" aria-hidden="true">/</span>
                  {isRenamingCurrent ? (
                    <form
                      className="resources-inline-rename"
                      data-inline-rename="breadcrumb"
                      onSubmit={(event) => {
                        event.preventDefault();
                        submitFolderPrompt();
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setFolderPrompt(undefined);
                          setFolderPromptState(undefined);
                        }
                      }}
                    >
                      <input
                        type="text"
                        className="resources-inline-rename__input"
                        autoFocus
                        value={folderPrompt.value}
                        aria-label={localize(language, "folderNamePlaceholder")}
                        disabled={folderPromptState?.phase === "busy"}
                        onFocus={(event) => selectRenameInputText(event.currentTarget, false)}
                        onChange={(event) =>
                          setFolderPrompt((current) =>
                            current ? { ...current, value: event.target.value } : current,
                          )
                        }
                      />
                      <button
                        type="submit"
                        className="resources-inline-rename__btn resources-inline-rename__btn--confirm"
                        aria-label={localize(language, "folderRenameConfirm")}
                        disabled={folderPromptState?.phase === "busy" || !folderPrompt.value.trim()}
                      >
                        <CheckMarkIcon size={12} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="resources-inline-rename__btn"
                        aria-label={t("cancel")}
                        onClick={() => {
                          setFolderPrompt(undefined);
                          setFolderPromptState(undefined);
                        }}
                        disabled={folderPromptState?.phase === "busy"}
                      >
                        <XMarkIcon size={12} aria-hidden="true" />
                      </button>
                    </form>
                  ) : (
                    <button
                      className={`resources-finder-crumb${isCurrent ? " is-current" : ""}${dropTargetFolderPath === crumb.path ? " is-drop-target" : ""}`}
                      type="button"
                      onClick={() => setActiveFolderPath(crumb.path)}
                      onDoubleClick={
                        isCurrent && canWriteResources && onRenameLibraryFolder
                          ? () => openFolderRenamePrompt(crumb.path)
                          : undefined
                      }
                      onDragOver={(event) => handleFolderDragOver(crumb.path, event)}
                      onDragLeave={() => handleFolderDragLeave(crumb.path)}
                      onDrop={(event) => handleFolderDrop(crumb.path, event)}
                    >
                      {crumb.name}
                    </button>
                  )}
                </span>
              );
            })}
          </div>
          <div className="resources-finder-bar__actions">
            {canWriteResources && onRenameLibraryFolder ? (
              <button
                className="resources-finder-bar__action"
                type="button"
                data-finder-rename-current="true"
                aria-label={`${localize(language, "folderRenameAction")}: ${activeFolderPath}`}
                title={localize(language, "folderRenameAction")}
                onClick={() => openFolderRenamePrompt(activeFolderPath)}
              >
                <EditRenameIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
            {canWriteResources && onCreateLibraryFolder ? (
              <button
                className="resources-finder-bar__add-folder"
                type="button"
                aria-label={localize(language, "folderSubfolderAction")}
                title={localize(language, "folderSubfolderAction")}
                onClick={() => openFolderCreatePrompt(activeFolderPath)}
              >
                <PlusIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
            {canWriteResources && onImportToFolder ? (
              <button
                className="resources-finder-bar__action"
                type="button"
                data-finder-add-files-current="true"
                aria-label={t("addFiles")}
                title={t("addFiles")}
                onClick={() => onImportToFolder("files", activeFolderPath)}
              >
                <UploadIcon size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </nav>
      ) : null}
      {!folderPrompt ||
      (folderPrompt.mode !== "create" &&
        folderPrompt.mode !== "subfolder" &&
        (folderPrompt.mode !== "rename" ||
          folderPrompt.path === activeFolderPath ||
          Boolean(findTreeNodeByFolderPath(displayedResourceTree, folderPrompt.path ?? ""))) &&
        (folderPrompt.mode !== "rename-resource" ||
          visibleResourceIds.has(folderPrompt.resourceId ?? "")))
        ? folderPrompt && folderPromptState?.message
          ? (
            <p
              className="resources-knowledge__folders-status"
              role="status"
              aria-live="polite"
              data-folder-prompt-phase={folderPromptState.phase}
            >
              {folderPromptState.message}
            </p>
          )
          : null
        : (
        <div
          className="resources-knowledge__folder-prompt"
          role="dialog"
          aria-modal="false"
          aria-labelledby="resources-folder-prompt-title"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setFolderPrompt(undefined);
              setFolderPromptState(undefined);
            }
          }}
        >
          <form
            className="resources-knowledge__folder-prompt-body"
            onSubmit={(event) => {
              event.preventDefault();
              submitFolderPrompt();
            }}
          >
            <label className="resources-knowledge__folder-prompt-field">
              <span id="resources-folder-prompt-title">
                {folderPrompt.mode === "rename-resource"
                  ? localize(language, "organizeRenameLabel")
                  : folderPrompt.mode === "rename"
                    ? `${localize(language, "folderPromptRenameTitle")}: ${libraryFolderName(folderPrompt.path ?? "") || folderPrompt.path}`
                    : folderPrompt.mode === "subfolder"
                      ? localizeValue(language, "folderPromptSubfolderTitle", folderPrompt.parentPath)
                      : localize(language, "folderPromptCreateTitle")}
              </span>
              <input
                type="text"
                autoFocus
                value={folderPrompt.value}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) =>
                  setFolderPrompt((current) =>
                    current ? { ...current, value: event.target.value } : current,
                  )
                }
                placeholder={
                  folderPrompt.mode === "rename-resource"
                    ? localize(language, "organizeRenameLabel")
                    : localize(language, "folderNamePlaceholder")
                }
                aria-label={
                  folderPrompt.mode === "rename-resource"
                    ? localize(language, "organizeRenameLabel")
                    : localize(language, "folderNamePlaceholder")
                }
                disabled={folderPromptState?.phase === "busy"}
              />
            </label>
            {folderPromptState?.message ? (
              <p
                className="resources-knowledge__folders-status"
                role="status"
                aria-live="polite"
                data-folder-prompt-phase={folderPromptState.phase}
              >
                {folderPromptState.message}
              </p>
            ) : null}
            <div className="resources-knowledge__folder-prompt-actions">
              <button
                className="button button--compact"
                type="button"
                onClick={() => {
                  setFolderPrompt(undefined);
                  setFolderPromptState(undefined);
                }}
                disabled={folderPromptState?.phase === "busy"}
              >
                <span>{t("cancel")}</span>
              </button>
              <button
                className="button button--primary button--compact"
                type="submit"
                disabled={folderPromptState?.phase === "busy" || !folderPrompt.value.trim()}
                aria-busy={folderPromptState?.phase === "busy"}
              >
                <span>
                  {folderPrompt.mode === "rename-resource"
                    ? localize(language, "organizeRenameAction")
                    : folderPrompt.mode === "rename"
                      ? localize(language, "folderRenameConfirm")
                      : localize(language, "folderCreateConfirm")}
                </span>
              </button>
            </div>
          </form>
        </div>
        )}
      {folderMutationState?.message ? (
        <p
          className="resources-knowledge__folders-status"
          role="status"
          aria-live="polite"
          data-folder-mutation-phase={folderMutationState.phase}
        >
          {folderMutationState.message}
        </p>
      ) : null}
      {folderDeletePath ? (
        <div
          className="resources-knowledge__folder-delete-confirmation"
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="resources-folder-delete-confirmation-message"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              setFolderDeletePath(null);
            }
          }}
        >
          <span id="resources-folder-delete-confirmation-message">
            {localizeValue(language, "folderDeleteConfirmation", folderDeletePath)}
          </span>
          <div className="resources-knowledge__delete-confirmation-actions">
            <button
              className="button button--compact"
              type="button"
              autoFocus
              onClick={() => setFolderDeletePath(null)}
              disabled={folderDeleteBusy}
            >
              <span>{t("cancel")}</span>
            </button>
            <button
              className="button button--compact resources-knowledge__confirm-delete-action"
              type="button"
              onClick={confirmFolderDelete}
              disabled={folderDeleteBusy}
              aria-busy={folderDeleteBusy}
            >
              <TrashIcon size={14} />
              <span>{t("confirm")}</span>
            </button>
          </div>
        </div>
      ) : null}
      <div
        className="resources-knowledge__tree"
        ref={treeRef}
        role="tree"
        data-resource-provenance="original_source"
        aria-label={localize(language, "title")}
        onKeyDown={handleTreeKeyDown}
      >
        {(
          <>
            {displayedResourceTree.map((node) => (
              <ResourceTreeItem
                key={node.id}
                node={node}
                depth={0}
                language={language}
                expandedIds={renderedExpandedCollectionIds}
                selectedResourceId={selectedResourceId}
                activeTreeItemId={resolvedActiveTreeItemId}
                dropTargetFolderPath={dropTargetFolderPath}
                canDragResources={canWriteResources && Boolean(onOrganizeResource)}
                editingFolderPath={folderPrompt?.mode === "rename" ? folderPrompt.path : undefined}
                editingResourceId={folderPrompt?.mode === "rename-resource" ? folderPrompt.resourceId : undefined}
                inlineRenameValue={folderPrompt?.value ?? ""}
                inlineRenameBusy={folderPromptState?.phase === "busy"}
                onInlineRenameChange={(value) =>
                  setFolderPrompt((current) => (current ? { ...current, value } : current))
                }
                onInlineRenameSubmit={submitFolderPrompt}
                onInlineRenameCancel={() => {
                  setFolderPrompt(undefined);
                  setFolderPromptState(undefined);
                }}
                cancelLabel={t("cancel")}
                onToggle={toggleCollection}
                onOpen={openResourceInVsCode}
                onAsk={
                  onAskCoach
                    ? (resource) => {
                        const nextIds = isStreamFirst
                          ? Array.from(new Set([...effectiveAnchoredIds, resource.id]))
                          : [resource.id];
                        if (isStreamFirst) {
                          setShelfExpanded(false);
                        }
                        onAskCoach(nextIds);
                      }
                    : undefined
                }
                onMenu={openResourceRowMenu}
                onRenameResource={
                  canWriteResources && onOrganizeResource ? openResourceRenamePrompt : undefined
                }
                onEnterFolder={(folderPath) => setActiveFolderPath(folderPath)}
                onRenameFolder={
                  canWriteResources && onRenameLibraryFolder ? openFolderRenamePrompt : undefined
                }
                onFolderMenu={openFolderRowMenu}
                onQuickAddToFolder={
                  canWriteResources && onImportToFolder
                    ? (folderPath) => onImportToFolder("files", folderPath)
                    : undefined
                }
                quickAddFilesLabel={t("addFiles")}
                onResourceDragStart={(resource, event) => handleResourceDragStart(resource, event)}
                onResourceDragEnd={handleResourceDragEnd}
                onFolderDragOver={handleFolderDragOver}
                onFolderDragLeave={handleFolderDragLeave}
                onFolderDrop={handleFolderDrop}
                onActiveTreeItemChange={(id) => setActiveTreeItemId(id)}
                onMoveTreeFocus={moveTreeFocus}
              />
            ))}

            {activeFolderNode && displayedResourceTree.length === 0 && !hasSearchQuery ? (
              <div className="resources-empty-state resources-empty-state--compact" data-finder-empty-folder="true">
                <span className="resources-empty-state__icon" aria-hidden="true">
                  <FolderIcon size={16} />
                </span>
                <div className="resources-empty-state__copy">
                  <strong>{localize(language, "finderEmptyFolder")}</strong>
                  {canWriteResources && onImportToFolder && activeFolderPath ? (
                    <button
                      type="button"
                      className="resources-finder-empty-action"
                      onClick={() => onImportToFolder("files", activeFolderPath)}
                    >
                      + {t("addFiles")}
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* The orientation card already covers the zero-resource guidance
                ("needs setup / library is empty" + import action); rendering
                this generic empty block too duplicated the same message. */}
            {resources.length === 0 && libraryFolderEntries.length === 0 && !hasSearchQuery && orientation?.state !== "needs_setup" ? (
              <div className="resources-empty-state" data-resources-empty="true">
                <span className="resources-empty-state__icon" aria-hidden="true">
                  <PageIcon size={18} />
                </span>
                <div className="resources-empty-state__copy">
                  <strong>{localize(language, "emptyTitle")}</strong>
                  <p>{localize(language, "emptyBody")}</p>
                  <p className="resources-empty-state__hint">{localize(language, "emptyOpenHint")}</p>
                </div>
              </div>
            ) : null}

            {shouldShowNoMatches ? (
              <SystemState kind="empty" title={localize(language, "noMatches")} />
            ) : null}
          </>
        )}

      {omitLeftoverLibrary || trashedResources.length === 0 ? null : (
        <ResourcesTrashPanel
          language={language}
          deletedResources={trashedResources}
          snapshotAvailable={trashSnapshotAvailable}
          open={trashOpen}
          onOpenChange={setTrashOpen}
          isRestorePending={isRestorePending}
          isDeletePending={isDeletePending}
          pendingRestoredResourceIds={pendingRestoredResourceIds}
          canWriteResources={canWriteResources}
          writeBlockedReason={resourceWriteBlockedReason}
          isBrowserPreview={isBrowserPreview}
          restoreUnavailableReason={restoreUnavailableReason}
          restoreAvailable={Boolean(onRestoreResources)}
          onRestore={restoreDeletedResource}
        />
      )}
      </div>
      </div>
      )}

      </Library>
      {conversationSlot ? (
        <div className="resources-conversation-stage" data-resources-conversation-stage="true">
          {conversationSlot}
        </div>
      ) : null}

      {/* Delete confirmation lives at the root so it stays reachable while the
          reader is open — the Library container is hidden behind the reader. */}
      {deleteConfirmationResourceIds ? (
        <div
          className="resources-knowledge__delete-confirmation"
          role="alertdialog"
          aria-modal="false"
          aria-labelledby="resources-delete-confirmation-message"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              cancelDeleteSelectedResources();
            }
          }}
        >
          <span id="resources-delete-confirmation-message">
            {deleteConfirmationResourceIds.length === 1
              ? localize(language, "deleteResourceConfirmation")
              : localizeCount(language, "deleteConfirmation", deleteConfirmationResourceIds.length)}
          </span>
          <div className="resources-knowledge__delete-confirmation-actions">
            <button
              ref={deleteConfirmationFocusRef}
              className="button button--compact"
              type="button"
              onClick={cancelDeleteSelectedResources}
            >
              <span>{t("cancel")}</span>
            </button>
            <button
              className="button button--compact resources-knowledge__confirm-delete-action"
              type="button"
              onClick={confirmDeleteSelectedResources}
            >
              <TrashIcon size={14} />
              <span>{t("confirm")}</span>
            </button>
          </div>
        </div>
      ) : null}

      {RESOURCE_READER_ENABLED && selectedResource ? (
        <ResourceReader
          parent={localize(language, "title")}
          title={selectedResource.title}
          source={selectedResourceSourceLabel}
          updatedAt={selectedResource.updatedAt}
          onBack={() => setResourceDetail(null)}
          askCoach={onAskCoach ? { label: templateCopy[language].askCoach, onClick: () => onAskCoach([selectedResource.id]) } : undefined}
          openInEditor={
            selectedResourceOpenTarget.kind === "vscode" && onOpenResource
              ? {
                  label: localize(language, "openInVsCode"),
                  onClick: () => openResourceInVsCode(selectedResource),
                }
              : undefined
          }
          joinLearning={onJoinLearning ? { label: templateCopy[language].joinLearning, onClick: () => onJoinLearning([selectedResource.id]) } : undefined}
          generatePractice={selectedResourceCanStartTraining ? {
            label: selectedResourceTrainingIsAvailable ? localize(language, "openCurrentTraining") : templateCopy[language].generatePractice,
            onClick: selectedResourceTrainingIsAvailable ? () => onOpenTraining?.() : startTrainingFromSelectedResource,
            disabled: selectedResourceTrainingIsAvailable ? !onOpenTraining : !onStartTrainingFromResource,
            busy: selectedResourceTrainingState?.phase === "loading",
          } : undefined}
        >
          <section
            className="resources-knowledge__detail-object"
            aria-label={selectedResource.title}
            data-canonical-markdown={selectedResource.canonicalMarkdownPath ? "true" : "false"}
          >
          {selectedResourceWhy ? (
            <div className="resources-knowledge__sentence">
              <p className="resources-knowledge__why">{selectedResourceWhy}</p>
            </div>
          ) : null}

          {(hasSelectedResourceFacts || selectedResourceTrainingState || selectedResourceCanStartTraining) ? (
            <>
            <dl className="resources-knowledge__facts">
              {selectedResourceSource.length > 0 ? (
                <div className="resources-knowledge__fact resources-knowledge__fact--source">
                  <dt>{localize(language, "source")}</dt>
                  <dd title={selectedResourceSource.join(" / ")}>{selectedResourceSourceLabel}</dd>
                </div>
              ) : null}
              {selectedResourceStatusSegments.length > 0 ? (
                <div className="resources-knowledge__fact resources-knowledge__fact--status">
                  <dt>{localize(language, "status")}</dt>
                  <dd title={selectedResourceStatusSegments.join(" \u00b7 ")}>
                    {selectedResourceStatusSegments.join(" \u00b7 ")}
                    {selectedResourceTrainingReadiness?.tone === "unavailable" &&
                    selectedResourceTrainingReadiness.message ? (
                      <small className="resources-knowledge__fact-note">
                        {selectedResourceTrainingReadiness.message}
                      </small>
                    ) : null}
                  </dd>
                </div>
              ) : null}
            </dl>
          {selectedResource?.kind === "code" ? (
            <details
              className="resources-knowledge__project-structure"
              onToggle={(event) => {
                if (!event.currentTarget.open || !selectedResource) return;
                const state =
                  projectStructureState.resourceId === selectedResource.id
                    ? projectStructureState
                    : undefined;
                if (!state || state.status === "error") {
                  loadProjectStructure(selectedResource.id);
                }
              }}
            >
              <summary><strong>{projectStructureCopy[language].title}</strong></summary>
              {!projectStructureForSelected ? (
                <p className="resources-knowledge__hint">{projectStructureCopy[language].loading}</p>
              ) : projectStructureForSelected.status === "loading" ? (
                <p className="resources-knowledge__hint">{projectStructureCopy[language].loading}</p>
              ) : projectStructureForSelected.status === "error" ? (
                <p className="resources-knowledge__hint">{projectStructureCopy[language].error}</p>
              ) : projectStructureForSelected.data ? (
                <div className="resources-knowledge__project-structure-body">
                  <p className="resources-knowledge__hint">
                    {projectStructureForSelected.data.file_count} files ·{" "}
                    {projectStructureForSelected.data.symbol_count} symbols ·{" "}
                    {projectStructureForSelected.data.module_count} modules
                    {projectStructureForSelected.data.commit_sha
                      ? ` · ${projectStructureForSelected.data.commit_sha.slice(0, 10)}`
                      : ""}
                  </p>
                  {projectStructureForSelected.data.modules.length > 0 ? (
                    <div className="resources-knowledge__project-structure-section">
                      <span className="eyebrow">{projectStructureCopy[language].modules}</span>
                      <ul className="resources-knowledge__project-modules">
                        {projectStructureForSelected.data.modules.slice(0, 5).map((module) => (
                          <li key={module.module}>
                            <code>{module.module}</code>
                            <span>
                              {module.file_count} · {module.symbol_count}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {projectStructureForSelected.data.entry_points.length > 0 ? (
                    <div className="resources-knowledge__project-structure-section">
                      <span className="eyebrow">{projectStructureCopy[language].entryPoints}</span>
                      <p>
                        {projectStructureForSelected.data.entry_points.slice(0, 4).map((entry) => (
                          <code key={entry}>{entry}</code>
                        ))}
                      </p>
                    </div>
                  ) : null}
                  <p className="resources-knowledge__hint">
                    {projectStructureCopy[language].callgraph}:{" "}
                    {projectStructureForSelected.data.callgraph.edge_count}
                    {" · "}
                    {projectStructureForSelected.data.callgraph.unresolved_caller_count}
                  </p>
                  <div className="resources-knowledge__project-structure-section">
                    <span className="eyebrow">{projectStructureCopy[language].providers}</span>
                    <ul className="resources-knowledge__project-providers">
                      {projectStructureForSelected.data.analysis.map((provider) => (
                        <li key={provider.provider}>
                          <code>{provider.provider}</code>
                          <span>
                            {provider.available
                              ? `${provider.confidence || "approximate"} · ${provider.edge_count}`
                              : provider.reason || "unavailable"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {projectStructureForSelected.data.limitations.length > 0 ? (
                    <p className="resources-knowledge__hint">
                      {projectStructureCopy[language].limitations}:{" "}
                      {projectStructureForSelected.data.limitations.join(" · ")}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </details>
          ) : null}

          {selectedResourceReuseSummary ? (
            <p className="resources-knowledge__reuse-summary">{selectedResourceReuseSummary}</p>
          ) : null}

          {selectedResourceTrainingState || selectedResourceCanStartTraining ? (
            <details className="resources-knowledge__training-handoff">
              <summary><strong>{localize(language, "training")}</strong></summary>
              {selectedResourceTrainingState ? <SystemState kind={selectedResourceTrainingState.phase === "loading" ? "processing" : selectedResourceTrainingState.phase === "failed" ? "recoverable-error" : "information"} title={selectedResourceTrainingStatusMessage ?? localize(language, "training")} /> : null}
            </details>
          ) : null}
          </>
          ) : null}
          <>
            {/* The obvious "read this" action stays visible; everything that
                manages the file hides behind one clearly-owned section, so
                the reader shows a single primary row plus collapsed groups. */}
          <details
            className="resources-knowledge__file-actions"
            open={fileActionsOpen || Boolean(exportState?.message)}
            onToggle={(event) => setFileActionsOpen(event.currentTarget.open)}
          >
            <summary>
              <strong>{localize(language, "fileActionsTitle")}</strong>
            </summary>
            <div className="resources-knowledge__detail-actions">
            {selectedResourceTrainingReadiness?.canRefresh ? (
              <button
                className="button button--ghost button--compact"
                type="button"
                onClick={refreshResources}
                disabled={indexActionDisabled}
                aria-busy={isIndexRefreshing}
              >
                <RefreshIcon size={12} />
                <span>{refreshResourcesLabel}</span>
              </button>
            ) : null}
            {onExportResource && canWriteResources ? (
              <>
                <button
                  className="button button--ghost button--compact resources-knowledge__export-action"
                  type="button"
                  onClick={() => exportSelectedResource(selectedResource.id, selectedResource.title, "markdown")}
                  disabled={exportState?.phase === "busy"}
                  aria-busy={exportState?.phase === "busy"}
                  aria-label={`${localize(language, "exportAction")}: ${selectedResource.title}`}
                  title={localize(language, "exportAction")}
                >
                  <span>{localize(language, "exportAction")}</span>
                </button>
                <button
                  className="button button--ghost button--compact resources-knowledge__export-pdf-action"
                  type="button"
                  onClick={() => exportSelectedResource(selectedResource.id, selectedResource.title, "pdf")}
                  disabled={exportState?.phase === "busy"}
                  aria-busy={exportState?.phase === "busy"}
                  aria-label={`${localize(language, "exportPdfAction")}: ${selectedResource.title}`}
                  title={localize(language, "exportPdfAction")}
                >
                  <span>{localize(language, "exportPdfAction")}</span>
                </button>
              </>
            ) : null}
            {onDeleteResources ? (
              <button
                className="button button--ghost button--compact resources-knowledge__delete-action"
                type="button"
                onClick={() => requestResourceDelete(selectedResource.id)}
                disabled={deleteActionDisabled}
                aria-busy={pendingDeletedResourceIds.includes(selectedResource.id)}
                aria-label={`${localize(language, "deleteResource")}: ${selectedResource.title}`}
                title={
                  deleteActionDisabled
                    ? resourceWriteBlockedReason
                      ?? deleteUnavailableReason
                      ?? localize(language, "deleteResource")
                    : `${localize(language, "deleteResource")}: ${selectedResource.title}`
                }
              >
                <TrashIcon size={12} />
                <span>{localize(language, "deleteResource")}</span>
              </button>
            ) : null}
            {exportState?.message ? (
              <p
                className="resources-knowledge__organize-status"
                data-export-phase={exportState.phase}
                role="status"
                aria-live="polite"
              >
                {exportState.message}
              </p>
            ) : null}
            {organizeState?.message ? (
              <p
                className="resources-knowledge__organize-status"
                data-organize-phase={organizeState.phase}
                role="status"
                aria-live="polite"
              >
                {organizeState.message}
              </p>
            ) : null}
            </div>
          </details>
          </>

          {onOrganizeResource && canWriteResources ? (
            <details className="resources-knowledge__organize" data-resource-organize="true">
              <summary>
                <strong>{localize(language, "organizeTitle")}</strong>
              </summary>
              <div className="resources-knowledge__organize-body">
                <div
                  className="resources-knowledge__organize-field"
                  role="group"
                  aria-label={localize(language, "organizeRenameLabel")}
                >
                  <span>{localize(language, "organizeRenameLabel")}</span>
                  <input
                    type="text"
                    value={organizeRenameValue}
                    onChange={(event) => setOrganizeRenameValue(event.target.value)}
                    aria-label={localize(language, "organizeRenameLabel")}
                    disabled={organizeState?.phase === "busy"}
                  />
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() =>
                      runOrganizeAction({ action: "rename", title: organizeRenameValue.trim() })
                    }
                    disabled={organizeState?.phase === "busy" || !organizeRenameValue.trim()}
                  >
                    {localize(language, "organizeRenameAction")}
                  </button>
                </div>
                <div
                  className="resources-knowledge__organize-field"
                  role="group"
                  aria-label={localize(language, "organizeTagsLabel")}
                >
                  <span>{localize(language, "organizeTagsLabel")}</span>
                  <input
                    type="text"
                    value={organizeTagsValue}
                    onChange={(event) => setOrganizeTagsValue(event.target.value)}
                    placeholder={localize(language, "organizeTagsLabel")}
                    aria-label={localize(language, "organizeTagsLabel")}
                    disabled={organizeState?.phase === "busy"}
                  />
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() =>
                      runOrganizeAction({
                        action: "set_tags",
                        tags: organizeTagsValue
                          .split(/[,，]/)
                          .map((tag) => tag.trim())
                          .filter(Boolean),
                      })
                    }
                    disabled={organizeState?.phase === "busy"}
                  >
                    {localize(language, "organizeTagsAction")}
                  </button>
                </div>
                <div
                  className="resources-knowledge__organize-field"
                  role="group"
                  aria-label={localize(language, "organizeGroupLabel")}
                >
                  <span>{localize(language, "organizeGroupLabel")}</span>
                  {libraryFolderEntries.length > 0 ? (
                    <select
                      value={organizeGroupValue}
                      onChange={(event) => setOrganizeGroupValue(event.target.value)}
                      aria-label={localize(language, "organizeGroupLabel")}
                      disabled={organizeState?.phase === "busy"}
                    >
                      <option value="">{localize(language, "addUrlTargetFolderRoot")}</option>
                      {libraryFolderEntries.map((entry) => (
                        <option key={entry.path} value={entry.path}>
                          {`${"  ".repeat(entry.depth + 1)}${entry.name} (${entry.resourceCount})`}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={organizeGroupValue}
                      onChange={(event) => setOrganizeGroupValue(event.target.value)}
                      placeholder={localize(language, "organizeGroupPlaceholder")}
                      aria-label={localize(language, "organizeGroupPlaceholder")}
                      disabled={organizeState?.phase === "busy"}
                    />
                  )}
                  <button
                    className="button button--ghost button--compact"
                    type="button"
                    onClick={() =>
                      runOrganizeAction({ action: "set_group", group: organizeGroupValue.trim() })
                    }
                    disabled={
                      organizeState?.phase === "busy" ||
                      // In select mode the root option is a real target; the
                      // free-text lane still needs a non-empty group name.
                      (!organizeGroupValue.trim() && libraryFolderEntries.length === 0)
                    }
                  >
                    {localize(language, "organizeGroupAction")}
                  </button>
                  {canWriteResources && onCreateLibraryFolder ? (
                    <button
                      className="button button--ghost button--compact"
                      type="button"
                      onClick={() => openFolderCreatePrompt("", selectedResource.id)}
                      disabled={organizeState?.phase === "busy"}
                    >
                      {localize(language, "folderMoveToNew")}
                    </button>
                  ) : null}
                  {selectedResource.collectionPath && libraryFolderEntries.length === 0 ? (
                    <button
                      className="button button--ghost button--compact"
                      type="button"
                      onClick={() => runOrganizeAction({ action: "set_group", group: "" })}
                      disabled={organizeState?.phase === "busy"}
                    >
                      {localize(language, "organizeGroupClear")}
                    </button>
                  ) : null}
                </div>
                {selectedResource.collectionPath ? (
                  <p className="template-metadata" data-resource-group-path="true">
                    {selectedResource.collectionPath}
                  </p>
                ) : null}
                {organizeState?.message ? (
                  <p
                    className="resources-knowledge__organize-status"
                    data-organize-phase={organizeState.phase}
                    role="status"
                    aria-live="polite"
                  >
                    {organizeState.message}
                  </p>
                ) : null}
              </div>
            </details>
          ) : null}
          </section>
        </ResourceReader>
      ) : null}
      {rowMenu ? (() => {
        const resource = rowMenu.resource;
        const target = resolveResourceOpenTarget(resource);
        const isMarkdownResource = resource.kind !== "image";
        const openLabel =
          target.kind === "unavailable"
            ? localize(language, "openUnavailable")
            : isMarkdownResource
              ? resourceRowOpenPreviewLabel[language]
              : localize(language, "openInVsCode");
        return (
          <div
            className="menu-list is-compact resources-row-menu"
            role="menu"
            aria-label={localize(language, "fileActionsTitle")}
            style={{ position: "fixed", left: rowMenu.x, top: rowMenu.y, zIndex: 60 }}
          >
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              disabled={!onOpenResource || target.kind === "unavailable"}
              onClick={() => {
                closeResourceRowMenu();
                openResourceInVsCode(resource);
              }}
            >
              <span className="menu-list__body"><strong>{openLabel}</strong></span>
            </button>
            {isMarkdownResource && onOpenResource && target.kind !== "unavailable" ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  openResourceInVsCode(resource, { openSource: true });
                }}
              >
                <span className="menu-list__body"><strong>{resourceRowOpenSourceLabel[language]}</strong></span>
              </button>
            ) : null}
            {onAskCoach ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  onAskCoach([resource.id]);
                }}
              >
                <span className="menu-list__body"><strong>{templateCopy[language].askCoach}</strong></span>
              </button>
            ) : null}
            {onStartTrainingFromResource && resourceCanStartTraining(resource) ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  void onStartTrainingFromResource(resource.id).catch(() => undefined);
                }}
              >
                <span className="menu-list__body"><strong>{templateCopy[language].generatePractice}</strong></span>
              </button>
            ) : null}
            {onExportResource && canWriteResources ? (
              <>
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeResourceRowMenu();
                    exportSelectedResource(resource.id, resource.title, "markdown");
                  }}
                >
                  <span className="menu-list__body"><strong>{localize(language, "exportAction")}</strong></span>
                </button>
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeResourceRowMenu();
                    exportSelectedResource(resource.id, resource.title, "pdf");
                  }}
                >
                  <span className="menu-list__body"><strong>{localize(language, "exportPdfAction")}</strong></span>
                </button>
              </>
            ) : null}
            {onOrganizeResource && canWriteResources ? (
              <>
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeResourceRowMenu();
                    openResourceRenamePrompt(resource);
                  }}
                >
                  <span className="menu-list__body"><strong>{localize(language, "organizeRenameLabel")}</strong></span>
                </button>
                <div className="resources-row-menu__group">
                <button
                  className="menu-list__item"
                  type="button"
                  role="menuitem"
                  aria-expanded={rowMoveMenuOpen}
                  onClick={() => setRowMoveMenuOpen((open) => !open)}
                >
                  <span className="menu-list__body"><strong>{localize(language, "finderMoveTo")}</strong></span>
                  <span className="menu-list__state" aria-hidden="true">{rowMoveMenuOpen ? "▾" : "▸"}</span>
                </button>
                {rowMoveMenuOpen ? (
                  <div className="resources-row-menu__move-list" role="group" aria-label={localize(language, "finderMoveTo")}>
                    {(() => {
                      const currentFolder = resourceCurrentFolderPath(resource);
                      return (
                        <>
                    <button
                      className="menu-list__item"
                      type="button"
                      role="menuitem"
                      disabled={!currentFolder && !resource.collectionPath}
                      onClick={() => {
                        closeResourceRowMenu();
                        runOrganizeAction({ action: "set_group", group: "" }, resource.id);
                      }}
                    >
                      <span className="menu-list__body">{localize(language, "finderRoot")}</span>
                    </button>
                    {libraryFolderEntries.map((entry) => (
                      <button
                        key={entry.path}
                        className="menu-list__item"
                        type="button"
                        role="menuitem"
                        disabled={currentFolder === entry.path}
                        onClick={() => {
                          closeResourceRowMenu();
                          runOrganizeAction({ action: "set_group", group: entry.path }, resource.id);
                        }}
                      >
                        <span className="menu-list__body">{entry.path}</span>
                      </button>
                    ))}
                        </>
                      );
                    })()}
                    {onCreateLibraryFolder ? (
                      <button
                        className="menu-list__item"
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          closeResourceRowMenu();
                          openFolderCreatePrompt(activeFolderPath, resource.id);
                        }}
                      >
                        <span className="menu-list__body">+ {localize(language, "folderMoveToNew")}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                </div>
              </>
            ) : null}
            {onDeleteResources && canWriteResources ? (
              <button
                className="menu-list__item"
                type="button"
                role="menuitem"
                onClick={() => {
                  closeResourceRowMenu();
                  requestResourceDelete(resource.id);
                }}
              >
                <span className="menu-list__body"><strong>{localize(language, "deleteResource")}</strong></span>
              </button>
            ) : null}
          </div>
        );
      })() : null}
      {folderRowMenu ? (
        <div
          className="menu-list is-compact resources-row-menu"
          role="menu"
          aria-label={localize(language, "finderActions")}
          style={{ position: "fixed", left: folderRowMenu.x, top: folderRowMenu.y, zIndex: 60 }}
        >
          <button
            className="menu-list__item"
            type="button"
            role="menuitem"
            onClick={() => {
              const targetPath = folderRowMenu.folderPath;
              closeFolderRowMenu();
              setActiveFolderPath(targetPath);
            }}
          >
            <span className="menu-list__body"><strong>{localize(language, "finderOpenFolder")}</strong></span>
          </button>
          {canWriteResources && onImportFiles ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                if (onImportToFolder) {
                  onImportToFolder("files", targetPath);
                } else {
                  onImportFiles();
                }
              }}
            >
              <span className="menu-list__body"><strong>{t("addFiles")}</strong></span>
            </button>
          ) : null}
          {canWriteResources && onImportWorkspace ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                if (onImportToFolder) {
                  onImportToFolder("workspace", targetPath);
                } else {
                  onImportWorkspace();
                }
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "importWorkspace")}</strong></span>
            </button>
          ) : null}
          {canWriteResources && onCreateLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                openFolderCreatePrompt(targetPath);
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "folderSubfolderAction")}</strong></span>
            </button>
          ) : null}
          {canWriteResources && onRenameLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                openFolderRenamePrompt(targetPath);
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "folderRenameAction")}</strong></span>
            </button>
          ) : null}
          {canWriteResources && onDeleteLibraryFolder ? (
            <button
              className="menu-list__item"
              type="button"
              role="menuitem"
              onClick={() => {
                const targetPath = folderRowMenu.folderPath;
                closeFolderRowMenu();
                requestFolderDelete(targetPath);
              }}
            >
              <span className="menu-list__body"><strong>{localize(language, "folderDeleteAction")}</strong></span>
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export { compactResourceSearchPlaceholder,localize as resourceLibraryText };
