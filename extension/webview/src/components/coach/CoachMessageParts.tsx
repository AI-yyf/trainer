import { lazy, Suspense, useId, useState } from "react";
import { sanitizeErrorSurface, sanitizeErrorSurfaceText } from "../../../../../shared/src/errorSurfaceSanitizer";
import { isLazyBlobPointer } from "../../../../../shared/src/lazyBlob";
import { isDocxPreviewPath } from "../../../../../shared/src/resourceOpen";
import { type CitationPart, type TrainerMessagePart } from "../../../../../shared/src/protocol";
import { resolveCopy } from "../../lib/i18n/copy";
import { statusNextStepPartIndex } from "../../lib/nextStepConfirmation";
import type { ComposerLanguage,ResourceRecord } from "../../lib/types";
import { postMessage } from "../../lib/vscode";

import { coachMessagePartsCopy } from "../../lib/i18n/segments/coachMessagePartsCopy";
import type { DocxPreviewContentProps } from "../preview/DocxPreviewContent";
import { MermaidBlock } from "./MermaidBlock";
import { MessageRichContent } from "./MessageRichContent";
import { RichCodeBlock } from "./RichCodeBlock";
import { CoachThinkingBlock } from "./CoachThinkingBlock";
import { LazyBlobToolResultDetails } from "./LazyBlobToolResultDetails";
import { openCoachTrainingCard } from "./CoachInlineCardStrip";
import { hasCoachToolResultFailure,resolveCoachToolResultCopy } from "./coachToolResultCopy";
import { StructuredTable } from "./parts/StructuredTable";

interface CoachMessagePartsProps {
  parts: TrainerMessagePart[];
  language?: ComposerLanguage;
  /**
   * Turn-level grounding downgrade (DESIGN.md §2.5): this turn's next step is
   * not anchored in the reply/code, so the visible-status next-step line gets
   * a "confirm before acting" marker instead of reading as verified guidance.
   *
   * Single-shot: only the FIRST next-step line renders the badge and note
   * (`statusNextStepPartIndex`); the callers that own the artifact carrier pass
   * `false` so a turn never repeats the marker (`resolveNextStepConfirmationOwner`).
   */
  nextStepRequiresConfirmation?: boolean;
  /** Current library records, used to invalidate stale citations live. */
  resources?: ResourceRecord[];
}

const LazyDocxPreviewContent = lazy(() => import("../preview/DocxPreviewContent"));

/** The protocol's test verdict, as the copy table keys that name it. */
const TEST_RESULT_STATUS_KEYS: Record<"pass" | "fail" | "unknown", string> = {
  pass: "通过",
  fail: "失败",
  unknown: "未知",
};

function DocxPreview({
  fallbackLabel,
  ...props
}: DocxPreviewContentProps & { fallbackLabel: string }) {
  return (
    <Suspense fallback={<div className="docx-preview__status">{fallbackLabel}</div>}>
      <LazyDocxPreviewContent {...props} />
    </Suspense>
  );
}

function copy(
  language: ComposerLanguage,
  key: string,
): string {
  return coachMessagePartsCopy(language, key);
}


function inferCodeLanguage(path: string | undefined, fallback?: string): string | undefined {
  const normalizedFallback = fallback?.trim();
  if (normalizedFallback) {
    return normalizedFallback;
  }

  const extension = path?.split(".").pop()?.trim().toLowerCase();
  if (!extension) {
    return undefined;
  }

  switch (extension) {
    case "ts":
    case "tsx":
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
    case "py":
    case "json":
    case "md":
    case "yaml":
    case "yml":
    case "html":
    case "css":
    case "scss":
    case "sh":
    case "sql":
    case "xml":
      return extension;
    default:
      return undefined;
  }
}

function mathMarkdown(tex: string, display: boolean): string {
  return display ? `$$\n${tex}\n$$` : `$${tex}$`;
}

