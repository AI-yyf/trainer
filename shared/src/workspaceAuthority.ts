import { learnerActionText } from "./learnerInstructions";

type WorkspaceAuthoritySurfaceLanguage = "zh-CN" | "en-US" | "es-ES" | "fr-FR" | "de-DE" | "ja-JP" | "ko-KR" | "pt-BR";

export type PermissionLevel = "inspect" | "annotate" | "reorganize" | "generate" | "apply" | "destructive";

const PERMISSION_LEVELS: PermissionLevel[] = [
  "inspect",
  "annotate",
  "reorganize",
  "generate",
  "apply",
  "destructive",
];

const LOCALIZED_PERMISSION_LEVEL_LABELS: Record<
  PermissionLevel,
  Record<WorkspaceAuthoritySurfaceLanguage, string>
> = {
  inspect: { "zh-CN": "查看", "en-US": "Inspect", "es-ES": "Inspeccionar", "fr-FR": "Inspecter", "de-DE": "Prüfen", "ja-JP": "確認", "ko-KR": "확인", "pt-BR": "Inspecionar" },
  annotate: { "zh-CN": "批注", "en-US": "Annotate", "es-ES": "Anotar", "fr-FR": "Annoter", "de-DE": "Notieren", "ja-JP": "注記", "ko-KR": "주석", "pt-BR": "Anotar" },
  reorganize: { "zh-CN": "整理", "en-US": "Reorganize", "es-ES": "Reorganizar", "fr-FR": "Réorganiser", "de-DE": "Neu ordnen", "ja-JP": "整理", "ko-KR": "재구성", "pt-BR": "Reorganizar" },
  generate: { "zh-CN": "生成", "en-US": "Generate", "es-ES": "Generar", "fr-FR": "Générer", "de-DE": "Erzeugen", "ja-JP": "生成", "ko-KR": "생성", "pt-BR": "Gerar" },
  apply: { "zh-CN": "修改", "en-US": "Apply", "es-ES": "Aplicar", "fr-FR": "Appliquer", "de-DE": "Ändern", "ja-JP": "適用", "ko-KR": "적용", "pt-BR": "Aplicar" },
  destructive: { "zh-CN": "高风险", "en-US": "Destructive", "es-ES": "Destructivo", "fr-FR": "Destructif", "de-DE": "Destruktiv", "ja-JP": "破壊的", "ko-KR": "파괴적", "pt-BR": "Destrutivo" },
};

type WorkspaceAuthorityPhraseKey =
  | "unknownSource"
  | "unconfigured"
  | "mountedSources"
  | "openWorkspaceFirst"
  | "inspectNext"
  | "annotateNext"
  | "destructiveNext"
  | "applyNext"
  | "generateNext"
  | "reorganizeNext"
  | "confirmBoundaryNext";

const WORKSPACE_AUTHORITY_PHRASES: Record<
  WorkspaceAuthoritySurfaceLanguage,
  Record<WorkspaceAuthorityPhraseKey, string>
