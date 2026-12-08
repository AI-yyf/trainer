import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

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
  const [expanded, setExpanded] = useState(() => streaming);
  const [wrapped, setWrapped] = useState(false);
  const wasStreamingRef = useRef(streaming);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (streaming) {
      wasStreamingRef.current = true;
      setExpanded(true);
    } else if (wasStreamingRef.current) {
      // A code block that just finished streaming stays expanded so the lines
      // the learner was reading never snap shut on turn completion.
      wasStreamingRef.current = false;
      setExpanded(true);
    }
  }, [streaming]);
  // The collapsible region is the code itself: the collapsed/expanded class on
  // the wrapper is what clamps its height. The id lives on the code region and
  // not on the wrapper, because a toggle that points `aria-controls` at an
  // ancestor which contains the toggle itself describes nothing.
  const codeRegionId = useId();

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
    wrapped ? "is-wrapped" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={wrapperClasses} data-line-count={lineCount}>
      <div className="code-block-header">
        <span className="code-block-lang">{headerLabel}</span>
        <div className="code-block-header__actions">
          <button
            type="button"
            className={`code-block-wrap-btn${wrapped ? " is-active" : ""}`}
            data-code-wrap-toggle="true"
            aria-pressed={wrapped}
            title={wrapped ? copy.unwrap : copy.wrap}
            onClick={() => setWrapped((current) => !current)}
          >
            {wrapped ? copy.unwrap : copy.wrap}
          </button>
          {collapsible ? (
            <button
              type="button"
              className="code-block-expand-btn"
              data-code-expand-toggle="true"
              aria-expanded={expanded}
              aria-controls={codeRegionId}
              onClick={() => setExpanded((current) => !current)}
            >
              {expandToggleLabel}
            </button>
          ) : null}
          {showCopyButton ? (
            <>
              <button
                type="button"
                className={`code-block-copy-btn${copied ? " is-copied" : ""}`}
                onClick={() => {
                  void handleCopy();
                }}
                // The name stays "Copy": a name that flips to "Copied" under a
                // screen reader is a silent change nobody announces. The result
                // is carried by the live region below instead.
                aria-label={copyLabel(language, false)}
                title={copyLabel(language, copied)}
              >
                {copyLabel(language, copied)}
              </button>
              <span className="sr-only" role="status">
                {copied ? copyLabel(language, true) : ""}
              </span>
            </>
          ) : null}
        </div>
      </div>
      <div id={codeRegionId}>
        <ShikiCodeBlock code={code} languageId={languageId} streaming={streaming} />
      </div>
      {collapsible && !expanded ? (
        <div className="code-block-footer">
          {/* The header already carries this control. The footer copy is a
              pointer affordance for the mouse: it repeats the same action and
              the same words, so it stays out of the accessibility tree and out
              of the tab order rather than reading as a second control. */}
          <button
            type="button"
            className="code-block-footer__btn"
            aria-hidden="true"
            tabIndex={-1}
            onClick={() => setExpanded(true)}
          >
            {expandToggleLabel}
          </button>
        </div>
      ) : null}
    </div>
  );
}