function coachVisibleStatusLabel(
  status: "working" | "done" | "blocked" | "degraded",
  language: ComposerLanguage,
): string {
  switch (status) {
    case "working":
      return copy(language, "核对中");
    case "blocked":
      return copy(language, "受阻");
    case "degraded":
      return copy(language, "已降级");
    default:
      return copy(language, "已核对");
  }
}

function coachVisibleStatusHeading(
  status: "working" | "done" | "blocked" | "degraded",
  language: ComposerLanguage,
): string {
  switch (status) {
    case "working":
      return copy(language, "教练正在核对");
    case "blocked":
      return copy(language, "教练检查受阻");
    case "degraded":
      return copy(language, "教练已安全降级");
    default:
      return copy(language, "教练已核对");
  }
}


function citationStartLine(part: CitationPart): number | undefined {
  const raw = part.referenceOrigin === "research_brief" ? part.location?.line_start
    : part.location?.start_line ?? part.location?.startLine;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
}

export function citationPageNumber(part: CitationPart): number | undefined {
  const rawLoc = part.location?.page ?? part.location?.page_number ?? part.location?.pageNumber;
  if (typeof rawLoc === "number" && Number.isFinite(rawLoc) && rawLoc >= 1) {
    return Math.trunc(rawLoc);
  }
  if (typeof rawLoc === "string" && /^\d+$/.test(rawLoc.trim())) {
    const parsed = Number(rawLoc.trim());
    if (Number.isInteger(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  if (typeof part.displayLocation === "string") {
    const match = /(?:^|\b)p\.?\s*(\d+)\b|第\s*(\d+)\s*页/i.exec(part.displayLocation);
    const digits = match?.[1] ?? match?.[2];
    if (digits) {
      const parsed = Number(digits);
      if (Number.isInteger(parsed) && parsed >= 1) {
        return parsed;
      }
    }
  }
  return undefined;
}

function openCitationResource(part: CitationPart): void {
  const line = citationStartLine(part);
  const page = citationPageNumber(part);
  const researchCitation = part.referenceOrigin === "research_brief" && part.versionId && part.contentHash && part.snippet && line
    ? { versionId: part.versionId, contentHash: part.contentHash, excerpt: part.snippet,
        lineEnd: typeof part.location?.line_end === "number" ? part.location.line_end : line }
    : undefined;
  postMessage({
    type: "resource/open",
    payload: {
      resourceId: part.resourceId,
      ...(line !== undefined ? { line } : {}),
      ...(page !== undefined ? { page } : {}),
      ...(researchCitation ? { researchCitation } : {}),
    },
  });
}



function safeCitationHttpUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return trimmed;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function compactSourceLabel(source: string | undefined): string | undefined {
  const normalized = source?.trim();
  if (!normalized) {
    return undefined;
  }
  try {
    const url = new URL(normalized);
    return url.hostname.replace(/^www\./, "") || undefined;
  } catch {
    const parts = normalized.split(/[\\/]/).filter(Boolean);
    return parts.pop();
  }
}

function citationLineFromChunk(chunkId: string | undefined): number | undefined {
  if (!chunkId) {
    return undefined;
  }
  const match = /@(\d+)\b/.exec(chunkId);
  if (!match) {
    return undefined;
  }
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

function looksLikeInternalFilesystemPath(value: string): boolean {
  return (
    value.startsWith("/") ||
    value.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(value) ||
    /[\\/]sandboxes[\\/]/i.test(value) ||
    /[\\/]context-[A-Za-z0-9_-]+[\\/]/i.test(value)
  );
}

function isOpaqueInternalAnchor(value: string): boolean {
  return /^(?:#?(?:chunk|block|seg|doc|sha|hash|node|frag|id)[-_][A-Za-z0-9_-]+|[0-9a-f]{12,64})$/i.test(
    value.trim(),
  );
}

function sanitizeCitationSegment(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  let cleaned = raw
    .replace(/¶[^\s·,;()[\]]*/g, "")
    .replace(/\bcitation:[^\s·,;()[\]]+/gi, "")
    .replace(/\brv-[A-Za-z0-9_-]+\b/gi, "")
    .replace(/\b(?:chunk|block|seg|doc|sha|hash)[-_][A-Za-z0-9_-]+\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) {
    return undefined;
  }
  if (/^https?:\/\//i.test(cleaned)) {
    return compactSourceLabel(cleaned);
  }
  if (looksLikeInternalFilesystemPath(cleaned)) {
    cleaned = cleaned.split(/[\\/]/).filter(Boolean).pop() ?? "";
  }
  cleaned = cleaned.replace(/^[·:\s-]+|[·:\s-]+$/g, "").trim();
  if (!cleaned || /^(?:rv-|citation:)/i.test(cleaned) || isOpaqueInternalAnchor(cleaned)) {
    return undefined;
  }
  return cleaned;
}

function fallbackLocationDisplay(location: Record<string, unknown> | undefined): string | undefined {
  if (!location) {
    return undefined;
  }
  const page = location.page ?? location.page_number ?? location.pageNumber;
  if (typeof page === "number" && Number.isFinite(page) && page >= 1) {
    return `p.${Math.trunc(page)}`;
  }
  if (typeof page === "string" && /^\d+$/.test(page.trim())) {
    return `p.${page.trim()}`;
  }
  const timestamp = location.timestamp ?? location.timecode;
  if (typeof timestamp === "string" && timestamp.trim() && !isOpaqueInternalAnchor(timestamp)) {
    return timestamp.trim().slice(0, 24);
  }
  const section = location.section ?? location.heading ?? location.anchor_id ?? location.anchorId;
  if (typeof section === "string") {
    const trimmed = section.trim().replace(/^#+/, "").trim();
    if (trimmed && !isOpaqueInternalAnchor(trimmed)) {
      return `#${trimmed.slice(0, 48)}`;
    }
  }
  return undefined;
}

export function sanitizeCitationDisplay(part: CitationPart): {
  label: string;
  lineSuffix: string;
  tooltip: string;
} {
  const rawTitle = sanitizeCitationSegment(part.title);
  const rawSource = sanitizeCitationSegment(part.source);
  const rawLabel = sanitizeCitationSegment(part.label);
  const rawDisplayLoc =
    sanitizeCitationSegment(part.displayLocation) ??
    sanitizeCitationSegment(fallbackLocationDisplay(part.location));
  const urlHost = compactSourceLabel(part.url);
  const label = rawTitle || rawSource || rawLabel || urlHost || "source";
  const line = citationStartLine(part) ?? citationLineFromChunk(part.chunkId);
  const lineSuffix = rawDisplayLoc && !label.includes(rawDisplayLoc)
    ? ` · ${rawDisplayLoc}`
    : line !== undefined && !part.url && !label.endsWith(`:${line}`)
      ? `:${line}`
      : "";
  const tooltip = part.url
    ? urlHost && !label.toLowerCase().includes(urlHost.toLowerCase())
      ? `${label}${lineSuffix} · ${urlHost}`
      : `${label}${lineSuffix}`
    : `${label}${lineSuffix}`;
  return { label, lineSuffix, tooltip };
}

function CitationPartView({
  part,
  language,
  resources,
}: {
  part: CitationPart;
  language: ComposerLanguage;
  resources?: ResourceRecord[];
}) {
  const { label: title, lineSuffix, tooltip } = sanitizeCitationDisplay(part);
  const accessibleLabel = [copy(language, "打开原文"), `${title}${lineSuffix}`]
    .filter(Boolean)
    .join(" ");
  const currentResource =
    resources && !part.url
      ? resources.find((resource) => resource.id === part.resourceId)
      : undefined;
  const resourceMissing = Boolean(resources && !part.url && !currentResource);
  const currentVersion = currentResource?.versionId?.trim();
  const currentHash = currentResource?.contentHash?.trim();
  const versionChanged = Boolean(
    !resourceMissing &&
      part.versionId &&
      currentVersion &&
      part.versionId !== currentVersion,
  );
  const hashChanged = Boolean(
    !resourceMissing &&
      !versionChanged &&
      part.contentHash &&
      currentHash &&
      part.contentHash !== currentHash,
  );
  const safeUrl = safeCitationHttpUrl(part.url);
  const unsafeUrl = Boolean(part.url?.trim() && !safeUrl);
  const unconfirmedBriefPin = part.referenceOrigin === "research_brief" &&
    (part.versionId !== currentVersion || part.contentHash !== currentHash);
  const invalid = part.stale === true || resourceMissing || versionChanged || hashChanged || unconfirmedBriefPin || unsafeUrl;
  const invalidLabel =
    unsafeUrl || (part.referenceOrigin === "research_brief" && (resourceMissing || !currentVersion || !currentHash))
      ? copy(language, "原文不可用")
      : resourceMissing ? copy(language, "资料已删除") : copy(language, "资料已更新");
  const safeTooltip = invalid ? `${tooltip} · ${invalidLabel}` : tooltip;
  const previewSnippet = typeof part.snippet === "string" ? part.snippet.replace(/\s+/g, " ").trim().slice(0, 220) : "";
  // The hover preview is the only place the quoted text exists for a keyboard
  // or screen-reader learner, so the focusable chip points at it by id.
  const previewId = useId();
  const [alignEnd, setAlignEnd] = useState(false);
  const page = citationPageNumber(part);
  const resolvedHref =
    safeUrl && page !== undefined && !safeUrl.includes("#") && /\.pdf(?:$|[?])/i.test(safeUrl)
      ? `${safeUrl}#page=${page}`
      : safeUrl;
  const updatePopoverAlignment = (el: HTMLElement | null): void => {
    if (!previewSnippet || !el || typeof window === "undefined" || window.innerWidth <= 0) {
      return;
    }
    const rect = el.getBoundingClientRect();
    setAlignEnd(rect.left > window.innerWidth * 0.45);
  };
  const content = (
    <>
      <span className="resource-citation-chip__title">{title}</span>
      {lineSuffix ? <span className="resource-citation-chip__anchor">{lineSuffix}</span> : null}
      {invalid ? null : (
        <span className="resource-citation-chip__arrow" aria-hidden="true">
          ↗
        </span>
      )}
    </>
  );
  return (
    <span
      className={`resource-citation-chip${invalid ? " is-stale" : ""}${previewSnippet ? " has-preview" : ""}`}
      data-citation-part="true"
      data-resource-id={part.resourceId}
      data-reference-origin={part.referenceOrigin}
      data-citation-invalid={invalid ? "true" : undefined}
      data-popover-align={alignEnd ? "end" : undefined}
      title={previewSnippet ? undefined : safeTooltip}
      onMouseEnter={(event) => updatePopoverAlignment(event.currentTarget)}
      onFocus={(event) => updatePopoverAlignment(event.currentTarget)}
    >
      {invalid ? (
        <span className="resource-citation-chip__action is-invalid" aria-disabled="true">
          {content}
        </span>
      ) : resolvedHref ? (
        <a
          className="resource-citation-chip__action"
          href={resolvedHref}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={accessibleLabel}
          aria-describedby={previewSnippet ? previewId : undefined}
        >
          {content}
        </a>
      ) : (
        <button
          className="resource-citation-chip__action"
          type="button"
          onClick={() => openCitationResource(part)}
          aria-label={accessibleLabel}
          aria-describedby={previewSnippet ? previewId : undefined}
        >
          {content}
        </button>
      )}
      {invalid ? (
        <span className="resource-citation-chip__stale">{invalidLabel}</span>
      ) : null}
      {previewSnippet ? (
        <span
          className="resource-citation-chip__popover"
          data-testid="citation-hover-preview"
          id={previewId}
          role="tooltip"
        >
          <span className="resource-citation-chip__popover-head">{safeTooltip}</span>
          <span className="resource-citation-chip__popover-snippet">{previewSnippet}</span>
        </span>
      ) : null}
    </span>
  );
}

function visibleTrainingCardText(
  value: string | undefined,
  language: ComposerLanguage,
): string | undefined {
  const normalized = value?.trim();
  if (!normalized || language !== "zh-CN") {
    return normalized;
  }
  if (/[\u3400-\u9fff]/u.test(normalized)) {
    return normalized;
  }
  if (
    normalized.length <= 64 &&
    /^[A-Za-z0-9_./:\\#@()[\]{}<>=+*,'"`| -]+$/.test(normalized) &&
    !/[.!?]/.test(normalized)
  ) {
    return normalized;
  }
  return undefined;
}

function renderPart(
  part: TrainerMessagePart,
  language: ComposerLanguage,
  index: number,
  options?: { nextStepConfirmation?: boolean; resources?: ResourceRecord[] },
) {
  switch (part.type) {
    case "markdown":
      return (
        <div key={`part-${index}`} className="message-part message-part--markdown">
          <MessageRichContent body={part.content} language={language} />
        </div>
      );
    case "code":
      return (
        <div key={`part-${index}`} className="message-part message-part--code">
          <p className="message-part__meta">
            {part.language ? <span>{part.language}</span> : null}
            {part.path ? <code>{part.path}</code> : null}
          </p>
          <RichCodeBlock
            code={part.code}
            language={language}
            languageId={inferCodeLanguage(part.path, part.language)}
          />
        </div>
      );
    case "diff":
      return (
        <div key={`part-${index}`} className="message-part message-part--diff">
          {part.language ? <p className="message-part__meta">{part.language}</p> : null}
          <RichCodeBlock
            code={part.patch}
            language={language}
            languageId={part.language?.trim() || "diff"}
          />
        </div>
      );
    case "math":
      return (
        <div key={`part-${index}`} className="message-part message-part--math">
          <p className="message-part__meta">
            {copy(language, part.display ? "展示公式" : "行内公式")}
          </p>
          <MessageRichContent
            body={mathMarkdown(part.tex, Boolean(part.display))}
            language={language}
          />
        </div>
      );
    case "mermaid":
      return (
        <div key={`part-${index}`} className="message-part message-part--mermaid">
          <MermaidBlock
            chart={part.source}
            summaryLabel={copy(language, "流程图")}
            errorLabel={copy(
              language,
              "图表渲染失败，先显示原始内容。",
            )}
            loadingLabel={copy(language, "正在渲染…")}
          />
        </div>
      );
    case "table":
      return (
        <div key={`part-${index}`} className="message-part message-part--table">
          <StructuredTable
            columns={part.columns}
            rows={part.rows.map((row) => row.map((cell) => String(cell ?? "")))}
            rowCount={part.rows.length}
            columnCount={part.columns.length}
            rowLabel={copy(language, "行")}
            columnLabel={copy(language, "列")}
            columnFallbackLabel={copy(language, "列")}
            tableLabel={copy(language, "数据表")}
            truncatedLabel={copy(language, "仅预览关键信息")}
            emptyLabel={copy(language, "没有可显示的行。")}
          />
        </div>
      );
    case "citation":
      return (
        <CitationPartView
          key={`part-${index}`}
          part={part}
          language={language}
          resources={options?.resources}
        />
      );
    case "tool_call":
    case "process_note":
      // Tool-call and step-narration entries render chronologically inside
      // TurnProcessTimeline above the reply body rather than as trailing parts.
      return null;
    case "tool_result": {
      const toolCopy = resolveCoachToolResultCopy(language);
      const rawTool = part as unknown as Record<string, unknown>;
      const lazyBlob = isLazyBlobPointer(part.result) ? part.result : isLazyBlobPointer(rawTool.ui_details) ? rawTool.ui_details : undefined;
      if (!hasCoachToolResultFailure(part.error, part.result)) return lazyBlob ? <LazyBlobToolResultDetails key={`part-${index}`} blob={lazyBlob} language={language} /> : null;
      const errorSurface = sanitizeErrorSurface(part.error, { language });
      return (
        <div key={`part-${index}`} className="message-part message-part--tool-result message-part--tool-result-failed" role="alert">
          <p>{errorSurface.message ?? toolCopy.failed}</p>
          <p className="message-part__meta">{toolCopy.retry}</p>
          {lazyBlob ? <LazyBlobToolResultDetails blob={lazyBlob} language={language} /> : null}
        </div>
      );
    }
    case "reasoning": {
      const raw = part as unknown as Record<string, unknown>;
      const lazyBlob = isLazyBlobPointer(raw.text) ? raw.text : isLazyBlobPointer(raw.blob) ? raw.blob : undefined;
      const reasoningText = lazyBlob ? lazyBlob.preview : (typeof raw.text === "string" && raw.text.trim()) || (typeof part.detail === "string" && part.detail.trim()) || (typeof part.summary === "string" && part.summary.trim()) || "";
      if (!reasoningText && !lazyBlob) return null;
      const rawDuration = raw.durationMs ?? raw.duration_ms;
      const durationMs = typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration >= 0 ? rawDuration : undefined;
      return <div key={`part-${index}`} className="message-part message-part--reasoning"><CoachThinkingBlock text={reasoningText} lazyBlob={lazyBlob} durationMs={durationMs} language={language} /></div>;
    }
    case "coach_visible_status": {
      const blocker = part.blocker?.trim();
      const needsConfirmation = Boolean(options?.nextStepConfirmation);
      // Minimalist info-flow (Phase 3): hide routine "done" audit cards so the
      // learner reads a clean reply; surface only blockers, degraded/working
      // states, or explicit next-step confirmation prompts.
      if (part.status === "done" && !blocker && !needsConfirmation) {
        return null;
      }
      return (
        <div
          key={`part-${index}`}
          className={`message-part message-part--coach-visible-status message-part--coach-visible-status-${part.status}`}
          role="status"
          aria-live="polite"
        >
          <div className="message-part__header">
            <strong>{coachVisibleStatusHeading(part.status, language)}</strong>
            <span className={`message-part__status-chip message-part__status-chip--${part.status}`}>
              {coachVisibleStatusLabel(part.status, language)}
            </span>
          </div>
          {part.summary ? <p>{sanitizeErrorSurfaceText(part.summary, language)}</p> : null}
          {blocker ? (
            <p className="message-part__meta">
              {copy(language, "卡点：")}
              {blocker}
            </p>
          ) : null}
          {part.nextStep ? (
            <p className="message-part__meta">
              {copy(language, "下一步：")}
              {part.nextStep}
              {needsConfirmation ? (
                <span
                  className="message-part__confirm-mark"
                  data-next-step-requires-confirmation="true"
                  title={resolveCopy(language).nextStepConfirmNote}
                >
                  {resolveCopy(language).nextStepConfirmBadge}
                </span>
              ) : null}
            </p>
          ) : null}
          {needsConfirmation ? (
            <p className="message-part__confirm-note" data-next-step-confirm-note="true">
              {resolveCopy(language).nextStepConfirmNote}
            </p>
          ) : null}
        </div>
      );
    }
    case "training_card": {
      const title = visibleTrainingCardText(part.title, language);
      const whyNow = visibleTrainingCardText(part.whyNow, language);
      const deliverable = visibleTrainingCardText(part.deliverable, language);
      const validationMethod = visibleTrainingCardText(part.validationMethod, language);
      return (
        <div key={`part-${index}`} className="message-part message-part--training-card">
          <button type="button" className="coach-inline-card__link" onClick={() => openCoachTrainingCard(part.cardId)}>
            <strong>{title || copy(language, "训练卡片")}</strong>
          </button>
          {whyNow ? <p>{whyNow}</p> : null}
          {deliverable ? <p>{deliverable}</p> : null}
          {validationMethod ? <p className="message-part__meta">{validationMethod}</p> : null}
        </div>
      );
    }
    case "plan_update":
      // The drawer owns plan management. The thread only needs the quiet
      // acknowledgement; raw change objects and plan ids are debug data.
      return (
        <div key={`part-${index}`} className="message-part message-part--plan-update">
          <strong>{copy(language, "计划更新")}</strong>
        </div>
      );
    case "test_result": {
      // The protocol sends a raw enum; a learner reads a word. A verdict this
      // build does not know still shows what the sidecar said, rather than
      // the word "undefined".
      const statusKey = TEST_RESULT_STATUS_KEYS[part.status];
      const verdict = statusKey ? copy(language, statusKey) : part.status;
      return (
        <div key={`part-${index}`} className="message-part message-part--test-result">
          <strong>{copy(language, "测试结果")}</strong>
          <p className="message-part__meta">
            <code>{part.command}</code>
            <span>{` | ${verdict}`}</span>
          </p>
          {part.detail ? <p>{sanitizeErrorSurfaceText(part.detail, language)}</p> : null}
          {part.outputRef ? <p className="message-part__meta">{part.outputRef}</p> : null}
        </div>
      );
    }
    case "file_preview": {
      const raw = part as TrainerMessagePart & Record<string, unknown>;
      const previewKind =
        typeof part.previewKind === "string"
          ? part.previewKind
          : typeof raw.preview_kind === "string"
            ? raw.preview_kind
            : undefined;
      const assetUri =
        typeof part.assetUri === "string"
          ? part.assetUri
          : typeof raw.asset_uri === "string"
            ? raw.asset_uri
            : undefined;
      const canRenderDocxPreview =
        previewKind === "document" &&
        Boolean(assetUri) &&
        isDocxPreviewPath(part.path);

      return (
        <div
          key={`part-${index}`}
          className="message-part message-part--file-preview"
        >
          <p className="message-part__meta">
            <code>{part.title || part.path}</code>
          </p>
          {canRenderDocxPreview && assetUri ? (
            <DocxPreview
              src={assetUri}
              title={part.title || part.path}
              language={language}
              compact
              fallbackLabel={copy(language, "正在加载 DOCX 预览…")}
            />
          ) : part.content ? (
            <RichCodeBlock
              code={part.content}
              language={language}
              languageId={inferCodeLanguage(part.path)}
            />
          ) : null}
        </div>
      );
    }
    case "checklist":
      return (
        <div key={`part-${index}`} className="message-part message-part--checklist">
          <ul className="message-part__checklist">
            {part.items.map((item, itemIndex) => (
              <li key={`check-${itemIndex}`} className={item.done ? "is-done" : ""}>
                {/* The marker is the state, so it has to reach assistive
                    technology as well as the eye: a tint alone says nothing
                    to a screen reader, and in forced-colors mode nothing at
                    all. */}
                <span>{item.done ? copy(language, "已完成") : copy(language, "待办")}</span>
                <span>{item.label}</span>
              </li>
            ))}
          </ul>
        </div>
      );
    case "alert":
      return (
        <div
          key={`part-${index}`}
          className={`message-part message-part--alert message-part--alert-${part.level}`}
          role="alert"
        >
          <strong>{part.title}</strong>
          {part.detail ? <p>{sanitizeErrorSurfaceText(part.detail, language)}</p> : null}
        </div>
      );
    default:
      // Unknown part kinds carry no user-facing value; skip them quietly.
      return null;
  }
}

export function CoachMessageParts({
  parts,
  language = "en-US",
  nextStepRequiresConfirmation = false,
  resources,
}: CoachMessagePartsProps) {
  // Single-shot: the marker belongs to the first next-step line of the turn.
  const confirmationPartIndex = nextStepRequiresConfirmation
    ? statusNextStepPartIndex(parts)
    : -1;
  return (
    <div className="message-bubble__parts">
      {parts.map((part, index) =>
        renderPart(part, language, index, {
          nextStepConfirmation: index === confirmationPartIndex,
          resources,
        }),
      )}
    </div>
  );
}
