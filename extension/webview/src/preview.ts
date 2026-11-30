import {
  installBrowserPreviewEnvironment,
  installBrowserPreviewHarness,
} from "./lib/browserPreviewHarness";

document.documentElement.dataset.trainerPreview = "sidebar";

const previewSearch = new URLSearchParams(window.location.search);

// `?sidepanel=1` / `?sidepanel=offline` preview the browser side panel: the
// same webview, on the surface the Chrome transport would report.
if (previewSearch.has("sidepanel")) {
  window.__TRAINER_SURFACE__ = "browser-sidepanel";
}

if (previewSearch.get("live") === "1") {
  installBrowserPreviewEnvironment();
} else {
  installBrowserPreviewHarness();
}

void import("./main");
