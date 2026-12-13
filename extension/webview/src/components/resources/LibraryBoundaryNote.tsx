import type { ComposerLanguage } from "../../lib/types";

interface ResourceSurfaceCopy {
  boundaryNote: string;
  captureActiveTab: string;
  attachHint: string;
  attachedCount: string;
  noneAttached: string;
  statusReady: string;
  statusIndexing: string;
  statusNeedsRefresh: string;
}

export const RESOURCE_SURFACE_COPY: Record<ComposerLanguage, ResourceSurfaceCopy> = {
  "zh-CN": {
    boundaryNote: "项目代码保持只读 · 资料库供教练整理笔记与学习资料，删除后可在回收站恢复。",
    captureActiveTab: "采集当前网页",
    attachHint: "点击资料即可附带或取消附带到当前提问。",
    attachedCount: "当前提问已附带 {n} 份资料",
    noneAttached: "暂未附带资料（点击下方可选择）",
    statusReady: "就绪",
    statusIndexing: "索引中",
    statusNeedsRefresh: "需更新",
  },
  "en-US": {
    boundaryNote: "Project files stay read-only · Study library is where Coach organizes notes and materials, with trash recovery.",
    captureActiveTab: "Capture current page",
    attachHint: "Click any material below to attach or detach it for this message.",
    attachedCount: "{n} attached to this message",
    noneAttached: "None attached yet (pick below)",
    statusReady: "Ready",
    statusIndexing: "Indexing",
    statusNeedsRefresh: "Needs refresh",
  },
  "es-ES": {
    boundaryNote: "Los archivos del proyecto son de solo lectura · La biblioteca guarda notas y materiales del tutor con papelera recuperable.",
    captureActiveTab: "Capturar página actual",
    attachHint: "Haz clic en un material para adjuntarlo o quitarlo de este mensaje.",
    attachedCount: "{n} adjuntos en este mensaje",
    noneAttached: "Sin adjuntos aún (elige abajo)",
    statusReady: "Listo",
    statusIndexing: "Indexando",
    statusNeedsRefresh: "Requiere actualización",
  },
  "fr-FR": {
    boundaryNote: "Les fichiers du projet restent en lecture seule · La bibliothèque organise notes et ressources avec corbeille récupérable.",
    captureActiveTab: "Capturer la page actuelle",
    attachHint: "Cliquez sur une ressource pour la joindre ou la retirer de ce message.",
    attachedCount: "{n} joint(s) à ce message",
    noneAttached: "Aucune ressource jointe (choisissez ci-dessous)",
    statusReady: "Prêt",
    statusIndexing: "Indexation",
    statusNeedsRefresh: "À actualiser",
  },
  "de-DE": {
    boundaryNote: "Projektdateien bleiben schreibgeschützt · In der Bibliothek verwaltet der Coach Notizen und Materialien mit Papierkorb.",
    captureActiveTab: "Aktuelle Seite erfassen",
    attachHint: "Klicke ein Material an, um es an diese Nachricht anzuhängen oder zu entfernen.",
    attachedCount: "{n} an diese Nachricht angehängt",
    noneAttached: "Noch nichts angehängt (unten wählen)",
    statusReady: "Bereit",
    statusIndexing: "Wird indiziert",
    statusNeedsRefresh: "Aktualisierung nötig",
  },
  "ja-JP": {
    boundaryNote: "プロジェクトコードは読み取り専用 · 資料ライブラリでコーチがノートや学習資料を整理し、ゴミ箱から復元できます。",
    captureActiveTab: "現在のページを保存",
    attachHint: "下の資料をクリックして、この質問への添付を切り替えられます。",
    attachedCount: "この質問に {n} 件の資料を添付中",
    noneAttached: "未添付（下から選択できます）",
    statusReady: "準備完了",
    statusIndexing: "索引中",
    statusNeedsRefresh: "更新が必要",
  },
  "ko-KR": {
    boundaryNote: "프로젝트 파일은 읽기 전용으로 유지됩니다 · 자료실에서 코치가 노트와 학습 자료를 정리하며 휴지통 복구를 지원합니다.",
    captureActiveTab: "현재 페이지 저장",
    attachHint: "아래 자료를 클릭해 이번 질문에 첨부하거나 해제하세요.",
    attachedCount: "이번 질문에 자료 {n}개 첨부됨",
    noneAttached: "첨부된 자료 없음 (아래에서 선택)",
    statusReady: "준비됨",
    statusIndexing: "색인 중",
    statusNeedsRefresh: "새로고침 필요",
  },
  "pt-BR": {
    boundaryNote: "Os arquivos do projeto ficam somente leitura · A biblioteca guarda notas e materiais do tutor com recuperação na lixeira.",
    captureActiveTab: "Capturar página atual",
    attachHint: "Clique em um material abaixo para anexá-lo ou removê-lo desta mensagem.",
    attachedCount: "{n} anexado(s) a esta mensagem",
    noneAttached: "Nenhum anexo ainda (escolha abaixo)",
    statusReady: "Pronto",
    statusIndexing: "Indexando",
    statusNeedsRefresh: "Precisa atualizar",
  },
};

export function resourceSurfaceCopy(language: ComposerLanguage): ResourceSurfaceCopy {
  return RESOURCE_SURFACE_COPY[language] ?? RESOURCE_SURFACE_COPY["en-US"];
}

export function localizeResourceChipStatus(
  status: string | undefined,
  language: ComposerLanguage,
): string {
  const copy = resourceSurfaceCopy(language);
  const key = (status ?? "").trim().toLowerCase();
  if (!key) {
    return "";
  }
  if (key === "ready" || key === "indexed" || key === "synced") {
    return copy.statusReady;
  }
  if (key === "pending" || key === "indexing" || key === "processing" || key === "queued") {
    return copy.statusIndexing;
  }
  if (key === "stale" || key === "needs_refresh" || key === "outdated") {
    return copy.statusNeedsRefresh;
  }
  return status ?? "";
}

export function LibraryBoundaryNote({ language }: { language: ComposerLanguage }) {
  const copy = resourceSurfaceCopy(language);
  return (
    <p className="resources-boundary-note" data-testid="resources-boundary-note">
      {copy.boundaryNote}
    </p>
  );
}
