import { useEffect, useId, useRef, useState } from "react";
import { useModalFocus } from "../../lib/modalFocus";
import type { ComposerLanguage,SidePanelProjectsPayload } from "../../lib/types";

/**
 * Copy for the browser side panel's project chip. Kept beside the component
 * like the composer's own tables: eight languages, placeholders intact.
 */
const PROJECT_CHIP_COPY: Record<
  ComposerLanguage,
  {
    /** Name shown when no project is known yet. */
    noProject: string;
    /** A locked project whose window has not been seen yet. */
    lockedProject: string;
    locked: string;
    focused: string;
    current: string;
    follow: string;
    followHint: string;
    offline: string;
    needsPairing: string;
    openInVsCode: string;
    listHeading: string;
    noWindows: string;
  }
> = {
  "zh-CN": {
    noProject: "尚未选择项目",
    lockedProject: "已锁定的项目",
    locked: "已锁定",
    focused: "聚焦中",
    current: "当前",
    follow: "跟随获得焦点的 VS Code 窗口",
    followHint: "面板会自动跟随获得焦点的 VS Code 窗口；选择一个项目即可锁定。",
    offline: "Trainer 未运行。在 VS Code 中打开 Trainer 后会自动连接。",
    needsPairing: "需要先在 VS Code 中完成一次配对。",
    openInVsCode: "在 VS Code 中打开 Trainer",
    listHeading: "打开中的 Trainer 项目",
    noWindows: "没有正在运行的 Trainer 窗口。",
  },
  "en-US": {
    noProject: "No project yet",
    lockedProject: "Locked project",
    locked: "Locked",
    focused: "Focused",
    current: "Current",
    follow: "Follow the focused VS Code window",
    followHint: "The panel follows the VS Code window you focused last. Pick a project to lock it.",
    offline: "Trainer is not running. It connects by itself once Trainer opens in VS Code.",
    needsPairing: "Pair with Trainer in VS Code once.",
    openInVsCode: "Open Trainer in VS Code",
    listHeading: "Open Trainer projects",
    noWindows: "No Trainer window is running.",
  },
  "es-ES": {
    noProject: "Aún sin proyecto",
    lockedProject: "Proyecto fijado",
    locked: "Bloqueado",
    focused: "En foco",
    current: "Actual",
    follow: "Seguir la ventana de VS Code con el foco",
    followHint: "El panel sigue la ventana de VS Code en la que estuviste por última vez. Elige un proyecto para fijarlo.",
    offline: "Trainer no está en ejecución. Se conectará solo cuando abras Trainer en VS Code.",
    needsPairing: "Empareja con Trainer en VS Code una vez.",
    openInVsCode: "Abrir Trainer en VS Code",
    listHeading: "Proyectos de Trainer abiertos",
    noWindows: "No hay ninguna ventana de Trainer en ejecución.",
  },
  "fr-FR": {
    noProject: "Aucun projet pour l’instant",
    lockedProject: "Projet verrouillé",
    locked: "Verrouillé",
    focused: "Actif",
    current: "Actuel",
    follow: "Suivre la fenêtre VS Code active",
    followHint: "Le panneau suit la dernière fenêtre VS Code utilisée. Choisissez un projet pour le verrouiller.",
    offline: "Trainer n’est pas démarré. Il se connecte dès que Trainer s’ouvre dans VS Code.",
    needsPairing: "Associez Trainer dans VS Code une seule fois.",
    openInVsCode: "Ouvrir Trainer dans VS Code",
    listHeading: "Projets Trainer ouverts",
    noWindows: "Aucune fenêtre Trainer n’est ouverte.",
  },
  "de-DE": {
    noProject: "Noch kein Projekt",
    lockedProject: "Festgelegtes Projekt",
    locked: "Festgelegt",
    focused: "Im Fokus",
    current: "Aktuell",
    follow: "Dem fokussierten VS-Code-Fenster folgen",
    followHint: "Das Panel folgt dem zuletzt fokussierten VS-Code-Fenster. Wähle ein Projekt, um es festzulegen.",
    offline: "Trainer läuft nicht. Es verbindet sich von selbst, sobald Trainer in VS Code geöffnet ist.",
    needsPairing: "Trainer einmal in VS Code koppeln.",
    openInVsCode: "Trainer in VS Code öffnen",
    listHeading: "Offene Trainer-Projekte",
    noWindows: "Kein Trainer-Fenster ist geöffnet.",
  },
  "ja-JP": {
    noProject: "プロジェクト未選択",
    lockedProject: "ロック中のプロジェクト",
    locked: "ロック中",
    focused: "フォーカス中",
    current: "現在",
    follow: "フォーカス中の VS Code ウィンドウに従う",
    followHint: "パネルは最後にフォーカスした VS Code ウィンドウに従います。プロジェクトを選ぶと固定されます。",
    offline: "Trainer が起動していません。VS Code で Trainer を開くと自動的に接続します。",
    needsPairing: "VS Code で Trainer と一度ペアリングしてください。",
    openInVsCode: "VS Code で Trainer を開く",
    listHeading: "開いている Trainer プロジェクト",
    noWindows: "実行中の Trainer ウィンドウはありません。",
  },
  "ko-KR": {
    noProject: "아직 프로젝트 없음",
    lockedProject: "고정된 프로젝트",
    locked: "고정됨",
    focused: "포커스 중",
    current: "현재",
    follow: "포커스된 VS Code 창 따라가기",
    followHint: "패널은 마지막으로 포커스한 VS Code 창을 따라갑니다. 프로젝트를 선택하면 고정됩니다.",
    offline: "Trainer가 실행 중이 아닙니다. VS Code에서 Trainer를 열면 자동으로 연결됩니다.",
    needsPairing: "VS Code에서 Trainer와 한 번 페어링하세요.",
    openInVsCode: "VS Code에서 Trainer 열기",
    listHeading: "열린 Trainer 프로젝트",
    noWindows: "실행 중인 Trainer 창이 없습니다.",
  },
  "pt-BR": {
    noProject: "Nenhum projeto ainda",
    lockedProject: "Projeto fixado",
    locked: "Fixado",
    focused: "Em foco",
    current: "Atual",
    follow: "Seguir a janela do VS Code em foco",
    followHint: "O painel segue a última janela do VS Code usada. Escolha um projeto para fixá-lo.",
    offline: "O Trainer não está em execução. Ele se conecta sozinho quando o Trainer abre no VS Code.",
    needsPairing: "Emparelhe com o Trainer no VS Code uma vez.",
    openInVsCode: "Abrir o Trainer no VS Code",
    listHeading: "Projetos do Trainer abertos",
    noWindows: "Nenhuma janela do Trainer está em execução.",
  },
};

