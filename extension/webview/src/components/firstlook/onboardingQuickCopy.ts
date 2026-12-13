import { PROVIDER_TEMPLATE_PRESETS } from "../../../../../shared/src/providerTemplateCatalog";
import type { ComposerLanguage } from "../../lib/types";

export interface OnboardingQuickProvider {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
}

const QUICK_PROVIDER_KEYS = [
  "OpenAI",
  "Anthropic",
  "Gemini",
  "DeepSeek",
  "OpenRouter",
  "Ollama (Local)",
] as const;

export const ONBOARDING_QUICK_PROVIDERS: readonly OnboardingQuickProvider[] =
  QUICK_PROVIDER_KEYS.flatMap((key) => {
    const preset = PROVIDER_TEMPLATE_PRESETS[key];
    if (!preset) {
      return [];
    }
    return [
      {
        id: key,
        label: key === "Ollama (Local)" ? "Ollama" : key,
        baseUrl: preset.baseUrl,
        model: preset.model,
      },
    ];
  });

export interface OnboardingQuickCopy {
  quickProvidersLabel: string;
  modelsLoading: string;
  modelsFetchFailed: string;
}

const ONBOARDING_QUICK_COPY: Record<ComposerLanguage, OnboardingQuickCopy> = {
  "zh-CN": {
    quickProvidersLabel: "常用服务商一键填入",
    modelsLoading: "正在拉取可用模型列表…",
    modelsFetchFailed: "暂未能自动拉取模型列表，可直接手填模型名后保存。",
  },
  "en-US": {
    quickProvidersLabel: "Quick presets",
    modelsLoading: "Loading available models…",
    modelsFetchFailed: "Could not fetch model list automatically; you can type a model name and save.",
  },
  "es-ES": {
    quickProvidersLabel: "Proveedores rápidos",
    modelsLoading: "Cargando modelos disponibles…",
    modelsFetchFailed: "No se pudo obtener la lista automáticamente; puedes escribir el modelo y guardar.",
  },
  "fr-FR": {
    quickProvidersLabel: "Fournisseurs rapides",
    modelsLoading: "Chargement des modèles disponibles…",
    modelsFetchFailed: "Impossible de récupérer la liste automatiquement ; saisissez le nom du modèle et enregistrez.",
  },
  "de-DE": {
    quickProvidersLabel: "Schnellauswahl",
    modelsLoading: "Verfügbare Modelle werden geladen…",
    modelsFetchFailed: "Modellliste konnte nicht automatisch geladen werden; Modellnamen direkt eingeben und speichern.",
  },
  "ja-JP": {
    quickProvidersLabel: "よく使うプロバイダー",
    modelsLoading: "利用可能なモデル一覧を取得中…",
    modelsFetchFailed: "モデル一覧を自動取得できませんでした。モデル名を直接入力して保存できます。",
  },
  "ko-KR": {
    quickProvidersLabel: "빠른 제공자 선택",
    modelsLoading: "사용 가능한 모델 목록을 불러오는 중…",
    modelsFetchFailed: "모델 목록을 자동으로 불러오지 못했습니다. 모델 이름을 직접 입력하고 저장할 수 있습니다.",
  },
  "pt-BR": {
    quickProvidersLabel: "Provedores rápidos",
    modelsLoading: "Carregando modelos disponíveis…",
    modelsFetchFailed: "Não foi possível obter a lista automaticamente; digite o nome do modelo e salve.",
  },
};

export function onboardingQuickCopy(language: ComposerLanguage): OnboardingQuickCopy {
  return ONBOARDING_QUICK_COPY[language] ?? ONBOARDING_QUICK_COPY["en-US"];
}
