/**
 * §十五: coach-domain inline copy tables migrated verbatim from their
 * components (AgentActivityStrip-era helpers excluded — they live in the
 * per-domain segment files). The zh-CN/en-US locale keys are the record
 * shape each table historically used; see the source components for usage.
 */

import type { ComposerLanguage } from "../../types";

export const composerAddCopy: Record<ComposerLanguage, { heading: string; attachment: string; skills: string }> = {
  "zh-CN": { heading: "添加", attachment: "附件", skills: "技能" },
  "en-US": { heading: "Add", attachment: "Attachment", skills: "Skills" },
  "es-ES": { heading: "Añadir", attachment: "Archivo adjunto", skills: "Habilidades" },
  "fr-FR": { heading: "Ajouter", attachment: "Pièce jointe", skills: "Compétences" },
  "de-DE": { heading: "Hinzufügen", attachment: "Anhang", skills: "Fähigkeiten" },
  "ja-JP": { heading: "追加", attachment: "添付ファイル", skills: "スキル" },
  "ko-KR": { heading: "추가", attachment: "첨부 파일", skills: "스킬" },
  "pt-BR": { heading: "Adicionar", attachment: "Anexo", skills: "Habilidades" },
};

/** Goal mode: one small goal, the learner does the work and is taught by doing. */
export const GOAL_MODE_COPY: Record<
  ComposerLanguage,
  {
    enter: string;
    setGoal: string;
    exit: string;
    placeholder: string;
    hint: string;
    mastery: string;
    inProgress: string;
    waiting: string;
    paused: string;
    pause: string;
    resume: string;
    clear: string;
    expand: string;
  }
> = {
  "zh-CN": {
    enter: "目标模式",
    setGoal: "设为目标",
    exit: "退出目标模式",
    placeholder: "想快速学会什么？例如：用 with 正确加锁",
    hint: "目标模式：你先动手，教练按你的结果纠偏。",
    mastery: "完成标准：做对 → 讲清为什么 → 迁移到一个小变化",
    inProgress: "进行中的目标",
    waiting: "等待你说出目标",
    paused: "已暂停",
    pause: "暂停目标",
    resume: "继续目标",
    clear: "结束目标",
    expand: "展开目标详情",
  },
  "en-US": {
    enter: "Goal mode",
    setGoal: "Set as goal",
    exit: "Exit goal mode",
    placeholder: "What do you want to be able to do? e.g. lock correctly with `with`",
    hint: "Goal mode: you do the work; the coach corrects from your result.",
    mastery: "Done = do it → explain why → handle one small variation",
    inProgress: "Active goal",
    waiting: "Waiting for your goal",
    paused: "Paused",
    pause: "Pause goal",
    resume: "Resume goal",
    clear: "End goal",
    expand: "Show goal details",
  },
  "es-ES": {
    enter: "Modo objetivo",
    setGoal: "Establecer como objetivo",
    exit: "Salir del modo objetivo",
    placeholder: "¿Qué quieres poder hacer? p. ej., bloquear con `with`",
    hint: "Modo objetivo: tú haces el trabajo; el entrenador corrige desde tu resultado.",
    mastery: "Listo = hacerlo → explicar por qué → resolver una variante pequeña",
    inProgress: "Objetivo activo",
    waiting: "Esperando tu objetivo",
    paused: "En pausa",
    pause: "Pausar objetivo",
    resume: "Reanudar objetivo",
    clear: "Finalizar objetivo",
    expand: "Ver detalles del objetivo",
  },
  "fr-FR": {
    enter: "Mode objectif",
    setGoal: "Définir comme objectif",
    exit: "Quitter le mode objectif",
    placeholder: "Que voulez-vous savoir faire ? ex. verrouiller avec `with`",
    hint: "Mode objectif : vous faites le travail ; le coach corrige à partir de votre résultat.",
    mastery: "Terminé = le faire → expliquer pourquoi → gérer une petite variante",
    inProgress: "Objectif actif",
    waiting: "En attente de votre objectif",
    paused: "En pause",
    pause: "Mettre l'objectif en pause",
    resume: "Reprendre l'objectif",
    clear: "Terminer l'objectif",
    expand: "Afficher les détails de l'objectif",
  },
  "de-DE": {
    enter: "Zielmodus",
    setGoal: "Als Ziel setzen",
    exit: "Zielmodus verlassen",
    placeholder: "Was möchtest du können? z. B. korrekt mit `with` sperren",
    hint: "Zielmodus: Du machst die Arbeit; der Coach korrigiert anhand deines Ergebnisses.",
    mastery: "Fertig = selbst tun → begründen → eine kleine Variante lösen",
    inProgress: "Aktives Ziel",
    waiting: "Warte auf dein Ziel",
    paused: "Pausiert",
    pause: "Ziel pausieren",
    resume: "Ziel fortsetzen",
    clear: "Ziel beenden",
    expand: "Zieldetails anzeigen",
  },
  "ja-JP": {
    enter: "目標モード",
    setGoal: "目標にする",
    exit: "目標モードを終了",
    placeholder: "できるようになりたいことは？例：`with` で正しくロックする",
    hint: "目標モード：まず自分で手を動かし、結果に基づいてコーチが直します。",
    mastery: "完了 = できる → 理由を説明 → 小さな応用を解く",
    inProgress: "進行中の目標",
    waiting: "目標の入力を待っています",
    paused: "一時停止中",
    pause: "目標を一時停止",
    resume: "目標を再開",
    clear: "目標を終了",
    expand: "目標の詳細を表示",
  },
  "ko-KR": {
    enter: "목표 모드",
    setGoal: "목표로 설정",
    exit: "목표 모드 종료",
    placeholder: "무엇을 할 수 있게 되고 싶나요? 예: `with`로 올바르게 잠금",
    hint: "목표 모드: 직접 해보고, 결과를 바탕으로 코치가 교정합니다.",
    mastery: "완료 = 직접 하기 → 이유 설명 → 작은 변형 해결",
    inProgress: "진행 중인 목표",
    waiting: "목표를 기다리는 중",
    paused: "일시 중지됨",
    pause: "목표 일시 중지",
    resume: "목표 재개",
    clear: "목표 종료",
    expand: "목표 세부정보 표시",
  },
  "pt-BR": {
    enter: "Modo meta",
    setGoal: "Definir como meta",
    exit: "Sair do modo meta",
    placeholder: "O que você quer conseguir fazer? ex.: bloquear com `with`",
    hint: "Modo meta: você faz o trabalho; o treinador corrige a partir do seu resultado.",
    mastery: "Concluído = fazer → explicar por quê → resolver uma pequena variação",
    inProgress: "Meta ativa",
    waiting: "Aguardando sua meta",
    paused: "Pausada",
    pause: "Pausar meta",
    resume: "Retomar meta",
    clear: "Encerrar meta",
    expand: "Ver detalhes da meta",
  },
};

