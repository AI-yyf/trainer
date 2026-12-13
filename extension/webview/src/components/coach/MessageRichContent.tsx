import type { Element } from "hast";
import type { Parent, Root } from "mdast";
import type { Components } from "react-markdown";
import { cloneElement,createContext,Fragment,isValidElement,memo,Suspense,useContext,useDeferredValue,useEffect,useId,useMemo,useRef,useState,type ReactNode } from "react";

import { inspectTailCodeFence, prepareCoachMarkdown } from "./coachMarkdownPrepare";
import {
  describeFileReference,
  fileReferenceTitle,
  parseInlineFileReference,
  splitFileReferences,
  type FileReference,
} from "../../../../../shared/src/fileReference";
import { calloutLabel, messageRichContentCopy, type CalloutKind } from "../../lib/i18n/segments/messageRichContentCopy";
import { useModalFocus } from "../../lib/modalFocus";
import { rehypeChatScripts } from "../../lib/rehypeChatScripts";
import { classifyImageUrl,describeRemoteImageHost,remoteImageLabels } from "../../lib/remoteImages";
import type { ComposerLanguage } from "../../lib/types";
import { MermaidBlock } from "./MermaidBlock";
import { RichCodeBlock } from "./RichCodeBlock";
import { resolveCodeBlockCopy } from "./codeBlockCopy";

type OpenFileReference = (reference: FileReference) => void;

export const FileReferenceOpenContext = createContext<OpenFileReference | undefined>(undefined);
const CodeContext = createContext<"inline" | "block" | "streaming">("inline");
const StreamingEndContext = createContext<{ end: number; unclosedTailFence: boolean } | null>(null);

export function useOpenFileReference(): OpenFileReference | undefined {
  return useContext(FileReferenceOpenContext);
}

// A bare HTML line break is common in GFM table cells. All other raw HTML
// continues through the Markdown renderer's default text handling.
function remarkExplicitBreaks() {
  function visit(parent: Parent): void {
    parent.children.forEach((child, index) => {
      if (child.type === "html" && /^<br\s*\/?>$/i.test(child.value)) {
        parent.children[index] = { type: "break", position: child.position };
      } else if ("children" in child) {
        visit(child);
      }
    });
  }
  return (tree: Root) => visit(tree);
}

type ReactMarkdownComponent = typeof import("react-markdown").default;
type RehypeKatexPlugin = typeof import("rehype-katex").default;
type RemarkGfmPlugin = typeof import("remark-gfm").default;
type RemarkMathPlugin = typeof import("remark-math").default;

type MarkdownPluginBundle = {
  ReactMarkdown: ReactMarkdownComponent;
  rehypeKatex: RehypeKatexPlugin;
  remarkGfm: RemarkGfmPlugin;
  remarkMath: RemarkMathPlugin;
};

/**
 * The markdown plugins arrive as separate chunks. The loader is a seam so a
 * chunk that never arrives can be reproduced (and recovered from) instead of
 * only reasoned about.
 */
export type MarkdownPluginLoader = () => Promise<MarkdownPluginBundle>;

const importMarkdownPlugins: MarkdownPluginLoader = async () => {
  const [reactMarkdownMod, , rehypeKatex, remarkGfm, remarkMath] = await Promise.all([
    import("react-markdown"),
    import("katex/contrib/mhchem"),
    import("rehype-katex"),
    import("remark-gfm"),
    import("remark-math"),
  ]);
  return {
    ReactMarkdown: reactMarkdownMod.default,
    rehypeKatex: rehypeKatex.default,
    remarkGfm: remarkGfm.default,
    remarkMath: remarkMath.default,
  };
};

let markdownPluginLoader: MarkdownPluginLoader = importMarkdownPlugins;
let resolvedMarkdownPlugins: MarkdownPluginBundle | undefined;
let markdownPluginsPromise: Promise<MarkdownPluginBundle> | undefined;

/**
 * Load the markdown plugins once and keep them.
 *
 * A failed load must never be cached as a dead promise: the rejected promise
 * used to stay in `markdownPluginsPromise` forever, so one chunk that failed
 * to arrive (404, offline, blocked by the content security policy) left every
 * coach reply stuck on "Rendering…" with no way out. The cache is dropped on
 * failure, the rejection is passed on to the caller, and the next attempt
 * starts over.
 */