> = {
  "zh-CN": {
    unknownSource: "未知来源",
    unconfigured: "未配置",
    mountedSources: "{count} 个挂载来源",
    openWorkspaceFirst: "先打开或连接工作区根目录，再让我读取边界并决定下一步。",
    inspectNext: "先读、搜、预览关键信息，再挑第一条可验证任务。",
    annotateNext: "先把判断写成笔记、计划或证据，再决定要不要动源码。",
    destructiveNext: "先把高风险内容放进 trash 或 checkpoint，再做这一轮最小改动。",
    applyNext: "先做最薄的一次编辑，再立刻验证它是否站得住。",
    generateNext: "先生成最小可用的卡片、摘要或脚本，再检查是否贴合当前任务。",
    reorganizeNext: "先把工作区结构理顺，再把当前任务放进更清晰的目录。",
    confirmBoundaryNext: "先确认边界，再做最小且可验证的动作。",
  },
  "en-US": {
    unknownSource: "Unknown source",
    unconfigured: "Unconfigured",
    mountedSources: "{count} mounted sources",
    openWorkspaceFirst: "Open or connect a workspace root first so I can read the boundary and choose a next step.",
    inspectNext: "Start by reading, searching, and previewing the key material, then pick the first verifiable task.",
    annotateNext: "Write the judgment down as notes, a plan, or evidence first, then decide whether source code should move.",
    destructiveNext: "Move risky content into trash or a checkpoint first, then make the smallest change in this round.",
    applyNext: "Start with the thinnest edit, then verify immediately that it actually holds.",
    generateNext: "Generate the smallest useful card, summary, or script first, then check whether it matches the current task.",
    reorganizeNext: "First reorganize the workspace shape, then place the current task into a clearer folder.",
    confirmBoundaryNext: "Confirm the boundary first, then make the smallest verifiable move.",
  },
  "es-ES": {
    unknownSource: "Origen desconocido",
    unconfigured: "Sin configurar",
    mountedSources: "{count} fuentes montadas",
    openWorkspaceFirst: "Abre o conecta primero una raíz de workspace para que pueda leer el límite y elegir el siguiente paso.",
    inspectNext: "Empieza leyendo, buscando y previsualizando el material clave, luego elige la primera tarea verificable.",
    annotateNext: "Anota primero el juicio como notas, plan o evidencia, y luego decide si hace falta tocar el código fuente.",
    destructiveNext: "Mueve primero el contenido riesgoso a trash o a un checkpoint y luego haz el cambio más pequeño de esta ronda.",
    applyNext: "Empieza con la edición más pequeña y verifica enseguida que realmente se sostiene.",
    generateNext: "Genera primero la tarjeta, el resumen o el script más pequeño que sirva, y luego comprueba si encaja con la tarea actual.",
    reorganizeNext: "Primero ordena la estructura del workspace y luego coloca la tarea actual en una carpeta más clara.",
    confirmBoundaryNext: "Confirma primero el límite y luego haz el movimiento verificable más pequeño.",
  },
  "fr-FR": {
    unknownSource: "Source inconnue",
    unconfigured: "Non configuré",
    mountedSources: "{count} sources montées",
    openWorkspaceFirst: "Ouvrez ou connectez d'abord une racine de workspace pour que je puisse lire la limite et choisir la suite.",
    inspectNext: "Commencez par lire, rechercher et prévisualiser le contenu clé, puis choisissez la première tâche vérifiable.",
    annotateNext: "Notez d'abord le jugement sous forme de notes, plan ou preuves, puis décidez s'il faut toucher au code source.",
    destructiveNext: "Déplacez d'abord le contenu risqué vers trash ou un checkpoint, puis faites le plus petit changement possible pour ce tour.",
    applyNext: "Commencez par la modification la plus fine, puis vérifiez aussitôt qu'elle tient vraiment.",
    generateNext: "Générez d'abord la plus petite carte, le plus petit résumé ou script utile, puis vérifiez s'il correspond à la tâche actuelle.",
    reorganizeNext: "Réorganisez d'abord la forme du workspace, puis placez la tâche actuelle dans un dossier plus clair.",
    confirmBoundaryNext: "Confirmez d'abord la limite, puis faites le plus petit geste vérifiable.",
  },
  "de-DE": {
    unknownSource: "Unbekannte Quelle",
    unconfigured: "Nicht konfiguriert",
    mountedSources: "{count} eingebundene Quellen",
    openWorkspaceFirst: "Öffne oder verbinde zuerst ein Workspace-Stammverzeichnis, damit ich die Grenze lesen und den nächsten Schritt wählen kann.",
    inspectNext: "Beginne mit dem Lesen, Suchen und Anzeigen des wichtigsten Materials und wähle dann die erste überprüfbare Aufgabe.",
    annotateNext: "Halte die Einschätzung zuerst als Notizen, Plan oder Beleg fest und entscheide dann, ob Quellcode bewegt werden soll.",
    destructiveNext: "Verschiebe riskante Inhalte zuerst in den trash oder einen checkpoint und mache dann die kleinste Änderung dieser Runde.",
    applyNext: "Beginne mit der dünnsten Bearbeitung und prüfe sofort, ob sie wirklich trägt.",
    generateNext: "Erzeuge zuerst die kleinste nützliche Karte, Zusammenfassung oder das kleinste Skript und prüfe dann, ob es zur aktuellen Aufgabe passt.",
    reorganizeNext: "Ordne zuerst die Workspace-Struktur neu und lege die aktuelle Aufgabe dann in einen klareren Ordner.",
    confirmBoundaryNext: "Bestätige zuerst die Grenze und mache dann den kleinsten überprüfbaren Schritt.",
  },
  "ja-JP": {
    unknownSource: "不明なソース",
    unconfigured: "未設定",
    mountedSources: "{count} 件のマウント済みソース",
    openWorkspaceFirst: "先にワークスペースのルートを開くか接続してから、境界を読み取って次の手を決めます。",
    inspectNext: "まず重要な資料を読み、検索してプレビューし、最初に検証できるタスクを選びましょう。",
    annotateNext: "まず判断をメモ・計画・根拠として記録し、ソースコードを触るかどうかを決めましょう。",
    destructiveNext: "リスクのある内容は先に trash か checkpoint に逃がし、このラウンドは最小の変更から始めましょう。",
    applyNext: "最小限の編集から始め、すぐにそのまま成り立つか検証しましょう。",
    generateNext: "まずは最小の使えるカード・要約・スクリプトを作り、現在のタスクに合うか確かめましょう。",
    reorganizeNext: "先にワークスペース構成を整えてから、現在のタスクをより分かりやすいフォルダに置きましょう。",
    confirmBoundaryNext: "まず境界を確認し、最小限の検証可能な一手を進めましょう。",
  },
  "ko-KR": {
    unknownSource: "알 수 없는 출처",
    unconfigured: "미설정",
    mountedSources: "{count}개의 마운트된 출처",
    openWorkspaceFirst: "먼저 workspace 루트를 열거나 연결해야 경계를 읽고 다음 단계를 정할 수 있습니다.",
    inspectNext: "먼저 핵심 자료를 읽고 검색하고 미리 본 뒤 첫 번째로 검증 가능한 작업을 고르세요.",
    annotateNext: "먼저 판단을 메모, 계획 또는 근거로 적어 둔 뒤 소스 코드를 수정할지 결정하세요.",
    destructiveNext: "위험한 변경 전에는 먼저 trash나 checkpoint로 옮긴 뒤 이번 라운드의 최소 변경만 진행하세요.",
    applyNext: "가장 작은 수정부터 시작하고 바로 실제로 유지되는지 검증하세요.",
    generateNext: "먼저 가장 작은 유용한 카드, 요약, 스크립트를 만들고, 그것이 현재 작업에 맞는지 확인하세요.",
    reorganizeNext: "먼저 workspace 구조를 정리한 다음 현재 작업을 더 분명한 폴더에 배치하세요.",
    confirmBoundaryNext: "먼저 경계를 확인한 뒤 가장 작고 검증 가능한 움직임을 하세요.",
  },
  "pt-BR": {
    unknownSource: "Origem desconhecida",
    unconfigured: "Não configurado",
    mountedSources: "{count} fontes montadas",
    openWorkspaceFirst: "Abra ou conecte primeiro uma raiz de workspace para que eu possa ler o limite e escolher o próximo passo.",
    inspectNext: "Comece lendo, buscando e visualizando o material principal, depois escolha a primeira tarefa verificável.",
    annotateNext: "Registre primeiro o julgamento como notas, plano ou evidência, e depois decida se o código-fonte precisa mudar.",
    destructiveNext: "Mova primeiro o conteúdo arriscado para trash ou checkpoint e depois faça a menor mudança desta rodada.",
    applyNext: "Comece com a edição mais fina e verifique imediatamente se ela realmente se sustenta.",
    generateNext: "Gere primeiro o menor cartão, resumo ou script útil e depois verifique se ele combina com a tarefa atual.",
    reorganizeNext: "Primeiro reorganize a estrutura do workspace e depois coloque a tarefa atual em uma pasta mais clara.",
    confirmBoundaryNext: "Confirme primeiro o limite e depois faça o menor movimento verificável.",
  },
};

