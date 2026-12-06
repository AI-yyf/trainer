import { applyTransferSkillToCoachOrientation, describeTransferSkillState, type TransferSkillStateRecord } from "./transferSkillGovernance";
import { resolveOrientationLocale, type CoachOrientationState, type OrientationLocale } from "./coachOrientationGovernance";
import type { PlanRuntimeResumeState } from "./workspaceRecoveryGovernance";

interface PlanOrientationCopy {
  learningPlan: string;
  noFormalPlan: string;
  generatePlan: string;
  generateMainline: string;
  continueWithoutPlan: string;
  continueWithoutPlanWhy: string;
  planFirstLook: string;
  planEmpty: string;
  currentPlan: string;
  clearBlocker: string;
  clearBlockerThenReturn: (step: string) => string;
  clearThisBlocker: string;
  planEvidenceBlockers: string;
  frozenPlan: string;
  planFrozen: string;
  unfreeze: string;
  frozenReviewOnly: string;
  planFrozenWhere: string;
  pendingEvidence: (count: number) => string;
  reviewEvidence: string;
  confirmEvidence: (binding: string) => string;
  confirmEvidenceThenStep: string;
  planEvidenceQueue: string;
  waitForStep: string;
  wait: string;
  noAuthoritativeStep: string;
  waitRuntimeStep: string;
  planRuntime: string;
  currentMainlineStep: string;
  continueThisStep: string;
  thenVerify: (method: string) => string;
  finishThenVerify: string;
  planCurrentStep: string;
}

