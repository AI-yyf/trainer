import { resolveOrientationLocale, type CoachOrientationState, type OrientationLocale } from "./coachOrientationGovernance";

export type ResourceTrustState = "trusted" | "unknown" | "stale" | "untrusted";

interface ResourceTrustFacts {
  trustScore?: number;
  freshness?: string;
  qualityFlags?: readonly string[];
}

const resourceTrainingBlockingQualityFlags = new Set([
  "network_disabled",
  "fetch_failed",
  "blocked_source",
  "no_content",
  "source_conflict",
]);

export function deriveResourceTrustState({
  trustScore,
  freshness,
  qualityFlags,
}: ResourceTrustFacts): ResourceTrustState {
  const normalizedFlags = new Set(
    (qualityFlags ?? []).map((flag) => flag.trim().toLowerCase()).filter(Boolean),
  );
  if ([...normalizedFlags].some((flag) => resourceTrainingBlockingQualityFlags.has(flag))) {
    return "untrusted";
  }
  if (freshness?.trim().toLowerCase() === "stale") {
    return "stale";
  }
  if (typeof trustScore === "number" && trustScore >= 0.75 && normalizedFlags.size === 0) {
    return "trusted";
  }
  if (typeof trustScore === "number" && trustScore >= 0.45) {
    return "unknown";
  }
  return "untrusted";
}

export function resourceRecordIsAcknowledgedUpload(item: {
  sandboxPath?: string;
  canonicalSource?: string;
  sourceType?: string;
  indexState?: string;
  source?: string;
}): boolean {
  return Boolean(
    item.sandboxPath?.trim() || item.canonicalSource?.trim() || item.sourceType?.trim() ||
    ["indexed", "parsed"].includes(item.indexState?.trim().toLowerCase() ?? "") ||
    /^(inline|https?|file|workspace):\/\//i.test(item.source?.trim() ?? ""),
  );
}
import { liveEvidenceBinding } from "./planOrientationGovernance";

interface ResourcesOrientationCopy {
  resourceLibrary: string;
  libraryEmpty: string;
  importResource: string;
  importThenIndex: string;
  resourcesEmptyLibrary: string;
  libraryNeedsLearningFolder: string;
  libraryNeedsProjectDecision: string;
  chooseLearningFolder: string;
  addCurrentProject: string;
  chooseProjectFolder: string;
  bindThenImport: string;
  currentResource: string;
  indexFailed: string;
  retryIndex: string;
  fixIndexFirst: string;
  resourcesFailedIndex: string;
  sourceUntrusted: string;
  refreshSource: string;
  confirmSourceFirst: string;
  resourcesTrust: string;
  stillIndexing: string;
  wait: string;
  waitIndexThenBind: string;
  resourcesIndexing: string;
  resourceStale: string;
  refreshIndex: string;
  refreshThenBind: string;
  resourcesStale: string;
  resourceSearch: string;
  noHits: (query: string) => string;
  changeQueryOrImport: string;
  resourcesSearch: string;
  hitsFound: (count: number) => string;
  chooseOne: string;
  selectThenPreview: string;
  resourcesSearchHits: string;
  libraryHasItems: (count: number) => string;
  selectBeforePreview: string;
  resourcesList: string;
  boundToPlan: (id: string) => string;
  openPlan: string;
  reviewOnPlan: string;
  resourcesPlanBinding: string;
  boundToCard: (id: string) => string;
  openTraining: string;
  continueCard: string;
  resourcesTrainingBinding: string;
  indexedNoPreview: string;
  preview: string;
  previewBeforeBind: string;
  resourcesPreview: string;
  indexedReadable: string;
  keepReading: string;
  readThenBindWhenLinked: string;
  resourcesCurrentItem: string;
  materialSimpler: string;
  materialCurrent: string;
  materialTransfer: string;
  materialTransferBlocked: string;
}