export function areMarkdownPluginsReady(): boolean {
  return Boolean(resolvedMarkdownPlugins);
}

export async function loadMarkdownPlugins(): Promise<MarkdownPluginBundle> {
  if (resolvedMarkdownPlugins) {
    return resolvedMarkdownPlugins;
  }
  if (!markdownPluginsPromise) {
    const pending = Promise.resolve()
      .then(() => markdownPluginLoader())
      .then((bundle) => {
        resolvedMarkdownPlugins = bundle;
        return bundle;
      });
    markdownPluginsPromise = pending;
    // The rejection is reported to the caller; this handler only keeps the
    // cache from holding on to a promise that can never succeed.
    pending.catch(() => {
      if (markdownPluginsPromise === pending) {
        markdownPluginsPromise = undefined;
      }
    });
  }
  return markdownPluginsPromise;
}

/** Forget a failed load so the next attempt starts from scratch. */
export function resetMarkdownPlugins(): void {
  markdownPluginsPromise = undefined;
}

/**
 * Swap the plugin loader. Production never calls this: it exists so a test
 * can reproduce a chunk that never arrives and prove the failure is
 * recoverable rather than permanent.
 */
export function setMarkdownPluginLoaderForTests(loader: MarkdownPluginLoader | undefined): void {
  markdownPluginLoader = loader ?? importMarkdownPlugins;
  markdownPluginsPromise = undefined;
  resolvedMarkdownPlugins = undefined;
}

if (typeof window !== "undefined") {
  // Warm the cache in the background. A failure here is not fatal: the cache
  // is dropped and the renderer reports it where the learner can see it.
  void loadMarkdownPlugins().catch(() => undefined);
}

const CALLOUT_MARKER_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/i;

function stripLeadingCalloutMarker(children: ReactNode): {
  kind: CalloutKind;
  strippedChildren: ReactNode;
} | null {
  const nodes = Array.isArray(children) ? children : [children];
  const firstElementIndex = nodes.findIndex(
    (item) => isValidElement(item) || (typeof item === "string" && item.trim().length > 0),
  );
  if (firstElementIndex < 0) {
    return null;
  }
  const firstNode = nodes[firstElementIndex];
  if (typeof firstNode === "string") {
    const match = CALLOUT_MARKER_RE.exec(firstNode.trimStart());
    if (!match) return null;
    const kind = match[1].toLowerCase() as CalloutKind;
    const rest = firstNode.trimStart().slice(match[0].length);
    const updated = [...nodes];
    updated[firstElementIndex] = rest;
    return { kind, strippedChildren: updated };
  }
  if (isValidElement<{ children?: ReactNode }>(firstNode)) {
    const inner = Array.isArray(firstNode.props.children)
      ? firstNode.props.children
      : [firstNode.props.children];
    const firstMeaningfulIdx = inner.findIndex(
      (item) => isValidElement(item) || (typeof item === "string" && item.trim().length > 0),
    );
    if (firstMeaningfulIdx < 0) return null;
    const firstChild = inner[firstMeaningfulIdx];
    if (typeof firstChild !== "string") return null;
    const match = CALLOUT_MARKER_RE.exec(firstChild.trimStart());
    if (!match) return null;
    const kind = match[1].toLowerCase() as CalloutKind;
    const nextInner = [...inner];
    const rest = firstChild.trimStart().slice(match[0].length);
    nextInner[firstMeaningfulIdx] = rest;
    if (
      !rest &&
      isValidElement(nextInner[firstMeaningfulIdx + 1]) &&
      nextInner[firstMeaningfulIdx + 1]?.type === "br"
    ) {
      nextInner.splice(firstMeaningfulIdx, 2);
    }
    const updated = [...nodes];
    updated[firstElementIndex] = cloneElement(firstNode, undefined, ...nextInner);
    return { kind, strippedChildren: updated };
  }
  return null;
}

type RichTableColumn = {
  id: string;
  index: number;
  label: string;
};

type RichTableContextValue = {
  cellByOffset: ReadonlyMap<number, RichTableColumn>;
  headerByOffset: ReadonlyMap<number, RichTableColumn>;
};

const RichTableContext = createContext<RichTableContextValue | undefined>(undefined);

function childElements(node: Element | undefined): Element[] {
  return node?.children.filter((child): child is Element => child.type === "element") ?? [];
}

