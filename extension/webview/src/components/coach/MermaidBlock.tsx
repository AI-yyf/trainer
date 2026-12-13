import { useEffect, useId, useRef, useState } from "react";

import {
  MERMAID_SHADOW_CSS,
  renderMermaidDiagram,
  resolveMermaidTheme,
  type MermaidThemeName,
} from "../../lib/mermaidDiagram";
import { TrainerSpinner } from "../common/WorkbenchStateBlocks";
import { ShikiCodeBlock } from "./parts/ShikiCodeBlock";

export function MermaidDiagramView({
  svg,
  className,
  labelledBy,
  describedBy,
}: {
  svg: string;
  className?: string;
  /** The visible label that names the diagram. */
  labelledBy?: string;
  /** The chart source: the only text that says what the picture shows. */
  describedBy?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<ShadowRoot | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = rootRef.current ?? host.attachShadow({ mode: "closed" });
    rootRef.current = root;
    const sheet = document.createElement("style");
    sheet.textContent = MERMAID_SHADOW_CSS;
    const holder = document.createElement("div");
    holder.innerHTML = svg;
    root.replaceChildren(sheet, holder);
    host.dataset.rendered = "true";
  }, [svg]);

  // A diagram is a picture: without this the shadow tree is a wall of SVG
  // nodes to a screen reader, and the one thing that says what the picture
  // shows — its source — is nowhere in the accessibility tree.
  return (
    <div
      ref={hostRef}
      className={className ?? "mermaid-diagram"}
      data-mermaid-host="true"
      role="img"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
    />
  );
}

interface MermaidBlockProps {
  chart: string;
  summaryLabel: string;
  errorLabel: string;
  loadingLabel: string;
  /** True while the Mermaid fence is still open and streaming token-by-token. */
  streaming?: boolean;
}

/**
 * A Mermaid diagram in a coach reply. The chart is model output, so it is
 * rendered, scrubbed and shadow-isolated by `lib/mermaidDiagram.ts`; a chart
 * that cannot be rendered falls back to its source.
 */
export function MermaidBlock({
  chart,
  summaryLabel,
  errorLabel,
  loadingLabel,
  streaming = false,
}: MermaidBlockProps) {
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [theme, setTheme] = useState<MermaidThemeName>(() => resolveMermaidTheme());
  const elementId = useId().replace(/:/g, "-");
  const labelId = useId();
  const sourceId = useId();

  useEffect(() => {
    const observer = new MutationObserver(() => {
      setTheme(resolveMermaidTheme());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "data-vscode-theme-kind"],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (streaming) {
      setError("");
      return undefined;
    }
    let cancelled = false;

    void renderMermaidDiagram(chart, { elementId, theme }).then(
      (markup) => {
        if (!cancelled) {
          setSvg(markup);
          setError("");
        }
      },
      () => {
        if (!cancelled) {
          setSvg("");
          setError(errorLabel);
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [chart, elementId, errorLabel, streaming, theme]);

  if (streaming) {
    return (
      <div className="message-mermaid message-mermaid--streaming" data-mermaid-streaming="true">
        <span className="message-mermaid__label eyebrow" id={labelId}>
          {summaryLabel}
        </span>
        <div className="message-mermaid__canvas">
          <TrainerSpinner size="sm" label={loadingLabel} />
        </div>
        <ShikiCodeBlock code={chart} languageId="mermaid" streaming />
      </div>
    );
  }

  if (error) {
    return (
      <div className="message-mermaid message-mermaid--error">
        <p>{error}</p>
        <ShikiCodeBlock code={chart} languageId="mermaid" />
      </div>
    );
  }

  return (
    <div className="message-mermaid">
      <span className="message-mermaid__label eyebrow" id={labelId}>
        {summaryLabel}
      </span>
      <span className="sr-only" id={sourceId}>
        {chart}
      </span>
      {svg ? (
        <MermaidDiagramView
          svg={svg}
          className="message-mermaid__canvas"
          labelledBy={labelId}
          describedBy={sourceId}
        />
      ) : (
        <div className="message-mermaid__canvas">
          <TrainerSpinner size="sm" label={loadingLabel} />
        </div>
      )}
    </div>
  );
}
