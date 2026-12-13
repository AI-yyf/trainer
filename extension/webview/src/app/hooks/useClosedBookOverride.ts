import { useCallback, useEffect } from "react";

import { useCoachUiStore } from "../../features/coach/coachUiStore";

export interface ClosedBookOverride {
  closedBookOverride: boolean | undefined;
  setClosedBookOverride: (next: boolean | undefined) => void;
}

/**
 * The learner's closed-book choice for one session.
 *
 * The server's `teachingDecision.closedBookAssessment` stays authoritative; the
 * override only decides what the composer shows while the learner insists on
 * something the server has not agreed to yet.
 *
 * It has to survive the turn it is submitted with — otherwise the composer
 * flips back to the server's still-stale decision mid-stream — and it has to be
 * released the moment an authoritative decision agrees with it. An override
 * that is never released keeps shadowing every later decision, so the composer
 * jumps back to the server's value the moment something finally clears it.
 */
export function useClosedBookOverride(
  composerSessionKey: string,
  serverClosedBookAssessment: boolean | undefined,
): ClosedBookOverride {
  const closedBookOverride = useCoachUiStore(
    (state) => state.closedBookOverrideBySession[composerSessionKey],
  );
  const setClosedBookOverride = useCallback(
    (next: boolean | undefined) => {
      useCoachUiStore.getState().setClosedBookOverride(composerSessionKey, next);
    },
    [composerSessionKey],
  );
  useEffect(() => {
    if (typeof serverClosedBookAssessment !== "boolean") {
      return;
    }
    useCoachUiStore
      .getState()
      .reconcileServerClosedBook(composerSessionKey, serverClosedBookAssessment);
  }, [composerSessionKey, serverClosedBookAssessment]);
  return { closedBookOverride, setClosedBookOverride };
}
