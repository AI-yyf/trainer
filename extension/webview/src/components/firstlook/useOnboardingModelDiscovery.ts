import { useCallback, useEffect, useRef, useState } from "react";
import { providerBaseUrlIsLocalService } from "../../../../../shared/src/providerStatus";

export type OnboardingModelDiscoveryState = "idle" | "loading" | "auto" | "listed" | "failed";

interface UseOnboardingModelDiscoveryOptions {
  active: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  hasStoredApiKey: boolean;
  onListModels?: (baseUrl: string, apiKey: string) => Promise<string[]>;
  onAutoSelectModel: (model: string) => void;
}

/**
 * Debounced `/models` discovery for onboarding: avoids keystroke storms, resets
 * cleanly when credentials are cleared, distinguishes auto-filled vs preset-kept
 * models, and supports explicit 1-click retry on transient errors.
 */
export function useOnboardingModelDiscovery({
  active,
  baseUrl,
  apiKey,
  model,
  hasStoredApiKey,
  onListModels,
  onAutoSelectModel,
}: UseOnboardingModelDiscoveryOptions) {
  const fetchSeqRef = useRef(0);
  const fetchedKeyRef = useRef("");
  const currentModelRef = useRef(model);
  currentModelRef.current = model;
  const onAutoSelectRef = useRef(onAutoSelectModel);
  onAutoSelectRef.current = onAutoSelectModel;

  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [state, setState] = useState<OnboardingModelDiscoveryState>("idle");
  const [retryToken, setRetryToken] = useState(0);

  const trimmedBase = baseUrl.trim();
  const trimmedKey = apiKey.trim();
  const canQuery = Boolean(
    active &&
      onListModels &&
      trimmedBase &&
      (trimmedKey || hasStoredApiKey || providerBaseUrlIsLocalService(trimmedBase)),
  );
  const fetchKey = `${trimmedBase}\u0000${trimmedKey}\u0000${retryToken}`;

  useEffect(() => {
    if (!canQuery || !onListModels) {
      fetchSeqRef.current += 1;
      if (!trimmedBase || !(trimmedKey || hasStoredApiKey || providerBaseUrlIsLocalService(trimmedBase))) {
        fetchedKeyRef.current = "";
        setModelOptions([]);
        setState("idle");
      }
      return;
    }
    if (fetchedKeyRef.current === fetchKey) {
      return;
    }
    const seq = ++fetchSeqRef.current;
    const timer = window.setTimeout(() => {
      setState("loading");
      onListModels(trimmedBase, trimmedKey)
        .then((models) => {
          if (fetchSeqRef.current !== seq) {
            return;
          }
          setModelOptions(models);
          if (models.length === 0) {
            setState("failed");
            return;
          }
          fetchedKeyRef.current = fetchKey;
          if (!currentModelRef.current.trim()) {
            onAutoSelectRef.current(models[0]);
            setState("auto");
          } else {
            setState("listed");
          }
        })
        .catch(() => {
          if (fetchSeqRef.current !== seq) {
            return;
          }
          setState("failed");
        });
    }, 500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [canQuery, fetchKey, hasStoredApiKey, onListModels, trimmedBase, trimmedKey]);

  const retry = useCallback(() => {
    fetchedKeyRef.current = "";
    setRetryToken((value) => value + 1);
  }, []);

  return { modelOptions, state, retry };
}