function elementText(node: Element): string {
  return node.children
    .map((child) => {
      if (child.type === "text") {
        return child.value;
      }
      return child.type === "element" ? elementText(child) : "";
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function elementOffset(node: Element | undefined): number | undefined {
  return node?.position?.start.offset;
}

function richTableContext(
  node: Element,
  tableId: string,
  tableLabel: string,
  columnLabel: string,
): RichTableContextValue {
  const headerByOffset = new Map<number, RichTableColumn>();
  const cellByOffset = new Map<number, RichTableColumn>();
  const headerGroup = childElements(node).find((child) => child.tagName === "thead");
  const headerRow = childElements(headerGroup).find((child) => child.tagName === "tr");
  const headers = childElements(headerRow).filter((child) => child.tagName === "th");
  const columns = headers.map((header, index) => ({
    id: `${tableId}-column-${index + 1}`,
    index,
    label: elementText(header) || `${tableLabel} ${columnLabel} ${index + 1}`,
  }));

  for (const [index, header] of headers.entries()) {
    const offset = elementOffset(header);
    if (offset !== undefined) {
      headerByOffset.set(offset, columns[index]);
    }
  }

  const body = childElements(node).find((child) => child.tagName === "tbody");
  for (const row of childElements(body).filter((child) => child.tagName === "tr")) {
    for (const [index, cell] of childElements(row).filter((child) => child.tagName === "td").entries()) {
      const offset = elementOffset(cell);
      const column = columns[index];
      if (offset !== undefined && column) {
        cellByOffset.set(offset, column);
      }
    }
  }

  return { cellByOffset, headerByOffset };
}

function labels(language: ComposerLanguage) {
  const codeBlockCopy = resolveCodeBlockCopy(language);
  return {
    code: codeBlockCopy.code,
    diagram: messageRichContentCopy(language, "图表"),
    mindmap: messageRichContentCopy(language, "思维导图"),
    table: messageRichContentCopy(language, "表格"),
    renderError: messageRichContentCopy(language, "图表渲染失败，已回退为原始内容。"),
    loading: messageRichContentCopy(language, "正在整理显示…"),
    copy: codeBlockCopy.copy,
    copied: codeBlockCopy.copied,
  };
}

/** 插件就绪前的加载态：绝不渲染原始正文（原始 LaTeX 会闪现）。 */
function MarkdownLoading({ language }: { language: ComposerLanguage }) {
  return (
    <div className="message-markdown message-markdown--loading" data-markdown-loading="true">
      <p className="template-metadata">{messageRichContentCopy(language, "正在整理显示…")}</p>
    </div>
  );
}

/**
 * The plugins never arrived. Say so and offer another attempt: a reply that
 * stays on "Rendering…" forever tells the learner nothing and leaves them
 * stuck.
 */
function MarkdownPluginError({ language, onRetry }: { language: ComposerLanguage; onRetry: () => void }) {
  return (
    <div className="message-markdown" data-markdown-error="true">
      <p className="template-metadata">{messageRichContentCopy(language, "消息渲染组件加载失败。")}</p>
      <button type="button" className="button button--ghost" data-markdown-retry="true" onClick={onRetry}>
        {messageRichContentCopy(language, "重试")}
      </button>
    </div>
  );
}

/**
 * A file the coach named, as a quiet inline control: it reads like code and
 * opens the file read-only where the surface has an editor.
 */
function FileReferenceLink({
  reference,
  language,
  onOpen,
  children,
  className,
}: {
  reference: FileReference;
  language: ComposerLanguage;
  onOpen: OpenFileReference;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={className}
      data-file-reference={describeFileReference(reference)}
      title={fileReferenceTitle(language, reference)}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(reference);
      }}
    >
      {children}
    </button>
  );
}

/** Split prose into text and file references; nothing changes without an opener. */
function linkifyProse(text: string, language: ComposerLanguage, onOpen: OpenFileReference): ReactNode {
  return splitFileReferences(text).map((segment, index) =>
    typeof segment === "string" ? (
      segment
    ) : (
      <FileReferenceLink
        key={`${index}-${segment.text}`}
        reference={segment.reference}
        language={language}
        onOpen={onOpen}
        className="message-markdown__file-ref"
      >
        {segment.text}
      </FileReferenceLink>
    ),
  );
}

/**
 * Linkify the text of a paragraph, list item or cell. Nested markup the
 * renderer already owns (code, links, tables) is left alone.
 */
function linkifyChildren(children: ReactNode, language: ComposerLanguage, onOpen: OpenFileReference): ReactNode {
  if (typeof children === "string") {
    return linkifyProse(children, language, onOpen);
  }
  if (Array.isArray(children)) {
    return children.map((child, index) => (
      <Fragment key={index}>{linkifyChildren(child, language, onOpen)}</Fragment>
    ));
  }
  if (isValidElement<{ children?: ReactNode }>(children)) {
    const { type, props } = children;
    if (typeof type === "string" && !["a", "code", "pre", "button", "svg", "math"].includes(type)) {
      return cloneElement(children, undefined, linkifyChildren(props.children, language, onOpen));
    }
  }
  return children;
}

function flattenInlineCodeText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(flattenInlineCodeText).join("");
  }
  return "";
}

