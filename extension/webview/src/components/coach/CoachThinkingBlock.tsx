import { memo, useEffect, useId, useRef, useState } from "react";

import { formatTrailDuration } from "../../../../../shared/src/fileReference";
import { THINKING_BLOCK_COPY } from "../../lib/i18n/segments/coachMessageBubbleCopy";
import type { ComposerLanguage } from "../../lib/types";

export interface CoachThinkingBlockProps {
  text: string;
  language?: ComposerLanguage;
  /** True while reasoning is actively streaming before visible answer text begins. */
  liveThinking?: boolean;
  /** Epoch ms when reasoning began (drives the live tabular-nums elapsed clock). */
  startedAt?: number;
  /** Settled or latest reasoning duration in milliseconds. */
  durationMs?: number;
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
 * Editorial collapsible Thinking block ("Ink-Light" sweep & origami fold).
 *
 * Opens softly while reasoning is streaming prior to visible reply text, then
 * auto-collapses smoothly once the reply starts or settles. Clickable anytime
 * on both live streams and reloaded persisted `reasoning` message parts.
 */
export const CoachThinkingBlock = memo(function CoachThinkingBlock({
  text,
  language = "en-US",
  liveThinking = false,
  startedAt,
  durationMs,
}: CoachThinkingBlockProps) {
  const copy = THINKING_BLOCK_COPY[language] ?? THINKING_BLOCK_COPY["en-US"];
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = useState<number>(() =>
    startedAt ? Math.max(0, Date.now() - startedAt) : durationMs ?? 0,
  );
  const previousLiveRef = useRef(liveThinking);
  const previousTextLenRef = useRef(text.trim().length);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const viewportPinnedRef = useRef(true);
  const thinkingRegionId = useId();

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
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [liveThinking, startedAt]);

  const isOpen = manualOpen !== null ? manualOpen : liveThinking;

  // Gently follow live reasoning inside the scrollable peek viewport unless
  // the learner manually scrolled upward to read earlier reasoning lines.
  useEffect(() => {
    const el = viewportRef.current;
    if (!liveThinking || !isOpen || !el || !viewportPinnedRef.current) {
      return;
    }
    el.scrollTop = el.scrollHeight;
  }, [text, liveThinking, isOpen]);

  const trimmed = text.trim();
  if (!trimmed && !liveThinking) {
    return null;
  }

  const effectiveDurationMs = liveThinking
    ? Math.max(liveElapsedMs, durationMs ?? 0)
    : durationMs;
  const formattedDuration = formatThinkingElapsed(effectiveDurationMs);
  const summaryText = liveThinking
    ? copy.thinkingLive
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
        <span className="coach-thinking-block__indicator" aria-hidden="true">
          {liveThinking ? (
            <span className="coach-thinking-block__pulse" />
          ) : (
            <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="7" cy="7" r="4.5" strokeOpacity="0.65" />
              <circle cx="7" cy="7" r="1.4" fill="currentColor" stroke="none" />
            </svg>
          )}
        </span>
        <span
          className={`coach-thinking-block__label${liveThinking ? " coach-thinking-block__label--sweeping" : ""}`}
        >
          {summaryText}
        </span>
        {liveThinking && formattedDuration ? (
          <span className="coach-thinking-block__clock coach-meta-nums">{formattedDuration}</span>
        ) : null}
        <svg
          className="coach-thinking-block__chevron"
          viewBox="0 0 12 12"
          width="11"
          height="11"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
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
            <div className="coach-thinking-block__content">{trimmed}</div>
          </div>
        </div>
      </div>
    </div>
  );
});
