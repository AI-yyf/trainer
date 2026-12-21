import { useEffect, useMemo, useRef, useState } from "react";

import { parseAsync, renderDocument, type Options as DocxPreviewOptions } from "docx-preview";
import mammoth from "mammoth";

import { sanitizePreviewHtml } from "../../lib/htmlSanitizer";
import { withPreviewSidecarTokenHeaders } from "../../lib/browserPreviewAdapter";
import { docxPreviewCopy, docxPreviewFailedCopy } from "../../lib/i18n/segments/docxPreviewCopy";
import type { ComposerLanguage } from "../../lib/types";

function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url, typeof window !== "undefined" ? window.location.href : "http://127.0.0.1");
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

const SAFE_HEX_CHAR_PATTERN = /^[0-9a-fA-F]{1,6}$/;
const UNSAFE_VML_ATTR_PATTERN = /^(?:on.*|style|src|srcdoc|href|xlink:href)$/i;
const UNSAFE_CSS_OR_ATTR_VALUE_PATTERN = /(?:url\s*\(|expression\s*\(|(?:javascript|vbscript|data)\s*:|\\)/i;

/**
 * Create a staging container inside an inert HTMLDocument (`defaultView === null`)
 * so untrusted DOCX markup never enters the live browsing context before sanitization.
 */
export function createInertDocxStagingContainer(hostDoc: Document = document): HTMLDivElement {
  const createHtmlDoc = hostDoc.implementation?.createHTMLDocument;
  if (typeof createHtmlDoc !== "function") {
    throw new Error("Inert HTMLDocument staging is unavailable.");
  }
  const inertDoc = createHtmlDoc.call(hostDoc.implementation, "");
  return inertDoc.createElement("div");
}

function isSafeEmbeddedDataUrl(value: unknown): value is string {
  return typeof value === "string" && /^data:(?:image\/(?:png|jpeg|jpg|gif|webp|bmp)|font\/|application\/font-)/i.test(value.trim());
}

/**
 * Neutralize pre-sanitization DOM/XSS/network sinks inside a parsed `docx-preview`
 * `WordDocument` AST before `renderDocument()` constructs any DOM nodes.
 *
 * `docx-preview`'s `renderDocument` constructs `HtmlRenderer(window.document)`, where
 * `<w:sym w:char>` is interpolated into `span.innerHTML = '&#x' + elem.char + ';'`
 * and VML attributes are copied directly onto SVG elements prior to container append.
 */
export function sanitizeParsedDocxDocument(doc: unknown): void {
  if (!doc || typeof doc !== "object") {
    return;
  }
  const docRecord = doc as Record<string, unknown>;
  for (const loaderKey of ["loadDocumentImage", "loadNumberingImage", "loadFont"] as const) {
    const original = docRecord[loaderKey];
    if (typeof original === "function") {
      docRecord[loaderKey] = async (...args: unknown[]): Promise<string> => {
        const resolved = await (original as (...innerArgs: unknown[]) => Promise<unknown>).apply(docRecord, args);
        return isSafeEmbeddedDataUrl(resolved) ? resolved : "";
      };
    }
  }

  const visited = new WeakSet<object>();
  const walk = (value: unknown): void => {
    if (!value || typeof value !== "object") {
      return;
    }
    if (visited.has(value)) {
      return;
    }
    visited.add(value);
    if (Array.isArray(value)) {
      for (const item of value) {
        walk(item);
      }
      return;
    }
    const node = value as Record<string, unknown>;
    if (node.type === "symbol") {
      const rawChar = typeof node.char === "string" ? node.char.trim() : "";
      if (SAFE_HEX_CHAR_PATTERN.test(rawChar)) {
        node.char = rawChar;
      } else {
        node.type = "text";
        node.text = "";
        delete node.char;
      }
    } else if (node.type === "altChunk") {
      node.type = "text";
      node.text = "";
    } else if (node.type === "vmlElement" || node.type === "vmlPicture") {
      if (node.attrs && typeof node.attrs === "object" && !Array.isArray(node.attrs)) {
        const attrs = node.attrs as Record<string, unknown>;
        for (const attrKey of Object.keys(attrs)) {
          const attrValue = attrs[attrKey];
          if (
            UNSAFE_VML_ATTR_PATTERN.test(attrKey) ||
            (typeof attrValue === "string" && UNSAFE_CSS_OR_ATTR_VALUE_PATTERN.test(attrValue))
          ) {
            delete attrs[attrKey];
          }
        }
      }
      if ("cssStyleText" in node) {
        node.cssStyleText = "";
      }
      if ("imageHref" in node) {
        delete node.imageHref;
      }
    }
    // `docx-preview`'s `renderStyleValues()` treats `$`-prefixed cssStyle keys
    // as raw `element.setAttribute(key.slice(1), value)` calls and passes all
    // other keys directly to `element.style[k]`. Scrub both before rendering.
    for (const styleMapKey of ["cssStyle", "values"] as const) {
      const styleMap = node[styleMapKey];
      if (styleMap && typeof styleMap === "object" && !Array.isArray(styleMap)) {
        const styleRecord = styleMap as Record<string, unknown>;
        for (const k of Object.keys(styleRecord)) {
          const v = styleRecord[k];
          if (k.startsWith("$") || (typeof v === "string" && UNSAFE_CSS_OR_ATTR_VALUE_PATTERN.test(v))) {
            delete styleRecord[k];
          }
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (key === "_package" || key === "_parser") {
        continue;
      }
      walk(node[key]);
    }
  };

  walk(docRecord);
}

export async function renderDocxToSanitizedHtml(
  arrayBuffer: ArrayBuffer,
  options: { compact?: boolean; hostDocument?: Document } = {},
): Promise<string> {
  const docxOptions: Partial<DocxPreviewOptions> = {
    className: "docx-preview__docx",
    inWrapper: true,
    breakPages: true,
    ignoreWidth: options.compact === true,
    ignoreHeight: false,
    ignoreFonts: true,
    renderHeaders: true,
    renderFooters: true,
    renderFootnotes: true,
    renderEndnotes: true,
    renderAltChunks: false,
    useBase64URL: true,
  };
  const parsedDoc = await parseAsync(arrayBuffer, docxOptions);
  sanitizeParsedDocxDocument(parsedDoc);
  const staging = createInertDocxStagingContainer(options.hostDocument ?? document);
  await renderDocument(parsedDoc, staging, staging, docxOptions);
  return sanitizePreviewHtml(staging.innerHTML);
}

export interface DocxPreviewContentProps {
  src: string;
  title: string;
  /** The status line and the failure hint are learner-visible, so they follow the learner's language. */
  language: ComposerLanguage;
  className?: string;
  compact?: boolean;
}

type DocxPreviewStatus = "idle" | "loading" | "ready" | "fallback" | "error";

function formatStatus(
  status: DocxPreviewStatus,
  error: string | null,
  language: ComposerLanguage,
): string {
  const copy = docxPreviewCopy(language);
  if (status === "loading") {
    return copy.rendering;
  }
  if (status === "ready") {
    return copy.ready;
  }
  if (status === "fallback") {
    return copy.converted;
  }
  if (status === "error") {
    return docxPreviewFailedCopy(language, error);
  }
  return copy.preparing;
}

export default function DocxPreviewContent({
  src,
  title,
  language,
  className,
  compact = false,
}: DocxPreviewContentProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<DocxPreviewStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [fallbackHtml, setFallbackHtml] = useState<string | null>(null);

  const statusText = useMemo(() => formatStatus(status, error, language), [status, error, language]);

  useEffect(() => {
    let cancelled = false;
    const previewContainer = containerRef.current;
    setStatus("loading");
    setError(null);
    setFallbackHtml(null);

    if (!previewContainer) {
      return undefined;
    }
    const docxContainer = previewContainer as HTMLDivElement;

    async function renderDocx(): Promise<void> {
      let arrayBuffer: ArrayBuffer | undefined;
      try {
        const response = isLoopbackUrl(src)
          ? await fetch(src, { headers: withPreviewSidecarTokenHeaders() })
          : await fetch(src);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        arrayBuffer = await response.arrayBuffer();
        if (cancelled) {
          return;
        }

        // Parse, neutralize pre-sanitization sinks, render into an inert
        // HTMLDocument staging node, and fail-closed through the sanitizer
        // before anything touches the live preview container.
        const sanitized = await renderDocxToSanitizedHtml(arrayBuffer, { compact });
        if (cancelled) {
          return;
        }
        docxContainer.innerHTML = sanitized;
        if (!sanitized.trim()) {
          setStatus("error");
          setError("Safe DOCX preview unavailable (unsanitized HTML was not shown)");
          return;
        }
        setStatus("ready");
      } catch (renderError) {
        if (cancelled) {
          return;
        }
        const renderErrorMessage =
          renderError instanceof Error ? renderError.message : String(renderError);
        try {
          if (!arrayBuffer) {
            throw new Error(renderErrorMessage);
          }
          const result = await mammoth.convertToHtml({ arrayBuffer });
          if (cancelled) {
            return;
          }
          const sanitizedFallback = sanitizePreviewHtml(result.value ?? "");
          if (!sanitizedFallback.trim()) {
            docxContainer.innerHTML = "";
            setFallbackHtml(null);
            setStatus("error");
            setError("Safe DOCX preview unavailable (empty or unsanitized HTML was not shown)");
            return;
          }
          docxContainer.innerHTML = "";
          setFallbackHtml(sanitizedFallback);
          setStatus("fallback");
          setError(null);
        } catch (fallbackError) {
          if (cancelled) {
            return;
          }
          const fallbackErrorMessage =
            fallbackError instanceof Error ? fallbackError.message : String(fallbackError);
          setStatus("error");
          setError(fallbackErrorMessage || renderErrorMessage);
        }
      }
    }

    void renderDocx();

    return () => {
      cancelled = true;
      docxContainer.innerHTML = "";
    };
  }, [compact, src]);

  return (
    <div className={`docx-preview ${compact ? "docx-preview--compact" : ""} ${className ?? ""}`.trim()}>
      <div className="docx-preview__frame">
        {fallbackHtml ? (
          <div
            className="docx-preview__fallback-html"
            dangerouslySetInnerHTML={{ __html: fallbackHtml }}
          />
        ) : null}
        <div
          className="docx-preview__document"
          ref={containerRef}
          hidden={Boolean(fallbackHtml)}
        />
      </div>
      <div className="docx-preview__footer">
        <span>{title}</span>
        <span>{statusText}</span>
      </div>
      {status === "error" ? (
        <div className="docx-preview__status docx-preview__status--error">
          {docxPreviewCopy(language).openSourceHint}
        </div>
      ) : null}
    </div>
  );
}
