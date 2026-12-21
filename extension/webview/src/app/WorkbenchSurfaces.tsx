import { memo, Profiler, useEffect, useState, type ProfilerOnRenderCallback, type ReactNode } from "react";
import { ErrorBoundary } from "../components/common/ErrorBoundary";
import type { ActiveWorkbenchView } from "../lib/types";
import { primaryDestinationForRoute } from "../lib/composerDock";

interface SurfaceRuntimeSample {
  renders: number;
  hiddenRenders: number;
  commits: number;
  hiddenCommits: number;
  actualDurationMs: number;
  baseDurationMs: number;
}

declare global {
  interface Window {
    __TRAINER_PROFILE_SURFACES__?: boolean;
    __TRAINER_SURFACE_METRICS__?: Partial<Record<ActiveWorkbenchView, SurfaceRuntimeSample>>;
  }
}

function surfaceSample(view: ActiveWorkbenchView): SurfaceRuntimeSample {
  const metrics = window.__TRAINER_SURFACE_METRICS__ ??= {};
  return metrics[view] ??= {
    renders: 0,
    hiddenRenders: 0,
    commits: 0,
    hiddenCommits: 0,
    actualDurationMs: 0,
    baseDurationMs: 0,
  };
}

function recordSurfaceRender(view: ActiveWorkbenchView, hidden: boolean): void {
  if (window.__TRAINER_PROFILE_SURFACES__ !== true) return;
  const current = surfaceSample(view);
  current.renders += 1;
  if (hidden) current.hiddenRenders += 1;
}

function surfaceProfiler(view: ActiveWorkbenchView, hidden: boolean): ProfilerOnRenderCallback {
  return (_id, _phase, actualDuration, baseDuration) => {
    const current = surfaceSample(view);
    current.commits += 1;
    if (hidden) current.hiddenCommits += 1;
    current.actualDurationMs += actualDuration;
    current.baseDurationMs = baseDuration;
  };
}

const SurfaceContent = memo(function SurfaceContent({ view, hidden, render }: {
  view: ActiveWorkbenchView;
  hidden: boolean;
  render: (view: ActiveWorkbenchView) => ReactNode;
}) {
  recordSurfaceRender(view, hidden);
  const content = render(view);
  return window.__TRAINER_PROFILE_SURFACES__ === true
    ? <Profiler id={view} onRender={surfaceProfiler(view, hidden)}>{content}</Profiler> : content;
}, (previous, next) => {
  // Keep the actual subtree and its local draft/reader/scroll state. Hidden
  // surfaces defer parent-prop updates until the next visit; scoped store
  // subscriptions still receive their own business-critical transitions.
  if (previous.hidden && next.hidden) return true;
  return previous.hidden === next.hidden && previous.render === next.render;
});

/** Resources is the first surface a learner opens from Coach after a turn.
 *  Mount it during the first idle window so the click is a reveal, not a
 *  cold 4000-line component mount. */
const PRELOAD_VIEWS: ActiveWorkbenchView[] = ["resources"];

/** Retain visited surfaces so navigation does not discard readers or form state. */
export function WorkbenchSurfaces({ activeView, render }: {
  activeView: ActiveWorkbenchView;
  render: (view: ActiveWorkbenchView) => ReactNode;
}) {
  const surface = primaryDestinationForRoute(activeView) ?? activeView;
  const [visited, setVisited] = useState<ActiveWorkbenchView[]>([surface]);
  if (!visited.includes(surface)) setVisited([...visited, surface]);
  useEffect(() => {
    const addPreloaded = () => {
      setVisited((current) => {
        const next = [...current];
        for (const view of PRELOAD_VIEWS) {
          if (!next.includes(view)) next.push(view);
        }
        return next;
      });
    };
    const idle = window.requestIdleCallback;
    if (typeof idle === "function") {
      const handle = idle(addPreloaded, { timeout: 800 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(addPreloaded, 400);
    return () => window.clearTimeout(timer);
  }, []);
  return <>{visited.map((view) => {
    const route = view === surface ? activeView : view;
    return <div key={view} className="template-surface" data-surface={route} data-primary-surface={view} hidden={view !== surface}>
      <ErrorBoundary surfaceName={route}>
        <SurfaceContent view={route} hidden={view !== surface} render={render} />
      </ErrorBoundary>
    </div>;
  })}</>;
}
