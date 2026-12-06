import { memo, useEffect, useId, useRef, useState } from "react";

import {
  describeFileReference,
  fileReferenceTitle,
  type FileReference,
} from "../../../../../shared/src/fileReference";
import { describeTrainerStopReason } from "../../../../../shared/src/protocol";
import type { AgentToolActivity } from "../../app/useWorkbenchState";
import {
  agentActivityStripCopy,
  resolveToolActivityLabel,
} from "../../lib/i18n/segments/agentActivityStripCopy";
import { currentTrainerStage, trainerStageLabel } from "../../lib/trainerStage";
import type { ComposerLanguage, ResourceRecord } from "../../lib/types";
import { postMessage } from "../../lib/vscode";
import { useOpenFileReference } from "./MessageRichContent";
import {
  hasCoachToolResultFailure,
  resolveCoachToolResultCopy,
  summarizeSafeCoachToolResult,
} from "./coachToolResultCopy";

interface AgentActivityStripProps {
  activities: AgentToolActivity[];
  /** Kept for host compatibility; the restrained strip no longer prints step numbers. */
  step?: number;
  language?: ComposerLanguage;
  stopReason?: string;
  /** Current library records so library tool targets open directly on click. */
  resources?: ResourceRecord[];
  /** True once visible answer text has started streaming (auto-folds completed timeline). */
  replyStarted?: boolean;
}

const WORKSPACE_FILE_TOOLS = new Set(["project_read"]);

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

function projectFileRefForActivity(activity: AgentToolActivity): FileReference | undefined {
  if (!WORKSPACE_FILE_TOOLS.has(activity.name)) {
    return undefined;
  }
  const path = typeof activity.args?.path === "string" ? activity.args.path.trim() : "";
  if (!path) {
    return undefined;
  }
  const line = positiveInt(activity.args?.start_line ?? activity.args?.startLine);
  const endLine = positiveInt(activity.args?.end_line ?? activity.args?.endLine);
  return {
    path,
    ...(line !== undefined ? { line } : {}),
    ...(line !== undefined && endLine !== undefined && endLine >= line ? { endLine } : {}),
  };
}

function libraryResourceIdForActivity(
  activity: AgentToolActivity,
  resources?: ResourceRecord[],
): string | undefined {
  const raw = activity.args?.resource_id ?? activity.args?.resourceId;
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim();
  }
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
      if (matched?.id) {
        return matched.id;
      }
    }
  }
  return undefined;
}

function urlForActivity(activity: AgentToolActivity): string | undefined {
  const raw = activity.args?.url;
  return typeof raw === "string" && /^https?:\/\//i.test(raw.trim()) ? raw.trim() : undefined;
}

function activityTargetText(activity: AgentToolActivity): string {
  const args = activity.args;
  if (!args || typeof args !== "object") {
    return "";
  }
  const candidate =
    args.path ??
    args.sandbox_path ??
    args.new_path ??
    args.folder_path ??
    args.directory ??
    args.query ??
    args.pattern ??
    args.url ??
    args.symbol ??
    args.name ??
    args.skill_id ??
    args.skill_name ??
    args.module ??
    args.topic ??
    args.focus_area ??
    args.title ??
    args.folder ??
    args.command;
  if (typeof candidate === "string") {
    let cleaned = candidate.replace(/\s+/g, " ").trim();
    if (/^https?:\/\//i.test(cleaned)) {
      try {
        const parsed = new URL(cleaned);
        const pathPart = parsed.pathname === "/" ? "" : parsed.pathname;
        cleaned = `${parsed.hostname}${pathPart}`.replace(/\/+$/, "");
      } catch {
        // Keep raw trimmed string when URL parsing fails
      }
    }
    return cleaned.length > 42 ? `${cleaned.slice(0, 41)}…` : cleaned;
  }
  if (Array.isArray(args.paths) && args.paths.length > 0) {
    return `${String(args.paths[0]).trim()} (+${args.paths.length - 1})`;
  }
  return "";
}

function humanizeToolName(name: string): string {
  const normalized = name.replace(/_/g, " ").trim();
  return normalized.length > 0 ? normalized : name;
}

