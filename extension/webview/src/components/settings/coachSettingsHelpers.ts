import {
  type ReactNode
} from "react";
import type { TrainerCapabilityVerdict } from "../../../../../shared/src/capabilityVerdict";
import type { ProviderModelTokenLimit,ProviderProtocol } from "../../../../../shared/src/models";
import {
  isNewApiConnectionType,
  parseProviderConnectionPaste,
} from "../../../../../shared/src/providerGateway";
import {
  looksLikeSchemelessProviderUrl,
  normalizeProviderBaseUrl,
  normalizeProviderProtocol,
  providerProtocolCompletionLabel
} from "../../../../../shared/src/providerProtocols";
import type { ProviderImageInputState } from "../../../../../shared/src/providerStatus";
import {
  type ProviderTemplateGroup
} from "../../../../../shared/src/providerTemplateCatalog";
import type { ProviderThinkingConfig } from "../../../../../shared/src/providerThinking";
import {
  settingsProtocolIsKnown
} from "../../../../../shared/src/settingsCapabilityGovernance";
import {
  type WorkspaceTrustState
} from "../../../../../shared/src/workspaceTrustState";
import type { ProviderEndpointSpeedTestResult } from "../../lib/types";
import { type SettingsSectionId } from "./SettingsLayout";

import { resolveCopy as resolveWorkbenchCopy } from "../../lib/i18n/copy";
import {
  extraLocalizedSettingsLabels,
  firstScreenRowLabels,
  providerConnectionTruthCopyTable,
  providerDetailLabelTable,
  providerModelDiscoveryCopyTable,
  providerModelPickerCopyTable,
  providerTemplateGroupLabelTable,
  settingsPhraseTable,
  settingsStatusPhraseTable,
  settingsSupportPhraseTable,
  streamingVerificationCopyTable,
  toolsVerificationCopyTable,
  type ProviderConnectionTruthCopy,
  type ProviderDetailLabelKey,
  type SettingsPhraseKey,
  type SettingsStatusPhraseKey,
  type SettingsSupportPhraseKey,
  type ToolsVerificationCopy
} from "../../lib/i18n/segments/settingsInlineText";
import type {
  CapabilityFlags,
  ComposerLanguage,
  ProviderConfigView,
  ProviderProbeUsage,
  WorkspaceAuthority
} from "../../lib/types";
import { settingsText } from "./settingsText";

type SaveState = "saved" | "unsaved" | "empty";

type CapabilityVerdictKey =
  | "chat"
  | "streaming"
  | "tools"
  | "image-input"
  | "formal-plan"
  | "resource-write";

export const CAPABILITY_VERDICT_LABELS: Record<ComposerLanguage, Record<CapabilityVerdictKey, string>> = {
  "zh-CN": {
    chat: "对话",
    streaming: "流式输出",
    tools: "工具调用",
    "image-input": "图像理解",
    "formal-plan": "学习计划",
    "resource-write": "资料写入",
  },
  "en-US": {
    chat: "Chat",
    streaming: "Streaming",
    tools: "Tools",
    "image-input": "Image input",
    "formal-plan": "Learning plan",
    "resource-write": "Library write",
  },
  "es-ES": {
    chat: "Chat",
    streaming: "Streaming",
    tools: "Herramientas",
    "image-input": "Imagen",
    "formal-plan": "Plan formal",
    "resource-write": "Escritura",
  },
  "fr-FR": {
    chat: "Chat",
    streaming: "Streaming",
    tools: "Outils",
    "image-input": "Image",
    "formal-plan": "Plan formel",
    "resource-write": "Écriture",
  },
  "de-DE": {
    chat: "Chat",
    streaming: "Streaming",
    tools: "Werkzeuge",
    "image-input": "Bildeingabe",
    "formal-plan": "Lernplan",
    "resource-write": "Schreibzugriff",
  },
  "ja-JP": {
    chat: "チャット",
    streaming: "ストリーミング",
    tools: "ツール",
    "image-input": "画像入力",
    "formal-plan": "学習プラン",
    "resource-write": "資料書込",
  },
  "ko-KR": {
    chat: "대화",
    streaming: "스트리밍",
    tools: "도구",
    "image-input": "이미지 입력",
    "formal-plan": "학습 계획",
    "resource-write": "자료 쓰기",
  },
  "pt-BR": {
    chat: "Chat",
    streaming: "Streaming",
    tools: "Ferramentas",
    "image-input": "Imagem",
    "formal-plan": "Plano formal",
    "resource-write": "Escrita",
  },
};
export type AnswerStylePreset = "simple" | "balanced" | "deep" | "custom";
export const DEFAULT_PROVIDER_CONNECTION_NAME = "custom-openai-compatible";
// P0: the model picker renders the full known list — search still filters, the
// select scrolls. The only remaining cap is a defensive guard against an
// absurd catalog (>= 200 entries), never a UI truncation of real data.
export const MODEL_PICKER_DEFENSIVE_OPTION_LIMIT = 200;
const ANSWER_STYLE_STORAGE_KEY = "trainer.settings.answerStyle";
/** Flash highlight lifetime for status-bar jumps (ms). Skipped under reduced motion. */
export const SETTINGS_SECTION_FLASH_MS = 600;

interface AnswerStyleValues {
  contextDetail: "focused" | "balanced" | "full";
  includeCurrentFile: boolean;
  includeSelection: boolean;
  includeDiagnostics: boolean;
  includeRelatedFiles: boolean;
}

export const ANSWER_STYLE_PRESETS: Record<"simple" | "balanced" | "deep", AnswerStyleValues> = {
  simple: {
    contextDetail: "focused",
    includeCurrentFile: true,
    includeSelection: false,
    includeDiagnostics: false,
    includeRelatedFiles: false,
  },
  balanced: {
    contextDetail: "balanced",
    includeCurrentFile: true,
    includeSelection: true,
    includeDiagnostics: true,
    includeRelatedFiles: true,
  },
  deep: {
    contextDetail: "full",
    includeCurrentFile: true,
    includeSelection: true,
    includeDiagnostics: true,
    includeRelatedFiles: true,
  },
};

/**
 * Derive the visible answer-style preset from the five context knobs.
 * Load-time derivation covers every legacy field combination: an exact match
 * wins; the rare "everything off + focused" combination resolves to 简单;
 * everything else is 自定义. The five knob values always stay untouched.
 */
export function deriveAnswerStylePreset(values: AnswerStyleValues): AnswerStylePreset {
  if (
    values.contextDetail === "focused" &&
    !values.includeSelection &&
    !values.includeDiagnostics &&
    !values.includeRelatedFiles
  ) {
    return "simple";
  }
  for (const preset of ["balanced", "deep"] as const) {
    const target = ANSWER_STYLE_PRESETS[preset];
    if (
      values.contextDetail === target.contextDetail &&
      values.includeCurrentFile === target.includeCurrentFile &&
      values.includeSelection === target.includeSelection &&
      values.includeDiagnostics === target.includeDiagnostics &&
      values.includeRelatedFiles === target.includeRelatedFiles
    ) {
      return preset;
    }
  }
  return "custom";
}

export function readStoredAnswerStyle(): AnswerStylePreset | undefined {
  try {
    const stored = window.localStorage.getItem(ANSWER_STYLE_STORAGE_KEY);
    return stored === "simple" || stored === "balanced" || stored === "deep" || stored === "custom"
      ? stored
      : undefined;
  } catch {
    return undefined;
  }
}

