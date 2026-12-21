import type { ComposerLanguage, ResourceRecord } from "../../lib/types";

interface QuickListCopy {
  heading: string;
  browseAll: string;
  indexed: string;
  pending: string;
  moreCount: string;
}

const COPY: Record<ComposerLanguage, QuickListCopy> = {
  "zh-CN": {
    heading: "最近就绪的资料",
    browseAll: "查看全部目录",
    indexed: "已索引",
    pending: "待索引",
    moreCount: "另有 {n} 份资料",
  },
  "en-US": {
    heading: "Ready in your library",
    browseAll: "Browse all folders",
    indexed: "Indexed",
    pending: "Pending",
    moreCount: "{n} more sources",
  },
  "es-ES": {
    heading: "Listos en tu biblioteca",
    browseAll: "Ver todas las carpetas",
    indexed: "Indexado",
    pending: "Pendiente",
    moreCount: "{n} fuentes más",
  },
  "fr-FR": {
    heading: "Prêts dans votre bibliothèque",
    browseAll: "Voir tous les dossiers",
    indexed: "Indexé",
    pending: "En attente",
    moreCount: "{n} autres sources",
  },
  "de-DE": {
    heading: "Bereit in deiner Bibliothek",
    browseAll: "Alle Ordner anzeigen",
    indexed: "Indiziert",
    pending: "Ausstehend",
    moreCount: "{n} weitere Quellen",
  },
  "ja-JP": {
    heading: "準備完了の資料",
    browseAll: "すべてのフォルダを見る",
    indexed: "索引済み",
    pending: "処理待ち",
    moreCount: "ほか {n} 件の資料",
  },
  "ko-KR": {
    heading: "준비된 자료",
    browseAll: "전체 폴더 보기",
    indexed: "색인됨",
    pending: "대기 중",
    moreCount: "자료 {n}건 더 있음",
  },
  "pt-BR": {
    heading: "Prontos na biblioteca",
    browseAll: "Ver todas as pastas",
    indexed: "Indexado",
    pending: "Pendente",
    moreCount: "mais {n} fontes",
  },
};

function shortKindLabel(kind?: string): string {
  const normalized = (kind ?? "").trim().toLowerCase();
  if (normalized === "pdf") return "PDF";
  if (normalized === "markdown" || normalized === "md") return "MD";
  if (normalized === "code" || normalized === "repo") return "CODE";
  if (normalized === "web" || normalized === "webpage" || normalized === "url") return "WEB";
  return normalized ? normalized.slice(0, 4).toUpperCase() : "DOC";
}

function triggerShelfToggle(): void {
  if (typeof document === "undefined") return;
  const toggle = document.querySelector<HTMLButtonElement>("[data-resources-shelf-toggle]");
  if (toggle && toggle.getAttribute("aria-expanded") !== "true") {
    toggle.click();
  }
}

export function ResourcesStageQuickList({
  language,
  resources,
  onSelectResource,
}: {
  language: ComposerLanguage;
  resources: ResourceRecord[];
  onSelectResource: (resourceId: string) => void;
}) {
  if (resources.length === 0) return null;
  const copy = COPY[language] ?? COPY["en-US"];
  const visible = resources.slice(0, 6);
  const remaining = resources.length - visible.length;
  return (
    <section
      className="resources-quick-list"
      data-resources-quick-list="true"
      aria-label={copy.heading}
    >
      <header className="resources-quick-list__header">
        <span className="resources-quick-list__heading">{copy.heading}</span>
        <button
          type="button"
          className="resources-quick-list__browse"
          data-resources-quick-list-browse="true"
          onClick={triggerShelfToggle}
        >
          {copy.browseAll}
        </button>
      </header>
      <ul className="resources-quick-list__items">
        {visible.map((resource) => {
          const isIndexed = resource.indexState === "indexed" || resource.status === "ready";
          return (
            <li key={resource.id} className="resources-quick-list__row">
              <button
                type="button"
                className="resources-quick-list__item"
                data-resources-quick-item={resource.id}
                onClick={() => onSelectResource(resource.id)}
              >
                <span className="resources-quick-list__kind" aria-hidden="true">
                  {shortKindLabel(resource.kind)}
                </span>
                <span className="resources-quick-list__title">{resource.title}</span>
                <span className={`resources-quick-list__status${isIndexed ? " is-ready" : ""}`}>
                  {isIndexed ? copy.indexed : copy.pending}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {remaining > 0 ? (
        <p className="resources-quick-list__more">{copy.moreCount.replace("{n}", String(remaining))}</p>
      ) : null}
    </section>
  );
}
