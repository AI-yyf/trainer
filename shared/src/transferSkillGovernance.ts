/** Fail-closed transferable-skill promotion after multi-scene evidence.
 * A scene is a distinct project/workspace. One project success is never global mastery.
 */
import { isComposerLanguage, type ComposerLanguage } from "./types";

type TransferSkillState = "project_only" | "awaiting_second_scene" | "transferable";

export type TransferSkillStateRecord = {
  concept: string;
  state: TransferSkillState;
  sceneCount: number;
  workspaceIds: string[];
  sceneKeys: string[];
  why: string;
  next: string;
};

type TransferSkillCopy = {
  why: string;
  next: string;
  label: string;
};

/** One state's copy in one language. `{concept}` is the concept name. */
type TransferSkillConceptCopy = {
  label: string;
  whyWithConcept: string;
  why: string;
  next: string;
};

type TransferSkillProjectCopy = {
  label: string;
  why: string;
  next: string;
};

type TransferSkillCopyTable = {
  transferable: TransferSkillConceptCopy;
  awaitingSecondScene: TransferSkillConceptCopy;
  projectOnly: TransferSkillProjectCopy;
};

const TRANSFER_SKILL_COPY: Record<ComposerLanguage, TransferSkillCopyTable> = {
  "zh-CN": {
    transferable: {
      label: "可迁移",
      whyWithConcept: "「{concept}」已在多个场景得到验证。",
      why: "这项能力已在多个场景得到验证。",
      next: "安排复习，或在新挑战里再应用一次。",
    },
    awaitingSecondScene: {
      label: "仍属当前项目",
      whyWithConcept: "「{concept}」目前只在这个项目里验证过。",
      why: "这次成功只停在当前项目。",
      next: "再到另一个工作区验证，才能记为可迁移能力。",
    },
    projectOnly: {
      label: "项目内证据",
      why: "这条证据留在当前项目。",
      next: "继续在这里做；全局迁移需要第二个场景。",
    },
  },
  "en-US": {
    transferable: {
      label: "Transferable",
      whyWithConcept: "\"{concept}\" has evidence in more than one scene.",
      why: "This skill has evidence in more than one scene.",
      next: "Schedule a review, or apply it in a new challenge.",
    },
    awaitingSecondScene: {
      label: "Project-scoped",
      whyWithConcept: "\"{concept}\" is verified in this project only.",
      why: "This success stays in the current project.",
      next: "Confirm it in another workspace before treating it as transferable.",
    },
    projectOnly: {
      label: "Project evidence",
      why: "This evidence stays in the current project.",
      next: "Keep working here; global transfer needs a second scene.",
    },
  },
  "es-ES": {
    transferable: {
      label: "Transferible",
      whyWithConcept: "\"{concept}\" tiene evidencia en más de un escenario.",
      why: "Esta habilidad tiene evidencia en más de un escenario.",
      next: "Programa un repaso o aplícala en un reto nuevo.",
    },
    awaitingSecondScene: {
      label: "Limitado al proyecto",
      whyWithConcept: "\"{concept}\" está verificado solo en este proyecto.",
      why: "Este éxito se queda en el proyecto actual.",
      next: "Confírmalo en otro espacio de trabajo antes de tratarlo como transferible.",
    },
    projectOnly: {
      label: "Evidencia del proyecto",
      why: "Esta evidencia se queda en el proyecto actual.",
      next: "Sigue trabajando aquí; la transferencia global necesita un segundo escenario.",
    },
  },
  "fr-FR": {
    transferable: {
      label: "Transférable",
      whyWithConcept: "« {concept} » a été validé dans plus d'une scène.",
      why: "Cette compétence a été validée dans plus d'une scène.",
      next: "Planifiez une révision ou appliquez-la dans un nouveau défi.",
    },
    awaitingSecondScene: {
      label: "Limité au projet",
      whyWithConcept: "« {concept} » n'est validé que dans ce projet.",
      why: "Cette réussite reste dans le projet actuel.",
      next: "Confirmez-la dans un autre espace de travail avant de la considérer transférable.",
    },
    projectOnly: {
      label: "Preuve du projet",
      why: "Cette preuve reste dans le projet actuel.",
      next: "Continuez ici ; le transfert global demande une deuxième scène.",
    },
  },
  "de-DE": {
    transferable: {
      label: "Übertragbar",
      whyWithConcept: "„{concept}“ ist in mehr als einem Szenario belegt.",
      why: "Diese Fähigkeit ist in mehr als einem Szenario belegt.",
      next: "Plane eine Wiederholung oder wende sie in einer neuen Aufgabe an.",
    },
    awaitingSecondScene: {
      label: "Nur im Projekt",
      whyWithConcept: "„{concept}“ ist nur in diesem Projekt bestätigt.",
      why: "Dieser Erfolg bleibt im aktuellen Projekt.",
      next: "Bestätige ihn in einem anderen Arbeitsbereich, bevor du ihn als übertragbar behandelst.",
    },
    projectOnly: {
      label: "Projektbeleg",
      why: "Dieser Beleg bleibt im aktuellen Projekt.",
      next: "Arbeite hier weiter; globaler Transfer braucht ein zweites Szenario.",
    },
  },
  "ja-JP": {
    transferable: {
      label: "移行可能",
      whyWithConcept: "「{concept}」は複数のシーンで検証されています。",
      why: "この能力は複数のシーンで検証されています。",
      next: "復習を予定するか、新しい課題で一度試してください。",
    },
    awaitingSecondScene: {
      label: "プロジェクト内のみ",
      whyWithConcept: "「{concept}」は現時点でこのプロジェクトでのみ検証されています。",
      why: "この成功は現在のプロジェクトに留まります。",
      next: "別のワークスペースでも検証してから、移行可能な能力として扱ってください。",
    },
    projectOnly: {
      label: "プロジェクト内の証拠",
      why: "この証拠は現在のプロジェクトに留まります。",
      next: "ここで続けてください。全体への移行には第二个のシーンが必要です。",
    },
  },
  "ko-KR": {
    transferable: {
      label: "전환 가능",
      whyWithConcept: "「{concept}」은 여러 장면에서 검증되었습니다.",
      why: "이 능력은 여러 장면에서 검증되었습니다.",
      next: "복습을 예약하거나 새로운 과제에 한 번 적용하세요.",
    },
    awaitingSecondScene: {
      label: "프로젝트 한정",
      whyWithConcept: "「{concept}」은 현재 프로젝트에서만 검증되었습니다.",
      why: "이번 성공은 현재 프로젝트에 머무릅니다.",
      next: "다른 작업 공간에서도 확인한 뒤 전환 가능한 능력으로 다루세요.",
    },
    projectOnly: {
      label: "프로젝트 증거",
      why: "이 증거는 현재 프로젝트에 머무릅니다.",
      next: "여기서 계속하세요. 전체 전환에는 두 번째 장면이 필요합니다.",
    },
  },
  "pt-BR": {
    transferable: {
      label: "Transferível",
      whyWithConcept: "\"{concept}\" tem evidências em mais de um cenário.",
      why: "Esta habilidade tem evidências em mais de um cenário.",
      next: "Agende uma revisão ou aplique-a em um novo desafio.",
    },
    awaitingSecondScene: {
      label: "Limitado ao projeto",
      whyWithConcept: "\"{concept}\" foi verificado somente neste projeto.",
      why: "Este sucesso fica no projeto atual.",
      next: "Confirme em outro espaço de trabalho antes de tratar como transferível.",
    },
    projectOnly: {
      label: "Evidência do projeto",
      why: "Esta evidência fica no projeto atual.",
      next: "Continue aqui; a transferência global precisa de um segundo cenário.",
    },
  },
};