export const COACH_WORKING_LABELS: Record<ComposerLanguage, string> = {
  "zh-CN": "工作中",
  "en-US": "Working",
  "es-ES": "Trabajando",
  "fr-FR": "En cours",
  "de-DE": "Arbeitet",
  "ja-JP": "作業中",
  "ko-KR": "작업 중",
  "pt-BR": "Trabalhando",
};

export const COACH_PIPELINE_PHASES: Record<
  ComposerLanguage,
  { understand: string; gather: string; compose: string }
> = {
  "zh-CN": { understand: "理解与推演", gather: "查阅资料", compose: "组织回复" },
  "en-US": { understand: "Understanding", gather: "Inspecting context", compose: "Drafting reply" },
  "es-ES": { understand: "Comprendiendo", gather: "Revisando contexto", compose: "Redactando respuesta" },
  "fr-FR": { understand: "Analyse", gather: "Vérification du contexte", compose: "Rédaction" },
  "de-DE": { understand: "Verstehen", gather: "Kontext prüfen", compose: "Antwort formulieren" },
  "ja-JP": { understand: "理解と推論", gather: "コンテキスト確認", compose: "回答を作成" },
  "ko-KR": { understand: "이해 및 추론", gather: "컨텍스트 확인", compose: "답변 작성" },
  "pt-BR": { understand: "Compreensão", gather: "Verificando contexto", compose: "Redigindo resposta" },
};

export const HISTORY_COPY: Record<
  ComposerLanguage,
  Record<
    | "title"
    | "newChat"
    | "refresh"
    | "search"
    | "untitled"
    | "messages"
    | "loading"
    | "error"
    | "empty"
    | "noMatches"
    | "current"
    | "today"
    | "yesterday"
    | "last7"
    | "earlier"
    | "rename"
    | "renamePlaceholder"
    | "saveRename"
    | "cancelRename"
    | "exportMarkdown"
    | "exportPdf"
    | "deleteSession"
    | "confirmDelete"
    | "cancelDelete",
    string
  >
