'use strict';

/**
 * Trainer Capture — shared module.
 *
 * Loaded two ways: importScripts() in the MV3 service worker and a <script> in
 * the popup. It is not a content script — the page affordances live in
 * content-selection.js and pdf-float.js.
 *
 * Layout:
 *   1. Pure helpers — no chrome/browser API access at module scope or inside
 *      these functions, so extension/tests/restoredBrowserCaptureShared.test.js
 *      can require() the file in plain Node.
 *   2. Thin chrome wrappers — storage, fetch, locale. Every wrapper assumes
 *      the extension environment and stays free of business rules.
 *
 * Data-channel discipline: no page scripts are injected, no cookies or page
 * bodies are read; the extension forwards only the URL / title / selection the
 * user explicitly captured, and the local Trainer sidecar performs all
 * fetching, snapshotting and authoritative deduplication.
 */
(function (global) {
  'use strict';

  // =========================================================================
  // 1. Pure helpers (no chrome APIs)
  // =========================================================================

  const API = {
    health: '/health',
    pair: '/browser/pair',
    status: '/browser/status',
    capture: '/resources/capture',
    autoPair: '/browser/auto-pair',
    autoPairCandidates: '/browser/auto-pair/candidates',
    coachDraft: '/browser/coach-draft',
    relayNext: '/browser/relay/next',
    relayResultPrefix: '/browser/relay/',
    relayStatus: '/browser/relay/status',
    cookiesImport: '/browser/cookies/import',
    cookiesStatus: '/browser/chat/cookies/status',
    cookiesClear: '/browser/chat/cookies'
  };

  // Deep links open the Trainer host (VS Code) on the resource library.
  const DEEP_LINK_PREFIX = 'vscode://local.trainer-extension/library/';
  const HOST_DEEP_LINK = 'vscode://local.trainer-extension/';

  const SIDECAR = {
    host: '127.0.0.1',
    defaultBaseUrl: 'http://127.0.0.1:8765',
    // SidecarProcessManager allocates from this range upwards.
    managedPortStart: 34891,
    managedPortEnd: 34911,
    // Personal standalone LaunchAgent default port (scripts/install-personal-browser.py).
    standalonePersonalPort: 34880,
    // Probes must fail fast: a cold port answers immediately with ECONNREFUSED.
    probeTimeoutMs: 900
  };

  const LIMITS = {
    historyDisplay: 5,
    historyStore: 50,
    queue: 100,
    askQuestion: 500
  };

  const STORAGE_KEYS = {
    baseUrl: 'trainerCapture.baseUrl',
    // The sidecar that last asked for a pairing code. A service worker is
    // torn down whenever it goes idle, so this must live in storage: the
    // learner types the code minutes later, into a fresh worker.
    pairingNeededUrl: 'trainerCapture.pairingNeededUrl',
    credential: 'trainerCapture.credential',
    history: 'trainerCapture.history',
    queue: 'trainerCapture.queue',
    draftQueue: 'trainerCapture.draftQueue',
    workspaceName: 'trainerCapture.workspaceName',
    autoPairDisabled: 'trainerCapture.autoPairDisabled',
    pendingQuestion: 'trainerCapture.pendingQuestion',
    workspaceId: 'trainerCapture.workspaceId',
    workspaceFocusAt: 'trainerCapture.workspaceFocusAt',
    // The project this browser is locked to ('' = follow the focused window).
    pinnedWorkspaceId: 'trainerCapture.pinnedWorkspaceId',
    // Its display name, so the lock can be named while its window is closed.
    pinnedWorkspaceName: 'trainerCapture.pinnedWorkspaceName',
    targetDir: 'trainerCapture.targetDir',
    connection: 'trainerCapture.connection',
    statusCache: 'trainerCapture.statusCache',
    notice: 'trainerCapture.notice',
    consumedBootstrapCode: 'trainerCapture.consumedBootstrapCode',
    openPanelOnActionClick: 'trainerCapture.openPanelOnActionClick',
    autoReloadAttempt: 'trainerCapture.autoReloadAttempt'
  };

  /**
   * The storage key of one tab's staged question.
   *
   * Two windows can ask a question at the same time; a single slot would
   * hand one window the other's selection, so every tab keeps its own.
   */
  function pendingQuestionKey(tabId) {
    const id = Number.isInteger(Number(tabId)) ? Number(tabId) : -1;
    return `${STORAGE_KEYS.pendingQuestion}:${id}`;
  }

  const BOOTSTRAP_PAIR_FILE = 'bootstrap-pair.json';
  const BUNDLE_VERSION_FILE = 'trainer-browser-capture.json';

  const CAPTURE_KINDS = ['web', 'pdf', 'github_repo', 'gitee_repo', 'gitlab_repo'];

  // Kinds the sidecar can save into the library (task 二). Web pages
  // stay library-only: a page has no single canonical file to download.
  const DOWNLOAD_KINDS = ['pdf', 'github_repo', 'gitee_repo', 'gitlab_repo'];
  const DRAFT_SOURCE_KINDS = new Set(['pdf', 'github_repo', 'gitee_repo', 'gitlab_repo']);
  // GitHub, Gitee and GitLab share the owner/repo shape, so one lane covers
  // every forge the learner adds from a URL.
  const REPO_KINDS = {
    'github.com': 'github_repo',
    'www.github.com': 'github_repo',
    'gitee.com': 'gitee_repo',
    'www.gitee.com': 'gitee_repo',
    'gitlab.com': 'gitlab_repo',
    'www.gitlab.com': 'gitlab_repo'
  };

  /** Default download folder, relative to the workspace root. */
  const DEFAULT_TARGET_DIR = 'Trainer Library/';

  // Download folder shape, mirrored from the sidecar's library path rules so the
  // popup rejects a folder up front instead of paying a 422 round trip.
  const MAX_TARGET_DIR_DEPTH = 6;
  const MAX_TARGET_DIR_SEGMENT_CHARS = 60;
  const MAX_TARGET_DIR_CHARS = 240;
  const RESERVED_TARGET_DIR_SEGMENTS = new Set([
    '.trainer',
    '.trainer-sandbox',
    '.git',
    'inline-resources',
    'sandbox'
  ]);

  // Reserved github.com first path segments that are not repositories.
  const GITHUB_RESERVED_OWNERS = new Set([
    'about',
    'apps',
    'collections',
    'contact',
    'enterprise',
    'events',
    'explore',
    'features',
    'issues',
    'login',
    'marketplace',
    'new',
    'notifications',
    'orgs',
    'pricing',
    'pulls',
    'search',
    'settings',
    'site',
    'sponsors',
    'topics',
    'trending',
    'users'
  ]);

  // ------------------------------------------------------------------ copy --
  //
  // Eight languages, one key set. Every user-visible string in the popup,
  // context menus, notifications and the PDF float button comes from here;
  // the browser locale selects the dictionary (prefix match, en fallback).

  const COPY = {
    zh: {
      askPanelPageChanged: '网页已切换。请核对当前网页后再提问。',
      appTitle: 'Trainer 采集',
      needsPair: '需要先配对',
      connectHeading: '连接 Trainer',
      pairCodePlaceholder: '6 位配对码',
      autoReconnectAction: '一键自动连接',
      pairCodeHint: '在 VS Code 运行「Trainer: Show Browser Pairing Code」，或查看独立版终端。',
      pairAction: '配对',
      pairInvalidCode: '配对码应为 6 位数字。',
      pairCodeRejected: '配对码不正确或已过期。',
      pairTransport: '无法连接 Trainer，请确认 VS Code 中的 Trainer 正在运行。',
      pairSuccess: '配对成功',
      pairRevoke: '撤销配对',
      pairRevokeHint: '撤销配对会清空本机凭证、待投递队列与本地采集记录，确定吗？',
      pairRevokeDone: '已撤销配对',
      pairRevokeLocalOnly: '已在本地撤销；未能通知 Trainer（可能已离线）。',
      openTrainer: '打开 Trainer',
      moreOptions: '更多选项',
      close: '关闭',
      captureHeading: '加入资料库',
      captureDestination: '收录到 {name}',
      captureDestinationLocked: '收录到 {name} · 已锁定',
      capturePage: '将当前页面加入资料库',      
      captureBusy: '正在添加…',
      queueFlushed: '已投递 {count} 条',
      queueNothing: '没有可投递的采集。',
      queueOffline: 'Trainer 仍不可达，稍后会自动重试。',
      queueUnpaired: '尚未配对，无法投递。',
      queueEmpty: '没有待投递的采集。',
      autoConnecting: '正在连接本地 Trainer…',
      autoPairFailed: '未找到正在运行的 Trainer',
      coachQueued: '已排队，Trainer 启动后自动送入输入框（{count} 条待投递）',
      coachQueueFull: '待投递队列已满（100 条），请先打开 Trainer 完成投递。',
      queueWorkspaceChanged: '这条记录属于另一个工作区，已保留但不会投递到当前项目。',
      statusOk: '成功',
      statusDuplicated: '已在资料库',
      statusQueued: '待投递',
      statusFailed: '失败',
      kindWeb: '网页',
      kindPdf: 'PDF',
      kindGithub: 'GitHub 仓库',
      kindGitee: 'Gitee 仓库',
      kindGitlab: 'GitLab 仓库',
      kindUnknown: '来源',
      menuAsk: '问 Trainer',
      menuSave: '收录到学习资料库',
      menuArchive: '归档 PDF / 仓库文档',
      captureSuccess: '已加入资料库：{title}',
      captureDeduped: '已在资料库：{title}',
      captureDuplicateLocal: '已在资料库（本地记录）：{title}',
      captureDuplicateQueued: '已在待投递队列：{title}',
      captureQueued: 'Trainer 未能完成采集，已排队（{count} 条待投递）',
      captureFailed: '添加失败：{message}',
      captureNoUrl: '该条目没有可采集的 http/https 地址。',
      captureGithubNeedsRepo: 'GitHub 采集需要仓库地址（github.com/<owner>/<repo>）。',
      coachSent: '已送入 Trainer 输入框（未发送）',
      coachFailed: '送入失败：{message}',
      coachEmptySelection: '没有可送入的选中文本。',
      errUnauthorized: '凭证无效或已撤销，请重新配对。',
      errNetworkDisabled: 'Trainer 已关闭网络抓取，无法下载该来源。请打开设置 trainer.research.networkEnabled，或用 TRAINER_ENABLE_NETWORK_FETCH=1 重启独立侧车。',
      errBrowseOnly: '当前工作区为只读模式，无法写入资料库。',
      errReadmeNotFound: '该仓库没有可用的 README。',
      errTimeout: '请求超时：Trainer 还在处理这个来源，稍后会自动重试。',
      errUnreachable: '无法连接 Trainer。',
      errServerMessage: '添加失败（HTTP {status}）：{message}',
      errServerStatus: '添加失败：Trainer 返回 HTTP {status}。',
      notifyLibraryTitle: 'Trainer 资料库',
      notifyPending: '正在添加到 Trainer…',
      notifyQueuedTitle: 'Trainer 未能完成采集',
      notifyFailedTitle: 'Trainer 采集失败',
      notifyDraftTitle: 'Trainer 教练',
      notifyQueueDoneTitle: 'Trainer 待投递完成',
      // Download-to-project-folder entries (task 二).
      downloadAction: '下载到资料库',
      downloadBusy: '正在下载…',
      downloadUnsupported: '下载功能适用于 PDF 与 GitHub 仓库。',
      captureDownloaded: '已下载到 {path}',
      captureDownloadedDeduped: '该文件已在资料库：{path}',
      captureDownloadQueued: 'Trainer 未能完成下载，已排队（{count} 条待投递）',
      captureQueueFull: '待投递队列已满（100 条）。请先连接 Trainer 完成投递，再采集新内容。',
      notifyDownloadTitle: 'Trainer 下载',
      openInVsCode: '在 VS Code 打开',
      queueClear: '清空队列',
      queueClearConfirm: '清空待投递队列？尚未投递的采集将丢失。',
      queueCleared: '已清空待投递队列。',
      queuePendingSummary: '有 {count} 条待投递记录',
      queueUnscopedSummary: '{count} 条离线/未配对采集等待确认投递',
      queueDeliverToProject: '投递到 {name}',
      queueDeliverCurrent: '投递到当前项目',
      openSidePanel: '打开 Trainer 学习侧边栏',
      openPanelFailed: '未能打开侧边栏，请再次点击「打开 Trainer」。',
      openPanelOnClickLabel: '点击工具栏图标直接打开侧边栏',
      importSiteCookies: '导入本站登录 Cookie',
      importSiteCookiesBusy: '正在同步当前网站登录 Cookie…',
      importSiteCookiesDone: '已导入 {domain} 的 {count} 条登录 Cookie',
      importSiteCookiesEmpty: '当前网站没有可导入的登录 Cookie（请先登录目标页面）',
      importSiteCookiesUnpaired: '请先连接 Trainer，再同步当前网站登录 Cookie',
      importSiteCookiesNoUrl: '请切换到已打开的 http/https 网页再导入 Cookie',
      importSiteCookiesFailed: '同步登录 Cookie 失败：{message}',
      sidecarVersionMismatch: '已连接的本地 Trainer 版本（{sidecar}）与扩展（{extension}）不一致。请打开 VS Code 中的 Trainer 或更新独立服务。',
      updateReadySummary: '新版本 {version} 已就绪，可立即热更新。',
      reloadExtensionNow: '立即热重载更新',
      sidecarVersionUnknown: '当前连接的本地 Trainer 版本过旧，缺少版本握手（扩展版本 {extension}）。请打开 VS Code 中的 Trainer 或更新独立服务。'
    },
    en: {
      askPanelPageChanged: 'The page changed. Review the current page, then ask again.',
      appTitle: 'Trainer Capture',
      needsPair: 'Pairing required',
      connectHeading: 'Connect to Trainer',
      pairCodePlaceholder: '6-digit code',
      autoReconnectAction: 'Connect automatically',
      pairCodeHint: 'Use the code from “Trainer: Show Browser Pairing Code” in VS Code or the standalone terminal.',
      pairAction: 'Pair',
      pairInvalidCode: 'The pairing code must be 6 digits.',
      pairCodeRejected: 'That pairing code is wrong or has expired.',
      pairTransport: 'Trainer is unreachable. Make sure Trainer is running in VS Code.',
      pairSuccess: 'Paired',
      pairRevoke: 'Revoke pairing',
      pairRevokeHint: 'Revoking clears the local credential, the pending queue and the local capture records. Continue?',
      pairRevokeDone: 'Pairing revoked',
      pairRevokeLocalOnly: 'Revoked locally; Trainer could not be notified (probably offline).',
      openTrainer: 'Open Trainer',
      moreOptions: 'More options',
      close: 'Close',
      captureHeading: 'Add to library',
      captureDestination: 'Goes to {name}',
      captureDestinationLocked: 'Goes to {name} · locked',
      capturePage: 'Add this page to the library',
      captureBusy: 'Adding…',
      queueFlushed: 'Delivered {count} item(s)',
      queueNothing: 'Nothing to deliver.',
      queueOffline: 'Trainer is still unreachable; retrying automatically.',
      queueUnpaired: 'Not paired yet, nothing can be delivered.',
      queueEmpty: 'Nothing waiting to be delivered.',
      autoConnecting: 'Connecting to local Trainer…',
      autoPairFailed: 'Trainer is not running yet',
      coachQueued: 'Queued — it will prefill the coach composer when Trainer starts ({count} pending)',
      coachQueueFull: 'The pending queue is full (100). Open Trainer and let it deliver first.',
      queueWorkspaceChanged: 'This item belongs to another workspace. It is kept but will not be delivered to the current project.',
      statusOk: 'Added',
      statusDuplicated: 'Already in library',
      statusQueued: 'Queued',
      statusFailed: 'Failed',
      kindWeb: 'Web page',
      kindPdf: 'PDF',
      kindGithub: 'GitHub repo',
      kindGitee: 'Gitee repo',
      kindGitlab: 'GitLab repo',
      kindUnknown: 'Source',
      menuAsk: 'Ask Trainer',
      menuSave: 'Save to learning library',
      menuArchive: 'Archive PDF / repository files',
      captureSuccess: 'Added to the library: {title}',
      captureDeduped: 'Already in the library: {title}',
      captureDuplicateLocal: 'Already in your library (local record): {title}',
      captureDuplicateQueued: 'Already queued for delivery: {title}',
      captureQueued: 'Trainer could not finish the capture; queued ({count} pending)',
      captureFailed: 'Capture failed: {message}',
      captureNoUrl: 'This entry has no http/https address to capture.',
      captureGithubNeedsRepo: 'Capturing GitHub needs a repository URL (github.com/<owner>/<repo>).',
      coachSent: 'Sent to the Trainer composer (not sent yet)',
      coachFailed: 'Could not send to Trainer: {message}',
      coachEmptySelection: 'There is no selected text to send.',
      errUnauthorized: 'The credential is invalid or revoked — pair again.',
      errNetworkDisabled: 'Trainer has network fetching disabled; this source cannot be downloaded. Enable the setting trainer.research.networkEnabled, or restart the standalone sidecar with TRAINER_ENABLE_NETWORK_FETCH=1.',
      errBrowseOnly: 'This workspace is read-only, so the library cannot be written.',
      errReadmeNotFound: 'No usable README was found for that repository.',
      errTimeout: 'Request timed out: Trainer is still working on this source; it will retry.',
      errUnreachable: 'Trainer is unreachable.',
      errServerMessage: 'Capture failed (HTTP {status}): {message}',
      errServerStatus: 'Capture failed: Trainer returned HTTP {status}.',
      notifyLibraryTitle: 'Trainer library',
      notifyPending: 'Adding to Trainer…',
      notifyQueuedTitle: 'Trainer could not finish the capture',
      notifyFailedTitle: 'Trainer capture failed',
      notifyDraftTitle: 'Trainer coach',
      notifyQueueDoneTitle: 'Trainer queue delivered',
      // Download-to-project-folder entries (task 二).
      downloadAction: 'Download to library',
      downloadBusy: 'Downloading…',
      downloadUnsupported: 'Downloading is available for PDFs and GitHub repositories.',
      captureDownloaded: 'Downloaded to {path}',
      captureDownloadedDeduped: 'Already downloaded to {path}',
      captureDownloadQueued: 'Trainer could not finish the download; queued ({count} pending)',
      captureQueueFull: 'The pending queue is full (100). Deliver it to Trainer before capturing more.',
      notifyDownloadTitle: 'Trainer download',
      openInVsCode: 'Open in VS Code',
      queueClear: 'Clear queue',
      queueClearConfirm: 'Clear the pending queue? Captures that were not delivered yet will be lost.',
      queueCleared: 'Pending queue cleared.',
      queuePendingSummary: '{count} pending item(s) in queue',
      queueUnscopedSummary: '{count} unpaired item(s) waiting for a project',
      queueDeliverToProject: 'Deliver to {name}',
      queueDeliverCurrent: 'Deliver to current project',
      openSidePanel: 'Open Trainer Side Panel',
      openPanelFailed: 'Couldn’t open the side panel. Click “Open Trainer” to try again.',
      openPanelOnClickLabel: 'Open side panel when clicking toolbar icon',
      importSiteCookies: 'Import site login cookies',
      importSiteCookiesBusy: 'Importing site login cookies…',
      importSiteCookiesDone: 'Imported {count} login cookies for {domain}',
      importSiteCookiesEmpty: 'No cookies found for this site (sign in on the page first)',
      importSiteCookiesUnpaired: 'Connect Trainer before importing site login cookies',
      importSiteCookiesNoUrl: 'Switch to an open http/https page to import cookies',
      importSiteCookiesFailed: 'Failed importing login cookies: {message}',
      sidecarVersionMismatch: 'Connected Trainer service ({sidecar}) does not match this extension ({extension}). Open Trainer in VS Code or update the standalone service.',
      updateReadySummary: 'Update {version} is ready — reload to apply.',
      reloadExtensionNow: 'Reload now',
      sidecarVersionUnknown: 'The connected local Trainer service is outdated and does not report its version (extension {extension}). Open Trainer in VS Code or update the standalone service.'
    },
    es: {
      askPanelPageChanged: 'La página ha cambiado. Revísala y vuelve a preguntar.',
      appTitle: 'Captura de Trainer',
      needsPair: 'Se requiere emparejamiento',
      connectHeading: 'Conectar con Trainer',
      pairCodePlaceholder: 'Código de 6 dígitos',
      autoReconnectAction: 'Conectar automáticamente',
      pairCodeHint: 'Usa el código de emparejamiento que muestra Trainer en VS Code o en la terminal independiente.',
      pairAction: 'Emparejar',
      pairInvalidCode: 'El código de emparejamiento debe tener 6 dígitos.',
      pairCodeRejected: 'Ese código de emparejamiento es incorrecto o ha caducado.',
      pairTransport: 'No se puede conectar con Trainer. Comprueba que Trainer esté en ejecución en VS Code.',
      pairSuccess: 'Emparejado',
      pairRevoke: 'Anular emparejamiento',
      pairRevokeHint: 'Anular el emparejamiento borra la credencial local, la cola de entrega y los registros de captura locales. ¿Continuar?',
      pairRevokeDone: 'Emparejamiento anulado',
      pairRevokeLocalOnly: 'Anulado localmente; no se pudo avisar a Trainer (probablemente sin conexión).',
      openTrainer: 'Abrir Trainer',
      moreOptions: 'Más opciones',
      close: 'Cerrar',
      captureHeading: 'Añadir a la biblioteca',
      captureDestination: 'Se guarda en {name}',
      captureDestinationLocked: 'Se guarda en {name} · fijado',
      capturePage: 'Añadir esta página a la biblioteca',
      captureBusy: 'Añadiendo…',
      queueFlushed: 'Se entregaron {count} elemento(s)',
      queueNothing: 'Nada que entregar.',
      queueOffline: 'Trainer sigue inaccesible; se reintentará automáticamente.',
      queueUnpaired: 'Aún no está emparejado; no se puede entregar nada.',
      queueEmpty: 'Nada en espera de entrega.',
      autoConnecting: 'Conectando con Trainer local…',
      autoPairFailed: 'Trainer aún no está en ejecución',
      coachQueued: 'En cola: se enviará al compositor cuando Trainer inicie ({count} pendientes)',
      coachQueueFull: 'La cola está llena (100). Abre Trainer para entregarla primero.',
      queueWorkspaceChanged: 'Este elemento pertenece a otro espacio de trabajo. Se conserva pero no se entregará al proyecto actual.',
      statusOk: 'Añadido',
      statusDuplicated: 'Ya en la biblioteca',
      statusQueued: 'En cola',
      statusFailed: 'Error',
      kindWeb: 'Página web',
      kindPdf: 'PDF',
      kindGithub: 'Repositorio de GitHub',
      kindGitee: 'Repositorio de Gitee',
      kindGitlab: 'Repositorio de GitLab',
      kindUnknown: 'Origen',
      menuAsk: 'Preguntar a Trainer',
      menuSave: 'Guardar en la biblioteca de aprendizaje',
      menuArchive: 'Archivar PDF / archivos del repositorio',
      captureSuccess: 'Añadido a la biblioteca: {title}',
      captureDeduped: 'Ya está en la biblioteca: {title}',
      captureDuplicateLocal: 'Ya está en tu biblioteca (registro local): {title}',
      captureDuplicateQueued: 'Ya está en la cola de entrega: {title}',
      captureQueued: 'Trainer no pudo completar la captura; en cola ({count} pendientes)',
      captureFailed: 'Error al añadir: {message}',
      captureNoUrl: 'Esta entrada no tiene una dirección http/https que capturar.',
      captureGithubNeedsRepo: 'Capturar GitHub requiere una URL de repositorio (github.com/<owner>/<repo>).',
      coachSent: 'Enviado al cuadro de entrada de Trainer (sin enviar)',
      coachFailed: 'No se pudo enviar a Trainer: {message}',
      coachEmptySelection: 'No hay texto seleccionado para enviar.',
      errUnauthorized: 'La credencial no es válida o fue revocada; vuelve a emparejar.',
      errNetworkDisabled: 'Trainer tiene desactivada la descarga de red; esta fuente no se puede descargar. Activa el ajuste trainer.research.networkEnabled o reinicia el sidecar independiente con TRAINER_ENABLE_NETWORK_FETCH=1.',
      errBrowseOnly: 'Este espacio de trabajo es de solo lectura; no se puede escribir en la biblioteca.',
      errReadmeNotFound: 'No se encontró un README utilizable en ese repositorio.',
      errTimeout: 'Tiempo de espera agotado: Trainer sigue procesando esta fuente; se reintentará.',
      errUnreachable: 'No se puede conectar con Trainer.',
      errServerMessage: 'Error al añadir (HTTP {status}): {message}',
      errServerStatus: 'Error al añadir: Trainer devolvió HTTP {status}.',
      notifyLibraryTitle: 'Biblioteca de Trainer',
      notifyPending: 'Añadiendo a Trainer…',
      notifyQueuedTitle: 'Trainer no pudo completar la captura',
      notifyFailedTitle: 'Error de captura de Trainer',
      notifyDraftTitle: 'Entrenador de Trainer',
      notifyQueueDoneTitle: 'Cola de entrega completada',
      // Download-to-project-folder entries (task 二).
      downloadAction: 'Descargar a la biblioteca',
      downloadBusy: 'Descargando…',
      downloadUnsupported: 'La descarga está disponible para PDF y repositorios de GitHub.',
      captureDownloaded: 'Descargado en {path}',
      captureDownloadedDeduped: 'Ya está descargado en {path}',
      captureDownloadQueued: 'Trainer no pudo completar la descarga; en cola ({count} pendientes)',
      captureQueueFull: 'La cola pendiente está llena (100). Entrégala a Trainer antes de capturar más.',
      notifyDownloadTitle: 'Descarga de Trainer',
      openInVsCode: 'Abrir en VS Code',
      queueClear: 'Vaciar la cola',
      queueClearConfirm: '¿Vaciar la cola de entrega? Las capturas aún no entregadas se perderán.',
      queueCleared: 'Cola pendiente vaciada.',
      queuePendingSummary: '{count} elemento(s) pendiente(s) en la cola',
      queueUnscopedSummary: '{count} elemento(s) sin proyecto esperando entrega',
      queueDeliverToProject: 'Entregar en {name}',
      queueDeliverCurrent: 'Entregar al proyecto actual',
      openSidePanel: 'Abrir panel lateral de Trainer',
      openPanelFailed: 'No se pudo abrir el panel lateral. Vuelve a pulsar «Abrir Trainer».',
      openPanelOnClickLabel: 'Abrir panel lateral al pulsar el icono',
      importSiteCookies: 'Importar cookies de sesión del sitio',
      importSiteCookiesBusy: 'Importando cookies de sesión del sitio…',
      importSiteCookiesDone: 'Se importaron {count} cookies de sesión de {domain}',
      importSiteCookiesEmpty: 'No hay cookies en este sitio (inicia sesión en la página primero)',
      importSiteCookiesUnpaired: 'Conecta Trainer antes de importar las cookies del sitio',
      importSiteCookiesNoUrl: 'Cambia a una página http/https abierta para importar cookies',
      importSiteCookiesFailed: 'Error al importar cookies de sesión: {message}',
      sidecarVersionMismatch: 'El servicio local de Trainer ({sidecar}) no coincide con esta extensión ({extension}). Abre Trainer en VS Code o actualiza el servicio independiente.',
      updateReadySummary: 'Actualización {version} lista — recarga para aplicar.',
      reloadExtensionNow: 'Recargar ahora',
      sidecarVersionUnknown: 'El servicio local de Trainer está desactualizado y no informa su versión (extensión {extension}). Abre Trainer en VS Code o actualiza el servicio independiente.'
    },
    fr: {
      askPanelPageChanged: 'La page a changé. Vérifiez la page actuelle, puis posez de nouveau votre question.',
      appTitle: 'Capture Trainer',
      needsPair: 'Association requise',
      connectHeading: 'Connexion à Trainer',
      pairCodePlaceholder: 'Code à 6 chiffres',
      autoReconnectAction: 'Connecter automatiquement',
      pairCodeHint: 'Utilisez le code d’association affiché par Trainer dans VS Code ou dans le terminal autonome.',
      pairAction: 'Associer',
      pairInvalidCode: 'Le code d’association doit comporter 6 chiffres.',
      pairCodeRejected: 'Ce code d’association est incorrect ou a expiré.',
      pairTransport: 'Trainer est injoignable. Vérifiez que Trainer est bien démarré dans VS Code.',
      pairSuccess: 'Associé',
      pairRevoke: 'Dissocier',
      pairRevokeHint: 'La dissociation efface l’identifiant local, la file d’attente et les captures locales. Continuer ?',
      pairRevokeDone: 'Association supprimée',
      pairRevokeLocalOnly: 'Révoqué localement ; Trainer n’a pas pu être prévenu (probablement hors ligne).',
      openTrainer: 'Ouvrir Trainer',
      moreOptions: 'Plus d’options',
      close: 'Fermer',
      captureHeading: 'Ajouter à la bibliothèque',
      captureDestination: 'Vers {name}',
      captureDestinationLocked: 'Vers {name} · verrouillé',
      capturePage: 'Ajouter cette page à la bibliothèque',
      captureBusy: 'Ajout…',
      queueFlushed: '{count} élément(s) envoyé(s)',
      queueNothing: 'Rien à envoyer.',
      queueOffline: 'Trainer est toujours injoignable ; nouvelle tentative automatique.',
      queueUnpaired: 'Pas encore associé : rien ne peut être envoyé.',
      queueEmpty: 'Rien en attente d’envoi.',
      autoConnecting: 'Connexion à Trainer local…',
      autoPairFailed: 'Trainer n’est pas encore lancé',
      coachQueued: 'En file — la sélection sera préremplie au démarrage de Trainer ({count} en attente)',
      coachQueueFull: 'La file d’attente est pleine (100). Ouvrez Trainer pour la livrer d’abord.',
      queueWorkspaceChanged: 'Cet élément appartient à un autre espace de travail. Il est conservé mais ne sera pas livré au projet actuel.',
      statusOk: 'Ajouté',
      statusDuplicated: 'Déjà dans la bibliothèque',
      statusQueued: 'En attente',
      statusFailed: 'Échec',
      kindWeb: 'Page web',
      kindPdf: 'PDF',
      kindGithub: 'Dépôt GitHub',
      kindGitee: 'Dépôt Gitee',
      kindGitlab: 'Dépôt GitLab',
      kindUnknown: 'Source',
      menuAsk: 'Demander à Trainer',
      menuSave: 'Enregistrer dans la bibliothèque d’apprentissage',
      menuArchive: 'Archiver le PDF / les fichiers du dépôt',
      captureSuccess: 'Ajouté à la bibliothèque : {title}',
      captureDeduped: 'Déjà dans la bibliothèque : {title}',
      captureDuplicateLocal: 'Déjà dans votre bibliothèque (enregistrement local) : {title}',
      captureDuplicateQueued: 'Déjà dans la file d’envoi : {title}',
      captureQueued: 'Trainer n’a pas pu terminer la capture ; mis en attente ({count} en attente)',
      captureFailed: 'Échec de l’ajout : {message}',
      captureNoUrl: 'Cette entrée n’a pas d’adresse http/https à capturer.',
      captureGithubNeedsRepo: 'La capture GitHub nécessite une URL de dépôt (github.com/<owner>/<repo>).',
      coachSent: 'Envoyé dans la zone de saisie de Trainer (pas encore envoyé)',
      coachFailed: 'Impossible d’envoyer à Trainer : {message}',
      coachEmptySelection: 'Aucun texte sélectionné à envoyer.',
      errUnauthorized: 'L’identifiant est invalide ou révoqué — associez à nouveau.',
      errNetworkDisabled: 'Le téléchargement réseau est désactivé dans Trainer ; cette source ne peut pas être téléchargée. Activez le réglage trainer.research.networkEnabled ou redémarrez le sidecar autonome avec TRAINER_ENABLE_NETWORK_FETCH=1.',
      errBrowseOnly: 'Cet espace de travail est en lecture seule ; impossible d’écrire dans la bibliothèque.',
      errReadmeNotFound: 'Aucun README utilisable n’a été trouvé dans ce dépôt.',
      errTimeout: 'Délai dépassé : Trainer traite encore cette source ; une nouvelle tentative suivra.',
      errUnreachable: 'Trainer est injoignable.',
      errServerMessage: 'Échec de l’ajout (HTTP {status}) : {message}',
      errServerStatus: 'Échec de l’ajout : Trainer a renvoyé HTTP {status}.',
      notifyLibraryTitle: 'Bibliothèque Trainer',
      notifyPending: 'Ajout à Trainer…',
      notifyQueuedTitle: 'Trainer n’a pas pu terminer la capture',
      notifyFailedTitle: 'Échec de la capture Trainer',
      notifyDraftTitle: 'Coach Trainer',
      notifyQueueDoneTitle: 'File d’attente envoyée',
      // Download-to-project-folder entries (task 二).
      downloadAction: 'Télécharger dans la bibliothèque',
      downloadBusy: 'Téléchargement…',
      downloadUnsupported: 'Le téléchargement concerne les PDF et les dépôts GitHub.',
      captureDownloaded: 'Téléchargé dans {path}',
      captureDownloadedDeduped: 'Déjà téléchargé dans {path}',
      captureDownloadQueued: 'Trainer n’a pas pu terminer le téléchargement ; en attente ({count} en attente)',
      captureQueueFull: 'La file d’attente est pleine (100). Livrez-la à Trainer avant de capturer davantage.',
      notifyDownloadTitle: 'Téléchargement Trainer',
      openInVsCode: 'Ouvrir dans VS Code',
      queueClear: 'Vider la file',
      queueClearConfirm: 'Vider la file d’attente ? Les captures non envoyées seront perdues.',
      queueCleared: 'File d’attente vidée.',
      queuePendingSummary: '{count} élément(s) en attente dans la file',
      queueUnscopedSummary: '{count} élément(s) sans projet en attente d’envoi',
      queueDeliverToProject: 'Envoyer vers {name}',
      queueDeliverCurrent: 'Envoyer vers le projet actuel',
      openSidePanel: 'Ouvrir le panneau latéral Trainer',
      openPanelFailed: 'Impossible d’ouvrir le panneau latéral. Cliquez à nouveau sur « Ouvrir Trainer ».',
      openPanelOnClickLabel: 'Ouvrir le panneau latéral au clic sur l’icône',
      importSiteCookies: 'Importer les cookies de connexion du site',
      importSiteCookiesBusy: 'Import des cookies de connexion du site…',
      importSiteCookiesDone: '{count} cookies de connexion importés pour {domain}',
      importSiteCookiesEmpty: 'Aucun cookie trouvé sur ce site (connectez-vous d’abord)',
      importSiteCookiesUnpaired: 'Connectez Trainer avant d’importer les cookies du site',
      importSiteCookiesNoUrl: 'Ouvrez une page http/https pour importer les cookies',
      importSiteCookiesFailed: 'Échec de l’import des cookies : {message}',
      sidecarVersionMismatch: 'Le service local Trainer ({sidecar}) ne correspond pas à cette extension ({extension}). Ouvrez Trainer dans VS Code ou mettez à jour le service autonome.',
      updateReadySummary: 'Mise à jour {version} prête — rechargez pour appliquer.',
      reloadExtensionNow: 'Recharger maintenant',
      sidecarVersionUnknown: 'Le service local Trainer est obsolète et n’indique pas sa version (extension {extension}). Ouvrez Trainer dans VS Code ou mettez à jour le service autonome.'
    },
    de: {
      askPanelPageChanged: 'Die Seite hat gewechselt. Prüfe die aktuelle Seite und frage erneut.',
      appTitle: 'Trainer-Erfassung',
      needsPair: 'Kopplung erforderlich',
      connectHeading: 'Mit Trainer verbinden',
      pairCodePlaceholder: '6-stelliger Code',
      autoReconnectAction: 'Automatisch verbinden',
      pairCodeHint: 'Den Kopplungscode zeigt Trainer in VS Code oder im Terminal der Standalone-Version an.',
      pairAction: 'Koppeln',
      pairInvalidCode: 'Der Kopplungscode muss aus 6 Ziffern bestehen.',
      pairCodeRejected: 'Dieser Kopplungscode ist falsch oder abgelaufen.',
      pairTransport: 'Trainer ist nicht erreichbar. Stelle sicher, dass Trainer in VS Code läuft.',
      pairSuccess: 'Gekoppelt',
      pairRevoke: 'Kopplung aufheben',
      pairRevokeHint: 'Beim Aufheben werden die lokale Anmeldeinformation, die Warteschlange und die lokalen Erfassungen gelöscht. Fortfahren?',
      pairRevokeDone: 'Kopplung aufgehoben',
      pairRevokeLocalOnly: 'Lokal aufgehoben; Trainer konnte nicht benachrichtigt werden (wahrscheinlich offline).',
      openTrainer: 'Trainer öffnen',
      moreOptions: 'Weitere Optionen',
      close: 'Schließen',
      captureHeading: 'Zur Bibliothek hinzufügen',
      captureDestination: 'Nach {name}',
      captureDestinationLocked: 'Nach {name} · festgelegt',
      capturePage: 'Diese Seite zur Bibliothek hinzufügen',
      captureBusy: 'Wird hinzugefügt…',
      queueFlushed: '{count} Element(e) übertragen',
      queueNothing: 'Nichts zu übertragen.',
      queueOffline: 'Trainer ist weiterhin nicht erreichbar; erneuter Versuch erfolgt automatisch.',
      queueUnpaired: 'Noch nicht gekoppelt; es kann nichts übertragen werden.',
      queueEmpty: 'Nichts wartet auf Übertragung.',
      autoConnecting: 'Verbindung zu lokalem Trainer…',
      autoPairFailed: 'Trainer läuft noch nicht',
      coachQueued: 'Eingereiht – wird beim Start von Trainer in den Coach-Composer eingesetzt ({count} ausstehend)',
      coachQueueFull: 'Die Warteschlange ist voll (100). Öffne Trainer, um sie zuerst zuzustellen.',
      queueWorkspaceChanged: 'Dieses Element gehört zu einem anderen Arbeitsbereich. Es bleibt erhalten, wird aber nicht an das aktuelle Projekt zugestellt.',
      statusOk: 'Hinzugefügt',
      statusDuplicated: 'Bereits in der Bibliothek',
      statusQueued: 'In Warteschlange',
      statusFailed: 'Fehlgeschlagen',
      kindWeb: 'Webseite',
      kindPdf: 'PDF',
      kindGithub: 'GitHub-Repository',
      kindGitee: 'Gitee-Repository',
      kindGitlab: 'GitLab-Repository',
      kindUnknown: 'Quelle',
      menuAsk: 'Trainer fragen',
      menuSave: 'In die Lernbibliothek aufnehmen',
      menuArchive: 'PDF / Repository-Dateien archivieren',
      captureSuccess: 'Zur Bibliothek hinzugefügt: {title}',
      captureDeduped: 'Bereits in der Bibliothek: {title}',
      captureDuplicateLocal: 'Bereits in deiner Bibliothek (lokaler Eintrag): {title}',
      captureDuplicateQueued: 'Bereits in der Übertragungswarteschlange: {title}',
      captureQueued: 'Trainer konnte die Erfassung nicht abschließen; in Warteschlange ({count} ausstehend)',
      captureFailed: 'Hinzufügen fehlgeschlagen: {message}',
      captureNoUrl: 'Dieser Eintrag hat keine http/https-Adresse zum Erfassen.',
      captureGithubNeedsRepo: 'GitHub-Erfassung erfordert eine Repository-URL (github.com/<owner>/<repo>).',
      coachSent: 'In das Trainer-Eingabefeld übernommen (noch nicht gesendet)',
      coachFailed: 'Senden an Trainer fehlgeschlagen: {message}',
      coachEmptySelection: 'Es ist kein ausgewählter Text zum Senden vorhanden.',
      errUnauthorized: 'Die Anmeldeinformation ist ungültig oder wurde aufgehoben — bitte erneut koppeln.',
      errNetworkDisabled: 'Trainer hat das Abrufen aus dem Netzwerk deaktiviert; diese Quelle kann nicht geladen werden. Aktiviere die Einstellung trainer.research.networkEnabled oder starte den eigenständigen Sidecar mit TRAINER_ENABLE_NETWORK_FETCH=1 neu.',
      errBrowseOnly: 'Dieser Arbeitsbereich ist schreibgeschützt; die Bibliothek kann nicht geschrieben werden.',
      errReadmeNotFound: 'Für dieses Repository wurde keine nutzbare README gefunden.',
      errTimeout: 'Zeitüberschreitung: Trainer verarbeitet diese Quelle noch; sie wird erneut versucht.',
      errUnreachable: 'Trainer ist nicht erreichbar.',
      errServerMessage: 'Hinzufügen fehlgeschlagen (HTTP {status}): {message}',
      errServerStatus: 'Hinzufügen fehlgeschlagen: Trainer hat HTTP {status} zurückgegeben.',
      notifyLibraryTitle: 'Trainer-Bibliothek',
      notifyPending: 'Wird zu Trainer hinzugefügt…',
      notifyQueuedTitle: 'Trainer konnte die Erfassung nicht abschließen',
      notifyFailedTitle: 'Trainer-Erfassung fehlgeschlagen',
      notifyDraftTitle: 'Trainer-Coach',
      notifyQueueDoneTitle: 'Warteschlange übertragen',
      // Download-to-project-folder entries (task 二).
      downloadAction: 'In die Bibliothek laden',
      downloadBusy: 'Wird geladen…',
      downloadUnsupported: 'Das Herunterladen gilt für PDFs und GitHub-Repositories.',
      captureDownloaded: 'Nach {path} geladen',
      captureDownloadedDeduped: 'Bereits nach {path} geladen',
      captureDownloadQueued: 'Trainer konnte den Download nicht abschließen; in Warteschlange ({count} ausstehend)',
      captureQueueFull: 'Die Warteschlange ist voll (100). Übertrage sie an Trainer, bevor du weiter erfasst.',
      notifyDownloadTitle: 'Trainer-Download',
      openInVsCode: 'In VS Code öffnen',
      queueClear: 'Warteschlange leeren',
      queueClearConfirm: 'Warteschlange leeren? Noch nicht übertragene Erfassungen gehen verloren.',
      queueCleared: 'Warteschlange geleert.',
      queuePendingSummary: '{count} ausstehende(s) Element(e) in der Warteschlange',
      queueUnscopedSummary: '{count} nicht zugeordnete(s) Element(e) warten auf ein Projekt',
      queueDeliverToProject: 'An {name} senden',
      queueDeliverCurrent: 'An aktuelles Projekt senden',
      openSidePanel: 'Trainer-Seitenleiste öffnen',
      openPanelFailed: 'Die Seitenleiste konnte nicht geöffnet werden. Klicke erneut auf „Trainer öffnen“.',
      openPanelOnClickLabel: 'Seitenleiste beim Klick auf das Symbol öffnen',
      importSiteCookies: 'Login-Cookies dieser Website importieren',
      importSiteCookiesBusy: 'Login-Cookies werden importiert…',
      importSiteCookiesDone: '{count} Login-Cookies für {domain} importiert',
      importSiteCookiesEmpty: 'Keine Cookies für diese Website gefunden (zuerst anmelden)',
      importSiteCookiesUnpaired: 'Trainer verbinden, bevor Cookies importiert werden',
      importSiteCookiesNoUrl: 'Wechsle zu einer offenen http/https-Seite, um Cookies zu importieren',
      importSiteCookiesFailed: 'Cookie-Import fehlgeschlagen: {message}',
      sidecarVersionMismatch: 'Der lokale Trainer-Dienst ({sidecar}) stimmt nicht mit dieser Erweiterung ({extension}) überein. Öffne Trainer in VS Code oder aktualisiere den eigenständigen Dienst.',
      updateReadySummary: 'Update {version} ist bereit — jetzt neu laden.',
      reloadExtensionNow: 'Jetzt neu laden',
      sidecarVersionUnknown: 'Der verbundene lokale Trainer-Dienst ist veraltet und meldet seine Version nicht (Erweiterung {extension}). Öffne Trainer in VS Code oder aktualisiere den eigenständigen Dienst.'
    },
    ja: {
      askPanelPageChanged: 'ページが切り替わりました。現在のページを確認してから、もう一度質問してください。',
      appTitle: 'Trainer キャプチャ',
      needsPair: 'ペアリングが必要です',
      connectHeading: 'Trainer に接続',
      pairCodePlaceholder: '6 桁のコード',
      autoReconnectAction: '自動で接続する',
      pairCodeHint: 'ペアリングコードは VS Code の Trainer またはスタンドアロン版の端末で確認できます。',
      pairAction: 'ペアリング',
      pairInvalidCode: 'ペアリングコードは 6 桁の数字です。',
      pairCodeRejected: 'そのペアリングコードは正しくないか、有効期限が切れています。',
      pairTransport: 'Trainer に接続できません。VS Code で Trainer が実行中か確認してください。',
      pairSuccess: 'ペアリング完了',
      pairRevoke: 'ペアリングを解除',
      pairRevokeHint: 'ペアリングを解除すると、ローカル資格情報・配信待ちキュー・ローカルのキャプチャ記録が消去されます。続行しますか？',
      pairRevokeDone: 'ペアリングを解除しました',
      pairRevokeLocalOnly: 'ローカルでは解除しましたが、Trainer に通知できませんでした（オフラインの可能性があります）。',
      openTrainer: 'Trainer を開く',
      moreOptions: 'その他のオプション',
      close: '閉じる',
      captureHeading: 'ライブラリに追加',
      captureDestination: '{name} に収録',
      captureDestinationLocked: '{name} に収録 · ロック中',
      capturePage: 'このページをライブラリに追加',
      captureBusy: '追加中…',
      queueFlushed: '{count} 件を配信しました',
      queueNothing: '配信するものはありません。',
      queueOffline: 'Trainer にまだ接続できません。自動的に再試行します。',
      queueUnpaired: 'まだペアリングされていないため、配信できません。',
      queueEmpty: '配信待ちはありません。',
      autoConnecting: 'ローカル Trainer に接続中…',
      autoPairFailed: 'Trainer はまだ起動していません',
      coachQueued: 'キューに追加しました。Trainer 起動時にコーチ入力欄へ挿入されます（{count} 件待機）',
      coachQueueFull: '待機キューがいっぱいです（100 件）。先に Trainer を開いて送信してください。',
      queueWorkspaceChanged: 'この項目は別のワークスペースのものです。保持されますが、現在のプロジェクトには送信されません。',
      statusOk: '追加済み',
      statusDuplicated: 'ライブラリにあり',
      statusQueued: '配信待ち',
      statusFailed: '失敗',
      kindWeb: 'Web ページ',
      kindPdf: 'PDF',
      kindGithub: 'GitHub リポジトリ',
      kindGitee: 'Gitee リポジトリ',
      kindGitlab: 'GitLab リポジトリ',
      kindUnknown: 'ソース',
      menuAsk: 'Trainer に質問',
      menuSave: '学習ライブラリに収録',
      menuArchive: 'PDF / リポジトリ文書をアーカイブ',
      captureSuccess: 'ライブラリに追加しました：{title}',
      captureDeduped: 'すでにライブラリにあります：{title}',
      captureDuplicateLocal: 'すでにライブラリにあります（ローカル記録）：{title}',
      captureDuplicateQueued: 'すでに配信待ちキューにあります：{title}',
      captureQueued: 'Trainer がキャプチャを完了できなかったため、キューに追加しました（{count} 件待ち）',
      captureFailed: '追加に失敗しました：{message}',
      captureNoUrl: 'この項目にはキャプチャできる http/https アドレスがありません。',
      captureGithubNeedsRepo: 'GitHub のキャプチャにはリポジトリ URL（github.com/<owner>/<repo>）が必要です。',
      coachSent: 'Trainer の入力欄に送りました（未送信）',
      coachFailed: 'Trainer への送信に失敗しました：{message}',
      coachEmptySelection: '送信できる選択テキストがありません。',
      errUnauthorized: '資格情報が無効か失効しています。もう一度ペアリングしてください。',
      errNetworkDisabled: 'Trainer のネットワーク取得が無効なため、このソースはダウンロードできません。設定 trainer.research.networkEnabled を有効にするか、TRAINER_ENABLE_NETWORK_FETCH=1 でスタンドアロン サイドカーを再起動してください。',
      errBrowseOnly: 'このワークスペースは読み取り専用のため、ライブラリに書き込めません。',
      errReadmeNotFound: 'そのリポジトリには使用できる README が見つかりませんでした。',
      errTimeout: 'タイムアウトしました：Trainer はまだこのソースを処理中です。自動的に再試行します。',
      errUnreachable: 'Trainer に接続できません。',
      errServerMessage: '追加に失敗しました（HTTP {status}）：{message}',
      errServerStatus: '追加に失敗しました：Trainer が HTTP {status} を返しました。',
      notifyLibraryTitle: 'Trainer ライブラリ',
      notifyPending: 'Trainer に追加中…',
      notifyQueuedTitle: 'Trainer がキャプチャを完了できませんでした',
      notifyFailedTitle: 'Trainer のキャプチャに失敗',
      notifyDraftTitle: 'Trainer コーチ',
      notifyQueueDoneTitle: '配信待ちを配信しました',
      // Download-to-project-folder entries (task 二).
      downloadAction: 'ライブラリにダウンロード',
      downloadBusy: 'ダウンロード中…',
      downloadUnsupported: 'ダウンロードは PDF と GitHub リポジトリで利用できます。',
      captureDownloaded: '{path} にダウンロードしました',
      captureDownloadedDeduped: 'すでに {path} にあります',
      captureDownloadQueued: 'Trainer がダウンロードを完了できなかったため、キューに追加しました（{count} 件待ち）',
      captureQueueFull: '待機キューがいっぱいです（100 件）。Trainer に送信してから新しい取得を行ってください。',
      notifyDownloadTitle: 'Trainer のダウンロード',
      openInVsCode: 'VS Code で開く',
      queueClear: 'キューを空にする',
      queueClearConfirm: '配信待ちキューを空にしますか？未配信のキャプチャは失われます。',
      queueCleared: '配信待ちキューを空にしました。',
      queuePendingSummary: '配信待ちが {count} 件あります',
      queueUnscopedSummary: '未紐付けの {count} 件がプロジェクト指定待ちです',
      queueDeliverToProject: '{name} に配信',
      queueDeliverCurrent: '現在のプロジェクトに配信',
      openSidePanel: 'Trainer 学習サイドパネルを開く',
      openPanelFailed: 'サイドパネルを開けませんでした。「Trainer を開く」をもう一度クリックしてください。',
      openPanelOnClickLabel: 'アイコンをクリックして直接サイドパネルを開く',
      importSiteCookies: 'このサイトのログイン Cookie を取り込む',
      importSiteCookiesBusy: 'ログイン Cookie を同期しています…',
      importSiteCookiesDone: '{domain} のログイン Cookie を {count} 件取り込みました',
      importSiteCookiesEmpty: 'このサイトに取り込める Cookie がありません（先にログインしてください）',
      importSiteCookiesUnpaired: 'サイト Cookie を取り込む前に Trainer へ接続してください',
      importSiteCookiesNoUrl: 'Cookie を取り込むには http/https ページを開いてください',
      importSiteCookiesFailed: 'ログイン Cookie の同期に失敗しました：{message}',
      sidecarVersionMismatch: '接続中の Trainer サービス（{sidecar}）がこの拡張機能（{extension}）と一致しません。VS Code で Trainer を開くか、スタンドアロンサービスを更新してください。',
      updateReadySummary: '新しいバージョン {version} の準備ができました。',
      reloadExtensionNow: '今すぐ再読み込み',
      sidecarVersionUnknown: '接続中のローカル Trainer サービスが古く、バージョンを報告していません（拡張機能 {extension}）。VS Code で Trainer を開くか、スタンドアロンサービスを更新してください。'
    },
    ko: {
      askPanelPageChanged: '페이지가 바뀌었습니다. 현재 페이지를 확인하고 다시 질문하세요.',
      appTitle: 'Trainer 캡처',
      needsPair: '페어링 필요',
      connectHeading: 'Trainer 연결',
      pairCodePlaceholder: '6자리 코드',
      autoReconnectAction: '자동으로 연결',
      pairCodeHint: 'VS Code의 Trainer 또는 독립 실행 버전의 터미널에서 페어링 코드를 확인하세요.',
      pairAction: '페어링',
      pairInvalidCode: '페어링 코드는 6자리 숫자여야 합니다.',
      pairCodeRejected: '페어링 코드가 잘못되었거나 만료되었습니다.',
      pairTransport: 'Trainer에 연결할 수 없습니다. VS Code에서 Trainer가 실행 중인지 확인하세요.',
      pairSuccess: '페어링됨',
      pairRevoke: '페어링 해제',
      pairRevokeHint: '페어링을 해제하면 로컬 자격 증명, 전송 대기 큐, 로컬 캡처 기록이 모두 지워집니다. 계속할까요?',
      pairRevokeDone: '페어링을 해제했습니다',
      pairRevokeLocalOnly: '로컬에서 해제했지만 Trainer에 알리지 못했습니다(오프라인 상태일 수 있습니다).',
      openTrainer: 'Trainer 열기',
      moreOptions: '추가 옵션',
      close: '닫기',
      captureHeading: '라이브러리에 추가',
      captureDestination: '{name}에 수록',
      captureDestinationLocked: '{name}에 수록 · 고정됨',
      capturePage: '이 페이지를 라이브러리에 추가',
      captureBusy: '추가 중…',
      queueFlushed: '{count}개를 전송했습니다',
      queueNothing: '전송할 항목이 없습니다.',
      queueOffline: 'Trainer에 아직 연결할 수 없습니다. 자동으로 다시 시도합니다.',
      queueUnpaired: '아직 페어링되지 않아 전송할 수 없습니다.',
      queueEmpty: '전송 대기 중인 항목이 없습니다.',
      autoConnecting: '로컬 Trainer에 연결하는 중…',
      autoPairFailed: 'Trainer가 아직 실행 중이 아닙니다',
      coachQueued: '대기열에 저장했습니다. Trainer가 시작되면 코치 입력창에 채워집니다({count}개 대기).',
      coachQueueFull: '대기열이 가득 찼습니다(100개). 먼저 Trainer를 열어 전달하세요.',
      queueWorkspaceChanged: '이 항목은 다른 작업 공간의 것입니다. 보관되지만 현재 프로젝트로 전달되지는 않습니다.',
      statusOk: '추가됨',
      statusDuplicated: '이미 라이브러리에 있음',
      statusQueued: '대기 중',
      statusFailed: '실패',
      kindWeb: '웹 페이지',
      kindPdf: 'PDF',
      kindGithub: 'GitHub 리포지토리',
      kindGitee: 'Gitee 리포지토리',
      kindGitlab: 'GitLab 리포지토리',
      kindUnknown: '출처',
      menuAsk: 'Trainer에게 질문',
      menuSave: '학습 라이브러리에 수록',
      menuArchive: 'PDF / 리포지토리 문서 보관',
      captureSuccess: '라이브러리에 추가했습니다: {title}',
      captureDeduped: '이미 라이브러리에 있습니다: {title}',
      captureDuplicateLocal: '이미 라이브러리에 있습니다(로컬 기록): {title}',
      captureDuplicateQueued: '이미 전송 대기 큐에 있습니다: {title}',
      captureQueued: 'Trainer가 캡처를 완료하지 못해 대기열에 넣었습니다({count}개 대기)',
      captureFailed: '추가 실패: {message}',
      captureNoUrl: '이 항목에는 캡처할 http/https 주소가 없습니다.',
      captureGithubNeedsRepo: 'GitHub 캡처에는 리포지토리 URL(github.com/<owner>/<repo>)이 필요합니다.',
      coachSent: 'Trainer 입력창에 넣었습니다(아직 전송 안 됨)',
      coachFailed: 'Trainer로 보내지 못했습니다: {message}',
      coachEmptySelection: '보낼 선택 텍스트가 없습니다.',
      errUnauthorized: '자격 증명이 유효하지 않거나 해제되었습니다. 다시 페어링하세요.',
      errNetworkDisabled: 'Trainer의 네트워크 가져오기가 꺼져 있어 이 소스를 내려받을 수 없습니다. 설정 trainer.research.networkEnabled를 켜거나 TRAINER_ENABLE_NETWORK_FETCH=1로 독립 사이드카를 다시 시작하세요.',
      errBrowseOnly: '이 워크스페이스는 읽기 전용이라 라이브러리에 쓸 수 없습니다.',
      errReadmeNotFound: '해당 리포지토리에서 사용할 수 있는 README를 찾지 못했습니다.',
      errTimeout: '시간 초과: Trainer가 아직 이 소스를 처리 중입니다. 자동으로 다시 시도합니다.',
      errUnreachable: 'Trainer에 연결할 수 없습니다.',
      errServerMessage: '추가 실패(HTTP {status}): {message}',
      errServerStatus: '추가 실패: Trainer가 HTTP {status}를 반환했습니다.',
      notifyLibraryTitle: 'Trainer 라이브러리',
      notifyPending: 'Trainer에 추가 중…',
      notifyQueuedTitle: 'Trainer가 캡처를 완료하지 못했습니다',
      notifyFailedTitle: 'Trainer 캡처 실패',
      notifyDraftTitle: 'Trainer 코치',
      notifyQueueDoneTitle: '전송 대기 전송 완료',
      // Download-to-project-folder entries (task 二).
      downloadAction: '라이브러리로 다운로드',
      downloadBusy: '다운로드 중…',
      downloadUnsupported: '다운로드는 PDF와 GitHub 리포지토리에서 사용할 수 있습니다.',
      captureDownloaded: '{path}에 다운로드했습니다',
      captureDownloadedDeduped: '이미 {path}에 있습니다',
      captureDownloadQueued: 'Trainer가 다운로드를 완료하지 못해 대기열에 넣었습니다({count}개 대기)',
      captureQueueFull: '대기 열이 가득 찼습니다(100개). Trainer로 전송한 후에 새로 캡처하세요.',
      notifyDownloadTitle: 'Trainer 다운로드',
      openInVsCode: 'VS Code에서 열기',
      queueClear: '대기열 비우기',
      queueClearConfirm: '전송 대기 큐를 비울까요? 아직 전송되지 않은 캡처는 사라집니다.',
      queueCleared: '대기열을 비웠습니다.',
      queuePendingSummary: '전송 대기 중인 항목 {count}개',
      queueUnscopedSummary: '프로젝트 미지정 항목 {count}개가 전송을 기다립니다',
      queueDeliverToProject: '{name}에 전달',
      queueDeliverCurrent: '현재 프로젝트로 전달',
      openSidePanel: 'Trainer 학습 사이드 패널 열기',
      openPanelFailed: '사이드 패널을 열 수 없습니다. ‘Trainer 열기’를 다시 눌러 주세요.',
      openPanelOnClickLabel: '툴바 아이콘 클릭 시 사이드 패널 바로 열기',
      importSiteCookies: '이 사이트의 로그인 쿠키 가져오기',
      importSiteCookiesBusy: '현재 사이트 로그인 쿠키를 동기화하는 중…',
      importSiteCookiesDone: '{domain}의 로그인 쿠키 {count}개를 가져왔습니다',
      importSiteCookiesEmpty: '이 사이트에 가져올 쿠키가 없습니다 (먼저 페이지에 로그인하세요)',
      importSiteCookiesUnpaired: '사이트 쿠키를 가져오기 전에 Trainer에 연결하세요',
      importSiteCookiesNoUrl: '쿠키를 가져오려면 열린 http/https 페이지로 이동하세요',
      importSiteCookiesFailed: '로그인 쿠키 동기화 실패: {message}',
      sidecarVersionMismatch: '연결된 Trainer 서비스({sidecar})가 이 확장 프로그램({extension})과 일치하지 않습니다. VS Code에서 Trainer를 열거나 독립 서비스를 업데이트하세요.',
      updateReadySummary: '새 버전 {version}이 준비되었습니다.',
      reloadExtensionNow: '지금 다시 로드',
      sidecarVersionUnknown: '연결된 로컬 Trainer 서비스가 오래되어 버전을 보고하지 않습니다(확장 프로그램 {extension}). VS Code에서 Trainer를 열거나 독립 서비스를 업데이트하세요.'
    },
    pt: {
      askPanelPageChanged: 'A página mudou. Confira a página atual e pergunte novamente.',
      appTitle: 'Captura do Trainer',
      needsPair: 'Emparelhamento necessário',
      connectHeading: 'Conectar ao Trainer',
      pairCodePlaceholder: 'Código de 6 dígitos',
      autoReconnectAction: 'Conectar automaticamente',
      pairCodeHint: 'Use o código de pareamento exibido pelo Trainer no VS Code ou no terminal da versão independente.',
      pairAction: 'Emparelhar',
      pairInvalidCode: 'O código de emparelhamento deve ter 6 dígitos.',
      pairCodeRejected: 'Esse código de emparelhamento está incorreto ou expirou.',
      pairTransport: 'O Trainer está inacessível. Verifique se o Trainer está em execução no VS Code.',
      pairSuccess: 'Emparelhado',
      pairRevoke: 'Revogar emparelhamento',
      pairRevokeHint: 'Revogar o emparelhamento apaga a credencial local, a fila de entrega e os registros de captura locais. Continuar?',
      pairRevokeDone: 'Emparelhamento revogado',
      pairRevokeLocalOnly: 'Revogado localmente; não foi possível avisar o Trainer (provavelmente offline).',
      openTrainer: 'Abrir Trainer',
      moreOptions: 'Mais opções',
      close: 'Fechar',
      captureHeading: 'Adicionar à biblioteca',
      captureDestination: 'Vai para {name}',
      captureDestinationLocked: 'Vai para {name} · fixado',
      capturePage: 'Adicionar esta página à biblioteca',
      captureBusy: 'Adicionando…',
      queueFlushed: '{count} item(ns) entregue(s)',
      queueNothing: 'Nada a entregar.',
      queueOffline: 'O Trainer continua inacessível; nova tentativa automática.',
      queueUnpaired: 'Ainda não emparelhado; nada pode ser entregue.',
      queueEmpty: 'Nada aguardando entrega.',
      autoConnecting: 'Conectando ao Trainer local…',
      autoPairFailed: 'O Trainer ainda não está em execução',
      coachQueued: 'Na fila — será preenchido no compositor quando o Trainer iniciar ({count} pendentes)',
      coachQueueFull: 'A fila está cheia (100). Abra o Trainer para entregá-la primeiro.',
      queueWorkspaceChanged: 'Este item pertence a outro espaço de trabalho. Ele é mantido, mas não será entregue ao projeto atual.',
      statusOk: 'Adicionado',
      statusDuplicated: 'Já na biblioteca',
      statusQueued: 'Na fila',
      statusFailed: 'Falha',
      kindWeb: 'Página da web',
      kindPdf: 'PDF',
      kindGithub: 'Repositório do GitHub',
      kindGitee: 'Repositório do Gitee',
      kindGitlab: 'Repositório do GitLab',
      kindUnknown: 'Fonte',
      menuAsk: 'Perguntar ao Trainer',
      menuSave: 'Salvar na biblioteca de aprendizado',
      menuArchive: 'Arquivar PDF / arquivos do repositório',
      captureSuccess: 'Adicionado à biblioteca: {title}',
      captureDeduped: 'Já está na biblioteca: {title}',
      captureDuplicateLocal: 'Já está na sua biblioteca (registro local): {title}',
      captureDuplicateQueued: 'Já está na fila de entrega: {title}',
      captureQueued: 'O Trainer não conseguiu concluir a captura; na fila ({count} pendentes)',
      captureFailed: 'Falha ao adicionar: {message}',
      captureNoUrl: 'Este item não tem um endereço http/https para capturar.',
      captureGithubNeedsRepo: 'A captura do GitHub exige uma URL de repositório (github.com/<owner>/<repo>).',
      coachSent: 'Enviado para o campo do Trainer (ainda não enviado)',
      coachFailed: 'Não foi possível enviar ao Trainer: {message}',
      coachEmptySelection: 'Não há texto selecionado para enviar.',
      errUnauthorized: 'A credencial é inválida ou foi revogada; emparelhe novamente.',
      errNetworkDisabled: 'O Trainer está com a busca na rede desativada; esta fonte não pode ser baixada. Ative a configuração trainer.research.networkEnabled ou reinicie o sidecar independente com TRAINER_ENABLE_NETWORK_FETCH=1.',
      errBrowseOnly: 'Este workspace é somente leitura; não é possível gravar na biblioteca.',
      errReadmeNotFound: 'Nenhum README utilizável foi encontrado nesse repositório.',
      errTimeout: 'Tempo esgotado: o Trainer ainda está processando esta fonte; haverá nova tentativa.',
      errUnreachable: 'O Trainer está inacessível.',
      errServerMessage: 'Falha ao adicionar (HTTP {status}): {message}',
      errServerStatus: 'Falha ao adicionar: o Trainer retornou HTTP {status}.',
      notifyLibraryTitle: 'Biblioteca do Trainer',
      notifyPending: 'Adicionando ao Trainer…',
      notifyQueuedTitle: 'O Trainer não conseguiu concluir a captura',
      notifyFailedTitle: 'Falha na captura do Trainer',
      notifyDraftTitle: 'Treinador do Trainer',
      notifyQueueDoneTitle: 'Fila entregue',
      // Download-to-project-folder entries (task 二).
      downloadAction: 'Baixar para a biblioteca',
      downloadBusy: 'Baixando…',
      downloadUnsupported: 'O download está disponível para PDFs e repositórios do GitHub.',
      captureDownloaded: 'Baixado para {path}',
      captureDownloadedDeduped: 'Já está baixado em {path}',
      captureDownloadQueued: 'O Trainer não conseguiu concluir o download; na fila ({count} pendentes)',
      captureQueueFull: 'A fila pendente está cheia (100). Entregue ao Trainer antes de capturar mais.',
      notifyDownloadTitle: 'Download do Trainer',
      openInVsCode: 'Abrir no VS Code',
      queueClear: 'Limpar a fila',
      queueClearConfirm: 'Limpar a fila de entrega? As capturas ainda não entregues serão perdidas.',
      queueCleared: 'Fila pendente limpa.',
      queuePendingSummary: '{count} item(ns) pendente(s) na fila',
      queueUnscopedSummary: '{count} item(ns) sem projeto aguardando entrega',
      queueDeliverToProject: 'Entregar em {name}',
      queueDeliverCurrent: 'Entregar ao projeto atual',
      openSidePanel: 'Abrir painel lateral do Trainer',
      openPanelFailed: 'Não foi possível abrir o painel lateral. Clique novamente em “Abrir Trainer”.',
      openPanelOnClickLabel: 'Abrir painel lateral ao clicar no ícone',
      importSiteCookies: 'Importar cookies de login deste site',
      importSiteCookiesBusy: 'Importando cookies de login do site…',
      importSiteCookiesDone: '{count} cookies de login importados de {domain}',
      importSiteCookiesEmpty: 'Nenhum cookie encontrado neste site (faça login na página primeiro)',
      importSiteCookiesUnpaired: 'Conecte o Trainer antes de importar cookies do site',
      importSiteCookiesNoUrl: 'Mude para uma página http/https aberta para importar cookies',
      importSiteCookiesFailed: 'Falha ao importar cookies de login: {message}',
      sidecarVersionMismatch: 'O serviço local do Trainer ({sidecar}) não corresponde a esta extensão ({extension}). Abra o Trainer no VS Code ou atualize o serviço independente.',
      updateReadySummary: 'Atualização {version} pronta — recarregue para aplicar.',
      reloadExtensionNow: 'Recarregar agora',
      sidecarVersionUnknown: 'O serviço local do Trainer está desatualizado e não informa a versão (extensão {extension}). Abra o Trainer no VS Code ou atualize o serviço independente.'
    }
  };

  // Language tags for `document.documentElement.lang`.
  const LOCALE_TAGS = {
    zh: 'zh-CN',
    en: 'en',
    es: 'es-ES',
    fr: 'fr-FR',
    de: 'de-DE',
    ja: 'ja-JP',
    ko: 'ko-KR',
    pt: 'pt-BR'
  };

  const LOCALE_PREFIXES = ['zh', 'en', 'es', 'fr', 'de', 'ja', 'ko', 'pt'];

  /**
   * Simple prefix match on a BCP 47 tag: zh-TW → zh, en-GB → en, es-419 → es,
   * pt-PT → pt, ja → ja. Anything unrecognized falls back to en.
   */
  function resolveLocale(language) {
    const value = String(language || '').trim().toLowerCase();
    if (!value) {
      return 'en';
    }
    for (const prefix of LOCALE_PREFIXES) {
      if (value === prefix || value.indexOf(`${prefix}-`) === 0 || value.indexOf(`${prefix}_`) === 0) {
        return prefix;
      }
    }
    return 'en';
  }

  /** BCP 47 tag for the resolved locale, for the popup root element. */
  function resolveLanguageTag(language) {
    return LOCALE_TAGS[resolveLocale(language)] || LOCALE_TAGS.en;
  }

  function copyFor(language) {
    const locale = resolveLocale(language);
    if (locale === 'en') {
      return Object.assign({}, COPY.en);
    }
    return Object.assign({}, COPY.en, COPY[locale]);
  }

  function formatCopy(template, values) {
    if (typeof template !== 'string') {
      return '';
    }
    return template.replace(/\{(\w+)\}/g, (match, key) => {
      if (values && Object.prototype.hasOwnProperty.call(values, key) && values[key] !== null && values[key] !== undefined) {
        return String(values[key]);
      }
      return match;
    });
  }

  // -------------------------------------------------------------------- urls --

  const TRACKING_PARAM_PATTERNS = [/^utm_/i];
  const TRACKING_PARAMS = new Set([
    '_ga',
    '_gl',
    'dclid',
    'fbclid',
    'gclid',
    'igshid',
    'mc_cid',
    'mc_eid',
    'ref_src',
    'ref_url',
    'scm',
    'spm',
    'trk',
    'twclid',
    'yclid'
  ]);

  function isTrackingParam(name) {
    const value = String(name || '');
    if (!value) {
      return false;
    }
    if (TRACKING_PARAM_PATTERNS.some((pattern) => pattern.test(value))) {
      return true;
    }
    return TRACKING_PARAMS.has(value.toLowerCase());
  }

  function httpUrlOnly(url) {
    return /^https?:\/\//i.test(String(url || '').trim());
  }

  function isNonPublicIpv4Octets(a, b) {
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }

  /**
   * The eight 16-bit groups of an IPv6 literal, or null when the text is not
   * one. `new URL()` has already normalised the host by the time it reaches
   * here, so `::ffff:127.0.0.1` arrives as `::ffff:7f00:1`: a guard that looks
   * for the dotted tail with a regex never matches it, and the mapped address
   * walks straight through. Reading the groups is what makes the four
   * translation prefixes below reachable at all.
   */
  function parseIpv6Hextets(host) {
    let body = String(host || '').toLowerCase();
    if (!body.includes(':')) return null;
    // A dotted tail is legal input even though WHATWG normalisation removes it.
    const dotted = body.match(/^(.*:)((?:\d{1,3}\.){3}\d{1,3})$/);
    if (dotted) {
      const octets = dotted[2].split('.').map((part) => Number(part));
      if (octets.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) return null;
      const high = (octets[0] << 8) | octets[1];
      const low = (octets[2] << 8) | octets[3];
      body = `${dotted[1]}${high.toString(16)}:${low.toString(16)}`;
    }
    const halves = body.split('::');
    if (halves.length > 2) return null;
    const readGroup = (group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : null);
    const left = [];
    for (const group of halves[0] ? halves[0].split(':') : []) {
      const value = readGroup(group);
      if (value === null) return null;
      left.push(value);
    }
    const right = [];
    for (const group of halves.length === 2 && halves[1] ? halves[1].split(':') : []) {
      const value = readGroup(group);
      if (value === null) return null;
      right.push(value);
    }
    if (halves.length === 2) {
      const fill = 8 - left.length - right.length;
      if (fill < 0) return null;
      return [...left, ...new Array(fill).fill(0), ...right];
    }
    return left.length === 8 ? left : null;
  }

  /**
   * The IPv4 address an IPv6 literal carries, or null when it carries none.
   * Four prefixes translate to IPv4 and all four reach the same private space:
   * IPv4-mapped `::ffff:0:0/96`, the deprecated IPv4-compatible `::/96`, the
   * NAT64 well-known prefix `64:ff9b::/96`, and 6to4 `2002::/16`.
   */
  function embeddedIpv4(hextets) {
    if (!hextets || hextets.length !== 8) return null;
    const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
    const low32 = [(h6 >> 8) & 255, h6 & 255, (h7 >> 8) & 255, h7 & 255];
    const leadingZero = h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0;
    if (leadingZero && (h5 === 0xffff || h5 === 0)) return low32;
    if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) return low32;
    if (h0 === 0x2002) return [(h1 >> 8) & 255, h1 & 255, (h2 >> 8) & 255, h2 & 255];
    return null;
  }

  /** Non-public IPv6 ranges that embed no IPv4 address of their own. */
  function isNonPublicIpv6Hextets(hextets) {
    const h0 = hextets[0];
    if ((h0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
    if ((h0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
    if ((h0 & 0xff00) === 0xff00) return true; // multicast ff00::/8
    return false;
  }

  function isPublicHttpUrl(rawUrl) {
    const input = String(rawUrl || '').trim();
    if (!httpUrlOnly(input)) {
      return false;
    }
    let parsed;
    try {
      parsed = new URL(input);
    } catch (_error) {
      return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (parsed.username || parsed.password) {
      return false;
    }
    if (parsed.port) {
      const expected = parsed.protocol === 'https:' ? '443' : '80';
      if (parsed.port !== expected) {
        return false;
      }
    }
    const host = String(parsed.hostname || '')
      .replace(/^\[|\]$/g, '')
      .replace(/\.+$/, '')
      .toLowerCase();
    if (!host) {
      return false;
    }
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return false;
    }
    const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4Match) {
      const octets = ipv4Match.slice(1).map((part) => Number(part));
      if (octets.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) {
        return false;
      }
      return !isNonPublicIpv4Octets(octets[0], octets[1]);
    }
    if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
      return false;
    }
    if (host.includes(':')) {
      const hextets = parseIpv6Hextets(host);
      // A literal this guard cannot read is never assumed to be public.
      if (!hextets) {
        return false;
      }
      const embedded = embeddedIpv4(hextets);
      if (embedded) {
        return !isNonPublicIpv4Octets(embedded[0], embedded[1]);
      }
      if (isNonPublicIpv6Hextets(hextets)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Canonical capture URL: no hash, no tracking parameters, no redundant
   * trailing slash. Returns '' for anything that is not http(s).
   */
  function normalizeCaptureUrl(rawUrl) {
    const input = String(rawUrl || '').trim();
    if (!httpUrlOnly(input)) {
      return '';
    }
    let parsed;
    try {
      parsed = new URL(input);
    } catch (_error) {
      return '';
    }
    parsed.hash = '';
    const kept = [];
    for (const [name, value] of parsed.searchParams.entries()) {
      if (!isTrackingParam(name)) {
        kept.push([name, value]);
      }
    }
    parsed.search = '';
    for (const [name, value] of kept) {
      parsed.searchParams.append(name, value);
    }
    if (parsed.pathname.length > 1) {
      const collapsed = parsed.pathname.replace(/\/+$/, '');
      parsed.pathname = collapsed || '/';
    }
    return parsed.href;
  }

  /**
   * Dedup key: canonical URL with parameters sorted, scoped by capture kind and
   * by the capture *action* — so the "README + structure" and "with docs/"
   * GitHub variants never collapse into one entry, and a download into the
   * library folder is never masked by an earlier add-to-library capture of the
   * same source (and vice versa). A download also carries its target folder:
   * the same PDF saved into two folders is two legitimate actions, while a
   * repeat into the same folder is a duplicate.
   */
  function buildDedupKey(target) {
    const normalized = normalizeCaptureUrl(target && target.url);
    if (!normalized) {
      return '';
    }
    const kind = normalizeKind(target && target.kind);
    const variant = buildDedupVariant(kind, target);
    let canonical = normalized;
    try {
      const parsed = new URL(normalized);
      const sorted = Array.from(parsed.searchParams.entries()).sort((first, second) => {
        if (first[0] !== second[0]) {
          return first[0] < second[0] ? -1 : 1;
        }
        return first[1] < second[1] ? -1 : first[1] > second[1] ? 1 : 0;
      });
      parsed.search = '';
      for (const [name, value] of sorted) {
        parsed.searchParams.append(name, value);
      }
      canonical = parsed.href;
    } catch (_error) {
      canonical = normalized;
    }
    const scope = [target && target.workspaceId || '', target && target.captureMode || 'snapshot', target && target.selection || ''];
    return `${kind}|${variant}|${canonical}|${JSON.stringify(scope)}`;
  }

  function buildDedupVariant(kind, target) {
    const parts = [];
    if (isDownloadTarget(target)) {
      parts.push('download');
      parts.push(normalizeTargetDir(target && target.targetDir).toLowerCase());
    }
    return parts.length ? parts.join('+') : 'base';
  }

  function normalizeKind(value) {
    const kind = String(value || '').trim().toLowerCase();
    return CAPTURE_KINDS.indexOf(kind) >= 0 ? kind : 'web';
  }

  // -------------------------------------------------------------- download --

  function supportsDownload(kind) {
    return DOWNLOAD_KINDS.indexOf(normalizeKind(kind)) >= 0;
  }

  function isDownloadTarget(target) {
    return Boolean(target) && target.download === true && supportsDownload(target.kind);
  }

  /**
   * Normalize a user-supplied download folder into a project-relative path
   * ending with '/'. An empty value resolves to DEFAULT_TARGET_DIR; anything
   * the sidecar would reject — absolute path, drive letter, '~', '..', hidden
   * or reserved segments, over-long path — resolves to '' so the caller can
   * reject it instead of forwarding a dangerous path to the sidecar.
   */
  function normalizeTargetDir(value) {
    const raw = String(value === null || value === undefined ? '' : value)
      .trim()
      .replace(/\\/g, '/');
    if (!raw) {
      return DEFAULT_TARGET_DIR;
    }
    if (raw.startsWith('/') || raw.startsWith('~') || /^[A-Za-z]:/.test(raw)) {
      return '';
    }
    if (raw.length > MAX_TARGET_DIR_CHARS) {
      return '';
    }
    const segments = raw.split('/').map((segment) => segment.trim()).filter(Boolean);
    if (!segments.length) {
      return DEFAULT_TARGET_DIR;
    }
    if (segments.length > MAX_TARGET_DIR_DEPTH) {
      return '';
    }
    for (const segment of segments) {
      if (segment === '.' || segment === '..' || segment.startsWith('.')) {
        return '';
      }
      if (segment.length > MAX_TARGET_DIR_SEGMENT_CHARS) {
        return '';
      }
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f<>:"|?*]/.test(segment)) {
        return '';
      }
      if (RESERVED_TARGET_DIR_SEGMENTS.has(segment.toLowerCase())) {
        return '';
      }
    }
    return `${segments.join('/')}/`;
  }

  /** True when the input is empty (default folder) or a safe relative folder. */
  function targetDirIsValid(value) {
    const raw = String(value === null || value === undefined ? '' : value).trim();
    if (!raw) {
      return true;
    }
    return normalizeTargetDir(raw) !== '';
  }

  function historySavedPath(entry) {
    return String((entry && entry.savedPath) || '').trim();
  }

  function isPdfUrl(url) {
    try {
      const parsed = new URL(String(url || ''));
      return /\.pdf$/i.test(parsed.pathname) ||
        (/^(?:(?:www|export)\.)?arxiv\.org$/i.test(parsed.hostname) &&
          /^\/pdf\/[^/]+(?:\/[^/]+)?\/?$/i.test(parsed.pathname));
    } catch {
      return false;
    }
  }

  const GITEE_RESERVED_OWNERS = new Set([
    'about',
    'dashboard',
    'education',
    'enterprises',
    'explore',
    'features',
    'help',
    'login',
    'notifications',
    'organizations',
    'profile',
    'search',
    'settings',
    'signup'
  ]);

  const GITLAB_RESERVED_PREFIXES = new Set([
    'admin',
    'dashboard',
    'explore',
    'groups',
    'help',
    'profile',
    'projects',
    'search',
    'users'
  ]);

  function isRepoKind(kind) {
    const normalized = normalizeKind(kind);
    return normalized === 'github_repo' || normalized === 'gitee_repo' || normalized === 'gitlab_repo';
  }

  function githubRepoLabel(url) {
    const match = String(url || '').match(
      /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/|$|[?#])/i
    );
    if (!match) {
      return null;
    }
    if (GITHUB_RESERVED_OWNERS.has(match[1].toLowerCase())) {
      return null;
    }
    return `${match[1]}/${match[2]}`;
  }

  function repoLabel(url) {
    const raw = String(url || '').trim();
    const github = githubRepoLabel(raw);
    if (github) {
      return github;
    }
    const giteeMatch = raw.match(
      /^https?:\/\/(?:www\.)?gitee\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/|$|[?#])/i
    );
    if (giteeMatch) {
      if (GITEE_RESERVED_OWNERS.has(giteeMatch[1].toLowerCase())) {
        return null;
      }
      return `${giteeMatch[1]}/${giteeMatch[2]}`;
    }
    if (!/\/-\//.test(raw) && !isPdfUrl(raw)) {
      const gitlabMatch = raw.match(
        /^https?:\/\/(?:www\.)?gitlab\.com\/([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+?)(?:\.git)?(?:\/?(?:[?#]|$))/i
      );
      if (gitlabMatch) {
        const first = gitlabMatch[1].split('/')[0].toLowerCase();
        if (GITLAB_RESERVED_PREFIXES.has(first)) {
          return null;
        }
        return gitlabMatch[1];
      }
    }
    return null;
  }

  function detectKind(url) {
    const raw = String(url || '').trim();
    if (isPdfUrl(raw)) {
      return 'pdf';
    }
    const host = String((raw.match(/^https?:\/\/([^/?#]+)/i) || [])[1] || '').toLowerCase();
    if (host === 'github.com' || host === 'www.github.com') {
      // GitHub reserves top-level paths (settings, marketplace, ...), so the
      // repository root is the only repo shape.
      if (githubRepoLabel(url) && /^https?:\/\/(?:www\.)?github\.com\/[^/?#]+\/[^/?#]+\/?(?:[?#]|$)/i.test(raw)) {
        return 'github_repo';
      }
      return 'web';
    }
    if (host === 'gitee.com' || host === 'www.gitee.com') {
      if (repoLabel(url) && /^https?:\/\/(?:www\.)?gitee\.com\/[^/?#]+\/[^/?#]+\/?(?:[?#]|$)/i.test(raw)) {
        return 'gitee_repo';
      }
      return 'web';
    }
    if (host === 'gitlab.com' || host === 'www.gitlab.com') {
      // GitLab nests groups: the repository is the last segment before the
      // reserved `/-/` paths.
      if (repoLabel(url) && /^https?:\/\/(?:www\.)?gitlab\.com\/[^/?#]+(?:\/[^/?#]+)+\/?(?:[?#]|$)/i.test(raw) && !/\/-\//.test(raw)) {
        return 'gitlab_repo';
      }
      return 'web';
    }
    return 'web';
  }

  /**
   * Read a QR code from an image file with the browser's own detector. The
   * platform API needs no extra dependency and never sends the image anywhere.
   */
  function buildDeepLink(resourceId) {
    const id = String(resourceId || '').trim();
    return id ? `${DEEP_LINK_PREFIX}${encodeURIComponent(id)}` : '';
  }

  function normalizeBaseUrl(value) {
    const raw = String(value || '').trim();
    if (!raw) {
      return '';
    }
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
    let parsed;
    try {
      parsed = new URL(withScheme);
    } catch (_error) {
      return '';
    }
    if (!parsed.hostname || !parsed.host) {
      return '';
    }
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.protocol}//${parsed.host}${path}`;
  }

  function isVsCodeManagedBaseUrl(baseUrl) {
    const normalized = normalizeBaseUrl(baseUrl);
    if (!normalized) {
      return false;
    }
    let parsed;
    try {
      parsed = new URL(normalized);
    } catch (_error) {
      return false;
    }
    if (parsed.protocol !== 'http:') {
      return false;
    }
    const host = String(parsed.hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
      return false;
    }
    const port = Number(parsed.port || 80);
    if (!Number.isInteger(port)) {
      return false;
    }
    let defaultPort = 8765;
    try {
      const parsedDefault = new URL(SIDECAR.defaultBaseUrl);
      const num = Number(parsedDefault.port || 80);
      if (Number.isInteger(num)) defaultPort = num;
    } catch (_error) {
      /* keep 8765 */
    }
    return port === defaultPort || (port >= SIDECAR.managedPortStart && port <= SIDECAR.managedPortEnd);
  }

  function normalizeRuntimeMode(value, options) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'vscode' || raw === 'standalone') {
      return raw;
    }
    const opts = options || {};
    if (String(opts.workspaceId || '').trim() === 'trainer-browser-personal') {
      return 'standalone';
    }
    const base = normalizeBaseUrl(opts.baseUrl);
    if (base) {
      const standaloneBase = normalizeBaseUrl(opts.standaloneBaseUrl);
      if (standaloneBase && base === standaloneBase) {
        return 'standalone';
      }
      try {
        const port = Number(new URL(base).port || 80);
        if (port === SIDECAR.standalonePersonalPort) {
          return 'standalone';
        }
      } catch (_error) {
        /* ignore */
      }
    }
    return '';
  }

  function isStandaloneCandidate(candidate) {
    if (!candidate || typeof candidate !== 'object') {
      return false;
    }
    const mode = normalizeRuntimeMode(candidate.runtimeMode || candidate.runtime_mode, {
      baseUrl: candidate.baseUrl,
      workspaceId: candidate.workspaceId
    });
    if (mode === 'standalone') {
      return true;
    }
    if (mode === 'vscode') {
      return false;
    }
    return Boolean(candidate.baseUrl && !isVsCodeManagedBaseUrl(candidate.baseUrl));
  }

  function parseSemverParts(version) {
    const match = String(version || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
    if (!match) {
      return null;
    }
    return {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      prerelease: match[4] || ''
    };
  }

  function compareSidecarVersion(sidecarVersion, expectedVersion) {
    const sidecar = String(sidecarVersion || '').trim();
    const expected = String(expectedVersion || '').trim();
    if (!expected) {
      return { compatible: true, state: 'unknown', sidecarVersion: sidecar, expectedVersion: '' };
    }
    if (!sidecar) {
      return { compatible: false, state: 'unversioned', sidecarVersion: '', expectedVersion: expected };
    }
    if (sidecar === expected) {
      return { compatible: true, state: 'match', sidecarVersion: sidecar, expectedVersion: expected };
    }
    const left = parseSemverParts(sidecar);
    const right = parseSemverParts(expected);
    if (left && right) {
      for (const part of ['major', 'minor', 'patch']) {
        if (left[part] !== right[part]) {
          return {
            compatible: false,
            state: left[part] < right[part] ? 'outdated' : 'newer',
            sidecarVersion: sidecar,
            expectedVersion: expected
          };
        }
      }
    }
    return { compatible: false, state: 'mismatch', sidecarVersion: sidecar, expectedVersion: expected };
  }

  function formatVersionMismatchNotice(comparison, copy) {
    if (!comparison || comparison.compatible) {
      return '';
    }
    const dict = copy || COPY.en;
    if (comparison.state === 'unversioned' || !comparison.sidecarVersion) {
      return formatCopy(dict.sidecarVersionUnknown, { extension: comparison.expectedVersion });
    }
    return formatCopy(dict.sidecarVersionMismatch, {
      sidecar: comparison.sidecarVersion,
      extension: comparison.expectedVersion
    });
  }

  /**
   * Decide whether an unpacked (`installType === 'development'`) extension
   * should self-reload to pick up files freshly synced into
   * `~/.trainer/browser-capture` by the VS Code host.
   *
   * Guarded against infinite reload loops: if the extension already attempted
   * a reload for the exact same (fromVersion, fromHash) -> (targetVersion, targetHash)
   * transition and came back unchanged (e.g. it was loaded from a different
   * folder or a copied ZIP snapshot), it refuses to reload again.
   */
  function evaluateUnpackedAutoReload(input) {
    const source = input && typeof input === 'object' ? input : {};
    const installType = String(source.installType || '').trim();
    const currentVersion = String(source.currentVersion || '').trim();
    const currentHash = String(source.currentHash || '').trim();
    const stagedVersion = String(source.stagedVersion || '').trim();
    const stagedHash = String(source.stagedHash || '').trim();
    const lastAttempt =
      source.lastAttempt && typeof source.lastAttempt === 'object' ? source.lastAttempt : null;
    if (installType !== 'development') {
      return {
        shouldReload: false,
        reason: 'not_unpacked',
        targetVersion: stagedVersion,
        targetHash: stagedHash
      };
    }
    if (!currentVersion || !stagedVersion) {
      return {
        shouldReload: false,
        reason: 'missing_version',
        targetVersion: stagedVersion,
        targetHash: stagedHash
      };
    }
    const comparison = compareSidecarVersion(stagedVersion, currentVersion);
    const versionNewer = comparison.state === 'newer';
    const hashUpdated =
      comparison.state === 'match' &&
      Boolean(currentHash && stagedHash && currentHash !== stagedHash);
    if (!versionNewer && !hashUpdated) {
      return {
        shouldReload: false,
        reason: 'up_to_date',
        targetVersion: stagedVersion,
        targetHash: stagedHash
      };
    }
    if (
      lastAttempt &&
      String(lastAttempt.fromVersion || '').trim() === currentVersion &&
      String(lastAttempt.targetVersion || '').trim() === stagedVersion &&
      String(lastAttempt.fromHash || '').trim() === currentHash &&
      String(lastAttempt.targetHash || '').trim() === stagedHash
    ) {
      return {
        shouldReload: false,
        reason: 'already_attempted',
        targetVersion: stagedVersion,
        targetHash: stagedHash
      };
    }
    return {
      shouldReload: true,
      reason: versionNewer ? 'newer_version' : 'updated_bundle_hash',
      targetVersion: stagedVersion,
      targetHash: stagedHash
    };
  }

  // ----------------------------------------------------------------- probes --

  /**
   * Ordered, de-duplicated probe candidates: a managed last-known VS Code URL
   * first (fast path), then the default port, then the VS Code managed range,
   * and finally any non-managed stored URL (e.g. a cached standalone daemon on
   * :34880) or explicit fallback URL so a stale standalone daemon never shadows
   * a live VS Code sidecar while still falling back cleanly when VS Code is closed.
   */
  function buildProbeCandidates(options) {
    const opts = options || {};
    const host = String(opts.host || SIDECAR.host).trim() || SIDECAR.host;
    const defaultBaseUrl = normalizeBaseUrl(opts.defaultBaseUrl || SIDECAR.defaultBaseUrl);
    const rawStart = Number(opts.portStart);
    const rawEnd = Number(opts.portEnd);
    const start = Number.isFinite(rawStart) ? Math.trunc(rawStart) : SIDECAR.managedPortStart;
    const end = Number.isFinite(rawEnd) ? Math.trunc(rawEnd) : SIDECAR.managedPortEnd;
    const candidates = [];
    const push = (value) => {
      const normalized = normalizeBaseUrl(value);
      if (normalized && candidates.indexOf(normalized) < 0) {
        candidates.push(normalized);
      }
    };
    const stored = normalizeBaseUrl(opts.storedBaseUrl);
    const storedIsManaged = Boolean(stored && isVsCodeManagedBaseUrl(stored));
    if (storedIsManaged) {
      push(stored);
    }
    push(defaultBaseUrl);
    const low = Math.min(start, end);
    const high = Math.max(start, end);
    for (let port = low; port <= high; port += 1) {
      push(`http://${host}:${port}`);
    }
    if (stored && !storedIsManaged) {
      push(stored);
    }
    push(opts.fallbackBaseUrl);
    return candidates;
  }

  // ------------------------------------------------------------------- ids --

  let clientIdCounter = 0;

  function createClientId(prefix, now, random) {
    clientIdCounter = (clientIdCounter + 1) % 46656;
    const time = Number.isFinite(now) ? now : Date.now();
    const sample = typeof random === 'function' ? random() : Math.random();
    const bounded = Math.max(0, Math.min(0.999999, Number(sample) || 0));
    const entropy = Math.floor(bounded * 36 ** 4).toString(36).padStart(4, '0');
    return `${prefix}-${time.toString(36)}-${clientIdCounter.toString(36).padStart(3, '0')}-${entropy}`;
  }

  function createClientCaptureId(now, random) {
    return createClientId('bc', now, random);
  }

  function createCoachDraftId(now, random) {
    return createClientId('bd', now, random);
  }

  function normalizePairCode(value) {
    const digits = String(value || '').replace(/[^0-9]/g, '');
    return digits.length === 6 ? digits : '';
  }

  function isValidPairCode(value) {
    return normalizePairCode(value).length === 6;
  }

  function isValidBootstrapToken(value) {
    return /^trbp-[0-9a-f]{24,64}$/.test(String(value || '').trim());
  }

  function normalizePairSecret(value) {
    const trimmed = String(value || '').trim();
    const lowered = trimmed.toLowerCase();
    if (isValidBootstrapToken(lowered)) {
      return lowered;
    }
    return normalizePairCode(trimmed);
  }

  function parseBootstrapPairSeed(raw, nowMs) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    const code = normalizePairSecret(raw.code);
    if (!code) {
      return null;
    }
    const baseUrl = normalizeBaseUrl(raw.baseUrl || raw.base_url || '');
    const expiresAt = Number(raw.expiresAt !== undefined ? raw.expiresAt : raw.expires_at);
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    if (Number.isFinite(expiresAt) && expiresAt > 0 && expiresAt <= now) {
      return null;
    }
    return {
      code,
      baseUrl,
      workspaceId: String(raw.workspaceId || raw.workspace_id || '').trim(),
      workspaceName: String(raw.workspaceName || raw.workspace_name || '').trim(),
      expiresAt: Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : 0
    };
  }

  // ------------------------------------------------------------------ queue --

  function createQueueItem(input) {
    const source = input || {};
    const url = normalizeCaptureUrl(source.url);
    const kind = normalizeKind(source.kind);
    const download = isDownloadTarget({ download: source.download, kind });
    const item = {
      clientCaptureId: String(source.clientCaptureId || createClientCaptureId()),
      dedupKey: String(
        source.dedupKey ||
          buildDedupKey({
            ...source,
            url,
            kind,
            download,
            targetDir: source.targetDir
          })
      ),
      url,
      kind,
      workspaceId: String(source.workspaceId || '').trim(),
      workspaceName: String(source.workspaceName || '').trim(),
      captureMode: ['link', 'selection'].includes(source.captureMode) ? source.captureMode : 'snapshot',
      title: source.title ? String(source.title).trim() : '',
      selection: source.selection ? String(source.selection) : '',
      bindFocusId: String(source.bindFocusId || source.bind_focus_id || '').trim(),
      bindPlanId: String(source.bindPlanId || source.bind_plan_id || '').trim(),
      bindPlanRevision: typeof source.bindPlanRevision === 'number' ? source.bindPlanRevision : undefined,
      download,
      targetDir: download ? normalizeTargetDir(source.targetDir) : '',
      createdAt: String(source.createdAt || new Date().toISOString()),
      attempts: Number.isFinite(source.attempts) ? Math.trunc(source.attempts) : 0,
      lastError: '',
      lastAttemptAt: ''
    };
    return item;
  }

  function enqueueCapture(queue, item, limit) {
    const cap = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : LIMITS.queue;
    const list = Array.isArray(queue) ? queue.slice() : [];
    const next = Object.assign({}, item);
    if (!next.dedupKey) {
      next.dedupKey = buildDedupKey(next);
    }
    if (!next.clientCaptureId) {
      next.clientCaptureId = createClientCaptureId();
    }
    if (!next.createdAt) {
      next.createdAt = new Date().toISOString();
    }
    if (!Number.isFinite(next.attempts)) {
      next.attempts = 0;
    }
    if (next.workspaceId === undefined) {
      next.workspaceId = '';
    }
    const alreadyQueued = list.some(
      (entry) =>
        entry.clientCaptureId === next.clientCaptureId ||
        (entry.dedupKey && entry.dedupKey === next.dedupKey)
    );
    if (alreadyQueued) {
      return { queue: list, added: false, dropped: [], rejectedFull: false };
    }
    // Accepted-but-undelivered work must never be silently evicted: a full
    // queue rejects the new capture and the caller reports it honestly.
    if (list.length >= cap) {
      return { queue: list, added: false, dropped: [], rejectedFull: true };
    }
    list.push(next);
    return { queue: list, added: true, dropped: [], rejectedFull: false };
  }

  function filterById(queue, idKey, id) {
    return (Array.isArray(queue) ? queue : []).filter((entry) => entry[idKey] !== id);
  }

  function markAttemptById(queue, idKey, id, error, at) {
    const stamp = String(at || new Date().toISOString());
    return (Array.isArray(queue) ? queue : []).map((entry) => {
      if (entry[idKey] !== id) {
        return entry;
      }
      return Object.assign({}, entry, {
        attempts: (Number.isFinite(entry.attempts) ? entry.attempts : 0) + 1,
        lastAttemptAt: stamp,
        lastError: error ? String(error) : ''
      });
    });
  }

  function takeNextItem(queue) {
    return Array.isArray(queue) && queue.length ? queue[0] : null;
  }

  function rotateById(queue, idKey, id) {
    const list = Array.isArray(queue) ? queue.slice() : [];
    const index = list.findIndex((entry) => entry[idKey] === id);
    if (index < 0 || index === list.length - 1) {
      return list;
    }
    const [item] = list.splice(index, 1);
    list.push(item);
    return list;
  }

  function dequeueCapture(queue, clientCaptureId) {
    return filterById(queue, 'clientCaptureId', clientCaptureId);
  }

  /** Pure alias used by the popup queue manager (same semantics as dequeue). */
  function removeQueueItem(queue, clientCaptureId) {
    return filterById(queue, 'clientCaptureId', clientCaptureId);
  }

  /** Pure queue manager "clear": no entries, same as a never-used queue. */
  function clearQueue() {
    return [];
  }

  function markQueueAttempt(queue, clientCaptureId, error, at) {
    return markAttemptById(queue, 'clientCaptureId', clientCaptureId, error, at);
  }

  function takeNextQueueItem(queue) {
    return takeNextItem(queue);
  }

  function summarizeQueue(queue) {
    const list = Array.isArray(queue) ? queue : [];
    return { count: list.length, next: list.length ? list[0] : null };
  }

  function rotateQueueItem(queue, clientCaptureId) {
    return rotateById(queue, 'clientCaptureId', clientCaptureId);
  }

  // -------------------------------------------------- coach-draft queue ----
  // Selections are just as valuable as page captures: losing one because the
  // sidecar was down is the same broken promise. Drafts get their own queue
  // with the workspace they were captured under.

  function createDraftQueueItem(input) {
    const source = input || {};
    const selection = String(source.selection || '').trim();
    const url = String(source.url || '').trim();
    if (!selection && !httpUrlOnly(url)) {
      return null;
    }
    const queuedKind = String(source.sourceKind || '').trim();
    return {
      clientDraftId: String(source.clientDraftId || createCoachDraftId()),
      selection,
      url,
      title: String(source.title || '').trim(),
      question: String(source.question || '').trim().slice(0, LIMITS.askQuestion),
      sourceKind: DRAFT_SOURCE_KINDS.has(queuedKind) ? queuedKind : '',
      workspaceId: String(source.workspaceId || '').trim(),
      createdAt: String(source.createdAt || new Date().toISOString()),
      attempts: Number.isFinite(source.attempts) ? Math.trunc(source.attempts) : 0,
      lastError: '',
      lastAttemptAt: ''
    };
  }

  function enqueueDraft(queue, item, limit) {
    const cap = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : LIMITS.queue;
    const list = Array.isArray(queue) ? queue.slice() : [];
    if (!item) {
      return { queue: list, added: false, rejectedFull: false };
    }
    if (list.some((entry) => entry.clientDraftId === item.clientDraftId)) {
      return { queue: list, added: false, rejectedFull: false };
    }
    if (list.length >= cap) {
      return { queue: list, added: false, rejectedFull: true };
    }
    list.push(item);
    return { queue: list, added: true, rejectedFull: false };
  }

  function dequeueDraft(queue, clientDraftId) {
    return filterById(queue, 'clientDraftId', clientDraftId);
  }

  function markDraftAttempt(queue, clientDraftId, error, at) {
    return markAttemptById(queue, 'clientDraftId', clientDraftId, error, at);
  }

  function takeNextDraft(queue) {
    return takeNextItem(queue);
  }

  function rotateDraft(queue, clientDraftId) {
    return rotateById(queue, 'clientDraftId', clientDraftId);
  }

  /**
   * Client-side duplicate hint. The sidecar stays authoritative (client_capture_id
   * idempotency + server dedup), this only avoids double capture/queueing.
   * Failed history entries never count as duplicates.
   */
  function findLocalDuplicate(sources, dedupKey) {
    const key = String(dedupKey || '');
    if (!key) {
      return null;
    }
    const queue = sources && Array.isArray(sources.queue) ? sources.queue : [];
    const queued = queue.find((entry) => entry && entry.dedupKey === key);
    if (queued) {
      return { where: 'queue', entry: queued };
    }
    const history = sources && Array.isArray(sources.history) ? sources.history : [];
    const recorded = history.find(
      (entry) =>
        entry &&
        entry.dedupKey === key &&
        (entry.status === 'ok' || entry.status === 'duplicated')
    );
    if (recorded) {
      return { where: 'history', entry: recorded };
    }
    return null;
  }

  // --------------------------------------------------------------- payloads --

  function buildCapturePayload(input) {
    const source = input || {};
    const url = normalizeCaptureUrl(source.url);
    const kind = normalizeKind(source.kind);
    const payload = {
      url,
      kind,
      client_capture_id: String(source.clientCaptureId || '')
    };
    // Workspace identity: lets the sidecar reject any capture that arrives at
    // a different workspace than the one that accepted it (T-0008).
    const workspaceId = String(source.workspaceId || '').trim();
    if (workspaceId) {
      payload.workspace_id = workspaceId;
    }
    if (source.captureMode === 'link' || source.captureMode === 'selection') {
      payload.capture_mode = source.captureMode;
    }
    const title = String(source.title || '').trim();
    if (title) {
      payload.title = title;
    }
    const selection = String(source.selection || '');
    if (selection) {
      payload.selection = selection;
    }
    // The learning binding travels with the capture: a capture that belongs to
    // a focus or a plan step has to land in the same place when it is queued
    // and delivered later.
    const focusId = String(source.bindFocusId || source.bind_focus_id || '').trim();
    if (focusId) {
      payload.bind_focus_id = focusId;
    }
    const planId = String(source.bindPlanId || source.bind_plan_id || '').trim();
    if (planId) {
      payload.bind_plan_id = planId;
    }
    if (typeof source.bindPlanRevision === 'number' && Number.isInteger(source.bindPlanRevision)) {
      payload.bind_plan_revision = source.bindPlanRevision;
    }
    // Download-to-project-folder variant (task 二): the sidecar both indexes
    // the source and saves it under the workspace-relative target folder.
    if (isDownloadTarget({ download: source.download, kind })) {
      payload.download = true;
      payload.target_dir = normalizeTargetDir(source.targetDir);
    }
    return payload;
  }

  function buildCoachDraftPayload(input) {
    const source = input || {};
    const selection = String(source.selection || '').trim();
    const url = String(source.url || '').trim();
    if (!selection && !httpUrlOnly(url)) {
      return null;
    }
    // Ask Trainer (P4): the learner's typed question rides with the staged
    // page context and becomes the draft's ask line on the host side. The
    // source kind (web / pdf / github_repo) tells Trainer what it is looking at.
    const question = String(source.question || '').trim().slice(0, LIMITS.askQuestion);
    const kind = String(source.sourceKind || '').trim();
    return {
      selection,
      url,
      title: String(source.title || '').trim(),
      client_id: String(source.clientId || createCoachDraftId()),
      ...(question ? { question } : {}),
      ...(DRAFT_SOURCE_KINDS.has(kind) ? { source_kind: kind } : {})
    };
  }

  function normalizeCaptureResponse(body) {
    const record = body && typeof body === 'object' ? body : {};
    const resourceId = record.resource_id ? String(record.resource_id) : '';
    const deepLink = String(record.deep_link || '').trim() || buildDeepLink(resourceId);
    const savedPath = String(record.saved_path || record.savedPath || '').trim();
    return { resourceId, deduped: record.deduped === true, deepLink, savedPath };
  }

  /**
   * Accepts both the raw /browser/status body (snake_case) and an already
   * normalized payload, so caching can never strip the values back to empty.
   */
  function normalizeStatusPayload(body) {
    const source = body && typeof body === 'object' ? body : {};
    const rawCount = source.library_count !== undefined ? source.library_count : source.libraryCount;
    const count = Number(rawCount);
    const workspaceId = String(source.workspace_id || source.workspaceId || '').trim();
    const sidecarVersion = String(source.sidecar_version || source.sidecarVersion || '').trim();
    const stagedExtensionVersion = String(
      source.staged_extension_version || source.stagedExtensionVersion || ''
    ).trim();
    const stagedExtensionHash = String(
      source.staged_extension_hash || source.stagedExtensionHash || ''
    ).trim();
    const runtimeMode = normalizeRuntimeMode(source.runtime_mode || source.runtimeMode, { workspaceId });
    return {
      workspaceId,
      workspaceName: String(source.workspace_name || source.workspaceName || '').trim(),
      downloadTarget: String(source.download_target || source.downloadTarget || '').trim(),
      libraryCount: Number.isFinite(count) ? count : 0,
      ...(sidecarVersion ? { sidecarVersion } : {}),
      ...(stagedExtensionVersion ? { stagedExtensionVersion } : {}),
      ...(stagedExtensionHash ? { stagedExtensionHash } : {}),
      ...(runtimeMode ? { runtimeMode } : {})
    };
  }

  function captureLabel(target) {
    const source = target || {};
    const title = String(source.title || '').trim();
    if (title) {
      return title;
    }
    return String(source.url || '').trim();
  }

  function kindCopyKey(kind) {
    if (kind === 'pdf') {
      return 'kindPdf';
    }
    if (kind === 'github_repo') {
      return 'kindGithub';
    }
    if (kind === 'gitee_repo') {
      return 'kindGitee';
    }
    if (kind === 'gitlab_repo') {
      return 'kindGitlab';
    }
    if (kind === 'web') {
      return 'kindWeb';
    }
    return 'kindUnknown';
  }

  function statusCopyKey(status) {
    if (status === 'ok') {
      return 'statusOk';
    }
    if (status === 'duplicated') {
      return 'statusDuplicated';
    }
    if (status === 'queued') {
      return 'statusQueued';
    }
    return 'statusFailed';
  }

  // ----------------------------------------------------------------- errors --

  function describeHttpError(status, body, copy) {
    const dict = copy || COPY.en;
    const detail = body && typeof body === 'object' ? body.detail : null;
    const code = detail && typeof detail === 'object' ? String(detail.code || '') : '';
    const message =
      detail && typeof detail === 'object'
        ? String(detail.message || '')
        : typeof detail === 'string'
          ? detail
          : '';

    if (status === 401 || status === 403) {
      return dict.errUnauthorized;
    }
    if (status === 409 && code === 'network_disabled') {
      return dict.errNetworkDisabled;
    }
    if (status === 409 && code === 'browse_only_persistence_blocked') {
      return dict.errBrowseOnly;
    }
    if (status === 404 && code === 'readme_not_found') {
      return message || dict.errReadmeNotFound;
    }
    if (message) {
      return formatCopy(dict.errServerMessage, { status, message });
    }
    return formatCopy(dict.errServerStatus, { status });
  }

  function describeTransportError(error, copy) {
    const dict = copy || COPY.en;
    const name = error && error.name ? String(error.name) : '';
    return name === 'AbortError' ? dict.errTimeout : dict.errUnreachable;
  }

  function formatTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return '';
    }
    const pad = (part) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  // =========================================================================
  // 2. Chrome wrappers (storage / fetch / locale) — thin by design
  // =========================================================================

  const REQUEST_TIMEOUT_MS = 120000;
  const PAIR_TIMEOUT_MS = 15000;
  const STATUS_TIMEOUT_MS = 8000;

  function extensionVersion() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
        const manifest = chrome.runtime.getManifest();
        return String((manifest && manifest.version) || '').trim();
      }
    } catch (_error) {
      /* unavailable outside extension context */
    }
    return '';
  }

  function browserLocale() {
    try {
      if (typeof chrome !== 'undefined' && chrome.i18n && typeof chrome.i18n.getUILanguage === 'function') {
        const value = chrome.i18n.getUILanguage();
        if (value) {
          return value;
        }
      }
    } catch (_error) {
      /* fall through to navigator */
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.language) {
        return navigator.language;
      }
    } catch (_error) {
      /* fall through to English */
    }
    return 'en';
  }

  function activeCopy() {
    return copyFor(browserLocale());
  }

  async function requestJson(options) {
    const controller = new AbortController();
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : REQUEST_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (options.credential) {
        headers.Authorization = `Bearer ${options.credential}`;
      }
      const response = await fetch(`${options.baseUrl}${options.path}`, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        cache: 'no-store',
        signal: controller.signal
      });
      let text = '';
      try {
        text = await response.text();
      } catch (_error) {
        text = '';
      }
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch (_error) {
        body = null;
      }
      return { ok: response.ok, status: response.status, body, transportError: '' };
    } catch (error) {
      const aborted = error && error.name === 'AbortError';
      return { ok: false, status: 0, body: null, transportError: aborted ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  function isRetryableStatus(status, transportError) {
    if (transportError) {
      return true;
    }
    return status === 408 || status === 429 || status >= 500;
  }

  async function probeBaseUrl(baseUrl, timeoutMs) {
    const result = await requestJson({
      baseUrl,
      path: API.health,
      method: 'GET',
      timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : SIDECAR.probeTimeoutMs
    });
    if (result.status === 0) {
      return { baseUrl, reachable: false, needsAuth: false };
    }
    return {
      baseUrl,
      reachable: true,
      needsAuth: result.status === 401 || result.status === 403,
      status: result.status
    };
  }

  /**
   * Probe the stored URL and the default port first, then the managed range in
   * parallel. Any HTTP answer (even 401) means "Trainer is here".
   */
  async function discoverSidecar(options) {
    const candidates = buildProbeCandidates(options || {});
    if (!candidates.length) {
      return { found: false, baseUrl: '', baseUrls: [], needsAuth: false, candidates };
    }
    const fast = candidates.slice(0, 2);
    const slow = candidates.slice(2);
    const hits = [];
    const settle = async (list) => {
      const results = await Promise.all(list.map((candidate) => probeBaseUrl(candidate)));
      for (const entry of results) {
        if (entry.reachable) hits.push(entry);
      }
      return hits[0] || null;
    };
    await settle(fast);
    // Probe the managed range even when the default port answers: with two
    // VS Code windows the default 8765 sidecar may belong to a different
    // window than the one that minted this pairing code.
    if (slow.length) {
      await settle(slow);
    }
    return {
      found: hits.length > 0,
      baseUrl: hits[0] ? hits[0].baseUrl : '',
      // Multiple VS Code windows run independent sidecars. Pairing must try
      // every reachable instance: the first one is not necessarily the window
      // that minted the code.
      baseUrls: hits.map((entry) => entry.baseUrl),
      needsAuth: hits[0] ? hits[0].needsAuth : false,
      candidates,
    };
  }

  async function pairSidecar(baseUrl, code) {
    const dict = activeCopy();
    const normalized = normalizePairSecret(code);
    if (!normalized) {
      return { ok: false, reason: 'invalid_code', message: dict.pairInvalidCode };
    }
    const base = normalizeBaseUrl(baseUrl);
    if (!base) {
      return { ok: false, reason: 'invalid_base_url', message: dict.pairTransport };
    }
    const result = await requestJson({
      baseUrl: base,
      path: API.pair,
      method: 'POST',
      body: { code: normalized },
      timeoutMs: PAIR_TIMEOUT_MS
    });
    if (!result.ok) {
      if (result.status === 401 || result.status === 403 || result.status === 404 || result.status === 422) {
        return { ok: false, reason: 'rejected', status: result.status, message: dict.pairCodeRejected };
      }
      const message = result.transportError
        ? dict.pairTransport
        : describeHttpError(result.status, result.body, dict);
      return { ok: false, reason: result.transportError ? 'transport' : 'http', status: result.status, message };
    }
    const credential = String((result.body && result.body.credential) || '').trim();
    if (!credential) {
      return { ok: false, reason: 'empty_credential', message: dict.pairCodeRejected };
    }
    const workspaceId = String((result.body && result.body.workspace_id) || '').trim();
    const sidecarVersion = String((result.body && (result.body.sidecar_version || result.body.sidecarVersion)) || '').trim();
    const stagedExtensionVersion = String(
      (result.body && (result.body.staged_extension_version || result.body.stagedExtensionVersion)) || ''
    ).trim();
    const stagedExtensionHash = String(
      (result.body && (result.body.staged_extension_hash || result.body.stagedExtensionHash)) || ''
    ).trim();
    const runtimeMode = normalizeRuntimeMode(
      result.body && (result.body.runtime_mode || result.body.runtimeMode),
      { baseUrl: base, workspaceId }
    );
    return {
      ok: true,
      credential,
      baseUrl: base,
      workspaceId,
      workspaceName: String((result.body && result.body.workspace_name) || '').trim(),
      ...(sidecarVersion ? { sidecarVersion } : {}),
      ...(stagedExtensionVersion ? { stagedExtensionVersion } : {}),
      ...(stagedExtensionHash ? { stagedExtensionHash } : {}),
      ...(runtimeMode ? { runtimeMode } : {})
    };
  }

  async function fetchAutoPairCandidate(baseUrl) {
    const base = normalizeBaseUrl(baseUrl);
    if (!base) {
      return null;
    }
    const result = await requestJson({
      baseUrl: base,
      path: API.autoPairCandidates,
      method: 'POST',
      body: {},
      timeoutMs: SIDECAR.probeTimeoutMs
    });
    if (!result.ok || !result.body || typeof result.body !== 'object') {
      return null;
    }
    const body = result.body;
    const workspaceId = String(body.workspace_id || '').trim();
    if (!workspaceId) {
      return null;
    }
    const focusAt = Date.parse(String(body.last_host_focus_at || ''));
    const sidecarVersion = String(body.sidecar_version || body.sidecarVersion || '').trim();
    const runtimeMode = normalizeRuntimeMode(body.runtime_mode || body.runtimeMode, {
      baseUrl: base,
      workspaceId
    });
    return {
      baseUrl: base,
      workspaceId,
      workspaceName: String(body.workspace_name || '').trim(),
      hasSession: body.has_session === true,
      lastHostFocusAt: String(body.last_host_focus_at || ''),
      focusAt: Number.isFinite(focusAt) ? focusAt : 0,
      ...(sidecarVersion ? { sidecarVersion } : {}),
      ...(runtimeMode ? { runtimeMode } : {})
    };
  }

  function rankAutoPairCandidates(candidates, options) {
    const opts = options || {};
    const expected = String(
      opts.expectedVersion !== undefined ? opts.expectedVersion : extensionVersion()
    ).trim();
    return (Array.isArray(candidates) ? candidates : [])
      .map((candidate, index) => ({ candidate, index }))
      .sort((left, right) => {
        // Live VS Code-hosted sidecars always take priority over standalone daemons.
        const runtimeDelta =
          Number(!isStandaloneCandidate(right.candidate)) -
          Number(!isStandaloneCandidate(left.candidate));
        if (runtimeDelta !== 0) {
          return runtimeDelta;
        }
        // Within the same runtime mode, prefer a sidecar whose version matches the extension.
        if (expected) {
          const versionDelta =
            Number(compareSidecarVersion(right.candidate.sidecarVersion, expected).compatible) -
            Number(compareSidecarVersion(left.candidate.sidecarVersion, expected).compatible);
          if (versionDelta !== 0) {
            return versionDelta;
          }
        }
        const sessionDelta =
          Number(right.candidate.hasSession === true) -
          Number(left.candidate.hasSession === true);
        if (sessionDelta !== 0) {
          return sessionDelta;
        }
        const focusDelta = (right.candidate.focusAt || 0) - (left.candidate.focusAt || 0);
        if (focusDelta !== 0) {
          return focusDelta;
        }
        return left.index - right.index;
      })
      .map((entry) => entry.candidate);
  }

  /**
   * Zero-code pairing. The sidecar answers 403 `extension_not_paired` for an
   * extension it has not seen: that is not an error to swallow — the caller
   * offers the pairing-code form so the learner can authorise this extension
   * once, after which this call succeeds on its own.
   */
  async function autoPairSidecar(baseUrl) {
    const dict = activeCopy();
    const base = normalizeBaseUrl(baseUrl);
    if (!base) {
      return { ok: false, reason: 'invalid_base_url', message: dict.pairTransport };
    }
    const result = await requestJson({
      baseUrl: base,
      path: API.autoPair,
      method: 'POST',
      body: {},
      timeoutMs: PAIR_TIMEOUT_MS
    });
    if (!result.ok) {
      const detail = result.body && typeof result.body === 'object' ? result.body.detail : null;
      const code = detail && typeof detail === 'object' ? String(detail.code || '') : '';
      const message = result.transportError
        ? dict.pairTransport
        : describeHttpError(result.status, result.body, dict);
      return {
        ok: false,
        reason: result.transportError ? 'transport' : 'http',
        status: result.status,
        code,
        // Trainer is running and refused this extension until it is paired.
        needsPairing: result.status === 403 && code === 'extension_not_paired',
        message
      };
    }
    const credential = String((result.body && result.body.credential) || '').trim();
    if (!credential) {
      return { ok: false, reason: 'empty_credential', message: dict.pairCodeRejected };
    }
    const workspaceId = String((result.body && result.body.workspace_id) || '').trim();
    const sidecarVersion = String((result.body && (result.body.sidecar_version || result.body.sidecarVersion)) || '').trim();
    const stagedExtensionVersion = String(
      (result.body && (result.body.staged_extension_version || result.body.stagedExtensionVersion)) || ''
    ).trim();
    const stagedExtensionHash = String(
      (result.body && (result.body.staged_extension_hash || result.body.stagedExtensionHash)) || ''
    ).trim();
    const runtimeMode = normalizeRuntimeMode(
      result.body && (result.body.runtime_mode || result.body.runtimeMode),
      { baseUrl: base, workspaceId }
    );
    return {
      ok: true,
      credential,
      baseUrl: base,
      workspaceId,
      workspaceName: String((result.body && result.body.workspace_name) || '').trim(),
      ...(sidecarVersion ? { sidecarVersion } : {}),
      ...(stagedExtensionVersion ? { stagedExtensionVersion } : {}),
      ...(stagedExtensionHash ? { stagedExtensionHash } : {}),
      ...(runtimeMode ? { runtimeMode } : {})
    };
  }

  async function revokePairing(baseUrl, credential) {
    const dict = activeCopy();
    const base = normalizeBaseUrl(baseUrl);
    if (!base || !credential) {
      return { ok: false, message: dict.pairRevokeLocalOnly };
    }
    const result = await requestJson({
      baseUrl: base,
      path: API.pair,
      method: 'DELETE',
      credential,
      timeoutMs: STATUS_TIMEOUT_MS
    });
    if (result.ok || result.status === 401 || result.status === 403 || result.status === 404) {
      // 401/403/404 mean the sidecar cannot know that credential either.
      return { ok: result.ok, message: dict.pairRevokeDone };
    }
    return { ok: false, message: dict.pairRevokeLocalOnly };
  }

  async function fetchStatus(baseUrl, credential) {
    const dict = activeCopy();
    const result = await requestJson({
      baseUrl,
      path: API.status,
      method: 'GET',
      credential,
      timeoutMs: STATUS_TIMEOUT_MS
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.status,
        unauthorized: result.status === 401 || result.status === 403,
        retryable: isRetryableStatus(result.status, result.transportError),
        transportError: result.transportError,
        message: result.transportError
          ? describeTransportError({ name: result.transportError === 'timeout' ? 'AbortError' : '' }, dict)
          : describeHttpError(result.status, result.body, dict)
      };
    }
    return { ok: true, status: normalizeStatusPayload(result.body) };
  }

  async function sendCapture(baseUrl, credential, payload) {
    const dict = activeCopy();
    const result = await requestJson({
      baseUrl,
      path: API.capture,
      method: 'POST',
      credential,
      body: payload,
      timeoutMs: REQUEST_TIMEOUT_MS
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.status,
        unauthorized: result.status === 401 || result.status === 403,
        retryable: isRetryableStatus(result.status, result.transportError),
        transportError: result.transportError,
        message: result.transportError
          ? describeTransportError({ name: result.transportError === 'timeout' ? 'AbortError' : '' }, dict)
          : describeHttpError(result.status, result.body, dict)
      };
    }
    const normalized = normalizeCaptureResponse(result.body);
    return {
      ok: true,
      status: result.status,
      resourceId: normalized.resourceId,
      deduped: normalized.deduped,
      deepLink: normalized.deepLink,
      savedPath: normalized.savedPath
    };
  }

  async function sendCoachDraft(baseUrl, credential, payload) {
    const dict = activeCopy();
    const result = await requestJson({
      baseUrl,
      path: API.coachDraft,
      method: 'POST',
      credential,
      body: payload,
      timeoutMs: STATUS_TIMEOUT_MS
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.status,
        unauthorized: result.status === 401 || result.status === 403,
        message: result.transportError
          ? describeTransportError({ name: result.transportError === 'timeout' ? 'AbortError' : '' }, dict)
          : describeHttpError(result.status, result.body, dict)
      };
    }
    return { ok: true, status: result.status, accepted: !(result.body && result.body.ok === false) };
  }

  async function pollRelayNext(baseUrl, credential, waitSeconds) {
    const base = normalizeBaseUrl(baseUrl);
    const token = String(credential || '').trim();
    if (!base || !token) {
      return { ok: false, status: 0, unauthorized: true, transportError: '', task: null };
    }
    const rawWait = Number(waitSeconds);
    const clampedWait = Number.isFinite(rawWait) ? Math.max(0, Math.min(rawWait, 25)) : 10;
    const result = await requestJson({
      baseUrl: base,
      path: `${API.relayNext}?wait_seconds=${clampedWait}`,
      method: 'GET',
      credential: token,
      timeoutMs: (clampedWait + 6) * 1000
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.status,
        unauthorized: result.status === 401 || result.status === 403,
        transportError: result.transportError,
        task: null
      };
    }
    const task = result.body && typeof result.body === 'object' ? result.body.task || null : null;
    return { ok: true, status: result.status, unauthorized: false, transportError: '', task };
  }

  async function postRelayResult(baseUrl, credential, taskId, payload) {
    const base = normalizeBaseUrl(baseUrl);
    const token = String(credential || '').trim();
    const id = String(taskId || '').trim();
    if (!base || !token || !id) {
      return { ok: false, status: 0 };
    }
    const result = await requestJson({
      baseUrl: base,
      path: `${API.relayResultPrefix}${encodeURIComponent(id)}/result`,
      method: 'POST',
      credential: token,
      body: payload && typeof payload === 'object' ? payload : { ok: false, error: 'empty_result' },
      timeoutMs: STATUS_TIMEOUT_MS
    });
    return {
      ok: result.ok,
      status: result.status,
      unauthorized: result.status === 401 || result.status === 403
    };
  }

  async function importSiteCookies(baseUrl, credential, payload) {
    const base = normalizeBaseUrl(baseUrl);
    const token = String(credential || '').trim();
    if (!base || !token) {
      return { ok: false, status: 0, unauthorized: false, transportError: 'missing_auth', body: null };
    }
    const result = await requestJson({
      baseUrl: base,
      path: API.cookiesImport,
      method: 'POST',
      credential: token,
      body: payload && typeof payload === 'object' ? payload : { cookies: [] },
      timeoutMs: STATUS_TIMEOUT_MS
    });
    return {
      ok: result.ok,
      status: result.status,
      unauthorized: result.status === 401 || result.status === 403,
      transportError: result.transportError,
      body: result.body || null
    };
  }

  async function fetchCookieStatus(baseUrl, credential) {
    const base = normalizeBaseUrl(baseUrl);
    const token = String(credential || '').trim();
    if (!base || !token) {
      return { ok: false, status: 0, unauthorized: false, body: null };
    }
    const result = await requestJson({
      baseUrl: base,
      path: API.cookiesStatus,
      method: 'GET',
      credential: token,
      timeoutMs: STATUS_TIMEOUT_MS
    });
    return {
      ok: result.ok,
      status: result.status,
      unauthorized: result.status === 401 || result.status === 403,
      body: result.body || null
    };
  }

  async function clearSiteCookies(baseUrl, credential, domain) {
    const base = normalizeBaseUrl(baseUrl);
    const token = String(credential || '').trim();
    if (!base || !token) {
      return { ok: false, status: 0, unauthorized: false, body: null };
    }
    const trimmedDomain = String(domain || '').trim();
    const path = trimmedDomain
      ? `${API.cookiesClear}?domain=${encodeURIComponent(trimmedDomain)}`
      : API.cookiesClear;
    const result = await requestJson({
      baseUrl: base,
      path,
      method: 'DELETE',
      credential: token,
      timeoutMs: STATUS_TIMEOUT_MS
    });
    return {
      ok: result.ok,
      status: result.status,
      unauthorized: result.status === 401 || result.status === 403,
      body: result.body || null
    };
  }

  // The independent service publishes this descriptor in the user's unpacked
  // installation. Its address survives expiry of the single-use pairing code.
  let homeLookup;
  let homeLookupAt = 0;
  function readBrowserHome() {
    if (homeLookup && Date.now() - homeLookupAt < 3000) return homeLookup;
    homeLookupAt = Date.now();
    homeLookup = (async () => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime?.getURL) return null;
        const response = await fetch(chrome.runtime.getURL('browser-home.json'), { cache: 'no-store' });
        if (!response.ok) return null;
        const raw = await response.json();
        const url = new URL(raw.baseUrl);
        if (!['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.protocol !== 'http:' ||
            raw.workspaceId !== 'trainer-browser-personal' || url.origin !== raw.baseUrl) return null;
        return { baseUrl: url.origin, workspaceId: raw.workspaceId, workspaceName: raw.workspaceName || 'Trainer',
          seed: parseBootstrapPairSeed(raw, Date.now()) };
      } catch {
        return null;
      }
    })();
    return homeLookup;
  }

  async function loadAuth() {
    const stored = await chrome.storage.local.get({
      [STORAGE_KEYS.baseUrl]: '',
      [STORAGE_KEYS.credential]: '',
      [STORAGE_KEYS.workspaceId]: '',
      [STORAGE_KEYS.workspaceFocusAt]: 0
    });
    return {
      baseUrl: normalizeBaseUrl(stored[STORAGE_KEYS.baseUrl]),
      credential: String(stored[STORAGE_KEYS.credential] || '').trim(),
      workspaceId: String(stored[STORAGE_KEYS.workspaceId] || '').trim(),
      workspaceFocusAt: Number(stored[STORAGE_KEYS.workspaceFocusAt]) || 0
    };
  }

  async function saveAuth(baseUrl, credential, workspaceId, workspaceFocusAt) {
    const normalized = normalizeBaseUrl(baseUrl);
    const token = String(credential || '').trim();
    if (!normalized || !token) {
      return loadAuth();
    }
    // Pin the paired workspace so in-flight/queued captures carry the identity
    // they were accepted under (issue T-0008). Re-pairing replaces it.
    const updates = {
      [STORAGE_KEYS.baseUrl]: normalized,
      [STORAGE_KEYS.credential]: token
    };
    if (workspaceId !== undefined) {
      updates[STORAGE_KEYS.workspaceId] = String(workspaceId || '').trim();
    }
    if (workspaceFocusAt !== undefined) {
      updates[STORAGE_KEYS.workspaceFocusAt] = Number(workspaceFocusAt) || 0;
    }
    await chrome.storage.local.set(updates);
    return loadAuth();
  }

  async function clearAuth() {
    await chrome.storage.local.remove([
      STORAGE_KEYS.baseUrl,
      STORAGE_KEYS.credential,
      STORAGE_KEYS.workspaceFocusAt,
      STORAGE_KEYS.connection,
      STORAGE_KEYS.statusCache,
      STORAGE_KEYS.notice
    ]);
  }

  /**
   * Drop a stale credential but remember which sidecar issued it. The next
   * auto-pair probes that sidecar first, so a machine running several Trainer
   * windows reconnects to the same workspace instead of whichever sidecar
   * happens to answer first.
   */
  async function clearStaleCredential() {
    await chrome.storage.local.remove([
      STORAGE_KEYS.credential,
      STORAGE_KEYS.connection,
      STORAGE_KEYS.statusCache,
      STORAGE_KEYS.notice
    ]);
  }

  async function loadHistory() {
    const stored = await chrome.storage.local.get({ [STORAGE_KEYS.history]: [] });
    const entries = stored[STORAGE_KEYS.history];
    return Array.isArray(entries) ? entries : [];
  }

  async function recordHistory(entry, limit) {
    const history = await loadHistory();
    const cap = Number.isFinite(limit) ? Math.max(1, Math.trunc(limit)) : LIMITS.historyStore;
    const next = [entry, ...history].slice(0, cap);
    await chrome.storage.local.set({ [STORAGE_KEYS.history]: next });
    return next;
  }

  async function loadStoredArray(key) {
    const stored = await chrome.storage.local.get({ [key]: [] });
    return Array.isArray(stored[key]) ? stored[key] : [];
  }

  async function saveStoredArray(key, items) {
    await chrome.storage.local.set({ [key]: Array.isArray(items) ? items : [] });
  }

  async function loadStoredString(key, trim = false) {
    const stored = await chrome.storage.local.get({ [key]: '' });
    const raw = String(stored[key] || '');
    return trim ? raw.trim() : raw;
  }

  async function saveStoredString(key, value, trim = false) {
    const raw = String(value || '');
    const normalized = trim ? raw.trim() : raw;
    await chrome.storage.local.set({ [key]: normalized });
    return normalized;
  }

  function loadQueue() {
    return loadStoredArray(STORAGE_KEYS.queue);
  }

  function saveQueue(queue) {
    return saveStoredArray(STORAGE_KEYS.queue, queue);
  }

  function loadDraftQueue() {
    return loadStoredArray(STORAGE_KEYS.draftQueue);
  }

  function saveDraftQueue(queue) {
    return saveStoredArray(STORAGE_KEYS.draftQueue, queue);
  }

  function loadWorkspaceName() {
    return loadStoredString(STORAGE_KEYS.workspaceName, true);
  }

  function saveWorkspaceName(name) {
    return saveStoredString(STORAGE_KEYS.workspaceName, name, true);
  }

  /** Download folder: stored normalized, empty input falls back to the default. */
  async function loadTargetDir() {
    return normalizeTargetDir(await loadStoredString(STORAGE_KEYS.targetDir));
  }

  /**
   * Last observed sidecar reachability: 'ok' (Trainer answered), 'offline'
   * (paired but unreachable) or 'unknown' (never checked / unpaired). The popup
   * needs it to tell "Trainer is not running" apart from "not paired yet".
   */
  async function loadConnection() {
    const value = await loadStoredString(STORAGE_KEYS.connection);
    return value === 'ok' || value === 'offline' ? value : 'unknown';
  }

  async function saveConnection(state) {
    return saveStoredString(STORAGE_KEYS.connection, state === 'ok' || state === 'offline' ? state : 'unknown');
  }

  async function loadStatusCache() {
    const stored = await chrome.storage.local.get({ [STORAGE_KEYS.statusCache]: null });
    return normalizeStatusPayload(stored[STORAGE_KEYS.statusCache]);
  }

  async function saveStatusCache(status) {
    await chrome.storage.local.set({ [STORAGE_KEYS.statusCache]: normalizeStatusPayload(status) });
  }

  function loadNotice() {
    return loadStoredString(STORAGE_KEYS.notice);
  }

  function saveNotice(message) {
    return saveStoredString(STORAGE_KEYS.notice, message);
  }

  function clearNotice() {
    return saveStoredString(STORAGE_KEYS.notice, '');
  }

  async function readBootstrapPairSeed() {
    try {
      if (
        typeof chrome === 'undefined' ||
        !chrome.runtime ||
        typeof chrome.runtime.getURL !== 'function'
      ) {
        return null;
      }
      const response = await fetch(chrome.runtime.getURL(BOOTSTRAP_PAIR_FILE), {
        cache: 'no-store'
      });
      if (!response.ok) {
        return null;
      }
      const parsed = parseBootstrapPairSeed(await response.json(), Date.now());
      if (!parsed) {
        return null;
      }
      const stored = await chrome.storage.local.get({
        [STORAGE_KEYS.consumedBootstrapCode]: ''
      });
      if (String(stored[STORAGE_KEYS.consumedBootstrapCode] || '').trim() === parsed.code) {
        return null;
      }
      return parsed;
    } catch (_error) {
      return null;
    }
  }

  async function markBootstrapSeedConsumed(code) {
    const normalized = normalizePairSecret(code);
    if (!normalized) {
      return;
    }
    await chrome.storage.local.set({
      [STORAGE_KEYS.consumedBootstrapCode]: normalized
    });
  }

  let ownBundleMarkerCache = null;

  async function readOwnBundleMarker() {
    if (ownBundleMarkerCache) {
      return ownBundleMarkerCache;
    }
    const fallback = { version: extensionVersion(), contentHash: '' };
    try {
      if (
        typeof chrome === 'undefined' ||
        !chrome.runtime ||
        typeof chrome.runtime.getURL !== 'function' ||
        typeof fetch !== 'function'
      ) {
        return fallback;
      }
      const response = await fetch(chrome.runtime.getURL(BUNDLE_VERSION_FILE), {
        cache: 'no-store'
      });
      if (!response || !response.ok) {
        return fallback;
      }
      const parsed = await response.json();
      if (!parsed || typeof parsed !== 'object') {
        return fallback;
      }
      ownBundleMarkerCache = {
        version: String(parsed.version || fallback.version || '').trim(),
        contentHash: String(parsed.contentHash || '').trim()
      };
      return ownBundleMarkerCache;
    } catch (_error) {
      return fallback;
    }
  }

  async function getExtensionInstallType() {
    try {
      if (
        typeof chrome === 'undefined' ||
        !chrome.management ||
        typeof chrome.management.getSelf !== 'function'
      ) {
        return '';
      }
      const info = await new Promise((resolve) => {
        try {
          let settled = false;
          const finish = (value) => {
            if (settled) {
              return;
            }
            settled = true;
            resolve(value || null);
          };
          const maybePromise = chrome.management.getSelf(finish);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(finish, () => finish(null));
          }
        } catch (_err) {
          resolve(null);
        }
      });
      return String((info && info.installType) || '').trim();
    } catch (_error) {
      return '';
    }
  }

  async function loadAutoReloadAttempt() {
    try {
      const stored = await chrome.storage.local.get({ [STORAGE_KEYS.autoReloadAttempt]: null });
      const value = stored[STORAGE_KEYS.autoReloadAttempt];
      return value && typeof value === 'object' ? value : null;
    } catch (_error) {
      return null;
    }
  }

  async function saveAutoReloadAttempt(attempt) {
    try {
      await chrome.storage.local.set({ [STORAGE_KEYS.autoReloadAttempt]: attempt || null });
      return true;
    } catch (_error) {
      return false;
    }
  }

  async function clearAutoReloadAttempt() {
    try {
      await chrome.storage.local.remove(STORAGE_KEYS.autoReloadAttempt);
    } catch (_error) {
      /* ignore */
    }
  }


  global.TrainerCapture = {
    // pure
    API,
    COPY,
    LIMITS,
    SIDECAR,
    STORAGE_KEYS,
    pendingQuestionKey,
    DEFAULT_TARGET_DIR,
    CAPTURE_KINDS,
    HOST_DEEP_LINK,
    resolveLocale,
    resolveLanguageTag,
    copyFor,
    formatCopy,
    isTrackingParam,
    httpUrlOnly,
    isPublicHttpUrl,
    normalizeCaptureUrl,
    buildDedupKey,
    normalizeKind,
    isRepoKind,
    githubRepoLabel,
    repoLabel,
    detectKind,
    buildDeepLink,
    normalizeBaseUrl,
    isVsCodeManagedBaseUrl,
    normalizeRuntimeMode,
    isStandaloneCandidate,
    compareSidecarVersion,
    formatVersionMismatchNotice,
    evaluateUnpackedAutoReload,
    buildProbeCandidates,
    createClientCaptureId,
    createCoachDraftId,
    normalizePairCode,
    isValidPairCode,
    isValidBootstrapToken,
    normalizePairSecret,
    parseBootstrapPairSeed,
    supportsDownload,
    isDownloadTarget,
    normalizeTargetDir,
    targetDirIsValid,
    historySavedPath,
    createQueueItem,
    enqueueCapture,
    dequeueCapture,
    removeQueueItem,
    clearQueue,
    markQueueAttempt,
    takeNextQueueItem,
    summarizeQueue,
    rotateQueueItem,
    createDraftQueueItem,
    enqueueDraft,
    dequeueDraft,
    markDraftAttempt,
    takeNextDraft,
    rotateDraft,
    findLocalDuplicate,
    buildCapturePayload,
    buildCoachDraftPayload,
    normalizeCaptureResponse,
    normalizeStatusPayload,
    captureLabel,
    kindCopyKey,
    statusCopyKey,
    describeHttpError,
    describeTransportError,
    formatTimestamp,
    isRetryableStatus,
    // chrome wrappers
    extensionVersion,
    browserLocale,
    activeCopy,
    discoverSidecar,
    pairSidecar,
    autoPairSidecar,
    fetchAutoPairCandidate,
    rankAutoPairCandidates,
    revokePairing,
    fetchStatus,
    sendCapture,
    sendCoachDraft,
    pollRelayNext,
    postRelayResult,
    importSiteCookies,
    fetchCookieStatus,
    clearSiteCookies,
    loadAuth,
    saveAuth,
    clearAuth,
    clearStaleCredential,
    loadHistory,
    recordHistory,
    loadQueue,
    saveQueue,
    loadDraftQueue,
    saveDraftQueue,
    loadWorkspaceName,
    saveWorkspaceName,
    loadTargetDir,
    loadConnection,
    saveConnection,
    loadStatusCache,
    saveStatusCache,
    loadNotice,
    saveNotice,
    clearNotice,
    readBootstrapPairSeed,
    readBrowserHome,
    markBootstrapSeedConsumed,
    readOwnBundleMarker,
    getExtensionInstallType,
    loadAutoReloadAttempt,
    saveAutoReloadAttempt,
    clearAutoReloadAttempt
  };
})(typeof self !== 'undefined' ? self : globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = globalThis.TrainerCapture;
}