const RESOURCES_COPY: Record<OrientationLocale, ResourcesOrientationCopy> = {
  "zh-CN": {
    resourceLibrary: "资料库",
    libraryEmpty: "资料库是空的，还不能检索或绑定。",
    importResource: "导入资料",
    importThenIndex: "先导入文件、文件夹或网页，再建立索引。",
    resourcesEmptyLibrary: "资料 · 空库",
    libraryNeedsLearningFolder: "先选一个学习文件夹，导入的资料才有地方保存。",
    libraryNeedsProjectDecision: "先决定 Trainer 如何配合这个项目，才能导入资料。",
    chooseLearningFolder: "选择学习文件夹",
    addCurrentProject: "把当前项目加入 Trainer",
    chooseProjectFolder: "选择项目文件夹",
    bindThenImport: "选好后再回来导入资料。",
    currentResource: "当前资料",
    indexFailed: "这份资料的索引失败了，还不能当成功来用。",
    retryIndex: "重试索引",
    fixIndexFirst: "先修好索引，再打开或绑定。",
    resourcesFailedIndex: "资料 · 索引失败",
    sourceUntrusted: "来源不可信或抓取失败，不能当成已绑定的学习材料。",
    refreshSource: "刷新来源",
    confirmSourceFirst: "先确认来源可用，再考虑计划和训练绑定。",
    resourcesTrust: "资料 · 来源与信任",
    stillIndexing: "资料还在建立索引，不能当成已就绪。",
    wait: "等待索引",
    waitIndexThenBind: "等索引完成后再打开或绑定。",
    resourcesIndexing: "资料 · 索引进度",
    resourceStale: "这份资料已经过期，当前快照不能当新内容用。",
    refreshIndex: "刷新索引",
    refreshThenBind: "刷新后再决定是否绑定到计划或训练。",
    resourcesStale: "资料 · 过期",
    resourceSearch: "资料检索",
    noHits: (query) => `没有命中「${query}」。`,
    changeQueryOrImport: "换关键词，或导入更相关的资料。",
    resourcesSearch: "资料 · 检索",
    hitsFound: (count) => `检索到 ${count} 条，还没有选定对象。`,
    chooseOne: "选定资料",
    selectThenPreview: "先选定一条，再打开或绑定。",
    resourcesSearchHits: "资料 · 检索结果",
    libraryHasItems: (count) => `库里有 ${count} 条资料(回收站另计)。选一条开始。`,
    selectBeforePreview: "选定一条资料，再打开并查看绑定。",
    resourcesList: "资料 · 列表",
    boundToPlan: (id) => `已绑定到计划 ${id}。`,
    openPlan: "打开计划",
    reviewOnPlan: "到计划里核对此条证据。",
    resourcesPlanBinding: "资料 · 计划绑定",
    boundToCard: (id) => `已绑定到训练卡 ${id}。`,
    openTraining: "打开训练",
    continueCard: "到训练里继续这张卡。",
    resourcesTrainingBinding: "资料 · 训练绑定",
    indexedNoPreview: "资料已索引；在 VS Code 或默认应用中打开。",
    preview: "打开资料",
    previewBeforeBind: "打开阅读后，再决定是否绑定。",
    resourcesPreview: "资料 · 打开",
    indexedReadable: "当前资料已索引，可以阅读。",
    keepReading: "继续阅读",
    readThenBindWhenLinked: "阅读后如需绑定，要等计划或训练出现真实链接。",
    resourcesCurrentItem: "资料 · 当前条目",
    materialSimpler: "优先用当前项目里更简单的恢复资料。",
    materialCurrent: "继续用当前项目、当前场景的资料。",
    materialTransfer: "第二个场景已有证据，迁移资料可用。",
    materialTransferBlocked: "只有一个场景，不能选全局或迁移掌握资料。",
  },
  "en-US": {
    resourceLibrary: "Resource library",
    libraryEmpty: "The library is empty. Nothing is ready to search or bind.",
    importResource: "Import",
    importThenIndex: "Import a file, folder, or page, then index it.",
    resourcesEmptyLibrary: "Resources · empty library",
    libraryNeedsLearningFolder: "Choose a learning folder first; imported material is saved there.",
    libraryNeedsProjectDecision: "Decide how Trainer should work with this project before importing material.",
    chooseLearningFolder: "Choose learning folder",
    addCurrentProject: "Add this project to Trainer",
    chooseProjectFolder: "Choose project folder",
    bindThenImport: "Come back and import once that is done.",
    currentResource: "Current resource",
    indexFailed: "Indexing failed. This resource is not a successful source.",
    retryIndex: "Retry index",
    fixIndexFirst: "Fix the index before opening or binding.",
    resourcesFailedIndex: "Resources · failed index",
    sourceUntrusted: "The source is untrusted or failed. It is not a bound learning item.",
    refreshSource: "Refresh source",
    confirmSourceFirst: "Confirm the source before any plan or training binding.",
    resourcesTrust: "Resources · trust",
    stillIndexing: "This resource is still indexing and is not ready.",
    wait: "Wait",
    waitIndexThenBind: "Wait for indexing before opening or binding.",
    resourcesIndexing: "Resources · indexing",
    resourceStale: "This resource is stale. The current snapshot is not fresh.",
    refreshIndex: "Refresh index",
    refreshThenBind: "Refresh before deciding on plan or training binding.",
    resourcesStale: "Resources · stale",
    resourceSearch: "Resource search",
    noHits: (query) => `No hits for “${query}”.`,
    changeQueryOrImport: "Change the query, or import a more relevant source.",
    resourcesSearch: "Resources · search",
    hitsFound: (count) => `${count} hit(s) found. Nothing is selected.`,
    chooseOne: "Choose one",
    selectThenPreview: "Select one hit before opening or binding.",
    resourcesSearchHits: "Resources · search hits",
    libraryHasItems: (count) => `${count} item(s) in the library (trash counted separately). Pick one to start.`,
    selectBeforePreview: "Select a resource before opening it or binding.",
    resourcesList: "Resources · list",
    boundToPlan: (id) => `Bound to plan ${id}.`,
    openPlan: "Open plan",
    reviewOnPlan: "Review this evidence on the plan.",
    resourcesPlanBinding: "Resources · plan binding",
    boundToCard: (id) => `Bound to training card ${id}.`,
    openTraining: "Open training",
    continueCard: "Continue this card in Training.",
    resourcesTrainingBinding: "Resources · training binding",
    indexedNoPreview: "The resource is indexed; open it in VS Code or the default app.",
    preview: "Open resource",
    previewBeforeBind: "Open and read it before any binding.",
    resourcesPreview: "Resources · Open",
    indexedReadable: "The current resource is indexed; read it in VS Code.",
    keepReading: "Open and continue",
    readThenBindWhenLinked: "Read first. Bind only when a real plan or training link exists.",
    resourcesCurrentItem: "Resources · current item",
    materialSimpler: "Prefer easier recovery sources in this project.",
    materialCurrent: "Stay with this project's current-scene sources.",
    materialTransfer: "A second scene is evidenced, so transfer sources are eligible.",
    materialTransferBlocked: "One scene cannot pick global or transfer mastery sources.",
  },
  "es-ES": {
    resourceLibrary: "Biblioteca",
    libraryEmpty: "La biblioteca está vacía. Nada está listo para buscar o vincular.",
    importResource: "Importar",
    importThenIndex: "Importa un archivo, carpeta o página y luego indízalo.",
    resourcesEmptyLibrary: "Recursos · biblioteca vacía",
    libraryNeedsLearningFolder: "Elige primero una carpeta de aprendizaje; ahí se guarda el material que importes.",
    libraryNeedsProjectDecision: "Decide cómo debe trabajar Trainer con este proyecto antes de importar material.",
    chooseLearningFolder: "Elegir carpeta de aprendizaje",
    addCurrentProject: "Añadir este proyecto a Trainer",
    chooseProjectFolder: "Elegir carpeta del proyecto",
    bindThenImport: "Vuelve e importa cuando termines.",
    currentResource: "Recurso actual",
    indexFailed: "La indexación falló. Este recurso no es una fuente exitosa.",
    retryIndex: "Reintentar índice",
    fixIndexFirst: "Repara el índice antes de abrir o vincular.",
    resourcesFailedIndex: "Recursos · índice fallido",
    sourceUntrusted: "La fuente no es de confianza o falló. No es un material vinculado.",
    refreshSource: "Actualizar fuente",
    confirmSourceFirst: "Confirma la fuente antes de vincular a plan o entrenamiento.",
    resourcesTrust: "Recursos · confianza",
    stillIndexing: "Este recurso aún se indexa y no está listo.",
    wait: "Esperar",
    waitIndexThenBind: "Espera el índice antes de abrir o vincular.",
    resourcesIndexing: "Recursos · indexación",
    resourceStale: "Este recurso está caducado. La instantánea no es reciente.",
    refreshIndex: "Actualizar índice",
    refreshThenBind: "Actualiza antes de decidir un vínculo a plan o entrenamiento.",
    resourcesStale: "Recursos · caducado",
    resourceSearch: "Búsqueda",
    noHits: (query) => `No hay resultados para “${query}”.`,
    changeQueryOrImport: "Cambia la consulta o importa una fuente más relevante.",
    resourcesSearch: "Recursos · búsqueda",
    hitsFound: (count) => `${count} resultado(s). Nada está seleccionado.`,
    chooseOne: "Elegir uno",
    selectThenPreview: "Elige un resultado antes de abrir o vincular.",
    resourcesSearchHits: "Recursos · resultados",
    libraryHasItems: (count) => `Hay ${count} ítem(s) en la biblioteca (la papelera se cuenta aparte). Elige uno para empezar.`,
    selectBeforePreview: "Elige un recurso antes de abrirlo o vincular.",
    resourcesList: "Recursos · lista",
    boundToPlan: (id) => `Vinculado al plan ${id}.`,
    openPlan: "Abrir plan",
    reviewOnPlan: "Revisa esta evidencia en el plan.",
    resourcesPlanBinding: "Recursos · vínculo al plan",
    boundToCard: (id) => `Vinculado a la tarjeta ${id}.`,
    openTraining: "Abrir entrenamiento",
    continueCard: "Continúa esta tarjeta en Entrenamiento.",
    resourcesTrainingBinding: "Recursos · vínculo al entrenamiento",
    indexedNoPreview: "El recurso está indexado; ábrelo en VS Code o en la app predeterminada.",
    preview: "Abrir recurso",
    previewBeforeBind: "Abre y lee el contenido antes de vincular.",
    resourcesPreview: "Recursos · Abrir",
    indexedReadable: "El recurso actual está indexado; léelo en VS Code.",
    keepReading: "Abrir y continuar",
    readThenBindWhenLinked: "Lee primero. Vincula solo cuando exista un enlace real.",
    resourcesCurrentItem: "Recursos · ítem actual",
    materialSimpler: "Prefiere fuentes de recuperación más fáciles en este proyecto.",
    materialCurrent: "Quédate con las fuentes de la escena actual de este proyecto.",
    materialTransfer: "Hay evidencia en una segunda escena; las fuentes de transferencia valen.",
    materialTransferBlocked: "Una sola escena no puede elegir fuentes globales o de dominio transferible.",
  },
  "fr-FR": {
    resourceLibrary: "Bibliothèque",
    libraryEmpty: "La bibliothèque est vide. Rien n'est prêt à chercher ou lier.",
    importResource: "Importer",
    importThenIndex: "Importez un fichier, un dossier ou une page, puis indexez-le.",
    resourcesEmptyLibrary: "Ressources · bibliothèque vide",
    libraryNeedsLearningFolder: "Choisissez d’abord un dossier d’apprentissage ; le matériel importé y sera enregistré.",
    libraryNeedsProjectDecision: "Décidez comment Trainer doit travailler avec ce projet avant d’importer du matériel.",
    chooseLearningFolder: "Choisir le dossier d’apprentissage",
    addCurrentProject: "Ajouter ce projet à Trainer",
    chooseProjectFolder: "Choisir le dossier du projet",
    bindThenImport: "Revenez importer une fois cela fait.",
    currentResource: "Ressource actuelle",
    indexFailed: "L'indexation a échoué. Cette ressource n'est pas une source réussie.",
    retryIndex: "Réessayer l'index",
    fixIndexFirst: "Réparez l'index avant l'ouverture ou la liaison.",
    resourcesFailedIndex: "Ressources · index échoué",
    sourceUntrusted: "La source n'est pas fiable ou a échoué. Ce n'est pas un item lié.",
    refreshSource: "Actualiser la source",
    confirmSourceFirst: "Confirmez la source avant toute liaison au plan ou à l'entraînement.",
    resourcesTrust: "Ressources · confiance",
    stillIndexing: "Cette ressource s'indexe encore et n'est pas prête.",
    wait: "Attendre",
    waitIndexThenBind: "Attendez l'index avant l'ouverture ou la liaison.",
    resourcesIndexing: "Ressources · indexation",
    resourceStale: "Cette ressource est périmée. L'instantané n'est pas frais.",
    refreshIndex: "Actualiser l'index",
    refreshThenBind: "Actualisez avant de décider une liaison plan ou entraînement.",
    resourcesStale: "Ressources · périmé",
    resourceSearch: "Recherche",
    noHits: (query) => `Aucun résultat pour « ${query} ».`,
    changeQueryOrImport: "Changez la requête, ou importez une source plus pertinente.",
    resourcesSearch: "Ressources · recherche",
    hitsFound: (count) => `${count} résultat(s). Rien n'est sélectionné.`,
    chooseOne: "Choisir",
    selectThenPreview: "Sélectionnez un résultat avant l'ouverture ou la liaison.",
    resourcesSearchHits: "Ressources · résultats",
    libraryHasItems: (count) => `${count} élément(s) dans la bibliothèque (corbeille comptée à part). Choisissez-en un pour commencer.`,
    selectBeforePreview: "Sélectionnez une ressource avant de l'ouvrir ou de la lier.",
    resourcesList: "Ressources · liste",
    boundToPlan: (id) => `Liée au plan ${id}.`,
    openPlan: "Ouvrir le plan",
    reviewOnPlan: "Relisez cette preuve sur le plan.",
    resourcesPlanBinding: "Ressources · liaison plan",
    boundToCard: (id) => `Liée à la carte ${id}.`,
    openTraining: "Ouvrir l'entraînement",
    continueCard: "Continuez cette carte dans Entraînement.",
    resourcesTrainingBinding: "Ressources · liaison entraînement",
    indexedNoPreview: "La ressource est indexée ; ouvrez-la dans VS Code ou l'application par défaut.",
    preview: "Ouvrir la ressource",
    previewBeforeBind: "Ouvrez et lisez le contenu avant toute liaison.",
    resourcesPreview: "Ressources · Ouvrir",
    indexedReadable: "La ressource actuelle est indexée ; lisez-la dans VS Code.",
    keepReading: "Ouvrir et continuer",
    readThenBindWhenLinked: "Lisez d'abord. Ne liez que si un vrai lien plan ou entraînement existe.",
    resourcesCurrentItem: "Ressources · élément actuel",
    materialSimpler: "Préférez des sources de récupération plus simples dans ce projet.",
    materialCurrent: "Restez sur les sources de la scène actuelle de ce projet.",
    materialTransfer: "Une deuxième scène est prouvée ; les sources de transfert sont éligibles.",
    materialTransferBlocked: "Une seule scène ne peut pas choisir des sources globales ou de maîtrise transférable.",
  },
  "de-DE": {
    resourceLibrary: "Bibliothek",
    libraryEmpty: "Die Bibliothek ist leer. Nichts ist bereit zum Suchen oder Binden.",
    importResource: "Importieren",
    importThenIndex: "Importiere Datei, Ordner oder Seite und indexiere sie.",
    resourcesEmptyLibrary: "Ressourcen · leere Bibliothek",
    libraryNeedsLearningFolder: "Wähle zuerst einen Lernordner; importiertes Material wird dort gespeichert.",
    libraryNeedsProjectDecision: "Lege fest, wie Trainer mit diesem Projekt arbeiten soll, bevor du Material importierst.",
    chooseLearningFolder: "Lernordner wählen",
    addCurrentProject: "Dieses Projekt zu Trainer hinzufügen",
    chooseProjectFolder: "Projektordner wählen",
    bindThenImport: "Komm danach zurück und importiere.",
    currentResource: "Aktuelle Ressource",
    indexFailed: "Die Indexierung ist fehlgeschlagen. Das ist keine erfolgreiche Quelle.",
    retryIndex: "Index erneut",
    fixIndexFirst: "Repariere den Index vor dem Öffnen oder Binden.",
    resourcesFailedIndex: "Ressourcen · fehlgeschlagener Index",
    sourceUntrusted: "Die Quelle ist untrusted oder fehlgeschlagen. Kein gebundenes Lernitem.",
    refreshSource: "Quelle aktualisieren",
    confirmSourceFirst: "Bestätige die Quelle, bevor Plan oder Training gebunden wird.",
    resourcesTrust: "Ressourcen · Vertrauen",
    stillIndexing: "Diese Ressource wird noch indexiert und ist nicht bereit.",
    wait: "Warten",
    waitIndexThenBind: "Warte auf den Index vor dem Öffnen oder Binden.",
    resourcesIndexing: "Ressourcen · Indexierung",
    resourceStale: "Diese Ressource ist veraltet. Der Snapshot ist nicht frisch.",
    refreshIndex: "Index aktualisieren",
    refreshThenBind: "Aktualisiere, bevor du Plan- oder Training-Bindung entscheidest.",
    resourcesStale: "Ressourcen · veraltet",
    resourceSearch: "Suche",
    noHits: (query) => `Keine Treffer für „${query}“.`,
    changeQueryOrImport: "Ändere die Suche oder importiere eine passendere Quelle.",
    resourcesSearch: "Ressourcen · Suche",
    hitsFound: (count) => `${count} Treffer. Nichts ist ausgewählt.`,
    chooseOne: "Eine wählen",
    selectThenPreview: "Wähle einen Treffer vor dem Öffnen oder Binden.",
    resourcesSearchHits: "Ressourcen · Treffer",
    libraryHasItems: (count) => `${count} Eintrag/Einträge in der Bibliothek (Papierkahl zählt separat). Wähle einen zum Starten.`,
    selectBeforePreview: "Wähle eine Ressource, bevor du sie öffnest oder bindest.",
    resourcesList: "Ressourcen · Liste",
    boundToPlan: (id) => `An Plan ${id} gebunden.`,
    openPlan: "Plan öffnen",
    reviewOnPlan: "Prüfe diese Evidenz im Plan.",
    resourcesPlanBinding: "Ressourcen · Planbindung",
    boundToCard: (id) => `An Trainingskarte ${id} gebunden.`,
    openTraining: "Training öffnen",
    continueCard: "Setze diese Karte im Training fort.",
    resourcesTrainingBinding: "Ressourcen · Trainingsbindung",
    indexedNoPreview: "Die Ressource ist indexiert; öffne sie in VS Code oder der Standard-App.",
    preview: "Ressource öffnen",
    previewBeforeBind: "Öffne und lies den Inhalt, bevor du bindest.",
    resourcesPreview: "Ressourcen · Öffnen",
    indexedReadable: "Die aktuelle Ressource ist indexiert; lies sie in VS Code.",
    keepReading: "Öffnen und weiterlesen",
    readThenBindWhenLinked: "Lies zuerst. Binde nur, wenn ein echter Plan- oder Trainingslink existiert.",
    resourcesCurrentItem: "Ressourcen · aktueller Eintrag",
    materialSimpler: "Bevorzuge einfachere Erholungsquellen in diesem Projekt.",
    materialCurrent: "Bleib bei den Quellen der aktuellen Szene dieses Projekts.",
    materialTransfer: "Eine zweite Szene ist belegt; Transferquellen sind zulässig.",
    materialTransferBlocked: "Eine Szene darf keine globalen oder Transfer-Meisterschaftsquellen wählen.",
  },
  "ja-JP": {
    resourceLibrary: "資料ライブラリ",
    libraryEmpty: "資料ライブラリは空です。検索もバインドもまだできません。",
    importResource: "資料を取り込む",
    importThenIndex: "ファイル、フォルダ、ページを取り込んでから索引してください。",
    resourcesEmptyLibrary: "資料 · 空の庫",
    libraryNeedsLearningFolder: "先に学習フォルダーを選ぶと、取り込んだ資料をそこに保存できます。",
    libraryNeedsProjectDecision: "資料を取り込む前に、Trainer がこのプロジェクトをどう扱うか決めてください。",
    chooseLearningFolder: "学習フォルダーを選ぶ",
    addCurrentProject: "このプロジェクトを Trainer に追加",
    chooseProjectFolder: "プロジェクトフォルダーを選ぶ",
    bindThenImport: "終わったら戻ってきて資料を取り込みます。",
    currentResource: "現在の資料",
    indexFailed: "索引に失敗しました。この資料は成功した出典ではありません。",
    retryIndex: "索引を再試行",
    fixIndexFirst: "先に索引を直してから、開いてバインドしてください。",
    resourcesFailedIndex: "資料 · 索引失敗",
    sourceUntrusted: "出典が信頼できないか取得に失敗しています。学習材料ではありません。",
    refreshSource: "出典を更新",
    confirmSourceFirst: "出典を確認してから、計画や訓練へバインドしてください。",
    resourcesTrust: "資料 · 信頼",
    stillIndexing: "この資料はまだ索引中で、準備できていません。",
    wait: "待つ",
    waitIndexThenBind: "索引が終わってから開いてバインドしてください。",
    resourcesIndexing: "資料 · 索引",
    resourceStale: "この資料は古く、現在のスナップショットは新しくありません。",
    refreshIndex: "索引を更新",
    refreshThenBind: "更新してから、計画や訓練へのバインドを決めてください。",
    resourcesStale: "資料 · 期限切れ",
    resourceSearch: "資料検索",
    noHits: (query) => `「${query}」に一致はありません。`,
    changeQueryOrImport: "語を変えるか、より関連する資料を取り込んでください。",
    resourcesSearch: "資料 · 検索",
    hitsFound: (count) => `${count} 件あります。対象はまだ選んでいません。`,
    chooseOne: "資料を選ぶ",
    selectThenPreview: "1 件選んでから、開いてバインドしてください。",
    resourcesSearchHits: "資料 · 検索結果",
    libraryHasItems: (count) => `庫に ${count} 件あります(ごみ箱は別カウント)。1 つ選んで始めましょう。`,
    selectBeforePreview: "資料を選んでから、開いてバインドを確認してください。",
    resourcesList: "資料 · 一覧",
    boundToPlan: (id) => `計画 ${id} にバインド済みです。`,
    openPlan: "計画を開く",
    reviewOnPlan: "計画でこの証拠を確認してください。",
    resourcesPlanBinding: "資料 · 計画バインド",
    boundToCard: (id) => `訓練カード ${id} にバインド済みです。`,
    openTraining: "訓練を開く",
    continueCard: "訓練でこのカードを続けてください。",
    resourcesTrainingBinding: "資料 · 訓練バインド",
    indexedNoPreview: "資料は索引済みです。VS Code または既定のアプリで開いてください。",
    preview: "資料を開く",
    previewBeforeBind: "開いて読んでから、バインドを決めてください。",
    resourcesPreview: "資料 · 開く",
    indexedReadable: "現在の資料は索引済みです。VS Code で読めます。",
    keepReading: "開いて続きを読む",
    readThenBindWhenLinked: "先に読んでください。本物の計画や訓練リンクがあるときだけバインドします。",
    resourcesCurrentItem: "資料 · 現在の項目",
    materialSimpler: "このプロジェクトのより簡単な回復資料を優先します。",
    materialCurrent: "このプロジェクトの現在シーンの資料を使い続けます。",
    materialTransfer: "第二の場面に証拠があるので、移行資料を使えます。",
    materialTransferBlocked: "一つの場面だけでは、グローバルや移行習熟の資料は選べません。",
  },
  "ko-KR": {
    resourceLibrary: "자료실",
    libraryEmpty: "자료실이 비어 있습니다. 검색하거나 바인딩할 수 없습니다.",
    importResource: "자료 가져오기",
    importThenIndex: "파일, 폴더 또는 페이지를 가져온 뒤 색인하세요.",
    resourcesEmptyLibrary: "자료 · 빈 자료실",
    libraryNeedsLearningFolder: "먼저 학습 폴더를 선택해야 가져온 자료를 저장할 수 있습니다.",
    libraryNeedsProjectDecision: "자료를 가져오기 전에 Trainer가 이 프로젝트를 어떻게 다룰지 정하세요.",
    chooseLearningFolder: "학습 폴더 선택",
    addCurrentProject: "이 프로젝트를 Trainer에 추가",
    chooseProjectFolder: "프로젝트 폴더 선택",
    bindThenImport: "끝나면 돌아와서 자료를 가져오세요.",
    currentResource: "현재 자료",
    indexFailed: "색인이 실패했습니다. 이 자료는 성공한 출처가 아닙니다.",
    retryIndex: "색인 다시 시도",
    fixIndexFirst: "색인을 고친 뒤에 열거나 바인딩하세요.",
    resourcesFailedIndex: "자료 · 색인 실패",
    sourceUntrusted: "출처를 신뢰할 수 없거나 가져오기에 실패했습니다. 학습 자료가 아닙니다.",
    refreshSource: "출처 새로고침",
    confirmSourceFirst: "출처를 확인한 뒤에 계획이나 훈련에 바인딩하세요.",
    resourcesTrust: "자료 · 신뢰",
    stillIndexing: "이 자료는 아직 색인 중이며 준비되지 않았습니다.",
    wait: "기다리기",
    waitIndexThenBind: "색인이 끝난 뒤에 열거나 바인딩하세요.",
    resourcesIndexing: "자료 · 색인",
    resourceStale: "이 자료는 오래되었습니다. 현재 스냅샷은 최신이 아닙니다.",
    refreshIndex: "색인 새로고침",
    refreshThenBind: "새로고친 뒤에 계획이나 훈련 바인딩을 결정하세요.",
    resourcesStale: "자료 · 만료",
    resourceSearch: "자료 검색",
    noHits: (query) => `「${query}」에 대한 결과가 없습니다.`,
    changeQueryOrImport: "검색어를 바꾸거나 더 관련 있는 자료를 가져오세요.",
    resourcesSearch: "자료 · 검색",
    hitsFound: (count) => `${count}건이 있습니다. 선택된 대상은 없습니다.`,
    chooseOne: "하나 고르기",
    selectThenPreview: "하나를 고른 뒤에 열거나 바인딩하세요.",
    resourcesSearchHits: "자료 · 검색 결과",
    libraryHasItems: (count) => `자료실에 ${count}개가 있습니다(휴지통은 별도 집계). 하나를 골라 시작하세요.`,
    selectBeforePreview: "자료를 고른 뒤에 열어서 바인딩을 확인하세요.",
    resourcesList: "자료 · 목록",
    boundToPlan: (id) => `계획 ${id}에 바인딩되었습니다.`,
    openPlan: "계획 열기",
    reviewOnPlan: "계획에서 이 증거를 확인하세요.",
    resourcesPlanBinding: "자료 · 계획 바인딩",
    boundToCard: (id) => `훈련 카드 ${id}에 바인딩되었습니다.`,
    openTraining: "훈련 열기",
    continueCard: "훈련에서 이 카드를 이어가세요.",
    resourcesTrainingBinding: "자료 · 훈련 바인딩",
    indexedNoPreview: "자료가 색인되었습니다. VS Code 또는 기본 앱에서 여세요.",
    preview: "자료 열기",
    previewBeforeBind: "열어서 읽은 뒤 바인딩을 결정하세요.",
    resourcesPreview: "자료 · 열기",
    indexedReadable: "현재 자료는 색인되었습니다. VS Code에서 읽으세요.",
    keepReading: "열어서 계속 읽기",
    readThenBindWhenLinked: "먼저 읽으세요. 실제 계획이나 훈련 링크가 있을 때만 바인딩합니다.",
    resourcesCurrentItem: "자료 · 현재 항목",
    materialSimpler: "이 프로젝트의 더 쉬운 회복 자료를 우선합니다.",
    materialCurrent: "이 프로젝트의 현재 장면 자료를 유지합니다.",
    materialTransfer: "두 번째 장면 증거가 있어 전이 자료를 쓸 수 있습니다.",
    materialTransferBlocked: "장면이 하나면 전역이나 전이 숙달 자료를 고를 수 없습니다.",
  },
  "pt-BR": {
    resourceLibrary: "Biblioteca",
    libraryEmpty: "A biblioteca está vazia. Nada está pronto para buscar ou vincular.",
    importResource: "Importar",
    importThenIndex: "Importe um arquivo, pasta ou página e depois indexe.",
    resourcesEmptyLibrary: "Recursos · biblioteca vazia",
    libraryNeedsLearningFolder: "Escolha primeiro uma pasta de aprendizado; o material importado é salvo nela.",
    libraryNeedsProjectDecision: "Decida como o Trainer deve trabalhar com este projeto antes de importar material.",
    chooseLearningFolder: "Escolher pasta de aprendizado",
    addCurrentProject: "Adicionar este projeto ao Trainer",
    chooseProjectFolder: "Escolher pasta do projeto",
    bindThenImport: "Volte e importe quando terminar.",
    currentResource: "Recurso atual",
    indexFailed: "A indexação falhou. Este recurso não é uma fonte bem-sucedida.",
    retryIndex: "Tentar índice de novo",
    fixIndexFirst: "Conserte o índice antes de abrir ou vincular.",
    resourcesFailedIndex: "Recursos · índice falhou",
    sourceUntrusted: "A fonte não é confiável ou falhou. Não é um item de aprendizado vinculado.",
    refreshSource: "Atualizar fonte",
    confirmSourceFirst: "Confirme a fonte antes de vincular a plano ou treino.",
    resourcesTrust: "Recursos · confiança",
    stillIndexing: "Este recurso ainda está indexando e não está pronto.",
    wait: "Esperar",
    waitIndexThenBind: "Espere a indexação antes de abrir ou vincular.",
    resourcesIndexing: "Recursos · indexação",
    resourceStale: "Este recurso está velho. O snapshot atual não é fresco.",
    refreshIndex: "Atualizar índice",
    refreshThenBind: "Atualize antes de decidir um vínculo com plano ou treino.",
    resourcesStale: "Recursos · velho",
    resourceSearch: "Busca",
    noHits: (query) => `Nenhum resultado para “${query}”.`,
    changeQueryOrImport: "Mude a busca ou importe uma fonte mais relevante.",
    resourcesSearch: "Recursos · busca",
    hitsFound: (count) => `${count} resultado(s). Nada está selecionado.`,
    chooseOne: "Escolher um",
    selectThenPreview: "Escolha um resultado antes de abrir ou vincular.",
    resourcesSearchHits: "Recursos · resultados",
    libraryHasItems: (count) => `Há ${count} item(ns) na biblioteca (lixo contado à parte). Escolha um para começar.`,
    selectBeforePreview: "Escolha um recurso antes de abri-lo ou vincular.",
    resourcesList: "Recursos · lista",
    boundToPlan: (id) => `Vinculado ao plano ${id}.`,
    openPlan: "Abrir plano",
    reviewOnPlan: "Revise esta evidência no plano.",
    resourcesPlanBinding: "Recursos · vínculo ao plano",
    boundToCard: (id) => `Vinculado ao cartão ${id}.`,
    openTraining: "Abrir treino",
    continueCard: "Continue este cartão no Treino.",
    resourcesTrainingBinding: "Recursos · vínculo ao treino",
    indexedNoPreview: "O recurso está indexado; abra no VS Code ou no app padrão.",
    preview: "Abrir recurso",
    previewBeforeBind: "Abra e leia o conteúdo antes de qualquer vínculo.",
    resourcesPreview: "Recursos · Abrir",
    indexedReadable: "O recurso atual está indexado; leia no VS Code.",
    keepReading: "Abrir e continuar",
    readThenBindWhenLinked: "Leia primeiro. Vincule só quando existir um link real de plano ou treino.",
    resourcesCurrentItem: "Recursos · item atual",
    materialSimpler: "Prefira fontes de recuperação mais simples neste projeto.",
    materialCurrent: "Fique com as fontes da cena atual deste projeto.",
    materialTransfer: "Há evidência numa segunda cena; fontes de transferência valem.",
    materialTransferBlocked: "Uma só cena não pode escolher fontes globais ou de domínio transferível.",
  },
};