// 行内代码组件
function InlineCode({
  children,
  language,
  onOpen,
}: {
  children: ReactNode;
  language: ComposerLanguage;
  onOpen: OpenFileReference | undefined;
}) {
  const value = flattenInlineCodeText(children);
  const reference = onOpen ? parseInlineFileReference(value) : undefined;
  if (reference && onOpen) {
    return (
      <FileReferenceLink
        reference={reference}
        language={language}
        onOpen={onOpen}
        className="message-markdown__inline-code message-markdown__inline-code--file"
      >
        {value}
      </FileReferenceLink>
    );
  }
  return <code className="message-markdown__inline-code">{children}</code>;
}

const SAFE_IMAGE_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml)(?:;charset=[a-z0-9-]+)?;base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Sanitize markdown href/src URLs so generated SVG/PNG data URIs and localhost
 * image routes render safely while scriptable/HTML data URLs stay blocked.
 */
export function markdownUrlTransform(url: string, key?: string): string {
  const raw = String(url ?? "").trim();
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:") || lower.startsWith("trainer-image://")) {
    return "";
  }
  if (lower.startsWith("data:")) {
    if (key && key !== "src") return "";
    return SAFE_IMAGE_DATA_URL_RE.test(raw) ? raw.replace(/\s+/g, "") : "";
  }
  if (
    lower.startsWith("https://") || lower.startsWith("http://") ||
    lower.startsWith("vscode-resource:") || lower.startsWith("vscode-webview-resource:") ||
    lower.startsWith("blob:")
  ) {
    return raw;
  }
  if (key !== "src" && (lower.startsWith("mailto:") || raw.startsWith("#") || raw.startsWith("/"))) {
    return raw;
  }
  return "";
}

function ImageLightbox({
  src,
  alt,
  language,
  onClose,
}: {
  src: string;
  alt?: string;
  language: ComposerLanguage;
  onClose: () => void;
}) {
  const closeLabel = messageRichContentCopy(language, "关闭预览");
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus({
    containerRef: dialogRef,
    active: true,
    onEscape: onClose,
  });

  return (
    <div
      ref={dialogRef}
      className="message-image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={alt || messageRichContentCopy(language, "配图")}
      tabIndex={-1}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="message-image-lightbox__dialog">
        <button
          type="button"
          className="message-image-lightbox__close"
          onClick={onClose}
        >
          {closeLabel}
        </button>
        <img className="message-image-lightbox__img" src={src} alt={alt || ""} />
        {alt ? <p className="message-image-lightbox__caption">{alt}</p> : null}
      </div>
    </div>
  );
}

