import type { PairedAuth, PairResult } from "../types/capture";

export const MENU_IDS = {
  ask: "trainer-ask",
  save: "trainer-save",
  archive: "trainer-archive",
  archiveLink: "trainer-archive-link",
} as const;

export const FLUSH_ALARM = "trainer-capture-flush";
export const FLUSH_PERIOD_MINUTES = 0.5;
export const RESULT_NOTIFICATION_ID = "trainer-capture-result";
export const NOTIFICATION_LINKS_KEY = "trainerCapture.notificationLinks";
export const BADGE_BACKGROUND = "#4338CA";
export const AUTO_SYNC_DEFERRED_ALARM = "trainer-auto-sync-deferred";

export const REPO_PAGE_PATTERNS = [
  "https://github.com/*",
  "https://www.github.com/*",
  "https://gitee.com/*",
  "https://www.gitee.com/*",
  "https://gitlab.com/*",
  "https://www.gitlab.com/*",
];

export const PDF_PATTERNS = [
  "*://*/*.pdf*",
  "*://arxiv.org/pdf/*",
  "*://*.arxiv.org/pdf/*",
  "*://openreview.net/pdf*",
];

export const ALLOWED_DEEP_LINK_PROTOCOLS = new Set([
  "https:",
  "http:",
  "vscode:",
  "vscode-insiders:",
]);

export const CONTENT_SCRIPT_MESSAGE_TYPES = new Set([
  "trainer:live-selection",
  "trainer:pdf-capture",
  "trainer:open-ask-panel",
]);

export const SIDE_PANEL_TAB_KEY = "trainerCapture.sidePanelTab";

export interface AutoPairOutcome {
  ok: boolean;
  auth?: PairedAuth;
  disabled?: boolean;
  needsPairing?: boolean;
  preferVsCodeUpgrade?: boolean;
  pairingBaseUrl?: string;
  pinnedMissing?: boolean;
  message?: string;
  raw?: PairResult;
}

export const bgState = {
  queueMutationChain: Promise.resolve() as Promise<void>,
  autoPairPromise: null as Promise<AutoPairOutcome> | null,
  autoPairInFlightRePair: false,
  autoPairInFlightStaleCredential: "",
  lastAutoPairAt: 0,
  lastAutoPairResult: null as AutoPairOutcome | null,
  lastPairingNeededUrl: "",
  autoReloadInFlight: false,
};

export function getTC(): typeof TrainerCapture {
  if (typeof self !== "undefined" && (self as unknown as { TrainerCapture?: typeof TrainerCapture }).TrainerCapture) {
    return (self as unknown as { TrainerCapture: typeof TrainerCapture }).TrainerCapture;
  }
  return (globalThis as { TrainerCapture: typeof TrainerCapture }).TrainerCapture;
}