export function writeStoredAnswerStyle(preset: AnswerStylePreset): void {
  try {
    window.localStorage.setItem(ANSWER_STYLE_STORAGE_KEY, preset);
  } catch {
    // Best-effort persistence; derivation from knob values stays authoritative.
  }
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function learningSurfaceAlignmentCopy(language: ComposerLanguage): {
  label: string;
  left: string;
  right: string;
} {
  switch (language) {
    case "zh-CN":
      return { label: "内容位置", left: "靠左", right: "靠右" };
    case "es-ES":
      return { label: "Posición del contenido", left: "Izquierda", right: "Derecha" };
    case "fr-FR":
      return { label: "Position du contenu", left: "À gauche", right: "À droite" };
    case "de-DE":
      return { label: "Inhaltsposition", left: "Links", right: "Rechts" };
    case "ja-JP":
      return { label: "コンテンツの位置", left: "左", right: "右" };
    case "ko-KR":
      return { label: "콘텐츠 위치", left: "왼쪽", right: "오른쪽" };
    case "pt-BR":
      return { label: "Posição do conteúdo", left: "Esquerda", right: "Direita" };
    default:
      return { label: "Content position", left: "Left", right: "Right" };
  }
}

export interface BrowserCookieDomainView {
  domain: string;
  count: number;
  updated_at?: string;
}

export interface BrowserCookieStatusView {
  ok: boolean;
  total_count: number;
  domains: BrowserCookieDomainView[];
  updated_at: string | null;
}

export function browserCaptureSettingsCopy(language: ComposerLanguage): {
  title: string;
  extensionTitle: string;
  body: string;
  install: string;
  hint: string;
  cookiesTitle: string;
  cookiesBody: string;
  importCookies: string;
  openLoginWindow: string;
  openLoginWindowNote: string;
  cookiesEmpty: string;
} {
  switch (language) {
    case "zh-CN":
      return {
        title: "浏览器侧边栏与网站登录态",
        extensionTitle: "1. 安装浏览器侧边栏扩展",
        body: "在浏览器侧边栏直接打开 Trainer 对话、采集网页/PDF，并在扩展弹窗中一键导入当前网站登录 Cookie。支持 Chrome、Edge、Brave、Arc、Opera、Vivaldi 等浏览器。",
        install: "准备扩展目录并复制路径",
        hint: "现代浏览器（Chrome 137+）禁用外部自动载入扩展。点击上方按钮会准备完整扩展目录（含 sidepanel）、复制路径并打开文件夹：请打开 chrome://extensions（或 edge://extensions）→ 开启右上角“开发者模式”→ 点击“加载已解压的扩展程序”并粘贴路径，加载后凭预置单次握手自动连接，无需配对码。",
        cookiesTitle: "2. 网站登录态与 Cookie 一键导入",
        cookiesBody: "需要读取登录态页面时，可从 JSON / cookies.txt 文件或剪贴板一键导入，也可在已安装的浏览器扩展弹窗中点击“一键导入当前网站登录 Cookie”。Cookie 仅保存在本机用户运行时状态（~/.trainer/runtime/，0o600 权限），绝不写入工作区。",
        importCookies: "一键导入登录 Cookie",
        openLoginWindow: "打开登录窗口",
        openLoginWindowNote: "若不想手动导出 Cookie，可点击“打开登录窗口”启动独立持久化浏览器档案并直接登录目标网站。",
        cookiesEmpty: "未导入 Cookie",
      };
    case "es-ES":
      return {
        title: "Panel lateral del navegador e inicio de sesión",
        extensionTitle: "1. Instalar la extensión del panel lateral",
        body: "Usa el panel lateral completo de Trainer, captura páginas/PDF y sincroniza cookies del sitio con un clic en Chrome, Edge, Brave, Arc, Opera o Vivaldi.",
        install: "Preparar carpeta y copiar ruta",
        hint: "Los navegadores modernos (Chrome 137+) bloquean la carga automática externa. Al pulsar arriba se prepara la carpeta completa (incluyendo sidepanel/), se copia su ruta y se abre la carpeta: abre chrome://extensions, activa el modo desarrollador, pulsa «Cargar descomprimida» y pega la ruta; se conectará automáticamente sin código.",
        cookiesTitle: "2. Sesión web e importación de cookies",
        cookiesBody: "Para leer páginas con sesión iniciada, importa cookies desde un archivo (JSON / cookies.txt) o el portapapeles, o usa «Importar cookies de sesión del sitio» en el popup de la extensión. Se guardan solo en ~/.trainer/runtime/ (0o600), nunca en el proyecto.",
        importCookies: "Importar cookies de sesión",
        openLoginWindow: "Abrir ventana de acceso",
        openLoginWindowNote: "Si prefieres iniciar sesión directamente en lugar de importar cookies, abre la ventana persistente del navegador de Trainer.",
        cookiesEmpty: "Sin cookies importadas",
      };
    case "fr-FR":
      return {
        title: "Panneau latéral du navigateur et connexion aux sites",
        extensionTitle: "1. Installer l’extension du panneau latéral",
        body: "Accédez au panneau latéral Trainer, capturez pages et PDF, et importez les cookies du site en un clic dans Chrome, Edge, Brave, Arc, Opera ou Vivaldi.",
        install: "Préparer le dossier et copier le chemin",
        hint: "Les navigateurs récents (Chrome 137+) désactivent le chargement automatique externe. Le bouton ci-dessus prépare le dossier complet (avec sidepanel/), copie son chemin et l’ouvre : allez sur chrome://extensions, activez le mode développeur, cliquez sur « Charger l’extension non empaquetée » et collez le chemin. Connexion automatique sans code.",
        cookiesTitle: "2. Session web et import de cookies",
        cookiesBody: "Pour lire des pages authentifiées, importez des cookies depuis un fichier (JSON / cookies.txt) ou le presse-papiers, ou cliquez sur « Importer les cookies de connexion du site » dans la fenêtre de l’extension. Stockage strictement local dans ~/.trainer/runtime/ (0o600), jamais dans le projet.",
        importCookies: "Importer des cookies de connexion",
        openLoginWindow: "Ouvrir la fenêtre de connexion",
        openLoginWindowNote: "Vous préférez vous connecter directement ? Ouvrez le profil persistant du navigateur Trainer.",
        cookiesEmpty: "Aucun cookie importé",
      };
    case "de-DE":
      return {
        title: "Browser-Seitenleiste & Website-Anmeldung",
        extensionTitle: "1. Seitenleisten-Erweiterung installieren",
        body: "Nutze die Trainer-Seitenleiste, Seiten-/PDF-Erfassung und den 1-Klick-Cookie-Import direkt in Chrome, Edge, Brave, Arc, Opera oder Vivaldi.",
        install: "Erweiterungsordner vorbereiten & Pfad kopieren",
        hint: "Moderne Browser (Chrome 137+) sperren das automatische Laden von außen. Oben klicken bereitet den vollständigen Ordner (inkl. sidepanel/) vor, kopiert den Pfad und öffnet ihn: Öffne chrome://extensions, aktiviere den Entwicklermodus, wähle „Entpackte Erweiterung laden“ und füge den Pfad ein – die Verbindung erfolgt automatisch ohne Code.",
        cookiesTitle: "2. Website-Login & Cookie-Import",
        cookiesBody: "Importiere Login-Cookies aus Datei (JSON / cookies.txt) oder Zwischenablage oder nutze den Button im Erweiterungs-Popup. Cookies liegen geschützt unter ~/.trainer/runtime/ (0o600) und niemals im Workspace.",
        importCookies: "Login-Cookies importieren",
        openLoginWindow: "Anmeldefenster öffnen",
        openLoginWindowNote: "Alternativ öffnet „Anmeldefenster öffnen“ das persistente Browser-Profil zum direkten Anmelden.",
        cookiesEmpty: "Keine Cookies importiert",
      };
    case "ja-JP":
      return {
        title: "ブラウザーサイドパネルとサイトログイン状態",
        extensionTitle: "1. サイドパネル拡張機能をインストール",
        body: "Chrome、Edge、Brave、Arc、Opera、Vivaldi で Trainer 学習サイドパネル、Web/PDF 取り込み、サイト Cookie のワンクリック同期を利用できます。",
        install: "拡張機能フォルダーを準備してパスをコピー",
        hint: "Chrome 137 以降では外部からの自動読み込みが無効化されています。上のボタンで sidepanel を含む拡張機能一式を準備し、パスをコピーしてフォルダーを開きます。chrome://extensions 等でデベロッパーモードをオンにし、「パッケージ化されていない拡張機能を読み込む」にパスを貼り付けてください。事前ハンドシェイクによりコード不要で自動接続されます。",
        cookiesTitle: "2. サイトログイン状態と Cookie 一括取り込み",
        cookiesBody: "ログインが必要なページを読むには、ファイル（JSON / cookies.txt）やクリップボードから Cookie を取り込むか、拡張機能ポップアップの「現在のサイトのログイン Cookie を一括取り込み」を実行します。Cookie は ~/.trainer/runtime/（0o600）のみに保存され、ワークスペースには書き込まれません。",
        importCookies: "ログイン Cookie を一括取り込み",
        openLoginWindow: "ログインウィンドウを開く",
        openLoginWindowNote: "Cookie を書き出す代わりに、永続ブラウザープロファイルを開いて直接サインインすることもできます。",
        cookiesEmpty: "Cookie 未取り込み",
      };
    case "ko-KR":
      return {
        title: "브라우저 사이드 패널 및 사이트 로그인",
        extensionTitle: "1. 브라우저 사이드 패널 확장 설치",
        body: "Chrome, Edge, Brave, Arc, Opera, Vivaldi에서 Trainer 사이드 패널, 웹/PDF 캡처 및 사이트 쿠키 원클릭 동기화를 사용하세요.",
        install: "확장 폴더 준비 및 경로 복사",
        hint: "Chrome 137+ 등 최신 브라우저는 외부 자동 로드를 차단합니다. 위 버튼을 누르면 sidepanel 포함 확장 폴더를 준비하고 경로를 복사한 뒤 폴더를 엽니다. chrome://extensions에서 개발자 모드를 켜고 '압축해제된 확장 프로그램을 로드합니다'로 경로를 붙여넣으세요. 사전 핸드셰이크로 코드 없이 자동 연결됩니다.",
        cookiesTitle: "2. 사이트 로그인 및 쿠키 한 번에 가져오기",
        cookiesBody: "로그인이 필요한 문서를 읽으려면 JSON / cookies.txt 파일이나 클립보드에서 쿠키를 가져오거나, 브라우저 확장 팝업에서 '현재 사이트 로그인 쿠키 한 번에 가져오기'를 누르세요. 쿠키는 ~/.trainer/runtime/(0o600)에만 저장되며 작업 영역에는 저장되지 않습니다.",
        importCookies: "로그인 쿠키 한 번에 가져오기",
        openLoginWindow: "로그인 창 열기",
        openLoginWindowNote: "쿠키를 내보내지 않고 영구 브라우저 프로필 창을 열어 직접 로그인할 수도 있습니다.",
        cookiesEmpty: "가져온 쿠키 없음",
      };
    case "pt-BR":
      return {
        title: "Painel lateral do navegador e sessão em sites",
        extensionTitle: "1. Instalar extensão do painel lateral",
        body: "Use o painel lateral do Trainer, captura de páginas/PDF e importação de cookies em 1 clique no Chrome, Edge, Brave, Arc, Opera ou Vivaldi.",
        install: "Preparar pasta e copiar caminho",
        hint: "Navegadores modernos (Chrome 137+) bloqueiam o carregamento automático externo. Clicar acima prepara a pasta completa (com sidepanel/), copia o caminho e abre a pasta: acesse chrome://extensions, ative o modo desenvolvedor, clique em “Carregar sem compactação” e cole o caminho. Conexão automática sem código.",
        cookiesTitle: "2. Sessão em sites e importação de cookies",
        cookiesBody: "Para ler páginas autenticadas, importe cookies de um arquivo (JSON / cookies.txt) ou da área de transferência, ou use o botão no popup da extensão. Os cookies ficam somente em ~/.trainer/runtime/ (0o600), nunca no projeto.",
        importCookies: "Importar cookies de login",
        openLoginWindow: "Abrir janela de login",
        openLoginWindowNote: "Se preferir entrar diretamente em vez de importar cookies, abra a janela persistente do perfil do navegador.",
        cookiesEmpty: "Nenhum cookie importado",
      };
    default:
      return {
        title: "Browser Side Panel & Site Sign-In",
        extensionTitle: "1. Install Browser Side Panel Extension",
        body: "Use the full Trainer side panel, web/PDF capture, and 1-click site cookie sync in Chrome, Edge, Brave, Arc, Opera, or Vivaldi.",
        install: "Prepare Extension Folder & Copy Path",
        hint: "Modern browsers (Chrome 137+) disable external automatic unpacked loading. Clicking above prepares the complete extension folder (with sidepanel/), copies its path, and opens the folder: open chrome://extensions (or edge://extensions), enable Developer mode, click Load unpacked, and paste the path — it connects automatically via a pre-seeded handshake.",
        cookiesTitle: "2. Site Sign-In & 1-Click Login Cookies",
        cookiesBody: "To read authenticated pages, import login cookies from a file (JSON / cookies.txt) or clipboard, or click “Import Current Site Login Cookies” in the browser extension popup. Cookies stay in owner-only runtime state (~/.trainer/runtime/, 0o600), never inside your workspace.",
        importCookies: "Import Login Cookies",
        openLoginWindow: "Open Login Window",
        openLoginWindowNote: "Prefer signing in directly instead of importing cookies? Click “Open Login Window” to open Trainer's persistent browser profile.",
        cookiesEmpty: "No cookies imported",
      };
  }
}

export function formatBrowserCookieStatusSummary(
  language: ComposerLanguage,
  status: BrowserCookieStatusView | null | undefined,
): string {
  const total = status?.total_count ?? 0;
  const domains = Array.isArray(status?.domains) ? status.domains : [];
  if (!total || domains.length === 0) {
    return browserCaptureSettingsCopy(language).cookiesEmpty;
  }
  const preview = domains
    .slice(0, 3)
    .map((item) => `${item.domain} (${item.count})`)
    .join(", ");
  const overflow = domains.length > 3 ? ` +${domains.length - 3}` : "";
  switch (language) {
    case "zh-CN":
      return `已同步 ${total} 条 Cookie（${domains.length} 个域名：${preview}${overflow}）`;
    case "es-ES":
      return `${total} cookies sincronizadas (${domains.length} dominio(s): ${preview}${overflow})`;
    case "fr-FR":
      return `${total} cookies synchronisés (${domains.length} domaine(s) : ${preview}${overflow})`;
    case "de-DE":
      return `${total} Cookies synchronisiert (${domains.length} Domain(s): ${preview}${overflow})`;
    case "ja-JP":
      return `${total} 件の Cookie を同期済み（${domains.length} ドメイン: ${preview}${overflow}）`;
    case "ko-KR":
      return `쿠키 ${total}개 동기화됨 (${domains.length}개 도메인: ${preview}${overflow})`;
    case "pt-BR":
      return `${total} cookies sincronizados (${domains.length} domínio(s): ${preview}${overflow})`;
    default:
      return `${total} cookies synced (${domains.length} domain(s): ${preview}${overflow})`;
  }
}

interface ProviderProfileView {
  id: string;
  label: string;
  model: string;
  mode?: string;
  protocol?: string;
  baseUrl?: string;
  credentialMode?: string;
  availableModelCount: number;
  isActive: boolean;
  detail?: string;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

export function asString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function normalizeProviderBaseUrlDraft(value: string, protocol: ProviderProtocol | undefined): string {
  // Shared canonicalizer keeps the webview draft on the same base URL the host
  // will test and save (scheme defaults, paste-full endpoint collapsing).
  return normalizeProviderBaseUrl(value, protocol);
}

export function looksLikeProviderServiceAddress(value: string): boolean {
  return /^https?:\/\//i.test(value.trim()) || looksLikeSchemelessProviderUrl(value);
}

export function looksLikeProviderApiKeyToken(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || /\s|[/.:]/.test(trimmed)) {
    return false;
  }
  if (/^(?:sk|rk|pk|csk|gsk|xai|ghp|gho|key)[-_][A-Za-z0-9._-]{8,}$/i.test(trimmed)) {
    return true;
  }
  return /^[A-Za-z0-9_-]{20,}$/.test(trimmed);
}

export function providerConnectionLabelFromPaste(
  paste: ReturnType<typeof parseProviderConnectionPaste>,
): string {
  if (paste && isNewApiConnectionType(paste.connectionType)) {
    return "New API";
  }
  if (paste) {
    const host = paste.baseUrl.replace(/^https?:\/\//i, "").split(/[/:]/)[0];
    const label = host.replace(/^api\./i, "").split(".")[0].trim();
    if (label) {
      return `${label.charAt(0).toUpperCase()}${label.slice(1)} relay`;
    }
  }
  return "custom-openai-compatible";
}


export function providerConnectionTruthCopy(language: ComposerLanguage): ProviderConnectionTruthCopy {
  return providerConnectionTruthCopyTable[language] ?? providerConnectionTruthCopyTable["en-US"];
}

export function providerTemplateGroupLabel(
  language: ComposerLanguage,
  group: ProviderTemplateGroup,
): string {
  return providerTemplateGroupLabelTable[language][group];
}

export function providerDetailLabel(language: ComposerLanguage, key: ProviderDetailLabelKey): string {
  return providerDetailLabelTable[language]?.[key] ?? providerDetailLabelTable["en-US"][key];
}

export function providerBaseUrlGuidance(
  language: ComposerLanguage,
  protocol: ProviderProtocol | undefined,
  endpointHint: string,
): string {
  if (!protocol) {
    return settingsText(language, "先选择协议，再填写服务根地址。未知网关不会被默认成 OpenAI 兼容。", "Select a protocol before entering the service root. Unknown gateways are not assumed OpenAI-compatible.");
  }
  if (protocol === "gemini_generate_content") {
    switch (language) {
      case "zh-CN":
        return "填写 API 根地址，不要粘贴某个模型专用的 generateContent 请求地址。";
      case "es-ES":
        return "Introduce la raíz de la API, no una URL generateContent específica de un modelo.";
      case "fr-FR":
        return "Saisissez la racine de l'API, pas une URL generateContent propre à un modèle.";
      case "de-DE":
        return "Geben Sie die API-Stammadresse ein, nicht eine modellspezifische generateContent-URL.";
      case "ja-JP":
        return "モデル専用の generateContent URL ではなく、API のルート URL を入力してください。";
      case "ko-KR":
        return "모델별 generateContent URL이 아니라 API 루트 주소를 입력하세요.";
      case "pt-BR":
        return "Informe a raiz da API, não uma URL generateContent específica de um modelo.";
      default:
        return "Enter the API root, not a model-specific generateContent request URL.";
    }
  }

  switch (language) {
    case "zh-CN":
      return `填写服务根地址，不要包含 ${endpointHint}。Trainer 会自动补全请求路径。`;
    case "es-ES":
      return `Introduce la raíz del servicio. No incluyas ${endpointHint}; Trainer añade la ruta de la solicitud.`;
    case "fr-FR":
      return `Saisissez la racine du service. N'incluez pas ${endpointHint} : Trainer ajoute le chemin de la requête.`;
    case "de-DE":
      return `Geben Sie die Service-Stammadresse ein. ${endpointHint} nicht einschließen; Trainer ergänzt den Anfragepfad.`;
    case "ja-JP":
      return `サービスのルート URL を入力してください。${endpointHint} は含めません。Trainer がリクエストのパスを追加します。`;
    case "ko-KR":
      return `서비스 루트 주소를 입력하세요. ${endpointHint}는 포함하지 마세요. Trainer가 요청 경로를 추가합니다.`;
    case "pt-BR":
      return `Informe a raiz do serviço. Não inclua ${endpointHint}; o Trainer adiciona o caminho da solicitação.`;
    default:
      return `Enter the service root. Do not include ${endpointHint}; Trainer adds the request path.`;
  }
}

export function providerModelDiscoveryCopy(language: ComposerLanguage): {
  findModels: string;
  findModelsDetail: string;
  missingBaseUrl: string;
  missingApiKey: string;
  modelOptional: string;
  manualFallback: string;
} {
  return providerModelDiscoveryCopyTable[language] ?? providerModelDiscoveryCopyTable["en-US"];
}

export function providerModelPickerCopy(language: ComposerLanguage): {
  filterPlaceholder: string;
  filterLabel: string;
  noMatches: string;
  refreshListDetail: string;
  enterModelName: string;
  useTypedModel: (model: string) => string;
  moreMatchesHint: (count: number) => string;
  saveAndUseConnection: string;
  directModelPlaceholder: string;
  directModelHint: (actionLabel: string) => string;
  modelRequiredNote: string;
} {
  return providerModelPickerCopyTable[language] ?? providerModelPickerCopyTable["en-US"];
}

export function modelPolicyHint(
  language: ComposerLanguage,
  reason: "denied" | "not_allowed",
): string {
  const denied = reason === "denied";
  switch (language) {
    case "zh-CN":
      return denied
        ? "\u8fd9\u4e2a\u8fde\u63a5\u5df2\u505c\u7528\u8be5\u6a21\u578b\uff0c\u8bf7\u4ece\u5217\u8868\u91cc\u91cd\u65b0\u9009\u4e00\u4e2a\u3002"
        : "\u8be5\u6a21\u578b\u4e0d\u5728\u8fd9\u4e2a\u8fde\u63a5\u7684\u53ef\u7528\u8303\u56f4\u5185\uff0c\u8bf7\u4ece\u5217\u8868\u91cc\u91cd\u65b0\u9009\u4e00\u4e2a\u3002";
    case "es-ES":
      return denied
        ? "Este modelo esta desactivado para esta conexion. Elige uno de la lista."
        : "Este modelo no esta en la lista permitida de esta conexion. Elige uno de la lista.";
    case "fr-FR":
      return denied
        ? "Ce modele est desactive pour cette connexion. Choisissez-en un dans la liste."
        : "Ce modele ne fait pas partie de la liste autorisee pour cette connexion. Choisissez-en un dans la liste.";
    case "de-DE":
      return denied
        ? "Dieses Modell ist fuer diese Verbindung deaktiviert. Waehle eines aus der Liste."
        : "Dieses Modell ist fuer diese Verbindung nicht freigegeben. Waehle eines aus der Liste.";
    case "ja-JP":
      return denied
        ? "\u3053\u306e\u63a5\u7d9a\u3067\u306f\u3053\u306e\u30e2\u30c7\u30eb\u306f\u4f7f\u3048\u307e\u305b\u3093\u3002\u4e00\u89a7\u304b\u3089\u9078\u3073\u76f4\u3057\u3066\u304f\u3060\u3055\u3044\u3002"
        : "\u3053\u306e\u30e2\u30c7\u30eb\u306f\u3053\u306e\u63a5\u7d9a\u306e\u4f7f\u7528\u7bc4\u56f2\u306b\u542b\u307e\u308c\u3066\u3044\u307e\u305b\u3093\u3002\u4e00\u89a7\u304b\u3089\u9078\u3073\u76f4\u3057\u3066\u304f\u3060\u3055\u3044\u3002";
    case "ko-KR":
      return denied
        ? "\uc774 \uc5f0\uacb0\uc5d0\uc11c\ub294 \uc774 \ubaa8\ub378\uc744 \uc0ac\uc6a9\ud560 \uc218 \uc5c6\uc2b5\ub2c8\ub2e4. \ubaa9\ub85d\uc5d0\uc11c \ub2e4\uc2dc \uc120\ud0dd\ud558\uc138\uc694."
        : "\uc774 \ubaa8\ub378\uc740 \uc774 \uc5f0\uacb0\uc758 \uc0ac\uc6a9 \ubc94\uc704\uc5d0 \ud3ec\ud568\ub418\uc9c0 \uc54a\uc2b5\ub2c8\ub2e4. \ubaa9\ub85d\uc5d0\uc11c \ub2e4\uc2dc \uc120\ud0dd\ud558\uc138\uc694.";
    case "pt-BR":
      return denied
        ? "Este modelo esta desativado para esta conexao. Escolha um da lista."
        : "Este modelo nao esta na lista permitida desta conexao. Escolha um da lista.";
    default:
      return denied
        ? "This connection has turned off that model. Choose one from the list."
        : "That model is outside this connection's allowed list. Choose one from the list.";
  }
}


export function normalizeComparablePath(value: string | undefined | null): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    return undefined;
  }
  return trimmed.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function normalizeProviderProfileView(
  value: unknown,
  activeProfileId?: string,
): ProviderProfileView | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  const id = asString(record.id);
  if (!id) {
    return undefined;
  }

  const label = asString(record.label) ?? asString(record.name) ?? id;
  const model = asString(record.model) ?? "";
  const protocol = asString(record.protocol);
  const mode = asString(record.mode);
  const baseUrl = asString(record.baseUrl);
  const credentialMode = asString(record.credentialMode);
  const availableModels = asStringArray(record.availableModels);
  const contextWindowTokens = asNumber(record.contextWindowTokens);
  const maxOutputTokens = asNumber(record.maxOutputTokens);
  const detail = compactSummaryValue(
    [
      protocol,
      mode,
      baseUrl,
      credentialMode,
      availableModels.length > 0 ? `${availableModels.length} models` : undefined,
      contextWindowTokens ? `ctx ${contextWindowTokens}` : undefined,
      maxOutputTokens ? `out ${maxOutputTokens}` : undefined,
    ].filter(Boolean) as string[],
    "",
  );

  return {
    id,
    label,
    model,
    mode,
    protocol,
    baseUrl,
    credentialMode,
    availableModelCount: availableModels.length,
    isActive: activeProfileId ? activeProfileId === id : false,
    detail: detail || undefined,
  };
}

