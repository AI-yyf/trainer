import { useEffect, useId, useRef, useState } from "react";

import {
  MERMAID_SHADOW_CSS,
  renderMermaidDiagram,
  resolveMermaidTheme,
  type MermaidThemeName,
} from "../../lib/mermaidDiagram";
import { TrainerSpinner } from "../common/WorkbenchStateBlocks";
import { ShikiCodeBlock } from "./parts/ShikiCodeBlock";

function MermaidDiagramView({ svg, className }: { svg: string; className?: string }) {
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

  return <div ref={hostRef} className={className ?? "mermaid-diagram"} data-mermaid-host="true" />;
}

interface MermaidBlockProps {
  chart: string;
  summaryLabel: string;
  errorLabel: string;
  loadingLabel: string;
}

/**
 * A Mermaid diagram in a coach reply. The chart is model output, so it is
 * rendered, scrubbed and shadow-isolated by `lib/mermaidDiagram.ts`; a chart
 * that cannot be rendered falls back to its source.
 */
export function MermaidBlock({ chart, summaryLabel, errorLabel, loadingLabel }: MermaidBlockProps) {
  const [svg, setSvg] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [theme, setTheme] = useState<MermaidThemeName>(() => resolveMermaidTheme());
  const elementId = useId().replace(/:/g, "-");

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
  }, [chart, elementId, errorLabel, theme]);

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
      <span className="message-mermaid__label eyebrow">{summaryLabel}</span>
      {svg ? (
        <MermaidDiagramView svg={svg} className="message-mermaid__canvas" />
      ) : (
        <div className="message-mermaid__canvas">
          <TrainerSpinner size="sm" label={loadingLabel} />
        </div>
      )}
    </div>
  );
}
