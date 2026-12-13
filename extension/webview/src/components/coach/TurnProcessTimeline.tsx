import { memo, useEffect, useId, useRef, useState } from "react";

import {
  describeFileReference,
  fileReferenceTitle,
  type FileReference,
} from "../../../../../shared/src/fileReference";
import { describeTrainerStopReason, type TrainerToolActivity } from "../../../../../shared/src/protocol";
import {
  extractSafeToolResultPreview,
  formatCompactStepDuration,
  type TurnProcessStepGroup,
} from "../../../../../shared/src/turnProcessTimeline";
import { resolveToolActivityLabel } from "../../lib/i18n/segments/agentActivityStripCopy";
import {
  formatLocalizedCountTemplate,
  TURN_PROCESS_TIMELINE_COPY,
} from "../../lib/i18n/segments/turnProcessTimelineCopy";
import { currentTrainerStage, trainerStageLabel } from "../../lib/trainerStage";
import type { ComposerLanguage, ResourceRecord } from "../../lib/types";
import { postMessage } from "../../lib/vscode";
import { CoachThinkingBlock } from "./CoachThinkingBlock";
import { cardIdFromToolActivity, openCoachTrainingCard } from "./CoachInlineCardStrip";
import { useOpenFileReference } from "./MessageRichContent";
import { hasCoachToolResultFailure } from "./coachToolResultCopy";

export interface TurnProcessTimelineProps {
  steps: TurnProcessStepGroup[];
  language?: ComposerLanguage;
  /** True while the assistant turn is actively streaming. */
  live?: boolean;
  /** True once visible answer prose has begun arriving (triggers Option A fold once tools settle). */
  replyStarted?: boolean;
  /** Current live stage kind from the streaming store. */
  liveStageKind?: string;
  /** Settled turn duration fallback for the Option A summary capsule. */
  totalDurationMs?: number;
  /** Current library records so library targets open directly on click. */
  resources?: ResourceRecord[];
  /** Non-normal stop reason badge, if present. */
  stopReason?: string;
}

export const FILE_READ_TOOLS = new Set(["project_read"]);

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

function projectFileRefForActivity(activity: TrainerToolActivity): FileReference | undefined {
  if (!FILE_READ_TOOLS.has(activity.name)) {
    return undefined;
  }
  const path = typeof activity.args?.path === "string" ? activity.args.path.trim() : "";
  if (!path) return undefined;
  const line = positiveInt(activity.args?.start_line ?? activity.args?.startLine);
  const endLine = positiveInt(activity.args?.end_line ?? activity.args?.endLine);
  return {
    path,
    ...(line !== undefined ? { line } : {}),
    ...(line !== undefined && endLine !== undefined && endLine >= line ? { endLine } : {}),
  };
}

function libraryFileRefForActivity(activity: TrainerToolActivity): FileReference | undefined {
  if (
    activity.name !== "library_write" &&
    activity.name !== "library_read" &&
    activity.name !== "save_lecture_note"
  ) {
    return undefined;
  }
  const result =
    activity.result && typeof activity.result === "object" && !Array.isArray(activity.result)
      ? (activity.result as Record<string, unknown>)
      : undefined;
  const candidate =
    (typeof result?.saved_path === "string" && result.saved_path.trim()) ||
    (typeof result?.relative_path === "string" && result.relative_path.trim()) ||
    (typeof result?.note_path === "string" && result.note_path.trim()) ||
    (typeof activity.args?.sandbox_path === "string" && activity.args.sandbox_path.trim()) ||
    (typeof activity.args?.path === "string" && activity.args.path.trim()) ||
    "";
  return candidate ? { path: candidate } : undefined;
}