function resourcesOrientationCopy(language?: string): ResourcesOrientationCopy {
  return RESOURCES_COPY[resolveOrientationLocale(language)];
}

export type ResourcesOrientationAction =
  | "import_resource"
  | "wait_index"
  | "retry_index"
  | "open_resource"
  | "select_resource"
  | "open_plan"
  | "open_training"
  | "open_coach"
  | "wait"
  | "bind_learning_folder";

interface ResourcesOrientationInput {
  resourceCount?: number;
  selectedResourceId?: string;
  selectedResourceTitle?: string;
  indexState?: string;
  resourceStatus?: "ready" | "indexing" | "attention" | string;
  trustState?: string;
  freshness?: "fresh" | "stale" | "unknown" | string;
  qualityFlags?: readonly string[];
  searchQuery?: string;
  searchHitCount?: number;
  searchWorkspaceId?: string;
  currentWorkspaceId?: string;
  canOpenResource?: boolean;
  boundPlanId?: string;
  boundTrainingCardId?: string;
  language?: string;
  materialRecommendation?: string;
  transferSceneCount?: number;
  transferState?: string;
  /** Present when the workspace is not admitted for a managed library (see deriveAdmissionBindOrientation). */
  admission?: AdmissionBindOrientation;
}

/** The one host step that moves an un-admitted workspace toward a managed library. */
type AdmissionBindStep = "choose_learning_folder" | "add_current_project" | "choose_project_folder";

