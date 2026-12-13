import { normalizeCoachMarkdown } from "../../../../../shared/src/latexDelimiters";

const CURRENCY_NUMBER_RE = /^\d+(?:,\d{3})*(?:\.\d+)?(?:[kKmMbB])?(?=$|[\s,.;:!?)/—–-])/;
const NEXT_CURRENCY_RE = /^\d/;
const ENV_VAR_RE = /^[A-Z_][A-Z0-9_]{1,}(?=$|[\s,.;:!?)/'":])/;
const MATH_SIGNAL_RE = /[=^_\\<>]|(?:\s[+\-*/×÷]\s)/;
const PROSE_WORDS_RE = /\s[A-Za-z\u3400-\u9fff]{2,}\s/;

function isCurrencyLeadBoundary(prevChar: string): boolean {
  return !prevChar || /[\s([{'"—–\-:：，。（【《「『]/.test(prevChar);
}

/**
 * Escapes false-positive currency (`$5 to $10`, `$100/month or $1,000/year`) and
 * shell environment variable (`$PATH and $HOME`) dollar signs in prose while
 * keeping genuine math (`$x^2$`, `$2 + 3 = 5$`, `$S$`, `$$...$$`) intact.
 */
function escapeNonMathDollarsInProse(text: string): string {
  if (!text.includes("$")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch !== "$") {
      out += ch;
      i += 1;
      continue;
    }
    const prev = i > 0 ? text[i - 1] : "";
    if (prev === "\\") {
      out += ch;
      i += 1;
      continue;
    }
    if (text.startsWith("$$", i)) {
      const closeDisplay = findNextUnescapedDelimiter(text, "$$", i + 2);
      if (closeDisplay === -1) {
        out += "$$";
        i += 2;
      } else {
        out += text.slice(i, closeDisplay + 2);
        i = closeDisplay + 2;
      }
      continue;
    }

    const afterOpen = text.slice(i + 1);
    const closeInline = findNextSingleDollarOnLine(text, i + 1);
    if (closeInline === -1) {
      out += ch;
      i += 1;
      continue;
    }

    const inner = text.slice(i + 1, closeInline);
    const afterClose = text.slice(closeInline + 1);
    const currencyStart = isCurrencyLeadBoundary(prev) && CURRENCY_NUMBER_RE.test(afterOpen);
    const envVarStart = isCurrencyLeadBoundary(prev) && ENV_VAR_RE.test(afterOpen);
    const closingBeforeDigit = NEXT_CURRENCY_RE.test(afterClose);
    const closingBeforeEnvVar = ENV_VAR_RE.test(afterClose);
    const looksLikeProseBetween = !MATH_SIGNAL_RE.test(inner) && PROSE_WORDS_RE.test(inner);

    if (
      (currencyStart && (closingBeforeDigit || looksLikeProseBetween)) ||
      (envVarStart && (closingBeforeEnvVar || !MATH_SIGNAL_RE.test(inner)))
    ) {
      out += "\\$";
      i += 1;
      continue;
    }

    out += text.slice(i, closeInline + 1);
    i = closeInline + 1;
  }
  return out;
}

function findNextUnescapedDelimiter(text: string, delimiter: string, from: number): number {
  let idx = from;
  while (idx < text.length) {
    const found = text.indexOf(delimiter, idx);
    if (found === -1) return -1;
    if (!isEscapedAt(text, found)) return found;
    idx = found + delimiter.length;
  }
  return -1;
}

function findNextSingleDollarOnLine(text: string, from: number): number {
  for (let idx = from; idx < text.length; idx += 1) {
    if (text[idx] === "\n") return -1;
    if (text[idx] === "$" && !isEscapedAt(text, idx)) {
      if (text[idx + 1] === "$") {
        idx += 1;
        continue;
      }
      return idx;
    }
  }
  return -1;
}

function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

interface FenceScanResult {
  inFence: boolean;
  fenceLang: string;
}

/**
 * Inspects markdown fences line-by-line to detect whether the tail ends inside
 * an unclosed fenced code block (and its info-string language).
 */
export function inspectTailCodeFence(markdown: string): FenceScanResult {
  const lines = markdown.split("\n");
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let fenceLang = "";

  for (const line of lines) {
    const trimmed = line.trimStart();
    if (!inFence) {
      const open = /^(```+|~~~+)\s*([^\s`~]*)/.exec(trimmed);
      if (open) {
        inFence = true;
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        fenceLang = (open[2] ?? "").trim().toLowerCase();
      }
    } else {
      const closeRe = fenceChar === "`" ? /^(`+)[ \t]*$/ : /^(~+)[ \t]*$/;
      const close = closeRe.exec(trimmed);
      if (close && close[1].length >= fenceLen) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
        fenceLang = "";
      }
    }
  }
  return { inFence, fenceLang };
}

/**
 * Neutralizes any trailing unclosed math delimiter (`$$`, `\[`, `\(`) while
 * streaming so KaTeX never flashes a parse error on half-received formulas.
 */
function neutralizeUnclosedStreamingMath(markdown: string): string {
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let openDisplayAt = -1;
  let openBracketAt = -1;
  let openParenAt = -1;

  let i = 0;
  while (i < markdown.length) {
    const atLineStart = i === 0 || markdown[i - 1] === "\n";
    if (atLineStart) {
      let ws = i;
      while (ws < markdown.length && (markdown[ws] === " " || markdown[ws] === "\t")) ws += 1;
      if (!inFence) {
        const open = /^(```+|~~~+)/.exec(markdown.slice(ws, ws + 12));
        if (open) {
          inFence = true;
          fenceChar = open[1][0];
          fenceLen = open[1].length;
          const nl = markdown.indexOf("\n", ws);
          i = nl === -1 ? markdown.length : nl + 1;
          continue;
        }
      } else {
        const nl = markdown.indexOf("\n", ws);
        const lineEnd = nl === -1 ? markdown.length : nl;
        const rest = markdown.slice(ws, lineEnd).trimEnd();
        if (
          rest.length >= fenceLen &&
          rest.split("").every((c) => c === fenceChar)
        ) {
          inFence = false;
          fenceChar = "";
          fenceLen = 0;
        }
        i = nl === -1 ? markdown.length : nl + 1;
        continue;
      }
    }
    if (inFence) {
      i += 1;
      continue;
    }
    if (markdown[i] === "`") {
      let run = 0;
      while (markdown[i + run] === "`") run += 1;
      const closer = "`".repeat(run);
      const end = markdown.indexOf(closer, i + run);
      if (end === -1) break;
      i = end + run;
      continue;
    }
    if (markdown.startsWith("\\[", i) && !isEscapedAt(markdown, i)) {
      if (openBracketAt === -1) openBracketAt = i;
      i += 2;
      continue;
    }
    if (markdown.startsWith("\\]", i) && !isEscapedAt(markdown, i)) {
      openBracketAt = -1;
      i += 2;
      continue;
    }
    if (markdown.startsWith("\\(", i) && !isEscapedAt(markdown, i)) {
      if (openParenAt === -1) openParenAt = i;
      i += 2;
      continue;
    }
    if (markdown.startsWith("\\)", i) && !isEscapedAt(markdown, i)) {
      openParenAt = -1;
      i += 2;
      continue;
    }
    if (markdown.startsWith("$$", i) && !isEscapedAt(markdown, i)) {
      openDisplayAt = openDisplayAt === -1 ? i : -1;
      i += 2;
      continue;
    }
    i += 1;
  }

  let result = markdown;
  const replacements: Array<{ pos: number; len: number; value: string }> = [];
  if (openDisplayAt !== -1) {
    replacements.push({ pos: openDisplayAt, len: 2, value: "\\$\\$" });
  }
  if (openBracketAt !== -1) {
    replacements.push({ pos: openBracketAt, len: 2, value: "&#92;[" });
  }
  if (openParenAt !== -1) {
    replacements.push({ pos: openParenAt, len: 2, value: "&#92;(" });
  }
  replacements.sort((a, b) => b.pos - a.pos);
  for (const item of replacements) {
    result = `${result.slice(0, item.pos)}${item.value}${result.slice(item.pos + item.len)}`;
  }
  return result;
}

function escapeNonMathDollarsOutsideCode(markdown: string): string {
  if (!markdown.includes("$")) return markdown;
  let out = "";
  let i = 0;
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let proseStart = 0;

  const flushProse = (end: number) => {
    if (end > proseStart) {
      out += escapeNonMathDollarsInProse(markdown.slice(proseStart, end));
    }
  };

  while (i < markdown.length) {
    const atLineStart = i === 0 || markdown[i - 1] === "\n";
    if (atLineStart) {
      let ws = i;
      while (ws < markdown.length && (markdown[ws] === " " || markdown[ws] === "\t")) ws += 1;
      if (!inFence) {
        const open = /^(```+|~~~+)/.exec(markdown.slice(ws, ws + 12));
        if (open) {
          flushProse(i);
          inFence = true;
          fenceChar = open[1][0];
          fenceLen = open[1].length;
          const nl = markdown.indexOf("\n", ws);
          const next = nl === -1 ? markdown.length : nl + 1;
          out += markdown.slice(i, next);
          i = next;
          proseStart = i;
          continue;
        }
      } else {
        const nl = markdown.indexOf("\n", ws);
        const lineEnd = nl === -1 ? markdown.length : nl;
        const rest = markdown.slice(ws, lineEnd).trimEnd();
        const next = nl === -1 ? markdown.length : nl + 1;
        out += markdown.slice(i, next);
        if (rest.length >= fenceLen && rest.split("").every((c) => c === fenceChar)) {
          inFence = false;
          fenceChar = "";
          fenceLen = 0;
        }
        i = next;
        proseStart = i;
        continue;
      }
    }
    if (!inFence && markdown[i] === "`") {
      flushProse(i);
      let run = 0;
      while (markdown[i + run] === "`") run += 1;
      const closer = "`".repeat(run);
      const end = markdown.indexOf(closer, i + run);
      if (end === -1) {
        out += markdown.slice(i);
        proseStart = markdown.length;
        break;
      }
      out += markdown.slice(i, end + run);
      i = end + run;
      proseStart = i;
      continue;
    }
    i += 1;
  }
  if (!inFence) {
    flushProse(markdown.length);
  }
  return out;
}

/**
 * Prepares coach Markdown for `react-markdown` + `remark-math` + `rehype-katex`:
 * 1. Neutralizes unclosed trailing math delimiters during live streaming.
 * 2. Runs shared `normalizeCoachMarkdown` (DSML stripping, table pipe escaping,
 *    CJK bold repair, and LaTeX delimiter normalization).
 * 3. Escapes prose currency (`$5 to $10`) and shell env vars (`$PATH and $HOME`)
 *    so `remark-math` never mistakes them for inline KaTeX.
 */
export function prepareCoachMarkdown(
  source: string,
  options?: { streaming?: boolean },
): string {
  if (!source) return source;
  const streamingSafe = options?.streaming
    ? neutralizeUnclosedStreamingMath(source)
    : source;
  const normalized = normalizeCoachMarkdown(streamingSafe);
  const restored = options?.streaming
    ? normalized.replace(/&#92;\[/g, "\\[").replace(/&#92;\(/g, "\\(")
    : normalized;
  return escapeNonMathDollarsOutsideCode(restored);
}
