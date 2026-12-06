import { useState } from "react";
import type { ComposerLanguage } from "../../lib/types";
import { browserCaptureSettingsCopy, formatBrowserCookieStatusSummary } from "./coachSettingsHelpers";

type WizardCookieStatus = Parameters<typeof formatBrowserCookieStatusSummary>[1];

interface BrowserWizardCopy {
  badge: string;
  title: string;
  pitch: string;
  browsers: string;
  step1Title: string;
  step1Done: string;
  step2Title: string;
  step2Line1: string;
  step2Line2: string;
  step2Line3: string;
  step3Title: string;
  step3Detail: string;
  copyDone: string;
  cookiesSummary: string;
}

const BROWSER_WIZARD_COPY: Record<ComposerLanguage, BrowserWizardCopy> = {
  "zh-CN": {
    badge: "推荐扩展",
    title: "浏览器扩展与侧边栏",
    pitch: "读论文、看文档或刷 GitHub 时，在浏览器侧边栏直接问 Trainer，一键采集网页与 PDF 进资料库。",
    browsers: "支持 Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    step1Title: "① 准备扩展目录并复制路径",
    step1Done: "已准备扩展目录并复制路径，请继续第二步",
    step2Title: "② 在浏览器加载扩展",
    step2Line1: "打开扩展管理页（点击下方地址即可复制）：",
    step2Line2: "开启右上角「开发者模式」",
    step2Line3: "点「加载已解压的扩展程序」，粘贴刚才复制的目录路径",
    step3Title: "③ 自动连接，打开浏览器侧边栏",
    step3Detail: "加载后自动完成本地握手（无需配对码）；点击浏览器工具栏的 Trainer 图标即可随时打开侧边栏。",
    copyDone: "已复制",
    cookiesSummary: "网站登录态与 Cookie（可选）",
  },
  "en-US": {
    badge: "Companion",
    title: "Browser Extension & Side Panel",
    pitch: "Ask Trainer right in your browser side panel while reading papers or docs, and clip pages or PDFs straight into Resources.",
    browsers: "Works in Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    step1Title: "1. Prepare extension folder & copy path",
    step1Done: "Extension folder prepared and path copied — continue to step 2",
    step2Title: "2. Load unpacked in your browser",
    step2Line1: "Open your browser extensions page (click to copy):",
    step2Line2: "Turn on Developer Mode in the top-right corner",
    step2Line3: "Click Load unpacked and paste the copied folder path",
    step3Title: "3. Auto-connect & open the Side Panel",
    step3Detail: "Connects locally with a pre-seeded handshake (no pairing code). Click the Trainer toolbar icon to open the Side Panel.",
    copyDone: "Copied",
    cookiesSummary: "Site login & cookies (optional)",
  },
  "es-ES": {
    badge: "Extensión",
    title: "Extensión y panel lateral del navegador",
    pitch: "Pregunta a Trainer en el panel lateral mientras lees artículos o docs y guarda páginas o PDF en Recursos.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    step1Title: "1. Preparar carpeta y copiar ruta",
    step1Done: "Carpeta preparada y ruta copiada — sigue al paso 2",
    step2Title: "2. Cargar en el navegador",
    step2Line1: "Abre la página de extensiones (clic para copiar):",
    step2Line2: "Activa el «Modo de desarrollador» arriba a la derecha",
    step2Line3: "Pulsa «Cargar descomprimida» y pega la ruta copiada",
    step3Title: "3. Conexión automática y panel lateral",
    step3Detail: "Se conecta automáticamente sin código. Pulsa el icono de Trainer para abrir el panel lateral.",
    copyDone: "Copiado",
    cookiesSummary: "Sesión y cookies de sitios (opcional)",
  },
  "fr-FR": {
    badge: "Extension",
    title: "Extension et panneau latéral navigateur",
    pitch: "Interrogez Trainer dans le panneau latéral en lisant vos docs ou articles, et capturez pages ou PDF dans Ressources.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    step1Title: "1. Préparer le dossier et copier le chemin",
    step1Done: "Dossier prêt et chemin copié — passez à l’étape 2",
    step2Title: "2. Charger dans le navigateur",
    step2Line1: "Ouvrez la page des extensions (cliquez pour copier) :",
    step2Line2: "Activez le « Mode développeur » en haut à droite",
    step2Line3: "Cliquez sur « Charger l’extension non empaquetée » et collez le chemin",
    step3Title: "3. Connexion auto et panneau latéral",
    step3Detail: "Connexion locale automatique sans code. Cliquez sur l’icône Trainer pour ouvrir le panneau latéral.",
    copyDone: "Copié",
    cookiesSummary: "Connexions et cookies de sites (optionnel)",
  },
  "de-DE": {
    badge: "Erweiterung",
    title: "Browser-Erweiterung & Seitenleiste",
    pitch: "Frage Trainer direkt in der Browser-Seitenleiste beim Lesen und übernimm Webseiten oder PDFs mit einem Klick.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    step1Title: "1. Ordner vorbereiten & Pfad kopieren",
    step1Done: "Ordner bereit und Pfad kopiert — weiter mit Schritt 2",
    step2Title: "2. Im Browser laden",
    step2Line1: "Erweiterungsseite öffnen (zum Kopieren klicken):",
    step2Line2: "Oben rechts „Entwicklermodus“ aktivieren",
    step2Line3: "„Entpackte Erweiterung laden“ wählen und Pfad einfügen",
    step3Title: "3. Automatisch verbinden & Seitenleiste öffnen",
    step3Detail: "Verbindet sich lokal ohne Pairing-Code. Klicke auf das Trainer-Symbol für die Seitenleiste.",
    copyDone: "Kopiert",
    cookiesSummary: "Website-Login & Cookies (optional)",
  },
  "ja-JP": {
    badge: "おすすめ拡張",
    title: "ブラウザ拡張とサイドパネル",
    pitch: "論文やドキュメントを読みながらサイドパネルで Trainer に質問し、Web ページや PDF を資料へワンクリック保存できます。",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi 対応",
    step1Title: "① 拡張フォルダーを準備してパスをコピー",
    step1Done: "準備してパスをコピーしました。手順 2 へ進んでください",
    step2Title: "② ブラウザで拡張を読み込む",
    step2Line1: "拡張管理ページを開く（クリックでコピー）:",
    step2Line2: "右上の「デベロッパーモード」をオンにする",
    step2Line3: "「パッケージ化されていない拡張機能を読み込む」でパスを貼り付ける",
    step3Title: "③ 自動接続してサイドパネルを開く",
    step3Detail: "ペアリングコード不要で自動接続されます。ツールバーの Trainer アイコンからサイドパネルを開けます。",
    copyDone: "コピー済",
    cookiesSummary: "サイトログインと Cookie（任意）",
  },
  "ko-KR": {
    badge: "추천 확장",
    title: "브라우저 확장 및 사이드 패널",
    pitch: "논문이나 문서를 보면서 브라우저 사이드 패널에서 바로 질문하고 웹페이지·PDF를 자료실로 원클릭 저장하세요.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi 지원",
    step1Title: "① 확장 폴더 준비 및 경로 복사",
    step1Done: "폴더 준비 및 경로 복사 완료 — 2단계로 진행하세요",
    step2Title: "② 브라우저에서 확장 로드",
    step2Line1: "확장 관리 페이지 열기 (클릭하여 복사):",
    step2Line2: "오른쪽 상단 ‘개발자 모드’ 켜기",
    step2Line3: "‘압축해제된 확장 프로그램을 로드합니다’에서 복사한 경로 붙여넣기",
    step3Title: "③ 자동 연결 후 사이드 패널 열기",
    step3Detail: "페어링 코드 없이 자동 연결됩니다. 툴바의 Trainer 아이콘을 눌러 사이드 패널을 여세요.",
    copyDone: "복사됨",
    cookiesSummary: "웹사이트 로그인 및 쿠키 (선택)",
  },
  "pt-BR": {
    badge: "Extensão",
    title: "Extensão e painel lateral do navegador",
    pitch: "Converse com o Trainer no painel lateral enquanto lê artigos ou docs e salve páginas ou PDFs direto em Recursos.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    step1Title: "1. Preparar pasta e copiar caminho",
    step1Done: "Pasta pronta e caminho copiado — siga para o passo 2",
    step2Title: "2. Carregar no navegador",
    step2Line1: "Abra a página de extensões (clique para copiar):",
    step2Line2: "Ative o «Modo do desenvolvedor» no canto superior direito",
    step2Line3: "Clique em «Carregar sem compactação» e cole o caminho copiado",
    step3Title: "3. Conexão automática e painel lateral",
    step3Detail: "Conecta localmente sem código. Clique no ícone do Trainer para abrir o painel lateral.",
    copyDone: "Copiado",
    cookiesSummary: "Login de sites e cookies (opcional)",
  },
};

