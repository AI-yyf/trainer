import { composerPanelAttributes,type ComposerPanelProps } from "../../lib/composerPanel";
import type { Copy } from "../../lib/i18n/copyTypes";
import type { ComposerLanguage,ResourceRecord } from "../../lib/types";
import { isBrowserSidePanelSurface, postMessage } from "../../lib/vscode";
import { CheckMarkIcon,FolderIcon,LinkIcon,PageIcon,UploadIcon } from "../icons";
import { localizeResourceChipStatus, resourceSurfaceCopy } from "../resources/LibraryBoundaryNote";

type ComposerUploadPayloadMode = "files" | "folder" | "url";

interface ComposerUploadInputRefs {
  filesInputRef: { current: HTMLInputElement | null };
  folderInputRef: { current: HTMLInputElement | null };
}

type ResourceChip = Pick<ResourceRecord, "id" | "title" | "status">;

interface ComposerResourcesMenuProps {
  copy: Copy;
  /** Dialog contract: id, ref and label the opener drives the panel with. */
  panel: ComposerPanelProps;
  composerLanguage: ComposerLanguage;
  /** 本地化辅助 (appUiCopy)：与 App 内同一实现，保持文案行为不变。 */
  localize: (language: ComposerLanguage, text: string) => string;
  resources: ResourceChip[];
  attachedResourceIds?: string[];
  onToggleResource?: (resourceId: string) => void;
  onCaptureActiveTab?: () => void;
  isBrowserPreview: boolean;
  uploadInputRefs: ComposerUploadInputRefs;
  uploadLimit: number;
  onTriggerUpload: (options: {
    browserPreview: boolean;
    payloadMode: ComposerUploadPayloadMode;
    folder?: boolean;
    filesInputRef: { current: HTMLInputElement | null };
    folderInputRef: { current: HTMLInputElement | null };
  }) => void;
}

const MAX_VISIBLE_RESOURCE_CHIPS = 8;

/**
 * Composer 的“添加资料”菜单面板 (P2 模块化第一块，自 App.tsx 迁出)。
 */
export function ComposerResourcesMenu({
  copy,
  panel,
  composerLanguage,
  localize,
  resources,
  attachedResourceIds,
  onToggleResource,
  onCaptureActiveTab,
  isBrowserPreview,
  uploadInputRefs,
  uploadLimit,
  onTriggerUpload,
}: ComposerResourcesMenuProps) {
  const inSidePanel = isBrowserSidePanelSurface();
  const surfaceCopy = resourceSurfaceCopy(composerLanguage);
  const attachedSet = new Set(attachedResourceIds ?? []);
  const interactiveAttach = Boolean(onToggleResource);
  const upload = (payloadMode: ComposerUploadPayloadMode, folder?: boolean) =>
    onTriggerUpload({
      browserPreview: isBrowserPreview,
      payloadMode,
      folder,
      filesInputRef: uploadInputRefs.filesInputRef,
      folderInputRef: uploadInputRefs.folderInputRef,
    });
  const captureTab = () => {
    if (onCaptureActiveTab) {
      onCaptureActiveTab();
      return;
    }
    postMessage({
      type: "command/execute",
      payload: { commandId: "trainer.browserCapture.captureActiveTab" },
    });
  };
  const headerCountText = interactiveAttach
    ? attachedSet.size > 0
      ? surfaceCopy.attachedCount.replace("{n}", String(attachedSet.size))
      : resources.length > 0
        ? surfaceCopy.noneAttached
        : copy.resourcesEmpty
    : resources.length > 0
      ? localize(composerLanguage, "这次会附带 {n} 份资料")
          .replace("{n}", String(resources.length))
          .replace("{s}", resources.length === 1 ? "" : "s")
      : copy.resourcesEmpty;

  return (
    <section className="composer-menu-panel composer-menu-panel--resources" {...composerPanelAttributes(panel)}>
      <div className="composer-menu-panel__header">
        <span className="eyebrow">{copy.resourcesMenu}</span>
        <strong>{headerCountText}</strong>
      </div>
      <div className="composer-menu-panel__section">
        <div className="menu-list is-compact">
          {inSidePanel ? (
            <button
              className="menu-list__item"
              type="button"
              data-testid="composer-capture-current-page"
              onClick={captureTab}
            >
              <span className="menu-list__icon" aria-hidden="true">
                <PageIcon size={14} />
              </span>
              <span className="menu-list__body">
                <strong>{surfaceCopy.captureActiveTab}</strong>
              </span>
            </button>
          ) : (
            <>
              <button className="menu-list__item" type="button" onClick={() => upload("files")}>
                <span className="menu-list__icon" aria-hidden="true">
                  <UploadIcon size={14} />
                </span>
                <span className="menu-list__body">
                  <strong>{copy.addFiles}</strong>
                </span>
              </button>
              <button className="menu-list__item" type="button" onClick={() => upload("folder", true)}>
                <span className="menu-list__icon" aria-hidden="true">
                  <FolderIcon size={14} />
                </span>
                <span className="menu-list__body">
                  <strong>{copy.addFolder}</strong>
                </span>
              </button>
            </>
          )}
          {!isBrowserPreview ? (
            <button className="menu-list__item" type="button" onClick={() => upload("url")}>
              <span className="menu-list__icon" aria-hidden="true">
                <LinkIcon size={14} />
              </span>
              <span className="menu-list__body">
                <strong>{copy.addUrl}</strong>
              </span>
            </button>
          ) : null}
        </div>
        {resources.length >= uploadLimit ? (
          <p className="composer-menu-panel__hint">{copy.maxFilesHint}</p>
        ) : null}
      </div>
      {resources.length > 0 ? (
        <div className="composer-menu-panel__section">
          <p className="composer-menu-panel__hint">
            {interactiveAttach
              ? surfaceCopy.attachHint
              : localize(composerLanguage, "这些资料会和当前消息一起发给教练参考。")}
          </p>
          <div className="composer-resource-list">
            {resources.slice(0, MAX_VISIBLE_RESOURCE_CHIPS).map((resource) => {
              const attached = attachedSet.has(resource.id);
              const localizedStatus = localizeResourceChipStatus(resource.status, composerLanguage);
              const chipTitle = [resource.title, localizedStatus].filter(Boolean).join(" · ");
              if (interactiveAttach && onToggleResource) {
                return (
                  <button
                    key={resource.id}
                    type="button"
                    aria-pressed={attached}
                    className={`composer-resource-chip composer-resource-chip--toggle${attached ? " is-attached" : ""}`}
                    title={chipTitle}
                    onClick={() => onToggleResource(resource.id)}
                  >
                    <strong>{resource.title}</strong>
                    <span>
                      {attached ? <CheckMarkIcon size={12} aria-hidden="true" /> : localizedStatus}
                    </span>
                  </button>
                );
              }
              return (
                <div key={resource.id} className="composer-resource-chip" title={chipTitle}>
                  <strong>{resource.title}</strong>
                  <span>{localizedStatus}</span>
                </div>
              );
            })}
          </div>
          {resources.length > MAX_VISIBLE_RESOURCE_CHIPS ? (
            <p className="composer-menu-panel__hint">
              {localize(composerLanguage, "另外还有 {n} 份资料会一起带上。").replace(
                "{n}",
                String(resources.length - MAX_VISIBLE_RESOURCE_CHIPS),
              )}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