const OPERATION_LABELS: Record<string, Record<WorkspaceAuthoritySurfaceLanguage, string>> = {
  read: { "zh-CN": "读取", "en-US": "Read", "es-ES": "Leer", "fr-FR": "Lire", "de-DE": "Lesen", "ja-JP": "読む", "ko-KR": "읽기", "pt-BR": "Ler" },
  list: { "zh-CN": "列表", "en-US": "List", "es-ES": "Listar", "fr-FR": "Lister", "de-DE": "Auflisten", "ja-JP": "一覧", "ko-KR": "목록", "pt-BR": "Listar" },
  search: { "zh-CN": "搜索", "en-US": "Search", "es-ES": "Buscar", "fr-FR": "Rechercher", "de-DE": "Suchen", "ja-JP": "検索", "ko-KR": "검색", "pt-BR": "Buscar" },
  index: { "zh-CN": "索引", "en-US": "Index", "es-ES": "Indexar", "fr-FR": "Indexer", "de-DE": "Indizieren", "ja-JP": "索引", "ko-KR": "색인", "pt-BR": "Indexar" },
  preview: { "zh-CN": "预览", "en-US": "Preview", "es-ES": "Vista previa", "fr-FR": "Prévisualiser", "de-DE": "Vorschau", "ja-JP": "プレビュー", "ko-KR": "미리 보기", "pt-BR": "Visualizar" },
  summarize: { "zh-CN": "摘要", "en-US": "Summarize", "es-ES": "Resumir", "fr-FR": "Résumer", "de-DE": "Zusammenfassen", "ja-JP": "要約", "ko-KR": "요약", "pt-BR": "Resumir" },
  annotate: { "zh-CN": "批注", "en-US": "Annotate", "es-ES": "Anotar", "fr-FR": "Annoter", "de-DE": "Notieren", "ja-JP": "注記", "ko-KR": "주석", "pt-BR": "Anotar" },
  write: { "zh-CN": "写入", "en-US": "Write", "es-ES": "Escribir", "fr-FR": "Écrire", "de-DE": "Schreiben", "ja-JP": "書き込む", "ko-KR": "쓰기", "pt-BR": "Escrever" },
  modify: { "zh-CN": "修改", "en-US": "Modify", "es-ES": "Modificar", "fr-FR": "Modifier", "de-DE": "Ändern", "ja-JP": "修正", "ko-KR": "수정", "pt-BR": "Modificar" },
  delete: { "zh-CN": "删除", "en-US": "Delete", "es-ES": "Eliminar", "fr-FR": "Supprimer", "de-DE": "Löschen", "ja-JP": "削除", "ko-KR": "삭제", "pt-BR": "Excluir" },
  restore: { "zh-CN": "恢复", "en-US": "Restore", "es-ES": "Restaurar", "fr-FR": "Restaurer", "de-DE": "Wiederherstellen", "ja-JP": "復元", "ko-KR": "복원", "pt-BR": "Restaurar" },
  mkdir: { "zh-CN": "建目录", "en-US": "mkdir", "es-ES": "crear carpeta", "fr-FR": "créer dossier", "de-DE": "Ordner anlegen", "ja-JP": "フォルダ作成", "ko-KR": "폴더 생성", "pt-BR": "criar pasta" },
  move: { "zh-CN": "移动", "en-US": "Move", "es-ES": "Mover", "fr-FR": "Déplacer", "de-DE": "Verschieben", "ja-JP": "移動", "ko-KR": "이동", "pt-BR": "Mover" },
  rename: { "zh-CN": "重命名", "en-US": "Rename", "es-ES": "Renombrar", "fr-FR": "Renommer", "de-DE": "Umbenennen", "ja-JP": "名前変更", "ko-KR": "이름 변경", "pt-BR": "Renomear" },
  generate: { "zh-CN": "生成", "en-US": "Generate", "es-ES": "Generar", "fr-FR": "Générer", "de-DE": "Erzeugen", "ja-JP": "生成", "ko-KR": "생성", "pt-BR": "Gerar" },
};

