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
  statusWaitingUnpacked: string;
  statusWaitingDrop: string;
  step1Title: string;
  step1PreparingUnpacked: string;
  step1PreparingZip: string;
  step1PrepareUnpacked: string;
  step1FolderHint: string;
  step1DoneUnpacked: string;
  step1Done: string;
  step1DoneWithBrowser: string;
  step1ErrorFallback: string;
  step1RevealHint: string;
  step2Title: string;
  unpackedFlowStep1: string;
  unpackedFlowStep2: string;
  unpackedFlowStep3: string;
  step2AutoNote: string;
  openExtensionsPage: string;
  fallbackSummary: string;
  fallbackZipNote: string;
  fallbackZipAction: string;
  fallbackZipRegenerate: string;
  dragSourceLabel: string;
  dragArrowLabel: string;
  dragTargetLabel: string;
  dragTargetHint: string;
  manualPairCode: string;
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
    statusWaitingUnpacked: "等待加载固定目录后自动连接…",
    statusWaitingDrop: "等待拖入桌面 .zip 后自动连接…",
    step1Title: "① 准备固定自动更新目录（装一次，以后自动同步）",
    step1PreparingUnpacked: "正在同步固定目录并打开扩展页...",
    step1PreparingZip: "正在生成桌面 .zip 并打开扩展页...",
    step1PrepareUnpacked: "同步固定目录并打开扩展页",
    step1FolderHint: "固定扩展目录（点击复制，以后升级自动热更新）：",
    step1DoneUnpacked: "已同步固定目录并打开扩展页：开启开发者模式后点「加载已解压的扩展程序」选中上方目录即可",
    step1Done: "已将 trainer-browser-capture.zip 生成到桌面，请拖入浏览器扩展页",
    step1DoneWithBrowser: "已生成桌面 .zip 并打开浏览器扩展页，直接拖入即可",
    step1ErrorFallback: "准备扩展目录失败，请重试",
    step1RevealHint: "桌面 .zip 路径（点击复制）：",
    step2Title: "② 在浏览器加载一次目录，即可免密连接",
    unpackedFlowStep1: "右上角开启「开发者模式」",
    unpackedFlowStep2: "点「加载已解压的扩展程序」",
    unpackedFlowStep3: "选择 ~/.trainer/browser-capture",
    step2AutoNote: "加载后扩展自动握手连接，上方状态变绿。以后升级 Trainer 会自动热更新，无需重装；点击工具栏图标即可呼出侧边栏或同步本站登录态。",
    openExtensionsPage: "打开浏览器扩展页",
    fallbackSummary: "离线 / 无法选目录？桌面 .zip 备选与手动配对",
    fallbackZipNote: "仅在无法浏览系统隐藏目录时使用。桌面包内置一次性本地握手凭证，之后升级需重新导出并拖入。",
    fallbackZipAction: "生成桌面 .zip 安装包",
    fallbackZipRegenerate: "重新生成桌面 .zip",
    dragSourceLabel: "桌面 trainer-browser-capture.zip",
    dragArrowLabel: "拖入",
    dragTargetLabel: "浏览器扩展页",
    dragTargetHint: "开启「开发者模式」",
    manualPairCode: "手动获取 6 位配对码",
    copyDone: "已复制",
    cookiesSummary: "网站登录态（直接登录 · 免导 Cookie 文件）",
  },
  "en-US": {
    badge: "Companion",
    title: "Browser Extension & Side Panel",
    pitch: "Ask Trainer in your browser side panel while reading papers or docs, clip pages/PDFs, and sync site logins in 1 click.",
    browsers: "Works in Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Connected",
    statusWaitingUnpacked: "Waiting to auto-connect once folder is loaded…",
    statusWaitingDrop: "Waiting for Desktop .zip drop to auto-connect…",
    step1Title: "1. Prepare fixed auto-update folder (load once)",
    step1PreparingUnpacked: "Syncing fixed folder & opening extensions page...",
    step1PreparingZip: "Preparing Desktop .zip & opening extensions page...",
    step1PrepareUnpacked: "Sync Folder & Open Extensions Page",
    step1FolderHint: "Fixed extension folder (click to copy — auto-updates on upgrade):",
    step1DoneUnpacked: "Synced fixed folder & opened extensions page — turn on Developer Mode, click Load unpacked, and select the folder above",
    step1Done: "Saved trainer-browser-capture.zip to Desktop — drop it onto your browser's extensions page",
    step1DoneWithBrowser: "Saved Desktop .zip and opened your extensions page — drag & drop to load",
    step1ErrorFallback: "Could not prepare extension folder. Try again.",
    step1RevealHint: "Desktop .zip path (click to copy):",
    step2Title: "2. Load unpacked once — connects automatically",
    unpackedFlowStep1: "Turn on Developer Mode",
    unpackedFlowStep2: "Click Load unpacked",
    unpackedFlowStep3: "Pick ~/.trainer/browser-capture",
    step2AutoNote: "The extension handshakes automatically once loaded and the badge above turns green. Future Trainer upgrades hot-reload this folder automatically.",
    openExtensionsPage: "Open Extensions Page",
    fallbackSummary: "Offline / cannot pick folder? Desktop .zip & manual pairing",
    fallbackZipNote: "Use only if hidden folders cannot be browsed. Contains a single-use local handshake seed and requires re-dropping after upgrades.",
    fallbackZipAction: "Export Desktop .zip Fallback",
    fallbackZipRegenerate: "Refresh Desktop .zip",
    dragSourceLabel: "Desktop trainer-browser-capture.zip",
    dragArrowLabel: "Drag into",
    dragTargetLabel: "Extensions Page",
    dragTargetHint: "Developer Mode ON",
    manualPairCode: "Show 6-Digit Pairing Code",
    copyDone: "Copied",
    cookiesSummary: "Website Sign-In (Direct login · no cookie exports)",
  },
  "es-ES": {
    badge: "Extensión",
    title: "Extensión y panel lateral del navegador",
    pitch: "Pregunta a Trainer en el panel lateral mientras lees docs o artículos, guarda PDF y sincroniza sesiones web en 1 clic.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Conectada",
    statusWaitingUnpacked: "Esperando conexión automática tras cargar la carpeta…",
    statusWaitingDrop: "Esperando a que arrastres el .zip del Escritorio…",
    step1Title: "1. Prepara la carpeta fija autoactualizable (1 sola carga)",
    step1PreparingUnpacked: "Sincronizando carpeta fija y abriendo extensiones...",
    step1PreparingZip: "Generando .zip en el Escritorio...",
    step1PrepareUnpacked: "Sincronizar carpeta y abrir extensiones",
    step1FolderHint: "Carpeta fija de la extensión (clic para copiar — actualización automática):",
    step1DoneUnpacked: "Carpeta sincronizada y página abierta: activa el Modo desarrollador, pulsa «Cargar descomprimida» y elige la ruta superior",
    step1Done: "trainer-browser-capture.zip guardado en el Escritorio — arrástralo al navegador",
    step1DoneWithBrowser: ".zip guardado en Escritorio y página abierta — arrástralo",
    step1ErrorFallback: "No se pudo preparar la extensión. Inténtalo de nuevo.",
    step1RevealHint: "Ruta .zip en el Escritorio (clic para copiar):",
    step2Title: "2. Carga la carpeta una vez y se conecta sin código",
    unpackedFlowStep1: "Activa «Modo desarrollador»",
    unpackedFlowStep2: "Pulsa «Cargar descomprimida»",
    unpackedFlowStep3: "Elige ~/.trainer/browser-capture",
    step2AutoNote: "Se conecta automáticamente al cargarse y el estado superior pasa a verde. Las futuras versiones de Trainer se recargan solas sin reinstalar.",
    openExtensionsPage: "Abrir página de extensiones",
    fallbackSummary: "¿Modo sin conexión? .zip en Escritorio y código manual",
    fallbackZipNote: "Solo si no puedes seleccionar la carpeta fija. Incluye credenciales locales de un solo uso y no se autoactualiza.",
    fallbackZipAction: "Generar .zip en Escritorio",
    fallbackZipRegenerate: "Regenerar .zip",
    dragSourceLabel: "Escritorio: trainer-browser-capture.zip",
    dragArrowLabel: "Arrastrar a",
    dragTargetLabel: "Página de extensiones",
    dragTargetHint: "Modo desarrollador activo",
    manualPairCode: "Ver código de 6 dígitos",
    copyDone: "Copiado",
    cookiesSummary: "Inicio de sesión web (acceso directo sin exportar cookies)",
  },
  "fr-FR": {
    badge: "Extension",
    title: "Extension et panneau latéral navigateur",
    pitch: "Interrogez Trainer dans le panneau latéral, capturez pages/PDF et synchronisez votre session web en 1 clic.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Connectée",
    statusWaitingUnpacked: "En attente de connexion après chargement du dossier…",
    statusWaitingDrop: "En attente du glisser-déposer du .zip du Bureau…",
    step1Title: "1. Préparer le dossier fixe auto-mis à jour (1 seule installation)",
    step1PreparingUnpacked: "Synchronisation du dossier fixe et ouverture des extensions...",
    step1PreparingZip: "Création du .zip sur le Bureau...",
    step1PrepareUnpacked: "Synchroniser le dossier et ouvrir les extensions",
    step1FolderHint: "Dossier fixe (cliquer pour copier — mise à jour automatique) :",
    step1DoneUnpacked: "Dossier synchronisé et page ouverte : activez le Mode développeur, cliquez sur « Charger l’extension non empaquetée » sur ce dossier",
    step1Done: "trainer-browser-capture.zip prêt sur le Bureau — glissez-le dans le navigateur",
    step1DoneWithBrowser: ".zip prêt sur le Bureau et page ouverte — glissez-déposez",
    step1ErrorFallback: "Impossible de préparer l’extension. Réessayez.",
    step1RevealHint: "Chemin .zip sur le Bureau (cliquer pour copier) :",
    step2Title: "2. Charger le dossier une fois — connexion auto sans code",
    unpackedFlowStep1: "Activer « Mode développeur »",
    unpackedFlowStep2: "Cliquer « Charger non empaquetée »",
    unpackedFlowStep3: "Choisir ~/.trainer/browser-capture",
    step2AutoNote: "Dès le chargement, l’extension se connecte automatiquement (badge vert). Les mises à jour de Trainer rechargent ce dossier toutes seules.",
    openExtensionsPage: "Ouvrir la page des extensions",
    fallbackSummary: "Dossier caché inaccessible ? Option .zip Bureau et code",
    fallbackZipNote: "Option de secours uniquement si le dossier fixe ne peut pas être ouvert. Contient un jeton local à usage unique.",
    fallbackZipAction: "Exporter le .zip Bureau",
    fallbackZipRegenerate: "Régénérer le .zip",
    dragSourceLabel: "Bureau : trainer-browser-capture.zip",
    dragArrowLabel: "Glisser vers",
    dragTargetLabel: "Page des extensions",
    dragTargetHint: "Mode développeur activé",
    manualPairCode: "Afficher le code à 6 chiffres",
    copyDone: "Copié",
    cookiesSummary: "Connexion aux sites (connexion directe sans export)",
  },
  "de-DE": {
    badge: "Erweiterung",
    title: "Browser-Erweiterung & Seitenleiste",
    pitch: "Frage Trainer direkt in der Browser-Seitenleiste, übernimm Seiten/PDFs und synchronisiere Website-Logins mit 1 Klick.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Verbunden",
    statusWaitingUnpacked: "Warte auf automatische Verbindung nach Laden des Ordners…",
    statusWaitingDrop: "Warte auf das Ziehen der Desktop-.zip…",
    step1Title: "1. Festen Auto-Update-Ordner vorbereiten (1× laden)",
    step1PreparingUnpacked: "Synchronisiere Ordner & öffne Erweiterungsseite...",
    step1PreparingZip: "Erstelle Desktop-.zip & öffne Erweiterungsseite...",
    step1PrepareUnpacked: "Ordner synchronisieren & Seite öffnen",
    step1FolderHint: "Fester Erweiterungsordner (klicken zum Kopieren — Auto-Update):",
    step1DoneUnpacked: "Ordner synchronisiert & Seite geöffnet: Entwicklermodus aktivieren, „Entpackte Erweiterung laden“ wählen und obigen Pfad angeben",
    step1Done: "trainer-browser-capture.zip auf dem Desktop gespeichert — einfach in den Browser ziehen",
    step1DoneWithBrowser: "Desktop-.zip bereit & Seite geöffnet — einfach hineinziehen",
    step1ErrorFallback: "Erweiterungsordner konnte nicht vorbereitet werden. Bitte erneut versuchen.",
    step1RevealHint: "Desktop-.zip-Pfad (zum Kopieren klicken):",
    step2Title: "2. Einmal laden — verbindet sich automatisch ohne Code",
    unpackedFlowStep1: "„Entwicklermodus“ aktivieren",
    unpackedFlowStep2: "„Entpackte Erweiterung laden“",
    unpackedFlowStep3: "~/.trainer/browser-capture wählen",
    step2AutoNote: "Nach dem Laden verbindet sich die Erweiterung automatisch und der Status oben wird grün. Künftige Trainer-Updates aktualisieren den Ordner selbstständig.",
    openExtensionsPage: "Erweiterungsseite öffnen",
    fallbackSummary: "Ordner nicht auswählbar? Desktop-.zip & manueller Code",
    fallbackZipNote: "Nur nötig, wenn versteckte Ordner nicht wählbar sind. Enthält ein lokales Einmal-Token und aktualisiert sich nicht automatisch.",
    fallbackZipAction: "Desktop-.zip erstellen",
    fallbackZipRegenerate: "Desktop-.zip neu erstellen",
    dragSourceLabel: "Desktop: trainer-browser-capture.zip",
    dragArrowLabel: "Ziehen auf",
    dragTargetLabel: "Erweiterungsseite",
    dragTargetHint: "Entwicklermodus EIN",
    manualPairCode: "6-stelligen Kopplungscode zeigen",
    copyDone: "Kopiert",
    cookiesSummary: "Website-Anmeldung (Direkt-Login ohne Cookie-Export)",
  },
  "ja-JP": {
    badge: "おすすめ拡張",
    title: "ブラウザ拡張とサイドパネル",
    pitch: "論文やドキュメントを読みながらサイドパネルで質問、Web/PDF 保存、サイトログインの 1 クリック同期が使えます。",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi 対応",
    statusConnected: "自動接続済み",
    statusWaitingUnpacked: "固定フォルダーの読み込み後に自動接続します…",
    statusWaitingDrop: "デスクトップの .zip ドロップを待機中…",
    step1Title: "① 自動更新用フォルダーを準備（1 回読み込むだけ）",
    step1PreparingUnpacked: "固定フォルダーを同期して拡張機能ページを開いています...",
    step1PreparingZip: "デスクトップ .zip を作成して拡張機能ページを開いています...",
    step1PrepareUnpacked: "固定フォルダーを同期して拡張機能ページを開く",
    step1FolderHint: "固定拡張パス（クリックでコピー・次回から自動更新）：",
    step1DoneUnpacked: "固定フォルダーを同期し拡張機能ページを開きました。デベロッパーモードをオンにし「パッケージ化されていない拡張機能を読み込む」で上のパスを選んでください",
    step1Done: "デスクトップに trainer-browser-capture.zip を生成しました。拡張ページへドラッグしてください",
    step1DoneWithBrowser: "デスクトップ .zip を作成し拡張ページを開きました — ドラッグして導入",
    step1ErrorFallback: "拡張フォルダーの準備に失敗しました。もう一度お試しください。",
    step1RevealHint: "デスクトップ .zip パス（クリックでコピー）：",
    step2Title: "② ブラウザで 1 回読み込むだけで自動・コード不要接続",
    unpackedFlowStep1: "「デベロッパーモード」をオン",
    unpackedFlowStep2: "「パッケージ化されていない拡張機能を読み込む」",
    unpackedFlowStep3: "~/.trainer/browser-capture を選択",
    step2AutoNote: "読み込み完了後に自動接続され、上のバッジが緑になります。以後の Trainer アップデートでも再導入なしで自動更新されます。",
    openExtensionsPage: "拡張機能ページを開く",
    fallbackSummary: "固定フォルダーを選べない場合：デスクトップ .zip と手動コード",
    fallbackZipNote: "隠しフォルダーを選べない環境向けの予備手段です。ローカル用ワンタイムトークンを含み、更新時は再読み込みが必要です。",
    fallbackZipAction: "デスクトップ .zip を書き出す",
    fallbackZipRegenerate: "デスクトップ .zip を再生成",
    dragSourceLabel: "デスクトップ trainer-browser-capture.zip",
    dragArrowLabel: "ドラッグ",
    dragTargetLabel: "拡張機能ページ",
    dragTargetHint: "デベロッパーモード ON",
    manualPairCode: "6 桁ペアリングコードを表示",
    copyDone: "コピー済",
    cookiesSummary: "サイトログイン連携（直接ログイン・書き出し不要）",
  },
  "ko-KR": {
    badge: "추천 확장",
    title: "브라우저 확장 및 사이드 패널",
    pitch: "논문·문서를 보며 사이드 패널에서 바로 질문하고 웹페이지·PDF 캡처와 사이트 로그인 1클릭 동기화를 사용하세요.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi 지원",
    statusConnected: "자동 연결됨",
    statusWaitingUnpacked: "고정 폴더 로드 후 자동으로 연결됩니다…",
    statusWaitingDrop: "바탕화면 .zip 드롭 대기 중…",
    step1Title: "① 고정 자동 업데이트 폴더 준비 (1회만 로드)",
    step1PreparingUnpacked: "고정 폴더를 동기화하고 확장 페이지를 여는 중...",
    step1PreparingZip: "바탕화면 .zip 생성 및 확장 페이지 여는 중...",
    step1PrepareUnpacked: "고정 폴더 동기화 및 확장 페이지 열기",
    step1FolderHint: "고정 확장 경로 (클릭하여 복사 · 업그레이드 시 자동 갱신):",
    step1DoneUnpacked: "고정 폴더 동기화 및 확장 페이지 열기 완료: 개발자 모드를 켜고 ‘압축해제된 확장 프로그램을 로드합니다’에서 위 경로를 선택하세요",
    step1Done: "바탕화면에 trainer-browser-capture.zip을 생성했습니다 — 확장 페이지로 끌어다 놓으세요",
    step1DoneWithBrowser: "바탕화면 .zip 생성 및 확장 페이지 열기 완료 — 바로 끌어다 놓으세요",
    step1ErrorFallback: "확장 폴더를 준비하지 못했습니다. 다시 시도해 주세요.",
    step1RevealHint: "바탕화면 .zip 경로 (클릭하여 복사):",
    step2Title: "② 브라우저에 1회 로드하면 코드 없이 자동 연결",
    unpackedFlowStep1: "‘개발자 모드’ 켜기",
    unpackedFlowStep2: "‘압축해제된 확장 프로그램을 로드합니다’",
    unpackedFlowStep3: "~/.trainer/browser-capture 선택",
    step2AutoNote: "로드 즉시 자동 핸드셰이크로 연결되어 상단 상태가 녹색이 됩니다. 이후 Trainer 업데이트마다 재설치 없이 자동 반영됩니다.",
    openExtensionsPage: "확장 프로그램 페이지 열기",
    fallbackSummary: "고정 폴더를 고르기 어렵나요? 바탕화면 .zip 및 수동 페어링",
    fallbackZipNote: "숨김 폴더 탐색이 어려운 환경용 예비 방식입니다. 일회성 로컬 토큰이 포함되며 업그레이드 시 다시 드롭해야 합니다.",
    fallbackZipAction: "바탕화면 .zip 내보내기",
    fallbackZipRegenerate: "바탕화면 .zip 다시 생성",
    dragSourceLabel: "바탕화면 trainer-browser-capture.zip",
    dragArrowLabel: "끌어다 놓기",
    dragTargetLabel: "브라우저 확장 페이지",
    dragTargetHint: "개발자 모드 켜기",
    manualPairCode: "6자리 페어링 코드 보기",
    copyDone: "복사됨",
    cookiesSummary: "웹사이트 로그인 연동 (직접 로그인 · 내보내기 불필요)",
  },
  "pt-BR": {
    badge: "Extensão",
    title: "Extensão e painel lateral do navegador",
    pitch: "Converse com o Trainer no painel lateral, salve páginas/PDFs e sincronize logins de sites em 1 clique.",
    browsers: "Chrome · Edge · Arc · Brave · Opera · Vivaldi",
    statusConnected: "Conectada",
    statusWaitingUnpacked: "Aguardando conexão automática após carregar a pasta…",
    statusWaitingDrop: "Aguardando arrastar o .zip da Área de Trabalho…",
    step1Title: "1. Preparar pasta fixa auto-atualizável (1 só carregamento)",
    step1PreparingUnpacked: "Sincronizando pasta fixa e abrindo extensões...",
    step1PreparingZip: "Gerando .zip na Área de Trabalho...",
    step1PrepareUnpacked: "Sincronizar pasta e abrir extensões",
    step1FolderHint: "Pasta fixa (clique para copiar — atualização automática):",
    step1DoneUnpacked: "Pasta sincronizada e página aberta: ative o Modo desenvolvedor, clique em «Carregar sem compactação» e escolha o caminho acima",
    step1Done: "trainer-browser-capture.zip salvo na Área de Trabalho — arraste para o navegador",
    step1DoneWithBrowser: ".zip salvo na Área de Trabalho e página aberta — basta arrastar",
    step1ErrorFallback: "Não foi possível preparar a extensão. Tente novamente.",
    step1RevealHint: "Caminho do .zip (clique para copiar):",
    step2Title: "2. Carregue uma vez — conecta automaticamente sem código",
    unpackedFlowStep1: "Ative o «Modo desenvolvedor»",
    unpackedFlowStep2: "Clique em «Carregar sem compactação»",
    unpackedFlowStep3: "Escolha ~/.trainer/browser-capture",
    step2AutoNote: "Assim que carregada, a extensão conecta automaticamente e o selo acima fica verde. Futuras versões do Trainer recarregam esta pasta sozinhas.",
    openExtensionsPage: "Abrir página de extensões",
    fallbackSummary: "Não consegue escolher a pasta? .zip na Área de Trabalho e código",
    fallbackZipNote: "Use apenas se pastas ocultas não puderem ser abertas. Contém token local de uso único e exige reexportar ao atualizar.",
    fallbackZipAction: "Gerar .zip na Área de Trabalho",
    fallbackZipRegenerate: "Gerar .zip novamente",
    dragSourceLabel: "Área de Trabalho: trainer-browser-capture.zip",
    dragArrowLabel: "Arrastar para",
    dragTargetLabel: "Página de extensões",
    dragTargetHint: "Modo desenvolvedor ativo",
    manualPairCode: "Ver código de 6 dígitos",
    copyDone: "Copiado",
    cookiesSummary: "Login de sites (acesso direto sem exportar cookies)",
  },
};