interface AdmissionBindOrientation {
  step: AdmissionBindStep;
  why: string;
  primaryActionLabel: string;
  nextStep: string;
}

const UNADMITTED_WITH_PROJECT = new Set(["browse", "ignored"]);

/**
 * Zero-interception cold start (product contract §4): nothing is saved until the learner binds a
 * learning folder, so the first screen that needs a save offers exactly that step. Without a root
 * the step is choosing one; once a project is known the step is adding it, which leads to the root.
 * A managed or unknown status yields nothing and leaves the normal orientation in place.
 */
export function deriveAdmissionBindOrientation(input: {
  status?: string;
  projectPath?: string;
  language?: string;
}): AdmissionBindOrientation | undefined {
  const status = text(input.status);
  if (!status || status === "managed") {
    return undefined;
  }
  const copy = resourcesOrientationCopy(input.language);
  if (status === "root-missing") {
    return {
      step: "choose_learning_folder",
      why: copy.libraryNeedsLearningFolder,
      primaryActionLabel: copy.chooseLearningFolder,
      nextStep: copy.bindThenImport,
    };
  }
  if (status === "project-found" && !text(input.projectPath)) {
    return {
      step: "choose_project_folder",
      why: copy.libraryNeedsProjectDecision,
      primaryActionLabel: copy.chooseProjectFolder,
      nextStep: copy.bindThenImport,
    };
  }
  if (status !== "project-found" && !UNADMITTED_WITH_PROJECT.has(status)) {
    return undefined;
  }
  return {
    step: "add_current_project",
    why: copy.libraryNeedsProjectDecision,
    primaryActionLabel: copy.addCurrentProject,
    nextStep: copy.bindThenImport,
  };
}

