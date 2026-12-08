import { useEffect, useRef, useState } from "react";
import { trainerCommands } from "../../../../../shared/src/commands";
import type { ComposerLanguage } from "../../lib/types";
import { postMessage as postWebviewMessage, subscribeToHostMessages } from "../../lib/vscode";
import { CheckMarkIcon } from "../icons/CoachIcons";
import { browserCaptureSettingsCopy, formatBrowserCookieStatusSummary } from "./coachSettingsHelpers";

type WizardCookieStatus = Parameters<typeof formatBrowserCookieStatusSummary>[1];

interface BrowserWizardCopy {
  badge: string;
  title: string;
  pitch: string;
  browsers: string;
  statusConnected: string;
  statusWaitingDrop: string;
  step1Title: string;
  step1Generating: string;
  step1Regenerate: string;
  step1PrepareUnpacked: string;
  step1DoneUnpacked: string;
  step1Done: string;
  step1DoneWithBrowser: string;
  step1ErrorFallback: string;
  step1RevealHint: string;
  step2Title: string;
  dragSourceLabel: string;
  dragArrowLabel: string;
  dragTargetLabel: string;
  dragTargetHint: string;
  step2AutoNote: string;
  openExtensionsPage: string;
  manualPairCode: string;
  fallbackSummary: string;
  fallbackDetail: string;
  copyDone: string;
  cookiesSummary: string;
}