function transferSkillCopyFor(language?: string): TransferSkillCopyTable {
  if (isComposerLanguage(language)) {
    return TRANSFER_SKILL_COPY[language];
  }
  return TRANSFER_SKILL_COPY["en-US"];
}

export const DEFAULT_TRANSFER_SCENE_KEY = "default";

const STATES = new Set<TransferSkillState>([
  "project_only",
  "awaiting_second_scene",
  "transferable",
]);

function text(value: string | undefined): string {
  return value?.trim() ?? "";
}

function casefold(value: string | undefined): string {
  return text(value).toLowerCase();
}

function normalizeTransferSkillState(value: string | undefined): TransferSkillState | undefined {
  const normalized = casefold(value).replace(/-/g, "_");
  if (STATES.has(normalized as TransferSkillState)) {
    return normalized as TransferSkillState;
  }
  return undefined;
}

function sceneKeyDependsOnExcludedWorkspace(sceneKey: string, excluded: Set<string>): boolean {
  const key = casefold(sceneKey);
  if (!key) {
    return false;
  }
  if (excluded.has(key)) {
    return true;
  }
  for (const id of excluded) {
    if (key === `workspace:${id}` || key.endsWith(`:${id}`)) {
      return true;
    }
  }
  return false;
}

export function demoteTransferSkillAfterExcludedWorkspaces(
  transfer: TransferSkillStateRecord | undefined,
  excludedWorkspaceIds: readonly string[],
  options?: { language?: string; currentWorkspaceId?: string },
): TransferSkillStateRecord | undefined {
  if (!transfer) {
    return undefined;
  }
  const excluded = new Set(excludedWorkspaceIds.map((item) => casefold(item)).filter(Boolean));
  if (excluded.size === 0) {
    return transfer;
  }
  const remainingWorkspaceIds = transfer.workspaceIds.filter((id) => !excluded.has(casefold(id)));
  const remainingSceneKeys = transfer.sceneKeys.filter(
    (key) => !sceneKeyDependsOnExcludedWorkspace(key, excluded),
  );
  const removedProof =
    remainingWorkspaceIds.length !== transfer.workspaceIds.length ||
    remainingSceneKeys.length !== transfer.sceneKeys.length;
  if (!removedProof) {
    return transfer;
  }
  const currentWorkspaceId = text(options?.currentWorkspaceId);
  const localWorkspaceIds =
    remainingWorkspaceIds.length > 0
      ? remainingWorkspaceIds
      : currentWorkspaceId && !excluded.has(casefold(currentWorkspaceId))
        ? [currentWorkspaceId]
        : [];
  const localSceneKeys =
    remainingSceneKeys.length > 0
      ? remainingSceneKeys
      : localWorkspaceIds.length > 0
        ? [DEFAULT_TRANSFER_SCENE_KEY]
        : [];
  const remainingCount = localWorkspaceIds.length;
  if (remainingCount >= 2 && transfer.state === "transferable") {
    return {
      ...transfer,
      workspaceIds: localWorkspaceIds,
      sceneKeys: localSceneKeys,
      sceneCount: remainingCount,
    };
  }
  const copy = describeTransferSkillState("awaiting_second_scene", transfer.concept, options?.language);
  return {
    ...transfer,
    state: "awaiting_second_scene",
    sceneCount: Math.max(1, Math.min(remainingCount, 1)),
    workspaceIds: localWorkspaceIds,
    sceneKeys: localSceneKeys,
    why: copy.why,
    next: copy.next,
  };
}