export interface ResourcesOrientationRecord {
  objectKind: "resources";
  objectLabel: string;
  state: CoachOrientationState;
  why: string;
  primaryAction: ResourcesOrientationAction;
  primaryActionLabel: string;
  nextStep: string;
  advancedWhere: string;
  source: "snapshot";
  revision: number;
  /** Set only for `bind_learning_folder`: which admission step the action runs. */
  admissionStep?: AdmissionBindStep;
}

function text(value: string | undefined): string {
  return value?.trim() ?? "";
}

function normalizeIndexState(value: string | undefined, status: string | undefined): string {
  const index = text(value).toLowerCase();
  const resourceStatus = text(status).toLowerCase();
  if (index === "failed" || resourceStatus === "attention") {
    return "failed";
  }
  if (index === "pending") {
    return "pending";
  }
  if (index === "indexing" || resourceStatus === "indexing") {
    return "indexing";
  }
  if (index === "indexed") {
    return "indexed";
  }
  return index;
}

function blockingFlags(flags: readonly string[] | undefined): string[] {
  return (flags ?? [])
    .map((flag) => flag.trim().toLowerCase())
    .filter((flag) => resourceTrainingBlockingQualityFlags.has(flag));
}

function searchIsCurrent(input: ResourcesOrientationInput): boolean {
  const searchWorkspaceId = text(input.searchWorkspaceId);
  const currentWorkspaceId = text(input.currentWorkspaceId);
  if (!text(input.searchQuery)) {
    return false;
  }
  if (searchWorkspaceId && currentWorkspaceId && searchWorkspaceId !== currentWorkspaceId) {
    return false;
  }
  return true;
}