const PERSONAL_LABEL: Record<ComposerLanguage, string> = {
  "zh-CN": "个人学习", "en-US": "Personal study", "fr-FR": "Étude personnelle",
  "es-ES": "Estudio personal", "de-DE": "Persönliches Lernen", "ja-JP": "個人学習",
  "ko-KR": "개인 학습", "pt-BR": "Estudo pessoal",
};

const MODE_BADGE_COPY: Record<
  ComposerLanguage,
  { standalone: string; standaloneHint: string; offlineTag: string }
> = {
  "zh-CN": { standalone: "独立", standaloneHint: "独立模式：在浏览器中直接运行，无需打开 VS Code。", offlineTag: "离线" },
  "en-US": { standalone: "Standalone", standaloneHint: "Standalone mode: runs locally without VS Code.", offlineTag: "Offline" },
  "es-ES": { standalone: "Local", standaloneHint: "Modo independiente: funciona en local sin VS Code.", offlineTag: "Sin conexión" },
  "fr-FR": { standalone: "Autonome", standaloneHint: "Mode autonome : fonctionne localement sans VS Code.", offlineTag: "Hors ligne" },
  "de-DE": { standalone: "Eigenständig", standaloneHint: "Eigenständiger Modus: läuft lokal ohne VS Code.", offlineTag: "Offline" },
  "ja-JP": { standalone: "単体", standaloneHint: "スタンドアロンモード：VS Code なしでローカル動作します。", offlineTag: "オフライン" },
  "ko-KR": { standalone: "독립", standaloneHint: "독립 모드: VS Code 없이 로컬에서 실행됩니다.", offlineTag: "오프라인" },
  "pt-BR": { standalone: "Local", standaloneHint: "Modo independente: funciona localmente sem o VS Code.", offlineTag: "Offline" },
};

interface SidePanelProjectChipProps {
  language: ComposerLanguage;
  status: SidePanelProjectsPayload;
  /** Ask the host which Trainer windows are open right now. */
  onRequestProjects: () => void;
  /** Lock to a project; "" goes back to following the focused window. */
  onPinProject: (workspaceId: string) => void;
  onOpenInVsCode: () => void;
}

/**
 * The browser side panel's target project, in the header's identity row: a
 * name with a reachability dot. Opened, it lists the Trainer windows that are
 * up so the learner can switch or lock, and says plainly what is wrong when
 * nothing is reachable.
 */