export function normalizeProviderProfileViews(provider: ProviderConfigView): ProviderProfileView[] {
  const activeProfileId = provider.configured ? provider.profileId?.trim() : undefined;
  const profileRecords = provider.providerProfiles ?? [];
  const normalized = profileRecords
    .map((profile) => normalizeProviderProfileView(profile, activeProfileId))
    .filter((profile): profile is ProviderProfileView => Boolean(profile));

  if (normalized.length > 0) {
    const activeIndex = normalized.findIndex((profile) => profile.isActive);
    if (activeIndex > 0) {
      const [activeProfile] = normalized.splice(activeIndex, 1);
      if (activeProfile) {
        normalized.unshift(activeProfile);
      }
    }
    return normalized;
  }

  if (!provider.configured) {
    return normalized;
  }

  const fallback = normalizeProviderProfileView(
    {
      id: activeProfileId ?? provider.name ?? "provider",
      label: provider.profileLabel ?? provider.name,
      model: provider.resolvedModel ?? provider.model,
      mode: provider.profileMode,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      credentialMode: provider.credentialMode,
      availableModels: provider.availableModels,
    },
    activeProfileId,
  );
  return fallback ? [fallback] : [];
}

export interface ProviderDraft {
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  model: string;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  modelTokenLimits?: Record<string, ProviderModelTokenLimit>;
  credentialMode?: ProviderConfigView["credentialMode"];
  ignoreSystemProxy?: boolean;
  catalogModels?: string[];
  allowedModels?: string[];
  deniedModels?: string[];
  embeddingModel?: string;
  catalogSource?: ProviderConfigView["catalogSource"];
  cacheTtlSeconds?: number;
  requestDefaults?: Record<string, unknown>;
  thinkingConfig?: ProviderThinkingConfig;
  capabilities?: CapabilityFlags;
  apiKey: string;
}

