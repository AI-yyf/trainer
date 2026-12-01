import { templateCopy } from "../../templates/templateCopy";
import type { ComposerLanguage, ResourceRecord } from "../../lib/types";
import { CollapseSection } from "../common/CollapseSection";
import { ArrowRightIcon, CheckMarkIcon, ComposeIcon, EditRenameIcon, XMarkIcon } from "../icons";
import { resourceFolderIconUrl, resourceFolderOpenIconUrl, resourceIconKey, resourceIconUrl } from "./resourceIconAssets";
import { resourceLibraryText as localize } from "../../lib/i18n/segments/resourcesInlineText";
import { resourceCollectionPersistenceKey, type ResourceTreeNode, resourceIdsInTreeNode, formatLibraryResourceTitle, resourceRowMeta } from "./resourceWorkbenchHelpers";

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

export function selectRenameInputText(input: HTMLInputElement, isFile: boolean): void {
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

export function ResourceTreeItem({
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
