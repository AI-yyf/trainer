import {
  mapCanonicalSidecarSnapshotToBootstrapData,
  type BrowserTabLiveSummary,
  type MapSidecarSnapshotOptions,
  type RedactedWorkspaceProviderSummary,
} from "../../../../shared/src/snapshotMapper";

import { createNeutralBootstrapData } from "./neutralBootstrap";
import type { BootstrapData } from "./types";

export type {
  BrowserTabLiveSummary,
  MapSidecarSnapshotOptions,
  RedactedWorkspaceProviderSummary,
};

/**
 * Maps a real Sidecar `/browser/chat/bootstrap` (or SSE inline `snapshot`)
 * response into the canonical `BootstrapData` consumed by `extension/webview`.
 */
export function mapSidecarSnapshotToBootstrapData(
  snapshot: unknown,
  options: MapSidecarSnapshotOptions,
): BootstrapData {
  const baseline = createNeutralBootstrapData(options.paired ? "connected" : "offline");
  return mapCanonicalSidecarSnapshotToBootstrapData(snapshot, baseline, options);
}
