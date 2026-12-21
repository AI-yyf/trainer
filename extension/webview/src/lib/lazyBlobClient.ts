import {
  fetchLazyBlobContent,
  registerLazyBlobFetcher,
} from "../../../../shared/src/lazyBlob";
import { resolveWorkbenchHostTransport } from "./hostTransport";

const FETCH_TIMEOUT_MS = 15_000;
let installed = false;
let seq = 0;

function requestBlobFromHost(blobId: string): Promise<string> {
  const transport = resolveWorkbenchHostTransport();
  const requestId = `blob-${Date.now()}-${++seq}`;
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      unsubscribe();
      fn();
    };
    const unsubscribe = transport.subscribe((rawMessage) => {
      if (!rawMessage || typeof rawMessage !== "object") {
        return;
      }
      const msg = rawMessage as {
        type?: unknown;
        payload?: {
          requestId?: unknown;
          blobId?: unknown;
          ok?: unknown;
          content?: unknown;
          error?: unknown;
        };
      };
      if (msg.type !== "session/blob" || msg.payload?.requestId !== requestId) {
        return;
      }
      if (msg.payload.ok === true && typeof msg.payload.content === "string") {
        const content = msg.payload.content;
        finish(() => resolve(content));
      } else {
        const errMsg =
          typeof msg.payload.error === "string" && msg.payload.error.trim()
            ? msg.payload.error
            : "Failed to load blob.";
        finish(() => reject(new Error(errMsg)));
      }
    });
    const timer = window.setTimeout(() => {
      finish(() => reject(new Error("Blob request timed out.")));
    }, FETCH_TIMEOUT_MS);
    transport.postMessage({
      type: "session/fetchBlob",
      payload: { requestId, blobId },
    });
  });
}

export function ensureLazyBlobClientInstalled(): void {
  if (installed || typeof window === "undefined") {
    return;
  }
  installed = true;
  registerLazyBlobFetcher(requestBlobFromHost);
}

export { fetchLazyBlobContent };