> = {
  "zh-CN": {
    "title": "历史会话",
    "newChat": "+ 新对话",
    "refresh": "刷新会话列表",
    "search": "搜索会话",
    "untitled": "未命名会话",
    "messages": "{n} 条消息",
    "loading": "正在读取会话…",
    "error": "暂时读不到会话，稍后再试。",
    "empty": "还没有历史会话。新的对话会出现在这里。",
    "noMatches": "没有匹配的会话。",
    "current": "当前会话",
    "today": "今天",
    "yesterday": "昨天",
    "last7": "过去 7 天",
    "earlier": "更早",
    "rename": "重命名会话",
    "renamePlaceholder": "输入会话标题",
    "saveRename": "保存名称",
    "cancelRename": "取消重命名",
    "exportMarkdown": "导出为 Markdown",
    "exportPdf": "导出为 PDF",
    "deleteSession": "删除会话",
    "confirmDelete": "确认删除",
    "cancelDelete": "取消",
  },
  "en-US": {
    "title": "Conversations",
    "newChat": "+ New chat",
    "refresh": "Refresh conversation list",
    "search": "Search chats",
    "untitled": "Untitled conversation",
    "messages": "{n} messages",
    "loading": "Loading conversations…",
    "error": "Couldn’t load conversations. Try again.",
    "empty": "No past conversations yet. New chats will appear here.",
    "noMatches": "No matching conversations.",
    "current": "Current",
    "today": "Today",
    "yesterday": "Yesterday",
    "last7": "Last 7 Days",
    "earlier": "Earlier",
    "rename": "Rename conversation",
    "renamePlaceholder": "Conversation title",
    "saveRename": "Save title",
    "cancelRename": "Cancel rename",
    "exportMarkdown": "Export as Markdown",
    "exportPdf": "Export as PDF",
    "deleteSession": "Delete conversation",
    "confirmDelete": "Delete",
    "cancelDelete": "Cancel",
  },
  "es-ES": {
    "title": "Conversaciones",
    "newChat": "+ Nuevo chat",
    "refresh": "Actualizar conversaciones",
    "search": "Buscar chats",
    "untitled": "Conversación sin título",
    "messages": "{n} mensajes",
    "loading": "Cargando conversaciones…",
    "error": "No se pudieron cargar las conversaciones. Inténtalo de nuevo.",
    "empty": "Todavía no hay conversaciones anteriores.",
    "noMatches": "No hay conversaciones coincidentes.",
    "current": "Actual",
    "today": "Hoy",
    "yesterday": "Ayer",
    "last7": "Últimos 7 días",
    "earlier": "Anterior",
    "rename": "Renombrar conversación",
    "renamePlaceholder": "Título de la conversación",
    "saveRename": "Guardar título",
    "cancelRename": "Cancelar cambio de nombre",
    "exportMarkdown": "Exportar como Markdown",
    "exportPdf": "Exportar como PDF",
    "deleteSession": "Eliminar conversación",
    "confirmDelete": "Eliminar",
    "cancelDelete": "Cancelar",
  },
  "fr-FR": {
    "title": "Conversations",
    "newChat": "+ Nouvelle discussion",
    "refresh": "Actualiser les conversations",
    "search": "Rechercher des discussions",
    "untitled": "Conversation sans titre",
    "messages": "{n} messages",
    "loading": "Chargement des conversations…",
    "error": "Impossible de charger les conversations. Réessayez.",
    "empty": "Aucune conversation précédente.",
    "noMatches": "Aucune conversation correspondante.",
    "current": "Actuelle",
    "today": "Aujourd’hui",
    "yesterday": "Hier",
    "last7": "7 derniers jours",
    "earlier": "Plus anciennes",
    "rename": "Renommer la conversation",
    "renamePlaceholder": "Titre de la conversation",
    "saveRename": "Enregistrer le titre",
    "cancelRename": "Annuler le renommage",
    "exportMarkdown": "Exporter en Markdown",
    "exportPdf": "Exporter en PDF",
    "deleteSession": "Supprimer la conversation",
    "confirmDelete": "Supprimer",
    "cancelDelete": "Annuler",
  },
  "de-DE": {
    "title": "Unterhaltungen",
    "newChat": "+ Neuer Chat",
    "refresh": "Unterhaltungen aktualisieren",
    "search": "Chats suchen",
    "untitled": "Unbenannte Unterhaltung",
    "messages": "{n} Nachrichten",
    "loading": "Unterhaltungen werden geladen…",
    "error": "Unterhaltungen konnten nicht geladen werden. Erneut versuchen.",
    "empty": "Noch keine früheren Unterhaltungen.",
    "noMatches": "Keine passenden Unterhaltungen.",
    "current": "Aktuell",
    "today": "Heute",
    "yesterday": "Gestern",
    "last7": "Letzte 7 Tage",
    "earlier": "Früher",
    "rename": "Unterhaltung umbenennen",
    "renamePlaceholder": "Titel der Unterhaltung",
    "saveRename": "Titel speichern",
    "cancelRename": "Umbenennen abbrechen",
    "exportMarkdown": "Als Markdown exportieren",
    "exportPdf": "Als PDF exportieren",
    "deleteSession": "Unterhaltung löschen",
    "confirmDelete": "Löschen",
    "cancelDelete": "Abbrechen",
  },
  "ja-JP": {
    "title": "会話履歴",
    "newChat": "+ 新しい対話",
    "refresh": "会話一覧を更新",
    "search": "会話を検索",
    "untitled": "無題の会話",
    "messages": "{n} 件のメッセージ",
    "loading": "会話を読み込み中…",
    "error": "会話を読み込めません。再試行してください。",
    "empty": "過去の会話はまだありません。",
    "noMatches": "一致する会話はありません。",
    "current": "現在の会話",
    "today": "今日",
    "yesterday": "昨日",
    "last7": "過去7日間",
    "earlier": "それ以前",
    "rename": "会話名を変更",
    "renamePlaceholder": "会話タイトル",
    "saveRename": "タイトルを保存",
    "cancelRename": "名前変更をキャンセル",
    "exportMarkdown": "Markdown で書き出す",
    "exportPdf": "PDF で書き出す",
    "deleteSession": "会話を削除",
    "confirmDelete": "削除する",
    "cancelDelete": "キャンセル",
  },
  "ko-KR": {
    "title": "대화 기록",
    "newChat": "+ 새 대화",
    "refresh": "대화 목록 새로고침",
    "search": "대화 검색",
    "untitled": "제목 없는 대화",
    "messages": "메시지 {n}개",
    "loading": "대화 불러오는 중…",
    "error": "대화를 불러올 수 없습니다. 다시 시도하세요.",
    "empty": "이전 대화가 없습니다.",
    "noMatches": "일치하는 대화가 없습니다.",
    "current": "현재 대화",
    "today": "오늘",
    "yesterday": "어제",
    "last7": "최근 7일",
    "earlier": "이전",
    "rename": "대화 이름 바꾸기",
    "renamePlaceholder": "대화 제목",
    "saveRename": "제목 저장",
    "cancelRename": "이름 바꾸기 취소",
    "exportMarkdown": "Markdown으로 내보내기",
    "exportPdf": "PDF로 내보내기",
    "deleteSession": "대화 삭제",
    "confirmDelete": "삭제",
    "cancelDelete": "취소",
  },
  "pt-BR": {
    "title": "Conversas",
    "newChat": "+ Nova conversa",
    "refresh": "Atualizar conversas",
    "search": "Buscar conversas",
    "untitled": "Conversa sem título",
    "messages": "{n} mensagens",
    "loading": "Carregando conversas…",
    "error": "Não foi possível carregar as conversas. Tente novamente.",
    "empty": "Ainda não há conversas anteriores.",
    "noMatches": "Nenhuma conversa correspondente.",
    "current": "Atual",
    "today": "Hoje",
    "yesterday": "Ontem",
    "last7": "Últimos 7 dias",
    "earlier": "Anteriores",
    "rename": "Renomear conversa",
    "renamePlaceholder": "Título da conversa",
    "saveRename": "Salvar título",
    "cancelRename": "Cancelar renomeação",
    "exportMarkdown": "Exportar como Markdown",
    "exportPdf": "Exportar como PDF",
    "deleteSession": "Excluir conversa",
    "confirmDelete": "Excluir",
    "cancelDelete": "Cancelar",
  }
};