const PLAN_COPY: Record<OrientationLocale, PlanOrientationCopy> = {
  "zh-CN": {
    learningPlan: "学习计划",
    noFormalPlan: "还没有可执行的正式计划。",
    generatePlan: "生成计划",
    generateMainline: "先生成一条主线，再决定当前步骤。",
    continueWithoutPlan: "先不生成计划",
    continueWithoutPlanWhy: "这个工作区已有第一眼下一步，先不要发明计划。",
    planFirstLook: "计划 · 第一眼",
    planEmpty: "计划 · 空状态",
    currentPlan: "当前计划",
    clearBlocker: "处理卡点",
    clearBlockerThenReturn: (step) => `先处理卡点，再回到：${step}`,
    clearThisBlocker: "先处理这个 blocker。",
    planEvidenceBlockers: "计划 · 证据与阻碍",
    frozenPlan: "已锁定计划",
    planFrozen: "正式计划已锁定，对话不会默默改写它。",
    unfreeze: "解除锁定",
    frozenReviewOnly: "锁定期间只核对证据，不改主线。",
    planFrozenWhere: "计划 · 锁定",
    pendingEvidence: (count) => `有 ${count} 条证据还没被采纳，计划尚未改写。`,
    reviewEvidence: "核对证据",
    confirmEvidence: (binding) => `先确认：${binding}`,
    confirmEvidenceThenStep: "先确认证据，再推进当前步骤。",
    planEvidenceQueue: "计划 · 证据队列",
    waitForStep: "等待步骤",
    wait: "等待步骤",
    noAuthoritativeStep: "计划在，但还没有权威的当前步骤。",
    waitRuntimeStep: "等计划运行时写出当前步骤，再继续。",
    planRuntime: "计划 · 运行时",
    currentMainlineStep: "这是当前主线步骤。",
    continueThisStep: "继续这一步",
    thenVerify: (method) => `做完后验证：${method}`,
    finishThenVerify: "完成这一步，再带回验证结果。",
    planCurrentStep: "计划 · 当前步骤",
  },
  "en-US": {
    learningPlan: "Learning plan",
    noFormalPlan: "There is no formal plan to follow yet.",
    generatePlan: "Generate plan",
    generateMainline: "Generate a mainline before choosing the current step.",
    continueWithoutPlan: "Continue without a plan",
    continueWithoutPlanWhy: "This workspace already has a first-look next. Do not invent a plan yet.",
    planFirstLook: "Plan · first look",
    planEmpty: "Plan · empty",
    currentPlan: "Current plan",
    clearBlocker: "Clear blocker",
    clearBlockerThenReturn: (step) => `Clear the blocker, then return to: ${step}`,
    clearThisBlocker: "Clear this blocker first.",
    planEvidenceBlockers: "Plan · evidence and blockers",
    frozenPlan: "Frozen plan",
    planFrozen: "The formal plan is frozen. Chat will not silently rewrite it.",
    unfreeze: "Unfreeze",
    frozenReviewOnly: "While frozen, review evidence without changing the mainline.",
    planFrozenWhere: "Plan · frozen",
    pendingEvidence: (count) => `${count} evidence item(s) are waiting. The plan has not changed.`,
    reviewEvidence: "Review evidence",
    confirmEvidence: (binding) => `Confirm: ${binding}`,
    confirmEvidenceThenStep: "Confirm evidence before moving the current step.",
    planEvidenceQueue: "Plan · evidence queue",
    waitForStep: "Wait",
    wait: "Wait",
    noAuthoritativeStep: "A plan exists, but no authoritative current step is persisted.",
    waitRuntimeStep: "Wait for plan runtime to persist the current step.",
    planRuntime: "Plan · runtime",
    currentMainlineStep: "This is the current mainline step.",
    continueThisStep: "Continue this step",
    thenVerify: (method) => `Then verify: ${method}`,
    finishThenVerify: "Finish this step, then return with verification.",
    planCurrentStep: "Plan · current step",
  },
  "es-ES": {
    learningPlan: "Plan de aprendizaje",
    noFormalPlan: "Aún no hay un plan formal que seguir.",
    generatePlan: "Generar plan",
    generateMainline: "Genera una línea principal antes de elegir el paso actual.",
    continueWithoutPlan: "Continuar sin un plan",
    continueWithoutPlanWhy: "Este espacio ya tiene un siguiente paso del primer vistazo. No inventes un plan todavía.",
    planFirstLook: "Plan · primer vistazo",
    planEmpty: "Plan · vacío",
    currentPlan: "Plan actual",
    clearBlocker: "Quitar bloqueo",
    clearBlockerThenReturn: (step) => `Quita el bloqueo y vuelve a: ${step}`,
    clearThisBlocker: "Quita primero este bloqueo.",
    planEvidenceBlockers: "Plan · evidencia y bloqueos",
    frozenPlan: "Plan bloqueado",
    planFrozen: "El plan formal está bloqueado. El chat no lo reescribe en silencio.",
    unfreeze: "Desbloquear",
    frozenReviewOnly: "Mientras esté bloqueado, revisa evidencia sin cambiar la línea.",
    planFrozenWhere: "Plan · bloqueado",
    pendingEvidence: (count) => `Hay ${count} evidencia(s) en espera. El plan no ha cambiado.`,
    reviewEvidence: "Revisar evidencia",
    confirmEvidence: (binding) => `Confirma: ${binding}`,
    confirmEvidenceThenStep: "Confirma la evidencia antes de avanzar el paso.",
    planEvidenceQueue: "Plan · cola de evidencia",
    waitForStep: "Esperar",
    wait: "Esperar",
    noAuthoritativeStep: "Hay un plan, pero no hay un paso actual persistido.",
    waitRuntimeStep: "Espera a que el runtime del plan persista el paso actual.",
    planRuntime: "Plan · runtime",
    currentMainlineStep: "Este es el paso actual de la línea.",
    continueThisStep: "Continuar este paso",
    thenVerify: (method) => `Luego verifica: ${method}`,
    finishThenVerify: "Termina este paso y vuelve con la verificación.",
    planCurrentStep: "Plan · paso actual",
  },
  "fr-FR": {
    learningPlan: "Plan d'apprentissage",
    noFormalPlan: "Il n'y a pas encore de plan formel à suivre.",
    generatePlan: "Générer le plan",
    generateMainline: "Générez une ligne principale avant de choisir l'étape actuelle.",
    continueWithoutPlan: "Continuer sans plan",
    continueWithoutPlanWhy: "Cet espace a déjà une suite du premier regard. N'inventez pas encore un plan.",
    planFirstLook: "Plan · premier regard",
    planEmpty: "Plan · vide",
    currentPlan: "Plan actuel",
    clearBlocker: "Lever le blocage",
    clearBlockerThenReturn: (step) => `Levez le blocage, puis revenez à : ${step}`,
    clearThisBlocker: "Levez d'abord ce blocage.",
    planEvidenceBlockers: "Plan · preuves et blocages",
    frozenPlan: "Plan figé",
    planFrozen: "Le plan formel est figé. Le chat ne le réécrit pas en silence.",
    unfreeze: "Dégeler",
    frozenReviewOnly: "Tant qu'il est figé, relisez les preuves sans changer la ligne.",
    planFrozenWhere: "Plan · figé",
    pendingEvidence: (count) => `${count} preuve(s) attendent. Le plan n'a pas changé.`,
    reviewEvidence: "Relire les preuves",
    confirmEvidence: (binding) => `Confirmez : ${binding}`,
    confirmEvidenceThenStep: "Confirmez les preuves avant d'avancer l'étape.",
    planEvidenceQueue: "Plan · file de preuves",
    waitForStep: "Attendre",
    wait: "Attendre",
    noAuthoritativeStep: "Un plan existe, mais aucune étape actuelle n'est persistée.",
    waitRuntimeStep: "Attendez que le runtime du plan persiste l'étape actuelle.",
    planRuntime: "Plan · runtime",
    currentMainlineStep: "C'est l'étape actuelle de la ligne.",
    continueThisStep: "Continuer cette étape",
    thenVerify: (method) => `Puis vérifiez : ${method}`,
    finishThenVerify: "Terminez cette étape, puis revenez avec la vérification.",
    planCurrentStep: "Plan · étape actuelle",
  },
  "de-DE": {
    learningPlan: "Lernplan",
    noFormalPlan: "Es gibt noch keinen formalen Plan zum Folgen.",
    generatePlan: "Plan erzeugen",
    generateMainline: "Erzeuge zuerst eine Hauptlinie, dann wähle den aktuellen Schritt.",
    continueWithoutPlan: "Ohne Plan weitermachen",
    continueWithoutPlanWhy: "Dieser Workspace hat schon einen First-Look-Nächsten Schritt. Erfinde noch keinen Plan.",
    planFirstLook: "Plan · erster Blick",
    planEmpty: "Plan · leer",
    currentPlan: "Aktueller Plan",
    clearBlocker: "Blocker räumen",
    clearBlockerThenReturn: (step) => `Räume den Blocker, dann zurück zu: ${step}`,
    clearThisBlocker: "Räume zuerst diesen Blocker.",
    planEvidenceBlockers: "Plan · Evidenz und Blocker",
    frozenPlan: "Gesperrter Plan",
    planFrozen: "Der formale Plan ist gesperrt. Der Chat schreibt ihn nicht still um.",
    unfreeze: "Entsperren",
    frozenReviewOnly: "Solange er gesperrt ist, prüfe Evidenz ohne die Linie zu ändern.",
    planFrozenWhere: "Plan · gesperrt",
    pendingEvidence: (count) => `${count} Evidenzstück(e) warten. Der Plan hat sich nicht geändert.`,
    reviewEvidence: "Evidenz prüfen",
    confirmEvidence: (binding) => `Bestätige: ${binding}`,
    confirmEvidenceThenStep: "Bestätige die Evidenz, bevor der Schritt weitergeht.",
    planEvidenceQueue: "Plan · Evidenzwarteschlange",
    waitForStep: "Warten",
    wait: "Warten",
    noAuthoritativeStep: "Ein Plan existiert, aber kein aktueller Schritt ist gespeichert.",
    waitRuntimeStep: "Warte, bis die Plan-Runtime den aktuellen Schritt speichert.",
    planRuntime: "Plan · Runtime",
    currentMainlineStep: "Das ist der aktuelle Hauptschritt.",
    continueThisStep: "Diesen Schritt fortsetzen",
    thenVerify: (method) => `Dann prüfen: ${method}`,
    finishThenVerify: "Beende diesen Schritt und komm mit der Prüfung zurück.",
    planCurrentStep: "Plan · aktueller Schritt",
  },
  "ja-JP": {
    learningPlan: "学習計画",
    noFormalPlan: "まだ従える正式な計画がありません。",
    generatePlan: "計画を生成",
    generateMainline: "本線を作ってから、現在の手順を決めてください。",
    continueWithoutPlan: "計画を作らず進む",
    continueWithoutPlanWhy: "このワークスペースには第一印象の次の一歩がすでにある。計画を発明しない。",
    planFirstLook: "計画 · 第一印象",
    planEmpty: "計画 · 空",
    currentPlan: "現在の計画",
    clearBlocker: "阻害を解消",
    clearBlockerThenReturn: (step) => `先に阻害を解消し、戻る：${step}`,
    clearThisBlocker: "先にこの阻害を解消してください。",
    planEvidenceBlockers: "計画 · 証拠と阻害",
    frozenPlan: "ロック中の計画",
    planFrozen: "正式計画はロックされています。対話は黙って書き換えません。",
    unfreeze: "ロック解除",
    frozenReviewOnly: "ロック中は証拠だけ確認し、本線は変えません。",
    planFrozenWhere: "計画 · ロック",
    pendingEvidence: (count) => `証拠が ${count} 件まだ未採用です。計画は変わっていません。`,
    reviewEvidence: "証拠を確認",
    confirmEvidence: (binding) => `先に確認：${binding}`,
    confirmEvidenceThenStep: "証拠を確認してから、現在の手順を進めてください。",
    planEvidenceQueue: "計画 · 証拠キュー",
    waitForStep: "待つ",
    wait: "待つ",
    noAuthoritativeStep: "計画はありますが、権威ある現在の手順はまだありません。",
    waitRuntimeStep: "計画ランタイムが現在の手順を書いてから続けてください。",
    planRuntime: "計画 · ランタイム",
    currentMainlineStep: "これが現在の本線手順です。",
    continueThisStep: "この手順を続ける",
    thenVerify: (method) => `終わったら検証：${method}`,
    finishThenVerify: "この手順を終えてから、検証結果を戻してください。",
    planCurrentStep: "計画 · 現在の手順",
  },
  "ko-KR": {
    learningPlan: "학습 계획",
    noFormalPlan: "아직 따를 수 있는 정식 계획이 없습니다.",
    generatePlan: "계획 만들기",
    generateMainline: "본선을 만든 뒤에 현재 단계를 정하세요.",
    continueWithoutPlan: "계획 없이 계속",
    continueWithoutPlanWhy: "이 작업공간에는 이미 첫인상 다음 단계가 있다. 계획을 만들지 마세요.",
    planFirstLook: "계획 · 첫인상",
    planEmpty: "계획 · 비어 있음",
    currentPlan: "현재 계획",
    clearBlocker: "차단 해제",
    clearBlockerThenReturn: (step) => `먼저 차단을 해제한 뒤 돌아가기: ${step}`,
    clearThisBlocker: "먼저 이 차단을 해결하세요.",
    planEvidenceBlockers: "계획 · 증거와 차단",
    frozenPlan: "잠긴 계획",
    planFrozen: "정식 계획이 잠겨 있습니다. 대화가 몰래 바꾸지 않습니다.",
    unfreeze: "잠금 해제",
    frozenReviewOnly: "잠겨 있는 동안 증거만 확인하고 본선은 바꾸지 마세요.",
    planFrozenWhere: "계획 · 잠김",
    pendingEvidence: (count) => `증거 ${count}개가 아직 채택되지 않았습니다. 계획은 바뀌지 않았습니다.`,
    reviewEvidence: "증거 확인",
    confirmEvidence: (binding) => `먼저 확인: ${binding}`,
    confirmEvidenceThenStep: "증거를 확인한 뒤에 현재 단계를 진행하세요.",
    planEvidenceQueue: "계획 · 증거 대기열",
    waitForStep: "기다리기",
    wait: "기다리기",
    noAuthoritativeStep: "계획은 있지만 권위 있는 현재 단계는 아직 없습니다.",
    waitRuntimeStep: "계획 런타임이 현재 단계를 기록할 때까지 기다리세요.",
    planRuntime: "계획 · 런타임",
    currentMainlineStep: "이것이 현재 본선 단계입니다.",
    continueThisStep: "이 단계 이어가기",
    thenVerify: (method) => `끝난 뒤 검증: ${method}`,
    finishThenVerify: "이 단계를 끝낸 뒤 검증 결과를 가져오세요.",
    planCurrentStep: "계획 · 현재 단계",
  },
  "pt-BR": {
    learningPlan: "Plano de aprendizado",
    noFormalPlan: "Ainda não há um plano formal para seguir.",
    generatePlan: "Gerar plano",
    generateMainline: "Gere uma linha principal antes de escolher o passo atual.",
    continueWithoutPlan: "Continuar sem um plano",
    continueWithoutPlanWhy: "Este espaço já tem o próximo passo do primeiro olhar. Não invente um plano ainda.",
    planFirstLook: "Plano · primeiro olhar",
    planEmpty: "Plano · vazio",
    currentPlan: "Plano atual",
    clearBlocker: "Resolver bloqueio",
    clearBlockerThenReturn: (step) => `Resolva o bloqueio e volte para: ${step}`,
    clearThisBlocker: "Resolva primeiro este bloqueio.",
    planEvidenceBlockers: "Plano · evidência e bloqueios",
    frozenPlan: "Plano congelado",
    planFrozen: "O plano formal está congelado. O chat não o reescreve em silêncio.",
    unfreeze: "Descongelar",
    frozenReviewOnly: "Enquanto estiver congelado, revise evidência sem mudar a linha.",
    planFrozenWhere: "Plano · congelado",
    pendingEvidence: (count) => `${count} evidência(s) aguardam. O plano não mudou.`,
    reviewEvidence: "Revisar evidência",
    confirmEvidence: (binding) => `Confirme: ${binding}`,
    confirmEvidenceThenStep: "Confirme a evidência antes de avançar o passo.",
    planEvidenceQueue: "Plano · fila de evidência",
    waitForStep: "Esperar",
    wait: "Esperar",
    noAuthoritativeStep: "Há um plano, mas nenhum passo atual persistido.",
    waitRuntimeStep: "Espere o runtime do plano persistir o passo atual.",
    planRuntime: "Plano · runtime",
    currentMainlineStep: "Este é o passo atual da linha.",
    continueThisStep: "Continuar este passo",
    thenVerify: (method) => `Depois verifique: ${method}`,
    finishThenVerify: "Termine este passo e volte com a verificação.",
    planCurrentStep: "Plano · passo atual",
  },
};