function stopReasonLine(stopReason: string | undefined, language: ComposerLanguage) {
  const stopReasonLabel = describeTrainerStopReason(stopReason, language);
  if (!stopReasonLabel) {
    return null;
  }
  return (
    <span className="agent-activity-strip__stop-reason">
      {agentActivityStripCopy(language, "结束原因：{reason}").replace("{reason}", stopReasonLabel)}
    </span>
  );
}

function activityNeedsRetry(activity: AgentToolActivity): boolean {
  // Tool payloads are untrusted; only the result envelope decides failure.
  // Raw transport diagnostics never reach this rail.
  return activity.status === "failed" || hasCoachToolResultFailure(undefined, activity.result);
}

function failedActivityHint(
  activity: AgentToolActivity,
  language: ComposerLanguage,
): string | undefined {
  if (!activityNeedsRetry(activity)) {
    return undefined;
  }
  const copy = resolveCoachToolResultCopy(language);
  return copy.needsRetry;
}

/** Hover-only safe detail. */
function stripHint(activities: AgentToolActivity[], language: ComposerLanguage): string | undefined {
  const failed = activities.find(activityNeedsRetry);
  if (failed) {
    return failedActivityHint(failed, language);
  }
  for (const activity of [...activities].reverse()) {
    if (activity.status !== "succeeded") {
      continue;
    }
    const hint = summarizeSafeCoachToolResult(activity.result, language);
    if (hint) {
      return hint;
    }
  }
  return undefined;
}

function summarizeActivitySet(
  activities: AgentToolActivity[],
  language: ComposerLanguage,
): string {
  const running = activities.filter((activity) => activity.status === "running");
  const failed = activities.filter(activityNeedsRetry);
  if (failed.length > 0 && running.length === 0) {
    return resolveCoachToolResultCopy(language).blocked;
  }
  if (failed.length > 0 && running.length > 0) {
    return agentActivityStripCopy(language, "正在核对上下文，同时有一步需要重试");
  }
  if (running.length > 0) {
    return currentTrainerStage(activities, language).label;
  }
  // Once tools have settled, the only remaining stage is shaping the answer.
  return trainerStageLabel("finalize", language);
}

/** Refined 14px timeline status glyph: concentric halo -> SVG draw-in check / crimson X / muted dash. */
export function ToolTimelineStatusGlyph({
  status,
  failed,
}: {
  status: AgentToolActivity["status"];
  failed?: boolean;
}) {
  if (status === "running") {
    return (
      <span className="agent-timeline__status agent-timeline__status--running" aria-hidden="true">
        <span className="agent-timeline__pulse" />
      </span>
    );
  }
  if (failed || status === "failed") {
    return (
      <span className="agent-timeline__status agent-timeline__status--failed" aria-hidden="true">
        <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <path d="M4.2 4.2 9.8 9.8M9.8 4.2 4.2 9.8" />
        </svg>
      </span>
    );
  }
  if (status === "skipped") {
    return (
      <span className="agent-timeline__status agent-timeline__status--skipped" aria-hidden="true">
        <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
          <path d="M4 7h6" />
        </svg>
      </span>
    );
  }
  return (
    <span className="agent-timeline__status agent-timeline__status--succeeded" aria-hidden="true">
      <svg viewBox="0 0 14 14" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path className="agent-timeline__check-path" d="M3.2 7.3 5.9 10 10.8 4.4" />
      </svg>
    </span>
  );
}

/**
 * Live Multi-Step Tool Timeline above the streaming reply.
 *
 * Shows each tool call in order with a delicate vertical hairline, 14px status
 * indicator (breathing halo -> SVG stroke-draw checkmark / crimson X),
 * localized verb, and clickable target chip. Auto-folds smoothly via
 * `grid-template-rows` once tools finish and reply text begins streaming.
 */