function libraryResourceIdForActivity(
  activity: TrainerToolActivity,
  resources?: ResourceRecord[],
): string | undefined {
  const raw = activity.args?.resource_id ?? activity.args?.resourceId;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (activity.name === "library_read" && resources?.length) {
    const candidatePath =
      typeof activity.args?.sandbox_path === "string"
        ? activity.args.sandbox_path.trim()
        : typeof activity.args?.path === "string"
          ? activity.args.path.trim()
          : "";
    if (candidatePath) {
      const normalized = candidatePath.replace(/\\/g, "/").toLowerCase();
      const baseName = normalized.split("/").pop() ?? "";
      const matched = resources.find((resource) => {
        const sandbox = (resource.sandboxPath ?? "").replace(/\\/g, "/").toLowerCase();
        const canonical = (resource.canonicalMarkdownPath ?? "").replace(/\\/g, "/").toLowerCase();
        return (
          resource.id === candidatePath ||
          (sandbox &&
            (sandbox === normalized ||
              sandbox.endsWith(`/${normalized}`) ||
              (baseName && sandbox.endsWith(`/${baseName}`)))) ||
          (canonical &&
            (canonical === normalized ||
              canonical.endsWith(`/${normalized}`) ||
              (baseName && canonical.endsWith(`/${baseName}`))))
        );
      });
      if (matched?.id) return matched.id;
    }
  }
  return undefined;
}

function urlForActivity(activity: TrainerToolActivity): string | undefined {
  const result =
    activity.result && typeof activity.result === "object" && !Array.isArray(activity.result)
      ? (activity.result as Record<string, unknown>)
      : undefined;
  const raw = activity.args?.url ?? result?.final_url ?? result?.url;
  return typeof raw === "string" && /^https?:\/\//i.test(raw.trim()) ? raw.trim() : undefined;
}

function activityTargetText(activity: TrainerToolActivity): string {
  const args = activity.args && typeof activity.args === "object" ? activity.args : undefined;
  const result =
    activity.result && typeof activity.result === "object" && !Array.isArray(activity.result)
      ? (activity.result as Record<string, unknown>)
      : undefined;
  const candidate =
    args?.path ??
    args?.sandbox_path ??
    args?.new_path ??
    args?.folder_path ??
    args?.directory ??
    args?.query ??
    args?.pattern ??
    args?.url ??
    args?.symbol ??
    args?.name ??
    args?.skill_id ??
    args?.skill_name ??
    args?.module ??
    args?.topic ??
    args?.focus_area ??
    args?.title ??
    args?.folder ??
    args?.command ??
    result?.final_url ??
    result?.url ??
    result?.saved_path ??
    result?.relative_path ??
    result?.path;
  if (typeof candidate === "string") {
    let cleaned = candidate.replace(/\s+/g, " ").trim();
    if (/^https?:\/\//i.test(cleaned)) {
      try {
        const parsed = new URL(cleaned);
        const host = parsed.hostname.replace(/^www\./i, "");
        const pathPart = parsed.pathname === "/" ? "" : parsed.pathname;
        cleaned = `${host}${pathPart}`.replace(/\/+$/, "");
      } catch {
        // Keep raw trimmed string when URL parsing fails
      }
    }
    return cleaned.length > 48 ? `${cleaned.slice(0, 47)}…` : cleaned;
  }
  if (Array.isArray(args?.paths) && args.paths.length > 0) {
    return `${String(args.paths[0]).trim()} (+${args.paths.length - 1})`;
  }
  return "";
}

function humanizeToolName(name: string): string {
  const normalized = name.replace(/_/g, " ").trim();
  return normalized.length > 0 ? normalized : name;
}

function activityFailed(activity: TrainerToolActivity): boolean {
  if (activity.status === "skipped") return false;
  return activity.status === "failed" || hasCoachToolResultFailure(undefined, activity.result);
}

