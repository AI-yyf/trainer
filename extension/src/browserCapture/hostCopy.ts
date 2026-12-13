import { isComposerLanguage, type ComposerLanguage } from '../../../shared/src/types';

/**
 * Host-side browser-capture copy (information bars, action labels and the
 * deep-link diagnostics that surface in the Trainer output channel).
 *
 * Same mechanism as `providerHostCopy.ts`: one table keyed by
 * `ComposerLanguage` (compile-time completeness for all eight languages), a
 * prefix-based locale resolver and a `{placeholder}` formatter. This module
 * deliberately stays free of the `vscode` module (like `installBundle.ts`) so
 * it can be unit-tested without an extension host; callers resolve the UI
 * language themselves and pass it in.
 */

export type BrowserCaptureHostCopyKey =
  | 'installReady'
  | 'installStepExtensions'
  | 'installStepDeveloperMode'
  | 'installStepLoadUnpacked'
  | 'installStepDragZip'
  | 'installStepPair'
  | 'installFolderFallback'
  | 'installZipFallback'
  | 'openExtensionsPage'
  | 'noChromiumBrowserFound'
  | 'browserOpenFailed'
  | 'copyFolderPath'
  | 'revealZipFile'
  | 'copyZipPath'
  | 'copyCode'
  | 'installBundleMissing'
  | 'installFailed'
  | 'installSucceeded'
  | 'installZipSucceeded'
  | 'sidecarUnavailable'
  | 'pairingCodeSummaryOne'
  | 'pairingCodeSummaryMany'
  | 'pairingCodeIssued'
  | 'pairingRegisterFailed'
  | 'pairingRevokedHadCode'
  | 'pairingRevokedIdle'
  | 'pairingRevokeFailed'
  | 'deepLinkIgnoredLog'
  | 'deepLinkUnconfirmedLog'
  | 'deepLinkOpenedLog'
  | 'onboardingPrompt'
  | 'onboardingInstall'
  | 'onboardingNotNow'
  | 'pickBrowserPlaceholder'
  | 'installForBrowserDone'
  | 'onboardingLaunch'
  | 'pickLaunchBrowserPlaceholder'
  | 'launchBrowserDone'
  | 'cookieImportPlaceholder'
  | 'cookieImportDirectLogin'
  | 'cookieImportDirectLoginDetail'
  | 'cookieImportViaExtension'
  | 'cookieImportViaExtensionDetail'
  | 'cookieImportViaExtensionHint'
  | 'loginBrowserUrlPrompt'
  | 'loginBrowserUrlPlaceholder'
  | 'cookieImportFromFile'
  | 'cookieImportFromFileDetail'
  | 'cookieImportFromClipboard'
  | 'cookieImportFromClipboardDetail'
  | 'cookieClearAll'
  | 'cookieClearAllDetail'
  | 'cookieImportSidecarUnavailable'
  | 'cookieImportClipboardEmpty'
  | 'cookieImportClipboardPrompt'
  | 'cookieImportConfirmClipboard'
  | 'cookieImportConfirmButton'
  | 'cookieImportDone'
  | 'cookieImportDoneZero'
  | 'cookieImportFileTooLarge'
  | 'cookieImportFailed'
  | 'cookieClearDone'
  | 'cookieClearFailed';

type BrowserCaptureHostCopyTable = Record<BrowserCaptureHostCopyKey, string>;