export interface SettingsActionFeedback {
  actionKind?: string;
  tone: "pass" | "fail" | "pending";
  title: string;
  detail?: string;
}

export interface SettingsSectionStatus {
  saveState: SaveState;
  effectiveValue: string;
  savedValue?: string;
  editingValue?: string;
  note?: string;
  feedback?: SettingsActionFeedback;
}

export interface CoachSettingsLabels {
  eyebrow: string;
  title: string;
  intro: string;
  setupSection: string;
  setupTitleReady: string;
  setupTitleBlocked: string;
  setupDetailReady: string;
  setupDetailBlocked: string;
  setupAction: string;
  interfaceSection: string;
  coachSection: string;
  modelSection: string;
  theme: string;
  language: string;
  answerMode: string;
  teachingStyle: string;
  followCurrentFile: string;
  contextMode: string;
  currentFile: string;
  selection: string;
  diagnostics: string;
  relatedFiles: string;
  provider: string;
  protocol: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  apiKeySaved: string;
  apiKeyMissing: string;
  configured: string;
  notConfigured: string;
  save: string;
  saveCoachDefaults: string;
  test: string;
  clear: string;
  openConfig: string;
  system: string;
  light: string;
  dark: string;
  auto: string;
  coachFirst: string;
  balanced: string;
  direct: string;
  teachingGuided: string;
  teachingConceptFirst: string;
  teachingHandsOn: string;
  teachingChallenging: string;
  on: string;
  off: string;
  focused: string;
  balancedContext: string;
  fullContext: string;
  connectionDetails: string;
  longTermMemory: string;
  memoryScope: string;
  memoryScopeProject: string;
  memoryScopePersonal: string;
  memoryScopeSession: string;
  rememberDecisions: string;
  rememberPatterns: string;
  rememberResources: string;
  workingSet: string;
  workingSetFocused: string;
  workingSetBalanced: string;
  workingSetBroad: string;
  memoryPreview: string;
  memoryPreviewEmpty: string;
  reviewRhythm: string;
  nextReview: string;
  coachState: string;
  teachingSignal: string;
  configFileNote: string;
  contextSection: string;
  memoryRuntime: string;
  memoryRuntimeDetail: string;
  advancedSection: string;
  advancedIntro: string;
  reviewRhythmPace: string;
  reviewRhythmReminder: string;
  reviewStrategy: string;
  systemActions: string;
  refreshMemory: string;
  resetDefaults: string;
  modelTools: string;
  defaultsHint: string;
  contextHint: string;
  modelHint: string;
  thinking: string;
  thinkingDetail: string;
  thinkingOff: string;
  thinkingAuto: string;
  thinkingOn: string;
  thinkingAdvanced: string;
  thinkingEffort: string;
  thinkingBudget: string;
  thinkingUnsupported: string;
  thinkingOpenAiEffort: string;
  thinkingAnthropicBudget: string;
  thinkingGeminiConfig: string;
  thinkingMiniMaxDisabled: string;
  availableModels: string;
  detectedModel: string;
  modelFetchLoading: string;
  modelFetchEmpty: string;
  refreshModels: string;
  modelCache: string;
  modelCacheSource: string;
  modelCacheFetchedAt: string;
  modelCacheExpiresAt: string;
  modelCacheStatus: string;
  modelCacheError: string;
  modelCacheSourceLive: string;
  modelCacheSourceCache: string;
  modelCacheStatusFresh: string;
  modelCacheStatusExpired: string;
  modelCacheStatusUnknown: string;
  modelCacheStatusLoading: string;
  modelCacheStatusError: string;
  runtimeSection: string;
  runtimeHint: string;
  memoryStrategy: string;
  memoryStrategyHint: string;
  reviewStrategyHint: string;
  contextCurrentFileHint: string;
  contextSelectionHint: string;
  contextDiagnosticsHint: string;
  contextRelatedFilesHint: string;
  memoryScopeRuntimeProject: string;
  memoryScopeRuntimePersonal: string;
  memoryScopeRuntimeSession: string;
  memoryScopeProjectHint: string;
  memoryScopePersonalHint: string;
  memoryScopeSessionHint: string;
  workingSetFocusedHint: string;
  workingSetBalancedHint: string;
  workingSetBroadHint: string;
  reviewCadenceLightHint: string;
  reviewCadenceSteadyHint: string;
  reviewCadenceActiveHint: string;
  reviewReminderDueHint: string;
  reviewReminderAheadHint: string;
  reviewReminderDigestHint: string;
  savedState: string;
  unsavedState: string;
  emptyState: string;
  effectiveNow: string;
  savedInWorkspace: string;
  editingDraft: string;
  currentWorkspace: string;
  refreshWorkspaceAuthority: string;
  workspaceAuthorityEmpty: string;
  workspaceDataArea: string;
  workspaceDataUnderRoot: string;
  workspaceDataInAppFolder: string;
  workspaceDataMoveUnderRoot: string;
  workspaceAdvanced: string;
  addedProjects: string;
  addedProjectsEmpty: string;
  addedProjectsCurrent: string;
  addedProjectsBrowse: string;
  projectRemove: string;
  projectRemoveNote: string;
  managedDataFolder: string;
  managedDataFolderHint: string;
  managedDataFolderRecommended: string;
  managedDataFolderCustom: string;
  managedDataFolderChoose: string;
  managedDataFolderReset: string;
  managedDataFolderFallbackNote: string;
  localThemeNote: string;
  workspaceSaveNote: string;
  providerRuntimeNote: string;
  latestAction: string;
  lastTest: string;
  lastTestNever: string;
  lastTestPassed: string;
  lastTestFailed: string;
  lastTestNeedsSetup: string;
}

