import type { ProviderProtocol } from "../../../../../shared/src/models";
import { normalizeProviderProtocol } from "../../../../../shared/src/providerProtocols";
import { PROVIDER_TEMPLATE_PRESETS } from "../../../../../shared/src/providerTemplateCatalog";
import type { ComposerLanguage } from "../../lib/types";

export interface OnboardingQuickProvider {
  id: string;
  label: string;
  protocol: ProviderProtocol;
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
        protocol: normalizeProviderProtocol(preset.protocol) ?? "openai_chat_completions_compatible",
        baseUrl: preset.baseUrl,
        model: preset.model,
      },
    ];
  });

export interface OnboardingQuickCopy {
  quickProvidersLabel: string;
  modelsLoading: string;
  modelsFetchFailed: string;
  modelsRetry: string;
  modelsFetchedCount: string;
}

const ONBOARDING_QUICK_COPY: Record<ComposerLanguage, OnboardingQuickCopy> = {
  "zh-CN": {
    quickProvidersLabel: "常用服务商一键填入",
    modelsLoading: "正在拉取可用模型列表…",
    modelsFetchFailed: "暂未能自动拉取模型列表，可直接手填模型名后保存。",
    modelsRetry: "重试拉取",
    modelsFetchedCount: "已拉取 {n} 个可用模型，可在输入框下拉切换。",
  },
  "en-US": {
    quickProvidersLabel: "Quick presets",
    modelsLoading: "Loading available models…",
    modelsFetchFailed: "Could not fetch model list automatically; you can type a model name and save.",
    modelsRetry: "Retry",
    modelsFetchedCount: "Loaded {n} available models — pick from the list or keep this one.",
  },
  "es-ES": {
    quickProvidersLabel: "Proveedores rápidos",
    modelsLoading: "Cargando modelos disponibles…",
    modelsFetchFailed: "No se pudo obtener la lista automáticamente; puedes escribir el modelo y guardar.",
    modelsRetry: "Reintentar",
    modelsFetchedCount: "{n} modelos disponibles cargados; elige uno o mantén este.",
  },
  "fr-FR": {
    quickProvidersLabel: "Fournisseurs rapides",
    modelsLoading: "Chargement des modèles disponibles…",
    modelsFetchFailed: "Impossible de récupérer la liste automatiquement ; saisissez le nom du modèle et enregistrez.",
    modelsRetry: "Réessayer",
    modelsFetchedCount: "{n} modèles disponibles chargés ; choisissez-en un ou gardez celui-ci.",
  },
  "de-DE": {
    quickProvidersLabel: "Schnellauswahl",
    modelsLoading: "Verfügbare Modelle werden geladen…",
    modelsFetchFailed: "Modellliste konnte nicht automatisch geladen werden; Modellnamen direkt eingeben und speichern.",
    modelsRetry: "Erneut laden",
    modelsFetchedCount: "{n} verfügbare Modelle geladen – aus der Liste wählen oder dieses behalten.",
  },
  "ja-JP": {
    quickProvidersLabel: "よく使うプロバイダー",
    modelsLoading: "利用可能なモデル一覧を取得中…",
    modelsFetchFailed: "モデル一覧を自動取得できませんでした。モデル名を直接入力して保存できます。",
    modelsRetry: "再試行",
    modelsFetchedCount: "{n} 件の利用可能なモデルを取得しました。候補から切り替えられます。",
  },
  "ko-KR": {
    quickProvidersLabel: "빠른 제공자 선택",
    modelsLoading: "사용 가능한 모델 목록을 불러오는 중…",
    modelsFetchFailed: "모델 목록을 자동으로 불러오지 못했습니다. 모델 이름을 직접 입력하고 저장할 수 있습니다.",
    modelsRetry: "다시 시도",
    modelsFetchedCount: "사용 가능한 모델 {n}개를 불러왔습니다. 목록에서 선택하거나 그대로 저장하세요.",
  },
  "pt-BR": {
    quickProvidersLabel: "Provedores rápidos",
    modelsLoading: "Carregando modelos disponíveis…",
    modelsFetchFailed: "Não foi possível obter a lista automaticamente; digite o nome do modelo e salve.",
    modelsRetry: "Tentar novamente",
    modelsFetchedCount: "{n} modelos disponíveis carregados — escolha na lista ou mantenha este.",
  },
};

export function onboardingQuickCopy(language: ComposerLanguage): OnboardingQuickCopy {
  return ONBOARDING_QUICK_COPY[language] ?? ONBOARDING_QUICK_COPY["en-US"];
}