export const THINKING_INTENSITY_COPY: Record<
  ComposerLanguage,
  {
    heading: string;
    auto: string;
    disabled: string;
    low: string;
    medium: string;
    high: string;
    xhigh: string;
  }
> = {
  "zh-CN": { heading: "思考强度", auto: "自动", disabled: "关闭", low: "低", medium: "中", high: "高", xhigh: "极高" },
  "en-US": { heading: "Thinking", auto: "Auto", disabled: "Off", low: "Low", medium: "Med", high: "High", xhigh: "XHigh" },
  "es-ES": { heading: "Razonamiento", auto: "Auto", disabled: "No", low: "Bajo", medium: "Medio", high: "Alto", xhigh: "Máx" },
  "fr-FR": { heading: "Réflexion", auto: "Auto", disabled: "Désactivé", low: "Bas", medium: "Moyen", high: "Haut", xhigh: "Max" },
  "de-DE": { heading: "Denktiefe", auto: "Auto", disabled: "Aus", low: "Niedrig", medium: "Mittel", high: "Hoch", xhigh: "Max" },
  "ja-JP": { heading: "思考強度", auto: "自動", disabled: "オフ", low: "低", medium: "中", high: "高", xhigh: "最高" },
  "ko-KR": { heading: "사고 강도", auto: "자동", disabled: "끄기", low: "낮음", medium: "보통", high: "높음", xhigh: "최고" },
  "pt-BR": { heading: "Raciocínio", auto: "Auto", disabled: "Desativado", low: "Baixo", medium: "Médio", high: "Alto", xhigh: "Máx" },
};

