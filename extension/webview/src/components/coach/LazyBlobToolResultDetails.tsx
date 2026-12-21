import { useEffect, useState } from "react";
import type { LazyBlobPointer } from "../../../../../shared/src/lazyBlob";
import { THINKING_BLOCK_COPY } from "../../lib/i18n/segments/coachMessageBubbleCopy";
import { ensureLazyBlobClientInstalled, fetchLazyBlobContent } from "../../lib/lazyBlobClient";
import type { ComposerLanguage } from "../../lib/types";

export function LazyBlobToolResultDetails({
  blob,
  language = "en-US",
}: {
  blob: LazyBlobPointer;
  language?: ComposerLanguage;
}) {
  const copy = THINKING_BLOCK_COPY[language] ?? THINKING_BLOCK_COPY["en-US"];
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    setContent(null);
    setFailed(false);
    setLoading(false);
  }, [blob.blob_id]);

  useEffect(() => {
    if (!open || content !== null) {
      return undefined;
    }
    let cancelled = false;
    ensureLazyBlobClientInstalled();
    setLoading(true);
    setFailed(false);
    void fetchLazyBlobContent(blob.blob_id)
      .then((loaded) => {
        if (!cancelled) {
          setContent(loaded);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, blob.blob_id, content, retryTick]);

  return (
    <details
      className="message-part__lazy-details"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{copy.expand}</summary>
      <pre className="message-part__lazy-pre">{(content ?? blob.preview).trim()}</pre>
      {loading ? <p role="status">{copy.loadingDetails}</p> : null}
      {failed ? (
        <p role="alert">
          {copy.loadDetailsFailed}{" "}
          <button type="button" onClick={() => setRetryTick((n) => n + 1)}>
            {copy.retryLoadDetails}
          </button>
        </p>
      ) : null}
    </details>
  );
}