export function describeTransferSkillState(
  state: TransferSkillState,
  concept?: string,
  language?: string,
): TransferSkillCopy {
  const copy = transferSkillCopyFor(language);
  const named = text(concept);
  if (state === "transferable") {
    return {
      label: copy.transferable.label,
      why: named
        ? copy.transferable.whyWithConcept.split("{concept}").join(named)
        : copy.transferable.why,
      next: copy.transferable.next,
    };
  }
  if (state === "awaiting_second_scene") {
    return {
      label: copy.awaitingSecondScene.label,
      why: named
        ? copy.awaitingSecondScene.whyWithConcept.split("{concept}").join(named)
        : copy.awaitingSecondScene.why,
      next: copy.awaitingSecondScene.next,
    };
  }
  return {
    label: copy.projectOnly.label,
    why: copy.projectOnly.why,
    next: copy.projectOnly.next,
  };
}

export function normalizeTransferSkillStateRecord(value: unknown): TransferSkillStateRecord | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const state = normalizeTransferSkillState(
    typeof record.state === "string" ? record.state : undefined,
  );
  const concept = text(typeof record.concept === "string" ? record.concept : "");
  if (!state || !concept) {
    return undefined;
  }
  const sceneCountRaw = record.sceneCount ?? record.scene_count;
  const sceneCount = typeof sceneCountRaw === "number" && Number.isFinite(sceneCountRaw) ? sceneCountRaw : 0;
  const workspaceIds = Array.isArray(record.workspaceIds)
    ? record.workspaceIds
    : Array.isArray(record.workspace_ids)
      ? record.workspace_ids
      : [];
  const sceneKeys = Array.isArray(record.sceneKeys)
    ? record.sceneKeys
    : Array.isArray(record.scene_keys)
      ? record.scene_keys
      : [];
  return {
    concept,
    state,
    sceneCount: Math.max(0, Math.floor(sceneCount)),
    workspaceIds: workspaceIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0),
    sceneKeys: sceneKeys.filter((item): item is string => typeof item === "string" && item.trim().length > 0),
    why: text(typeof record.why === "string" ? record.why : ""),
    next: text(typeof record.next === "string" ? record.next : ""),
  };
}

export function applyTransferSkillToCoachOrientation<T extends {
  objectKind?: string;
  state?: string;
  nextStep?: string;
  advancedWhere?: string;
}>(
  orientation: T,
  transfer: TransferSkillStateRecord | undefined,
): T {
  if (!transfer || !orientation.state || orientation.state !== "ready") {
    return orientation;
  }
  const advanced = [orientation.advancedWhere?.trim(), transfer.why].filter(Boolean).join(" · ");
  if (transfer.state === "transferable" && (orientation.objectKind === "conversation" || orientation.objectKind === "plan")) {
    return {
      ...orientation,
      nextStep: transfer.next || orientation.nextStep,
      advancedWhere: advanced,
    };
  }
  if (transfer.state === "awaiting_second_scene" || transfer.state === "transferable") {
    return {
      ...orientation,
      advancedWhere: advanced,
    };
  }
  return orientation;
}
