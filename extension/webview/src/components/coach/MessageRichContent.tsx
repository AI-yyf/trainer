import type { Element } from "hast";
import type { Break, Parent, Root, Text } from "mdast";
import { cloneElement,createContext,Fragment,isValidElement,memo,Suspense,useContext,useEffect,useId,useMemo,useState,type ReactNode } from "react";

import { normalizeLatexDelimiters } from "../../../../../shared/src/latexDelimiters";
import {
  describeFileReference,
  fileReferenceTitle,
  parseInlineFileReference,
  splitFileReferences,
  type FileReference,
} from "../../../../../shared/src/fileReference";
import { messageRichContentCopy } from "../../lib/i18n/segments/messageRichContentCopy";
import { rehypeChatScripts } from "../../lib/rehypeChatScripts";
import { classifyImageUrl,describeRemoteImageHost,remoteImageLabels } from "../../lib/remoteImages";
import type { ComposerLanguage } from "../../lib/types";
import { MermaidBlock } from "./MermaidBlock";
import { RichCodeBlock } from "./RichCodeBlock";
import { resolveCodeBlockCopy } from "./codeBlockCopy";

type OpenFileReference = (reference: FileReference) => void;

export const FileReferenceOpenContext = createContext<OpenFileReference | undefined>(undefined);

export function useOpenFileReference(): OpenFileReference | undefined {
  return useContext(FileReferenceOpenContext);
}

