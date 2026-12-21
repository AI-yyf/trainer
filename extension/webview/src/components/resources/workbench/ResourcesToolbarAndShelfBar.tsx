import {
  compactResourceSearchPlaceholder,
  resourceLibraryText as localize,
} from "../../../lib/i18n/segments/resourcesInlineText";
import { WorkbenchSurfaceButton } from "../../common/WorkbenchStateBlocks";
import { FolderIcon, PlusIcon, XMarkIcon } from "../../icons";
import { LibraryBoundaryNote } from "../LibraryBoundaryNote";
import { formatLibraryResourceTitle, RESOURCE_SEARCH_SCOPE_LABELS } from "../resourceWorkbenchHelpers";
import type { UseFolderPromptsAndOrganizeResult } from "./useFolderPromptsAndOrganize";
import type { UseResourceCoreStateResult } from "./useResourceCoreState";
import type { UseResourceMutationsAndMenusResult } from "./useResourceMutationsAndMenus";
import type { UseResourceTreeAndSearchResult } from "./useResourceTreeAndSearch";
import type { UseResourceTreeKeyboardResult } from "./useResourceTreeKeyboard";

interface ResourcesToolbarAndShelfBarProps {
  core: UseResourceCoreStateResult;
  tree: UseResourceTreeAndSearchResult;
  menus: UseResourceMutationsAndMenusResult;
  folders: UseFolderPromptsAndOrganizeResult;
  keyboard: UseResourceTreeKeyboardResult;
}

export function ResourcesToolbarAndShelfBar({
  core,
  tree,
  menus,
  folders,
  keyboard,
}: ResourcesToolbarAndShelfBarProps) {
  const {
    activeFolderPath,
    canWriteResources,
    expandToEditorLabel,
    importMenuId,
    importMenuTriggerRef,
    isImportMenuOpen,
    isStreamFirst,
    language,
    onCreateLibraryFolder,
    onExpandToEditor,
    resourceWriteBlockedReason,
    resources,
    searchProjectOnly,
    setSearchProjectOnly,
    setShelfExpanded,
    shelfRegionId,
  } = core;
  const {
    anchoredResources,
    effectiveAnchoredIds,
    effectiveSearchQuery,
    handleClearSearch,
    handleSearchQueryChange,
    hasSearchQuery,
    trimmedQuery,
    updateAnchoredIds,
  } = tree;
  const { closeImportMenu, openImportMenu, toggleImportMenu } = menus;
  const { openFolderCreatePrompt } = folders;
  const { isZhLocale, orientationCanAct, orientationOwnsImportCta, shelfOpen } = keyboard;
  return (
    <>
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
              aria-controls={shelfRegionId}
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
      {isStreamFirst && anchoredResources.length > 0 ? (
        <div className="resources-source-shelf__bar" data-resources-shelf-bar="true">
          <div className="resources-anchored-chips" role="list" aria-label={isZhLocale ? "已锁定资料" : "Anchored sources"}>
            {anchoredResources.map((item) => (
              <span key={item.id} className="resources-anchored-chip" role="listitem">
                <span className="resources-anchored-chip__label" title={item.title}>{formatLibraryResourceTitle(item)}</span>
                <button type="button" className="resources-anchored-chip__remove" aria-label={`${isZhLocale ? "移除" : "Remove"} ${item.title}`} onClick={() => updateAnchoredIds(effectiveAnchoredIds.filter((id) => id !== item.id))}>
                  <XMarkIcon size={12} aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        </div>
      ) : null}
      <LibraryBoundaryNote language={language} />
      </div>
    </>
  );
}
