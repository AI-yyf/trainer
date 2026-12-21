/** Shared lazy blob pointer types, in-memory LRU cache, and inflight deduplication. */

export interface LazyBlobPointer {
  blob_id: string;
  byte_size: number;
  preview: string;
  lazy: true;
}

export type LazyBlobFetcher = (blobId: string) => Promise<string>;

const MAX_CACHE_ENTRIES = 64;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

const resolvedCache = new Map<string, string>();
const inflightRequests = new Map<string, Promise<string>>();
let registeredFetcher: LazyBlobFetcher | null = null;

export function isLazyBlobPointer(value: unknown): value is LazyBlobPointer {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record.lazy === true &&
    typeof record.blob_id === "string" &&
    SHA256_HEX_RE.test(record.blob_id.trim()) &&
    typeof record.preview === "string"
  );
}

export function resolveLazyBlobPreview(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (isLazyBlobPointer(value)) {
    return value.preview;
  }
  return "";
}

export function registerLazyBlobFetcher(fetcher: LazyBlobFetcher | null): void {
  registeredFetcher = fetcher;
}

export function getCachedLazyBlob(blobId: string): string | undefined {
  const key = blobId.trim().toLowerCase();
  const cached = resolvedCache.get(key);
  if (cached === undefined) {
    return undefined;
  }
  // Refresh insertion order for simple LRU eviction.
  resolvedCache.delete(key);
  resolvedCache.set(key, cached);
  return cached;
}

function storeCachedLazyBlob(blobId: string, content: string): void {
  resolvedCache.delete(blobId);
  resolvedCache.set(blobId, content);
  while (resolvedCache.size > MAX_CACHE_ENTRIES) {
    const oldest = resolvedCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    resolvedCache.delete(oldest);
  }
}

export async function fetchLazyBlobContent(blobId: string): Promise<string> {
  const key = blobId.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(key)) {
    throw new Error("Invalid blob identifier.");
  }
  const cached = getCachedLazyBlob(key);
  if (cached !== undefined) {
    return cached;
  }
  const existing = inflightRequests.get(key);
  if (existing) {
    return existing;
  }
  if (!registeredFetcher) {
    throw new Error("Lazy blob fetcher is not configured.");
  }
  const fetcher = registeredFetcher;
  const pending = fetcher(key)
    .then((content) => {
      storeCachedLazyBlob(key, content);
      inflightRequests.delete(key);
      return content;
    })
    .catch((error) => {
      // Never cache failures so user retries always trigger a fresh request.
      inflightRequests.delete(key);
      throw error;
    });
  inflightRequests.set(key, pending);
  return pending;
}

export function resetLazyBlobCacheForTests(): void {
  resolvedCache.clear();
  inflightRequests.clear();
  registeredFetcher = null;
}