export const browserCaptureHostCopyTable: Record<ComposerLanguage, BrowserCaptureHostCopyTable> = {
  'zh-CN': {
    installReady: '{label} 安装包已就绪。',
    installStepExtensions: '1. 打开浏览器的扩展页：chrome://extensions、edge://extensions、brave://extensions、opera://extensions、vivaldi://extensions（Arc 用 arc://extensions）。',
    installStepDeveloperMode: '2. 开启右上角“开发者模式”。',
    installStepLoadUnpacked: '3. 选择“加载已解压的扩展程序”，选中 {dir}（仅需加载一次，今后 Trainer 升级会自动同步）。',
    installStepDragZip: '3. 直接将文件管理器中已选中的 {zip} 拖入浏览器扩展页完成安装（也可点“加载已解压的扩展程序”选择 {dir}）。',
    installStepPair: '4. 安装后扩展将凭预置单次握手自动连接，无需配对码。',
    installFolderFallback: 'Trainer 无法自动打开该文件夹。请在文件管理器中手动打开：{dir}',
    installZipFallback: 'Trainer 无法自动在文件管理器中定位该压缩包。请手动找到并拖入：{zip}',
    openExtensionsPage: '打开扩展页',
    noChromiumBrowserFound: '没有检测到 Chromium 浏览器。请手动打开 Chrome、Edge、Brave、Arc、Opera 或 Vivaldi 的扩展页。',
    browserOpenFailed: 'Trainer 无法打开 {browser}：{reason}',
    copyFolderPath: '复制文件夹路径',
    revealZipFile: '定位 ZIP 安装包',
    copyZipPath: '复制 ZIP 路径',
    copyCode: '复制配对码',
    installBundleMissing:
      '当前 Trainer 构建未内置浏览器采集拓展。请安装包含 browser-capture/ 的 Trainer VSIX。',
    installFailed: 'Trainer 无法安装浏览器采集拓展：{reason}',
    installSucceeded:
      '{label} 已就绪（{dir}）。在浏览器扩展页以“加载已解压的扩展程序”加载一次，今后升级会自动静默同步。',
    installZipSucceeded:
      '{label} 扩展安装包已生成（{zip}）。请在浏览器扩展页开启“开发者模式”后直接拖入该 .zip 安装。',
    sidecarUnavailable: 'Trainer 暂时不可用。',
    pairingCodeSummaryOne: '请在 1 分钟内将此配对码输入 Trainer 采集弹窗（单次有效）。',
    pairingCodeSummaryMany: '请在 {minutes} 分钟内将此配对码输入 Trainer 采集弹窗（单次有效）。',
    pairingCodeIssued: 'Trainer 浏览器配对码已生成。请在 Trainer 采集弹窗中输入。',
    pairingRegisterFailed: 'Trainer 无法注册浏览器配对码：{reason}',
    pairingRevokedHadCode: '浏览器配对已撤销，采集拓展需要重新配对。',
    pairingRevokedIdle: '浏览器配对已撤销，没有等待使用的配对码。',
    pairingRevokeFailed: 'Trainer 无法撤销浏览器配对：{reason}',
    deepLinkIgnoredLog: '已忽略无法识别的深链：{uri}',
    deepLinkUnconfirmedLog: '资源 {resourceId} 的深链在 {attempts} 次尝试后仍无法确认工作台可见',
    deepLinkOpenedLog: '深链已打开资源 {resourceId}（投递尝试 {attempts} 次）',
    onboardingPrompt: '想在浏览器中使用 Trainer 学习侧边栏与一键网页/PDF 采集吗？在浏览器扩展页加载一次 ~/.trainer/browser-capture，今后 Trainer 升级会自动同步，无需重装。',
    onboardingInstall: '准备浏览器扩展',
    onboardingNotNow: '暂不',
    pickBrowserPlaceholder: '选择要打开扩展页的浏览器',
    installForBrowserDone: '已打开 {browser} 的扩展页并定位扩展安装包（{zip}）。开启“开发者模式”后直接拖入该 .zip 即可自动安装并连接，无需配对码。',
    onboardingLaunch: '生成扩展安装包 (.zip)',
    pickLaunchBrowserPlaceholder: '选择要打开扩展页的浏览器',
    launchBrowserDone: '已启动 {browser}（若浏览器未自动载入扩展，请在扩展页开启开发者模式并选择已复制的扩展目录手动加载）。',
    cookieImportPlaceholder: '选择网站登录态同步方式（推荐直接登录，无需手动导文件）',
    cookieImportDirectLogin: '$(globe) 直接打开网站登录（推荐 · 免导出）',
    cookieImportDirectLoginDetail: '像 ChatGPT 一样直接打开网站登录一次，登录态自动保存在本机，无需导出任何 Cookie 文件',
    cookieImportViaExtension: '$(plug) 从日常浏览器一键同步当前网页',
    cookieImportViaExtensionDetail: '在已登录的网页点击工具栏 Trainer 图标 →「导入本站登录 Cookie」，1 秒同步',
    cookieImportViaExtensionHint: '请在已登录目标网站的浏览器标签页中，点击工具栏上的 Trainer 图标，然后点击「导入本站登录 Cookie」即可一键同步。',
    loginBrowserUrlPrompt: '输入要登录的网站网址（留空回车将直接打开登录窗口）',
    loginBrowserUrlPlaceholder: '例如 https://github.com 或直接回车',
    cookieImportFromFile: '高级：从文件导入 (JSON / cookies.txt)',
    cookieImportFromFileDetail: '选择 Chrome Cookie-Editor JSON、Playwright storageState 或 Netscape cookies.txt 文件',
    cookieImportFromClipboard: '从剪贴板直接导入 (自动识别 JSON / cookies.txt)',
    cookieImportFromClipboardDetail: '自动读取剪贴板中的 Cookie 数据并同步到本机运行时状态',
    cookieClearAll: '清空已导入 Cookie',
    cookieClearAllDetail: '清除本机保存的所有已导入站点 Cookie',
    cookieImportSidecarUnavailable: 'Trainer 后台服务尚未就绪，请稍后再试。',
    cookieImportClipboardEmpty: '剪贴板为空，请粘贴 JSON 或 Netscape cookies.txt 格式的 Cookie 数据。',
    cookieImportClipboardPrompt: '粘贴 Chrome JSON、Playwright storageState 或 cookies.txt 内容',
    cookieImportConfirmClipboard: '检测到剪贴板中有 {count} 字符的 Cookie 数据，立即导入？',
    cookieImportConfirmButton: '立即导入',
    cookieImportDone: '已导入 {count} 条登录 Cookie（涉及 {domains} 个域名）。',
    cookieImportDoneZero: '未发现新的有效登录 Cookie（可能已过期或格式不支持）。',
    cookieImportFileTooLarge: '文件超过 5 MiB 上限',
    cookieImportFailed: '导入登录 Cookie 失败：{reason}',
    cookieClearDone: '已清空 {count} 条已导入的登录 Cookie。',
    cookieClearFailed: '清空登录 Cookie 失败：{reason}',
  },
  'en-US': {
    installReady: '{label} is ready.',
    installStepExtensions: '1. Open your browser\'s extensions page: chrome://extensions, edge://extensions, brave://extensions, opera://extensions, vivaldi://extensions (Arc: arc://extensions).',
    installStepDeveloperMode: '2. Turn on Developer mode.',
    installStepLoadUnpacked: '3. Choose "Load unpacked" and select {dir} (load once — future Trainer updates sync automatically).',
    installStepDragZip: '3. Drag {zip} directly onto the browser extensions page to install (or choose "Load unpacked" and select {dir}).',
    installStepPair: '4. Once loaded, it connects automatically with a pre-seeded handshake — no pairing code.',
    installFolderFallback:
      'Trainer could not open the folder automatically. Open this path in your file manager: {dir}',
    installZipFallback:
      'Trainer could not reveal the ZIP archive automatically. Locate and drag this file manually: {zip}',
    openExtensionsPage: 'Open Extensions Page',
    noChromiumBrowserFound: 'No Chromium browser was detected. Open the extensions page of Chrome, Edge, Brave, Arc, Opera or Vivaldi manually.',
    browserOpenFailed: 'Trainer could not open {browser}: {reason}',
    copyFolderPath: 'Copy Folder Path',
    revealZipFile: 'Reveal ZIP Package',
    copyZipPath: 'Copy ZIP Path',
    copyCode: 'Copy Code',
    installBundleMissing:
      'This Trainer build does not bundle the browser capture extension. Install a Trainer VSIX that ships browser-capture/.',
    installFailed: 'Trainer could not install the browser capture extension: {reason}',
    installSucceeded: '{label} is ready in {dir}. Load it unpacked once from your browser\'s extensions page — future updates sync automatically.',
    installZipSucceeded: '{label} package created at {zip}. Turn on Developer mode on your browser\'s extensions page and drag the .zip file directly onto it to install.',
    sidecarUnavailable: 'Trainer is unavailable.',
    pairingCodeSummaryOne:
      'Enter this code in the Trainer Capture popup within 1 minute (single use).',
    pairingCodeSummaryMany:
      'Enter this code in the Trainer Capture popup within {minutes} minutes (single use).',
    pairingCodeIssued:
      'Trainer browser pairing code generated. Enter it in the Trainer Capture popup.',
    pairingRegisterFailed: 'Trainer could not register a browser pairing code: {reason}',
    pairingRevokedHadCode: 'Browser pairing revoked. The capture extension must pair again.',
    pairingRevokedIdle: 'Browser pairing revoked. No code was waiting to be redeemed.',
    pairingRevokeFailed: 'Trainer could not revoke the browser pairing: {reason}',
    deepLinkIgnoredLog: 'ignored unrecognized deep link: {uri}',
    deepLinkUnconfirmedLog:
      'deep link for {resourceId} could not confirm a visible workbench after {attempts} attempts',
    deepLinkOpenedLog:
      'deep link opened resource {resourceId} (delivery attempts: {attempts})',
    onboardingPrompt: 'Want the Trainer side panel and 1-click web/PDF capture in your browser? Load ~/.trainer/browser-capture once in your browser — future Trainer updates sync automatically.',
    onboardingInstall: 'Set Up Browser Extension',
    onboardingNotNow: 'Not now',
    pickBrowserPlaceholder: 'Pick a browser to open its extensions page',
    installForBrowserDone: 'Opened the {browser} extensions page and revealed {zip}. Turn on Developer mode and drag that .zip onto the page — it installs and connects automatically with zero pairing code.',
    onboardingLaunch: 'Generate Extension Package (.zip)',
    pickLaunchBrowserPlaceholder: 'Pick a browser to open its extensions page',
    launchBrowserDone: 'Opened {browser}. If Chrome 137+ disables automatic unpacked loading, load the prepared extension folder manually on your browser extensions page.',
    cookieImportPlaceholder: 'Choose how to connect website sign-in (direct sign-in recommended)',
    cookieImportDirectLogin: '$(globe) Sign in directly on the website (Recommended)',
    cookieImportDirectLoginDetail: 'Open the site in Trainer\'s persistent browser and sign in once — no Cookie files or exports needed',
    cookieImportViaExtension: '$(plug) Sync active tab with 1 click from Browser Extension',
    cookieImportViaExtensionDetail: 'On any signed-in page, click the Trainer toolbar icon → "Import site login cookies"',
    cookieImportViaExtensionHint: 'Switch to your signed-in browser tab, click the Trainer toolbar icon, and click "Import site login cookies" to sync in 1 click.',
    loginBrowserUrlPrompt: 'Website URL to sign in to (leave blank and press Enter for a clean window)',
    loginBrowserUrlPlaceholder: 'e.g. https://github.com or press Enter',
    cookieImportFromFile: 'Advanced: Import from file (JSON / cookies.txt)',
    cookieImportFromFileDetail: 'Select Chrome Cookie-Editor JSON, Playwright storageState, or Netscape cookies.txt',
    cookieImportFromClipboard: 'Import from clipboard (auto-detect JSON / cookies.txt)',
    cookieImportFromClipboardDetail: 'Read cookies from clipboard and sync to local runtime state',
    cookieClearAll: 'Clear imported cookies',
    cookieClearAllDetail: 'Remove all imported site cookies saved in local runtime state',
    cookieImportSidecarUnavailable: 'Trainer sidecar is not ready yet. Try again in a moment.',
    cookieImportClipboardEmpty: 'Clipboard is empty. Paste JSON or Netscape cookies.txt cookie data.',
    cookieImportClipboardPrompt: 'Paste Chrome JSON, Playwright storageState, or cookies.txt text',
    cookieImportConfirmClipboard: 'Detected {count} characters of cookie data in clipboard. Import now?',
    cookieImportConfirmButton: 'Import Now',
    cookieImportDone: 'Imported {count} login cookies ({domains} domain(s)).',
    cookieImportDoneZero: 'No valid non-expired login cookies were imported.',
    cookieImportFileTooLarge: 'File exceeds 5 MiB limit',
    cookieImportFailed: 'Failed to import login cookies: {reason}',
    cookieClearDone: 'Cleared {count} imported login cookie(s).',
    cookieClearFailed: 'Failed to clear login cookies: {reason}',
  },
  'es-ES': {
    installReady: '{label} está listo.',
    installStepExtensions: '1. Abre la página de extensiones de tu navegador: chrome://extensions, edge://extensions, brave://extensions, opera://extensions o vivaldi://extensions (Arc: arc://extensions).',
    installStepDeveloperMode: '2. Activa el modo de desarrollador.',
    installStepLoadUnpacked: '3. Elige «Cargar descomprimida» y selecciona {dir} (cárgala una sola vez: futuras actualizaciones se sincronizan solas).',
    installStepDragZip: '3. Arrastra {zip} directamente a la página de extensiones para instalarlo (o elige «Cargar descomprimida» y selecciona {dir}).',
    installStepPair: '4. Al cargarse se conecta automáticamente sin código.',
    installFolderFallback:
      'Trainer no pudo abrir la carpeta automáticamente. Ábrela manualmente en tu gestor de archivos: {dir}',
    installZipFallback:
      'Trainer no pudo mostrar el archivo ZIP automáticamente. Búscalo y arrástralo manualmente: {zip}',
    openExtensionsPage: 'Abrir página de extensiones',
    noChromiumBrowserFound: 'No se detectó ningún navegador Chromium. Abre manualmente la página de extensiones de Chrome, Edge, Brave, Arc, Opera o Vivaldi.',
    browserOpenFailed: 'Trainer no pudo abrir {browser}: {reason}',
    copyFolderPath: 'Copiar ruta de la carpeta',
    revealZipFile: 'Mostrar paquete ZIP',
    copyZipPath: 'Copiar ruta del ZIP',
    copyCode: 'Copiar código',
    installBundleMissing:
      'Esta versión de Trainer no incluye la extensión de captura. Instala un VSIX de Trainer que incluya browser-capture/.',
    installFailed: 'Trainer no pudo instalar la extensión de captura: {reason}',
    installSucceeded:
      '{label} está listo en {dir}. Cárgala una vez como extensión descomprimida: las próximas actualizaciones se sincronizan solas.',
    installZipSucceeded:
      'Paquete {label} creado en {zip}. Activa el modo desarrollador en la página de extensiones y arrastra el .zip para instalarlo.',
    sidecarUnavailable: 'Trainer no está disponible.',
    pairingCodeSummaryOne:
      'Introduce este código en la ventana de Trainer Capture en 1 minuto (un solo uso).',
    pairingCodeSummaryMany:
      'Introduce este código en la ventana de Trainer Capture en {minutes} minutos (un solo uso).',
    pairingCodeIssued:
      'Código de emparejamiento del navegador generado. Introdúcelo en la ventana de Trainer Capture.',
    pairingRegisterFailed: 'Trainer no pudo registrar un código de emparejamiento: {reason}',
    pairingRevokedHadCode:
      'Emparejamiento del navegador revocado. La extensión de captura debe volver a emparejarse.',
    pairingRevokedIdle:
      'Emparejamiento del navegador revocado. No había ningún código pendiente de usar.',
    pairingRevokeFailed: 'Trainer no pudo revocar el emparejamiento del navegador: {reason}',
    deepLinkIgnoredLog: 'se ignoró un enlace profundo no reconocido: {uri}',
    deepLinkUnconfirmedLog:
      'el enlace profundo de {resourceId} no pudo confirmar un área de trabajo visible tras {attempts} intentos',
    deepLinkOpenedLog:
      'el enlace profundo abrió el recurso {resourceId} (intentos de entrega: {attempts})',
    onboardingPrompt: '¿Quieres el panel lateral de Trainer y la captura web/PDF con un clic en tu navegador? Carga ~/.trainer/browser-capture una sola vez y las futuras actualizaciones se sincronizarán automáticamente.',
    onboardingInstall: 'Configurar extensión del navegador',
    onboardingNotNow: 'Ahora no',
    pickBrowserPlaceholder: 'Elige un navegador para abrir su página de extensiones',
    installForBrowserDone: 'Se abrió la página de extensiones de {browser} y se mostró {zip}. Activa el modo desarrollador y arrastra ese .zip a la página: se instalará y conectará automáticamente sin código.',
    onboardingLaunch: 'Generar paquete de extensión (.zip)',
    pickLaunchBrowserPlaceholder: 'Elige un navegador para abrir su página de extensiones',
    launchBrowserDone: 'Se abrió {browser}. Si tu navegador bloquea la carga automática, carga manualmente la carpeta preparada desde la página de extensiones.',
    cookieImportPlaceholder: 'Elige cómo conectar tu sesión web (inicio directo recomendado)',
    cookieImportDirectLogin: '$(globe) Iniciar sesión directamente en el sitio (Recomendado)',
    cookieImportDirectLoginDetail: 'Abre el sitio en el navegador persistente de Trainer e inicia sesión una vez, sin exportar archivos',
    cookieImportViaExtension: '$(plug) Sincronizar pestaña activa en 1 clic desde la extensión',
    cookieImportViaExtensionDetail: 'En cualquier sitio con sesión iniciada, pulsa el icono de Trainer → «Importar cookies de sesión del sitio»',
    cookieImportViaExtensionHint: 'Ve a tu pestaña con sesión iniciada, pulsa el icono de Trainer y elige «Importar cookies de sesión del sitio».',
    loginBrowserUrlPrompt: 'URL del sitio para iniciar sesión (déjalo vacío y pulsa Intro para abrir ventana)',
    loginBrowserUrlPlaceholder: 'p. ej. https://github.com o pulsa Intro',
    cookieImportFromFile: 'Avanzado: Importar desde archivo (JSON / cookies.txt)',
    cookieImportFromFileDetail: 'Selecciona JSON de Cookie-Editor/Chrome, storageState de Playwright o Netscape cookies.txt',
    cookieImportFromClipboard: 'Importar desde el portapapeles (JSON / cookies.txt)',
    cookieImportFromClipboardDetail: 'Lee las cookies del portapapeles y sincronízalas en el estado local',
    cookieClearAll: 'Borrar cookies importadas',
    cookieClearAllDetail: 'Elimina todas las cookies de sitios guardadas localmente',
    cookieImportSidecarUnavailable: 'El servicio local de Trainer aún no está listo. Inténtalo en un momento.',
    cookieImportClipboardEmpty: 'El portapapeles está vacío. Pega datos de cookies en JSON o Netscape cookies.txt.',
    cookieImportClipboardPrompt: 'Pega JSON de Chrome, Playwright storageState o texto cookies.txt',
    cookieImportConfirmClipboard: 'Se detectaron {count} caracteres de cookies en el portapapeles. ¿Importar ahora?',
    cookieImportConfirmButton: 'Importar ahora',
    cookieImportDone: 'Se importaron {count} cookies de sesión ({domains} dominio(s)).',
    cookieImportDoneZero: 'No se importaron cookies válidas sin caducar.',
    cookieImportFileTooLarge: 'El archivo supera el límite de 5 MiB',
    cookieImportFailed: 'Error al importar cookies de sesión: {reason}',
    cookieClearDone: 'Se eliminaron {count} cookie(s) de sesión importadas.',
    cookieClearFailed: 'Error al borrar las cookies de sesión: {reason}',
  },
  'fr-FR': {
    installReady: '{label} est prêt.',
    installStepExtensions: '1. Ouvrez la page des extensions de votre navigateur : chrome://extensions, edge://extensions, brave://extensions, opera://extensions ou vivaldi://extensions (Arc : arc://extensions).',
    installStepDeveloperMode: '2. Activez le mode développeur.',
    installStepLoadUnpacked: '3. Choisissez « Charger l’extension non empaquetée » et sélectionnez {dir} (une seule fois : les mises à jour suivantes se synchronisent automatiquement).',
    installStepDragZip: '3. Glissez-déposez {zip} directement sur la page des extensions pour l’installer (ou choisissez « Charger l’extension non empaquetée » sur {dir}).',
    installStepPair: '4. Une fois chargée, l’extension se connecte automatiquement sans code.',
    installFolderFallback:
      'Trainer n’a pas pu ouvrir le dossier automatiquement. Ouvrez-le dans votre gestionnaire de fichiers : {dir}',
    installZipFallback:
      'Trainer n’a pas pu afficher l’archive ZIP automatiquement. Localisez et glissez ce fichier manuellement : {zip}',
    openExtensionsPage: 'Ouvrir la page des extensions',
    noChromiumBrowserFound: 'Aucun navigateur Chromium détecté. Ouvrez manuellement la page des extensions de Chrome, Edge, Brave, Arc, Opera ou Vivaldi.',
    browserOpenFailed: 'Trainer n’a pas pu ouvrir {browser} : {reason}',
    copyFolderPath: 'Copier le chemin du dossier',
    revealZipFile: 'Afficher le paquet ZIP',
    copyZipPath: 'Copier le chemin du ZIP',
    copyCode: 'Copier le code',
    installBundleMissing:
      'Cette version de Trainer n’inclut pas l’extension de capture. Installez un VSIX Trainer contenant browser-capture/.',
    installFailed: 'Trainer n’a pas pu installer l’extension de capture : {reason}',
    installSucceeded:
      '{label} est prêt dans {dir}. Chargez-le une fois comme extension non empaquetée : les futures mises à jour se synchroniseront automatiquement.',
    installZipSucceeded:
      'Paquet {label} généré dans {zip}. Activez le mode développeur sur la page des extensions et glissez-y ce fichier .zip pour l’installer.',
    sidecarUnavailable: 'Trainer est indisponible.',
    pairingCodeSummaryOne:
      'Saisissez ce code dans la fenêtre Trainer Capture sous 1 minute (usage unique).',
    pairingCodeSummaryMany:
      'Saisissez ce code dans la fenêtre Trainer Capture sous {minutes} minutes (usage unique).',
    pairingCodeIssued:
      'Code d’association du navigateur généré. Saisissez-le dans la fenêtre Trainer Capture.',
    pairingRegisterFailed: 'Trainer n’a pas pu enregistrer de code d’association : {reason}',
    pairingRevokedHadCode:
      'Association du navigateur révoquée. L’extension de capture doit s’associer à nouveau.',
    pairingRevokedIdle:
      'Association du navigateur révoquée. Aucun code n’attendait d’être utilisé.',
    pairingRevokeFailed: 'Trainer n’a pas pu révoquer l’association du navigateur : {reason}',
    deepLinkIgnoredLog: 'lien profond non reconnu ignoré : {uri}',
    deepLinkUnconfirmedLog:
      'le lien profond de {resourceId} n’a pas pu confirmer un espace de travail visible après {attempts} tentatives',
    deepLinkOpenedLog:
      'le lien profond a ouvert la ressource {resourceId} (tentatives de livraison : {attempts})',
    onboardingPrompt: 'Vous voulez le panneau latéral Trainer et la capture web/PDF en un clic dans votre navigateur ? Chargez ~/.trainer/browser-capture une seule fois : les prochaines mises à jour se synchroniseront automatiquement.',
    onboardingInstall: 'Configurer l’extension navigateur',
    onboardingNotNow: 'Plus tard',
    pickBrowserPlaceholder: 'Choisissez un navigateur pour ouvrir sa page d’extensions',
    installForBrowserDone: 'La page d’extensions de {browser} est ouverte et {zip} est sélectionné. Activez le mode développeur et glissez ce .zip sur la page : installation et connexion automatiques sans code.',
    onboardingLaunch: 'Générer le paquet d’extension (.zip)',
    pickLaunchBrowserPlaceholder: 'Choisissez un navigateur pour ouvrir sa page d’extensions',
    launchBrowserDone: '{browser} a été ouvert. Si le chargement automatique est bloqué, chargez manuellement le dossier préparé depuis la page des extensions.',
    cookieImportPlaceholder: 'Choisissez comment synchroniser vos connexions web (recommandé : connexion directe)',
    cookieImportDirectLogin: '$(globe) Se connecter directement sur le site (Recommandé)',
    cookieImportDirectLoginDetail: 'Ouvre le site dans le navigateur persistant Trainer : connectez-vous une fois, sans exporter de fichiers',
    cookieImportViaExtension: '$(plug) Synchroniser l’onglet actif en 1 clic via l’extension',
    cookieImportViaExtensionDetail: 'Sur une page connectée, cliquez sur l’icône Trainer → « Importer les cookies de connexion du site »',
    cookieImportViaExtensionHint: 'Ouvrez votre onglet connecté, cliquez sur l’icône Trainer puis sur « Importer les cookies de connexion du site ».',
    loginBrowserUrlPrompt: 'URL du site où vous connecter (laissez vide + Entrée pour ouvrir la fenêtre)',
    loginBrowserUrlPlaceholder: 'ex. https://github.com ou appuyez sur Entrée',
    cookieImportFromFile: 'Avancé : Importer depuis un fichier (JSON / cookies.txt)',
    cookieImportFromFileDetail: 'Sélectionnez JSON Cookie-Editor/Chrome, Playwright storageState ou Netscape cookies.txt',
    cookieImportFromClipboard: 'Importer depuis le presse-papiers (JSON / cookies.txt)',
    cookieImportFromClipboardDetail: 'Lit les cookies du presse-papiers et les synchronise dans l’état local',
    cookieClearAll: 'Effacer les cookies importés',
    cookieClearAllDetail: 'Supprime tous les cookies de sites enregistrés localement',
    cookieImportSidecarUnavailable: 'Le service local Trainer n’est pas encore prêt. Réessayez dans un instant.',
    cookieImportClipboardEmpty: 'Le presse-papiers est vide. Collez des cookies au format JSON ou Netscape cookies.txt.',
    cookieImportClipboardPrompt: 'Collez du JSON Chrome, Playwright storageState ou du texte cookies.txt',
    cookieImportConfirmClipboard: '{count} caractères de cookies détectés dans le presse-papiers. Importer maintenant ?',
    cookieImportConfirmButton: 'Importer',
    cookieImportDone: '{count} cookie(s) de connexion importé(s) ({domains} domaine(s)).',
    cookieImportDoneZero: 'Aucun cookie valide non expiré n’a été importé.',
    cookieImportFileTooLarge: 'Le fichier dépasse la limite de 5 MiB',
    cookieImportFailed: 'Échec de l’import des cookies de connexion : {reason}',
    cookieClearDone: '{count} cookie(s) de connexion supprimé(s).',
    cookieClearFailed: 'Échec de la suppression des cookies : {reason}',
  },
  'de-DE': {
    installReady: '{label} ist bereit.',
    installStepExtensions: '1. Öffne die Erweiterungsseite deines Browsers: chrome://extensions, edge://extensions, brave://extensions, opera://extensions oder vivaldi://extensions (Arc: arc://extensions).',
    installStepDeveloperMode: '2. Aktiviere den Entwicklermodus.',
    installStepLoadUnpacked: '3. Wähle „Entpackte Erweiterung laden“ und dann {dir} (einmal laden – künftige Trainer-Updates synchronisieren automatisch).',
    installStepDragZip: '3. Ziehe {zip} direkt auf die Erweiterungsseite des Browsers (alternativ „Entpackte Erweiterung laden“ mit {dir}).',
    installStepPair: '4. Nach dem Laden verbindet sich die Erweiterung automatisch – ohne Code.',
    installFolderFallback:
      'Trainer konnte den Ordner nicht automatisch öffnen. Öffne diesen Pfad selbst im Dateimanager: {dir}',
    installZipFallback:
      'Trainer konnte das ZIP-Archiv nicht automatisch anzeigen. Öffne und ziehe diese Datei manuell: {zip}',
    openExtensionsPage: 'Erweiterungsseite öffnen',
    noChromiumBrowserFound: 'Kein Chromium-Browser gefunden. Öffne die Erweiterungsseite von Chrome, Edge, Brave, Arc, Opera oder Vivaldi manuell.',
    browserOpenFailed: 'Trainer konnte {browser} nicht öffnen: {reason}',
    copyFolderPath: 'Ordnerpfad kopieren',
    revealZipFile: 'ZIP-Paket anzeigen',
    copyZipPath: 'ZIP-Pfad kopieren',
    copyCode: 'Code kopieren',
    installBundleMissing:
      'Diese Trainer-Version enthält die Browser-Erweiterung nicht. Installiere ein Trainer-VSIX mit browser-capture/.',
    installFailed: 'Trainer konnte die Browser-Erweiterung nicht installieren: {reason}',
    installSucceeded:
      '{label} ist in {dir} bereit. Lade sie einmal entpackt im Browser – künftige Updates werden automatisch synchronisiert.',
    installZipSucceeded:
      '{label}-Paket erstellt unter {zip}. Aktiviere den Entwicklermodus auf der Erweiterungsseite und ziehe die .zip-Datei direkt hinein.',
    sidecarUnavailable: 'Trainer ist nicht verfügbar.',
    pairingCodeSummaryOne:
      'Gib diesen Code innerhalb von 1 Minute im Trainer-Capture-Fenster ein (einmalig verwendbar).',
    pairingCodeSummaryMany:
      'Gib diesen Code innerhalb von {minutes} Minuten im Trainer-Capture-Fenster ein (einmalig verwendbar).',
    pairingCodeIssued:
      'Browser-Kopplungscode erstellt. Gib ihn im Trainer-Capture-Fenster ein.',
    pairingRegisterFailed: 'Trainer konnte keinen Browser-Kopplungscode registrieren: {reason}',
    pairingRevokedHadCode:
      'Browser-Kopplung aufgehoben. Die Erweiterung muss erneut koppeln.',
    pairingRevokedIdle:
      'Browser-Kopplung aufgehoben. Es wartete kein Code auf die Verwendung.',
    pairingRevokeFailed: 'Trainer konnte die Browser-Kopplung nicht aufheben: {reason}',
    deepLinkIgnoredLog: 'unbekannter Deep-Link ignoriert: {uri}',
    deepLinkUnconfirmedLog:
      'Deep-Link für {resourceId} konnte nach {attempts} Versuchen kein sichtbares Workbench-Fenster bestätigen',
    deepLinkOpenedLog:
      'Deep-Link hat Ressource {resourceId} geöffnet (Zustellversuche: {attempts})',
    onboardingPrompt: 'Trainer-Seitenleiste und Ein-Klick-Web-/PDF-Erfassung im Browser nutzen? Lade ~/.trainer/browser-capture einmalig – künftige Trainer-Updates synchronisieren sich automatisch.',
    onboardingInstall: 'Browser-Erweiterung einrichten',
    onboardingNotNow: 'Später',
    pickBrowserPlaceholder: 'Browser wählen, um dessen Erweiterungsseite zu öffnen',
    installForBrowserDone: 'Die Erweiterungsseite von {browser} wurde geöffnet und {zip} markiert. Aktiviere den Entwicklermodus und ziehe die .zip-Datei hinein – Installation und Verbindung erfolgen automatisch ohne Code.',
    onboardingLaunch: 'Erweiterungspaket erzeugen (.zip)',
    pickLaunchBrowserPlaceholder: 'Browser wählen, um dessen Erweiterungsseite zu öffnen',
    launchBrowserDone: '{browser} wurde geöffnet. Falls das automatische Laden blockiert ist, lade den vorbereiteten Ordner manuell auf der Erweiterungsseite.',
    cookieImportPlaceholder: 'Website-Anmeldung verbinden (Direkt-Login empfohlen)',
    cookieImportDirectLogin: '$(globe) Direkt auf der Website anmelden (Empfohlen)',
    cookieImportDirectLoginDetail: 'Öffnet die Website im persistenten Trainer-Browser – einmal anmelden, ohne Cookie-Dateien zu exportieren',
    cookieImportViaExtension: '$(plug) Aktiven Tab per 1-Klick aus der Browser-Erweiterung synchronisieren',
    cookieImportViaExtensionDetail: 'Auf einer angemeldeten Seite das Trainer-Symbol → „Login-Cookies dieser Website importieren“ klicken',
    cookieImportViaExtensionHint: 'Wechsle zu deinem angemeldeten Browser-Tab, klicke auf das Trainer-Symbol und dann auf „Login-Cookies dieser Website importieren“.',
    loginBrowserUrlPrompt: 'Website-URL zum Anmelden (leer lassen + Enter öffnet das Fenster direkt)',
    loginBrowserUrlPlaceholder: 'z. B. https://github.com oder Enter drücken',
    cookieImportFromFile: 'Erweitert: Aus Datei importieren (JSON / cookies.txt)',
    cookieImportFromFileDetail: 'Chrome Cookie-Editor JSON, Playwright storageState oder Netscape cookies.txt auswählen',
    cookieImportFromClipboard: 'Aus Zwischenablage importieren (JSON / cookies.txt)',
    cookieImportFromClipboardDetail: 'Cookies aus der Zwischenablage lesen und lokal synchronisieren',
    cookieClearAll: 'Importierte Cookies löschen',
    cookieClearAllDetail: 'Alle lokal gespeicherten importierten Website-Cookies entfernen',
    cookieImportSidecarUnavailable: 'Der Trainer-Hintergrunddienst ist noch nicht bereit. Bitte gleich erneut versuchen.',
    cookieImportClipboardEmpty: 'Die Zwischenablage ist leer. Füge Cookie-Daten im JSON- oder Netscape-cookies.txt-Format ein.',
    cookieImportClipboardPrompt: 'Chrome-JSON, Playwright storageState oder cookies.txt-Text einfügen',
    cookieImportConfirmClipboard: '{count} Zeichen Cookie-Daten in der Zwischenablage erkannt. Jetzt importieren?',
    cookieImportConfirmButton: 'Jetzt importieren',
    cookieImportDone: '{count} Login-Cookie(s) importiert ({domains} Domain(s)).',
    cookieImportDoneZero: 'Keine gültigen, nicht abgelaufenen Login-Cookies importiert.',
    cookieImportFileTooLarge: 'Die Datei überschreitet das Limit von 5 MiB',
    cookieImportFailed: 'Cookie-Import fehlgeschlagen: {reason}',
    cookieClearDone: '{count} importierte(s) Login-Cookie(s) gelöscht.',
    cookieClearFailed: 'Cookies konnten nicht gelöscht werden: {reason}',
  },
  'ja-JP': {
    installReady: '{label} のインストールパッケージを準備しました。',
    installStepExtensions: '1. ブラウザーの拡張機能ページを開きます：chrome://extensions、edge://extensions、brave://extensions、opera://extensions、vivaldi://extensions（Arc は arc://extensions）。',
    installStepDeveloperMode: '2. 右上のデベロッパーモードをオンにします。',
    installStepLoadUnpacked:
      '3.「パッケージ化されていない拡張機能を読み込む」を選び、{dir} を指定します（1 回だけで以後の更新は自動同期されます）。',
    installStepDragZip:
      '3. 選択された {zip} を拡張機能ページへそのままドラッグ＆ドロップしてインストールします（または「パッケージ化されていない拡張機能を読み込む」で {dir} を選択）。',
    installStepPair: '4. 読み込み後、事前ハンドシェイクによりコード不要で自動接続されます。',
    installFolderFallback:
      'Trainer はフォルダーを自動で開けませんでした。ファイルマネージャーで次のパスを開いてください：{dir}',
    installZipFallback:
      'Trainer は ZIP ファイルを自動で表示できませんでした。次のファイルを手動で開いてドラッグしてください：{zip}',
    openExtensionsPage: '拡張機能ページを開く',
    noChromiumBrowserFound: 'Chromium 系ブラウザーが見つかりません。Chrome、Edge、Brave、Arc、Opera、Vivaldi の拡張機能ページを手動で開いてください。',
    browserOpenFailed: 'Trainer は {browser} を開けませんでした：{reason}',
    copyFolderPath: 'フォルダーのパスをコピー',
    revealZipFile: 'ZIP パッケージを表示',
    copyZipPath: 'ZIP パスをコピー',
    copyCode: 'コードをコピー',
    installBundleMissing:
      'この Trainer ビルドにはブラウザーキャプチャ拡張機能が含まれていません。browser-capture/ を含む Trainer VSIX をインストールしてください。',
    installFailed: 'Trainer はブラウザーキャプチャ拡張機能をインストールできませんでした：{reason}',
    installSucceeded:
      '{label} を {dir} に準備しました。拡張機能ページから 1 回読み込むと、以後のアップデートは自動同期されます。',
    installZipSucceeded:
      '{label} パッケージを {zip} に作成しました。拡張機能ページでデベロッパーモードをオンにし、この .zip をドラッグ＆ドロップしてインストールしてください。',
    sidecarUnavailable: 'Trainer を利用できません。',
    pairingCodeSummaryOne:
      'このコードを 1 分以内に Trainer Capture のポップアップへ入力してください（1 回限り有効）。',
    pairingCodeSummaryMany:
      'このコードを {minutes} 分以内に Trainer Capture のポップアップへ入力してください（1 回限り有効）。',
    pairingCodeIssued:
      'ブラウザーのペアリングコードを発行しました。Trainer Capture のポップアップへ入力してください。',
    pairingRegisterFailed: 'Trainer はブラウザーのペアリングコードを登録できませんでした：{reason}',
    pairingRevokedHadCode:
      'ブラウザーのペアリングを解除しました。キャプチャ拡張機能は再ペアリングが必要です。',
    pairingRevokedIdle:
      'ブラウザーのペアリングを解除しました。使用待ちのコードはありませんでした。',
    pairingRevokeFailed: 'Trainer はブラウザーのペアリングを解除できませんでした：{reason}',
    deepLinkIgnoredLog: '認識できないディープリンクを無視しました：{uri}',
    deepLinkUnconfirmedLog:
      '{resourceId} のディープリンクは {attempts} 回試行してもワークベンチの表示を確認できませんでした',
    deepLinkOpenedLog:
      'ディープリンクでリソース {resourceId} を開きました（配信試行: {attempts} 回）',
    onboardingPrompt: 'ブラウザーで Trainer 学習サイドパネルやワンクリック Web/PDF 取り込みを使いますか？~/.trainer/browser-capture を 1 回読み込むだけで、以後の更新は自動同期されます。',
    onboardingInstall: 'ブラウザー拡張を設定',
    onboardingNotNow: '今はしない',
    pickBrowserPlaceholder: '拡張機能ページを開くブラウザーを選択',
    installForBrowserDone: '{browser} の拡張機能ページを開き、{zip} を表示しました。デベロッパーモードをオンにして .zip をドラッグ＆ドロップすると、インストールと自動接続が完了します。',
    onboardingLaunch: '拡張パッケージを生成 (.zip)',
    pickLaunchBrowserPlaceholder: '拡張機能ページを開くブラウザーを選択',
    launchBrowserDone: '{browser} を起動しました。自動読み込みが無効な場合は、拡張機能ページから準備済みフォルダーを手動で読み込んでください。',
    cookieImportPlaceholder: 'サイトログインの連携方法を選択（直接ログイン推奨）',
    cookieImportDirectLogin: '$(globe) サイトを開いて直接ログイン（推奨・書き出し不要）',
    cookieImportDirectLoginDetail: 'Trainer の永続ブラウザーでサイトを開き一度ログインするだけ。Cookie ファイルの書き出しは不要です',
    cookieImportViaExtension: '$(plug) ブラウザー拡張から現在のタブを 1 クリック同期',
    cookieImportViaExtensionDetail: 'ログイン済みページでツールバーの Trainer アイコン →「このサイトのログイン Cookie を取り込む」をクリック',
    cookieImportViaExtensionHint: 'ログイン済みのタブでツールバーの Trainer アイコンを押し、「このサイトのログイン Cookie を取り込む」をクリックしてください。',
    loginBrowserUrlPrompt: 'ログインするサイトの URL（空欄のまま Enter でウィンドウを開きます）',
    loginBrowserUrlPlaceholder: '例: https://github.com またはそのまま Enter',
    cookieImportFromFile: '詳細: ファイルから取り込む (JSON / cookies.txt)',
    cookieImportFromFileDetail: 'Chrome Cookie-Editor JSON、Playwright storageState、または Netscape cookies.txt を選択',
    cookieImportFromClipboard: 'クリップボードから取り込む (JSON / cookies.txt 自動判定)',
    cookieImportFromClipboardDetail: 'クリップボード内の Cookie を読み取りローカルランタイム状態へ同期します',
    cookieClearAll: '取り込み済み Cookie を消去',
    cookieClearAllDetail: 'ローカルに保存されたすべてのサイト Cookie を削除します',
    cookieImportSidecarUnavailable: 'Trainer のローカルサービスがまだ準備できていません。しばらくしてから再試行してください。',
    cookieImportClipboardEmpty: 'クリップボードが空です。JSON または Netscape cookies.txt 形式の Cookie を貼り付けてください。',
    cookieImportClipboardPrompt: 'Chrome JSON、Playwright storageState、または cookies.txt を貼り付け',
    cookieImportConfirmClipboard: 'クリップボードに {count} 文字の Cookie データが見つかりました。今すぐ取り込みますか？',
    cookieImportConfirmButton: '今すぐ取り込む',
    cookieImportDone: '{domains} 件のドメインから {count} 件のログイン Cookie を取り込みました。',
    cookieImportDoneZero: '有効期限内のログイン Cookie は見つかりませんでした。',
    cookieImportFileTooLarge: 'ファイルが 5 MiB の上限を超えています',
    cookieImportFailed: 'ログイン Cookie の取り込みに失敗しました：{reason}',
    cookieClearDone: '{count} 件の取り込み済みログイン Cookie を消去しました。',
    cookieClearFailed: 'ログイン Cookie の消去に失敗しました：{reason}',
  },
  'ko-KR': {
    installReady: '{label} 설치 패키지가 준비되었습니다.',
    installStepExtensions: '1. 브라우저의 확장 프로그램 페이지를 엽니다: chrome://extensions, edge://extensions, brave://extensions, opera://extensions, vivaldi://extensions (Arc: arc://extensions).',
    installStepDeveloperMode: '2. 오른쪽 상단 개발자 모드를 켭니다.',
    installStepLoadUnpacked: '3. "압축해제된 확장 프로그램을 로드"를 선택하고 {dir}을(를) 지정합니다(1회만 로드하면 이후 업데이트가 자동 동기화됩니다).',
    installStepDragZip: '3. 선택된 {zip} 파일을 브라우저 확장 프로그램 페이지로 바로 끌어다 놓아 설치합니다(또는 "압축해제된 확장 프로그램을 로드"에서 {dir} 선택).',
    installStepPair: '4. 설치 후 사전 핸드셰이크로 코드 없이 자동 연결됩니다.',
    installFolderFallback:
      'Trainer가 폴더를 자동으로 열지 못했습니다. 파일 관리자에서 다음 경로를 직접 여세요: {dir}',
    installZipFallback:
      'Trainer가 ZIP 파일을 자동으로 표시하지 못했습니다. 다음 파일을 직접 찾아 끌어다 놓으세요: {zip}',
    openExtensionsPage: '확장 프로그램 페이지 열기',
    noChromiumBrowserFound: 'Chromium 브라우저를 찾지 못했습니다. Chrome, Edge, Brave, Arc, Opera, Vivaldi의 확장 프로그램 페이지를 직접 여세요.',
    browserOpenFailed: 'Trainer가 {browser}을(를) 열지 못했습니다: {reason}',
    copyFolderPath: '폴더 경로 복사',
    revealZipFile: 'ZIP 패키지 표시',
    copyZipPath: 'ZIP 경로 복사',
    copyCode: '코드 복사',
    installBundleMissing:
      '이 Trainer 빌드에는 브라우저 캡처 확장이 포함되어 있지 않습니다. browser-capture/가 포함된 Trainer VSIX를 설치하세요.',
    installFailed: 'Trainer가 브라우저 캡처 확장을 설치하지 못했습니다: {reason}',
    installSucceeded:
      '{label}이(가) {dir}에 준비되었습니다. 브라우저 확장 프로그램 페이지에서 한 번만 로드하면 이후 업데이트가 자동 동기화됩니다.',
    installZipSucceeded:
      '{label} 패키지를 생성했습니다({zip}). 브라우저 확장 페이지에서 개발자 모드를 켜고 .zip 파일을 끌어다 놓아 설치하세요.',
    sidecarUnavailable: 'Trainer를 사용할 수 없습니다.',
    pairingCodeSummaryOne: '1분 안에 이 코드를 Trainer Capture 팝업에 입력하세요(1회용).',
    pairingCodeSummaryMany: '{minutes}분 안에 이 코드를 Trainer Capture 팝업에 입력하세요(1회용).',
    pairingCodeIssued:
      '브라우저 페어링 코드가 생성되었습니다. Trainer Capture 팝업에 입력하세요.',
    pairingRegisterFailed: 'Trainer가 브라우저 페어링 코드를 등록하지 못했습니다: {reason}',
    pairingRevokedHadCode:
      '브라우저 페어링을 해제했습니다. 캡처 확장을 다시 페어링해야 합니다.',
    pairingRevokedIdle: '브라우저 페어링을 해제했습니다. 대기 중이던 코드는 없습니다.',
    pairingRevokeFailed: 'Trainer가 브라우저 페어링을 해제하지 못했습니다: {reason}',
    deepLinkIgnoredLog: '알 수 없는 딥링크를 무시했습니다: {uri}',
    deepLinkUnconfirmedLog:
      '{resourceId} 딥링크가 {attempts}회 시도 후에도 워크벤치 표시를 확인하지 못했습니다',
    deepLinkOpenedLog:
      '딥링크로 리소스 {resourceId}을(를) 열었습니다(전달 시도: {attempts}회)',
    onboardingPrompt: '브라우저에서 Trainer 학습 사이드 패널과 원클릭 웹/PDF 수집을 사용하시겠습니까? ~/.trainer/browser-capture 폴더를 한 번만 로드하면 이후 Trainer 업데이트가 자동 동기화됩니다.',
    onboardingInstall: '브라우저 확장 설정',
    onboardingNotNow: '나중에',
    pickBrowserPlaceholder: '확장 프로그램 페이지를 열 브라우저 선택',
    installForBrowserDone: '{browser} 확장 페이지를 열고 {zip} 파일을 표시했습니다. 개발자 모드를 켜고 해당 .zip을 끌어다 놓으면 코드 없이 자동 설치 및 연결됩니다.',
    onboardingLaunch: '확장 패키지 생성 (.zip)',
    pickLaunchBrowserPlaceholder: '확장 프로그램 페이지를 열 브라우저 선택',
    launchBrowserDone: '{browser}을(를) 열었습니다. 자동 로드가 제한된 경우 확장 프로그램 페이지에서 준비된 폴더를 수동으로 로드하세요.',
    cookieImportPlaceholder: '웹사이트 로그인 연동 방식 선택 (직접 로그인 권장)',
    cookieImportDirectLogin: '$(globe) 웹사이트에서 바로 로그인 (권장 · 내보내기 불필요)',
    cookieImportDirectLoginDetail: 'Trainer 영구 브라우저에서 한 번만 로그인하면 자동 유지됩니다. 별도 쿠키 파일 내보내기가 필요 없습니다',
    cookieImportViaExtension: '$(plug) 브라우저 확장에서 현재 탭 원클릭 동기화',
    cookieImportViaExtensionDetail: '로그인된 페이지에서 툴바 Trainer 아이콘 → ‘이 사이트의 로그인 쿠키 가져오기’ 클릭',
    cookieImportViaExtensionHint: '로그인된 브라우저 탭에서 툴바의 Trainer 아이콘을 누르고 ‘이 사이트의 로그인 쿠키 가져오기’를 클릭하세요.',
    loginBrowserUrlPrompt: '로그인할 웹사이트 URL 입력 (비워 두고 Enter를 누르면 빈 로그인 창 열기)',
    loginBrowserUrlPlaceholder: '예: https://github.com 또는 바로 Enter',
    cookieImportFromFile: '고급: 파일에서 가져오기 (JSON / cookies.txt)',
    cookieImportFromFileDetail: 'Chrome Cookie-Editor JSON, Playwright storageState 또는 Netscape cookies.txt 선택',
    cookieImportFromClipboard: '클립보드에서 바로 가져오기 (JSON / cookies.txt 자동 인식)',
    cookieImportFromClipboardDetail: '클립보드의 쿠키 데이터를 읽어 로컬 런타임 상태에 동기화합니다',
    cookieClearAll: '가져온 쿠키 비우기',
    cookieClearAllDetail: '로컬에 저장된 모든 사이트 쿠키를 삭제합니다',
    cookieImportSidecarUnavailable: 'Trainer 백그라운드 서비스가 아직 준비되지 않았습니다. 잠시 후 다시 시도하세요.',
    cookieImportClipboardEmpty: '클립보드가 비어 있습니다. JSON 또는 Netscape cookies.txt 형식의 쿠키를 붙여넣으세요.',
    cookieImportClipboardPrompt: 'Chrome JSON, Playwright storageState 또는 cookies.txt 내용을 붙여넣으세요',
    cookieImportConfirmClipboard: '클립보드에서 {count}자의 쿠키 데이터를 감지했습니다. 지금 가져올까요?',
    cookieImportConfirmButton: '지금 가져오기',
    cookieImportDone: '{domains}개 도메인에서 로그인 쿠키 {count}개를 가져왔습니다.',
    cookieImportDoneZero: '유효한 미만료 로그인 쿠키를 가져오지 못했습니다.',
    cookieImportFileTooLarge: '파일이 5 MiB 제한을 초과했습니다',
    cookieImportFailed: '로그인 쿠키 가져오기 실패: {reason}',
    cookieClearDone: '가져온 로그인 쿠키 {count}개를 비웠습니다.',
    cookieClearFailed: '로그인 쿠키 비우기 실패: {reason}',
  },
  'pt-BR': {
    installReady: '{label} está pronto.',
    installStepExtensions: '1. Abra a página de extensões do seu navegador: chrome://extensions, edge://extensions, brave://extensions, opera://extensions ou vivaldi://extensions (Arc: arc://extensions).',
    installStepDeveloperMode: '2. Ative o modo de desenvolvedor.',
    installStepLoadUnpacked: '3. Escolha "Carregar sem compactação" e selecione {dir} (carregue uma vez — futuras atualizações sincronizam automaticamente).',
    installStepDragZip: '3. Arraste {zip} diretamente para a página de extensões para instalar (ou escolha "Carregar sem compactação" em {dir}).',
    installStepPair: '4. Após carregar, a conexão é automática sem código.',
    installFolderFallback:
      'O Trainer não conseguiu abrir a pasta automaticamente. Abra este caminho no gerenciador de arquivos: {dir}',
    installZipFallback:
      'O Trainer não conseguiu mostrar o arquivo ZIP automaticamente. Localize e arraste manualmente: {zip}',
    openExtensionsPage: 'Abrir página de extensões',
    noChromiumBrowserFound: 'Nenhum navegador Chromium foi detectado. Abra manualmente a página de extensões do Chrome, Edge, Brave, Arc, Opera ou Vivaldi.',
    browserOpenFailed: 'O Trainer não conseguiu abrir {browser}: {reason}',
    copyFolderPath: 'Copiar caminho da pasta',
    revealZipFile: 'Mostrar pacote ZIP',
    copyZipPath: 'Copiar caminho do ZIP',
    copyCode: 'Copiar código',
    installBundleMissing:
      'Esta versão do Trainer não inclui a extensão de captura. Instale um VSIX do Trainer que inclua browser-capture/.',
    installFailed: 'O Trainer não conseguiu instalar a extensão de captura: {reason}',
    installSucceeded:
      '{label} está pronto em {dir}. Carregue-o uma vez sem compactação no navegador — futuras atualizações sincronizam automaticamente.',
    installZipSucceeded:
      'Pacote {label} gerado em {zip}. Ative o modo desenvolvedor na página de extensões e arraste o .zip para instalar.',
    sidecarUnavailable: 'O Trainer está indisponível.',
    pairingCodeSummaryOne:
      'Digite este código na janela do Trainer Capture em até 1 minuto (uso único).',
    pairingCodeSummaryMany:
      'Digite este código na janela do Trainer Capture em até {minutes} minutos (uso único).',
    pairingCodeIssued:
      'Código de emparelhamento do navegador gerado. Digite-o na janela do Trainer Capture.',
    pairingRegisterFailed:
      'O Trainer não conseguiu registrar um código de emparelhamento: {reason}',
    pairingRevokedHadCode:
      'Emparelhamento do navegador revogado. A extensão de captura precisa emparelhar novamente.',
    pairingRevokedIdle:
      'Emparelhamento do navegador revogado. Nenhum código aguardava uso.',
    pairingRevokeFailed:
      'O Trainer não conseguiu revogar o emparelhamento do navegador: {reason}',
    deepLinkIgnoredLog: 'link profundo não reconhecido ignorado: {uri}',
    deepLinkUnconfirmedLog:
      'o link profundo de {resourceId} não conseguiu confirmar um workbench visível após {attempts} tentativas',
    deepLinkOpenedLog:
      'o link profundo abriu o recurso {resourceId} (tentativas de entrega: {attempts})',
    onboardingPrompt: 'Quer usar o painel lateral do Trainer e a captura web/PDF em 1 clique no navegador? Carregue ~/.trainer/browser-capture uma única vez — futuras atualizações do Trainer sincronizam automaticamente.',
    onboardingInstall: 'Configurar extensão do navegador',
    onboardingNotNow: 'Agora não',
    pickBrowserPlaceholder: 'Escolha um navegador para abrir a página de extensões',
    installForBrowserDone: 'A página de extensões do {browser} foi aberta e {zip} foi destacado. Ative o modo desenvolvedor e arraste esse .zip para a página: a instalação e a conexão são automáticas, sem código.',
    onboardingLaunch: 'Gerar pacote da extensão (.zip)',
    pickLaunchBrowserPlaceholder: 'Escolha um navegador para abrir a página de extensões',
    launchBrowserDone: '{browser} foi aberto. Se o navegador bloquear o carregamento automático, carregue manualmente a pasta preparada na página de extensões.',
    cookieImportPlaceholder: 'Escolha como conectar o login de sites (login direto recomendado)',
    cookieImportDirectLogin: '$(globe) Entrar diretamente no site (Recomendado)',
    cookieImportDirectLoginDetail: 'Abre o site no navegador persistente do Trainer — entre uma vez sem exportar nenhum arquivo de cookie',
    cookieImportViaExtension: '$(plug) Sincronizar aba atual em 1 clique pela extensão',
    cookieImportViaExtensionDetail: 'Em qualquer site logado, clique no ícone do Trainer → «Importar cookies de login deste site»',
    cookieImportViaExtensionHint: 'Vá até a aba onde você está logado, clique no ícone do Trainer e escolha «Importar cookies de login deste site».',
    loginBrowserUrlPrompt: 'URL do site para fazer login (deixe vazio e aperte Enter para abrir a janela)',
    loginBrowserUrlPlaceholder: 'ex.: https://github.com ou aperte Enter',
    cookieImportFromFile: 'Avançado: Importar de arquivo (JSON / cookies.txt)',
    cookieImportFromFileDetail: 'Selecione JSON do Cookie-Editor/Chrome, Playwright storageState ou Netscape cookies.txt',
    cookieImportFromClipboard: 'Importar da área de transferência (JSON / cookies.txt)',
    cookieImportFromClipboardDetail: 'Lê os cookies da área de transferência e sincroniza no estado local',
    cookieClearAll: 'Limpar cookies importados',
    cookieClearAllDetail: 'Remove todos os cookies de sites importados salvos localmente',
    cookieImportSidecarUnavailable: 'O serviço local do Trainer ainda não está pronto. Tente novamente em instantes.',
    cookieImportClipboardEmpty: 'A área de transferência está vazia. Cole cookies em JSON ou Netscape cookies.txt.',
    cookieImportClipboardPrompt: 'Cole JSON do Chrome, Playwright storageState ou texto cookies.txt',
    cookieImportConfirmClipboard: '{count} caracteres de cookies detectados na área de transferência. Importar agora?',
    cookieImportConfirmButton: 'Importar agora',
    cookieImportDone: '{count} cookie(s) de login importados ({domains} domínio(s)).',
    cookieImportDoneZero: 'Nenhum cookie de login válido e não expirado foi importado.',
    cookieImportFileTooLarge: 'O arquivo excede o limite de 5 MiB',
    cookieImportFailed: 'Falha ao importar cookies de login: {reason}',
    cookieClearDone: '{count} cookie(s) de login importados foram removidos.',
    cookieClearFailed: 'Falha ao limpar cookies de login: {reason}',
  },
};