export const CONTEXT_RING_COPY: Record<
  ComposerLanguage,
  {
    realWithLimit: string;
    realNoLimit: string;
    cachedHit: string;
    outputTokens: string;
  }
> = {
  "zh-CN": {
    realWithLimit: "本轮上下文 {u} / {l}（{p}%）",
    realNoLimit: "本轮上下文 {u} tokens",
    cachedHit: "缓存命中 {c}",
    outputTokens: "输出 {o}",
  },
  "en-US": {
    realWithLimit: "Context {u} / {l} ({p}%)",
    realNoLimit: "Context {u} tokens",
    cachedHit: "{c} cached",
    outputTokens: "{o} output",
  },
  "es-ES": {
    realWithLimit: "Contexto {u} / {l} ({p}%)",
    realNoLimit: "Contexto {u} tokens",
    cachedHit: "{c} en caché",
    outputTokens: "{o} salida",
  },
  "fr-FR": {
    realWithLimit: "Contexte {u} / {l} ({p}%)",
    realNoLimit: "Contexte {u} tokens",
    cachedHit: "{c} en cache",
    outputTokens: "{o} sortie",
  },
  "de-DE": {
    realWithLimit: "Kontext {u} / {l} ({p}%)",
    realNoLimit: "Kontext {u} Tokens",
    cachedHit: "{c} im Cache",
    outputTokens: "{o} Ausgabe",
  },
  "ja-JP": {
    realWithLimit: "コンテキスト {u} / {l}（{p}%）",
    realNoLimit: "コンテキスト {u} トークン",
    cachedHit: "キャッシュ {c}",
    outputTokens: "出力 {o}",
  },
  "ko-KR": {
    realWithLimit: "컨텍스트 {u} / {l} ({p}%)",
    realNoLimit: "컨텍스트 {u} 토큰",
    cachedHit: "캐시 {c}",
    outputTokens: "출력 {o}",
  },
  "pt-BR": {
    realWithLimit: "Contexto {u} / {l} ({p}%)",
    realNoLimit: "Contexto {u} tokens",
    cachedHit: "{c} em cache",
    outputTokens: "{o} saída",
  },
};

export const workspaceAuthoritySummaryCopy: Record<
  ComposerLanguage,
  {
    unconfigured: string;
    unknownSource: string;
    eyebrow: string;
    lede: string;
    root: string;
    source: string;
    ledger: string;
    mountedSources: string;
    trash: string;
    nextSafeMove: string;
  }
