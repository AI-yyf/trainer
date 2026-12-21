import { memo, useEffect, useId, useRef, useState } from "react";

import { formatTrailDuration } from "../../../../../shared/src/fileReference";
import type { LazyBlobPointer } from "../../../../../shared/src/lazyBlob";
import { THINKING_BLOCK_COPY } from "../../lib/i18n/segments/coachMessageBubbleCopy";
import { ensureLazyBlobClientInstalled, fetchLazyBlobContent } from "../../lib/lazyBlobClient";
import type { ComposerLanguage } from "../../lib/types";
import {
  areMarkdownPluginsReady,
  loadMarkdownPlugins,
  MessageRichContent,
} from "./MessageRichContent";

const THINKING_RICH_MARKUP_RE =
  /\$\$|\$[^$\n]+\$|\\\(|\\\[|\\begin\{|\*\*[^*\n]+\*\*|`[^`\n]+`|^\s*(?:[-*]|\d+\.)\s/m;

export interface CoachThinkingBlockProps {
  text: string;
  language?: ComposerLanguage;
  /** True while reasoning is actively streaming before visible answer text begins. */
  liveThinking?: boolean;
  /** Epoch ms when reasoning began (drives the live tabular-nums elapsed clock). */
  startedAt?: number;
  /** Settled or latest reasoning duration in milliseconds. */
  durationMs?: number;
  /** Optional lazy-loaded full reasoning payload fetched on first expand. */
  lazyBlob?: LazyBlobPointer;
}

function formatThinkingElapsed(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 100) {
    return "";
  }
  if (durationMs < 1000) {
    return `${(durationMs / 1000).toFixed(1)}s`;
  }
  return formatTrailDuration(durationMs);
}

/**
 * Serene borderless editorial Thinking disclosure.
 *
 * Pure typography with a soft liquid-light shimmer while streaming and a quiet
 * collapsible chevron once settled — no outer box, no spinner ring, no visual jump.
 */
export const CoachThinkingBlock = memo(function CoachThinkingBlock({
  text,
  language = "en-US",
  liveThinking = false,
  startedAt,
  durationMs,
  lazyBlob,
}: CoachThinkingBlockProps) {
  const copy = THINKING_BLOCK_COPY[language] ?? THINKING_BLOCK_COPY["en-US"];
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [resolvedLazyText, setResolvedLazyText] = useState<string | null>(null);
  const [lazyLoading, setLazyLoading] = useState(false);
  const [lazyFailed, setLazyFailed] = useState(false);
  const [lazyRetryTick, setLazyRetryTick] = useState(0);
  const [liveElapsedMs, setLiveElapsedMs] = useState<number>(() =>
    startedAt ? Math.max(0, Date.now() - startedAt) : durationMs ?? 0,
  );
  const previousLiveRef = useRef(liveThinking);
  const previousTextLenRef = useRef(text.trim().length);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const viewportPinnedRef = useRef(true);
  const thinkingRegionId = useId();
  const [richReady, setRichReady] = useState<boolean>(() => areMarkdownPluginsReady());

  // Reset manual override whenever live thinking starts a new step (false -> true)
  // or settles (true -> false), so multi-step turns never trap Step 2+ reasoning
  // permanently closed while still auto-folding cleanly once tools or reply begin.
  useEffect(() => {
    if (previousLiveRef.current !== liveThinking) {
      setManualOpen(null);
      if (liveThinking) {
        viewportPinnedRef.current = true;
      }
    }
    previousLiveRef.current = liveThinking;
  }, [liveThinking]);

  // If new reasoning text streams in during a multi-step turn while liveThinking
  // is active, re-pin viewport follow so Step 2+ reasoning is always visible.
  useEffect(() => {
    const nextLen = text.trim().length;
    if (liveThinking && nextLen > previousTextLenRef.current) {
      viewportPinnedRef.current = true;
    }
    previousTextLenRef.current = nextLen;
  }, [text, liveThinking]);

  useEffect(() => {
    if (!liveThinking || !startedAt) {
      return undefined;
    }
    const tick = () => {
      setLiveElapsedMs(Math.max(0, Date.now() - startedAt));
    };
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [liveThinking, startedAt]);

  const isOpen = manualOpen !== null ? manualOpen : liveThinking;

  useEffect(() => {
    setResolvedLazyText(null);
    setLazyFailed(false);
    setLazyLoading(false);
  }, [lazyBlob?.blob_id]);

  useEffect(() => {
    if (!isOpen || !lazyBlob || resolvedLazyText !== null) {
      return undefined;
    }
    let cancelled = false;
    ensureLazyBlobClientInstalled();
    setLazyLoading(true);
    setLazyFailed(false);
    void fetchLazyBlobContent(lazyBlob.blob_id)
      .then((content) => {
        if (!cancelled) {
          setResolvedLazyText(content);
          setLazyLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLazyFailed(true);
          setLazyLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, lazyBlob, resolvedLazyText, lazyRetryTick]);

  // Gently follow live reasoning inside the scrollable peek viewport unless
  // the learner manually scrolled upward to read earlier reasoning lines.
  useEffect(() => {
    const el = viewportRef.current;
    if (!liveThinking || !isOpen || !el || !viewportPinnedRef.current) {
      return undefined;
    }
    const raf = window.requestAnimationFrame(() => {
      const target = Math.max(0, el.scrollHeight - el.clientHeight);
      if (target - el.scrollTop >= 1) {
        el.scrollTop = target;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [text, liveThinking, isOpen]);

  const trimmed = (resolvedLazyText ?? text).trim();
  const wantsRichThinking = isOpen && Boolean(trimmed) && THINKING_RICH_MARKUP_RE.test(trimmed);

  useEffect(() => {
    if (!wantsRichThinking || richReady) {
      return;
    }
    let cancelled = false;
    void loadMarkdownPlugins()
      .then(() => {
        if (!cancelled) {
          setRichReady(true);
        }
      })
      .catch(() => {
        // Keep clean plain-text fallback when chunks fail to load.
      });
    return () => {
      cancelled = true;
    };
  }, [wantsRichThinking, richReady]);

  if (!trimmed && !liveThinking) {
    return null;
  }

  const effectiveDurationMs = liveThinking
    ? Math.max(liveElapsedMs, durationMs ?? 0)
    : durationMs;
  const formattedDuration = formatThinkingElapsed(effectiveDurationMs);
  const liveHeading = formattedDuration
    ? copy.thinkingLive.replace(/[….]+$/, "")
    : copy.thinkingLive;
  const summaryText = liveThinking
    ? liveHeading
    : formattedDuration
      ? copy.thoughtFor.replace("{t}", formattedDuration)
      : copy.thoughtTitle;

  const stateAttr = liveThinking ? "thinking" : isOpen ? "open" : "collapsed";

  return (
    <div
      className={`coach-thinking-block${liveThinking ? " is-thinking" : ""}${isOpen ? " is-open" : ""}`}
      data-testid="coach-thinking-block"
      data-state={stateAttr}
    >
      <button
        type="button"
        className="coach-thinking-block__toggle"
        data-testid="coach-thinking-toggle"
        aria-expanded={isOpen}
        aria-controls={thinkingRegionId}
        onClick={() => setManualOpen((current) => !(current !== null ? current : isOpen))}
      >
        {/* The action leads the name, and the visible summary stays in it: an
            aria-label that replaced the summary would hide how long the
            reasoning took and whether it is still running. */}
        <span className="sr-only">{isOpen ? copy.collapse : copy.expand}: </span>
        <span
          className={`coach-thinking-block__label${liveThinking ? " coach-thinking-block__label--sweeping" : ""}`}
        >
          {summaryText}
          {liveThinking && formattedDuration ? (
            <span className="coach-thinking-block__clock coach-meta-nums">
              {" "}
              {formattedDuration}
            </span>
          ) : null}
        </span>
        <svg
          className="coach-thinking-block__chevron"
          viewBox="0 0 12 12"
          width="11"
          height="11"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.5 2.75 7.75 6 4.5 9.25" />
        </svg>
      </button>

      <div className="coach-thinking-block__collapse" id={thinkingRegionId} aria-hidden={!isOpen}>
        <div className="coach-thinking-block__collapse-inner">
          <div
            ref={viewportRef}
            className={`coach-thinking-block__viewport${trimmed.length > 360 ? " has-fade-mask" : ""}`}
            onScroll={(event) => {
              const el = event.currentTarget;
              viewportPinnedRef.current = el.scrollHeight - el.clientHeight - el.scrollTop < 24;
            }}
          >
            {wantsRichThinking && richReady ? (
              <div className="coach-thinking-block__content coach-thinking-block__content--rich">
                <MessageRichContent body={trimmed} language={language} streaming={liveThinking} />
              </div>
            ) : (
              <div className="coach-thinking-block__content">{trimmed}</div>
            )}
            {lazyBlob && lazyLoading ? (
              <p className="coach-thinking-block__meta" role="status">{copy.loadingDetails}</p>
            ) : null}
            {lazyBlob && lazyFailed ? (
              <p className="coach-thinking-block__meta" role="alert">
                {copy.loadDetailsFailed}{" "}
                <button
                  type="button"
                  className="coach-thinking-block__retry"
                  onClick={() => setLazyRetryTick((n) => n + 1)}
                >
                  {copy.retryLoadDetails}
                </button>
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});
