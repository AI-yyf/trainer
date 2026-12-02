import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ComposerLanguage } from "../../lib/types";
import { resolveCodeBlockCopy } from "./codeBlockCopy";
import { ShikiCodeBlock } from "./parts/ShikiCodeBlock";

const COLLAPSIBLE_LINE_THRESHOLD = 22;

interface RichCodeBlockProps {
  code: string;
  language: ComposerLanguage;
  languageId?: string;
  className?: string;
  showCopyButton?: boolean;
  /** Inside the live tail of a streaming reply: long code stays plain until closed. */
  streaming?: boolean;
}

function copyLabel(language: ComposerLanguage, copied: boolean): string {
  const copy = resolveCodeBlockCopy(language);
  return copied ? copy.copied : copy.copy;
}

function languageLabel(language: ComposerLanguage, languageId?: string): string {
  const normalized = languageId?.trim();
  if (normalized) {
    return normalized;
  }
  return resolveCodeBlockCopy(language).code;
}

export function RichCodeBlock({
  code,
  language,
  languageId,
  className,
  showCopyButton = true,
  streaming = false,
}: RichCodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== undefined) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);
  const copy = useMemo(() => resolveCodeBlockCopy(language), [language]);
  const headerLabel = useMemo(
    () => languageLabel(language, languageId),
    [language, languageId],
  );
  const lineCount = useMemo(() => code.split("\n").length, [code]);
  const collapsible = !streaming && lineCount > COLLAPSIBLE_LINE_THRESHOLD;
  const expandToggleLabel = expanded
    ? copy.collapse
    : copy.expandLines.replace("{n}", String(lineCount));

  const handleCopy = useCallback(async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(code);
      ok = true;
    } catch {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = code;
        textarea.style.cssText = "position:fixed;opacity:0;pointer-events:none";
        document.body.appendChild(textarea);
        textarea.select();
        ok = document.execCommand("copy");
        document.body.removeChild(textarea);
      } catch {
        ok = false;
      }
    }
    if (copyTimerRef.current !== undefined) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = undefined;
    }
    if (ok) {
      setCopied(true);
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = undefined;
        setCopied(false);
      }, 1400);
    } else {
      setCopied(false);
    }
  }, [code]);

  const wrapperClasses = [
    "code-block-wrapper",
    collapsible ? (expanded ? "is-expanded" : "is-collapsed") : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapperClasses} data-line-count={lineCount}>
      <div className="code-block-header">
        <span className="code-block-lang">{headerLabel}</span>
        <div className="code-block-header__actions">
          {collapsible ? (
            <button
              type="button"
              className="code-block-expand-btn"
              data-code-expand-toggle="true"
              aria-expanded={expanded}
              onClick={() => setExpanded((current) => !current)}
            >
              {expandToggleLabel}
            </button>
          ) : null}
          {showCopyButton ? (
            <button
              type="button"
              className={`code-block-copy-btn${copied ? " is-copied" : ""}`}
              onClick={() => {
                void handleCopy();
              }}
              aria-label={copyLabel(language, copied)}
              title={copyLabel(language, copied)}
            >
              {copyLabel(language, copied)}
            </button>
          ) : null}
        </div>
      </div>
      <ShikiCodeBlock code={code} languageId={languageId} streaming={streaming} />
      {collapsible && !expanded ? (
        <div className="code-block-footer">
          <button
            type="button"
            className="code-block-footer__btn"
            onClick={() => setExpanded(true)}
          >
            {expandToggleLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
}
