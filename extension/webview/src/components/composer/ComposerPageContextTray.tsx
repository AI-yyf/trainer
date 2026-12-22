import type { ComposerLanguage } from "../../lib/types";
import { classifyBrowserPageUrl } from "../../lib/sidePanelPagePolicy";

export interface ComposerContextChipItem {
  id: string;
  label: string;
  title?: string;
  kind?: "resource" | "file";
  removeLabel?: string;
  onRemove?: () => void;
}

export interface ComposerPageContextCapsule {
  selection?: string;
  pageTitle?: string;
  url?: string;
  includePage: boolean;
  onTogglePage: () => void;
  onDismissSelection: () => void;
  onCapturePdf?: () => void;
  onCaptureScreenshot?: () => void;
  screenshotDisabledReason?: string;
}

interface PageTrayCopy {
  page: string;
  selection: string;
  dismiss: string;
  pdfLabel: string;
  savePdf: string;
  screenshot: string;
  localPdfHint: string;
}

const PAGE_TRAY_COPY: Record<ComposerLanguage, PageTrayCopy> = {
  "zh-CN": {
    page: "结合当前页面",
    selection: "引用当前选区（{n} 字）",
    dismiss: "取消引用选区",
    pdfLabel: "PDF",
    savePdf: "保存到资料库",
    screenshot: "截图",
    localPdfHint: "本地 PDF 请在 VS Code 中导入后阅读",
  },
  "en-US": {
    page: "Use this page",
    selection: "Quote the selected passage ({n} chars)",
    dismiss: "Drop the selected passage",
    pdfLabel: "PDF",
    savePdf: "Save PDF to library",
    screenshot: "Screenshot",
    localPdfHint: "Import local PDFs in VS Code to read them with Trainer",
  },
  "es-ES": {
    page: "Usar esta página",
    selection: "Citar el pasaje seleccionado ({n} caracteres)",
    dismiss: "Quitar el pasaje seleccionado",
    pdfLabel: "PDF",
    savePdf: "Guardar PDF en la biblioteca",
    screenshot: "Captura",
    localPdfHint: "Importa PDF locales en VS Code para leerlos con Trainer",
  },
  "fr-FR": {
    page: "Utiliser cette page",
    selection: "Citer le passage sélectionné ({n} caractères)",
    dismiss: "Retirer le passage sélectionné",
    pdfLabel: "PDF",
    savePdf: "Enregistrer le PDF",
    screenshot: "Capture",
    localPdfHint: "Importez les PDF locaux dans VS Code pour les lire avec Trainer",
  },
  "de-DE": {
    page: "Diese Seite verwenden",
    selection: "Auswahl zitieren ({n} Zeichen)",
    dismiss: "Auswahl entfernen",
    pdfLabel: "PDF",
    savePdf: "PDF in Bibliothek speichern",
    screenshot: "Screenshot",
    localPdfHint: "Lokale PDFs bitte in VS Code importieren",
  },
  "ja-JP": {
    page: "このページを参照",
    selection: "選択した文章を引用（{n} 文字）",
    dismiss: "選択した文章を外す",
    pdfLabel: "PDF",
    savePdf: "ライブラリに保存",
    screenshot: "スクショ",
    localPdfHint: "ローカル PDF は VS Code からインポートしてください",
  },
  "ko-KR": {
    page: "이 페이지 사용",
    selection: "선택한 문단 인용 ({n}자)",
    dismiss: "선택한 문단 제거",
    pdfLabel: "PDF",
    savePdf: "라이브러리에 PDF 저장",
    screenshot: "캡처",
    localPdfHint: "로컬 PDF는 VS Code에서 가져와 읽어 보세요",
  },
  "pt-BR": {
    page: "Usar esta página",
    selection: "Citar o trecho selecionado ({n} caracteres)",
    dismiss: "Remover o trecho selecionado",
    pdfLabel: "PDF",
    savePdf: "Salvar PDF na biblioteca",
    screenshot: "Captura",
    localPdfHint: "Importe PDFs locais no VS Code para lê-los com o Trainer",
  },
};