function remarkChatBreaks() {
  return (tree: Root): void => {
    const visit = (node: Root | Parent): void => {
      const children = node.children;
      if (!Array.isArray(children)) return;
      const next: Parent["children"] = [];
      for (const child of children) {
        if (child.type === "text" && child.value.includes("\n")) {
          const parts = child.value.split("\n");
          for (const [index, part] of parts.entries()) {
            if (index > 0) next.push({ type: "break" } as Break);
            if (part) next.push({ ...(child as Text), value: part });
          }
          continue;
        }
        visit(child as Parent);
        next.push(child);
      }
      node.children = next;
    };
    visit(tree);
  };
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

let resolvedMarkdownPlugins: MarkdownPluginBundle | undefined;
let markdownPluginsPromise: Promise<MarkdownPluginBundle> | undefined;

export async function loadMarkdownPlugins(): Promise<MarkdownPluginBundle> {
  if (resolvedMarkdownPlugins) {
    return resolvedMarkdownPlugins;
  }
  markdownPluginsPromise ??= Promise.all([
    import("react-markdown"),
    import("katex/contrib/mhchem"),
    import("rehype-katex"),
    import("remark-gfm"),
    import("remark-math"),
  ]).then(([reactMarkdownMod, , rehypeKatex, remarkGfm, remarkMath]) => {
    const bundle: MarkdownPluginBundle = {
      ReactMarkdown: reactMarkdownMod.default,
      rehypeKatex: rehypeKatex.default,
      remarkGfm: remarkGfm.default,
      remarkMath: remarkMath.default,
    };
    resolvedMarkdownPlugins = bundle;
    return bundle;
  });
  return markdownPluginsPromise;
}

if (typeof window !== "undefined") {
  void loadMarkdownPlugins();
}

type CalloutKind = "note" | "tip" | "important" | "warning" | "caution";

const CALLOUT_LABELS: Record<ComposerLanguage, Record<CalloutKind, string>> = {
  "zh-CN": { note: "说明", tip: "提示", important: "重点", warning: "注意", caution: "警示" },
  "en-US": { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" },
  "es-ES": { note: "Nota", tip: "Consejo", important: "Importante", warning: "Advertencia", caution: "Precaución" },
  "fr-FR": { note: "Note", tip: "Astuce", important: "Important", warning: "Attention", caution: "Prudence" },
  "de-DE": { note: "Hinweis", tip: "Tipp", important: "Wichtig", warning: "Warnung", caution: "Vorsicht" },
  "ja-JP": { note: "補足", tip: "ヒント", important: "重要", warning: "注意", caution: "警告" },
  "ko-KR": { note: "참고", tip: "팁", important: "중요", warning: "주의", caution: "경고" },
  "pt-BR": { note: "Nota", tip: "Dica", important: "Importante", warning: "Aviso", caution: "Cuidado" },
};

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
  const value = String(children ?? "");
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
  /^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

/**
 * Sanitize markdown href/src URLs so generated SVG/PNG data URIs and localhost
 * image routes render safely while scriptable/HTML data URLs stay blocked.
 */
export function markdownUrlTransform(url: string, key?: string): string {
  const raw = String(url ?? "").trim();
  if (!raw) {
    return "";
  }
  const lower = raw.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("trainer-image://")
  ) {
    return "";
  }
  if (lower.startsWith("data:")) {
    if (key && key !== "src") {
      return "";
    }
    return SAFE_IMAGE_DATA_URL_RE.test(raw) ? raw : "";
  }
  if (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("vscode-resource:") ||
    lower.startsWith("vscode-webview-resource:") ||
    lower.startsWith("blob:")
  ) {
    return raw;
  }
  if (key !== "src") {
    if (
      lower.startsWith("mailto:") ||
      raw.startsWith("#") ||
      raw.startsWith("/")
    ) {
      return raw;
    }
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
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="message-image-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={alt || messageRichContentCopy(language, "配图")}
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
  // lib/remoteImages.ts); this resets with the address, never persists.
  const [loadRemote, setLoadRemote] = useState(false);
  const cleanSrc = markdownUrlTransform(src ?? "", "src");
  const cleanAlt = String(alt ?? "").trim();
  const sourceKind = classifyImageUrl(cleanSrc);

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
  // Attachments are the learner's own files: only a local image address
  // belongs here, and nothing in the gallery ever fetches from another site.
  const safePreviews = (previews ?? []).filter(
    (item) => classifyImageUrl(markdownUrlTransform(item.dataUrl, "src")) === "local",
  );
  if (safePreviews.length === 0) {
    return null;
  }
  const zoomHint = messageRichContentCopy(language, "点击放大查看");
  return (
    <>
      <div className="message-attachment-gallery" data-image-attachment-gallery="true">
        {safePreviews.map((item) => {
          const label = item.name?.trim() || messageRichContentCopy(language, "配图");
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
              />
            </button>
          );
        })}
      </div>
      {active ? (
        <ImageLightbox
          src={active.src}
          alt={active.alt}
          language={language}
          onClose={() => setActive(null)}
        />
      ) : null}
    </>
  );
}

function RichMarkdownRenderer({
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
  const copy = labels(language);
  const openFile = useOpenFileReference();

  useEffect(() => {
    if (plugins) {
      return undefined;
    }
    let cancelled = false;
    void loadMarkdownPlugins().then((nextPlugins) => {
      if (!cancelled) {
        setPlugins(nextPlugins);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [plugins]);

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
    <MarkdownRoot
      urlTransform={markdownUrlTransform}
      rehypePlugins={[
        [
          plugins.rehypeKatex,
          {
            throwOnError: false,
            strict: "ignore",
            errorColor: "var(--fg-1)",
          },
        ],
        rehypeChatScripts,
      ]}
      remarkPlugins={[[plugins.remarkGfm, { singleTilde: false }], remarkChatBreaks, plugins.remarkMath]}
      components={{
        img({ src, alt }) {
          return <RichMarkdownImage src={src} alt={alt} language={language} />;
        },
        blockquote({ node, children, ...props }) {
          const callout = stripLeadingCalloutMarker(children);
          if (callout) {
            const calloutTitle =
              (CALLOUT_LABELS[language] ?? CALLOUT_LABELS["en-US"])[callout.kind];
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
        code({ node, className, children }) {
          const rawText = String(children ?? "");
          const value = rawText.replace(/\n$/, "");
          const match = /language-([A-Za-z0-9_+#.-]+)/.exec(className || "");
          const languageId = match ? match[1] : "";
          const spansMultipleSourceLines = Boolean(
            node?.position && node.position.start.line !== node.position.end.line,
          );

          // 围栏代码块在 AST 中带有末尾换行且跨越多行源码，即使只有 1 行且无语言标签也必须渲染为代码块
          const isInline = !languageId && !rawText.includes("\n") && !spansMultipleSourceLines;

          if (isInline) {
            return (
              <InlineCode language={language} onOpen={openFile}>
                {value}
              </InlineCode>
            );
          }

          // Mermaid 图表
          if (languageId === "mermaid") {
            const summaryLabel = value.includes("mindmap") ? copy.mindmap : copy.diagram;
            return (
              <MermaidBlock
                chart={value}
                errorLabel={copy.renderError}
                summaryLabel={summaryLabel}
                loadingLabel={copy.loading}
              />
            );
          }

          // 代码块
          return (
            <RichCodeBlock
              code={value}
              languageId={languageId}
              language={language}
              streaming={streaming}
            />
          );
        },
        a({ node, children, href, ...props }) {
          // External links leave the webview instead of replacing Trainer.
          return (
            <a
              {...props}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
            >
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
        // 处理 pre 元素 - 防止嵌套问题
        pre({ children }) {
          // pre 元素的内容应该由 code 组件处理
          // 这里直接返回 children，避免额外的 pre 嵌套
          return <>{children}</>;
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
      }}
    >
      {body}
    </MarkdownRoot>
  );
}

interface MessageRichContentProps {
  body: string;
  language: ComposerLanguage;
  streaming?: boolean;
}

/**
 * While streaming, only the tail after the last completed markdown block
 * (paragraph boundary, closed code fence, or closed math block) changes from
 * frame to frame. Splitting there lets completed blocks render through
 * memoized components — one parse per block for the whole stream instead of a
 * full-document re-parse per frame (O(n²) over long replies).
 */
function splitStreamingBody(body: string): { stableBlocks: string[]; tail: string } {
  const lines = body.split("\n");
  let inFence = false;
  let fence = "";
  let inMath = false;
  let blockStart = 0;
  let lastStableLine = -1;
  const stableBlocks: string[] = [];

  const pushBlock = (from: number, toInclusive: number) => {
    const chunk = lines.slice(from, toInclusive + 1).join("\n").trim();
    if (chunk) {
      stableBlocks.push(chunk);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (inFence) {
      if (trimmed.startsWith(fence)) {
        inFence = false;
        pushBlock(blockStart, i);
        lastStableLine = i;
        blockStart = i + 1;
      }
      continue;
    }
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      // Flush any prose preceding the code fence before starting the fence block.
      if (i > blockStart) {
        pushBlock(blockStart, i - 1);
        lastStableLine = i - 1;
      }
      blockStart = i;
      inFence = true;
      fence = trimmed.slice(0, 3);
      continue;
    }
    if (trimmed === "$$") {
      if (inMath) {
        inMath = false;
        pushBlock(blockStart, i);
        lastStableLine = i;
        blockStart = i + 1;
      } else {
        if (i > blockStart) {
          pushBlock(blockStart, i - 1);
          lastStableLine = i - 1;
        }
        blockStart = i;
        inMath = true;
      }
      continue;
    }
    if (inMath) {
      continue;
    }
    if (trimmed === "") {
      if (i > blockStart) {
        pushBlock(blockStart, i - 1);
        lastStableLine = i - 1;
      }
      blockStart = i + 1;
    }
  }
  if (lastStableLine < 0) {
    return { stableBlocks: [], tail: body };
  }
  const tail = lines.slice(lastStableLine + 1).join("\n");
  return { stableBlocks, tail };
}

const StreamedStableBlock = memo(function StreamedStableBlock({
  body,
  language,
}: {
  body: string;
  language: ComposerLanguage;
}) {
  return <RichMarkdownRenderer body={body} language={language} />;
});

function MessageRichContentImpl({
  body: rawBody,
  language,
  streaming = false,
}: MessageRichContentProps) {
  // Coach replies may carry LaTeX in \[ \] / \( \) delimiters that
  // remark-math cannot parse; normalize outside code fences/spans.
  const body = useMemo(() => normalizeLatexDelimiters(rawBody), [rawBody]);
  // Split per frame: cheap line scan keeps completed blocks byte-stable so
  // their memoized renderers never re-parse.
  const split = useMemo(
    () => (streaming ? splitStreamingBody(body) : null),
    [body, streaming],
  );
  const content = (
    <div
      className={`message-markdown ${language === "zh-CN" ? "is-zh" : "is-en"} ${
        streaming ? "is-streaming" : ""
      }`}
    >
      {split ? (
        <>
          {split.stableBlocks.map((block, index) => (
            <StreamedStableBlock key={index} body={block} language={language} />
          ))}
          <Suspense fallback={<MarkdownLoading language={language} />}>
            <RichMarkdownRenderer body={split.tail} language={language} streaming />
          </Suspense>
        </>
      ) : (
        <Suspense fallback={<MarkdownLoading language={language} />}>
          <RichMarkdownRenderer body={body} language={language} />
        </Suspense>
      )}
    </div>
  );
  return content;
}

export const MessageRichContent = memo(MessageRichContentImpl);