function record(
  input: Omit<ResourcesOrientationRecord, "objectKind" | "source" | "revision"> & { revision?: number },
  materialNext = "",
): ResourcesOrientationRecord {
  const nextStep =
    materialNext && !input.nextStep.includes(materialNext)
      ? `${input.nextStep} ${materialNext}`.trim()
      : input.nextStep;
  return {
    objectKind: "resources",
    objectLabel: input.objectLabel,
    state: input.state,
    why: input.why,
    primaryAction: input.primaryAction,
    primaryActionLabel: input.primaryActionLabel,
    nextStep,
    advancedWhere: input.advancedWhere,
    source: "snapshot",
    revision: input.revision ?? 1,
    ...(input.admissionStep ? { admissionStep: input.admissionStep } : {}),
  };
}

function materialNextLine(
  copy: ReturnType<typeof resourcesOrientationCopy>,
  input: ResourcesOrientationInput,
): string {
  const raw = text(input.materialRecommendation).toLowerCase();
  if (!raw) return "";
  if (raw === "simpler") return copy.materialSimpler;
  if (raw === "transfer") {
    const canTransfer =
      Number(input.transferSceneCount ?? 0) >= 2 ||
      text(input.transferState).toLowerCase().replace(/-/g, "_") === "transferable";
    return canTransfer ? copy.materialTransfer : copy.materialTransferBlocked;
  }
  return copy.materialCurrent;
}

