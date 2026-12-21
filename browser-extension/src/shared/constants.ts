export const API = {
  health: "/v1/coach/health",
  pair: "/v1/browser-bridge/pair",
  status: "/v1/browser-bridge/status",
  capture: "/v1/library/resources/action",
  autoPair: "/v1/browser-bridge/pair",
  autoPairCandidates: "/v1/browser-bridge/pair",
  coachDraft: "/v1/browser-bridge/action",
  chatEventsStream: "/v1/browser-bridge/events/stream?channel=chat",
} as const;

export const DEEP_LINK_PREFIX = "vscode://local.trainer-extension/library/";
export const HOST_DEEP_LINK = "vscode://local.trainer-extension/";

export const SIDECAR = {
  host: "127.0.0.1",
  defaultBaseUrl: "http://127.0.0.1:8765",
  managedPortStart: 34891,
  managedPortEnd: 34911,
  standalonePersonalPort: 34880,
  probeTimeoutMs: 900,
} as const;

export const LIMITS = {
  historyDisplay: 5,
  historyStore: 50,
  queue: 100,
  askQuestion: 500,
} as const;

export const STORAGE_KEYS = {
  baseUrl: "trainerCapture.baseUrl",
  pairingNeededUrl: "trainerCapture.pairingNeededUrl",
  credential: "trainerCapture.credential",
  history: "trainerCapture.history",
  queue: "trainerCapture.queue",
  draftQueue: "trainerCapture.draftQueue",
  workspaceName: "trainerCapture.workspaceName",
  bindingSecret: "trainerCapture.bindingSecret",
  bindingSecrets: "trainerCapture.bindingSecrets",
  autoPairDisabled: "trainerCapture.autoPairDisabled",
  pendingQuestion: "trainerCapture.pendingQuestion",
  workspaceId: "trainerCapture.workspaceId",
  workspaceFocusAt: "trainerCapture.workspaceFocusAt",
  pinnedWorkspaceId: "trainerCapture.pinnedWorkspaceId",
  pinnedWorkspaceName: "trainerCapture.pinnedWorkspaceName",
  targetDir: "trainerCapture.targetDir",
  connection: "trainerCapture.connection",
  statusCache: "trainerCapture.statusCache",
  notice: "trainerCapture.notice",
  consumedBootstrapCode: "trainerCapture.consumedBootstrapCode",
  openPanelOnActionClick: "trainerCapture.openPanelOnActionClick",
  autoReloadAttempt: "trainerCapture.autoReloadAttempt",
  loadedBundleMarker: "trainerCapture.loadedBundleMarker",
  runtimePanelActivities: "trainerCapture.runtimePanelActivities",
} as const;

export function pendingQuestionKey(tabId?: number | null): string {
  const id = Number.isInteger(Number(tabId)) ? Number(tabId) : -1;
  return `${STORAGE_KEYS.pendingQuestion}:${id}`;
}

export const BOOTSTRAP_PAIR_FILE = "bootstrap-pair.json";
export const BUNDLE_VERSION_FILE = "trainer-browser-capture.json";

export const CAPTURE_KINDS = ["web", "pdf", "github_repo", "gitee_repo", "gitlab_repo"] as const;
export const DOWNLOAD_KINDS = ["pdf", "github_repo", "gitee_repo", "gitlab_repo"] as const;
export const DRAFT_SOURCE_KINDS = new Set(["pdf", "github_repo", "gitee_repo", "gitlab_repo"]);

export const REPO_KINDS: Record<string, string> = {
  "github.com": "github_repo",
  "www.github.com": "github_repo",
  "gitee.com": "gitee_repo",
  "www.gitee.com": "gitee_repo",
  "gitlab.com": "gitlab_repo",
  "www.gitlab.com": "gitlab_repo",
};

export const DEFAULT_TARGET_DIR = "Trainer Library/";
export const MAX_TARGET_DIR_DEPTH = 6;
export const MAX_TARGET_DIR_SEGMENT_CHARS = 60;
export const MAX_TARGET_DIR_CHARS = 240;

export const RESERVED_TARGET_DIR_SEGMENTS = new Set([
  ".trainer",
  ".trainer-sandbox",
  ".git",
  "inline-resources",
  "sandbox",
]);

export const GITHUB_RESERVED_OWNERS = new Set([
  "about", "apps", "collections", "contact", "enterprise", "events", "explore",
  "features", "issues", "login", "marketplace", "new", "notifications", "orgs",
  "pricing", "pulls", "search", "settings", "site", "sponsors", "topics",
  "trending", "users",
]);

export const GITEE_RESERVED_OWNERS = new Set([
  "about", "dashboard", "education", "enterprises", "explore", "features",
  "help", "login", "notifications", "organizations", "profile", "search",
  "settings", "signup",
]);

export const GITLAB_RESERVED_PREFIXES = new Set([
  "admin", "dashboard", "explore", "groups", "help", "profile", "projects",
  "search", "users",
]);

export const TRACKING_PARAM_PATTERNS = [/^utm_/i];
export const TRACKING_PARAMS = new Set([
  "_ga", "_gl", "dclid", "fbclid", "gclid", "igshid", "mc_cid", "mc_eid",
  "ref_src", "ref_url", "scm", "spm", "trk", "twclid", "yclid",
]);

export const REQUEST_TIMEOUT_MS = 120000;
export const PAIR_TIMEOUT_MS = 15000;
export const STATUS_TIMEOUT_MS = 8000;
