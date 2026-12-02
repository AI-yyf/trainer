type ResourceOpenTarget =
  | { kind: "vscode"; source: string }
  | { kind: "unavailable"; reason: "missing_source" | "capture_required" };

type ResourceOpenRecord = {
  kind?: string;
  source?: string;
  canonicalSource?: string;
  sandboxPath?: string;
  extractedArtifactPath?: string;
  canonicalMarkdownPath?: string | null;
  canonicalOriginalPath?: string | null;
};

const URL_PATTERN = /^https?:\/\//i;

function localOrEmpty(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed && !URL_PATTERN.test(trimmed) ? trimmed : "";
}

export interface ResourceOpenOptions {
  openMarkdown?: boolean;
}

function isPdfResourceRecord(resource: ResourceOpenRecord): boolean {
  if (resource.kind === "pdf") {
    return true;
  }
  if (isPdfPreviewPath(localOrEmpty(resource.canonicalOriginalPath))) {
    return true;
  }
  return (
    !localOrEmpty(resource.canonicalMarkdownPath) &&
    (isPdfPreviewPath(localOrEmpty(resource.sandboxPath)) ||
      isPdfPreviewPath(localOrEmpty(resource.extractedArtifactPath)))
  );
}

/**
 * Local read targets in priority order: for PDF resources (unless Markdown is
 * explicitly requested), prefer the preserved PDF original/sandbox/local copy
 * so learners open the interactive VS Code PDF reader; for other resources,
 * keep the canonical Markdown document first, then managed snapshots/sources.
 *
 * The values are not resolved against the filesystem here — this module is
 * shared with the webview. The extension host resolves relative paths against
 * the real workspace/admission roots and verifies that the file exists before
 * it opens an editor tab.
 */
export function resolveResourceReadCandidates(
  resource: ResourceOpenRecord,
  options?: ResourceOpenOptions,
): string[] {
  const markdown = localOrEmpty(resource.canonicalMarkdownPath);
  const snapshots = [resource.sandboxPath?.trim(), resource.extractedArtifactPath?.trim()].filter(
    (value): value is string => Boolean(value) && !URL_PATTERN.test(value!),
  );
  const sources =
    resource.kind === "url"
      ? []
      : [resource.source?.trim(), resource.canonicalSource?.trim()].filter(
          (value): value is string => Boolean(value) && !URL_PATTERN.test(value!),
        );

  if (!options?.openMarkdown && isPdfResourceRecord(resource)) {
    const canonicalOriginal = localOrEmpty(resource.canonicalOriginalPath);
    if (isPdfPreviewPath(canonicalOriginal)) {
      return [canonicalOriginal];
    }
    const pdfSnapshots = snapshots.filter((candidate) => isPdfPreviewPath(candidate));
    if (pdfSnapshots.length > 0) {
      return pdfSnapshots;
    }
    const pdfSources = sources.filter((candidate) => isPdfPreviewPath(candidate));
    if (pdfSources.length > 0) {
      return pdfSources;
    }
  }

  if (markdown) {
    return [markdown];
  }
  if (snapshots.length > 0) {
    return snapshots;
  }
  return sources;
}

export function resolveResourceOpenTarget(
  resource: ResourceOpenRecord,
  options?: ResourceOpenOptions,
): ResourceOpenTarget {
  // Open preserved PDFs directly in VS Code when available, otherwise open
  // the complete canonical Markdown artifact.
  return editorTarget(resource, resolveResourceReadCandidates(resource, options)[0]);
}

function editorTarget(resource: ResourceOpenRecord, source: string | undefined): ResourceOpenTarget {
  if (source) {
    return { kind: "vscode", source };
  }

  const hasWebSource = [resource.source, resource.canonicalSource].some(
    (value) => URL_PATTERN.test(value?.trim() ?? ""),
  );
  return {
    kind: "unavailable",
    reason: hasWebSource ? "capture_required" : "missing_source",
  };
}

const PDF_EXTENSIONS = new Set([".pdf"]);
const DOCX_EXTENSIONS = new Set([".docx", ".docm"]);

function hasPreviewSuffix(value: string | undefined, suffixes: Iterable<string>): boolean {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!normalized) return false;
  for (const suffix of suffixes) {
    if (normalized.endsWith(suffix)) return true;
  }
  return false;
}

export function isPdfPreviewPath(value: string | undefined): boolean {
  return hasPreviewSuffix(value, PDF_EXTENSIONS);
}

export function isDocxPreviewPath(value: string | undefined): boolean {
  return hasPreviewSuffix(value, DOCX_EXTENSIONS);
}
