import { useMemo, useState, type RefObject } from "react";
import {
  PROVIDER_TEMPLATE_GROUP_ORDER,
  PROVIDER_TEMPLATE_GROUPS,
  PROVIDER_TEMPLATE_LABELS,
} from "../../../../../shared/src/providerTemplateCatalog";
import type { ComposerLanguage } from "../../lib/types";
import { providerTemplateGroupLabel, settingsPhrase } from "./coachSettingsHelpers";

const RECOMMENDED_PROVIDERS = [
  "OpenAI",
  "Anthropic",
  "Gemini",
  "DeepSeek",
  "Qwen",
  "Kimi",
  "MiniMax",
  "OpenRouter",
  "Ollama (Local)",
  "Custom (OpenAI-compatible)",
] as const;

interface DirectoryCopy {
  searchPlaceholder: string;
  recommendedGroup: string;
  showAll: (count: number) => string;
  showRecommended: string;
  noMatches: string;
}

const DIRECTORY_COPY: Record<ComposerLanguage, DirectoryCopy> = {
  "zh-CN": {
    searchPlaceholder: "搜索供应商（如 OpenAI、DeepSeek、Ollama…）",
    recommendedGroup: "常用推荐",
    showAll: (n) => `展开全部 ${n} 个供应商`,
    showRecommended: "仅看常用推荐",
    noMatches: "没有匹配的供应商，可直接填写服务地址或选 Custom。",
  },
  "en-US": {
    searchPlaceholder: "Search providers (OpenAI, DeepSeek, Ollama…)",
    recommendedGroup: "Popular",
    showAll: (n) => `Show all ${n} providers`,
    showRecommended: "Show popular only",
    noMatches: "No matching provider — enter a base URL or pick Custom.",
  },
  "es-ES": {
    searchPlaceholder: "Buscar proveedores (OpenAI, DeepSeek, Ollama…)",
    recommendedGroup: "Populares",
    showAll: (n) => `Ver los ${n} proveedores`,
    showRecommended: "Solo populares",
    noMatches: "Sin coincidencias: escribe la URL o elige Custom.",
  },
  "fr-FR": {
    searchPlaceholder: "Rechercher un fournisseur (OpenAI, DeepSeek, Ollama…)",
    recommendedGroup: "Populaires",
    showAll: (n) => `Afficher les ${n} fournisseurs`,
    showRecommended: "Populaires uniquement",
    noMatches: "Aucun résultat — saisissez l’URL ou choisissez Custom.",
  },
  "de-DE": {
    searchPlaceholder: "Anbieter suchen (OpenAI, DeepSeek, Ollama…)",
    recommendedGroup: "Beliebt",
    showAll: (n) => `Alle ${n} Anbieter anzeigen`,
    showRecommended: "Nur beliebte",
    noMatches: "Kein Treffer — URL direkt eingeben oder Custom wählen.",
  },
  "ja-JP": {
    searchPlaceholder: "プロバイダーを検索（OpenAI、DeepSeek、Ollama…）",
    recommendedGroup: "よく使われる候補",
    showAll: (n) => `全 ${n} 件を表示`,
    showRecommended: "おすすめのみ表示",
    noMatches: "一致する候補がありません。URL を直接入力するか Custom を選んでください。",
  },
  "ko-KR": {
    searchPlaceholder: "공급자 검색 (OpenAI, DeepSeek, Ollama…)",
    recommendedGroup: "자주 쓰는 공급자",
    showAll: (n) => `전체 ${n}개 공급자 보기`,
    showRecommended: "추천만 보기",
    noMatches: "일치하는 공급자가 없습니다. 주소를 직접 입력하거나 Custom을 선택하세요.",
  },
  "pt-BR": {
    searchPlaceholder: "Buscar provedores (OpenAI, DeepSeek, Ollama…)",
    recommendedGroup: "Populares",
    showAll: (n) => `Ver todos os ${n} provedores`,
    showRecommended: "Ver só populares",
    noMatches: "Nenhum resultado — digite a URL ou escolha Custom.",
  },
};

export function ProviderTemplateDirectory({
  language,
  ariaLabel,
  directoryRef,
  onSelectTemplate,
}: {
  language: ComposerLanguage;
  ariaLabel: string;
  directoryRef: RefObject<HTMLDivElement>;
  onSelectTemplate: (label: string) => void;
}) {
  const copy = DIRECTORY_COPY[language] ?? DIRECTORY_COPY["en-US"];
  const [query, setQuery] = useState("");
  const [expandedAll, setExpandedAll] = useState(false);

  const normalizedQuery = query.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  const recommended = useMemo(
    () => RECOMMENDED_PROVIDERS.filter((label) => PROVIDER_TEMPLATE_LABELS.includes(label)),
    [],
  );

  const filteredGroups = useMemo(() => {
    return PROVIDER_TEMPLATE_GROUP_ORDER.map((group) => {
      const labels = PROVIDER_TEMPLATE_LABELS.filter(
        (label) =>
          PROVIDER_TEMPLATE_GROUPS[label] === group &&
          (!isSearching || label.toLowerCase().includes(normalizedQuery)),
      );
      return { group, labels };
    }).filter((entry) => entry.labels.length > 0);
  }, [isSearching, normalizedQuery]);

  const showGrouped = isSearching || expandedAll;

  return (
    <div className="settings-provider-directory-wrap">
      <input
        type="search"
        className="settings-provider-search"
        data-testid="settings-provider-template-search"
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        placeholder={copy.searchPlaceholder}
        aria-label={copy.searchPlaceholder}
      />
      <div
        ref={directoryRef}
        className="settings-provider-directory"
        role="group"
        aria-label={ariaLabel}
      >
        {!showGrouped ? (
          <div className="settings-provider-directory__group">
            <div className="settings-provider-directory__heading">
              {copy.recommendedGroup}
              <span className="settings-section-count">{recommended.length}</span>
            </div>
            <div role="list">
              {recommended.map((templateLabel) => (
                <div key={templateLabel} role="listitem" className="settings-provider-directory__item-wrap">
                  <button
                    type="button"
                    className="settings-provider-directory__item"
                    onClick={() => onSelectTemplate(templateLabel)}
                  >
                    {templateLabel}
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : filteredGroups.length > 0 ? (
          filteredGroups.map(({ group, labels }) => (
            <div className="settings-provider-directory__group" key={group}>
              <div className="settings-provider-directory__heading">
                {providerTemplateGroupLabel(language, group)}
                <span className="settings-section-count">{labels.length}</span>
              </div>
              <div role="list">
                {labels.map((templateLabel) => (
                  <div key={templateLabel} role="listitem" className="settings-provider-directory__item-wrap">
                    <button
                      type="button"
                      className="settings-provider-directory__item"
                      onClick={() => onSelectTemplate(templateLabel)}
                    >
                      {templateLabel}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))
        ) : (
          <p className="settings-sheet__note settings-sheet__note--compact">{copy.noMatches}</p>
        )}
      </div>
      {!isSearching ? (
        <button
          type="button"
          className="button button--ghost settings-provider-directory__toggle"
          data-testid="settings-provider-templates-toggle-all"
          onClick={() => setExpandedAll((prev) => !prev)}
        >
          {expandedAll ? copy.showRecommended : copy.showAll(PROVIDER_TEMPLATE_LABELS.length)}
        </button>
      ) : null}
      <p className="settings-sheet__note settings-sheet__note--compact">
        {settingsPhrase(language, "providerDirectoryNote")}
      </p>
    </div>
  );
}
