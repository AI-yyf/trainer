import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { resolveDockContextAnchor } from "../lib/composerDock";
import type { ActiveWorkbenchView, MessageAttachment } from "../lib/types";

export type ContextMenu = "context" | "resources" | "model" | "history" | undefined;

export function useMenuState() {
  const [openMenu, setOpenMenu] = useState<ContextMenu>();
  return { openMenu, setOpenMenu };
}

interface ComposerSubmission {
  text: string;
  attachments?: MessageAttachment[];
}

interface ComposerActionPreview {
  kind: "plan" | "browser" | "library";
  key: string;
  scope: string;
  text: string;
  detail?: string;
  submission?: ComposerSubmission;
}

/** A queued request has left the draft; confirmation must retain that submission. */
export function useComposerActionPreview() {
  const [preview, setPreview] = useState<ComposerActionPreview>();
  const requestPreview = (value: Omit<ComposerActionPreview, "submission">, submission?: ComposerSubmission) => {
    setPreview({ ...value, submission });
  };
  const confirmPreview = (submit: (key: string, submission?: ComposerSubmission) => Promise<void>) => {
    if (preview) void submit(preview.key, preview.submission);
  };
  return { preview, setPreview, requestPreview, confirmPreview };
}

/** Automatic dock context anchor state scoped to surface + anchor identity. */
export function useComposerDockAnchor(
  surface: ActiveWorkbenchView,
  stageTitle?: string | null,
  stageProgress?: string | null,
  resourceLabel?: string | null,
) {
  const [suppressedId, setSuppressedId] = useState<string | null>(null);
  const anchor = resolveDockContextAnchor(surface, { stageTitle, stageProgress, resourceLabel });
  const anchorId = anchor?.id ?? null;
  useEffect(() => {
    setSuppressedId(null);
  }, [anchorId]);
  const suppressed = anchorId !== null && suppressedId === anchorId;
  return {
    anchor: suppressed ? null : anchor,
    suppressed,
    suppress: () => setSuppressedId(anchorId),
  };
}

export function useComposerModelQuery<T extends { label: string; model: string }>(items: T[]) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) =>
      [item.label, item.model].some((value) => value.toLowerCase().includes(q)),
    );
  }, [items, query]);
  return { query, setQuery, filtered };
}

interface QueuedSubmission {
  id: string;
  text: string;
  attachments: MessageAttachment[];
}

type Submit = (key?: string, submission?: ComposerSubmission) => Promise<void>;

/** Drain queued submissions in order, stopping for a live reply or confirmation. */
export function useComposerQueue(scope: string, busy: boolean, submit: RefObject<Submit | null>) {
  const [queue, setQueue] = useState<{ scope: string; items: QueuedSubmission[] }>({ scope, items: [] });
  const items = queue.scope === scope ? queue.items : [];
  const setItems: Dispatch<SetStateAction<QueuedSubmission[]>> = useCallback((update) => {
    setQueue((current) => {
      const previous = current.scope === scope ? current.items : [];
      return { scope, items: typeof update === "function" ? update(previous) : update };
    });
  }, [scope]);
  useEffect(() => {
    if (busy || queue.scope !== scope || queue.items.length === 0) return;
    const [next, ...rest] = queue.items;
    setItems(rest);
    void submit.current?.(undefined, { text: next.text, attachments: next.attachments });
  }, [busy, queue, scope, setItems, submit]);
  return { items, setItems };
}

export type PlanComposerMode = "explain" | "generate" | "evidence" | "blocker";

export interface PlanComposerDraftReplacement {
  source: "stage" | "project-subplan";
  targetTitle: string;
}

export function useLearningPlanController() {
  const [planComposerMode, setPlanComposerMode] = useState<PlanComposerMode>("explain");
  const [coachPlanContext, setCoachPlanContext] = useState<PlanComposerMode>();
  const [pendingPlanComposerDraftReplacement, setPendingPlanComposerDraftReplacement] =
    useState<PlanComposerDraftReplacement>();
  return {
    planComposerMode,
    setPlanComposerMode,
    coachPlanContext,
    setCoachPlanContext,
    pendingPlanComposerDraftReplacement,
    setPendingPlanComposerDraftReplacement,
  };
}
