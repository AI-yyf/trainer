import type { ComposerLanguage } from "../../lib/types";

interface OfficialProfileCopy {
  heading: string;
  hint: string;
  autoBadge: string;
  inferredBadge: string;
  resetDefaults: string;
  contextLabel: string;
  maxOutputLabel: string;
  thinkingLabel: string;
  on: string;
  off: string;
  auto: string;
  toolsLabel: string;
  visionLabel: string;
}

export const OFFICIAL_PROFILE_COPY: Record<ComposerLanguage, OfficialProfileCopy> = {
  "zh-CN": {
    heading: "模型能力",
    hint: "可手动开启或关闭，也可点击上方测试验证。",
    autoBadge: "已按 {model} 官方推荐自动配置",
    inferredBadge: "已按 {model} 家族推断默认参数",
    resetDefaults: "恢复官方推荐默认值",
    contextLabel: "上下文",
    maxOutputLabel: "最大输出",
    thinkingLabel: "思考",
    on: "支持",
    off: "不支持",
    auto: "自动",
    toolsLabel: "工具调用",
    visionLabel: "图片识别",
  },
  "en-US": {
    heading: "Model capabilities",
    hint: "Toggle manually or run a live test to verify.",
    autoBadge: "Configured from official {model} recommendations",
    inferredBadge: "Using inferred {model} family defaults",
    resetDefaults: "Restore official defaults",
    contextLabel: "Context",
    maxOutputLabel: "Max output",
    thinkingLabel: "Thinking",
    on: "On",
    off: "Off",
    auto: "Auto",
    toolsLabel: "Tool calls",
    visionLabel: "Image input",
  },
  "es-ES": {
    heading: "Capacidades del modelo",
    hint: "Actívalas manualmente o ejecuta una prueba para verificar.",
    autoBadge: "Configurado según las recomendaciones oficiales de {model}",
    inferredBadge: "Usando valores inferidos de la familia {model}",
    resetDefaults: "Restaurar valores oficiales",
    contextLabel: "Contexto",
    maxOutputLabel: "Salida máx.",
    thinkingLabel: "Razonamiento",
    on: "Sí",
    off: "No",
    auto: "Auto",
    toolsLabel: "Herramientas",
    visionLabel: "Imágenes",
  },
  "fr-FR": {
    heading: "Capacités du modèle",
    hint: "Activez-les manuellement ou lancez un test pour vérifier.",
    autoBadge: "Configuré selon les recommandations officielles pour {model}",
    inferredBadge: "Paramètres déduits de la famille {model}",
    resetDefaults: "Rétablir les valeurs officielles",
    contextLabel: "Contexte",
    maxOutputLabel: "Sortie max",
    thinkingLabel: "Réflexion",
    on: "Oui",
    off: "Non",
    auto: "Auto",
    toolsLabel: "Outils",
    visionLabel: "Images",
  },
  "de-DE": {
    heading: "Modellfähigkeiten",
    hint: "Manuell umschalten oder oben per Test prüfen.",
    autoBadge: "Nach offiziellen Empfehlungen für {model} konfiguriert",
    inferredBadge: "Abgeleitete Standardwerte für die Familie {model}",
    resetDefaults: "Offizielle Standards wiederherstellen",
    contextLabel: "Kontext",
    maxOutputLabel: "Max. Ausgabe",
    thinkingLabel: "Denken",
    on: "Ja",
    off: "Nein",
    auto: "Auto",
    toolsLabel: "Werkzeuge",
    visionLabel: "Bildeingabe",
  },
  "ja-JP": {
    heading: "モデル機能",
    hint: "手動で切り替えるか、上のテストで確認できます。",
    autoBadge: "{model} の公式推奨設定を自動適用済み",
    inferredBadge: "{model} ファミリーの推定初期値を適用中",
    resetDefaults: "公式の推奨値に戻す",
    contextLabel: "コンテキスト",
    maxOutputLabel: "最大出力",
    thinkingLabel: "思考",
    on: "対応",
    off: "非対応",
    auto: "自動",
    toolsLabel: "ツール呼び出し",
    visionLabel: "画像認識",
  },
  "ko-KR": {
    heading: "모델 기능",
    hint: "직접 켜거나 끄거나 위 테스트로 확인할 수 있습니다.",
    autoBadge: "{model} 공식 권장 설정이 자동 적용되었습니다",
    inferredBadge: "{model} 계열 추정 기본값을 사용 중입니다",
    resetDefaults: "공식 기본값으로 복원",
    contextLabel: "컨텍스트",
    maxOutputLabel: "최대 출력",
    thinkingLabel: "사고",
    on: "지원",
    off: "미지원",
    auto: "자동",
    toolsLabel: "도구 호출",
    visionLabel: "이미지 입력",
  },
  "pt-BR": {
    heading: "Recursos do modelo",
    hint: "Ative manualmente ou execute um teste acima para verificar.",
    autoBadge: "Configurado pelas recomendações oficiais de {model}",
    inferredBadge: "Usando padrões inferidos da família {model}",
    resetDefaults: "Restaurar padrões oficiais",
    contextLabel: "Contexto",
    maxOutputLabel: "Saída máx.",
    thinkingLabel: "Raciocínio",
    on: "Sim",
    off: "Não",
    auto: "Auto",
    toolsLabel: "Ferramentas",
    visionLabel: "Imagens",
  },
};

export function officialProfileText(
  language: ComposerLanguage,
  key: keyof OfficialProfileCopy,
  model?: string,
): string {
  const table = OFFICIAL_PROFILE_COPY[language] ?? OFFICIAL_PROFILE_COPY["en-US"];
  return table[key].replace("{model}", model ?? "");
}