> = {
  "zh-CN": {
    unconfigured: "未配置",
    unknownSource: "未知来源",
    eyebrow: "工作区边界",
    lede: "显式打开的工作区根目录，就是读取、修改和整理的边界。",
    root: "根目录",
    source: "来源",
    ledger: "台账 / 检查点",
    mountedSources: "挂载来源",
    trash: "回收站",
    nextSafeMove: "下一步安全动作",
  },
  "en-US": {
    unconfigured: "Unconfigured",
    unknownSource: "Unknown source",
    eyebrow: "Workspace boundary",
    lede: "The explicitly opened workspace root is the boundary for reads, edits, and reorganization.",
    root: "Root",
    source: "Source",
    ledger: "Ledger / checkpoints",
    mountedSources: "Mounted sources",
    trash: "Trash",
    nextSafeMove: "Next safe move",
  },
  "es-ES": {
    unconfigured: "Sin configurar",
    unknownSource: "Origen desconocido",
    eyebrow: "Límite del workspace",
    lede: "La raíz del workspace abierta de forma explícita marca el límite para leer, editar y reorganizar.",
    root: "Raíz",
    source: "Origen",
    ledger: "Registro / checkpoints",
    mountedSources: "Fuentes montadas",
    trash: "Papelera",
    nextSafeMove: "Siguiente movimiento seguro",
  },
  "fr-FR": {
    unconfigured: "Non configuré",
    unknownSource: "Source inconnue",
    eyebrow: "Limite du workspace",
    lede: "La racine du workspace ouverte explicitement définit la limite pour lire, modifier et réorganiser.",
    root: "Racine",
    source: "Source",
    ledger: "Journal / checkpoints",
    mountedSources: "Sources montées",
    trash: "Corbeille",
    nextSafeMove: "Prochain mouvement sûr",
  },
  "de-DE": {
    unconfigured: "Nicht konfiguriert",
    unknownSource: "Unbekannte Quelle",
    eyebrow: "Workspace-Grenze",
    lede: "Der ausdrücklich geöffnete Workspace-Stamm ist die Grenze für Lesen, Bearbeiten und Neuordnen.",
    root: "Wurzelpfad",
    source: "Quelle",
    ledger: "Protokoll / Checkpoints",
    mountedSources: "Eingebundene Quellen",
    trash: "Papierkorb",
    nextSafeMove: "Nächster sicherer Schritt",
  },
  "ja-JP": {
    unconfigured: "未設定",
    unknownSource: "不明なソース",
    eyebrow: "workspace の境界",
    lede: "明示的に開いた workspace ルートが、読み取り・編集・再整理の境界になります。",
    root: "ルート",
    source: "ソース",
    ledger: "台帳 / チェックポイント",
    mountedSources: "マウント元",
    trash: "ゴミ箱",
    nextSafeMove: "次の安全な一手",
  },
  "ko-KR": {
    unconfigured: "미설정",
    unknownSource: "알 수 없는 출처",
    eyebrow: "workspace 경계",
    lede: "명시적으로 연 workspace 루트가 읽기, 편집, 재구성의 경계입니다.",
    root: "루트",
    source: "출처",
    ledger: "기록 / 체크포인트",
    mountedSources: "마운트된 소스",
    trash: "휴지통",
    nextSafeMove: "다음 안전한 움직임",
  },
  "pt-BR": {
    unconfigured: "Não configurado",
    unknownSource: "Origem desconhecida",
    eyebrow: "Limite do workspace",
    lede: "A raiz do workspace aberta de forma explícita define o limite para leitura, edição e reorganização.",
    root: "Raiz",
    source: "Origem",
    ledger: "Registro / checkpoints",
    mountedSources: "Fontes montadas",
    trash: "Lixeira",
    nextSafeMove: "Próximo movimento seguro",
  },
};

const MAX_STAGED_ATTACHMENTS = 4;

type ComposerLocaleCopy = {
  placeholder: string;
  busyLabel: string;
  accessibilityLabel: string;
  submitLabel: string;
  cancelLabel: string;
  emptySubmitLabel: string;
  blockedSubmitLabel: string;
  attachmentCount: (count: number) => string;
  attachmentCapability: string;
  dropToAttach: string;
  imageUnavailable: string;
  image: string;
  attachImage: string;
  removeAttachment: string;
  clear: string;
  mentionMenu: string;
  mentionResource: string;
  mentionFile: string;
  mentionEmpty: string;
};