export function hasDisplayablePageContext(capsule?: ComposerPageContextCapsule): boolean {
  if (!capsule) return false;
  if (capsule.selection) return true;
  const rawUrl = capsule.url?.trim() || "";
  if (rawUrl) {
    return classifyBrowserPageUrl(rawUrl).kind !== "restricted";
  }
  return Boolean(capsule.pageTitle?.trim());
}

export function ComposerPageContextChip({
  language,
  capsule,
}: {
  language: ComposerLanguage;
  capsule?: ComposerPageContextCapsule;
}) {
  if (!capsule) return null;
  const copy = PAGE_TRAY_COPY[language] ?? PAGE_TRAY_COPY["en-US"];
  const rawUrl = capsule.url?.trim() || "";
  const pageClass = rawUrl ? classifyBrowserPageUrl(rawUrl) : undefined;
  const rawTitle = capsule.pageTitle?.trim() || "";
  const shortPageTitle = rawTitle.length > 26 ? `${rawTitle.slice(0, 25)}…` : rawTitle;

  if (pageClass?.kind === "restricted") {
    return null;
  }
  if (pageClass?.kind === "http-pdf") {
    return (
      <>
        <button
          type="button"
          className={`composer__page-context-chip composer__page-context-toggle ${
            capsule.includePage ? "composer__page-context-chip--on" : ""
          }`.trim()}
          data-testid="composer-pdf-page-chip"
          title={rawTitle || rawUrl}
          aria-pressed={capsule.includePage}
          onClick={capsule.onTogglePage}
        >
          <span>{copy.pdfLabel}</span>
          {shortPageTitle ? <span className="composer__page-context-title"> · {shortPageTitle}</span> : null}
        </button>
        {capsule.onCapturePdf ? (
          <button
            type="button"
            className="composer__page-context-action"
            data-testid="composer-capture-pdf-btn"
            onClick={capsule.onCapturePdf}
          >
            {copy.savePdf}
          </button>
        ) : null}
      </>
    );
  }
  if (pageClass?.kind === "local-pdf") {
    return (
      <button
        type="button"
        className={`composer__page-context-chip composer__page-context-toggle ${
          capsule.includePage ? "composer__page-context-chip--on" : ""
        }`.trim()}
        data-testid="composer-local-pdf-note"
        title={rawTitle || rawUrl}
        aria-pressed={capsule.includePage}
        onClick={capsule.onTogglePage}
      >
        <span>{copy.pdfLabel}</span>
        {shortPageTitle ? <span className="composer__page-context-title"> · {shortPageTitle}</span> : null}
      </button>
    );
  }
  if (!rawTitle && !capsule.selection) {
    return null;
  }
  return (
    <button
      type="button"
      className={`composer__page-context-chip composer__page-context-toggle ${
        capsule.includePage ? "composer__page-context-chip--on" : ""
      }`.trim()}
      title={rawTitle || undefined}
      aria-pressed={capsule.includePage}
      onClick={capsule.onTogglePage}
    >
      <span>{copy.page}</span>
      {shortPageTitle ? <span className="composer__page-context-title"> · {shortPageTitle}</span> : null}
    </button>
  );
}