function workspaceAuthorityPhrase(
  language: WorkspaceAuthoritySurfaceLanguage,
  key: WorkspaceAuthorityPhraseKey,
): string {
  return WORKSPACE_AUTHORITY_PHRASES[language]?.[key] ?? WORKSPACE_AUTHORITY_PHRASES["en-US"][key];
}

function localizeOperation(operation: string, language: WorkspaceAuthoritySurfaceLanguage): string {
  return OPERATION_LABELS[operation]?.[language] ?? OPERATION_LABELS[operation]?.["en-US"] ?? operation;
}

function normalizePermissionLevelToken(value: string | null | undefined): PermissionLevel | undefined {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return PERMISSION_LEVELS.find((level) => level === normalized)
    ?? PERMISSION_LEVELS.find((level) => normalized.includes(level));
}

function formatPermissionBadge(
  permissionLabel: string | null | undefined,
  permissionLevel: string | null | undefined,
  allowedOperations: string[],
  language: WorkspaceAuthoritySurfaceLanguage,
): string {
  const level =
    normalizePermissionLevelToken(permissionLevel) ?? normalizePermissionLevelToken(permissionLabel);
  if (level) {
    return getPermissionLabel(level, language);
  }
  const localizedOperations = normalizeOperations(allowedOperations)
    .slice(0, language === "zh-CN" ? 2 : 3)
    .map((operation) => localizeOperation(operation, language))
    .filter(Boolean);
  if (localizedOperations.length > 0) {
    return localizedOperations.join(" / ");
  }
  return permissionLabel || permissionLevel || workspaceAuthorityPhrase(language, "unconfigured");
}

