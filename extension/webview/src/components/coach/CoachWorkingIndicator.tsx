import { useEffect, useRef, useState } from "react";

import { COACH_WORKING_LABELS } from "../../lib/i18n/segments/coachInlineText";
import type { TrainerStage } from "../../lib/trainerStage";
import type { ComposerLanguage } from "../../lib/types";

/**
 * Quiet tabular elapsed duration so a long turn never looks frozen. The timer
 * lives inside this leaf component so the rest of the thread does not re-render
 * every second.
 */
function elapsedLabel(seconds: number, _language: ComposerLanguage): string {
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  return `${seconds}s`;
}

interface CoachWorkingIndicatorProps {
  language: ComposerLanguage;
  className?: string;
  /** Stable stream id: remounting the pane must not restart the clock. */
  messageId?: string;
  /** The live tool stage, e.g. searching, downloading, organizing or creating cards. */
  stage?: TrainerStage;
  /** Kept for caller compatibility; editorial stream never renders grey skeleton bars. */
  showSkeleton?: boolean;
}

// One live turn at a time; the newest stream id prunes the rest.
const WORKING_STARTED_AT = new Map<string, number>();

export function CoachWorkingIndicator({
  language,
  className,
  messageId,
  stage,
}: CoachWorkingIndicatorProps) {
  const key = messageId?.trim() || "default";
  const prevKeyRef = useRef(key);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [startedAt, setStartedAt] = useState(() => {
    const existing = WORKING_STARTED_AT.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const now = performance.now();
    WORKING_STARTED_AT.set(key, now);
    return now;
  });

  useEffect(() => {
    const prevKey = prevKeyRef.current;
    if (prevKey !== key) {
      prevKeyRef.current = key;
      const existing = WORKING_STARTED_AT.get(key);
      if (existing !== undefined) {
        setStartedAt(existing);
        setElapsedMs(Math.max(0, performance.now() - existing));
      } else if (prevKey === "default" && key !== "default") {
        // Carry over the pre-SSE startup clock seamlessly into the real stream id.
        const inherited = WORKING_STARTED_AT.get("default") ?? startedAt;
        WORKING_STARTED_AT.set(key, inherited);
        setStartedAt(inherited);
      } else {
        const now = performance.now();
        WORKING_STARTED_AT.set(key, now);
        setStartedAt(now);
        setElapsedMs(0);
      }
    }
    for (const candidate of WORKING_STARTED_AT.keys()) {
      if (candidate !== key) {
        WORKING_STARTED_AT.delete(candidate);
      }
    }
    const timer = window.setInterval(() => {
      setElapsedMs(performance.now() - startedAt);
    }, 1000);
    return () => {
      window.clearInterval(timer);
      if (key === "default") {
        WORKING_STARTED_AT.delete("default");
      }
    };
  }, [key, startedAt]);

  const label = stage?.label ?? COACH_WORKING_LABELS[language] ?? COACH_WORKING_LABELS["en-US"];
  const seconds = Math.floor(elapsedMs / 1000);
  const stageKind = stage?.kind ?? "think";
  const classes = [
    "coach-streaming-dots",
    "coach-working",
    `coach-working--${stageKind}`,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={classes}
      role="status"
      aria-live="polite"
      aria-label={label}
      data-stage={stageKind}
    >
      <div className="coach-working__bar">
        <span className="coach-working__text coach-working__label--shimmer">
          <span className="coach-working__label">{label}</span>
          {seconds >= 1 ? (
            <span className="coach-working__elapsed coach-meta-nums" aria-hidden="true">
              {" "}
              {elapsedLabel(seconds, language)}
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}