function planOrientationCopy(language?: string): PlanOrientationCopy {
  return PLAN_COPY[resolveOrientationLocale(language)];
}

export type PlanOrientationAction =
  | "generate_plan"
  | "continue_without_plan"
  | "adopt_evidence"
  | "clear_blocker"
  | "continue_step"
  | "open_training"
  | "unfreeze_plan"
  | "wait";

interface PlanOrientationInput {
  hasFormalPlan?: boolean;
  frozen?: boolean;
  planCurrentStep?: string;
  planId?: string;
  runtimePlanId?: string;
  blockedReason?: string;
  currentStep?: string;
  whyNow?: string;
  nextAfterCurrent?: string;
  evidenceBinding?: string;
  pendingEvidenceIds?: readonly string[];
  pendingEvidenceCount?: number;
  verifyMethod?: string[];
  recoveredRuntime?: boolean;
  resumeState?: PlanRuntimeResumeState;
  transferState?: TransferSkillStateRecord;
  firstLookRecommendedNext?: string;
  firstLookWhy?: string;
  language?: string;
}

type PlanRuntimeDisplayFacts = {
  currentStep?: string;
  whyNow?: string;
  nextAfterCurrent?: string;
  blockedReason?: string;
  verifyMethod?: string[];
};

interface PlanOrientationRecord {
  objectKind: "plan";
  objectLabel: string;
  state: CoachOrientationState;
  why: string;
  primaryAction: PlanOrientationAction;
  primaryActionLabel: string;
  nextStep: string;
  advancedWhere: string;
  source: "snapshot";
  revision: number;
}