export function ComposerPageContextTray({
  language,
  pageContextCapsule,
  contextChips,
}: {
  language: ComposerLanguage;
  pageContextCapsule?: ComposerPageContextCapsule;
  contextChips?: ComposerContextChipItem[];
}) {
  const copy = PAGE_TRAY_COPY[language] ?? PAGE_TRAY_COPY["en-US"];
  const rawUrl = pageContextCapsule?.url?.trim() || "";
  const pageClass = rawUrl ? classifyBrowserPageUrl(rawUrl) : undefined;
  const rawTitle = pageContextCapsule?.pageTitle?.trim() || "";
  const shortPageTitle = rawTitle.length > 26 ? `${rawTitle.slice(0, 25)}…` : rawTitle;

  const hasSelection = Boolean(pageContextCapsule?.selection);
  const showReadableToggle = Boolean(
    pageContextCapsule &&
      (pageClass ? pageClass.kind === "webpage" : Boolean(rawTitle || hasSelection)),
  );
  const showHttpPdfAffordance = Boolean(pageContextCapsule && pageClass?.kind === "http-pdf");
  const showLocalPdfHint = Boolean(pageContextCapsule && pageClass?.kind === "local-pdf");
  const hasPageUi = hasSelection || showReadableToggle || showHttpPdfAffordance || showLocalPdfHint;
  const hasContextChips = Boolean(contextChips && contextChips.length > 0);

  if (!hasPageUi && !hasContextChips) {
    return null;
  }

  return (
    <div
      className="composer__page-context composer__context-tray"
      data-testid={hasPageUi ? "composer-page-context" : "composer-context-tray"}
    >
      {hasSelection && pageContextCapsule?.selection ? (
        <>
          <span className="composer__page-context-chip composer__page-context-chip--on">
            {copy.selection.replace("{n}", String(pageContextCapsule.selection.length))}
          </span>
          <button
            type="button"
            className="composer__page-context-dismiss"
            aria-label={copy.dismiss}
            title={copy.dismiss}
            onClick={pageContextCapsule.onDismissSelection}
          >
            ×
          </button>
        </>
      ) : null}

      {showReadableToggle && pageContextCapsule ? (
        <button
          type="button"
          className={`composer__page-context-chip composer__page-context-toggle ${
            pageContextCapsule.includePage ? "composer__page-context-chip--on" : ""
          }`.trim()}
          title={rawTitle || undefined}
          aria-pressed={pageContextCapsule.includePage}
          onClick={pageContextCapsule.onTogglePage}
        >
          <span>{copy.page}</span>
          {shortPageTitle ? <span className="composer__page-context-title"> · {shortPageTitle}</span> : null}
        </button>
      ) : null}

      {showHttpPdfAffordance && pageContextCapsule ? (
        <>
          <button
            type="button"
            className={`composer__page-context-chip composer__page-context-toggle ${
              pageContextCapsule.includePage ? "composer__page-context-chip--on" : ""
            }`.trim()}
            data-testid="composer-pdf-page-chip"
            title={rawTitle || rawUrl}
            aria-pressed={pageContextCapsule.includePage}
            onClick={pageContextCapsule.onTogglePage}
          >
            <span>{copy.pdfLabel}</span>
            {shortPageTitle ? <span className="composer__page-context-title"> · {shortPageTitle}</span> : null}
          </button>
          {pageContextCapsule.onCapturePdf ? (
            <button
              type="button"
              className="composer__page-context-action"
              data-testid="composer-capture-pdf-btn"
              onClick={pageContextCapsule.onCapturePdf}
            >
              {copy.savePdf}
            </button>
          ) : null}
        </>
      ) : null}

      {showLocalPdfHint && pageContextCapsule ? (
        <button
          type="button"
          className={`composer__page-context-chip composer__page-context-toggle ${
            pageContextCapsule.includePage ? "composer__page-context-chip--on" : ""
          }`.trim()}
          data-testid="composer-local-pdf-note"
          title={rawTitle || rawUrl}
          aria-pressed={pageContextCapsule.includePage}
          onClick={pageContextCapsule.onTogglePage}
        >
          <span>{copy.pdfLabel}</span>
          {shortPageTitle ? <span className="composer__page-context-title"> · {shortPageTitle}</span> : null}
        </button>
      ) : null}

      {(showReadableToggle || showHttpPdfAffordance || showLocalPdfHint) && pageContextCapsule?.onCaptureScreenshot ? (
        <button
          type="button"
          className="composer__page-context-action"
          data-testid="composer-capture-screenshot-btn"
          disabled={Boolean(pageContextCapsule.screenshotDisabledReason)}
          title={pageContextCapsule.screenshotDisabledReason || copy.screenshot}
          onClick={pageContextCapsule.onCaptureScreenshot}
        >
          {copy.screenshot}
        </button>
      ) : null}

      {contextChips?.map((chip) => (
        <span
          key={chip.id}
          className={`composer__page-context-chip composer__page-context-chip--on composer__context-pill${
            chip.kind ? ` composer__context-pill--${chip.kind}` : ""
          }`}
          title={chip.title ?? chip.label}
          data-context-chip-kind={chip.kind}
        >
          <span className="composer__context-pill-label">{chip.label}</span>
          {chip.onRemove ? (
            <button
              type="button"
              className="composer__page-context-dismiss composer__context-pill-remove"
              aria-label={chip.removeLabel ?? chip.label}
              title={chip.removeLabel ?? chip.label}
              onClick={chip.onRemove}
            >
              ×
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}