/**
 * App-facing Settings boundary (props-debt round: settings shell).
 *
 * App keeps only what it genuinely owns at this boundary: the session chrome
 * it renders itself (`skillSharing`, `sectionRequest`), the capability verdict
 * and image-input state scoped to App's provider-test clock, the per-section
 * action status derived from App's settings action state, and the callbacks
 * closing over App-local state (preview session, settings actions, the
 * debounced coach-settings persist).
 *
 * Everything else this view used to receive as props is now derived inside the
 * shell below: workspace/session facts (`workspaceId`, `workspaceAuthority`,
 * `workspaceTrustState`) through `useCoachSettingsHostFacts` — the same pure
 * expressions App applies — the coach-chrome summary strings through the same
 * shared label helpers, and the connection draft/speed-test/focus state through
 * the App-published provider-connection context (one controller instance, so
 * the unsaved draft survives Settings unmounts exactly as before).
 */
export interface CoachSettingsViewProps {
  /** Deep-linked section request (App-owned settings state). */
  sectionRequest?: { category: SettingsSectionId; requestId: number; skillTrigger?: string };
  /** App-rendered skill-sharing chrome (App JSX, guard-pinned). */
  skillSharing?: ReactNode;
  /** Capability verdict scoped to App's provider-test clock (App-shared). */
  capabilityVerdict: TrainerCapabilityVerdict;
  providerImageInputState?: ProviderImageInputState;
  /** App-derived coach state summary (shared with App's own rail). */
  coachStateSummary?: ReactNode;
  /** App-derived review rhythm summary (shared with App's plan rail). */
  reviewRhythmSummary?: string;
  /** Per-section action status derived from App's settings action state. */
  providerStatus?: SettingsSectionStatus;
  coachDefaultsStatus?: SettingsSectionStatus;
  workspaceControlStatus?: SettingsSectionStatus;
  providerSaveBusy?: boolean;
  companionInstallState?: import("../../../../../shared/src/companionInstallState").CompanionInstallState;
  /**
   * App-owned debounced persist trigger for the layout knobs the view flips
   * through useCoachSettingsViewState (the old `autosaving(...)` wrappers).
   */
  onCoachSettingsMutated?: () => void;
  onSaveCoachSettings?: () => void;
  onSaveProvider?: () => void;
  onSaveProviderProfile?: () => void;
  onUseProviderTemplateLabel?: (templateLabel: string) => void;
  onRefreshProviderProfiles?: () => void;
  onSwitchProviderProfile?: (profileId: string) => void;
  onRefreshProviderModels?: () => void;
  onTestProvider?: () => void;
  onCancelProviderTest?: () => void;
  onRestartSidecar?: () => void;
  onClearProvider?: () => void;
  onOpenConfig?: () => void;
  onResetDefaults?: () => void;
}

/**
 * Full sheet contract (renamed from the former single `CoachSettingsViewProps`):
 * the shell below resolves the sunk values and hands the sheet the exact same
 * fields as before, so the sheet body is untouched.
 */
export interface CoachSettingsViewSheetProps {
  workspaceId?: string;
  capabilityVerdict: TrainerCapabilityVerdict;
  providerImageInputState?: ProviderImageInputState;
  providerDraft: ProviderDraft;
  coachStateSummary?: ReactNode;
  coachSignal?: string;
  reviewRhythmSummary?: string;
  nextReviewDue?: string;
  workspaceAuthority?: WorkspaceAuthority | null;
  /** Live host/sidecar trust; leftover-not-live must pass undefined → unknown, never invent Ready. */
  workspaceTrustState?: WorkspaceTrustState | string | null;
  className?: string;
  labels?: Partial<CoachSettingsLabels>;
  onProviderDraftChange: (patch: Partial<ProviderDraft>) => void;
  onResetProviderDraft?: () => void;
  providerStatus?: SettingsSectionStatus;
  coachDefaultsStatus?: SettingsSectionStatus;
  workspaceControlStatus?: SettingsSectionStatus;
  companionInstallState?: import("../../../../../shared/src/companionInstallState").CompanionInstallState;
  providerApiKeyFocusRequest?: number;
  sectionRequest?: { category: SettingsSectionId; requestId: number; skillTrigger?: string };
  skillSharing?: ReactNode;
  /**
   * App-owned debounced persist trigger for the layout knobs the view flips
   * through useCoachSettingsViewState (the old `autosaving(...)` wrappers).
   */
  onCoachSettingsMutated?: () => void;
  onSaveCoachSettings?: () => void;
  onSaveProvider?: () => void;
  onSaveProviderProfile?: () => void;
  providerSpeedTestResults?: ProviderEndpointSpeedTestResult[];
  providerSpeedTestPending?: boolean;
  providerSaveBusy?: boolean;
  onSpeedTestEndpoints?: (urls: string[]) => void;
  onUseProviderTemplateLabel?: (templateLabel: string) => void;
  onRefreshProviderProfiles?: () => void;
  onSwitchProviderProfile?: (profileId: string) => void;
  onRefreshProviderModels?: () => void;
  onTestProvider?: () => void;
  onCancelProviderTest?: () => void;
  onRestartSidecar?: () => void;
  onClearProvider?: () => void;
  onOpenConfig?: () => void;
  onResetDefaults?: () => void;
}

