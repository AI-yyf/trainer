import { useEffect, useState } from "react";

import {
  COACH_PIPELINE_PHASES,
  COACH_WORKING_LABELS,
} from "../../lib/i18n/segments/coachInlineText";
import type { TrainerStage } from "../../lib/trainerStage";
import type { ComposerLanguage } from "../../lib/types";

/**
 * Elapsed label borrowed from ZCode's ChatLoading: the working line carries a
 * quiet, tabular duration so a long turn never looks frozen. The timer lives
 * inside this leaf component, so the rest of the thread does not re-render
 * every second.
 */
function elapsedLabel(seconds: number, language: ComposerLanguage): string {
  switch (language) {
    case "zh-CN":
    case "ja-JP":
      return `${seconds} 秒`;
    case "ko-KR":
      return `${seconds}초`;
    default:
      return `${seconds}s`;
  }
}

type PipelinePhase = 0 | 1 | 2;

function resolvePipelinePhase(kind: TrainerStage["kind"]): PipelinePhase {
  switch (kind) {
    case "retrieve":
    case "download":
    case "organize":
      return 1;
    case "cards":
    case "finalize":
      return 2;
    case "think":
    case "reason":
    default:
      return 0;
  }
}

interface CoachWorkingIndicatorProps {
  language: ComposerLanguage;
  className?: string;
  /** Stable stream id: remounting the pane must not restart the clock. */
  messageId?: string;
  /** The live tool stage, e.g. searching, downloading, organizing or creating cards. */
  stage?: TrainerStage;
  /** Render a calm staggered shimmer skeleton beneath the working line while awaiting body tokens. */
  showSkeleton?: boolean;
}

// One live turn at a time; the newest stream id prunes the rest.
const WORKING_STARTED_AT = new Map<string, number>();

export function CoachWorkingIndicator({
  language,
  className,
  messageId,
  stage,
  showSkeleton = false,
}: CoachWorkingIndicatorProps) {
  const key = messageId?.trim() || "default";
  const [elapsedMs, setElapsedMs] = useState(0);
  const [startedAt] = useState(() => {
    const existing = WORKING_STARTED_AT.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const now = performance.now();
    WORKING_STARTED_AT.set(key, now);
    return now;
  });

  useEffect(() => {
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
  const phaseIndex = resolvePipelinePhase(stageKind);
  const phaseTitles = COACH_PIPELINE_PHASES[language] ?? COACH_PIPELINE_PHASES["en-US"];
  const phases = [
    { id: "understand", title: phaseTitles.understand },
    { id: "gather", title: phaseTitles.gather },
    { id: "compose", title: phaseTitles.compose },
  ];
  const classes = [
    "coach-streaming-dots",
    "coach-working",
    `coach-working--${stageKind}`,
    showSkeleton ? "coach-working--with-skeleton" : "",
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
        <span className="coach-working__orb" aria-hidden="true">
          <span className="coach-working__orb-core" />
        </span>
        <span className="coach-working__label coach-working__label--shimmer">{label}</span>
        <span className="coach-working__pipeline" aria-hidden="true">
          {phases.map((phase, idx) => {
            const state =
              idx < phaseIndex ? "done" : idx === phaseIndex ? "active" : "pending";
            return (
              <span
                key={phase.id}
                className={`coach-working__pip coach-working__pip--${state}`}
                title={phase.title}
              />
            );
          })}
        </span>
        {seconds >= 1 ? (
          <span className="coach-working__elapsed coach-meta-nums" aria-hidden="true">
            {elapsedLabel(seconds, language)}
          </span>
        ) : null}
      </div>
      {showSkeleton ? (
        <div className="coach-working__skeleton" aria-hidden="true">
          <span className="coach-working__skeleton-line coach-working__skeleton-line--long" />
          <span className="coach-working__skeleton-line coach-working__skeleton-line--mid" />
          <span className="coach-working__skeleton-line coach-working__skeleton-line--short" />
        </div>
      ) : null}
    </div>
  );
}
