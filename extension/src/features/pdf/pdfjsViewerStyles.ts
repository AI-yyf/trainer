/** Shared CSS stylesheet embedded in the VS Code PDF.js webview reader. */
export const PDF_VIEWER_STYLES = `
    :root {
      color-scheme: light dark;
      --pdf-chrome-bg: color-mix(in srgb, var(--vscode-editorWidget-background, #1a1c21) 88%, var(--vscode-editor-background, #141518));
      --pdf-stage-bg: color-mix(in srgb, var(--vscode-sideBar-background, #141518) 58%, var(--vscode-editor-background, #141518));
      --pdf-group-bg: color-mix(in srgb, var(--vscode-input-background, #22252c) 76%, transparent);
      --pdf-hover: var(--vscode-list-hoverBackground, rgba(255, 255, 255, 0.08));
      --pdf-line: var(--vscode-panel-border, rgba(255, 255, 255, 0.12));
      --pdf-line-hair: color-mix(in srgb, var(--pdf-line) 54%, transparent);
      --pdf-fg: var(--vscode-editor-foreground, #eceef2);
      --pdf-muted: var(--vscode-descriptionForeground, #8b909c);
      --pdf-focus: var(--vscode-focusBorder, #6e9eff);
      --pdf-shadow: 0 10px 28px rgba(0, 0, 0, 0.34), 0 1px 4px rgba(0, 0, 0, 0.18);
      --pdf-page-ring: rgba(255, 255, 255, 0.08);
      --pdf-hit: rgba(245, 194, 66, 0.90);
    }
    body.vscode-light, body.vscode-high-contrast-light {
      --pdf-chrome-bg: color-mix(in srgb, var(--vscode-editorWidget-background, #f5f6f8) 92%, var(--vscode-editor-background, #fcfcfd));
      --pdf-stage-bg: color-mix(in srgb, var(--vscode-sideBar-background, #ebedf1) 64%, var(--vscode-editor-background, #fcfcfd));
      --pdf-group-bg: color-mix(in srgb, var(--vscode-editor-background, #fcfcfd) 86%, var(--vscode-sideBar-background, #f5f6f8));
      --pdf-hover: var(--vscode-list-hoverBackground, rgba(15, 23, 42, 0.06));
      --pdf-line: var(--vscode-panel-border, rgba(15, 23, 42, 0.12));
      --pdf-muted: var(--vscode-descriptionForeground, #636977);
      --pdf-focus: var(--vscode-focusBorder, #2e59c7);
      --pdf-shadow: 0 8px 24px rgba(15, 23, 42, 0.10), 0 1px 3px rgba(15, 23, 42, 0.06);
      --pdf-page-ring: rgba(15, 23, 42, 0.10);
    }
    body.vscode-high-contrast, body.vscode-high-contrast-light { --pdf-line-hair: var(--vscode-contrastBorder, var(--pdf-line)); --pdf-shadow: none; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif); background: var(--pdf-stage-bg); color: var(--pdf-fg); display: flex; flex-direction: column; height: 100vh; overflow: hidden; -webkit-font-smoothing: antialiased; }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 42px; padding: 6px 12px; border-bottom: 1px solid var(--pdf-line-hair); background: var(--pdf-chrome-bg); backdrop-filter: blur(10px); flex-shrink: 0; font-size: 12px; }
    .toolbar-group { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--pdf-line-hair); border-radius: 8px; background: var(--pdf-group-bg); }
    .toolbar-group.search-group { padding-inline-start: 6px; }
    .toolbar-group.search-group:focus-within { border-color: color-mix(in srgb, var(--pdf-focus) 64%, var(--pdf-line)); }
    .toolbar button { display: inline-flex; align-items: center; justify-content: center; min-width: 28px; min-height: 28px; border: 1px solid transparent; background: transparent; color: var(--pdf-fg); border-radius: 6px; padding: 0 7px; cursor: pointer; font: inherit; font-size: 12px; transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease; }
    .toolbar button:hover:not(:disabled) { background: var(--pdf-hover); }
    .toolbar button:focus-visible, .toolbar input:focus-visible { outline: 1.5px solid var(--pdf-focus); outline-offset: 1px; }
    .toolbar button:disabled { opacity: 0.38; cursor: default; }
    .toolbar button.primary { min-height: 28px; padding: 0 12px; border-radius: 9999px; background: var(--vscode-button-background, #2e59c7); color: var(--vscode-button-foreground, #ffffff); border-color: var(--vscode-button-border, transparent); font-weight: 500; }
    .toolbar button.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground, color-mix(in srgb, var(--vscode-button-background, #2e59c7) 88%, #ffffff)); }
    .toolbar input { background: transparent; color: var(--vscode-input-foreground, var(--pdf-fg)); border: 1px solid transparent; border-radius: 6px; padding: 3px 6px; min-height: 26px; font: inherit; font-size: 12px; }
    .toolbar input.page-input { width: 46px; text-align: center; font-variant-numeric: tabular-nums; appearance: textfield; }
    .toolbar input.page-input::-webkit-inner-spin-button, .toolbar input.page-input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
    .toolbar input.search-input { width: 156px; }
    .toolbar .page-total, .toolbar .zoom-label, .toolbar .search-count { color: var(--pdf-muted); font-variant-numeric: tabular-nums; user-select: none; }
    .toolbar .page-total { padding-inline: 2px 6px; }
    .toolbar .zoom-label { min-width: 44px; text-align: center; color: var(--pdf-fg); font-weight: 500; }
    .toolbar .search-count { min-width: 40px; padding-inline: 4px; text-align: center; font-size: 11px; }
    .toolbar .spacer { flex: 1; min-width: 8px; }
    .toolbar button[aria-pressed="true"] { background: var(--pdf-hover); border-color: color-mix(in srgb, var(--pdf-focus) 55%, var(--pdf-line)); }
    .viewport { position: relative; flex: 1; overflow: auto; display: flex; flex-direction: column; align-items: center; padding: 20px 20px 40px; }
    .viewport.is-capturing { cursor: crosshair; user-select: none; touch-action: none; }
    .viewport.is-capturing .text-layer { pointer-events: none; }
    .snap-selection { position: absolute; z-index: 50; border: 2px solid var(--pdf-focus); background: color-mix(in srgb, var(--pdf-focus) 16%, transparent); border-radius: 3px; pointer-events: none; }
    .pages-container { display: flex; flex-direction: column; align-items: center; gap: 18px; width: 100%; }
    .pages-container[hidden] { display: none; }
    .status-banner { max-width: 480px; width: 100%; padding: 12px 16px; border-radius: 11px; border: 1px solid var(--pdf-line-hair); background: var(--pdf-chrome-bg); color: var(--pdf-muted); font-size: 13px; line-height: 1.5; text-align: center; }
    .status-banner[hidden] { display: none; }
    .status-banner.is-error { border-color: var(--vscode-inputValidation-errorBorder, var(--pdf-line)); color: var(--vscode-errorForeground, var(--pdf-fg)); background: color-mix(in srgb, var(--vscode-errorForeground, #ec6562) 8%, var(--pdf-chrome-bg)); }
    .page-shell { position: relative; border-radius: 4px; border: 1px solid var(--pdf-page-ring); box-shadow: var(--pdf-shadow); background: #fff; overflow: hidden; flex-shrink: 0; }
    .page-shell[hidden] { display: none; }
    canvas { display: block; }
    .text-layer { position: absolute; inset: 0; overflow: hidden; opacity: 0.28; line-height: 1; user-select: text; }
    .text-layer span { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; }
    .text-layer span.search-hit { background: var(--pdf-hit); border-radius: 2px; }
    @media (prefers-reduced-motion: reduce) { .toolbar button { transition: none; } }
    @media (forced-colors: active) { .toolbar-group, .page-shell, .status-banner { border-color: CanvasText; box-shadow: none; } .toolbar button:focus-visible, .toolbar input:focus-visible { outline: 2px solid CanvasText; } }
    @media (forced-colors: active) { .snap-selection { background: transparent; border: 2px solid Highlight; box-shadow: none; } }
`;