export const AgentActivityStrip = memo(function AgentActivityStrip({
  activities,
  step,
  language = "en-US",
  stopReason,
  resources,
  replyStarted = false,
}: AgentActivityStripProps) {
  const openFile = useOpenFileReference();
  const visibleActivities = activities.filter((activity) => activity.name !== "coach_finalize");
  const hasRunning = visibleActivities.some((activity) => activity.status === "running");
  const hasFailure = visibleActivities.some(activityNeedsRetry);
  const completedCount = visibleActivities.filter((activity) => activity.status !== "running").length;

  // Open while tools are running (or before body text begins); auto-fold cleanly
  // once tools finish and answer text starts streaming. User clicks override.
  const shouldAutoOpen = hasRunning || !replyStarted;
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const prevAutoOpenRef = useRef(shouldAutoOpen);
  const timelineRegionId = useId();

  useEffect(() => {
    if (prevAutoOpenRef.current !== shouldAutoOpen) {
      setManualOpen(null);
    }
    prevAutoOpenRef.current = shouldAutoOpen;
  }, [shouldAutoOpen]);

  if (visibleActivities.length === 0) {
    return null;
  }

  const isExpanded = manualOpen !== null ? manualOpen : shouldAutoOpen;
  const summary = summarizeActivitySet(visibleActivities, language);
  const stage = currentTrainerStage(visibleActivities, language);
  const hint = stripHint(visibleActivities, language);
  const stepBadgeText =
    typeof step === "number" && Number.isFinite(step) && step >= 2
      ? agentActivityStripCopy(language, "第 {n} 步").replace("{n}", String(Math.floor(step)))
      : undefined;
  const progressCount =
    hasRunning && visibleActivities.length > 0
      ? `${completedCount}/${visibleActivities.length}`
      : String(visibleActivities.length);

  return (
    <div
      className={`agent-activity-strip${hasRunning ? " agent-activity-strip--running" : ""}${hasFailure ? " agent-activity-strip--failed" : ""}${isExpanded ? " is-expanded" : ""}`}
      role="status"
      data-stage={stage.kind}
      data-retry={hasFailure ? "true" : undefined}
      data-testid="agent-activity-strip"
      title={hint}
    >
      <button
        type="button"
        className="agent-activity-strip__summary"
        aria-expanded={isExpanded}
        aria-controls={timelineRegionId}
        onClick={() => setManualOpen((current) => !(current !== null ? current : isExpanded))}
      >
        <span className="agent-activity-strip__lead-wrap">
          {hasRunning ? (
            <span className="agent-timeline__status agent-timeline__status--running" aria-hidden="true">
              <span className="agent-timeline__pulse" />
            </span>
          ) : (
            <ToolTimelineStatusGlyph status={hasFailure ? "failed" : "succeeded"} failed={hasFailure} />
          )}
          <span className={`agent-activity-strip__lead${hasRunning ? " agent-activity-strip__lead--shimmer" : ""}`}>
            {summary}
          </span>
          {stepBadgeText ? (
            <span className="agent-activity-strip__step coach-meta-nums">{stepBadgeText}</span>
          ) : null}
          <span className="agent-activity-strip__count coach-meta-nums">
            {progressCount}
          </span>
        </span>
        {stopReasonLine(stopReason, language)}
        <svg
          className="agent-activity-strip__chevron"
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

      <div className="agent-timeline__collapse" id={timelineRegionId} aria-hidden={!isExpanded}>
        <div className="agent-timeline__collapse-inner">
          <ol className="agent-timeline__list">
            {visibleActivities.map((activity, index) => {
              const failed = activityNeedsRetry(activity);
              const label =
                resolveToolActivityLabel(activity.name, language, activity.args, activity.result) ??
                humanizeToolName(activity.name);
              const target = activityTargetText(activity);
              const fileRef = projectFileRefForActivity(activity);
              const resourceId = libraryResourceIdForActivity(activity, resources);
              const url = urlForActivity(activity);
              const openAction = resourceId
                ? () => postMessage({ type: "resource/open", payload: { resourceId } })
                : fileRef && openFile
                  ? () => openFile(fileRef)
                  : undefined;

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

              return (
                <li
                  key={activity.id}
                  className={`agent-timeline__step agent-timeline__step--${failed ? "failed" : activity.status}`}
                  style={{ "--step-index": index } as React.CSSProperties}
                >
                  <ToolTimelineStatusGlyph status={activity.status} failed={failed} />
                  <span className="agent-timeline__step-body">
                    <span className="agent-timeline__verb">{label}</span>
                    {targetNode}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      </div>

      {hasRunning ? <span className="agent-activity-strip__progress" aria-hidden="true" /> : null}
    </div>
  );
});