export function localizedSettingsLabels(language: ComposerLanguage): Partial<CoachSettingsLabels> {
  const copy = resolveWorkbenchCopy(language);
  const firstScreenRows = firstScreenRowLabels[language] ?? firstScreenRowLabels["en-US"];
  return {
    // §十五: labels the shared workbench copy does not cover, in eight languages.
    ...extraLocalizedSettingsLabels[language],
    eyebrow: copy.settings,
    title: `Trainer ${copy.settings}`,
    setupSection: copy.settingsSetupSection,
    setupTitleReady: copy.settingsSetupTitleReady,
    setupTitleBlocked: copy.settingsSetupTitleBlocked,
    setupDetailReady: copy.settingsSetupDetailReady,
    setupDetailBlocked: copy.settingsSetupDetailBlocked,
    setupAction: copy.settingsSetupAction,
    interfaceSection: firstScreenRows.interfaceSection,
    coachSection: firstScreenRows.coachSection,
    modelSection: copy.settingsModelSection,
    theme: copy.theme,
    language: copy.language,
    answerMode: copy.answerMode,
    teachingStyle: copy.teachingStyle,
    followCurrentFile: copy.settingsFollowCurrentFile,
    contextMode: copy.settingsContextMode,
    currentFile: copy.settingsCurrentFile,
    selection: copy.selection,
    diagnostics: copy.diagnostics,
    relatedFiles: copy.relatedFiles,
    provider: copy.provider,
    protocol: copy.protocol,
    baseUrl: copy.baseUrl,
    model: copy.chatModel,
    apiKey: copy.apiKey,
    apiKeySaved: copy.apiKeySaved,
    apiKeyMissing: copy.apiKeyMissing,
    configured: copy.configured,
    notConfigured: copy.notConfigured,
    save: copy.saveProvider,
    saveCoachDefaults: copy.settingsSaveCoachDefaults,
    test: copy.testProvider,
    clear: copy.clearProvider,
    openConfig: copy.openConfigFile,
    system: copy.system,
    light: copy.light,
    dark: copy.dark,
    coachFirst: copy.coachFirst,
    balanced: copy.balanced,
    direct: copy.direct,
    teachingGuided: copy.teachingGuided,
    teachingConceptFirst: copy.teachingConceptFirst,
    teachingHandsOn: copy.teachingHandsOn,
    teachingChallenging: copy.teachingChallenging,
    focused: copy.settingsFocused,
    balancedContext: copy.settingsBalancedContext,
    fullContext: copy.settingsFullContext,
    connectionDetails: firstScreenRows.connectionDetails,
    longTermMemory: copy.settingsLongTermMemory,
    memoryScope: copy.settingsMemoryScope,
    memoryScopeProject: copy.settingsMemoryScopeProject,
    memoryScopePersonal: copy.settingsMemoryScopePersonal,
    memoryScopeSession: copy.settingsMemoryScopeSession,
    rememberDecisions: copy.settingsRememberDecisions,
    rememberPatterns: copy.settingsRememberPatterns,
    rememberResources: copy.settingsRememberResources,
    workingSet: copy.settingsWorkingSet,
    workingSetFocused: copy.settingsWorkingSetFocused,
    workingSetBalanced: copy.settingsWorkingSetBalanced,
    workingSetBroad: copy.settingsWorkingSetBroad,
    memoryPreview: copy.settingsMemoryPreview,
    memoryPreviewEmpty: copy.settingsMemoryPreviewEmpty,
    teachingSignal: copy.settingsTeachingSignal,
    configFileNote: copy.settingsConfigFileNote,
    contextSection: copy.settingsContextSection,
    memoryRuntime: copy.settingsMemoryRuntime,
    memoryRuntimeDetail: copy.settingsMemoryRuntimeDetail,
    advancedSection: copy.settingsAdvancedSection,
    advancedIntro: copy.settingsAdvancedIntro,
    reviewRhythmPace: copy.settingsReviewRhythmPace,
    reviewRhythmReminder: copy.settingsReviewRhythmReminder,
    reviewStrategy: copy.settingsReviewStrategy,
    systemActions: copy.settingsSystemActions,
    refreshMemory: copy.settingsRefreshMemory,
    resetDefaults: copy.settingsResetDefaults,
    modelTools: copy.settingsModelTools,
    defaultsHint: copy.settingsDefaultsHint,
    contextHint: copy.settingsContextHint,
    modelHint: copy.settingsModelHint,
    thinking: copy.settingsThinking,
    thinkingDetail: copy.settingsThinkingDetail,
    thinkingOff: copy.settingsThinkingOff,
    thinkingAuto: copy.settingsThinkingAuto,
    thinkingOn: copy.settingsThinkingOn,
    thinkingAdvanced: copy.settingsThinkingAdvanced,
    thinkingEffort: copy.settingsThinkingEffort,
    thinkingBudget: copy.settingsThinkingBudget,
    thinkingUnsupported: copy.settingsThinkingUnsupported,
    thinkingOpenAiEffort: copy.settingsThinkingOpenAiEffort,
    thinkingAnthropicBudget: copy.settingsThinkingAnthropicBudget,
    thinkingGeminiConfig: copy.settingsThinkingGeminiConfig,
    thinkingMiniMaxDisabled: copy.settingsThinkingMiniMaxDisabled,
    availableModels: copy.settingsAvailableModels,
    detectedModel: copy.settingsDetectedModel,
    modelFetchLoading: copy.settingsModelFetchLoading,
    modelFetchEmpty: copy.settingsModelFetchEmpty,
    refreshModels: copy.settingsRefreshModels,
    modelCache: copy.settingsModelCache,
    modelCacheSource: copy.settingsModelCacheSource,
    modelCacheFetchedAt: copy.settingsModelCacheFetchedAt,
    modelCacheExpiresAt: copy.settingsModelCacheExpiresAt,
    modelCacheStatus: copy.settingsModelCacheStatus,
    modelCacheError: copy.settingsModelCacheError,
    modelCacheSourceLive: copy.settingsModelCacheSourceLive,
    modelCacheSourceCache: copy.settingsModelCacheSourceCache,
    modelCacheStatusFresh: copy.settingsModelCacheStatusFresh,
    modelCacheStatusExpired: copy.settingsModelCacheStatusExpired,
    modelCacheStatusUnknown: copy.settingsModelCacheStatusUnknown,
    modelCacheStatusLoading: copy.settingsModelCacheStatusLoading,
    modelCacheStatusError: copy.settingsModelCacheStatusError,
    runtimeSection: copy.settingsRuntimeSection,
    runtimeHint: copy.settingsRuntimeHint,
    memoryStrategy: copy.settingsMemoryStrategy,
    memoryStrategyHint: copy.settingsMemoryStrategyHint,
    reviewStrategyHint: copy.settingsReviewStrategyHint,
    contextCurrentFileHint: copy.settingsContextCurrentFileHint,
    contextSelectionHint: copy.settingsContextSelectionHint,
    contextDiagnosticsHint: copy.settingsContextDiagnosticsHint,
    contextRelatedFilesHint: copy.settingsContextRelatedFilesHint,
    memoryScopeRuntimeProject: copy.settingsMemoryScopeRuntimeProject,
    memoryScopeRuntimePersonal: copy.settingsMemoryScopeRuntimePersonal,
    memoryScopeRuntimeSession: copy.settingsMemoryScopeRuntimeSession,
    memoryScopeProjectHint: copy.settingsMemoryScopeProjectHint,
    memoryScopePersonalHint: copy.settingsMemoryScopePersonalHint,
    memoryScopeSessionHint: copy.settingsMemoryScopeSessionHint,
    workingSetFocusedHint: copy.settingsWorkingSetFocusedHint,
    workingSetBalancedHint: copy.settingsWorkingSetBalancedHint,
    workingSetBroadHint: copy.settingsWorkingSetBroadHint,
    reviewCadenceLightHint: copy.settingsReviewCadenceLightHint,
    reviewCadenceSteadyHint: copy.settingsReviewCadenceSteadyHint,
    reviewCadenceActiveHint: copy.settingsReviewCadenceActiveHint,
    reviewReminderDueHint: copy.settingsReviewReminderDueHint,
    reviewReminderAheadHint: copy.settingsReviewReminderAheadHint,
    reviewReminderDigestHint: copy.settingsReviewReminderDigestHint,
    savedState: copy.settingsSavedState,
    unsavedState: copy.settingsUnsavedState,
    emptyState: copy.settingsEmptyState,
    effectiveNow: copy.settingsEffectiveNow,
    savedInWorkspace: copy.settingsSavedInWorkspace,
    editingDraft: copy.settingsEditingDraft,
    currentWorkspace: copy.settingsCurrentWorkspace,
    refreshWorkspaceAuthority: copy.refreshWorkspaceAuthority,
    localThemeNote: copy.settingsLocalThemeNote,
    workspaceSaveNote: copy.settingsWorkspaceSaveNote,
    providerRuntimeNote: copy.settingsProviderRuntimeNote,
    latestAction: copy.settingsLatestAction,
    lastTest: copy.settingsLastTest,
    lastTestNever: copy.settingsLastTestNever,
    lastTestPassed: copy.settingsLastTestPassed,
    lastTestFailed: copy.settingsLastTestFailed,
    lastTestNeedsSetup: copy.settingsLastTestNeedsSetup,
  };
}

export function settingsPhrase(language: ComposerLanguage, key: SettingsPhraseKey): string {
  return settingsPhraseTable[language][key] ?? settingsPhraseTable["en-US"][key];
}

export function settingsSupportPhrase(language: ComposerLanguage, key: SettingsSupportPhraseKey): string {
  return settingsSupportPhraseTable[language][key] ?? settingsSupportPhraseTable["en-US"][key];
}

export function settingsStatusPhrase(language: ComposerLanguage, key: SettingsStatusPhraseKey): string {
  return settingsStatusPhraseTable[language][key] ?? settingsStatusPhraseTable["en-US"][key];
}



export function stringifyNode(value: ReactNode): string | undefined {
  if (typeof value === "string" || typeof value === "number") {
    const text = `${value}`.trim();
    return text.length ? text : undefined;
  }
  return undefined;
}

export function compactSummaryValue(rows: string[], fallback: string): string {
  const seen = new Set<string>();
  const normalizedRows = rows.filter((row) => {
    const key = row.trim().toLowerCase();
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
  return normalizedRows.length > 0 ? normalizedRows.join(" · ") : fallback;
}

export function shortenSummary(value: string, limit = 88): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

export function adaptiveBehaviorLabel(
  language: ComposerLanguage,
  kind: "both" | "answer" | "teaching",
): string {
  switch (language) {
    case "zh-CN":
      return kind === "both"
        ? "\u81EA\u9002\u5E94"
        : kind === "answer"
          ? "\u81EA\u9002\u5E94\u53CD\u9988"
          : "\u81EA\u9002\u5E94\u6559\u5B66";
    case "es-ES":
      return kind === "both"
        ? "Adaptativo"
        : kind === "answer"
          ? "Respuesta adaptativa"
          : "Ense\u00F1anza adaptativa";
    case "fr-FR":
      return kind === "both"
        ? "Adaptatif"
        : kind === "answer"
          ? "R\u00E9ponse adaptative"
          : "Enseignement adaptatif";
    case "de-DE":
      return kind === "both"
        ? "Adaptiv"
        : kind === "answer"
          ? "Adaptive Antwort"
          : "Adaptives Coaching";
    case "ja-JP":
      return kind === "both"
        ? "\u81EA\u52D5\u8ABF\u6574"
        : kind === "answer"
          ? "\u5FDC\u7B54\u3092\u81EA\u52D5\u8ABF\u6574"
          : "\u6559\u3048\u65B9\u3092\u81EA\u52D5\u8ABF\u6574";
    case "ko-KR":
      return kind === "both"
        ? "\uC790\uB3D9 \uC870\uC815"
        : kind === "answer"
          ? "\uC751\uB2F5 \uC790\uB3D9 \uC870\uC815"
          : "\uCF54\uCE6D \uBC29\uC2DD \uC790\uB3D9 \uC870\uC815";
    case "pt-BR":
      return kind === "both"
        ? "Adaptativo"
        : kind === "answer"
          ? "Resposta adaptativa"
          : "Ensino adaptativo";
    default:
      return kind === "both"
        ? "Adaptive"
        : kind === "answer"
          ? "Adaptive answer"
          : "Adaptive teaching";
  }
}

export function formatTokenValue(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return "-";
  }
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

function formatProbeCostValue(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return "-";
  }
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 }).format(value);
}

/**
 * §二十一: probe usage detail from provider-reported numbers only. Each part
 * stays hidden when the provider did not report it — nothing is estimated.
 */