const EXTENSION_URLS = ["chrome://extensions", "edge://extensions"] as const;

type Step1State = "idle" | "generating" | "done" | "error";
type Step1Mode = "unpacked" | "zip";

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
  const [step1Mode, setStep1Mode] = useState<Step1Mode>("unpacked");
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
          setStep1Mode(message.payload.zipPath ? "zip" : "unpacked");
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
    // Query current pairing / install status once on mount so already-paired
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

  // After preparing the extension bundle, poll pairing status briefly so the
  // card flips green automatically the moment the browser loads it.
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
    setStep1Mode("zip");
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
    setStep1Mode("unpacked");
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
  const fixedFolderPath = installReceipt?.targetDir || "~/.trainer/browser-capture";
  const step1Done = step1State === "done";
  const step1Busy = step1State === "generating";
  const isZipFlow = step1Mode === "zip";
  const step1BusyLabel = isZipFlow ? copy.step1PreparingZip : copy.step1PreparingUnpacked;
  const zipButtonLabel =
    step1Busy && isZipFlow
      ? copy.step1PreparingZip
      : step1Done && installReceipt?.zipPath
        ? copy.fallbackZipRegenerate
        : copy.fallbackZipAction;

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
            {isZipFlow ? copy.statusWaitingDrop : copy.statusWaitingUnpacked}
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
              {step1Busy && !isZipFlow ? step1BusyLabel : copy.step1PrepareUnpacked}
            </button>
          </div>
          <div className="browser-wizard__path-row">
            <span className="browser-wizard__step-detail">{copy.step1FolderHint}</span>
            <button
              type="button"
              className="browser-wizard__url-chip browser-wizard__path-chip"
              onClick={() => handleCopyText(fixedFolderPath)}
            >
              <code>{fixedFolderPath}</code>
              <span>
                {copiedValue === fixedFolderPath ? (
                  <>
                    <CheckMarkIcon size={12} aria-hidden="true" /> {copy.copyDone}
                  </>
                ) : (
                  ""
                )}
              </span>
            </button>
          </div>
          {step1Done && !isZipFlow ? (
            <p className="browser-wizard__step-done">{copy.step1DoneUnpacked}</p>
          ) : null}
          {step1State === "error" ? (
            <p className="browser-wizard__step-error" role="alert">
              {installReceipt?.errorMessage || copy.step1ErrorFallback}
            </p>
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
            <span className="browser-wizard__drag-pill">{copy.unpackedFlowStep1}</span>
            <span className="browser-wizard__drag-arrow">→</span>
            <span className="browser-wizard__drag-pill">{copy.unpackedFlowStep2}</span>
            <span className="browser-wizard__drag-arrow">→</span>
            <span className="browser-wizard__drag-pill">
              <code>{copy.unpackedFlowStep3}</code>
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
          </div>
          <details
            className="browser-wizard__fallback"
            data-testid="settings-browser-unpacked-fallback"
          >
            <summary>{copy.fallbackSummary}</summary>
            <p className="browser-wizard__step-detail">{copy.fallbackZipNote}</p>
            <div className="browser-wizard__drag-diagram" aria-hidden="false">
              <span className="browser-wizard__drag-pill">{copy.dragSourceLabel}</span>
              <span className="browser-wizard__drag-arrow">→ {copy.dragArrowLabel} →</span>
              <span className="browser-wizard__drag-pill browser-wizard__drag-pill--target">
                <strong>{copy.dragTargetLabel}</strong>
                <small>{copy.dragTargetHint}</small>
              </span>
            </div>
            <div className="browser-wizard__step-actions">
              <button
                type="button"
                className="button button--ghost button--compact"
                data-browser-capture-action="install"
                data-testid="settings-browser-install-extension"
                disabled={step1Busy}
                aria-busy={step1Busy}
                onClick={handleTriggerInstall}
              >
                {zipButtonLabel}
              </button>
              <button
                type="button"
                className="button button--ghost button--compact browser-wizard__open-extensions"
                data-browser-capture-action="pairing-code"
                onClick={handleShowManualPairCode}
              >
                {copy.manualPairCode}
              </button>
            </div>
            {step1Done && isZipFlow ? (
              <p className="browser-wizard__step-done">
                {installReceipt?.openedBrowser ? copy.step1DoneWithBrowser : copy.step1Done}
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