const EXTENSION_URLS = ["chrome://extensions", "edge://extensions"] as const;

export function BrowserExtensionWizardCard({
  language,
  compact = false,
  hideBrowsersLine = false,
  onInstallBrowserCapture,
  browserCookieStatus,
  onImportBrowserCookies,
  onOpenBrowserLoginWindow,
}: {
  language: ComposerLanguage;
  compact?: boolean;
  hideBrowsersLine?: boolean;
  onInstallBrowserCapture: () => void;
  browserCookieStatus?: WizardCookieStatus;
  onImportBrowserCookies?: () => void;
  onOpenBrowserLoginWindow?: () => void;
}) {
  const copy = BROWSER_WIZARD_COPY[language] ?? BROWSER_WIZARD_COPY["en-US"];
  const captureCopy = browserCaptureSettingsCopy(language);
  const [step1Triggered, setStep1Triggered] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const handleCopyUrl = (url: string) => {
    try {
      void navigator.clipboard?.writeText(url);
    } catch {
      // Clipboard may be restricted in headless contexts.
    }
    setCopiedUrl(url);
    window.setTimeout(() => {
      setCopiedUrl((current) => (current === url ? null : current));
    }, 1800);
  };

  const hasCookieActions = Boolean(
    onImportBrowserCookies || onOpenBrowserLoginWindow,
  );

  return (
    <div
      className={`browser-wizard${compact ? " browser-wizard--compact" : ""}`}
      data-testid="browser-extension-wizard"
    >
      {!compact ? (
        <div className="browser-wizard__head">
          <span className="eyebrow">{copy.title}</span>
          {!hideBrowsersLine ? <span className="browser-wizard__browsers">{copy.browsers}</span> : null}
        </div>
      ) : !hideBrowsersLine ? (
        <span className="browser-wizard__browsers">{copy.browsers}</span>
      ) : null}
      <p className="browser-wizard__pitch">{copy.pitch}</p>

      <ol className="browser-wizard__steps">
        <li className={`browser-wizard__step${step1Triggered ? " is-done" : ""}`}>
          <span className="browser-wizard__step-title">
            {step1Triggered ? "✓ " : ""}
            {copy.step1Title}
          </span>
          <div className="browser-wizard__step-actions">
            <button
              type="button"
              className="button button--accent"
              data-browser-capture-action="install"
              data-testid="settings-browser-install-extension"
              onClick={() => {
                setStep1Triggered(true);
                onInstallBrowserCapture();
              }}
            >
              {captureCopy.install}
            </button>
          </div>
          {step1Triggered ? (
            <p className="browser-wizard__step-done">{copy.step1Done}</p>
          ) : null}
        </li>

        <li className="browser-wizard__step">
          <span className="browser-wizard__step-title">{copy.step2Title}</span>
          <p className="browser-wizard__step-detail">{copy.step2Line1}</p>
          <div className="browser-wizard__url-chips">
            {EXTENSION_URLS.map((url) => (
              <button
                key={url}
                type="button"
                className="browser-wizard__url-chip"
                onClick={() => handleCopyUrl(url)}
              >
                <code>{url}</code>
                <span>{copiedUrl === url ? `✓ ${copy.copyDone}` : ""}</span>
              </button>
            ))}
          </div>
          <ul className="browser-wizard__checklist">
            <li>{copy.step2Line2}</li>
            <li>{copy.step2Line3}</li>
          </ul>
        </li>

        <li className="browser-wizard__step">
          <span className="browser-wizard__step-title">{copy.step3Title}</span>
          <p className="browser-wizard__step-detail">{copy.step3Detail}</p>
        </li>
      </ol>

      {hasCookieActions ? (
        <details className="browser-wizard__cookies">
          <summary>{copy.cookiesSummary}</summary>
          <p className="settings-sheet__note settings-sheet__note--compact">{captureCopy.cookiesBody}</p>
          <p
            className="settings-sheet__note settings-sheet__note--compact"
            data-testid="settings-browser-cookie-status"
          >
            {formatBrowserCookieStatusSummary(language, browserCookieStatus)}
          </p>
          <div className="settings-actions settings-actions--compact">
            {onImportBrowserCookies ? (
              <button
                type="button"
                className="button"
                data-browser-capture-action="import-cookies"
                data-testid="settings-browser-import-cookies"
                onClick={onImportBrowserCookies}
              >
                {captureCopy.importCookies}
              </button>
            ) : null}
            {onOpenBrowserLoginWindow ? (
              <button
                type="button"
                className="button button--ghost"
                data-browser-capture-action="open-login-profile"
                data-testid="settings-browser-open-login-profile"
                onClick={onOpenBrowserLoginWindow}
              >
                {captureCopy.openLoginWindow}
              </button>
            ) : null}
          </div>
          <p className="settings-sheet__note settings-sheet__note--compact">{captureCopy.openLoginWindowNote}</p>
        </details>
      ) : null}
    </div>
  );
}

export function browserWizardPromoCopy(language: ComposerLanguage): {
  badge: string;
  title: string;
  action: string;
  close: string;
  subtitle: string;
} {
  const copy = BROWSER_WIZARD_COPY[language] ?? BROWSER_WIZARD_COPY["en-US"];
  const actionByLocale: Record<ComposerLanguage, { action: string; close: string }> = {
    "zh-CN": { action: "安装向导", close: "收起" },
    "en-US": { action: "Setup guide", close: "Hide" },
    "es-ES": { action: "Guía", close: "Ocultar" },
    "fr-FR": { action: "Guide", close: "Masquer" },
    "de-DE": { action: "Anleitung", close: "Ausblenden" },
    "ja-JP": { action: "導入ガイド", close: "閉じる" },
    "ko-KR": { action: "설치 가이드", close: "접기" },
    "pt-BR": { action: "Guia", close: "Ocultar" },
  };
  const labels = actionByLocale[language] ?? actionByLocale["en-US"];
  return {
    badge: copy.badge,
    title: copy.title,
    subtitle: copy.browsers,
    action: labels.action,
    close: labels.close,
  };
}
