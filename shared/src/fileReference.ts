/**
 * File references in coach replies: a project file the coach named, with the
 * line it named, and the prose around it. Pure functions shared by the host
 * (tests) and the webview.
 */

/**
 * A project file the coach named in a reply, as the learner can open it.
 * `line` is 1-based; `endLine` marks a range such as `payments.py:40-92`.
 */
export interface FileReference {
  path: string;
  line?: number;
  endLine?: number;
}

const BOUNDARY = "(^|[^A-Za-z0-9_./\\\\-])";
const PATH_BODY = String.raw`(?:\.{1,2}/|/)?[A-Za-z0-9_@#%+.~\-]+(?:[/\\][A-Za-z0-9_@#%+.~\-]+)*`;
const EXTENSION = String.raw`(\.[A-Za-z0-9]{1,8})`;
const LINES = String.raw`(?::(\d+)(?:[-\u2013](\d+))?)?`;
const FILE_REFERENCE_SOURCE = `(${PATH_BODY})${EXTENSION}${LINES}`;
const FILE_REFERENCE_PATTERN = new RegExp(`${BOUNDARY}(${FILE_REFERENCE_SOURCE})(?![A-Za-z0-9_])`, "g");

const MAX_LINE = 1_000_000;

function clampLine(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.min(parsed, MAX_LINE) : undefined;
}

function toReference(path: string, line?: string, endLine?: string): FileReference {
  const start = clampLine(line);
  const end = clampLine(endLine);
  return {
    path: path.replace(/\\/g, "/").replace(/^(?:\.\/)+/, ""),
    ...(start !== undefined ? { line: start } : {}),
    ...(end !== undefined && start !== undefined && end >= start ? { endLine: end } : {}),
  };
}

/**
 * Whether a `path.ext` token is a file the coach meant, not a word with a dot
 * in it ("e.g.", "Node.js"). A line number or a folder makes it a path; a bare
 * name is accepted only where the surrounding text is already code.
 */
function looksLikeFile(path: string, line: string | undefined, bareAllowed: boolean): boolean {
  if (line) return true;
  if (path.includes("/") || path.includes("\\")) return true;
  return bareAllowed;
}

/**
 * Split prose into text and file references, e.g. "see payments.py:42 here"
 * becomes ["see ", {…payments.py:42}, " here"].
 */
export function splitFileReferences(text: string): Array<string | { text: string; reference: FileReference }> {
  const segments: Array<string | { text: string; reference: FileReference }> = [];
  let cursor = 0;
  FILE_REFERENCE_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(FILE_REFERENCE_PATTERN)) {
    const [whole, boundary, token, path, extension, line, endLine] = match;
    if (!token || !path || !extension) continue;
    if (!looksLikeFile(token, line, false)) continue;
    const start = (match.index ?? 0) + boundary.length;
    if (start > cursor) segments.push(text.slice(cursor, start));
    segments.push({ text: whole.slice(boundary.length), reference: toReference(`${path}${extension}`, line, endLine) });
    cursor = start + whole.length - boundary.length;
  }
  if (cursor < text.length) segments.push(text.slice(cursor));
  return segments;
}

/** Parse inline code such as `payments.py:42`; undefined when it is not a single file reference. */
export function parseInlineFileReference(code: string): FileReference | undefined {
  const trimmed = code.trim();
  const match = new RegExp(`^${FILE_REFERENCE_SOURCE}$`).exec(trimmed);
  if (!match) return undefined;
  const [, path, extension, line, endLine] = match;
  const token = `${path}${extension}`;
  if (!looksLikeFile(token, line, true)) return undefined;
  return toReference(token, line, endLine);
}

const OPEN_TITLES: Record<string, string> = {
  "zh-CN": "打开 {ref}（只读）",
  "en-US": "Open {ref} (read-only)",
  "es-ES": "Abrir {ref} (solo lectura)",
  "fr-FR": "Ouvrir {ref} (lecture seule)",
  "de-DE": "{ref} öffnen (schreibgeschützt)",
  "ja-JP": "{ref} を開く（読み取り専用）",
  "ko-KR": "{ref} 열기（읽기 전용）",
  "pt-BR": "Abrir {ref} (somente leitura)",
};

/** Tooltip for a file reference: what opens, and that opening never edits it. */
export function fileReferenceTitle(language: string, reference: FileReference): string {
  return (OPEN_TITLES[language] ?? OPEN_TITLES["en-US"]).replace("{ref}", describeFileReference(reference));
}

/** Format a reference for a tooltip: `payments.py:42` or `payments.py:40-92`. */
export function describeFileReference(reference: FileReference): string {
  const line = reference.line !== undefined ? `:${reference.line}` : "";
  const end = reference.endLine !== undefined && reference.line !== undefined ? `-${reference.endLine}` : "";
  return `${reference.path}${line}${end}`;
}

/** How long a turn ran: `4.1s` while short, whole seconds after ten, minutes after a minute. */
export function formatTrailDuration(durationMs: number): string {
  if (durationMs < 1000) {
    return "<1s";
  }
  if (durationMs < 10_000) {
    return `${(durationMs / 1000).toFixed(1)}s`;
  }
  if (durationMs < 60_000) {
    return `${Math.round(durationMs / 1000)}s`;
  }
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1000);
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}