function getPermissionLabel(
  level: PermissionLevel,
  language: WorkspaceAuthoritySurfaceLanguage,
): string {
  return LOCALIZED_PERMISSION_LEVEL_LABELS[level][language];
}

interface WorkspaceAuthoritySurfaceInput {
  activeWorkspaceRoot?: string | null;
  rootUri?: string | null;
  workspaceRootFallback?: string | null;
  authoritySource?: string | null;
  remoteName?: string | null;
  authorityMode?: string | null;
  permissionLevel?: string | null;
  permissionLabel?: string | null;
  allowedOperations?: string[] | null;
  mountedSources?: string[] | null;
  mountPoints?: string[] | null;
  ledgerEntryCount?: number | null;
  checkpointCount?: number | null;
  trashRoot?: string | null;
  trashRootFallback?: string | null;
  nextSafeAction?: string | null;
  enabledPermissions?: PermissionLevel[] | null;
}

interface WorkspaceAuthoritySummaryView {
  hasWorkspaceRoot: boolean;
  root: string;
  rootDetail: string;
  source: string;
  sourceDetail: string;
  permission: string;
  permissionDetail: string;
  authorityMode: string;
  allowedOperations: string[];
  allowedOperationsText: string;
  mountedSources: string[];
  mountedSourceCount: number;
  mountedSourcesText: string;
  mountedSourcesDetail: string;
  ledgerEntryCount: number;
  checkpointCount: number;
  countsText: string;
  trashRoot: string;
  trashDetail: string;
  nextSafeAction: string;
  summaryText: string;
}

function normalizeText(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function joinParts(parts: Array<string | null | undefined>): string {
  return parts.filter((part): part is string => Boolean(part && part.trim())).join(" · ");
}

function normalizeUniqueStrings(
  items: string[] | null | undefined,
  caseInsensitive = false,
): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of items ?? []) {
    const value = normalizeText(item);
    const key = caseInsensitive ? value.toLowerCase() : value;
    if (!value || seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push(value);
  }
  return normalized;
}

const normalizeOperations = (items: string[] | null | undefined): string[] =>
  normalizeUniqueStrings(items, false);

const normalizeMountedSources = (items: string[] | null | undefined): string[] =>
  normalizeUniqueStrings(items, true);