const BROWSER_WIZARD_COPY: Record<ComposerLanguage, BrowserWizardCopy> = {
  "zh-CN": {
    badge: "推荐扩展",
    title: "浏览器扩展与侧边栏",
    pitch: "读论文、看文档或刷 GitHub 时，在浏览器侧边栏直接问 Trainer，一键采集网页与 PDF，并 1 秒同步当前网站登录态。",
    browsers: "支持 Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "已自动连接",
    statusWaitingDrop: "等待拖入桌面 .zip 后自动连接…",
    step1Title: "① 一键准备（自动生成桌面 .zip 并打开浏览器扩展页）",
    step1Generating: "正在准备桌面 .zip 并打开扩展页...",
    step1Regenerate: "重新生成桌面 .zip 并打开扩展页",
    step1PrepareUnpacked: "准备自动更新目录（推荐：装一次永久自动更新）",
    step1DoneUnpacked: "已同步固定目录并打开扩展页：点「加载已解压的扩展程序」选中下方目录，以后升级 Trainer 会自动热更新",
    step1Done: "已将 trainer-browser-capture.zip 生成到桌面并选中，请拖入浏览器扩展页",
    step1DoneWithBrowser: "已生成桌面 .zip 并自动为你打开浏览器扩展页，直接拖入即可！",
    step1ErrorFallback: "生成扩展安装包失败，请重试",
    step1RevealHint: "桌面安装包路径（点击复制）：",
    step2Title: "② 只需一拖即装好，自动免密连接",
    dragSourceLabel: "桌面 trainer-browser-capture.zip",
    dragArrowLabel: "拖入",
    dragTargetLabel: "浏览器扩展页",
    dragTargetHint: "先确保右上角「开发者模式」已开启",
    step2AutoNote: "拖入后扩展自动凭内置握手连接（无需配对码），上方状态将自动变绿；点工具栏 Trainer 图标即可打开侧边栏或一键同步本站登录态。",
    openExtensionsPage: "打开浏览器扩展页",
    manualPairCode: "手动获取 6 位配对码",
    fallbackSummary: "推荐：加载固定目录（装一次，以后自动更新）",
    fallbackDetail: "在浏览器扩展页开启开发者模式，点「加载已解压的扩展程序」选择下方固定目录；以后每次升级 Trainer 都会自动同步并热更新，无需重装：",
    copyDone: "已复制",
    cookiesSummary: "网站登录态（直接登录 · 免导 Cookie 文件）",
  },
  "en-US": {
    badge: "Companion",
    title: "Browser Extension & Side Panel",
    pitch: "Ask Trainer in your browser side panel while reading papers or docs, clip pages/PDFs, and sync site logins in 1 click.",
    browsers: "Works in Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Connected",
    statusWaitingDrop: "Waiting for Desktop .zip drop to auto-connect…",
    step1Title: "1. One-click prep (saves .zip to Desktop & opens extensions page)",
    step1Generating: "Preparing Desktop .zip & opening browser...",
    step1Regenerate: "Refresh Desktop .zip & Open Extensions Page",
    step1PrepareUnpacked: "Prepare Auto-Update Folder (Recommended: install once)",
    step1DoneUnpacked: "Synced fixed folder & opened extensions page — click Load unpacked and pick the folder below for automatic updates",
    step1Done: "Saved trainer-browser-capture.zip to Desktop and highlighted it — drop it into your browser",
    step1DoneWithBrowser: "Saved Desktop .zip and opened your browser's extensions page — just drag & drop!",
    step1ErrorFallback: "Could not create extension package. Try again.",
    step1RevealHint: "Desktop package path (click to copy):",
    step2Title: "2. One drag to install — auto-connects with zero code",
    dragSourceLabel: "Desktop trainer-browser-capture.zip",
    dragArrowLabel: "Drag into",
    dragTargetLabel: "Browser Extensions Page",
    dragTargetHint: "Make sure top-right Developer Mode is ON",
    step2AutoNote: "Once dropped, the extension connects automatically via its built-in handshake and the badge above turns green. Click the Trainer toolbar icon for Side Panel or 1-click site login sync.",
    openExtensionsPage: "Open Extensions Page",
    manualPairCode: "Show 6-Digit Pairing Code",
    fallbackSummary: "Recommended: load fixed folder (auto-updates after 1 install)",
    fallbackDetail: "Turn on Developer Mode, click Load unpacked, and select this fixed folder once; future Trainer upgrades sync and hot-reload automatically:",
    copyDone: "Copied",
    cookiesSummary: "Website Sign-In (Direct login · no cookie exports)",
  },
  "es-ES": {
    badge: "Extensión",
    title: "Extensión y panel lateral del navegador",
    pitch: "Pregunta a Trainer en el panel lateral mientras lees docs o artículos, guarda PDF y sincroniza sesiones web en 1 clic.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Conectada",
    statusWaitingDrop: "Esperando a que arrastres el .zip del Escritorio…",
    step1Title: "1. Preparación en 1 clic (guarda .zip en Escritorio y abre extensiones)",
    step1Generating: "Preparando .zip en el Escritorio...",
    step1Regenerate: "Regenerar .zip y abrir extensiones",
    step1PrepareUnpacked: "Preparar carpeta autoactualizable (Recomendado)",
    step1DoneUnpacked: "Carpeta sincronizada y página abierta: pulsa «Cargar descomprimida» y elige la ruta inferior para actualizaciones automáticas",
    step1Done: "trainer-browser-capture.zip guardado en el Escritorio — arrástralo al navegador",
    step1DoneWithBrowser: ".zip guardado en Escritorio y página de extensiones abierta — ¡solo arrástralo!",
    step1ErrorFallback: "No se pudo generar el paquete. Inténtalo de nuevo.",
    step1RevealHint: "Ruta en el Escritorio (clic para copiar):",
    step2Title: "2. Arrastra una vez y se conecta sin código",
    dragSourceLabel: "Escritorio: trainer-browser-capture.zip",
    dragArrowLabel: "Arrastrar a",
    dragTargetLabel: "Página de extensiones",
    dragTargetHint: "Activa arriba a la derecha el «Modo desarrollador»",
    step2AutoNote: "Al soltarlo se instala y conecta automáticamente sin código. Pulsa el icono de Trainer para abrir el panel lateral o sincronizar tu sesión web.",
    openExtensionsPage: "Abrir página de extensiones",
    manualPairCode: "Ver código de 6 dígitos",
    fallbackSummary: "Recomendado: cargar carpeta fija (actualización automática)",
    fallbackDetail: "Pulsa «Cargar descomprimida» y elige esta carpeta fija una vez; las futuras versiones de Trainer se sincronizarán y recargarán solas:",
    copyDone: "Copiado",
    cookiesSummary: "Inicio de sesión web (acceso directo sin exportar cookies)",
  },
  "fr-FR": {
    badge: "Extension",
    title: "Extension et panneau latéral navigateur",
    pitch: "Interrogez Trainer dans le panneau latéral, capturez pages/PDF et synchronisez votre session web en 1 clic.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Connectée",
    statusWaitingDrop: "En attente du glisser-déposer du .zip du Bureau…",
    step1Title: "1. Préparation en 1 clic (crée le .zip sur le Bureau et ouvre les extensions)",
    step1Generating: "Création du .zip sur le Bureau...",
    step1Regenerate: "Régénérer le .zip et ouvrir les extensions",
    step1PrepareUnpacked: "Préparer le dossier auto-mis à jour (Recommandé)",
    step1DoneUnpacked: "Dossier synchronisé et page ouverte : cliquez sur « Charger l’extension non empaquetée » sur ce dossier pour les mises à jour automatiques",
    step1Done: "trainer-browser-capture.zip prêt sur le Bureau — glissez-le dans le navigateur",
    step1DoneWithBrowser: ".zip prêt sur le Bureau et page d’extensions ouverte — glissez-déposez simplement !",
    step1ErrorFallback: "Impossible de générer le paquet. Réessayez.",
    step1RevealHint: "Chemin sur le Bureau (cliquer pour copier) :",
    step2Title: "2. Un seul glisser-déposer — connexion auto sans code",
    dragSourceLabel: "Bureau : trainer-browser-capture.zip",
    dragArrowLabel: "Glisser vers",
    dragTargetLabel: "Page des extensions",
    dragTargetHint: "Activez le « Mode développeur » en haut à droite",
    step2AutoNote: "Dès le dépôt, l’extension s’installe et se connecte automatiquement. Cliquez sur l’icône Trainer pour le panneau latéral ou la synchro de session.",
    openExtensionsPage: "Ouvrir la page des extensions",
    manualPairCode: "Afficher le code à 6 chiffres",
    fallbackSummary: "Recommandé : dossier fixe (mise à jour automatique)",
    fallbackDetail: "Cliquez sur « Charger l’extension non empaquetée » sur ce dossier fixe une fois ; les futures versions se synchronisent et rechargent seules :",
    copyDone: "Copié",
    cookiesSummary: "Connexion aux sites (connexion directe sans export)",
  },
  "de-DE": {
    badge: "Erweiterung",
    title: "Browser-Erweiterung & Seitenleiste",
    pitch: "Frage Trainer direkt in der Browser-Seitenleiste, übernimm Seiten/PDFs und synchronisiere Website-Logins mit 1 Klick.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Verbunden",
    statusWaitingDrop: "Warte auf das Ziehen der Desktop-.zip…",
    step1Title: "1. 1-Klick-Start (speichert .zip auf Desktop & öffnet Erweiterungsseite)",
    step1Generating: "Erstelle Desktop-.zip & öffne Browser...",
    step1Regenerate: "Desktop-.zip neu erstellen & Seite öffnen",
    step1PrepareUnpacked: "Auto-Update-Ordner vorbereiten (Empfohlen: 1× laden)",
    step1DoneUnpacked: "Ordner synchronisiert & Seite geöffnet: „Entpackte Erweiterung laden“ wählen, danach aktualisiert sie sich automatisch",
    step1Done: "trainer-browser-capture.zip auf dem Desktop gespeichert — einfach in den Browser ziehen",
    step1DoneWithBrowser: "Desktop-.zip bereit & Erweiterungsseite geöffnet — einfach hineinziehen!",
    step1ErrorFallback: "Erweiterungspaket konnte nicht erstellt werden. Bitte erneut versuchen.",
    step1RevealHint: "Desktop-Pfad (zum Kopieren klicken):",
    step2Title: "2. Einmal ziehen — verbindet sich automatisch ohne Code",
    dragSourceLabel: "Desktop: trainer-browser-capture.zip",
    dragArrowLabel: "Ziehen auf",
    dragTargetLabel: "Erweiterungsseite",
    dragTargetHint: "Oben rechts „Entwicklermodus“ aktivieren",
    step2AutoNote: "Nach dem Ziehen verbindet sich die Erweiterung automatisch und der Status oben wird grün. Über das Trainer-Symbol öffnest du Seitenleiste und 1-Klick-Login-Sync.",
    openExtensionsPage: "Erweiterungsseite öffnen",
    manualPairCode: "6-stelligen Kopplungscode zeigen",
    fallbackSummary: "Empfohlen: festen Ordner laden (automatische Updates)",
    fallbackDetail: "Einmalig „Entpackte Erweiterung laden“ für diesen Ordner wählen; künftige Trainer-Updates synchronisieren und laden automatisch neu:",
    copyDone: "Kopiert",
    cookiesSummary: "Website-Anmeldung (Direkt-Login ohne Cookie-Export)",
  },
  "ja-JP": {
    badge: "おすすめ拡張",
    title: "ブラウザ拡張とサイドパネル",
    pitch: "論文やドキュメントを読みながらサイドパネルで質問、Web/PDF 保存、サイトログインの 1 クリック同期が使えます。",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi 対応",
    statusConnected: "自動接続済み",
    statusWaitingDrop: "デスクトップの .zip ドロップを待機中…",
    step1Title: "① 1 クリック準備（デスクトップに .zip 生成＋拡張ページを自動起動）",
    step1Generating: "デスクトップに .zip を準備中...",
    step1Regenerate: "デスクトップ .zip を再生成して拡張ページを開く",
    step1PrepareUnpacked: "自動更新フォルダーを準備（推奨：1 回読み込みで自動更新）",
    step1DoneUnpacked: "固定フォルダーを同期し拡張ページを開きました。「パッケージ化されていない拡張機能を読み込む」で下のパスを選ぶと次回から自動更新されます",
    step1Done: "デスクトップに trainer-browser-capture.zip を生成しました。拡張ページへドラッグしてください",
    step1DoneWithBrowser: "デスクトップに .zip を生成し拡張ページを開きました — そのままドラッグするだけです！",
    step1ErrorFallback: "拡張パッケージの生成に失敗しました。もう一度お試しください。",
    step1RevealHint: "デスクトップのパス（クリックでコピー）:",
    step2Title: "② ドラッグするだけで導入完了・コード不要で自動接続",
    dragSourceLabel: "デスクトップ trainer-browser-capture.zip",
    dragArrowLabel: "ドラッグ",
    dragTargetLabel: "拡張機能ページ",
    dragTargetHint: "右上の「デベロッパーモード」をオン",
    step2AutoNote: "ドロップ後すぐに自動接続され、上のバッジが緑になります。ツールバーの Trainer アイコンからサイドパネルや 1 クリックログイン同期が使えます。",
    openExtensionsPage: "拡張機能ページを開く",
    manualPairCode: "6 桁ペアリングコードを表示",
    fallbackSummary: "推奨：固定フォルダーを読み込む（以後は自動更新）",
    fallbackDetail: "「パッケージ化されていない拡張機能を読み込む」で下の固定パスを 1 回選ぶと、今後の Trainer 更新時に自動で同期・再読み込みされます：",
    copyDone: "コピー済",
    cookiesSummary: "サイトログイン連携（直接ログイン・書き出し不要）",
  },
  "ko-KR": {
    badge: "추천 확장",
    title: "브라우저 확장 및 사이드 패널",
    pitch: "논문·문서를 보며 사이드 패널에서 바로 질문하고 웹페이지·PDF 캡처와 사이트 로그인 1클릭 동기화를 사용하세요.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi 지원",
    statusConnected: "자동 연결됨",
    statusWaitingDrop: "바탕화면 .zip 드롭 대기 중…",
    step1Title: "① 원클릭 준비 (바탕화면 .zip 생성 + 브라우저 확장 페이지 자동 열기)",
    step1Generating: "바탕화면 .zip 준비 및 브라우저 열기 중...",
    step1Regenerate: "바탕화면 .zip 다시 생성하고 확장 페이지 열기",
    step1PrepareUnpacked: "자동 업데이트 폴더 준비 (권장: 1회 설치 후 자동 갱신)",
    step1DoneUnpacked: "고정 폴더 동기화 및 확장 페이지 열기 완료: ‘압축해제된 확장 프로그램을 로드합니다’로 아래 경로를 한 번만 선택하면 이후 자동 업데이트됩니다",
    step1Done: "바탕화면에 trainer-browser-capture.zip을 생성했습니다 — 확장 페이지로 끌어다 놓으세요",
    step1DoneWithBrowser: "바탕화면 .zip 생성 및 확장 페이지 열기 완료 — 바로 끌어다 놓기만 하면 됩니다!",
    step1ErrorFallback: "확장 패키지를 생성하지 못했습니다. 다시 시도해 주세요.",
    step1RevealHint: "바탕화면 경로 (클릭하여 복사):",
    step2Title: "② 한 번 끌어다 놓으면 코드 없이 자동 설치 및 연결",
    dragSourceLabel: "바탕화면 trainer-browser-capture.zip",
    dragArrowLabel: "끌어다 놓기",
    dragTargetLabel: "브라우저 확장 페이지",
    dragTargetHint: "오른쪽 상단 ‘개발자 모드’ 켜기",
    step2AutoNote: "끌어다 놓으면 자동으로 연결되어 상단 상태가 녹색으로 바뀝니다. 툴바의 Trainer 아이콘으로 사이드 패널과 원클릭 로그인 동기화를 실행하세요.",
    openExtensionsPage: "확장 프로그램 페이지 열기",
    manualPairCode: "6자리 페어링 코드 보기",
    fallbackSummary: "권장: 고정 폴더 로드 (1회 설치 후 자동 업데이트)",
    fallbackDetail: "‘압축해제된 확장 프로그램을 로드합니다’로 아래 고정 폴더를 한 번만 선택하면 이후 Trainer 업그레이드마다 자동으로 동기화·재로드됩니다:",
    copyDone: "복사됨",
    cookiesSummary: "웹사이트 로그인 연동 (직접 로그인 · 내보내기 불필요)",
  },
  "pt-BR": {
    badge: "Extensão",
    title: "Extensão e painel lateral do navegador",
    pitch: "Converse com o Trainer no painel lateral, salve páginas/PDFs e sincronize logins de sites em 1 clique.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Conectada",
    statusWaitingDrop: "Aguardando arrastar o .zip da Área de Trabalho…",
    step1Title: "1. Preparar em 1 clique (salva .zip na Área de Trabalho e abre extensões)",
    step1Generating: "Preparando .zip e abrindo o navegador...",
    step1Regenerate: "Gerar .zip novamente e abrir extensões",
    step1PrepareUnpacked: "Preparar pasta com atualização automática (Recomendado)",
    step1DoneUnpacked: "Pasta fixa sincronizada e página aberta: clique em «Carregar sem compactação» na pasta abaixo para atualizações automáticas",
    step1Done: "trainer-browser-capture.zip salvo na Área de Trabalho — arraste para o navegador",
    step1DoneWithBrowser: ".zip salvo na Área de Trabalho e página de extensões aberta — é só arrastar!",
    step1ErrorFallback: "Não foi possível gerar o pacote. Tente novamente.",
    step1RevealHint: "Caminho na Área de Trabalho (clique para copiar):",
    step2Title: "2. Arraste uma vez — conecta automaticamente sem código",
    dragSourceLabel: "Área de Trabalho: trainer-browser-capture.zip",
    dragArrowLabel: "Arrastar para",
    dragTargetLabel: "Página de extensões",
    dragTargetHint: "Ative o «Modo desenvolvedor» no canto superior direito",
    step2AutoNote: "Ao soltar, a extensão instala e conecta automaticamente e o selo acima fica verde. Clique no ícone do Trainer para abrir o painel lateral ou sincronizar logins.",
    openExtensionsPage: "Abrir página de extensões",
    manualPairCode: "Ver código de 6 dígitos",
    fallbackSummary: "Recomendado: carregar pasta fixa (atualização automática)",
    fallbackDetail: "Clique em «Carregar sem compactação» nesta pasta fixa uma vez; próximas versões do Trainer sincronizam e recarregam sozinhas:",
    copyDone: "Copiado",
    cookiesSummary: "Login de sites (acesso direto sem exportar cookies)",
  },
};