type EvidenceQueueBuckets<T extends { id?: string; concepts?: string[] }> = {
  pending: T[];
  deferred: T[];
  adopted: T[];
  rejected: T[];
  history?: T[];
  unscoped?: T[];
  totalCount?: number;
};

type LivePlanStageChrome = {
  liveCurrent: string;
  stageIsCurrent: boolean;
};

type RecoveredRuntimeScope = {
  recovered?: boolean;
  runtimeCurrentStep?: string;
};

type FormalPlanIdentityInput = RecoveredRuntimeScope & {
  planCurrentStep?: string;
  runtimePlanId?: string;
  planId?: string;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function cleanStringList(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((item) => item.trim()).filter(Boolean);
}

/** True when a recovered runtime snapshot carries no live authoritative current_step. */
export function recoveredRuntimeIsNotLive(input: RecoveredRuntimeScope): boolean {
  return Boolean(input.recovered) && !text(input.runtimeCurrentStep);
}

export function preferRecoveredPlanRuntimeFacts(input: {
  recovered?: boolean;
  runtime?: PlanRuntimeDisplayFacts;
  plan?: PlanRuntimeDisplayFacts;
}): PlanRuntimeDisplayFacts {
  const runtimeStep = text(input.runtime?.currentStep);
  if (input.recovered && runtimeStep) {
    return {
      currentStep: runtimeStep,
      whyNow: text(input.runtime?.whyNow) || undefined,
      nextAfterCurrent: text(input.runtime?.nextAfterCurrent) || undefined,
      blockedReason: text(input.runtime?.blockedReason) || undefined,
      verifyMethod: cleanStringList(input.runtime?.verifyMethod),
    };
  }
  if (input.recovered) {
    return { verifyMethod: [] };
  }
  const planVerify = cleanStringList(input.plan?.verifyMethod);
  const runtimeVerify = cleanStringList(input.runtime?.verifyMethod);
  return {
    currentStep: runtimeStep || text(input.plan?.currentStep) || undefined,
    whyNow: text(input.runtime?.whyNow) || text(input.plan?.whyNow) || undefined,
    nextAfterCurrent: text(input.runtime?.nextAfterCurrent) || text(input.plan?.nextAfterCurrent) || undefined,
    blockedReason: text(input.runtime?.blockedReason) || text(input.plan?.blockedReason) || undefined,
    verifyMethod: runtimeVerify.length ? runtimeVerify : planVerify,
  };
}

export function lockRecoveredPlanVerifyItems(input: {
  recovered?: boolean;
  currentStep?: string;
  verifyMethod?: string[];
  fallbacks?: string[][];
}): string[] {
  const verify = cleanStringList(input.verifyMethod);
  if (input.recovered && text(input.currentStep)) {
    return verify;
  }
  for (const group of input.fallbacks ?? []) {
    const items = cleanStringList(group);
    if (items.length) return items;
  }
  return verify;
}

export function scopeEvidenceQueueToRuntimeStep<T extends {
  id?: string; concepts?: string[]; targetPlanStep?: string; targetPlanStageId?: string;
}>(input: {
  queue?: EvidenceQueueBuckets<T>;
  recovered?: boolean;
  currentStep?: string;
}): EvidenceQueueBuckets<T> & { history: T[]; totalCount: number } {
  const queue = input.queue ?? { pending: [], deferred: [], adopted: [], rejected: [], history: [], totalCount: 0 };
  const currentStep = text(input.currentStep);
  const totalCount =
    queue.totalCount ??
    queue.pending.length +
      queue.deferred.length +
      queue.adopted.length +
      queue.rejected.length +
      (queue.history?.length ?? 0) +
      (queue.unscoped?.length ?? 0);
  if (!input.recovered || !currentStep) {
    return {
      pending: queue.pending,
      deferred: queue.deferred,
      adopted: queue.adopted,
      rejected: queue.rejected,
      history: queue.history ?? [],
      ...(queue.unscoped ? { unscoped: queue.unscoped } : {}),
      totalCount,
    };
  }
  const bound = (item: T) =>
    item.targetPlanStep?.trim()
      ? item.targetPlanStep.trim() === currentStep
      : item.targetPlanStageId?.trim() === currentStep ||
        (item.concepts ?? []).some((concept) => concept.trim() === currentStep);
  const partition = (items: T[]): [T[], T[]] => {
    const live: T[] = [];
    const historic: T[] = [];
    for (const item of items) (bound(item) ? live : historic).push(item);
    return [live, historic];
  };
  const [pending, pendingHistory] = partition(queue.pending);
  const [deferred, deferredHistory] = partition(queue.deferred);
  const [adopted, adoptedHistory] = partition(queue.adopted);
  const [rejected, rejectedHistory] = partition(queue.rejected);
  const history: T[] = [];
  const seen = new Set<string>();
  for (const item of [
    ...(queue.history ?? []),
    ...pendingHistory,
    ...deferredHistory,
    ...adoptedHistory,
    ...rejectedHistory,
  ]) {
    const itemId = item.id?.trim() ?? "";
    if (itemId && seen.has(itemId)) continue;
    if (itemId) seen.add(itemId);
    history.push(item);
  }
  return {
    pending,
    deferred,
    adopted,
    rejected,
    history,
    ...(queue.unscoped ? { unscoped: queue.unscoped } : {}),
    totalCount,
  };
}

export function liveEvidenceBinding(input: {
  binding?: string;
  pendingIds?: readonly string[];
  recovered?: boolean;
  currentStep?: string;
}): string {
  const binding = text(input.binding);
  if (!binding) return "";
  if (input.recovered && !text(input.currentStep)) return "";
  return cleanStringList(input.pendingIds).includes(binding) ? binding : "";
}

export function formalPlanIsLiveRuntimeIdentity(input: FormalPlanIdentityInput): boolean {
  const runtimeStep = text(input.runtimeCurrentStep);
  const planStep = text(input.planCurrentStep);
  const runtimePlanId = text(input.runtimePlanId);
  const planId = text(input.planId);
  if (!input.recovered) return Boolean(planStep || planId);
  if (!runtimeStep) return false;
  if (planId) return runtimePlanId === planId && (!planStep || runtimeStep === planStep);
  if (planStep && runtimeStep !== planStep) return false;
  return Boolean(planStep);
}

export function formalCardIsLiveRuntimeIdentity(input: {
  cardId?: string;
  selectedCardId?: string;
  cardTitle?: string;
  runtimeCurrentStep?: string;
}): boolean {
  const formal = text(input.cardId);
  const carried = text(input.selectedCardId);
  return Boolean(formal && carried && formal === carried);
}

export function independentTrainingSelectionIsLive(input: {
  workspaceId?: string;
  selectedCardId?: string;
  selection?: { workspaceId?: string; cardId?: string; selectedAt?: string };
}): boolean {
  return Boolean(
    text(input.workspaceId) &&
      text(input.selection?.selectedAt) &&
      text(input.selection?.workspaceId) === text(input.workspaceId) &&
      formalCardIsLiveRuntimeIdentity({ cardId: input.selectedCardId, selectedCardId: input.selection?.cardId }),
  );
}

export function liveFormalPlanFrozen(input: FormalPlanIdentityInput & { frozen?: boolean }): boolean {
  return Boolean(input.frozen) && formalPlanIsLiveRuntimeIdentity(input);
}

export function liveFormalPlanTitle(input: FormalPlanIdentityInput & { planTitle?: string }): string {
  const runtimeStep = text(input.runtimeCurrentStep);
  return formalPlanIsLiveRuntimeIdentity(input) ? text(input.planTitle) || runtimeStep : runtimeStep;
}

export function liveFormalPlanSummary(input: FormalPlanIdentityInput & { planSummary?: string; planGoal?: string }): string {
  return formalPlanIsLiveRuntimeIdentity(input) ? text(input.planSummary) || text(input.planGoal) : "";
}

export const liveTrainingFormalSummary = liveFormalPlanSummary;

export function liveTrainingSourceFallback(input: FormalPlanIdentityInput & { planSummary?: string; planGoal?: string }): string {
  const liveSummary = liveFormalPlanSummary(input);
  if (liveSummary) return liveSummary;
  return formalPlanIsLiveRuntimeIdentity(input) ? "" : text(input.runtimeCurrentStep);
}

export function formalTaskIsLiveRuntimeIdentity(input: RecoveredRuntimeScope & { taskTitle?: string }): boolean {
  const runtimeStep = text(input.runtimeCurrentStep);
  const taskTitle = text(input.taskTitle);
  if (!input.recovered) return Boolean(taskTitle);
  return Boolean(runtimeStep && taskTitle && runtimeStep === taskTitle);
}

function resolveLiveTrainingScope(input: FormalPlanIdentityInput & { taskTitle?: string }) {
  const runtimeStep = text(input.runtimeCurrentStep);
  if (input.recovered && !runtimeStep) {
    return { runtimeStep: "", livePlan: false, liveTask: false, anyLive: false };
  }
  const livePlan = formalPlanIsLiveRuntimeIdentity(input);
  const liveTask = formalTaskIsLiveRuntimeIdentity({
    recovered: input.recovered,
    runtimeCurrentStep: runtimeStep,
    taskTitle: input.taskTitle,
  });
  return { runtimeStep, livePlan, liveTask, anyLive: livePlan || liveTask };
}

/** Suppress recovered chrome fields whose string value doesn't match the live runtime step. */
function filterRecoveredChromeFields<T extends Record<string, string | undefined>>(
  scope: RecoveredRuntimeScope,
  fields: T,
): T {
  const runtimeStep = text(scope.runtimeCurrentStep);
  if (scope.recovered && !runtimeStep) {
    return {} as T;
  }
  const result: Partial<T> = {};
  for (const [key, raw] of Object.entries(fields) as Array<[keyof T, string | undefined]>) {
    const candidate = text(raw);
    if (candidate && (!scope.recovered || candidate === runtimeStep)) {
      result[key] = candidate as T[keyof T];
    }
  }
  return result as T;
}

export function recoveredHandoffIsNotLive(input: FormalPlanIdentityInput): boolean {
  if (recoveredRuntimeIsNotLive(input)) return true;
  if (!input.recovered) return false;
  const runtimePlanId = text(input.runtimePlanId);
  const planId = text(input.planId);
  return !runtimePlanId || runtimePlanId !== planId || !formalPlanIsLiveRuntimeIdentity(input);
}

export function preferRecoveredCoachTaskChrome(
  input: RecoveredRuntimeScope & {
    taskTitle?: string;
    ideaSummary?: string;
    scopeBoundary?: string;
    guideCurrentStep?: string;
    teachingGoal?: string;
    successSignal?: string;
    fallbackStep?: string;
    currentFocus?: string;
    activeTask?: string;
    nextStep?: string;
    activeStage?: string;
  },
) {
  if (recoveredRuntimeIsNotLive(input)) {
    return { liveTaskTitle: "" } as {
      liveTaskTitle: string;
      ideaSummary?: string;
      scopeBoundary?: string;
      currentStep?: string;
      teachingGoal?: string;
      successSignal?: string;
      fallbackStep?: string;
      currentFocus?: string;
      activeTask?: string;
      nextStep?: string;
      activeStage?: string;
    };
  }
  const liveTask = formalTaskIsLiveRuntimeIdentity(input);
  return {
    liveTaskTitle: liveTask ? text(input.taskTitle) : "",
    ...filterRecoveredChromeFields(input, {
      ideaSummary: input.ideaSummary,
      scopeBoundary: input.scopeBoundary,
      currentStep: input.guideCurrentStep,
      teachingGoal: input.teachingGoal,
      successSignal: input.successSignal,
      fallbackStep: input.fallbackStep,
      currentFocus: input.currentFocus,
      activeTask: input.activeTask,
      nextStep: input.nextStep,
      activeStage: input.activeStage,
    }),
  };
}

export function preferRecoveredCoachTurnChrome(
  input: RecoveredRuntimeScope & {
    coachTurnNextStep?: string;
    coachTurnSummary?: string;
    coachTurnTeachingGoal?: string;
    coachTurnEncouragement?: string;
    coachTurnActiveStage?: string;
    coachingStateNextStep?: string;
    coachingStateSummary?: string;
    coachingStateTeachingGoal?: string;
    coachingStateEncouragement?: string;
    evaluationNextStep?: string;
    nextStepHintTitle?: string;
    nextStepHintSummary?: string;
    resumeThread?: string;
    supportStrategy?: string;
    reviewQueueSummary?: string;
    artifactTeaser?: string;
    artifactRationale?: string;
    continuitySummary?: string;
    coachJudgmentSummary?: string;
    coachJudgmentTeachingGoal?: string;
  },
) {
  const { recovered, runtimeCurrentStep, ...fields } = input;
  return filterRecoveredChromeFields({ recovered, runtimeCurrentStep }, fields);
}

export function preferRecoveredTrainingFocusChrome(
  input: FormalPlanIdentityInput & {
    teachingDecisionFocusArea?: string;
    learnerStateActiveFocus?: string;
    latestLearningFocusArea?: string;
    cardFocusArea?: string;
    taskFocusOverride?: string;
  },
) {
  if (recoveredHandoffIsNotLive(input)) {
    return {} as {
      teachingDecisionFocusArea?: string;
      learnerStateActiveFocus?: string;
      latestLearningFocusArea?: string;
      cardFocusArea?: string;
      taskFocusOverride?: string;
    };
  }
  return filterRecoveredChromeFields(input, {
    teachingDecisionFocusArea: input.teachingDecisionFocusArea,
    learnerStateActiveFocus: input.learnerStateActiveFocus,
    latestLearningFocusArea: input.latestLearningFocusArea,
    cardFocusArea: input.cardFocusArea,
    taskFocusOverride: input.taskFocusOverride,
  });
}

export function preferRecoveredTrainingHandoffChrome(
  input: FormalPlanIdentityInput & {
    successSignal?: string;
    returnWith?: string;
    cardTitle?: string;
    selectedCardTitle?: string;
    followup?: string;
    blocker?: string;
    handoffSummary?: string;
    nextAfterCompletion?: string;
    fallbackAction?: string;
    nextHopTitle?: string;
    nextHopCardTitle?: string;
    nextHopHandoffSummary?: string;
    nextHopNextAfterCompletion?: string;
    nextHopFallbackAction?: string;
    routingNextAfterCompletion?: string;
    routingFallbackAction?: string;
    whyThisCard?: string;
    ledgerWhyThisCard?: string;
    returnSummary?: string;
    nextHopReturnSummary?: string;
    nextHopSummary?: string;
    nextHopWhyNow?: string;
  },
) {
  if (recoveredHandoffIsNotLive(input)) {
    return {} as {
      successSignal?: string;
      returnWith?: string;
      cardTitle?: string;
      selectedCardTitle?: string;
      followup?: string;
      blocker?: string;
      handoffSummary?: string;
      nextAfterCompletion?: string;
      fallbackAction?: string;
      nextHopTitle?: string;
      nextHopCardTitle?: string;
      nextHopHandoffSummary?: string;
      nextHopNextAfterCompletion?: string;
      nextHopFallbackAction?: string;
      routingNextAfterCompletion?: string;
      routingFallbackAction?: string;
      whyThisCard?: string;
      ledgerWhyThisCard?: string;
      returnSummary?: string;
      nextHopReturnSummary?: string;
      nextHopSummary?: string;
      nextHopWhyNow?: string;
    };
  }
  const { recovered, runtimeCurrentStep, runtimePlanId: _rId, planId: _pId, planCurrentStep: _pStep, ...fields } = input;
  return filterRecoveredChromeFields({ recovered, runtimeCurrentStep }, fields);
}

export function leftoverBoundPlanCompetingIdentityLabels(input: {
  livePlanId?: string;
  liveCurrentStep?: string;
  livePlanTitle?: string;
  leftoverPlanId?: string;
  leftoverPlanTitle?: string;
  leftoverPlanStep?: string;
  leftoverCardTitles?: readonly (string | undefined)[];
}): string[] {
  const liveId = text(input.livePlanId);
  const liveStep = text(input.liveCurrentStep);
  const liveTitle = text(input.livePlanTitle);
  const leftoverId = text(input.leftoverPlanId);
  if (!leftoverId || leftoverId === liveId) return [];
  const labels = new Set<string>();
  const add = (value: string | undefined) => {
    const item = text(value);
    if (item && item !== liveStep && item !== liveTitle) labels.add(item);
  };
  add(input.leftoverPlanTitle);
  add(input.leftoverPlanStep);
  for (const title of input.leftoverCardTitles ?? []) add(title);
  return [...labels];
}

export function leftoverMintingSuggestedActionsAreNotLive(
  input: FormalPlanIdentityInput & { taskTitle?: string },
): boolean {
  return Boolean(input.recovered) && !resolveLiveTrainingScope(input).anyLive;
}

function hasRealMultiSceneTransferProof(transfer: TransferSkillStateRecord | undefined): boolean {
  if (!transfer) return false;
  const seen = new Set<string>();
  for (const value of transfer.workspaceIds ?? []) {
    const trimmed = value.trim().toLowerCase();
    if (trimmed) seen.add(trimmed);
  }
  return transfer.sceneCount >= 2 && seen.size >= 2;
}

export function preferRecoveredTransferSkill(
  input: RecoveredRuntimeScope & { transfer?: TransferSkillStateRecord; language?: string },
): TransferSkillStateRecord | undefined {
  const transfer = input.transfer;
  if (!transfer) return undefined;
  if (!recoveredRuntimeIsNotLive(input) || hasRealMultiSceneTransferProof(transfer) || transfer.state !== "transferable") {
    return transfer;
  }
  const copy = describeTransferSkillState("awaiting_second_scene", transfer.concept, input.language);
  return {
    ...transfer,
    state: "awaiting_second_scene",
    sceneCount: Math.max(1, Math.min(transfer.sceneCount, 1)),
    why: copy.why,
    next: copy.next,
  };
}

export function streakAdaptsWithoutInventingLiveObjects(input: {
  failureStreak?: number;
  successStreak?: number;
  streakBlocksLiveObjectMint?: boolean;
  livePlan?: boolean;
  liveTask?: boolean;
  liveCard?: boolean;
}): boolean {
  if (input.streakBlocksLiveObjectMint === true) {
    return !input.livePlan && !input.liveTask && !input.liveCard;
  }
  if (Number(input.failureStreak || 0) >= 2 && !input.livePlan && !input.liveTask) return true;
  if (Number(input.successStreak || 0) >= 2 && !input.liveCard) return true;
  return false;
}

export function pressureAdaptsWithoutInventingLiveObjects(input: {
  timeBudget?: string;
  taskUrgency?: string;
  pressureBlocksLiveObjectMint?: boolean;
  livePlan?: boolean;
  liveTask?: boolean;
  liveCard?: boolean;
}): boolean {
  const compressed =
    input.pressureBlocksLiveObjectMint === true ||
    text(input.timeBudget).toLowerCase() === "tight" ||
    text(input.taskUrgency).toLowerCase() === "high";
  return compressed && !input.livePlan && !input.liveTask && !input.liveCard;
}

export function liveTrainingNextChallengeTitle(
  input: FormalPlanIdentityInput & { planTitle?: string; taskTitle?: string; cardTitle?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  if (input.recovered && scope.livePlan) return text(input.cardTitle);
  if (input.recovered && !scope.anyLive) return scope.runtimeStep;
  return text(input.cardTitle) || text(input.taskTitle) || text(input.planTitle) || scope.runtimeStep;
}

export function liveTrainingTitleFallback(
  input: FormalPlanIdentityInput & { planTitle?: string; taskTitle?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  if (!scope.anyLive) return scope.runtimeStep;
  if (scope.liveTask) return text(input.taskTitle) || scope.runtimeStep;
  return text(input.planTitle) || scope.runtimeStep;
}

export function liveTrainingFocusFallback(
  input: FormalPlanIdentityInput & { taskTitle?: string; coachFocus?: string; memoryFocus?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  if (!scope.anyLive) return scope.runtimeStep;
  return text(input.coachFocus) || text(input.memoryFocus) || scope.runtimeStep;
}

export function liveTrainingTargetSkill(
  input: FormalPlanIdentityInput & { taskTitle?: string; cardSkill?: string; liveFocus?: string },
): string {
  const cardSkill = text(input.cardSkill);
  if (cardSkill) return cardSkill;
  const scope = resolveLiveTrainingScope(input);
  return scope.anyLive ? text(input.liveFocus) : "";
}

export function liveTrainingWhyNow(
  input: FormalPlanIdentityInput & { taskTitle?: string; cardWhy?: string; liveWhy?: string },
): string {
  const scope = resolveLiveTrainingScope(input);
  if (input.recovered && !scope.runtimeStep) return "";
  const cardWhy = text(input.cardWhy);
  if (cardWhy) return cardWhy;
  return scope.anyLive ? text(input.liveWhy) : "";
}

export function liveTrainingCoachSummary(
  input: FormalPlanIdentityInput & { taskTitle?: string; coachSummary?: string },
): string {
  return resolveLiveTrainingScope(input).anyLive ? text(input.coachSummary) : "";
}

export function liveFormalPlanStages<T>(input: FormalPlanIdentityInput & { stages?: readonly T[] }): T[] {
  return formalPlanIsLiveRuntimeIdentity(input) ? [...(input.stages ?? [])] : [];
}

export function liveFormalPlanCadence(input: FormalPlanIdentityInput & { cadence?: string }): string {
  return formalPlanIsLiveRuntimeIdentity(input) ? text(input.cadence) : "";
}

export function resolveLivePlanStageChrome(
  input: FormalPlanIdentityInput & { planStageTitle?: string; planStageGoal?: string },
): LivePlanStageChrome {
  const runtimeStep = text(input.runtimeCurrentStep);
  const planStep = text(input.planCurrentStep);
  const stageTitle = text(input.planStageTitle);
  const stageGoal = text(input.planStageGoal);
  if (input.recovered && !runtimeStep) {
    return { liveCurrent: "", stageIsCurrent: false };
  }
  if (input.recovered && runtimeStep) {
    const isLive = formalPlanIsLiveRuntimeIdentity(input);
    return {
      liveCurrent: runtimeStep,
      stageIsCurrent: isLive && (runtimeStep === planStep || runtimeStep === stageTitle || runtimeStep === stageGoal),
    };
  }
  return {
    liveCurrent: planStep || stageTitle || stageGoal,
    stageIsCurrent: Boolean(planStep || stageTitle || stageGoal),
  };
}

function record(
  input: Omit<PlanOrientationRecord, "objectKind" | "source" | "revision"> & { revision?: number },
): PlanOrientationRecord {
  return { objectKind: "plan", source: "snapshot", revision: input.revision ?? 1, ...input };
}

export function derivePlanOrientation(input: PlanOrientationInput): PlanOrientationRecord {
  return applyTransferSkillToCoachOrientation(derivePlanOrientationBase(input), input.transferState);
}

function derivePlanOrientationBase(input: PlanOrientationInput): PlanOrientationRecord {
  const copy = planOrientationCopy(input.language);
  const currentStep = text(input.currentStep);
  const frozen = liveFormalPlanFrozen({
    recovered: input.recoveredRuntime,
    runtimeCurrentStep: currentStep,
    planCurrentStep: input.planCurrentStep,
    runtimePlanId: input.runtimePlanId,
    planId: input.planId,
    frozen: input.frozen,
  });
  const whyNow = text(input.whyNow);
  const blocked = text(input.blockedReason);
  const nextAfter = text(input.nextAfterCurrent);
  const pendingEvidence = input.pendingEvidenceCount ?? 0;
  const evidenceBinding = liveEvidenceBinding({
    binding: input.evidenceBinding,
    pendingIds: input.pendingEvidenceIds,
    recovered: input.recoveredRuntime,
    currentStep,
  });
  const verify = cleanStringList(input.verifyMethod);
  const verifyNext = verify[0] ? copy.thenVerify(verify[0]) : copy.finishThenVerify;
  const evidenceNext = evidenceBinding ? copy.confirmEvidence(evidenceBinding) : copy.confirmEvidenceThenStep;
  const waitingForStep = () =>
    record({
      objectLabel: copy.currentPlan,
      state: "waiting",
      why: copy.noAuthoritativeStep,
      primaryAction: "wait",
      primaryActionLabel: copy.waitForStep,
      nextStep: copy.waitRuntimeStep,
      advancedWhere: copy.planRuntime,
    });
  const clearBlockerRecord = (state: "working" | "blocked") =>
    record({
      objectLabel: currentStep || copy.currentPlan,
      state,
      why: blocked,
      primaryAction: "clear_blocker",
      primaryActionLabel: copy.clearBlocker,
      nextStep: currentStep ? copy.clearBlockerThenReturn(currentStep) : copy.clearThisBlocker,
      advancedWhere: copy.planEvidenceBlockers,
    });

  if (input.recoveredRuntime && !currentStep && (text(input.firstLookRecommendedNext) || input.hasFormalPlan)) {
    return waitingForStep();
  }
  if (frozen) {
    return record({
      objectLabel: currentStep || copy.frozenPlan,
      state: "waiting",
      why: copy.planFrozen,
      primaryAction: "unfreeze_plan",
      primaryActionLabel: copy.unfreeze,
      nextStep: currentStep || copy.frozenReviewOnly,
      advancedWhere: copy.planFrozenWhere,
    });
  }
  if (input.recoveredRuntime && currentStep) {
    const resumed = input.resumeState === "in_progress";
    if (blocked) return clearBlockerRecord(resumed ? "working" : "blocked");
    if (input.resumeState === "waiting") {
      return record({
        objectLabel: currentStep,
        state: "waiting",
        why: whyNow || copy.currentMainlineStep,
        primaryAction: pendingEvidence > 0 ? "adopt_evidence" : "wait",
        primaryActionLabel: pendingEvidence > 0 ? copy.reviewEvidence : copy.wait,
        nextStep: verify[0] ? copy.thenVerify(verify[0]) : copy.confirmEvidenceThenStep,
        advancedWhere: copy.planEvidenceQueue,
      });
    }
    if (pendingEvidence > 0) {
      return record({
        objectLabel: currentStep,
        state: "waiting",
        why: copy.pendingEvidence(pendingEvidence),
        primaryAction: "adopt_evidence",
        primaryActionLabel: copy.reviewEvidence,
        nextStep: evidenceBinding ? copy.confirmEvidence(evidenceBinding) : nextAfter || copy.confirmEvidenceThenStep,
        advancedWhere: copy.planEvidenceQueue,
      });
    }
    return record({
      objectLabel: currentStep,
      state: resumed ? "working" : "interrupted",
      why: whyNow || copy.currentMainlineStep,
      primaryAction: "continue_step",
      primaryActionLabel: copy.continueThisStep,
      nextStep: nextAfter || verifyNext,
      advancedWhere: copy.planRuntime,
    });
  }

  const firstLookNext = text(input.firstLookRecommendedNext);
  if (!input.hasFormalPlan && firstLookNext) {
    return record({
      objectLabel: copy.currentPlan,
      state: "ready",
      why: text(input.firstLookWhy) || copy.continueWithoutPlanWhy,
      primaryAction: "continue_without_plan",
      primaryActionLabel: copy.continueWithoutPlan,
      nextStep: firstLookNext,
      advancedWhere: copy.planFirstLook,
    });
  }
  if (!input.hasFormalPlan) {
    return record({
      objectLabel: copy.learningPlan,
      state: "needs_setup",
      why: copy.noFormalPlan,
      primaryAction: "generate_plan",
      primaryActionLabel: copy.generatePlan,
      nextStep: copy.generateMainline,
      advancedWhere: copy.planEmpty,
    });
  }
  if (blocked) return clearBlockerRecord("blocked");
  if (pendingEvidence > 0) {
    return record({
      objectLabel: currentStep || copy.reviewEvidence,
      state: "waiting",
      why: copy.pendingEvidence(pendingEvidence),
      primaryAction: "adopt_evidence",
      primaryActionLabel: copy.reviewEvidence,
      nextStep: evidenceNext,
      advancedWhere: copy.planEvidenceQueue,
    });
  }
  if (!currentStep) return waitingForStep();

  return record({
    objectLabel: currentStep,
    state: "ready",
    why: whyNow || copy.currentMainlineStep,
    primaryAction: "continue_step",
    primaryActionLabel: copy.continueThisStep,
    nextStep: nextAfter || verifyNext,
    advancedWhere: copy.planCurrentStep,
  });
}

type RecoveredPlanResumeAction = "continue_step" | "clear_blocker";

interface RecoveredPlanRuntimeFacts {
  recovered?: boolean;
  formalPlanMutation?: boolean;
  currentStep?: string;
  currentStepId?: string;
  blockedReason?: string;
  whyNow?: string;
}

export interface RecoveredPlanResumeTurn {
  action: RecoveredPlanResumeAction;
  recovered: true;
  formalPlanMutation: false;
  currentStep?: string;
  currentStepId?: string;
  blockedReason?: string;
  whyNow?: string;
}

export function buildRecoveredPlanResumeTurn(
  action: string,
  facts: RecoveredPlanRuntimeFacts | undefined,
): RecoveredPlanResumeTurn | undefined {
  if (facts?.recovered !== true || facts.formalPlanMutation === true) return undefined;
  if (action !== "continue_step" && action !== "clear_blocker") return undefined;
  const currentStep = text(facts.currentStep);
  const blockedReason = text(facts.blockedReason);
  if ((action === "continue_step" && !currentStep) || (action === "clear_blocker" && !blockedReason)) {
    return undefined;
  }
  return {
    action,
    recovered: true,
    formalPlanMutation: false,
    currentStep: currentStep || undefined,
    currentStepId: text(facts.currentStepId) || undefined,
    blockedReason: blockedReason || undefined,
    whyNow: text(facts.whyNow) || undefined,
  };
}

export function normalizeRecoveredPlanResumeTurn(value: unknown): RecoveredPlanResumeTurn | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  return buildRecoveredPlanResumeTurn(text(row.action), {
    recovered: row.recovered === true,
    formalPlanMutation: row.formalPlanMutation === true || row.formal_plan_mutation === true,
    currentStep: text(row.currentStep ?? row.current_step) || undefined,
    currentStepId: text(row.currentStepId ?? row.current_step_id) || undefined,
    blockedReason: text(row.blockedReason ?? row.blocked_reason) || undefined,
    whyNow: text(row.whyNow ?? row.why_now) || undefined,
  });
}

export function recoveredPlanResumeMessage(turn: RecoveredPlanResumeTurn, language?: string): string {
  const zh = (language ?? "").toLowerCase().startsWith("zh");
  if (turn.action === "clear_blocker") {
    const step = turn.currentStep
      ? zh ? ` 对应步骤：${turn.currentStep}。` : ` Current step: ${turn.currentStep}.`
      : "";
    return zh
      ? `继续处理当前卡点：${turn.blockedReason ?? ""}。${step}`.trim()
      : `Help me clear this blocker: ${turn.blockedReason ?? ""}.${step}`;
  }
  const why = turn.whyNow
    ? zh ? ` 为什么现在：${turn.whyNow}。` : ` Why now: ${turn.whyNow}.`
    : "";
  return zh
    ? `继续当前步骤：${turn.currentStep}。${why}`.trim()
    : `Continue this step: ${turn.currentStep}.${why}`;
}
