const AUTH_BACKOFF_STEPS_MS = [30_000, 60_000, 120_000, 300_000, 600_000] as const;

interface DeadCredentialEntry {
  step: number;
  nextRetryAt: number;
  rePairTriggeredForStep: number;
}

const deadCredentials = new Map<string, DeadCredentialEntry>();
let lastBrowserHomeHash = "";

function credKey(baseUrl: string, credential: string): string {
  return `${String(baseUrl || "").trim().replace(/\/+$/, "")}|${String(credential || "").trim()}`;
}

export function syncBrowserHomeHash(homeHash: string): boolean {
  const normalized = String(homeHash || "").trim();
  if (!normalized || normalized === lastBrowserHomeHash) {
    if (normalized) {
      lastBrowserHomeHash = normalized;
    }
    return false;
  }
  const changed = lastBrowserHomeHash !== "";
  lastBrowserHomeHash = normalized;
  if (changed) {
    deadCredentials.clear();
  }
  return changed;
}

export function recordAuthRejected(
  baseUrl: string,
  credential: string,
  now = Date.now(),
): void {
  const key = credKey(baseUrl, credential);
  if (key === "|") {
    return;
  }
  const existing = deadCredentials.get(key);
  const nextStep = existing
    ? Math.min(existing.step + 1, AUTH_BACKOFF_STEPS_MS.length - 1)
    : 0;
  deadCredentials.set(key, {
    step: nextStep,
    nextRetryAt: now + AUTH_BACKOFF_STEPS_MS[nextStep],
    rePairTriggeredForStep: existing ? existing.rePairTriggeredForStep : -1,
  });
}

export function recordAuthSucceeded(baseUrl: string, credential: string): void {
  const key = credKey(baseUrl, credential);
  deadCredentials.delete(key);
}

export function shouldSkipDeadCredential(
  baseUrl: string,
  credential: string,
  now = Date.now(),
): boolean {
  const entry = deadCredentials.get(credKey(baseUrl, credential));
  if (!entry) {
    return false;
  }
  return now < entry.nextRetryAt;
}

export function shouldTriggerRePairForDeadCredential(
  baseUrl: string,
  credential: string,
  now = Date.now(),
): boolean {
  const entry = deadCredentials.get(credKey(baseUrl, credential));
  if (!entry) {
    return false;
  }
  if (now >= entry.nextRetryAt && entry.rePairTriggeredForStep < entry.step) {
    entry.rePairTriggeredForStep = entry.step;
    return true;
  }
  if (entry.rePairTriggeredForStep < 0) {
    entry.rePairTriggeredForStep = entry.step;
    return true;
  }
  return false;
}

export function resetAuthBackoffForTests(): void {
  deadCredentials.clear();
  lastBrowserHomeHash = "";
}
