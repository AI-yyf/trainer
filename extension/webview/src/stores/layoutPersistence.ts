import type { ActiveWorkbenchView, PersistedWorkbenchState } from "../lib/types";
import { normalizeLearningSection, normalizeSidebarView } from "../lib/types";
import { sanitizeVisibleText } from "../lib/visibleText";
import { getPersistedState, inVsCodeWebview, setPersistedState } from "../lib/vscode";
import type { PersistedGoal } from "./types";

const GOAL_STORAGE_KEY = "trainer.goal.v1";

// Non-reactive scroll offsets: updating scroll position never notifies React subscribers.
let persistedSurfaceScrollPositions: Record<string, number> = {};

// Live selection authority (T-0024): prevents stale layout writers from overwriting
// the active view the learner has since moved to.
let liveActiveView: ActiveWorkbenchView = "coach";

// Late-bound snapshot reader installed by index.ts so layoutPersistence stays
// free of circular imports back into the 5 domain stores.
let layoutSnapshotReader: (() => PersistedWorkbenchState) | undefined;

export function registerLayoutSnapshotReader(reader: () => PersistedWorkbenchState): void {
  layoutSnapshotReader = reader;
}

export function getLiveActiveView(): ActiveWorkbenchView {
  return liveActiveView;
}

export function setLiveActiveView(view: ActiveWorkbenchView): void {
  liveActiveView = view;
}

export function getPersistedSurfaceScrollPositions(): Readonly<Record<string, number>> {
  return persistedSurfaceScrollPositions;
}

export function hydrateSurfaceScrollPositions(positions?: Record<string, number>): void {
  persistedSurfaceScrollPositions = { ...(positions ?? {}) };
}

export function resetSurfaceScrollPositions(): void {
  persistedSurfaceScrollPositions = {};
}

export function defaultPersistedLayout(): PersistedWorkbenchState {
  const isVsCode = inVsCodeWebview();
  const isZh =
    typeof navigator !== "undefined" && navigator.language.toLowerCase().startsWith("zh");
  return {
    themePreference: isVsCode ? "system" : "dark",
    learningSurfaceAlignment: "left",
    activeView: "coach",
    composerLanguage: isZh ? "zh-CN" : "en-US",
    composerAnswerMode: "auto",
    teachingStyle: "auto",
    resourceSearchMode: "lexical",
    includeCurrentFile: true,
    includeSelection: true,
    includeDiagnostics: true,
    includeRelatedFiles: true,
    contextDetail: "balanced",
    followCurrentFile: true,
    coachDefaults: {
      memoryScope: "personal",
      workingSetMode: "balanced",
      reviewCadence: "steady",
      reviewReminderMode: "due",
      workspaceMemoryToggles: {
        decisions: true,
        patterns: true,
        resources: true,
      },
    },
    composerDraft: "",
    composerSendPreference: "jump",
  };
}

export function readPersistedLayoutSafe(): PersistedWorkbenchState {
  const defaults = defaultPersistedLayout();
  const persisted = getPersistedState();
  const legacySection = normalizeLearningSection(persisted?.activeView);
  return {
    ...defaults,
    ...persisted,
    composerDraft: sanitizeVisibleText(persisted?.composerDraft).trim(),
    learningSurfaceAlignment: persisted?.learningSurfaceAlignment === "right" ? "right" : "left",
    activeView: normalizeSidebarView(persisted?.activeView),
    learningDrawerOpen: legacySection ? true : persisted?.learningDrawerOpen === true,
    learningSection: normalizeLearningSection(persisted?.learningSection) ?? legacySection ?? "goal",
  };
}

export function withPersistedSurfaceScroll(next: PersistedWorkbenchState): PersistedWorkbenchState {
  return {
    ...next,
    activeView: liveActiveView,
    surfaceScrollPositions: { ...persistedSurfaceScrollPositions },
  };
}

export function persistLayout(next: PersistedWorkbenchState): PersistedWorkbenchState {
  setPersistedState(withPersistedSurfaceScroll(next));
  return next;
}

export function persistCurrentLayoutSnapshot(
  override?: Partial<PersistedWorkbenchState>,
): PersistedWorkbenchState {
  const base = layoutSnapshotReader ? layoutSnapshotReader() : defaultPersistedLayout();
  const next = override ? { ...base, ...override } : base;
  return persistLayout(next);
}

export function rememberSurfaceScrollPosition(key: string, position: number): void {
  if (persistedSurfaceScrollPositions[key] === position) {
    return;
  }
  persistedSurfaceScrollPositions[key] = position;
  const base = layoutSnapshotReader ? layoutSnapshotReader() : defaultPersistedLayout();
  setPersistedState(withPersistedSurfaceScroll(base));
}

function readGoalStore(): Record<string, PersistedGoal> {
  if (typeof localStorage === "undefined") {
    return {};
  }
  try {
    const raw = localStorage.getItem(GOAL_STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const entries = Object.entries(parsed as Record<string, unknown>)
      .filter((entry): entry is [string, PersistedGoal] => {
        const value = entry[1] as { text?: unknown; paused?: unknown } | undefined;
        return Boolean(value && typeof value.text === "string" && value.text.trim());
      })
      .map(([sessionId, value]) => [sessionId, { text: value.text, paused: value.paused === true }]);
    return Object.fromEntries(entries.slice(-24));
  } catch {
    return {};
  }
}

function writeGoalStore(store: Record<string, PersistedGoal>): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(GOAL_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage can be unavailable in restricted webviews; goal mode still works for the session.
  }
}

export function persistGoalState(
  sessionId: string | undefined,
  snapshot: { goalMode: boolean; goalText: string; goalPaused: boolean },
): void {
  const resolvedSessionId = sessionId?.trim();
  if (!resolvedSessionId) {
    return;
  }
  const store = readGoalStore();
  if (!snapshot.goalMode || !snapshot.goalText.trim()) {
    if (!store[resolvedSessionId]) {
      return;
    }
    delete store[resolvedSessionId];
  } else {
    store[resolvedSessionId] = { text: snapshot.goalText, paused: snapshot.goalPaused };
  }
  writeGoalStore(store);
}

export function readGoalState(sessionId: string | undefined): PersistedGoal | undefined {
  const resolvedSessionId = sessionId?.trim();
  return resolvedSessionId ? readGoalStore()[resolvedSessionId] : undefined;
}