export function deriveResourcesOrientation(input: ResourcesOrientationInput): ResourcesOrientationRecord {
  const copy = resourcesOrientationCopy(input.language);
  const resourceCount = input.resourceCount ?? 0;
  const materialNext = resourceCount > 0 ? materialNextLine(copy, input) : "";
  const emit = (
    fields: Omit<ResourcesOrientationRecord, "objectKind" | "source" | "revision"> & { revision?: number },
  ) => record(fields, materialNext);
  const selectedId = text(input.selectedResourceId);
  const selectedTitle = text(input.selectedResourceTitle);
  const indexState = normalizeIndexState(input.indexState, input.resourceStatus);
  const trustState = text(input.trustState).toLowerCase();
  const freshness = text(input.freshness).toLowerCase();
  const blockedFlags = blockingFlags(input.qualityFlags);
  const boundPlanId = text(input.boundPlanId);
  const boundTrainingCardId = text(input.boundTrainingCardId);
  const currentSearch = searchIsCurrent(input);
  const searchQuery = currentSearch ? text(input.searchQuery) : "";
  const searchHits = currentSearch ? input.searchHitCount ?? 0 : 0;

  if (input.admission) {
    // Nothing can be saved yet, so no other action is honest — not even for a library that already
    // has resources. The material line is left out: it is advice for a working library.
    return record({
      objectLabel: copy.resourceLibrary,
      state: "needs_setup",
      why: input.admission.why,
      primaryAction: "bind_learning_folder",
      primaryActionLabel: input.admission.primaryActionLabel,
      nextStep: input.admission.nextStep,
      advancedWhere: copy.resourcesEmptyLibrary,
      admissionStep: input.admission.step,
    });
  }

  if (resourceCount <= 0) {
    return emit({
      objectLabel: copy.resourceLibrary,
      state: "needs_setup",
      why: copy.libraryEmpty,
      primaryAction: "import_resource",
      primaryActionLabel: copy.importResource,
      nextStep: copy.importThenIndex,
      advancedWhere: copy.resourcesEmptyLibrary,
    });
  }

  if (selectedId && indexState === "failed") {
    return emit({
      objectLabel: selectedTitle || copy.currentResource,
      state: "blocked",
      why: copy.indexFailed,
      primaryAction: "retry_index",
      primaryActionLabel: copy.retryIndex,
      nextStep: copy.fixIndexFirst,
      advancedWhere: copy.resourcesFailedIndex,
    });
  }

  if (selectedId && (trustState === "untrusted" || blockedFlags.length > 0)) {
    return emit({
      objectLabel: selectedTitle || copy.currentResource,
      state: "blocked",
      why: copy.sourceUntrusted,
      primaryAction: "retry_index",
      primaryActionLabel: copy.refreshSource,
      nextStep: copy.confirmSourceFirst,
      advancedWhere: copy.resourcesTrust,
    });
  }

  if (selectedId && (indexState === "indexing" || indexState === "pending")) {
    return emit({
      objectLabel: selectedTitle || copy.currentResource,
      state: "working",
      why: copy.stillIndexing,
      primaryAction: "wait",
      primaryActionLabel: copy.wait,
      nextStep: copy.waitIndexThenBind,
      advancedWhere: copy.resourcesIndexing,
    });
  }

  if (selectedId && freshness === "stale") {
    return emit({
      objectLabel: selectedTitle || copy.currentResource,
      state: "waiting",
      why: copy.resourceStale,
      primaryAction: "retry_index",
      primaryActionLabel: copy.refreshIndex,
      nextStep: copy.refreshThenBind,
      advancedWhere: copy.resourcesStale,
    });
  }

  if (searchQuery && searchHits === 0) {
    return emit({
      objectLabel: copy.resourceSearch,
      state: "waiting",
      why: copy.noHits(searchQuery),
      primaryAction: "import_resource",
      primaryActionLabel: copy.importResource,
      nextStep: copy.changeQueryOrImport,
      advancedWhere: copy.resourcesSearch,
    });
  }

  if (searchQuery && !selectedId) {
    return emit({
      objectLabel: copy.resourceSearch,
      state: "waiting",
      why: copy.hitsFound(searchHits),
      primaryAction: "select_resource",
      primaryActionLabel: copy.chooseOne,
      nextStep: copy.selectThenPreview,
      advancedWhere: copy.resourcesSearchHits,
    });
  }

  if (!selectedId) {
    return emit({
      objectLabel: copy.resourceLibrary,
      state: "waiting",
      why: copy.libraryHasItems(resourceCount),
      primaryAction: "select_resource",
      primaryActionLabel: copy.chooseOne,
      nextStep: copy.selectBeforePreview,
      advancedWhere: copy.resourcesList,
    });
  }

  if (boundPlanId) {
    return emit({
      objectLabel: selectedTitle || selectedId,
      state: "ready",
      why: copy.boundToPlan(boundPlanId),
      primaryAction: "open_plan",
      primaryActionLabel: copy.openPlan,
      nextStep: copy.reviewOnPlan,
      advancedWhere: copy.resourcesPlanBinding,
    });
  }

  if (boundTrainingCardId) {
    return emit({
      objectLabel: selectedTitle || selectedId,
      state: "ready",
      why: copy.boundToCard(boundTrainingCardId),
      primaryAction: "open_training",
      primaryActionLabel: copy.openTraining,
      nextStep: copy.continueCard,
      advancedWhere: copy.resourcesTrainingBinding,
    });
  }

  if (!input.canOpenResource) {
    return emit({
      objectLabel: selectedTitle || selectedId,
      state: "waiting",
      why: copy.indexedNoPreview,
      primaryAction: "open_resource",
      primaryActionLabel: copy.preview,
      nextStep: copy.previewBeforeBind,
      advancedWhere: copy.resourcesPreview,
    });
  }

  return emit({
    objectLabel: selectedTitle || selectedId,
    state: "ready",
    why: copy.indexedReadable,
    primaryAction: "open_resource",
    primaryActionLabel: copy.keepReading,
    nextStep: copy.readThenBindWhenLinked,
    advancedWhere: copy.resourcesCurrentItem,
  });
}