export function SidePanelProjectChip({ language, status, onRequestProjects, onPinProject, onOpenInVsCode }: SidePanelProjectChipProps) {
  const copy = PROJECT_CHIP_COPY[language];
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const locked = Boolean(status.pinnedWorkspaceId);
  const label = status.workspaceName || (locked ? copy.lockedProject : copy.noProject);
  const projects = status.projects ?? [];
  const reachable = status.connection === "connected";

  // Looked up each time the list opens; a stable ref keeps a fresh list from
  // depending on how the parent passes its callback.
  const requestRef = useRef(onRequestProjects);
  requestRef.current = onRequestProjects;
  useEffect(() => {
    if (open) requestRef.current();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  // The popover is a dialog: opening it moves focus inside, Tab stays inside,
  // Escape closes it, and closing hands focus back to the chip that opened it.
  useModalFocus({
    containerRef: popoverRef,
    active: open,
    onEscape: () => setOpen(false),
  });

  const modeBadge = MODE_BADGE_COPY[language] ?? MODE_BADGE_COPY["en-US"];

  if (status.workspaceId === "trainer-browser-personal") {
    const isPersonalOffline = status.connection === "offline";
    return (
      <span
        className="side-panel-project__chip"
        role="status"
        data-connection={status.connection}
        data-testid="trainer-side-panel-personal"
        title={isPersonalOffline ? copy.offline : modeBadge.standaloneHint}
      >
        <span className="side-panel-project__dot" aria-hidden="true" />
        <span className="side-panel-project__name">{PERSONAL_LABEL[language]}</span>
        <span className="side-panel-project__lock side-panel-project__mode-tag">
          {isPersonalOffline ? modeBadge.offlineTag : modeBadge.standalone}
        </span>
      </span>
    );
  }

  const statusLine = status.connection === "offline"
    ? copy.offline
    : status.connection === "needs-pairing"
      ? copy.needsPairing
      : "";

  return (
    <div className="side-panel-project" ref={rootRef} data-testid="trainer-side-panel-project">
      <button
        type="button"
        className="side-panel-project__chip"
        data-connection={status.connection}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        title={statusLine || label}
        data-testid="trainer-side-panel-project-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="side-panel-project__dot" aria-hidden="true" />
        <span className="side-panel-project__name">{label}</span>
        {locked ? (
          <span className="side-panel-project__lock">{copy.locked}</span>
        ) : status.connection === "offline" ? (
          <span className="side-panel-project__lock side-panel-project__mode-tag">{modeBadge.offlineTag}</span>
        ) : null}
        <span className="side-panel-project__caret" aria-hidden="true" />
      </button>
      {open ? (
        <div
          className="side-panel-project__popover"
          id={popoverId}
          ref={popoverRef}
          tabIndex={-1}
          role="dialog"
          aria-label={copy.listHeading}
        >
          {statusLine ? (
            <p className="side-panel-project__status" role="status" data-testid="trainer-side-panel-project-status">
              {statusLine}
            </p>
          ) : null}
          {reachable && projects.length === 0 ? (
            <p className="side-panel-project__hint">{copy.noWindows}</p>
          ) : null}
          {projects.length > 0 ? (
            <ul className="side-panel-project__list">
              {projects.map((project) => {
                const active = project.workspaceId === status.workspaceId;
                const isLocked = project.workspaceId === status.pinnedWorkspaceId;
                return (
                  <li key={project.workspaceId}>
                    <button
                      type="button"
                      className="side-panel-project__row"
                      aria-pressed={isLocked}
                      data-active={active ? "true" : undefined}
                      data-testid="trainer-side-panel-project-option"
                      onClick={() => {
                        onPinProject(project.workspaceId);
                        setOpen(false);
                      }}
                    >
                      <span className="side-panel-project__row-name">{project.workspaceName}</span>
                      {active ? <span className="side-panel-project__tag">{copy.current}</span> : null}
                      {project.focused ? <span className="side-panel-project__tag">{copy.focused}</span> : null}
                      {isLocked ? <span className="side-panel-project__tag">{copy.locked}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {/* Unpinning is the panel's own: it must be possible when the locked
              project's window has closed — then the status line above says
              so — not only while that project is reachable. */}
          {locked ? (
            <button
              type="button"
              className="side-panel-project__follow"
              data-testid="trainer-side-panel-project-unlock"
              onClick={() => {
                onPinProject("");
                setOpen(false);
              }}
            >
              {copy.follow}
            </button>
          ) : reachable && !statusLine ? (
            <p className="side-panel-project__hint">{copy.followHint}</p>
          ) : null}
          {statusLine ? (
            <button type="button" className="side-panel-project__follow" onClick={onOpenInVsCode}>
              {copy.openInVsCode}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
