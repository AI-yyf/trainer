/**
 * Slim Coach Feature UI Store (Phase 5).
 *
 * Holds ephemeral client-only UI state for the Coach feature (never duplicates
 * Sidecar SQLite server state) and preserves `closedBookOverride` cleanly across
 * turn submission until the authoritative server decision arrives.
 */

import { create } from "zustand";

export interface CoachUiState {
  closedBookOverrideBySession: Record<string, boolean | undefined>;
  setClosedBookOverride: (sessionKey: string, value: boolean | undefined) => void;
  reconcileServerClosedBook: (sessionKey: string, serverValue: boolean) => void;
  clearSessionUi: (sessionKey: string) => void;
}

export const useCoachUiStore = create<CoachUiState>((set) => ({
  closedBookOverrideBySession: {},
  setClosedBookOverride: (sessionKey, value) =>
    set((state) => ({
      closedBookOverrideBySession: {
        ...state.closedBookOverrideBySession,
        [sessionKey]: value,
      },
    })),
  reconcileServerClosedBook: (sessionKey, serverValue) =>
    set((state) => {
      const current = state.closedBookOverrideBySession[sessionKey];
      if (current === undefined || current === serverValue) {
        const next = { ...state.closedBookOverrideBySession };
        delete next[sessionKey];
        return { closedBookOverrideBySession: next };
      }
      return state;
    }),
  clearSessionUi: (sessionKey) =>
    set((state) => {
      const next = { ...state.closedBookOverrideBySession };
      delete next[sessionKey];
      return { closedBookOverrideBySession: next };
    }),
}));
