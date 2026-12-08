import { useId, useMemo, useState } from "react";
import { endpointLatencyTier } from "../../../../../shared/src/providerStatus";
import type { ComposerLanguage } from "../../../../../shared/src/types";
import { speedTestCopy } from "../../lib/i18n/segments/speedTestCopy";
import type { ProviderEndpointSpeedTestResult } from "../../lib/types";

interface ProviderEndpointSpeedTestProps {
  language: ComposerLanguage;
  baseUrl: string;
  results: ProviderEndpointSpeedTestResult[];
  pending: boolean;
  onRun: (urls: string[]) => void;
  onAdopt: (url: string) => void;
}

const MAX_ENDPOINTS = 8;

function tierColor(tier: "fast" | "ok" | "slow" | "failed"): string {
  switch (tier) {
    case "fast":
      return "var(--success)";
    case "ok":
      return "var(--warning, var(--trainer-fallback-warning))";
    default:
      return "var(--danger, var(--trainer-fallback-danger))";
  }
}

export function ProviderEndpointSpeedTest({
  language,
  baseUrl,
  results,
  pending,
  onRun,
  onAdopt,
}: ProviderEndpointSpeedTestProps) {
  const [open, setOpen] = useState(false);
  const [extraUrlDraft, setExtraUrlDraft] = useState("");
  const [extraUrls, setExtraUrls] = useState<string[]>([]);
  const panelId = useId();

  const endpoints = useMemo(() => {
    const list: string[] = [];
    for (const candidate of [baseUrl, ...extraUrls]) {
      const normalized = candidate.trim().replace(/\/+$/, "");
      if (normalized && !list.includes(normalized)) {
        list.push(normalized);
      }
    }
    return list;
  }, [baseUrl, extraUrls]);

  const fastest = useMemo(() => {
    const reachable = results.filter((item) => item.latencyMs !== null);
    if (reachable.length === 0) {
      return null;
    }
    return reachable.reduce((best, item) =>
      (item.latencyMs ?? Infinity) < (best.latencyMs ?? Infinity) ? item : best,
    );
  }, [results]);

  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "");

  const addExtra = () => {
    const normalized = extraUrlDraft.trim().replace(/\/+$/, "");
    if (
      !normalized ||
      extraUrls.includes(normalized) ||
      normalized === normalizedBaseUrl ||
      endpoints.length >= MAX_ENDPOINTS
    ) {
      setExtraUrlDraft("");
      return;
    }
    setExtraUrls((current) => [...current, normalized]);
    setExtraUrlDraft("");
  };

  // The trigger stays mounted in both states and keeps the same place in the
  // tree: a button that is unmounted when the panel opens takes the focus
  // with it, and the focus falls back to the document body (WCAG 2.4.3).
  return (
    <div className={open ? "settings-field settings-endpoint-speed" : "settings-endpoint-speed"}>
      <span>
        <button
          type="button"
          className="toolbar-button"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((current) => !current)}
        >
          {open ? speedTestCopy(language, "collapse") : speedTestCopy(language, "label")}
        </button>
        {open ? speedTestCopy(language, "label") : null}
      </span>
      {open ? (
        <div id={panelId} className="settings-endpoint-speed__body">
          <p className="settings-sheet__note settings-sheet__note--compact">{speedTestCopy(language, "detail")}</p>
          <div className="settings-endpoint-speed__rows">
            {results.map((item) => {
              const tier = endpointLatencyTier(item.latencyMs);
              const selected = item.url.trim().replace(/\/+$/, "") === normalizedBaseUrl;
              return (
                <button
                  key={item.url}
                  type="button"
                  className="settings-endpoint-speed__row"
                  title={item.error ?? `${item.latencyMs ?? "?"}ms · HTTP ${item.status ?? "-"}`}
                  onClick={() => onAdopt(item.url)}
                >
                  <span aria-hidden className="settings-endpoint-speed__dot" style={{ color: tierColor(tier) }}>
                    ●
                  </span>
                  <span className="settings-endpoint-speed__url">{item.url}</span>
                  <span className="settings-endpoint-speed__latency">
                    {item.latencyMs !== null ? `${item.latencyMs}ms` : (item.error ?? speedTestCopy(language, "unreachable"))}
                  </span>
                  {selected ? <span className="settings-endpoint-speed__tag">{speedTestCopy(language, "selected")}</span> : null}
                </button>
              );
            })}
          </div>
          <div className="settings-endpoint-speed__actions">
            <input
              type="text"
              value={extraUrlDraft}
              // A placeholder is not a name: it disappears the moment the field
              // has content, so a screen reader would announce an empty field.
              aria-label={speedTestCopy(language, "addPlaceholder")}
              placeholder={speedTestCopy(language, "addPlaceholder")}
              onChange={(event) => setExtraUrlDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addExtra();
                }
              }}
            />
            <button
              type="button"
              className="toolbar-button"
              aria-label={speedTestCopy(language, "add")}
              onClick={addExtra}
            >
              +
            </button>
          </div>
          <div className="settings-endpoint-speed__actions">
            <button
              type="button"
              className="toolbar-button"
              disabled={pending || endpoints.length === 0}
              onClick={() => onRun(endpoints)}
            >
              {pending ? speedTestCopy(language, "running") : speedTestCopy(language, "run")}
            </button>
            {fastest && fastest.url.trim().replace(/\/+$/, "") !== normalizedBaseUrl ? (
              <button type="button" className="toolbar-button" onClick={() => onAdopt(fastest.url)}>
                {speedTestCopy(language, "adoptFastest")} ({fastest.latencyMs}ms)
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
