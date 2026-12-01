import type { CoachOrientationState } from "../../../../../shared/src/coachOrientationGovernance";
import type { ResearchBriefView } from "../../../../../shared/src/researchBrief";
import type { ResourcesOrientationRecord } from "../../../../../shared/src/resourcesOrientationGovernance";
import { resolveCopy } from "../../lib/i18n/copy";
import { managedGroupSegmentsFromResource, normalizeLibraryFolderPath, type LibraryFolderListResult, type LibraryFolderNode } from "../../lib/libraryFolders";
import type { ComposerLanguage, DebugVisibleResourcesFacts, DeletedResource, LibraryMigrationHostAnswer, ResourceRecord, ResourceSearchState, ResourceTrainingHandoffResult, SandboxState } from "../../lib/types";
import { collectionPathSegments, collectionSegmentPrefix, resourcePathCandidates, resourceTreeSegments, toSandboxNodePaths, type SandboxNodePath } from "./libraryPaths";
import { englishSingularResourceMutationText, resourceLibraryText as localize, type ResourceTextKey } from "../../lib/i18n/segments/resourcesInlineText";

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

export const RESOURCE_SEARCH_SCOPE_LABELS: Record<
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

export function resourceReadOnlyNotice(language: ComposerLanguage): string {
  return localize(language, "readOnlyNotice");
}

export function localizeCount(language: ComposerLanguage, key: ResourceTextKey, count: number): string {
  const text =
    language === "en-US" && count === 1
      ? englishSingularResourceMutationText[key] ?? localize(language, key)
      : localize(language, key);
  return text.replace("{count}", String(count));
}

/** Fill the `{v}` slot used by the URL/organize/export feedback copy. */
export function localizeValue(language: ComposerLanguage, key: ResourceTextKey, value: string): string {
  return localize(language, key).replace("{v}", value);
}

/** Copy with several named placeholders (`{resources}`, `{originals}`, ...). */
export function localizeTemplate(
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
export function thrownReasonText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

const collapseStoragePrefix = "trainer.collapse.";

const resourceCollectionStoragePrefix = `${collapseStoragePrefix}resources.collection.`;

export function resourceCollectionPersistenceKey(collectionId: string): string {
  return `${collapseStoragePrefix}resources.collection.${collectionId}`;
}

export function readPersistedExpandedCollectionIds(): Set<string> {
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

export function normalizeSearchText(value: string | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase();
}

export type ResourceProvenanceFilter = "all" | "original_source" | "research_brief" | "coach_note";

export function classifyResourceProvenance(resource: ResourceRecord): Exclude<ResourceProvenanceFilter, "all"> {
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

export const PROVENANCE_FILTER_LABELS: Record<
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

export function sourceChain(resource: ResourceRecord): string[] {
  return Array.from(
    new Set(
      [resource.sourceType, resource.canonicalSource, resource.source]
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value)),
    ),
  );
}

const resourceTrainingBlockingFlags = new Set([
  "network_disabled",
  "fetch_failed",
  "blocked_source",
  "no_content",
  "source_conflict",
]);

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

export function resourceCanStartTraining(resource: ResourceRecord): boolean {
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

export type ResourceTreeNode = {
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

export type ResourceMutationKind = "delete" | "restore";

export type ResourceMutationResult = {
  kind: ResourceMutationKind;
  resourceIds: string[];
  status: "failed" | "succeeded";
};

export type ResourceSearchRequestState =
  | { phase: "idle"; requestId?: undefined }
  | { phase: "debouncing" | "loading"; requestId?: string }
  | { phase: "failed"; requestId?: string };

export function collectionLabel(segment: string, language: ComposerLanguage): string {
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

export function buildResourceTree(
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

export function findTreeNodeByFolderPath(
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

export function filterResourceTree(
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

export function findResourceAncestorCollectionIds(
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

export function firstResourceAncestorCollectionIds(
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

export function collectionIds(nodes: ResourceTreeNode[]): string[] {
  return nodes.flatMap((node) =>
    node.kind === "collection" ? [node.id, ...collectionIds(node.children)] : [],
  );
}

export function resourceIdsInTreeNode(node: ResourceTreeNode): string[] {
  if (node.kind === "resource") {
    return node.resource ? [node.resource.id] : [];
  }
  // r1-g2-1: badges count distinct resources, so the sum of the group badges
  // equals the header total even if a resource id appears in two subtrees.
  return Array.from(new Set(node.children.flatMap(resourceIdsInTreeNode)));
}

export function visibleTreeItemIds(nodes: ResourceTreeNode[], expandedIds: Set<string>): string[] {
  return nodes.flatMap((node) => {
    if (node.kind !== "collection" || !expandedIds.has(node.id)) {
      return [node.id];
    }
    return [node.id, ...visibleTreeItemIds(node.children, expandedIds)];
  });
}

const NON_MARKDOWN_DOC_EXTENSION_PATTERN =
  /\.(?:pdf|docx|docm|doc|pptx|pptm|ppt|xlsx|xls|csv|tsv|txt|rst|html|htm|xhtml|epub|rtf)$/i;

export function formatLibraryResourceTitle(resource: ResourceRecord): string {
  const title = resource.title;
  if (resource.kind === "image") {
    return title;
  }
  return NON_MARKDOWN_DOC_EXTENSION_PATTERN.test(title)
    ? title.replace(NON_MARKDOWN_DOC_EXTENSION_PATTERN, ".md")
    : title;
}

export function resourceRowMeta(resource: ResourceRecord): string | undefined {
  const kind = resource.kind === "image" ? "IMAGE" : "MD";
  const rawContext = resource.collectionPath?.trim() || resource.source?.trim() || "";
  const context =
    resource.kind !== "image" && NON_MARKDOWN_DOC_EXTENSION_PATTERN.test(rawContext)
      ? rawContext.replace(NON_MARKDOWN_DOC_EXTENSION_PATTERN, ".md")
      : rawContext;
  const meta = [kind, context].filter(Boolean).join(" \u00b7 ");
  return meta ? meta.slice(0, 96) : undefined;
}

export function resourceCurrentFolderPath(resource: ResourceRecord): string {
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

export function orientationStateLabel(state: CoachOrientationState, language: ComposerLanguage): string {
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
