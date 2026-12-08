/**
 * Coach replies occasionally carry LaTeX math in `\[ ... \]` / `\( ... \)`
 * delimiters, which remark-math does not recognize — it parses `$$` / `$`.
 * Normalize those delimiters to the parseable form so formulas render
 * instead of showing raw backslashes. Fenced blocks stay byte-identical;
 * inline code stays byte-identical unless it is unambiguously a formula.
 */
/**
 * Code spans are usually code, but models often wrap an inline formula in
 * backticks to protect underscores (`c_retry`). remark-math never parses
 * inlineCode, so such a formula renders as raw code. Only promote spans that
 * carry strong math signals: a one-letter subscript (`c_retry`), a superscript,
 * or a LaTeX macro, plus an operator. Snake_case identifiers (`foo_bar = 1`)
 * and code keywords stay untouched.
 */
function hasMathOperator(text: string): boolean {
  return /[=+*/^_\\-]/.test(text);
}

function looksLikeInlineFormula(content: string): boolean {
  const text = content.trim();
  if (!text || text.length > 160 || text.includes("$") || text.includes("`")) {
    return false;
  }
  if (/[;]/.test(text) || /(=>|==|!=|:=|\/\/|\/\*|<\/|#include)/.test(text)) {
    return false;
  }
  if (/(^|\s)(const|let|var|function|def|return|class|import|from|async|await|if|for|while)\s/.test(text)) {
    return false;
  }
  if (/["']/.test(text)) {
    return false;
  }
  const hasMacro =
    /\\(?:frac|sqrt|sum|prod|int|lim|alpha|beta|gamma|delta|theta|lambda|mu|sigma|pi|infty|partial|nabla|cdot|times|div|pm|le|ge|neq|approx|equiv|to|rightarrow|left|right|begin|end|text|mathrm|mathbf|mathbb|mathcal|overline|hat|vec|dot|bar|binom|log|ln|sin|cos|tan|exp|max|min|arg|det|dim|ker|deg|gcd|bmod|pmod|quad|qquad)\b/.test(
      text,
    );
  // File paths (`02_drive_vla/dataset/datasets.py`, `a_b/c_d/e_f.ts`) and snake_case
  // paths must stay code spans rather than turning into KaTeX fractions/subscripts.
  if (!hasMacro && (/(?:^|\/)[A-Za-z0-9_.-]+\.[A-Za-z]{1,6}(?:$|[:/])/.test(text) || /[A-Za-z0-9_]+\/[A-Za-z0-9_]+/.test(text))) {
    return false;
  }
  const hasSingleCharSubscript = /(^|[^A-Za-z0-9_])[A-Za-z]_(?:\{[^{}]+\}|[A-Za-z0-9](?![A-Za-z0-9_]))/.test(text);
  const hasAnySubscript = /(^|[^A-Za-z0-9_])[A-Za-z]_[A-Za-z0-9{]/.test(text);
  const hasCaret = /\^/.test(text);
  const operatorCount = (text.match(/[=+\-*/]/g) ?? []).length;
  if (hasMacro) {
    // \frac, \sqrt, \sum, \alpha are unambiguous math even without an operator.
    return true;
  }
  if (hasCaret) {
    return operatorCount >= 1;
  }
  if (operatorCount <= 1) {
    // Single-assignment snake_case like `d_model = 512` or `n_heads = 8` is code;
    // only single-char/braced subscripts like `c_t = 1` or `d_{model} = 512` are formulas.
    return hasSingleCharSubscript && /^[A-Za-z]_(?:\{[^{}]+\}|[A-Za-z0-9])\s*=\s*[^;{}()"'`]+$/.test(text);
  }
  return hasAnySubscript && operatorCount >= 2;
}

const LATEX_COLOR_COMMAND = /\\(?:textcolor|fcolorbox|colorbox|pagecolor|color|cellcolor|rowcolor|columncolor)(?:\[[^\]]*\])?\{[^{}]*\}/g;
const LATEX_DEFINE_COLOR = /\\(?:definecolor|providecolor)(?:\[[^\]]*\])?\{[^{}]*\}(?:\{[^{}]*\}){0,2}/g;

function stripColorCommands(expression: string): string {
  return expression
    .replace(LATEX_DEFINE_COLOR, "")
    .replace(LATEX_COLOR_COMMAND, "");
}

/**
 * Math can carry \textcolor/\color, which would paint a second hue inside an
 * otherwise monochrome surface. Strip only inside math spans, leaving code
 * spans and fences byte-identical.
 */
function stripMathColors(markdown: string): string {
  if (!markdown.includes("\\color") && !markdown.includes("\\textcolor")) {
    return markdown;
  }
  let out = "";
  let index = 0;
  let inFence = false;
  let fenceMarker = "";
  while (index < markdown.length) {
    const atLineStart = index === 0 || markdown[index - 1] === "\n";
    if (atLineStart) {
      const fence = /^(```|~~~)/.exec(markdown.slice(index, index + 3));
      if (fence) {
        if (!inFence) {
          inFence = true;
          fenceMarker = fence[1];
        } else if (markdown.startsWith(fenceMarker, index)) {
          inFence = false;
        }
        out += fence[1];
        index += fence[1].length;
        continue;
      }
    }
    if (!inFence && markdown[index] === "`") {
      let runLength = 0;
      while (markdown[index + runLength] === "`") runLength += 1;
      const closer = "`".repeat(runLength);
      const closing = markdown.indexOf(closer, index + runLength);
      if (closing === -1) {
        out += markdown.slice(index, index + runLength);
        index += runLength;
      } else {
        out += markdown.slice(index, closing + runLength);
        index = closing + runLength;
      }
      continue;
    }
    if (!inFence && markdown[index] === "$" && markdown[index - 1] !== "\\") {
      const display = markdown.startsWith("$$", index);
      const delimiter = display ? "$$" : "$";
      const closing = markdown.indexOf(delimiter, index + delimiter.length);
      if (closing === -1) {
        out += markdown[index];
        index += 1;
        continue;
      }
      out += delimiter + stripColorCommands(markdown.slice(index + delimiter.length, closing)) + delimiter;
      index = closing + delimiter.length;
      continue;
    }
    out += markdown[index];
    index += 1;
  }
  return out;
}

export function normalizeLatexDelimiters(markdown: string): string {
  if (!markdown) {
    return markdown;
  }
  if (
    !markdown.includes("\\[") &&
    !markdown.includes("\\(") &&
    !markdown.includes("`") &&
    !markdown.includes("~~~") &&
    !markdown.includes("\\color") &&
    !markdown.includes("\\textcolor")
  ) {
    return markdown;
  }
  // Models commonly fence display math as ```math / ```latex. Turn that fence
  // into remark-math's $$ block before the character scan.
  markdown = markdown.replace(
    /^(```|~~~)[ \t]*(math|latex|tex)[ \t]*\n([\s\S]*?)^\1[ \t]*$/gim,
    (_match, _fence, _language, body: string) => `$$\n${body.trimEnd()}\n$$`,
  );
  let out = "";
  let index = 0;
  let inFence = false;
  let fenceMarker = "";
  while (index < markdown.length) {
    const atLineStart = index === 0 || markdown[index - 1] === "\n";
    if (atLineStart) {
      const fence = /^(```|~~~)/.exec(markdown.slice(index, index + 3));
      if (fence) {
        if (!inFence) {
          inFence = true;
          fenceMarker = fence[1];
        } else if (markdown.startsWith(fenceMarker, index)) {
          inFence = false;
        }
        out += fence[1];
        index += fence[1].length;
        continue;
      }
    }
    if (!inFence && markdown[index] === "`") {
      let runLength = 0;
      while (markdown[index + runLength] === "`") {
        runLength += 1;
      }
      const closer = "`".repeat(runLength);
      const closingIndex = markdown.indexOf(closer, index + runLength);
      if (closingIndex === -1) {
        out += markdown.slice(index, index + runLength);
        index += runLength;
      } else {
        const content = markdown.slice(index + runLength, closingIndex);
        const wrappedInline = /^\\\(([\s\S]+)\\\)$/.exec(content.trim());
        const wrappedDisplay = /^\\\[([\s\S]+)\\\]$/.exec(content.trim());
        if (wrappedInline && hasMathOperator(wrappedInline[1])) {
          out += `$${wrappedInline[1].trim()}$`;
        } else if (wrappedDisplay && hasMathOperator(wrappedDisplay[1])) {
          out += `$$\n${wrappedDisplay[1].trim()}\n$$`;
        } else if (looksLikeInlineFormula(content)) {
          // Wrap unbraced multi-letter subscripts (`c_retry`) as `c_{\text{retry}}`
          // so KaTeX renders the full subscript word instead of `c_r etry`.
          const formattedFormula = content
            .trim()
            .replace(/(^|[^A-Za-z0-9_\\])([A-Za-z])_([A-Za-z]{2,})\b/g, "$1$2_{\\text{$3}}");
          out += `$${formattedFormula}$`;
        } else {
          out += markdown.slice(index, closingIndex + runLength);
        }
        index = closingIndex + runLength;
      }
      continue;
    }
    if (!inFence && markdown.startsWith("\\[", index)) {
      out += "$$";
      index += 2;
      continue;
    }
    if (!inFence && markdown.startsWith("\\]", index)) {
      out += "$$";
      index += 2;
      continue;
    }
    if (!inFence && markdown.startsWith("\\(", index)) {
      out += "$";
      index += 2;
      continue;
    }
    if (!inFence && markdown.startsWith("\\)", index)) {
      out += "$";
      index += 2;
      continue;
    }
    out += markdown[index];
    index += 1;
  }
  return stripMathColors(out);
}

const CJK_OPEN_PUNCT = "「『（【《“‘〈〔";
const CJK_CLOSE_PUNCT = "」』）】》”’〉〕。，、；：！？…";
const CJK_STRONG_BOUNDARY_RE = new RegExp(
  `\\*\\*(?=[^\\s*])([\\s\\S]+?)(?<=[^\\s*])\\*\\*`,
  "g",
);
const DSML_LEAKED_BLOCK_RE =
  /<\s*[|\uff5c\u2502]\s*DSML\s*[|\uff5c\u2502]\s*(?:(?:function_)?calls|invoke)\b[^>]*>[\s\S]*?(?:<\/\s*[|\uff5c\u2502]\s*DSML\s*[|\uff5c\u2502]\s*(?:(?:function_)?calls|invoke)\s*>|$)/gi;
const DSML_LEAKED_TAG_RE = /<\/?\s*[|\uff5c\u2502]\s*DSML\s*[|\uff5c\u2502]\s*[^>]*>/gi;

function escapeUnescapedPipesInCodeSpans(line: string): string {
  if (!line.includes("`") || !line.includes("|")) {
    return line;
  }
  let out = "";
  let i = 0;
  while (i < line.length) {
    if (line[i] === "`") {
      let run = 0;
      while (line[i + run] === "`") run += 1;
      const closer = "`".repeat(run);
      const end = line.indexOf(closer, i + run);
      if (end === -1) {
        out += line.slice(i);
        break;
      }
      const inner = line.slice(i + run, end).replace(/(?<!\\)\|/g, "\\|");
      out += `${closer}${inner}${closer}`;
      i = end + run;
      continue;
    }
    out += line[i];
    i += 1;
  }
  return out;
}

function fixCjkStrongInTextSegment(segment: string): string {
  if (!segment.includes("**")) {
    return segment;
  }
  return segment.replace(CJK_STRONG_BOUNDARY_RE, (match, inner: string, offset: number, full: string) => {
    if (inner.includes("\n\n")) {
      return match;
    }
    const prev = offset > 0 ? full[offset - 1] : "";
    const next = offset + match.length < full.length ? full[offset + match.length] : "";
    const first = inner[0] ?? "";
    const last = inner[inner.length - 1] ?? "";
    const needsLeadingZws =
      Boolean(prev) &&
      !/\s/.test(prev) &&
      (CJK_OPEN_PUNCT.includes(first) || /[^\w\s]/.test(first));
    const needsTrailingZws =
      Boolean(next) &&
      !/\s/.test(next) &&
      (CJK_CLOSE_PUNCT.includes(last) || /[^\w\s]/.test(last));
    if (!needsLeadingZws && !needsTrailingZws) {
      return match;
    }
    return `${needsLeadingZws ? "\u200B" : ""}**${inner}**${needsTrailingZws ? "\u200B" : ""}`;
  });
}

/**
 * Normalize coach Markdown before remark-gfm/remark-math parsing:
 * 1. Strip leaked DeepSeek DSML tool-call markup when visible prose exists.
 * 2. Escape raw `|` inside backtick code spans on GFM table rows (e.g. `` `T=[R|t]` ``)
 *    so `remark-gfm` never splits a table cell mid-code-span.
 * 3. Repair CommonMark CJK punctuation flanking around `**bold**` spans so
 *    Chinese phrases like `**「仿真」**` or `**建议先走 A。**` render bold instead
 *    of leaking literal asterisks.
 * 4. Normalize LaTeX math delimiters via `normalizeLatexDelimiters`.
 */
export function normalizeCoachMarkdown(markdown: string): string {
  if (!markdown) {
    return markdown;
  }
  let working = markdown;
  if (/dsml/i.test(working)) {
    working = working
      .replace(DSML_LEAKED_BLOCK_RE, "")
      .replace(DSML_LEAKED_TAG_RE, "")
      .trim();
  }

  const lines = working.split("\n");
  let inFence = false;
  let fenceMarker = "";
  const repairedLines = lines.map((line) => {
    const trimmedStart = line.trimStart();
    const fence = /^(```|~~~)/.exec(trimmedStart);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceMarker = fence[1];
      } else if (trimmedStart.startsWith(fenceMarker)) {
        inFence = false;
      }
      return line;
    }
    if (inFence) {
      return line;
    }
    let nextLine = line;
    if (/^\s*\|.*\|\s*$/.test(nextLine) && nextLine.includes("`")) {
      nextLine = escapeUnescapedPipesInCodeSpans(nextLine);
    }
    if (nextLine.includes("**")) {
      // Split out backtick code spans so `**` inside code is untouched.
      let rebuilt = "";
      let idx = 0;
      while (idx < nextLine.length) {
        const tick = nextLine.indexOf("`", idx);
        if (tick === -1) {
          rebuilt += fixCjkStrongInTextSegment(nextLine.slice(idx));
          break;
        }
        if (tick > idx) {
          rebuilt += fixCjkStrongInTextSegment(nextLine.slice(idx, tick));
        }
        let run = 0;
        while (nextLine[tick + run] === "`") run += 1;
        const closer = "`".repeat(run);
        const end = nextLine.indexOf(closer, tick + run);
        if (end === -1) {
          rebuilt += nextLine.slice(tick);
          break;
        }
        rebuilt += nextLine.slice(tick, end + run);
        idx = end + run;
      }
      nextLine = rebuilt;
    }
    return nextLine;
  });

  return normalizeLatexDelimiters(repairedLines.join("\n"));
}