/** Quiet 12px inline category glyph for file/code/web/verify rows (zero noisy status chrome). */
function ToolInlineKindGlyph({
  activity,
  target,
  failed,
}: {
  activity: TrainerToolActivity;
  target: string;
  failed: boolean;
}) {
  if (failed) {
    return (
      <span className="turn-timeline__kind-icon turn-timeline__kind-icon--failed" aria-hidden="true">
        <svg viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M3.25 3.25 8.75 8.75M8.75 3.25 3.25 8.75" />
        </svg>
      </span>
    );
  }
  if (!target) {
    return null;
  }
  if (activity.name === "web_fetch" || activity.name === "fetch_web_page" || activity.name === "web_search") {
    return (
      <span className="turn-timeline__kind-icon" aria-hidden="true">
        <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="7" cy="7" r="5" />
          <path d="M2.2 7h9.6M7 2a7.5 7.5 0 0 1 0 10M7 2a7.5 7.5 0 0 0 0 10" />
        </svg>
      </span>
    );
  }
  if (activity.name === "project_verify" || activity.name === "library_exec") {
    return (
      <span className="turn-timeline__kind-icon" aria-hidden="true">
        <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 4.5 6 7 3 9.5M7.2 9.5h3.8" />
        </svg>
      </span>
    );
  }
  if (/\.(css|scss|less|json|yaml|yml|toml)$/i.test(target)) {
    return (
      <span className="turn-timeline__kind-icon" aria-hidden="true">
        <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 3c-1.1 0-1.5.6-1.5 1.5v1.2c0 .6-.4 1.1-1 1.3.6.2 1 .7 1 1.3v1.2C3.5 10.4 3.9 11 5 11M9 3c1.1 0 1.5.6 1.5 1.5v1.2c0 .6.4 1.1 1 1.3-.6.2-1 .7-1 1.3v1.2C10.5 10.4 10.1 11 9 11" />
        </svg>
      </span>
    );
  }
  if (
    /\.[a-z0-9]{1,6}$/i.test(target) ||
    activity.name === "project_read" ||
    activity.name === "library_read" ||
    activity.name === "library_write" ||
    activity.name === "save_lecture_note"
  ) {
    return (
      <span className="turn-timeline__kind-icon" aria-hidden="true">
        <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 2.2h4.6L10.8 5v6.8a.8.8 0 0 1-.8.8H4.3a.8.8 0 0 1-.8-.8V2.2Z" />
          <path d="M8 2.2V5h2.8" />
        </svg>
      </span>
    );
  }
  return null;
}

const LiveToolElapsedClock = memo(function LiveToolElapsedClock({
  running,
  startedAt,
  durationMs,
}: {
  running: boolean;
  startedAt?: number;
  durationMs?: number;
}) {
  const [elapsedMs, setElapsedMs] = useState<number>(() =>
    startedAt ? Math.max(0, Date.now() - startedAt) : (durationMs ?? 0),
  );

  useEffect(() => {
    if (!running || !startedAt) return undefined;
    const tick = () => setElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const timer = window.setInterval(tick, 200);
    return () => window.clearInterval(timer);
  }, [running, startedAt]);

  const effective = running ? elapsedMs : durationMs;
  const formatted = formatCompactStepDuration(effective);
  if (!formatted) return null;
  return <span className="turn-timeline__duration coach-meta-nums">{formatted}</span>;
});