function inferAllowedOperationsFromAuthority(
  input: WorkspaceAuthoritySurfaceInput | null | undefined,
): string[] {
  const signal = [input?.permissionLabel, input?.permissionLevel]
    .map((part) => normalizeText(part).toLowerCase())
    .filter(Boolean)
    .join(" ")
    .replace(/[_/\\-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!signal) {
    return [];
  }
  if (/destructive|delete|trash|restore/.test(signal)) {
    return ["delete", "restore"];
  }
  if (/write|modify|apply/.test(signal)) {
    return ["read", "write", "modify"];
  }
  if (/generate|create|draft/.test(signal)) {
    return ["generate"];
  }
  if (/mkdir|move|rename|reorganize|organize/.test(signal)) {
    return ["mkdir", "move", "rename"];
  }
  if (/annotate|note|plan|evidence/.test(signal)) {
    return ["annotate"];
  }
  if (/inspect|read|list|search|index|preview|summarize/.test(signal)) {
    return ["read", "list", "search", "index", "preview", "summarize"];
  }
  return [];
}

function resolveAllowedOperations(
  input: WorkspaceAuthoritySurfaceInput | null | undefined,
  allowedOperations: string[],
): string[] {
  return allowedOperations.length > 0 ? allowedOperations : inferAllowedOperationsFromAuthority(input);
}

function deriveNextSafeAction(
  input: WorkspaceAuthoritySurfaceInput | null | undefined,
  allowedOperations: string[],
  root: string,
  language: WorkspaceAuthoritySurfaceLanguage,
): string {
  if (!root) {
    return workspaceAuthorityPhrase(language, "openWorkspaceFirst");
  }
  const permissionLabel = normalizeText(input?.permissionLabel).toLowerCase();
  const permissionLevel = normalizeText(input?.permissionLevel).toLowerCase();
  const resolved = resolveAllowedOperations(input, allowedOperations);
  const hasAny = (...operations: string[]) => operations.some((op) => resolved.includes(op));
  const hasMutatingOrHigher = hasAny("mkdir", "move", "rename", "generate", "write", "modify", "delete", "restore");

  if (!hasAny("annotate", "mkdir", "move", "rename", "generate", "write", "modify", "delete", "restore") ||
      permissionLevel === "inspect" || permissionLabel.includes("inspect")) {
    return workspaceAuthorityPhrase(language, "inspectNext");
  }
  if ((hasAny("annotate") && !hasMutatingOrHigher) || permissionLevel === "annotate" || permissionLabel.includes("annotate")) {
    return workspaceAuthorityPhrase(language, "annotateNext");
  }
  if (hasAny("delete", "restore") || permissionLevel === "destructive" || permissionLabel.includes("trash") || permissionLabel.includes("delete")) {
    return workspaceAuthorityPhrase(language, "destructiveNext");
  }
  if (hasAny("write", "modify") || permissionLevel === "apply" || /write|modify|apply/.test(permissionLabel)) {
    return workspaceAuthorityPhrase(language, "applyNext");
  }
  if (hasAny("generate") || permissionLevel === "generate" || permissionLabel.includes("generate")) {
    return workspaceAuthorityPhrase(language, "generateNext");
  }
  if (hasAny("mkdir", "move", "rename") || permissionLevel === "reorganize" || /mkdir|move|rename/.test(permissionLabel)) {
    return workspaceAuthorityPhrase(language, "reorganizeNext");
  }
  return workspaceAuthorityPhrase(language, "confirmBoundaryNext");
}

export function describeWorkspaceAuthoritySummary(
  input: WorkspaceAuthoritySurfaceInput | null | undefined,
  language: WorkspaceAuthoritySurfaceLanguage,
): WorkspaceAuthoritySummaryView {
  const activeWorkspaceRoot = normalizeText(input?.activeWorkspaceRoot);
  const rootUri = normalizeText(input?.rootUri);
  const workspaceRootFallback = normalizeText(input?.workspaceRootFallback);
  const authoritySource = normalizeText(input?.authoritySource);
  const remoteName = normalizeText(input?.remoteName);
  const authorityMode = normalizeText(input?.authorityMode);
  const permissionLevel = normalizeText(input?.permissionLevel);
  const permissionLabel = normalizeText(input?.permissionLabel);
  const allowedOperations = normalizeOperations(input?.allowedOperations);
  const mountedSources = normalizeMountedSources([...(input?.mountedSources ?? []), ...(input?.mountPoints ?? [])]);
  const ledgerEntryCount = input?.ledgerEntryCount ?? 0;
  const checkpointCount = input?.checkpointCount ?? 0;
  const trash = normalizeText(input?.trashRoot) || normalizeText(input?.trashRootFallback);
  const nextSafeActionOverride = normalizeText(input?.nextSafeAction);
  const root = activeWorkspaceRoot || rootUri || workspaceRootFallback;
  const resolvedAllowedOperations = root ? resolveAllowedOperations(input, allowedOperations) : allowedOperations;
  const source =
    authoritySource || (root ? "workspace_authority_service" : "") || remoteName || workspaceAuthorityPhrase(language, "unknownSource");
  const permission = formatPermissionBadge(permissionLabel, permissionLevel, resolvedAllowedOperations, language);
  const mountedSourcesText = mountedSources.length > 0
    ? workspaceAuthorityPhrase(language, "mountedSources").replace("{count}", String(mountedSources.length))
    : "";

  return {
    hasWorkspaceRoot: Boolean(root),
    root,
    rootDetail: joinParts([
      rootUri && rootUri !== root ? `rootUri: ${rootUri}` : null,
      source ? `source: ${source}` : null,
      remoteName && remoteName !== source ? `remote: ${remoteName}` : null,
    ]),
    source,
    sourceDetail: joinParts([
      authoritySource && authoritySource !== source ? `authoritySource: ${authoritySource}` : null,
      remoteName ? `remote: ${remoteName}` : null,
      authorityMode ? `mode: ${authorityMode}` : null,
    ]),
    permission,
    permissionDetail: authorityMode || permissionLevel || "",
    authorityMode,
    allowedOperations: resolvedAllowedOperations,
    allowedOperationsText: resolvedAllowedOperations.length > 0
      ? resolvedAllowedOperations.slice(0, 6).map((operation) => localizeOperation(operation, language)).join(" / ")
      : "",
    mountedSources,
    mountedSourceCount: mountedSources.length,
    mountedSourcesText,
    mountedSourcesDetail: mountedSources.join(" | "),
    ledgerEntryCount,
    checkpointCount,
    countsText: `${ledgerEntryCount} / ${checkpointCount}`,
    trashRoot: trash,
    trashDetail: trash ? `trash: ${trash}` : "",
    nextSafeAction: nextSafeActionOverride || deriveNextSafeAction(input, resolvedAllowedOperations, root, language),
    summaryText: joinParts([root, permission, source]),
  };
}

export function canConverseBeforeAdmission(status: string | undefined, payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const request = payload as Record<string, unknown>;
  const hasImages = Array.isArray(request.attachments) && request.attachments.length > 0;
  if ((typeof request.text !== "string" || !request.text.trim()) && !hasImages) return false;
  if (request.formalPlanMutation === true) return false;
  if (request.intent === "plan" || request.intent === "task") return false;
  if (request.resourceComposerIntent && typeof request.resourceComposerIntent === "object") {
    const mode = (request.resourceComposerIntent as Record<string, unknown>).mode;
    if (mode === "download" || mode === "organize" || mode === "cards") return false;
  }
  if (status === "managed") return true;
  if (request.goalMode === true) return false;
  if (request.activeView === "resources" && !hasImages) {
    return !/(?:保存|存下|落盘|写入|记录)(?:到|进|至|为|成|这|该|此)?(?:资料库|文件|笔记|本地|磁盘)|\b(?:save|persist|record|write)\b.{0,24}\b(?:to\s+(?:disk|file|library|notes?)|this\s+(?:note|file|resource)|it\s+down)\b/iu.test(learnerActionText(typeof request.text === "string" ? request.text : ""));
  }
  return true;
}