export const composerLocaleCopy: Record<ComposerLanguage, ComposerLocaleCopy> = {
  "zh-CN": {
    placeholder: "问教练",
    busyLabel: "教练正在思考",
    accessibilityLabel: "向教练发送消息",
    submitLabel: "发送消息",
    cancelLabel: "取消回复",
    emptySubmitLabel: "输入消息或拖入图片后发送",
    blockedSubmitLabel: "当前无法发送",
    attachmentCount: (count) => `已附加 ${count}/${MAX_STAGED_ATTACHMENTS} 张图片`,
    attachmentCapability: "当前连接暂不支持图片输入。",
    dropToAttach: "松开以附加图片",
    imageUnavailable: "当前连接暂不支持图片输入",
    image: "图片",
    attachImage: "附加图片",
    removeAttachment: "移除附件",
    clear: "清空",
    mentionMenu: "关联资料或文件",
    mentionResource: "资料",
    mentionFile: "文件",
    mentionEmpty: "没有匹配的资料或文件",
  },
  "en-US": {
    placeholder: "Ask the coach",
    busyLabel: "Trainer is thinking",
    accessibilityLabel: "Send a message to the coach",
    submitLabel: "Send message",
    cancelLabel: "Cancel reply",
    emptySubmitLabel: "Write a message or drop an image to send",
    blockedSubmitLabel: "Sending is unavailable",
    attachmentCount: (count) => `${count} of ${MAX_STAGED_ATTACHMENTS} images attached`,
    attachmentCapability: "Image input is not available for this connection yet.",
    dropToAttach: "Drop to attach image",
    imageUnavailable: "Image input is unavailable for this connection",
    image: "image",
    attachImage: "Attach image",
    removeAttachment: "Remove attachment",
    clear: "Clear",
    mentionMenu: "Link a resource or file",
    mentionResource: "Resource",
    mentionFile: "File",
    mentionEmpty: "No matching resource or file",
  },
  "es-ES": {
    placeholder: "Dile al entrenador qué quieres construir o dónde te has atascado.",
    busyLabel: "El entrenador está pensando",
    accessibilityLabel: "Enviar un mensaje al entrenador",
    submitLabel: "Enviar mensaje",
    cancelLabel: "Cancelar respuesta",
    emptySubmitLabel: "Escribe un mensaje o suelta una imagen para enviarlo",
    blockedSubmitLabel: "Ahora no se puede enviar",
    attachmentCount: (count) => `${count} de ${MAX_STAGED_ATTACHMENTS} imágenes adjuntas`,
    attachmentCapability: "Esta conexión todavía no admite imágenes.",
    dropToAttach: "Suelta para adjuntar una imagen",
    imageUnavailable: "Las imágenes no están disponibles para esta conexión",
    image: "imagen",
    attachImage: "Adjuntar imagen",
    removeAttachment: "Quitar archivo adjunto",
    clear: "Limpiar",
    mentionMenu: "Vincular recurso o archivo",
    mentionResource: "Recurso",
    mentionFile: "Archivo",
    mentionEmpty: "No hay recursos ni archivos coincidentes",
  },
  "fr-FR": {
    placeholder: "Dites au coach ce que vous voulez créer ou où vous êtes bloqué.",
    busyLabel: "Le coach réfléchit",
    accessibilityLabel: "Envoyer un message au coach",
    submitLabel: "Envoyer le message",
    cancelLabel: "Annuler la réponse",
    emptySubmitLabel: "Écrivez un message ou déposez une image pour l’envoyer",
    blockedSubmitLabel: "L’envoi est indisponible pour le moment",
    attachmentCount: (count) => `${count}/${MAX_STAGED_ATTACHMENTS} images jointes`,
    attachmentCapability: "Cette connexion ne prend pas encore en charge les images.",
    dropToAttach: "Déposez pour joindre une image",
    imageUnavailable: "Les images ne sont pas disponibles avec cette connexion",
    image: "image",
    attachImage: "Joindre une image",
    removeAttachment: "Retirer la pièce jointe",
    clear: "Effacer",
    mentionMenu: "Lier une ressource ou un fichier",
    mentionResource: "Ressource",
    mentionFile: "Fichier",
    mentionEmpty: "Aucune ressource ou fichier correspondant",
  },
  "de-DE": {
    placeholder: "Sag dem Coach, was du bauen möchtest oder wo du festhängst.",
    busyLabel: "Coach denkt nach",
    accessibilityLabel: "Nachricht an den Coach senden",
    submitLabel: "Nachricht senden",
    cancelLabel: "Antwort abbrechen",
    emptySubmitLabel: "Schreibe eine Nachricht oder ziehe ein Bild hierher, um es zu senden",
    blockedSubmitLabel: "Senden ist derzeit nicht möglich",
    attachmentCount: (count) => `${count} von ${MAX_STAGED_ATTACHMENTS} Bildern angehängt`,
    attachmentCapability: "Diese Verbindung unterstützt noch keine Bildeingaben.",
    dropToAttach: "Loslassen, um ein Bild anzuhängen",
    imageUnavailable: "Bildeingaben sind für diese Verbindung nicht verfügbar",
    image: "Bild",
    attachImage: "Bild anhängen",
    removeAttachment: "Anhang entfernen",
    clear: "Leeren",
    mentionMenu: "Ressource oder Datei verknüpfen",
    mentionResource: "Ressource",
    mentionFile: "Datei",
    mentionEmpty: "Keine passende Ressource oder Datei",
  },
  "ja-JP": {
    placeholder: "作りたいものや、行き詰まっている箇所をコーチに伝えてください。",
    busyLabel: "コーチが考えています",
    accessibilityLabel: "コーチにメッセージを送信",
    submitLabel: "メッセージを送信",
    cancelLabel: "返信をキャンセル",
    emptySubmitLabel: "メッセージを入力するか、画像をドロップして送信",
    blockedSubmitLabel: "現在は送信できません",
    attachmentCount: (count) => `${count}/${MAX_STAGED_ATTACHMENTS} 枚の画像を添付済み`,
    attachmentCapability: "この接続ではまだ画像を入力できません。",
    dropToAttach: "画像をドロップして添付",
    imageUnavailable: "この接続では画像を入力できません",
    image: "画像",
    attachImage: "画像を添付",
    removeAttachment: "添付を削除",
    clear: "消去",
    mentionMenu: "資料またはファイルを関連付け",
    mentionResource: "資料",
    mentionFile: "ファイル",
    mentionEmpty: "一致する資料またはファイルがありません",
  },
  "ko-KR": {
    placeholder: "만들고 싶은 것 또는 막힌 지점을 코치에게 알려 주세요.",
    busyLabel: "코치가 생각 중입니다",
    accessibilityLabel: "코치에게 메시지 보내기",
    submitLabel: "메시지 보내기",
    cancelLabel: "답변 취소",
    emptySubmitLabel: "메시지를 입력하거나 이미지를 놓아 보내세요",
    blockedSubmitLabel: "현재 보낼 수 없습니다",
    attachmentCount: (count) => `${count}/${MAX_STAGED_ATTACHMENTS}개 이미지 첨부됨`,
    attachmentCapability: "이 연결에서는 아직 이미지를 입력할 수 없습니다.",
    dropToAttach: "이미지를 놓아 첨부",
    imageUnavailable: "이 연결에서는 이미지 입력을 사용할 수 없습니다",
    image: "이미지",
    attachImage: "이미지 첨부",
    removeAttachment: "첨부 파일 제거",
    clear: "지우기",
    mentionMenu: "자료 또는 파일 연결",
    mentionResource: "자료",
    mentionFile: "파일",
    mentionEmpty: "일치하는 자료나 파일이 없습니다",
  },
  "pt-BR": {
    placeholder: "Diga ao coach o que você quer criar ou onde está com dificuldade.",
    busyLabel: "O coach está pensando",
    accessibilityLabel: "Enviar uma mensagem ao coach",
    submitLabel: "Enviar mensagem",
    cancelLabel: "Cancelar resposta",
    emptySubmitLabel: "Escreva uma mensagem ou solte uma imagem para enviar",
    blockedSubmitLabel: "Não é possível enviar agora",
    attachmentCount: (count) => `${count}/${MAX_STAGED_ATTACHMENTS} imagens anexadas`,
    attachmentCapability: "Esta conexão ainda não aceita imagens.",
    dropToAttach: "Solte para anexar uma imagem",
    imageUnavailable: "As imagens não estão disponíveis nesta conexão",
    image: "imagem",
    attachImage: "Anexar imagem",
    removeAttachment: "Remover anexo",
    clear: "Limpar",
    mentionMenu: "Vincular recurso ou arquivo",
    mentionResource: "Recurso",
    mentionFile: "Arquivo",
    mentionEmpty: "Nenhum recurso ou arquivo correspondente",
  },
};