function RichMarkdownImage({
  src,
  alt,
  language,
}: {
  src?: string;
  alt?: string;
  language: ComposerLanguage;
}) {
  const [failed, setFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  // A remote image loads only after the learner asks for it (see
  // lib/remoteImages.ts). The address keys this element, so a new address is
  // a new image: neither a failure nor that consent carries over.
  const [loadRemote, setLoadRemote] = useState(false);
  const liveStream = useContext(StreamingEndContext);
  const rawSrc = String(src ?? "").trim();
  const cleanSrc = markdownUrlTransform(rawSrc, "src");
  const cleanAlt = String(alt ?? "").trim();
  const sourceKind = classifyImageUrl(cleanSrc);

  if (liveStream !== null && rawSrc.toLowerCase().startsWith("trainer-image://")) {
    return (
      <figure className="message-rich-image" data-rich-image="loading">
        <p className="template-metadata">{messageRichContentCopy(language, "正在整理显示…")}</p>
      </figure>
    );
  }

  if (!cleanSrc || sourceKind === null || failed) {
    return (
      <figure className="message-rich-image" data-rich-image="error">
        <p className="message-rich-image__error">
          {messageRichContentCopy(language, "图片加载失败")}
          {cleanAlt ? ` (${cleanAlt})` : ""}
        </p>
      </figure>
    );
  }

  if (sourceKind === "remote" && !loadRemote) {
    const labels = remoteImageLabels();
    const host = describeRemoteImageHost(cleanSrc);
    return (
      <figure className="message-rich-image" data-rich-image="remote">
        <button
          type="button"
          className="trainer-remote-image"
          title={labels.hint}
          aria-label={`${labels.load} · ${host}`}
          onClick={() => setLoadRemote(true)}
        >
          <span className="trainer-remote-image__icon" aria-hidden="true">
            ▣
          </span>
          <span className="trainer-remote-image__text">
            <span className="trainer-remote-image__label">{labels.load}</span>
            {host ? <span className="trainer-remote-image__host">{host}</span> : null}
            {cleanAlt ? <span className="trainer-remote-image__alt">{cleanAlt}</span> : null}
          </span>
        </button>
      </figure>
    );
  }

  const zoomHint = messageRichContentCopy(language, "点击放大查看");
  const figureLabel = cleanAlt || messageRichContentCopy(language, "配图");

  return (
    <>
      <figure className="message-rich-image" data-rich-image="true">
        <button
          type="button"
          className="message-rich-image__trigger"
          aria-label={`${figureLabel} · ${zoomHint}`}
          onClick={() => setZoomed(true)}
        >
          <img
            className="message-rich-image__img"
            src={cleanSrc}
            alt={cleanAlt}
            loading="lazy"
            onError={() => setFailed(true)}
          />
        </button>
        {cleanAlt ? (
          <figcaption className="message-rich-image__caption">{cleanAlt}</figcaption>
        ) : null}
      </figure>
      {zoomed ? (
        <ImageLightbox
          src={cleanSrc}
          alt={cleanAlt}
          language={language}
          onClose={() => setZoomed(false)}
        />
      ) : null}
    </>
  );
}

export function MessageImageGallery({
  previews,
  language,
}: {
  previews?: Array<{ id: string; name?: string; mimeType: string; dataUrl: string }>;
  language: ComposerLanguage;
}) {
  const [active, setActive] = useState<{ src: string; alt?: string } | null>(null);
  const [failedIds, setFailedIds] = useState<Set<string>>(() => new Set());
  // Attachments are the learner's own files: only a local image address
  // belongs here, and nothing in the gallery ever fetches from another site.
  const safePreviews = (previews ?? []).filter(
    (item) => classifyImageUrl(markdownUrlTransform(item.dataUrl, "src")) === "local",
  );
  if (safePreviews.length === 0) return null;
  const zoomHint = messageRichContentCopy(language, "点击放大查看");
  const errorLabel = messageRichContentCopy(language, "图片加载失败");
  return (
    <>
      <div className="message-attachment-gallery" data-image-attachment-gallery="true">
        {safePreviews.map((item) => {
          const label = item.name?.trim() || messageRichContentCopy(language, "配图");
          if (failedIds.has(item.id)) {
            return (
              <span key={item.id} className="message-attachment-gallery__error" data-image-attachment-error="true" title={label}>
                {errorLabel}
              </span>
            );
          }
          return (
            <button
              key={item.id}
              type="button"
              className="message-attachment-gallery__thumb"
              aria-label={`${label} · ${zoomHint}`}
              onClick={() => setActive({ src: item.dataUrl, alt: label })}
            >
              <img
                className="message-attachment-gallery__img"
                src={item.dataUrl}
                alt={label}
                loading="lazy"
                onError={() => setFailedIds((prev) => new Set(prev).add(item.id))}
              />
            </button>
          );
        })}
      </div>
      {active ? (
        <ImageLightbox src={active.src} alt={active.alt} language={language} onClose={() => setActive(null)} />
      ) : null}
    </>
  );
}

function markdownComponents(language: ComposerLanguage, openFile: OpenFileReference | undefined): Components {
  const copy = labels(language);
  return {
    img({ src, alt }) {
      const cleanSrc = markdownUrlTransform(src ?? "", "src");
      // The image state belongs to one address. React reuses an element that
      // stays in the same place, so a streamed reply that swaps the address
      // would keep the old failure ("this image is broken") and, worse, would
      // load a new remote address the learner never asked for. The key makes
      // a new address a new image.
      return (
        <RichMarkdownImage key={cleanSrc || src || ""} src={src} alt={alt} language={language} />
      );
    },
    blockquote({ node, children, ...props }) {
      const callout = stripLeadingCalloutMarker(children);
      if (callout) {
        const calloutTitle = calloutLabel(language, callout.kind);
        return (
          <aside
            className={`message-callout message-callout--${callout.kind}`}
            data-callout={callout.kind}
          >
            <div className="message-callout__header">{calloutTitle}</div>
            <div className="message-callout__body">{callout.strippedChildren}</div>
          </aside>
        );
      }
      return <blockquote {...props}>{children}</blockquote>;
    },
    // 处理代码元素 - 区分行内代码和代码块
    code({ className, children }) {
      const kind = useContext(CodeContext);
      const rawText = String(children ?? "");
      const value = rawText.replace(/\n$/, "");
      const match = /language-([A-Za-z0-9_+#.-]+)/.exec(className || "");
      const languageId = match ? match[1] : "";

      // 围栏/缩进代码块总位于 <pre> 内部；跨多行换行的反引号行内代码不在 <pre> 内
      const isInline = kind === "inline" && !languageId;

      if (isInline) {
        return (
          <InlineCode language={language} onOpen={openFile}>
            {value}
          </InlineCode>
        );
      }

      // Mermaid 图表
      if (languageId.toLowerCase() === "mermaid") {
        const summaryLabel = value.includes("mindmap") ? copy.mindmap : copy.diagram;
        return (
          <MermaidBlock
            chart={value}
            errorLabel={copy.renderError}
            summaryLabel={summaryLabel}
            loadingLabel={copy.loading}
            streaming={kind === "streaming"}
          />
        );
      }

      // 代码块
      return (
        <RichCodeBlock
          code={value}
          languageId={languageId}
          language={language}
          streaming={kind === "streaming"}
        />
      );
    },
    a({ node, children, href, ...props }) {
      const safeHref = typeof href === "string" ? href.trim() : "";
      if (!safeHref) {
        return <span className="message-markdown__dead-link">{children}</span>;
      }
      // External links leave the webview instead of replacing Trainer.
      return (
        <a {...props} href={safeHref} target="_blank" rel="noopener noreferrer">
          {children}
        </a>
      );
    },
    p({ node, children, ...props }) {
      return openFile ? <p {...props}>{linkifyChildren(children, language, openFile)}</p> : <p {...props}>{children}</p>;
    },
    li({ node, children, ...props }) {
      return openFile ? <li {...props}>{linkifyChildren(children, language, openFile)}</li> : <li {...props}>{children}</li>;
    },
    // 处理 pre 元素 - 防止嵌套问题，并向子级 code 传递块级上下文
    pre({ node, children }) {
      const liveStream = useContext(StreamingEndContext);
      const isTail =
        liveStream !== null &&
        liveStream.unclosedTailFence &&
        (node?.position?.end.offset ?? 0) >= liveStream.end;
      return <CodeContext.Provider value={isTail ? "streaming" : "block"}>{children}</CodeContext.Provider>;
    },
    table({ node, children, ...props }) {
      const tableId = useId();
      const context = node
        ? richTableContext(
            node,
            tableId,
            copy.table,
            messageRichContentCopy(language, "列"),
          )
        : undefined;
      return (
        <div className="message-render-block message-render-block--table">
          <div className="message-table-wrap">
            <RichTableContext.Provider value={context}>
              <table
                {...props}
                aria-label={copy.table}
                data-rich-table="true"
                data-column-count={context?.headerByOffset.size ?? 0}
              >
                <caption className="sr-only">{copy.table}</caption>
                {children}
              </table>
            </RichTableContext.Provider>
          </div>
        </div>
      );
    },
    th({ node, children, ...props }) {
      const context = useContext(RichTableContext);
      const column = context?.headerByOffset.get(elementOffset(node) ?? -1);
      return (
        <th
          {...props}
          id={column?.id}
          scope="col"
          data-column-index={column ? column.index + 1 : undefined}
          data-column-label={column?.label}
        >
          {openFile ? linkifyChildren(children, language, openFile) : children}
        </th>
      );
    },
    td({ node, children, ...props }) {
      const context = useContext(RichTableContext);
      const column = context?.cellByOffset.get(elementOffset(node) ?? -1);
      return (
        <td
          {...props}
          headers={column?.id}
          data-column-index={column ? column.index + 1 : undefined}
          data-column-label={column?.label}
        >
          {openFile ? linkifyChildren(children, language, openFile) : children}
        </td>
      );
    },
  };
}

const RichMarkdownRenderer = memo(function RichMarkdownRenderer({
  body,
  language,
  streaming = false,
}: {
  body: string;
  language: ComposerLanguage;
  /** Live tail of a streaming reply: long growing code blocks stay unhighlighted. */
  streaming?: boolean;
}) {
  const [plugins, setPlugins] = useState<MarkdownPluginBundle | undefined>(
    () => resolvedMarkdownPlugins,
  );
  const [pluginError, setPluginError] = useState(false);
  /** Bumped by the retry button: the load effect runs again from scratch. */
  const [loadAttempt, setLoadAttempt] = useState(0);
  const copy = labels(language);
  const openFile = useOpenFileReference();
  const components = useMemo(() => markdownComponents(language, openFile), [language, openFile]);
  const streamingContext = useMemo(
    () => (streaming ? { end: body.trimEnd().length, unclosedTailFence: inspectTailCodeFence(body).inFence } : null),
    [body, streaming],
  );

  useEffect(() => {
    if (plugins) {
      return undefined;
    }
    let cancelled = false;
    void loadMarkdownPlugins().then(
      (nextPlugins) => {
        if (!cancelled) {
          setPlugins(nextPlugins);
        }
      },
      () => {
        if (!cancelled) {
          setPluginError(true);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [plugins, loadAttempt]);

  if (pluginError) {
    return (
      <MarkdownPluginError
        language={language}
        onRetry={() => {
          resetMarkdownPlugins();
          setPluginError(false);
          setLoadAttempt((attempt) => attempt + 1);
        }}
      />
    );
  }

  if (!plugins) {
    // 懒加载插件就绪前绝不渲染原始正文：模型回复常含 \( \) / \[ \] 公式，
    // 纯文本瞬态会把原始反斜杠直接闪给学习者（窄侧栏下尤其刺眼）。
    return (
      <div className="message-markdown message-markdown--loading" data-markdown-loading="true">
        <p className="template-metadata">{copy.loading}</p>
      </div>
    );
  }

  const MarkdownRoot = plugins.ReactMarkdown;
  return (
    <StreamingEndContext.Provider value={streamingContext}>
      <MarkdownRoot
        urlTransform={markdownUrlTransform}
        rehypePlugins={[
          [plugins.rehypeKatex, { throwOnError: false, strict: "ignore", errorColor: "var(--fg-1)" }],
          rehypeChatScripts,
        ]}
        remarkPlugins={[[plugins.remarkGfm, { singleTilde: false }], remarkExplicitBreaks, plugins.remarkMath]}
        components={components}
      >
        {body}
      </MarkdownRoot>
    </StreamingEndContext.Provider>
  );
});

interface MessageRichContentProps {
  body: string;
  language: ComposerLanguage;
  streaming?: boolean;
}

function MessageRichContentImpl({
  body: rawBody,
  language,
  streaming = false,
}: MessageRichContentProps) {
  // Lists, fenced code and reference definitions can span blank lines. Keep
  // one document, and let React coalesce pending updates during a fast stream.
  const deferredBody = useDeferredValue(rawBody);
  const source = streaming ? deferredBody : rawBody;
  const body = useMemo(() => prepareCoachMarkdown(source, { streaming }), [source, streaming]);
  return (
    <div className={`message-markdown ${language === "zh-CN" ? "is-zh" : "is-en"} ${streaming ? "is-streaming" : ""}`}>
      <Suspense fallback={<MarkdownLoading language={language} />}>
        <RichMarkdownRenderer body={body} language={language} streaming={streaming} />
      </Suspense>
    </div>
  );
}

export const MessageRichContent = memo(MessageRichContentImpl);