export function describeProbeUsageDetail(
  usage: ProviderProbeUsage | undefined,
  language: ComposerLanguage,
): string | undefined {
  if (!usage) {
    return undefined;
  }
  const parts: string[] = [];
  if (
    typeof usage.totalTokens === "number" &&
    Number.isFinite(usage.totalTokens) &&
    usage.totalTokens > 0
  ) {
    parts.push(`${formatTokenValue(usage.totalTokens)} tokens`);
  }
  if (typeof usage.totalCost === "number" && Number.isFinite(usage.totalCost)) {
    parts.push(`${settingsPhrase(language, "probeCost")} ${formatProbeCostValue(usage.totalCost)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function formatDurationSeconds(value: number | undefined): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  if (value % 86400 === 0) {
    return `${value / 86400}d`;
  }
  if (value % 3600 === 0) {
    return `${value / 3600}h`;
  }
  if (value % 60 === 0) {
    return `${value / 60}m`;
  }
  return `${value}s`;
}

export function summarizeProviderRequestDefaults(value: unknown): string | undefined {
  const record = asRecord(value);
  if (!record) {
    return undefined;
  }

  const entries: string[] = [];
  const visit = (node: Record<string, unknown>, prefix = "") => {
    for (const [key, child] of Object.entries(node)) {
      if (entries.length >= 4) {
        return;
      }
      const nextKey = prefix ? `${prefix}.${key}` : key;
      if (Array.isArray(child)) {
        if (child.length > 0) {
          entries.push(`${nextKey}[]`);
        }
        continue;
      }
      if (child && typeof child === "object") {
        visit(child as Record<string, unknown>, nextKey);
        continue;
      }
      if (typeof child === "string" && child.trim()) {
        entries.push(`${nextKey}=${child.trim()}`);
        continue;
      }
      if (typeof child === "number" || typeof child === "boolean") {
        entries.push(`${nextKey}=${String(child)}`);
      }
    }
  };

  visit(record);
  return entries.length > 0 ? entries.join(" · ") : undefined;
}

export function formatDraftStringList(value: string[] | undefined): string {
  return (value ?? []).join(", ");
}

export function parseDraftStringList(value: string): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const rawPart of value.split(/[\n,]+/g)) {
    const part = rawPart.trim();
    const key = part.toLowerCase();
    if (!part || seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push(part);
  }
  return normalized;
}

export function mergeDraftStringList(...groups: Array<string[] | string | undefined>): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const group of groups) {
    const values = Array.isArray(group) ? group : [group];
    for (const rawValue of values) {
      const value = typeof rawValue === "string" ? rawValue.trim() : "";
      const key = value.toLowerCase();
      if (!value || seen.has(key)) {
        continue;
      }
      seen.add(key);
      normalized.push(value);
    }
  }

  return normalized;
}

export function stringArrayKey(value: string[] | undefined): string {
  return JSON.stringify(
    (value ?? [])
      .map((entry) => entry.trim())
      .filter(Boolean),
  );
}

function canonicalJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalJsonValue);
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    const sorted: Record<string, unknown> = {};
    for (const [key, item] of entries) {
      sorted[key] = canonicalJsonValue(item);
    }
    return sorted;
  }
  return value;
}

export function requestDefaultsKey(value: unknown): string {
  try {
    return JSON.stringify(canonicalJsonValue(asRecord(value) ?? {}));
  } catch {
    return "{}";
  }
}

export function providerCapabilitiesKey(value: Partial<CapabilityFlags> | undefined): string {
  return JSON.stringify([
    Boolean(value?.chat),
    Boolean(value?.responses),
    Boolean(value?.vision),
    Boolean(value?.embeddings),
    Boolean(value?.tools),
    Boolean(value?.jsonSchema),
    Boolean(value?.streaming),
    Boolean(value?.structuredOutput),
    Boolean(value?.thinking),
  ]);
}

export function formatRequestDefaultsDraft(value: unknown): string {
  return JSON.stringify(asRecord(value) ?? {}, null, 2);
}

export function parsePositiveIntegerInput(value: string): number | undefined {
  const normalized = value.trim();
  const parsed = Number.parseInt(normalized, 10);
  return normalized.length > 0 && Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

export function formatTimestamp(value: string | undefined, language: ComposerLanguage): string {
  if (!value) {
    return settingsPhrase(language, "notRecorded");
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(language, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function toolsVerificationCopy(language: ComposerLanguage): ToolsVerificationCopy {
  return toolsVerificationCopyTable[language] ?? toolsVerificationCopyTable["en-US"];
}

export function describeToolsVerificationFact(input: {
  language: ComposerLanguage;
  configured: boolean;
  draftChanged: boolean;
  testReady: boolean;
  lastTest: ProviderConfigView["lastTestResult"] | undefined;
}): {
  value: string;
  tone: "connected" | "pending" | "warn" | "offline";
  detail: string;
} {
  const { language, configured, draftChanged, testReady, lastTest } = input;
  const copy = toolsVerificationCopy(language);

  if (draftChanged) {
    return {
      value: copy.notVerified,
      tone: "pending",
      detail: copy.needsVerification,
    };
  }

  if (!configured) {
    return {
      value: copy.notVerified,
      tone: "offline",
      detail: copy.needsVerification,
    };
  }

  if (!lastTest || !testReady || lastTest.ok !== true || (lastTest.protocol && !settingsProtocolIsKnown(lastTest.protocol))) {
    return {
      value: copy.notVerified,
      tone: "pending",
      detail: copy.needsVerification,
    };
  }

  const toolsEvidence = lastTest.capabilityEvidence?.find(
    (entry) => entry.name.trim().toLowerCase() === "tools",
  );
  const toolsVerified =
    lastTest.toolsReady === true &&
    lastTest.toolProbeStatus === "verified" &&
    toolsEvidence?.state === "verified" &&
    toolsEvidence.observed === true;

  if (toolsVerified) {
    return {
      value: copy.verified,
      tone: "connected",
      detail: copy.verifiedDetail,
    };
  }

  if (toolsEvidence?.state === "unsupported" && toolsEvidence.observed === false) {
    return {
      value: copy.notSupported,
      tone: "warn",
      detail: copy.unsupportedDetail,
    };
  }

  if (toolsEvidence?.state === "disabled") {
    return {
      value: copy.notVerified,
      tone: "pending",
      detail: copy.disabledDetail,
    };
  }

  return {
    value: copy.notVerified,
    tone: "pending",
    detail: copy.needsVerification,
  };
}

export function streamingVerificationCopy(language: ComposerLanguage): ToolsVerificationCopy {
  return streamingVerificationCopyTable[language] ?? streamingVerificationCopyTable["en-US"];
}

export function describeStreamingVerificationFact(input: {
  language: ComposerLanguage;
  configured: boolean;
  draftChanged: boolean;
  testReady: boolean;
  lastTest: ProviderConfigView["lastTestResult"] | undefined;
}): {
  value: string;
  tone: "connected" | "pending" | "warn" | "offline";
  detail: string;
} {
  const { language, configured, draftChanged, testReady, lastTest } = input;
  const copy = streamingVerificationCopy(language);

  if (draftChanged || !configured || !lastTest || !testReady || lastTest.ok !== true || (lastTest.protocol && !settingsProtocolIsKnown(lastTest.protocol))) {
    return {
      value: copy.notVerified,
      tone: draftChanged || configured ? "pending" : "offline",
      detail: copy.needsVerification,
    };
  }

  const streamingEvidence = lastTest.capabilityEvidence?.find((entry) => {
    const name = entry.name.trim().toLowerCase();
    return name === "streaming" || name === "stream";
  });
  const streamingVerified = streamingProbeIsVerified(lastTest);

  if (streamingVerified) {
    return {
      value: copy.verified,
      tone: "connected",
      detail: copy.verifiedDetail,
    };
  }

  if (streamingEvidence?.state === "unsupported" && streamingEvidence.observed === false) {
    return {
      value: copy.notSupported,
      tone: "warn",
      detail: copy.unsupportedDetail,
    };
  }

  if (streamingEvidence?.state === "disabled") {
    return {
      value: copy.notVerified,
      tone: "pending",
      detail: copy.disabledDetail,
    };
  }

  return {
    value: copy.notVerified,
    tone: "pending",
    detail: copy.needsVerification,
  };
}

export function streamingProbeIsVerified(
  lastTest: ProviderConfigView["lastTestResult"] | undefined,
): boolean {
  const streamingEvidence = lastTest?.capabilityEvidence?.find((entry) => {
    const name = entry.name.trim().toLowerCase();
    return name === "streaming" || name === "stream";
  });

  return (
    lastTest?.ok === true &&
    lastTest.streamingReady === true &&
    lastTest.streamProbeStatus === "verified" &&
    streamingEvidence?.state === "verified" &&
    streamingEvidence.observed === true
  );
}

export function thinkingVerificationCopy(language: ComposerLanguage): {
  label: string;
  verified: string;
  notVerified: string;
  needsVerification: string;
  verifiedDetail: string;
  disabledDetail: string;
} {
    return {
    label: settingsText(language, "思考", "Thinking"),
    verified: settingsText(language, "已验证", "Verified"),
    notVerified: settingsText(language, "未验证", "Not verified"),
    needsVerification: settingsText(language, "先测试连接。MiniMax 只用 extra_body.thinking，未验证前不会发送 enabled。", "Test this connection first. MiniMax uses extra_body.thinking; enabled is not sent without live evidence."),
    verifiedDetail: settingsText(language, "最近一次测试观察到了原生思考字段。", "The last test observed the native thinking field."),
    disabledDetail: settingsText(language, "当前请求会发送 thinking.type=disabled，避免短回复被思考占满。", "Requests currently send thinking.type=disabled so short replies are not consumed by hidden thought."),
  };
}

export function describeThinkingVerificationFact(input: {
  language: ComposerLanguage;
  configured: boolean;
  draftChanged: boolean;
  testReady: boolean;
  lastTest: ProviderConfigView["lastTestResult"] | undefined;
}): {
  value: string;
  tone: "connected" | "pending" | "warn" | "offline";
  detail: string;
} {
  const copy = thinkingVerificationCopy(input.language);
  if (input.draftChanged || !input.configured || !input.lastTest || !input.testReady || input.lastTest.ok !== true || (input.lastTest.protocol && !settingsProtocolIsKnown(input.lastTest.protocol))) {
    return {
      value: copy.notVerified,
      tone: input.draftChanged || input.configured ? "pending" : "offline",
      detail: copy.needsVerification,
    };
  }
  const thinkingEvidence = input.lastTest.capabilityEvidence?.find(
    (entry) => entry.name.trim().toLowerCase() === "thinking",
  );
  if (
    input.lastTest.thinkingReady === true &&
    input.lastTest.thinkingProbeStatus === "verified" &&
    thinkingEvidence?.state === "verified" &&
    thinkingEvidence.observed === true
  ) {
    return { value: copy.verified, tone: "connected", detail: copy.verifiedDetail };
  }
  return { value: copy.notVerified, tone: "pending", detail: copy.needsVerification };
}

export function visionVerificationCopy(language: ComposerLanguage): {
  label: string;
  verified: string;
  notVerified: string;
  notSupported: string;
  needsVerification: string;
  verifiedDetail: string;
  unsupportedDetail: string;
} {
    return {
    label: settingsText(language, "视觉", "Vision"),
    verified: settingsText(language, "已验证", "Verified"),
    notVerified: settingsText(language, "未验证", "Not verified"),
    notSupported: settingsText(language, "不支持", "Not supported"),
    needsVerification: settingsText(language, "先测试连接。声明或默认能力不会让视觉显示为就绪。", "Test this connection first. Declared or default capabilities do not make vision ready."),
    verifiedDetail: settingsText(language, "最近一次测试观察到了可用的视觉输入。", "The latest test observed usable vision input."),
    unsupportedDetail: settingsText(language, "最近一次测试没有观察到可用的视觉输入。", "The latest test did not observe usable vision input."),
  };
}

export function describeVisionVerificationFact(input: {
  language: ComposerLanguage;
  configured: boolean;
  draftChanged: boolean;
  testReady: boolean;
  lastTest: ProviderConfigView["lastTestResult"] | undefined;
}): {
  value: string;
  tone: "connected" | "pending" | "warn" | "offline";
  detail: string;
} {
  const copy = visionVerificationCopy(input.language);
  if (input.draftChanged || !input.configured || !input.lastTest || !input.testReady || input.lastTest.ok !== true || (input.lastTest.protocol && !settingsProtocolIsKnown(input.lastTest.protocol))) {
    return {
      value: copy.notVerified,
      tone: input.draftChanged || input.configured ? "pending" : "offline",
      detail: copy.needsVerification,
    };
  }
  const visionEvidence = input.lastTest.capabilityEvidence?.find(
    (entry) => entry.name.trim().toLowerCase() === "vision",
  );
  if (
    input.lastTest.visionReady === true &&
    input.lastTest.visionProbeStatus === "verified" &&
    visionEvidence?.state === "verified" &&
    visionEvidence.observed === true
  ) {
    return { value: copy.verified, tone: "connected", detail: copy.verifiedDetail };
  }
  if (visionEvidence?.state === "unsupported" && visionEvidence.observed === false) {
    return { value: copy.notSupported, tone: "warn", detail: copy.unsupportedDetail };
  }
  return { value: copy.notVerified, tone: "pending", detail: copy.needsVerification };
}

export function protocolChoiceLabel(protocol: ProviderProtocol | undefined, language: ComposerLanguage): string {
  if (!protocol) {
    return settingsText(language, "未选择协议", "Protocol unverified");
  }
  switch (protocol) {
    case "openai_responses":
      return settingsText(language, "OpenAI 响应", "OpenAI Responses");
    case "openai_chat_completions":
      return settingsText(language, "OpenAI 聊天", "OpenAI Chat");
    case "anthropic_messages":
      return settingsText(language, "Anthropic", "Anthropic");
    case "openai_chat_completions_compatible":
      return settingsText(language, "OpenAI 兼容", "OpenAI Compat");
    case "gemini_generate_content":
      return settingsText(language, "Gemini", "Gemini");
  }

  return providerProtocolCompletionLabel(protocol);
}

export type SettingsThinkingEffort = "low" | "medium" | "high" | "xhigh";
export type SettingsThinkingPreset = "auto" | "disabled" | SettingsThinkingEffort;

export const SETTINGS_THINKING_PRESETS: readonly SettingsThinkingPreset[] = [
  "auto",
  "disabled",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

export const SETTINGS_THINKING_EFFORT_BUDGET_TOKENS: Readonly<Record<SettingsThinkingEffort, number>> = {
  low: 2048,
  medium: 8192,
  high: 24576,
  xhigh: 49152,
};

function isSettingsThinkingEffort(value: unknown): value is SettingsThinkingEffort {
  return value === "low" || value === "medium" || value === "high" || value === "xhigh";
}

export function thinkingProtocolUsesBudget(protocol: ProviderProtocol | string | undefined): boolean {
  const normalized = normalizeProviderProtocol(protocol);
  return normalized === "anthropic_messages" || normalized === "gemini_generate_content";
}

export function thinkingProtocolSupportsCustomBudget(
  protocol: ProviderProtocol | string | undefined,
): boolean {
  const normalized = normalizeProviderProtocol(protocol);
  return (
    normalized === "anthropic_messages" ||
    normalized === "gemini_generate_content" ||
    normalized === "openai_chat_completions" ||
    normalized === "openai_chat_completions_compatible"
  );
}

export function thinkingBudgetForPreset(
  effort: SettingsThinkingEffort,
  budgetMax?: number,
): number {
  const base = SETTINGS_THINKING_EFFORT_BUDGET_TOKENS[effort];
  if (typeof budgetMax === "number" && Number.isFinite(budgetMax) && budgetMax > 0) {
    return Math.min(base, Math.floor(budgetMax));
  }
  return base;
}

export function formatCompactThinkingBudgetHint(tokens: number): string {
  if (tokens >= 1024) {
    return `${Math.max(1, Math.round(tokens / 1024))}k`;
  }
  return String(Math.max(1, Math.floor(tokens)));
}

export function comparableThinkingConfig(
  config: ProviderThinkingConfig | undefined,
  protocol?: ProviderProtocol | string,
): { mode: "disabled" | "enabled" | "auto"; budgetTokens?: number | "auto"; reasoningEffort?: SettingsThinkingEffort } | null {
  if (!config || (config.mode !== "auto" && config.mode !== "disabled" && config.mode !== "enabled")) {
    return null;
  }
  const normalizedProtocol = normalizeProviderProtocol(protocol);
  const result: {
    mode: "disabled" | "enabled" | "auto";
    budgetTokens?: number | "auto";
    reasoningEffort?: SettingsThinkingEffort;
  } = { mode: config.mode };
  if (config.mode === "enabled") {
    const budget = config.budgetTokens;
    const effort = (config as { reasoningEffort?: unknown }).reasoningEffort;
    if (
      (budget === "auto" || (typeof budget === "number" && Number.isInteger(budget) && budget > 0)) &&
      thinkingProtocolSupportsCustomBudget(normalizedProtocol)
    ) {
      result.budgetTokens = budget;
    }
    if (isSettingsThinkingEffort(effort) && !thinkingProtocolUsesBudget(normalizedProtocol)) {
      result.reasoningEffort = effort;
    }
  }
  return result;
}

export function resolveSettingsThinkingPreset(
  config: ProviderThinkingConfig | undefined,
  protocol?: ProviderProtocol | string,
  budgetMax?: number,
): SettingsThinkingPreset {
  if (!config || config.mode === "auto") {
    return "auto";
  }
  if (config.mode === "disabled") {
    return "disabled";
  }
  const effort = (config as { reasoningEffort?: unknown }).reasoningEffort;
  if (!thinkingProtocolUsesBudget(protocol) && isSettingsThinkingEffort(effort)) {
    return effort;
  }
  if (typeof config.budgetTokens === "number" && Number.isFinite(config.budgetTokens) && config.budgetTokens > 0) {
    const tokens = Math.floor(config.budgetTokens);
    const tiers: readonly SettingsThinkingEffort[] = ["low", "medium", "high", "xhigh"];
    const budgets = tiers.map((tier) => thinkingBudgetForPreset(tier, budgetMax));
    const exactIndex = budgets.findIndex((budget) => budget === tokens);
    if (exactIndex >= 0) {
      return tiers[exactIndex];
    }
    for (let i = 0; i < budgets.length - 1; i += 1) {
      const midpoint = (budgets[i] + budgets[i + 1]) / 2;
      if (tokens <= midpoint) {
        return tiers[i];
      }
    }
    return "xhigh";
  }
  if (isSettingsThinkingEffort(effort)) {
    return effort;
  }
  return "medium";
}

export function buildSettingsThinkingConfigForPreset(
  preset: SettingsThinkingPreset,
  protocol?: ProviderProtocol | string,
  budgetMax?: number,
): ProviderThinkingConfig {
  if (preset === "auto") {
    return { mode: "auto" };
  }
  if (preset === "disabled") {
    return { mode: "disabled" };
  }
  if (thinkingProtocolUsesBudget(protocol)) {
    return {
      mode: "enabled",
      budgetTokens: thinkingBudgetForPreset(preset, budgetMax),
    };
  }
  return {
    mode: "enabled",
    reasoningEffort: preset as ProviderThinkingConfig["reasoningEffort"],
  };
}

export function settingsThinkingPresetLabel(
  preset: SettingsThinkingPreset,
  language: ComposerLanguage,
): string {
  switch (preset) {
    case "auto":
      return settingsText(language, "自动", "Auto");
    case "disabled":
      return settingsText(language, "关闭", "Off");
    case "low":
      return settingsText(language, "低", "Low");
    case "medium":
      return settingsText(language, "中", "Medium");
    case "high":
      return settingsText(language, "高", "High");
    case "xhigh":
      return settingsText(language, "极高", "XHigh");
  }
}