const EXTENSION_URLS = ["chrome://extensions", "edge://extensions"] as const;

type Step1State = "idle" | "generating" | "done" | "error";

interface InstallReceiptState {
  zipPath?: string;
  targetDir?: string;
  revealed?: boolean;
  openedBrowser?: string;
  extensionsUrl?: string;
  errorMessage?: string;
}

export function BrowserExtensionWizardCard({
  language,
  compact = false,
  hideBrowsersLine = false,
  onInstallBrowserCapture,
  onOpenBrowserExtensionsPage,
  browserCookieStatus,
  onImportBrowserCookies,
  onOpenBrowserLoginWindow,
}: {
  language: ComposerLanguage;
  compact?: boolean;
  hideBrowsersLine?: boolean;
  onInstallBrowserCapture: () => void;
  onOpenBrowserExtensionsPage?: () => void;
  browserCookieStatus?: WizardCookieStatus;
  onImportBrowserCookies?: () => void;
  onOpenBrowserLoginWindow?: () => void;
}) {
  const copy = BROWSER_WIZARD_COPY[language] ?? BROWSER_WIZARD_COPY["en-US"];
  const captureCopy = browserCaptureSettingsCopy(language);
  const [step1State, setStep1State] = useState<Step1State>("idle");
  const [extensionPaired, setExtensionPaired] = useState(false);
  const [installReceipt, setInstallReceipt] = useState<InstallReceiptState | null>(null);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const pendingTimerRef = useRef<number | null>(null);

  const clearPendingTimer = () => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
  };

  useEffect(() => {
    const unsubscribe = subscribeToHostMessages((message) => {
      if (message.type === "browserCapture/installResult") {
        clearPendingTimer();
        if (message.payload.ok) {
          setStep1State("done");
          setInstallReceipt({
            zipPath: message.payload.zipPath,
            targetDir: message.payload.targetDir,
            revealed: message.payload.revealed,
            openedBrowser: message.payload.openedBrowser,
            extensionsUrl: message.payload.extensionsUrl,
          });
        } else {
          setStep1State("error");
          setInstallReceipt((current) => ({
            ...current,
            errorMessage: message.payload.message || copy.step1ErrorFallback,
          }));
        }
      } else if (message.type === "browserCapture/statusResult") {
        if (message.payload.paired) {
          setExtensionPaired(true);
        }
        if (message.payload.zipPath || message.payload.targetDir) {
          setInstallReceipt((current) => ({
            ...current,
            zipPath: message.payload.zipPath ?? current?.zipPath,
            targetDir: message.payload.targetDir ?? current?.targetDir,
          }));
        }
      }
    });
    // Query current pairing / Desktop zip status once on mount so already-paired
    // learners immediately see the green Connected indicator.
    try {
      postWebviewMessage({
        type: "command/execute",
        payload: { commandId: "trainer.browserCapture.status" },
      });
    } catch {
      // Ignore in static preview/test environments without host transport.
    }
    return () => {
      clearPendingTimer();
      unsubscribe();
    };
  }, [copy.step1ErrorFallback]);

  // After generating the Desktop .zip, poll pairing status briefly so the card
  // flips green automatically the moment the learner drops the .zip into Chrome.
  useEffect(() => {
    if (step1State !== "done" || extensionPaired) {
      return;
    }
    let polls = 0;
    const intervalId = window.setInterval(() => {
      polls += 1;
      if (polls > 48) {
        window.clearInterval(intervalId);
        return;
      }
      try {
        postWebviewMessage({
          type: "command/execute",
          payload: { commandId: "trainer.browserCapture.status" },
        });
      } catch {
        window.clearInterval(intervalId);
      }
    }, 2500);
    return () => window.clearInterval(intervalId);
  }, [step1State, extensionPaired]);

  const handleCopyText = (text: string) => {
    try {
      void navigator.clipboard?.writeText(text);
    } catch {
      // Clipboard may be restricted in headless contexts.
    }
    setCopiedValue(text);
    window.setTimeout(() => {
      setCopiedValue((current) => (current === text ? null : current));
    }, 1800);
  };

  const handleTriggerInstall = () => {
    if (step1State === "generating") {
      return;
    }
    setStep1State("generating");
    setInstallReceipt((current) => (current ? { ...current, errorMessage: undefined } : null));
    clearPendingTimer();
    pendingTimerRef.current = window.setTimeout(() => {
      pendingTimerRef.current = null;
      setStep1State((current) => (current === "generating" ? "idle" : current));
    }, 22_000);
    onInstallBrowserCapture();
  };

  const handleTriggerUnpackedInstall = () => {
    if (step1State === "generating") {
      return;
    }
    setStep1State("generating");
    setInstallReceipt((current) => (current ? { ...current, errorMessage: undefined } : null));
    clearPendingTimer();
    pendingTimerRef.current = window.setTimeout(() => {
      pendingTimerRef.current = null;
      setStep1State((current) => (current === "generating" ? "idle" : current));
    }, 22_000);
    postWebviewMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.installBrowserCapture, payload: { mode: "unpacked" } },
    });
  };

  const handleOpenExtensionsPage = () => {
    if (onOpenBrowserExtensionsPage) {
      onOpenBrowserExtensionsPage();
      return;
    }
    postWebviewMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.openBrowserExtensionsPage },
    });
  };

  const handleShowManualPairCode = () => {
    postWebviewMessage({
      type: "command/execute",
      payload: { commandId: trainerCommands.showBrowserPairingCode },
    });
  };

  const hasCookieActions = Boolean(
    onImportBrowserCookies || onOpenBrowserLoginWindow,
  );
  const fallbackFolderPath = installReceipt?.targetDir || "~/.trainer/browser-capture";
  const step1Done = step1State === "done";
  const step1Busy = step1State === "generating";
  const step1ButtonLabel = step1Busy
    ? copy.step1Generating
    : step1Done
      ? copy.step1Regenerate
      : captureCopy.install;

  return (
    <div
      className={`browser-wizard${compact ? " browser-wizard--compact" : ""}`}
      data-testid="browser-extension-wizard"
    >
      <div className="browser-wizard__top-row">
        {!compact ? (
          <div className="browser-wizard__head">
            <span className="eyebrow">{copy.title}</span>
            {!hideBrowsersLine ? <span className="browser-wizard__browsers">{copy.browsers}</span> : null}
          </div>
        ) : !hideBrowsersLine ? (
          <span className="browser-wizard__browsers">{copy.browsers}</span>
        ) : null}
        {extensionPaired ? (
          <span className="browser-wizard__status browser-wizard__status--ok" data-testid="settings-browser-status-paired">
            ● {copy.statusConnected}
          </span>
        ) : step1Done ? (
          <span className="browser-wizard__status browser-wizard__status--waiting">
            <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.5 2.5" aria-hidden="true">
              <circle cx="8" cy="8" r="4.8" />
            </svg>{" "}
            {copy.statusWaitingDrop}
          </span>
        ) : null}
      </div>
      <p className="browser-wizard__pitch">{copy.pitch}</p>

      <ol className="browser-wizard__steps">
        <li className={`browser-wizard__step${step1Done || extensionPaired ? " is-done" : ""}`}>
          <span className="browser-wizard__step-title">
            {step1Done || extensionPaired ? (
              <>
                <CheckMarkIcon size={12} aria-hidden="true" />{" "}
              </>
            ) : null}
            {copy.step1Title}
          </span>
          <div className="browser-wizard__step-actions">
            <button
              type="button"
              className="button button--accent"
              data-browser-capture-action="prepare-unpacked"
              data-testid="settings-browser-prepare-unpacked"
              disabled={step1Busy}
              aria-busy={step1Busy}
              onClick={handleTriggerUnpackedInstall}
            >
              {step1Busy ? copy.step1Generating : copy.step1PrepareUnpacked}
            </button>
            <button
              type="button"
              className="button button--ghost button--compact"
              data-browser-capture-action="install"
              data-testid="settings-browser-install-extension"
              disabled={step1Busy}
              aria-busy={step1Busy}
              onClick={handleTriggerInstall}
            >
              {step1ButtonLabel}
            </button>
          </div>
          {step1Done ? (
            <p className="browser-wizard__step-done">
              {!installReceipt?.zipPath
                ? copy.step1DoneUnpacked
                : installReceipt?.openedBrowser
                  ? copy.step1DoneWithBrowser
                  : copy.step1Done}
            </p>
          ) : null}
          {step1State === "error" ? (
            <p className="browser-wizard__step-error" role="alert">
              {installReceipt?.errorMessage || copy.step1ErrorFallback}
            </p>
          ) : null}
          {installReceipt?.zipPath ? (
            <div className="browser-wizard__path-row">
              <span className="browser-wizard__step-detail">{copy.step1RevealHint}</span>
              <button
                type="button"
                className="browser-wizard__url-chip browser-wizard__path-chip"
                data-testid="settings-browser-zip-path"
                onClick={() => handleCopyText(installReceipt.zipPath!)}
              >
                <code>{installReceipt.zipPath}</code>
                <span>
                  {copiedValue === installReceipt.zipPath ? (
                    <>
                      <CheckMarkIcon size={12} aria-hidden="true" /> {copy.copyDone}
                    </>
                  ) : (
                    ""
                  )}
                </span>
              </button>
            </div>
          ) : null}
        </li>

        <li className={`browser-wizard__step${extensionPaired ? " is-done" : ""}`}>
          <span className="browser-wizard__step-title">
            {extensionPaired ? (
              <>
                <CheckMarkIcon size={12} aria-hidden="true" />{" "}
              </>
            ) : null}
            {copy.step2Title}
          </span>
          <div className="browser-wizard__drag-diagram" aria-hidden="false">
            <span className="browser-wizard__drag-pill">{copy.dragSourceLabel}</span>
            <span className="browser-wizard__drag-arrow">→ {copy.dragArrowLabel} →</span>
            <span className="browser-wizard__drag-pill browser-wizard__drag-pill--target">
              <strong>{copy.dragTargetLabel}</strong>
              <small>{copy.dragTargetHint}</small>
            </span>
          </div>
          <p className="browser-wizard__step-detail">{copy.step2AutoNote}</p>
          <div className="browser-wizard__url-chips">
            <button
              type="button"
              className="button button--ghost button--compact browser-wizard__open-extensions"
              data-browser-capture-action="open-extensions-page"
              data-testid="settings-browser-open-extensions"
              onClick={handleOpenExtensionsPage}
            >
              {copy.openExtensionsPage}
            </button>
            {EXTENSION_URLS.map((url) => (
              <button
                key={url}
                type="button"
                className="browser-wizard__url-chip"
                onClick={() => handleCopyText(url)}
              >
                <code>{url}</code>
                <span>
                  {copiedValue === url ? (
                    <>
                      <CheckMarkIcon size={12} aria-hidden="true" /> {copy.copyDone}
                    </>
                  ) : (
                    ""
                  )}
                </span>
              </button>
            ))}
            <button
              type="button"
              className="button button--ghost button--compact browser-wizard__open-extensions"
              data-browser-capture-action="pairing-code"
              onClick={handleShowManualPairCode}
            >
              {copy.manualPairCode}
            </button>
          </div>
          <details
            className="browser-wizard__fallback"
            data-testid="settings-browser-unpacked-fallback"
            open
          >
            <summary>{copy.fallbackSummary}</summary>
            <p className="browser-wizard__step-detail">{copy.fallbackDetail}</p>
            <button
              type="button"
              className="browser-wizard__url-chip browser-wizard__path-chip"
              onClick={() => handleCopyText(fallbackFolderPath)}
            >
              <code>{fallbackFolderPath}</code>
              <span>
                {copiedValue === fallbackFolderPath ? (
                  <>
                    <CheckMarkIcon size={12} aria-hidden="true" /> {copy.copyDone}
                  </>
                ) : (
                  ""
                )}
              </span>
            </button>
          </details>
        </li>
      </ol>

      {hasCookieActions ? (
        <div className="browser-wizard__cookies browser-wizard__cookies--visible" data-testid="settings-browser-login-card">
          <span className="browser-wizard__step-title">{copy.cookiesSummary}</span>
          <p className="settings-sheet__note settings-sheet__note--compact">{captureCopy.cookiesBody}</p>
          <p
            className="settings-sheet__note settings-sheet__note--compact"
            data-testid="settings-browser-cookie-status"
          >
            {formatBrowserCookieStatusSummary(language, browserCookieStatus)}
          </p>
          <div className="settings-actions settings-actions--compact">
            {onOpenBrowserLoginWindow ? (
              <button
                type="button"
                className="button button--accent"
                data-browser-capture-action="open-login-profile"
                data-testid="settings-browser-open-login-profile"
                onClick={onOpenBrowserLoginWindow}
              >
                {captureCopy.openLoginWindow}
              </button>
            ) : null}
            {onImportBrowserCookies ? (
              <button
                type="button"
                className="button button--ghost"
                data-browser-capture-action="import-cookies"
                data-testid="settings-browser-import-cookies"
                onClick={onImportBrowserCookies}
              >
                {captureCopy.importCookies}
              </button>
            ) : null}
          </div>
          <p className="settings-sheet__note settings-sheet__note--compact">{captureCopy.openLoginWindowNote}</p>
        </div>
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