export function resolveResourcesBindingIds(input: {
  selectedResourceId?: string;
  selectedCitationId?: string;
  planEvidenceBinding?: string;
  livePendingEvidenceIds?: readonly string[];
  recoveredRuntime?: boolean;
  currentStep?: string;
  trainingTargetId?: string;
  trainingTargetKind?: string;
  trainingSourceChain?: readonly string[];
}): { boundPlanId?: string; boundTrainingCardId?: string } {
  const selectedId = text(input.selectedResourceId);
  const citationId = text(input.selectedCitationId);
  const evidenceBinding = liveEvidenceBinding({
    binding: input.planEvidenceBinding,
    pendingIds: input.livePendingEvidenceIds,
    recovered: input.recoveredRuntime,
    currentStep: input.currentStep,
  });
  const trainingTargetId = text(input.trainingTargetId);
  const trainingTargetKind = text(input.trainingTargetKind).toLowerCase();
  const sourceChain = (input.trainingSourceChain ?? []).map((item) => item.trim()).filter(Boolean);
  const boundPlanId =
    selectedId && (evidenceBinding === selectedId || (citationId && evidenceBinding === citationId))
      ? evidenceBinding
      : undefined;
  const namesSelected =
    Boolean(selectedId) &&
    (sourceChain.includes(selectedId) ||
      (trainingTargetKind.includes("resource") && trainingTargetId === selectedId));
  const boundTrainingCardId = namesSelected
    ? trainingTargetId && trainingTargetId !== selectedId
      ? trainingTargetId
      : selectedId
    : undefined;
  return { boundPlanId, boundTrainingCardId };
}
