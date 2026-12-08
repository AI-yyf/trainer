/** §十五: speed-test labels in eight languages (no zh/en binary). */

import type { ComposerLanguage } from "../../types";

export type SpeedTestCopyKey =
  | "label"
  | "detail"
  | "addPlaceholder"
  | "add"
  | "run"
  | "running"
  | "adoptFastest"
  | "selected"
  | "collapse"
  | "unreachable";

/**
 * The role every phrase plays, mapped to the Chinese source key that names it.
 *
 * The mapping is written out on purpose. Reading the table by declaration
 * order couples every phrase to the position it happens to sit in, so adding
 * or moving one entry slides the rest by one slot and the panel then shows
 * another language's other sentence — silently, because the text still
 * resolves.
 */
export const SPEED_TEST_SOURCE_KEYS: Record<SpeedTestCopyKey, string> = {
  label: "⚡ 端点测速",
  detail: "对服务地址做一次轻量测速(不消耗模型额度)。点结果行直接采用该地址。",
  addPlaceholder: "再添加一个端点地址(可选)",
  add: "添加端点",
  run: "开始测速",
  running: "测速中…",
  adoptFastest: "采用最快端点",
  selected: "当前",
  collapse: "收起",
  unreachable: "不可用",
};

export const SPEED_TEST_TEXT: Record<string, Record<string, string>> = {
  "⚡ 端点测速": {
    "zh-CN": "⚡ 端点测速",
    "en-US": "⚡ Endpoint speed test",
    "es-ES": "⚡ Prueba de velocidad de endpoints",
    "fr-FR": "⚡ Test de vitesse des points de terminaison",
    "de-DE": "⚡ Geschwindigkeitstest der Endpunkte",
    "ja-JP": "⚡ エンドポイント速度テスト",
    "ko-KR": "⚡ 엔드포인트 속도 테스트",
    "pt-BR": "⚡ Teste de velocidade de endpoints",
  },
  "对服务地址做一次轻量测速(不消耗模型额度)。点结果行直接采用该地址。": {
    "zh-CN": "对服务地址做一次轻量测速(不消耗模型额度)。点结果行直接采用该地址。",
    "en-US": "Lightweight latency test for service addresses (no model quota used). Click a row to adopt that address.",
    "es-ES": "Prueba de latencia ligera para direcciones de servicio (sin consumir cuota del modelo). Haz clic en una fila para adoptar esa dirección.",
    "fr-FR": "Test de latence léger pour les adresses de service (sans consommer de quota de modèle). Cliquez sur une ligne pour adopter cette adresse.",
    "de-DE": "Leichter Latenztest für Dienstadressen (ohne Modellkontingent zu verbrauchen). Klicke auf eine Zeile, um diese Adresse zu übernehmen.",
    "ja-JP": "サービスアドレスを軽く測定します（モデル枠は消費しません）。結果行をクリックするとそのアドレスを採用します。",
    "ko-KR": "서비스 주소에 대한 가벼운 지연 테스트입니다(모델 할당량을 사용하지 않음). 결과 행을 클릭하면 해당 주소를 사용합니다.",
    "pt-BR": "Teste de latência leve para endereços de serviço (sem consumir cota do modelo). Clique em uma linha para adotar esse endereço.",
  },
  "再添加一个端点地址(可选)": {
    "zh-CN": "再添加一个端点地址(可选)",
    "en-US": "Add another endpoint to test (optional)",
    "es-ES": "Añade otro endpoint para probar (opcional)",
    "fr-FR": "Ajouter un autre point de terminaison à tester (facultatif)",
    "de-DE": "Weiteren Endpunkt zum Testen hinzufügen (optional)",
    "ja-JP": "テスト用のエンドポイントをもう1つ追加（任意）",
    "ko-KR": "테스트할 엔드포인트 추가 (선택)",
    "pt-BR": "Adicione outro endpoint para testar (opcional)",
  },
  "添加端点": {
    "zh-CN": "添加端点",
    "en-US": "Add endpoint",
    "es-ES": "Añadir endpoint",
    "fr-FR": "Ajouter un point de terminaison",
    "de-DE": "Endpunkt hinzufügen",
    "ja-JP": "エンドポイントを追加",
    "ko-KR": "엔드포인트 추가",
    "pt-BR": "Adicionar endpoint",
  },
  "开始测速": {
    "zh-CN": "开始测速",
    "en-US": "Run speed test",
    "es-ES": "Iniciar prueba de velocidad",
    "fr-FR": "Lancer le test de vitesse",
    "de-DE": "Geschwindigkeitstest starten",
    "ja-JP": "速度テストを開始",
    "ko-KR": "속도 테스트 시작",
    "pt-BR": "Iniciar teste de velocidade",
  },
  "测速中…": {
    "zh-CN": "测速中…",
    "en-US": "Testing…",
    "es-ES": "Probando…",
    "fr-FR": "Test en cours…",
    "de-DE": "Wird getestet…",
    "ja-JP": "テスト中…",
    "ko-KR": "테스트 중…",
    "pt-BR": "Testando…",
  },
  "采用最快端点": {
    "zh-CN": "采用最快端点",
    "en-US": "Use fastest",
    "es-ES": "Usar el más rápido",
    "fr-FR": "Utiliser le plus rapide",
    "de-DE": "Schnellsten verwenden",
    "ja-JP": "最速を採用",
    "ko-KR": "가장 빠른 엔드포인트 사용",
    "pt-BR": "Usar o mais rápido",
  },
  "当前": {
    "zh-CN": "当前",
    "en-US": "current",
    "es-ES": "actual",
    "fr-FR": "actuel",
    "de-DE": "aktuell",
    "ja-JP": "現在",
    "ko-KR": "현재",
    "pt-BR": "atual",
  },
  "收起": {
    "zh-CN": "收起",
    "en-US": "Collapse",
    "es-ES": "Contraer",
    "fr-FR": "Réduire",
    "de-DE": "Einklappen",
    "ja-JP": "折りたたむ",
    "ko-KR": "접기",
    "pt-BR": "Recolher",
  },
  "不可用": {
    "zh-CN": "不可用",
    "en-US": "Unavailable",
    "es-ES": "No disponible",
    "fr-FR": "Indisponible",
    "de-DE": "Nicht verfügbar",
    "ja-JP": "利用不可",
    "ko-KR": "사용 불가",
    "pt-BR": "Indisponível",
  },
};

/**
 * The phrase one role needs in one language.
 *
 * The Chinese source key is the fallback: every entry carries its own
 * `zh-CN`, so a language that is missing from the table still reads in the
 * language the phrase was written in rather than showing an empty control.
 */
export function speedTestCopy(language: ComposerLanguage, key: SpeedTestCopyKey): string {
  const sourceKey = SPEED_TEST_SOURCE_KEYS[key];
  const entry = SPEED_TEST_TEXT[sourceKey];
  return entry?.[language] ?? entry?.["zh-CN"] ?? key;
}
