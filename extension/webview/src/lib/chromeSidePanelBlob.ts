import type { HostMessage } from "./types";

export async function handleSidePanelFetchBlob<TAuth>(
  payload: { requestId?: string; blobId?: string } | undefined,
  requirePairedAuth: () => Promise<TAuth | null>,
  fetchSidecarJson: <T>(auth: TAuth, path: string, req?: { cache?: RequestCache }) => Promise<T | undefined>,
  emitHostMessage: (message: HostMessage) => void,
): Promise<void> {
  const requestId = String(payload?.requestId ?? "");
  const blobId = String(payload?.blobId ?? "").trim().toLowerCase();
  try {
    const auth = await requirePairedAuth();
    if (!auth) {
      emitHostMessage({
        type: "session/blob",
        payload: { requestId, blobId, ok: false, error: "Sidecar is not connected." },
      });
      return;
    }
    const res = await fetchSidecarJson<{ content?: unknown }>(
      auth,
      `/browser/chat/session/blobs/${encodeURIComponent(blobId)}`,
      { cache: "no-store" },
    );
    const content = typeof res?.content === "string" ? res.content : undefined;
    emitHostMessage({
      type: "session/blob",
      payload: {
        requestId,
        blobId,
        ok: content !== undefined,
        ...(content !== undefined ? { content } : { error: "Blob not found." }),
      },
    });
  } catch (error) {
    emitHostMessage({
      type: "session/blob",
      payload: {
        requestId,
        blobId,
        ok: false,
        error: error instanceof Error ? error.message : "Failed to load blob.",
      },
    });
  }
}