const ToolStepRow = memo(function ToolStepRow({
  activity, index, language, resources, live,
}: {
  activity: TrainerToolActivity; index: number; language: ComposerLanguage; resources?: ResourceRecord[]; live: boolean;
}) {
  const copy = TURN_PROCESS_TIMELINE_COPY[language] ?? TURN_PROCESS_TIMELINE_COPY["en-US"];
  const openFile = useOpenFileReference();
  const [detailOpen, setDetailOpen] = useState(false);
  const detailRegionId = useId();

  const failed = activityFailed(activity);
  const label =
    resolveToolActivityLabel(activity.name, language, activity.args, activity.result) ??
    humanizeToolName(activity.name);
  const target = activityTargetText(activity);
  const projectFileRef = projectFileRefForActivity(activity);
  const libraryFileRef = libraryFileRefForActivity(activity);
  const fileRef = projectFileRef ?? libraryFileRef;
  const resourceId = libraryResourceIdForActivity(activity, resources);
  const cardId = cardIdFromToolActivity(activity);
  const url = urlForActivity(activity);
  const openAction = resourceId
    ? () => postMessage({ type: "resource/open", payload: { resourceId } })
    : cardId
      ? () => openCoachTrainingCard(cardId)
      : fileRef && openFile
        ? () => openFile(fileRef)
        : undefined;

  const preview = extractSafeToolResultPreview(activity, language);
  const hasDetailContent = Boolean((preview.detailLines && preview.detailLines.length > 0) || preview.detailCode);
  const running = live && activity.status === "running";
  const effectiveStatus = failed ? "failed" : running ? "running" : activity.status === "running" ? "skipped" : activity.status;

  const targetNode = target ? (
    openAction ? (
      <button
        type="button"
        className="agent-timeline__target agent-timeline__target--link"
        title={fileRef ? fileReferenceTitle(language, fileRef) : target}
        data-file-target={fileRef ? describeFileReference(fileRef) : undefined}
        onClick={openAction}
      >
        <code>{target}</code>
      </button>
    ) : url ? (
      <a
        className="agent-timeline__target agent-timeline__target--link"
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title={url}
      >
        <code>{target}</code>
      </a>
    ) : (
      <code
        className="agent-timeline__target"
        data-file-target={fileRef ? describeFileReference(fileRef) : undefined}
      >
        {target}
      </code>
    )
  ) : null;

  const inlineSummary =
    preview.summary && !(preview.metaBadges?.includes(preview.summary)) ? preview.summary : undefined;

  return (
    <li
      className={`turn-timeline__tool-row agent-timeline__step agent-timeline__step--${effectiveStatus}${detailOpen ? " is-detail-open" : ""}`}
      style={{ "--step-index": index } as React.CSSProperties}
      data-testid="turn-timeline-tool-row"
    >
      <div className="turn-timeline__tool-main">
        <span className="turn-timeline__tool-content">
          <span className="turn-timeline__tool-head">
            <span className={`agent-timeline__verb${running ? " agent-timeline__verb--shimmer" : ""}`}>
              {label}
            </span>
            <ToolInlineKindGlyph activity={activity} target={target} failed={failed} />
            {targetNode}
            {preview.metaBadges?.slice(0, 1).map((badge) => (
              <span key={badge} className="turn-timeline__meta-badge coach-meta-nums">
                {badge}
              </span>
            ))}
            {inlineSummary ? (
              <span
                className={`turn-timeline__tool-summary${failed ? " is-failed" : ""}`}
                data-testid="turn-timeline-tool-summary"
              >
                {inlineSummary}
              </span>
            ) : null}
            <LiveToolElapsedClock
              running={running}
              startedAt={activity.startedAt}
              durationMs={activity.durationMs}
            />
            {hasDetailContent ? (
              <button
                type="button"
                className="turn-timeline__detail-toggle"
                data-testid="turn-timeline-detail-toggle"
                aria-expanded={detailOpen}
                aria-controls={detailRegionId}
                aria-label={detailOpen ? copy.collapseDetail : copy.expandDetail}
                onClick={() => setDetailOpen((open) => !open)}
              >
                <svg
                  className="turn-timeline__detail-chevron"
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
            ) : null}
          </span>
        </span>
      </div>

      {hasDetailContent ? (
        <div
          className="turn-timeline__detail-collapse"
          id={detailRegionId}
          aria-hidden={!detailOpen}
          data-testid="turn-timeline-detail-panel"
        >
          <div className="turn-timeline__detail-inner">
            <div className="turn-timeline__detail-card">
              {preview.detailLines && preview.detailLines.length > 0 ? (
                <ul className="turn-timeline__detail-lines">
                  {preview.detailLines.map((line, lineIdx) => (
                    <li key={`${activity.id}-line-${lineIdx}`}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {preview.detailCode ? (
                <pre className="turn-timeline__detail-code">
                  <code>{preview.detailCode}</code>
                </pre>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </li>
  );
});

function buildOptionASummary(params: {
  steps: TurnProcessStepGroup[];
  allActivities: TrainerToolActivity[];
  language: ComposerLanguage;
  live: boolean;
  hasRunning: boolean;
  isActivelyReasoning: boolean;
  totalDurationMs?: number;
}): string {
  const { steps, allActivities, language, live, hasRunning, isActivelyReasoning, totalDurationMs } = params;
  const copy = TURN_PROCESS_TIMELINE_COPY[language] ?? TURN_PROCESS_TIMELINE_COPY["en-US"];

  if (live && hasRunning) {
    return currentTrainerStage(allActivities, language).label;
  }
  if (live && isActivelyReasoning) {
    return steps.length > 1
      ? copy.workingStep.replace("{n}", String(steps.length))
      : trainerStageLabel("reason", language);
  }

  const summaryParts: string[] = [];
  const stepCount = steps.length;
  const readCount = allActivities.filter(
    (item) => item.name === "project_read" || item.name === "library_read",
  ).length;
  const verifiedPassed = allActivities.some((item) => {
    if (item.name !== "project_verify") return false;
    const rec =
      item.result && typeof item.result === "object" && !Array.isArray(item.result)
        ? (item.result as Record<string, unknown>)
        : undefined;
    return rec?.passed === true || rec?.verdict === "pass" || rec?.verdict === "passed";
  });
  const failedCount = allActivities.filter(activityFailed).length;

  if (stepCount > 1) {
    summaryParts.push(formatLocalizedCountTemplate(copy.completedSteps, stepCount, language));
  } else if (readCount > 0 && readCount === allActivities.length) {
    summaryParts.push(formatLocalizedCountTemplate(copy.readFiles, readCount, language));
  } else if (allActivities.length > 0) {
    summaryParts.push(
      formatLocalizedCountTemplate(copy.completedActions, allActivities.length, language),
    );
  } else if (stepCount === 1) {
    summaryParts.push(formatLocalizedCountTemplate(copy.completedSteps, 1, language));
  }

  const reasoningDurationSum = steps.reduce(
    (acc, group) => acc + (group.reasoning?.durationMs ?? 0),
    0,
  );
  if (reasoningDurationSum >= 100) {
    summaryParts.push(
      copy.thoughtShort.replace("{t}", formatCompactStepDuration(reasoningDurationSum)),
    );
  }

  if (stepCount > 1 && readCount > 0) {
    summaryParts.push(formatLocalizedCountTemplate(copy.readFiles, readCount, language));
  }
  if (verifiedPassed) {
    summaryParts.push(copy.verifiedOk);
  }
  if (failedCount > 0) {
    summaryParts.push(formatLocalizedCountTemplate(copy.needsRetry, failedCount, language));
  }

  const toolDurationSum = allActivities.reduce((acc, item) => acc + (item.durationMs ?? 0), 0);
  const overallMs =
    totalDurationMs !== undefined && totalDurationMs >= 100
      ? totalDurationMs
      : reasoningDurationSum + toolDurationSum >= 100
        ? reasoningDurationSum + toolDurationSum
        : undefined;
  if (overallMs !== undefined && !(reasoningDurationSum >= 100 && allActivities.length === 0)) {
    summaryParts.push(formatCompactStepDuration(overallMs));
  }

  return summaryParts.filter(Boolean).join(" · ") || copy.workingNow;
}

/**
 * Seamless Borderless Chronological Turn Process Stream.
 *
 * Shared by BOTH live streaming turns and settled persisted messages so there
 * is zero box chrome and zero DOM jump when a turn finishes. Steps unfold inline
 * as one organic editorial stream directly above the reply prose, then smoothly
 * fold into a single quiet disclosure line once answer prose arrives or settles.
 */
export const TurnProcessTimeline = memo(function TurnProcessTimeline({
  steps,
  language = "en-US",
  live = false,
  replyStarted = false,
  liveStageKind,
  totalDurationMs,
  resources,
  stopReason,
}: TurnProcessTimelineProps) {
  const copy = TURN_PROCESS_TIMELINE_COPY[language] ?? TURN_PROCESS_TIMELINE_COPY["en-US"];
  const allActivities = steps.flatMap((group) => group.activities);
  const hasTools = allActivities.length > 0;
  const hasNarration = steps.some((group) => Boolean(group.narration?.trim()));
  const hasRunning = live && allActivities.some((item) => item.status === "running");
  const hasFailure = allActivities.some(activityFailed);
  const isPreToolWaitingStage =
    !liveStageKind ||
    liveStageKind === "starting" ||
    liveStageKind === "prepare" ||
    liveStageKind === "think" ||
    liveStageKind === "reason";
  const isActivelyReasoning = Boolean(
    live && !hasRunning && (liveStageKind === "reason" || (!replyStarted && !hasTools && isPreToolWaitingStage)),
  );

  // Stay open while actively working or before visible answer prose begins;
  // smoothly fold into the quiet summary line once answer prose arrives or settles.
  const shouldAutoExpand = Boolean(live && (hasRunning || isActivelyReasoning || !replyStarted));
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const prevAutoExpandRef = useRef(shouldAutoExpand);
  const timelineRegionId = useId();

  useEffect(() => {
    if (prevAutoExpandRef.current !== shouldAutoExpand) {
      // If the learner explicitly pinned the timeline open while inspecting it,
      // keep it open when answer prose starts instead of snapping it shut.
      setManualOpen((current) => (!shouldAutoExpand && current === true ? true : null));
    }
    prevAutoExpandRef.current = shouldAutoExpand;
  }, [shouldAutoExpand]);

  if (steps.length === 0) {
    return null;
  }

  // Fast path: pure single-step thinking-only turn (no tools, no narration) renders
  // directly as the serene editorial CoachThinkingBlock without outer chrome.
  if (!hasTools && !hasNarration && steps.length === 1 && steps[0].reasoning) {
    const seg = steps[0].reasoning;
    return (
      <CoachThinkingBlock
        text={seg.text}
        language={language}
        liveThinking={isActivelyReasoning}
        startedAt={seg.startedAt}
        durationMs={seg.durationMs ?? totalDurationMs}
      />
    );
  }

  const isExpanded = manualOpen !== null ? manualOpen : shouldAutoExpand;
  const summaryText = buildOptionASummary({
    steps,
    allActivities,
    language,
    live,
    hasRunning,
    isActivelyReasoning,
    totalDurationMs,
  });
  const stopReasonLabel = describeTrainerStopReason(stopReason, language);
  const latestStep = steps[steps.length - 1]?.step;
  const isLiveActive = live && (hasRunning || isActivelyReasoning || !replyStarted);
  // While expanded live and actively running tools or reasoning inside steps,
  // avoid competing double-shimmer on the summary header when an inner row or
  // bottom working indicator already carries the live shimmer cue.
  const summaryShimmer = Boolean(isLiveActive && !isExpanded);

  return (
    <div
      className={`turn-timeline agent-activity-strip${isLiveActive ? " agent-activity-strip--running" : ""}${hasFailure ? " agent-activity-strip--failed" : ""}${isExpanded ? " is-expanded" : ""}${!live ? " turn-timeline--settled" : ""}`}
      role={live ? "status" : undefined}
      data-testid={live ? "agent-activity-strip" : "turn-process-timeline"}
      data-turn-timeline-state={live ? "live" : "settled"}
      data-open={isExpanded ? "true" : "false"}
      data-retry={hasFailure ? "true" : undefined}
    >
      <button
        type="button"
        className="agent-activity-strip__summary turn-timeline__summary"
        data-testid={live ? "turn-timeline-summary" : "coach-work-trail-summary"}
        aria-expanded={isExpanded}
        aria-controls={timelineRegionId}
        onClick={() => setManualOpen((current) => !(current !== null ? current : isExpanded))}
      >
        <span className="sr-only">
          {isExpanded ? copy.collapseTimeline : copy.expandTimeline}:{" "}
        </span>
        <span
          className={`agent-activity-strip__lead${summaryShimmer ? " agent-activity-strip__lead--shimmer" : ""}`}
        >
          {summaryText}
        </span>
        {stopReasonLabel ? (
          <span className="agent-activity-strip__stop-reason">
            {copy.stopReasonPrefix.replace("{reason}", stopReasonLabel)}
          </span>
        ) : null}
        <svg
          className="agent-activity-strip__chevron"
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

      <div className="agent-timeline__collapse" id={timelineRegionId} aria-hidden={!isExpanded}>
        <div className="agent-timeline__collapse-inner">
          <div className="turn-timeline__steps">
            {steps.map((group) => {
              // On multi-step turns, never re-open a completed earlier step's thinking
              // block while a later step is running or reasoning.
              const stepIsLiveReasoning = Boolean(
                isActivelyReasoning &&
                  (steps.length === 1
                    ? Boolean(group.reasoning)
                    : group.step === latestStep && group.activities.length === 0),
              );
              return (
                <section
                  key={`step-${group.step}`}
                  className="turn-timeline__step-group"
                  data-step-index={group.step}
                  data-testid="turn-timeline-step-group"
                >
                  {group.narration ? (
                    <p
                      className="turn-timeline__narration"
                      data-testid="turn-timeline-narration"
                    >
                      {group.narration}
                    </p>
                  ) : null}

                  {group.reasoning ? (
                    <div className="turn-timeline__step-thinking">
                      <CoachThinkingBlock
                        text={group.reasoning.text}
                        language={language}
                        liveThinking={stepIsLiveReasoning}
                        startedAt={group.reasoning.startedAt}
                        durationMs={group.reasoning.durationMs}
                      />
                    </div>
                  ) : null}

                  {group.activities.length > 0 ? (
                    <ol className="agent-timeline__list turn-timeline__tool-list">
                      {group.activities.map((activity, actIdx) => (
                        <ToolStepRow
                          key={activity.id}
                          activity={activity}
                          index={actIdx}
                          language={language}
                          resources={resources}
                          live={live}
                        />
                      ))}
                    </ol>
                  ) : null}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
});