const LOCALE_PREFIXES: ReadonlyArray<[string, ComposerLanguage]> = [
  ['zh', 'zh-CN'],
  ['en', 'en-US'],
  ['es', 'es-ES'],
  ['fr', 'fr-FR'],
  ['de', 'de-DE'],
  ['ja', 'ja-JP'],
  ['ko', 'ko-KR'],
  ['pt', 'pt-BR'],
];

/**
 * Resolve a VS Code UI language tag to one of the eight supported languages by
 * simple prefix match (zh-TW → zh-CN, en-GB → en-US, es-419 → es-ES,
 * pt-PT → pt-BR); anything unrecognized or empty falls back to en-US.
 */
export function resolveBrowserCaptureCopyLanguage(language: unknown): ComposerLanguage {
  if (isComposerLanguage(language)) {
    return language;
  }
  const value = typeof language === 'string' ? language.trim().toLowerCase() : '';
  if (!value) {
    return 'en-US';
  }
  for (const [prefix, resolved] of LOCALE_PREFIXES) {
    if (value === prefix || value.startsWith(`${prefix}-`) || value.startsWith(`${prefix}_`)) {
      return resolved;
    }
  }
  return 'en-US';
}

export function browserCaptureHostCopy(
  language: ComposerLanguage | undefined,
  key: BrowserCaptureHostCopyKey,
  params?: Record<string, string | number>,
): string {
  const table = browserCaptureHostCopyTable[language ?? 'en-US'] ?? browserCaptureHostCopyTable['en-US'];
  let text = table[key] ?? browserCaptureHostCopyTable['en-US'][key];
  if (params) {
    for (const [name, value] of Object.entries(params)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}
