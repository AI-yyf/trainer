import type { ComposerLanguage } from '../../../shared/src/types';
import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import { resolveHostCommandLanguage } from './hostCommandCopy';

export type CoachScenario =
  | 'remoteBoundary'
  | 'debugLoop'
  | 'functionContract'
  | 'conceptMastery'
  | 'vocabularyRecall'
  | 'mathDerivation'
  | 'writingRevision'
  | 'readingTransfer';

type CoachScenarioCopy = Record<ComposerLanguage, string>;

/**
 * Long coaching prompts are model prompt bodies: they carry product vocabulary
 * (hover, signature help, Learn -> Try -> Verify -> Reflect, Dev Container,
 * Tunnels) that the repo keeps English across locales. The repo convention for
 * long technical sentences is one English wording outside Chinese
 * (appUiCopy / speedTestCopy precedent), so the six non-Chinese locales share
 * the English prompt while the short result messages below are translated.
 */
function coachScenarioPrompt(chinese: string, english: string): CoachScenarioCopy {
  return {
    'zh-CN': chinese,
    'en-US': english,
    'es-ES': english,
    'fr-FR': english,
    'de-DE': english,
    'ja-JP': english,
    'ko-KR': english,
    'pt-BR': english,
  };
}

const coachScenarioPrompts: Record<CoachScenario, CoachScenarioCopy> = {
  remoteBoundary: coachScenarioPrompt(
    '请带我确认当前 VS Code 工作区边界：先判断本地、SSH、Tunnels、Dev Container 或 WSL；再确认文件归属、一个真实路径或 URI 事实，以及 API key 应留在本机还是远端。先讲解，再让我做最小验证；不要修改正式计划。',
    'Coach me through the current VS Code workspace boundary: first identify local, SSH, Tunnels, Dev Container, or WSL; then confirm file ownership, one real path or URI fact, and whether the API key should stay local or remote. Explain before asking me to verify anything. Do not change the formal plan.',
  ),
  debugLoop: coachScenarioPrompt(
    '请带我用最小可信 debug loop 检查当前问题：先复现一次，确定一个暂停点，再观察一个异常状态。先解释证据，再建议修改；不要猜测修复，也不要修改正式计划。',
    'Coach me through the smallest trustworthy debug loop for the current problem: reproduce it once, choose one pause point, and observe one bad state. Explain the evidence before suggesting a change. Do not guess a fix or change the formal plan.',
  ),
  functionContract: coachScenarioPrompt(
    '请带我用 VS Code 的函数提示恢复当前函数契约：依次看 hover、signature help、go to definition 和一个真实 call site。先解释每条证据能证明什么，再让我给出一个安全的下一步修改；不要修改正式计划。',
    'Coach me through recovering the current function contract with VS Code guidance: use hover, signature help, go to definition, and one real call site. Explain what each source proves before asking for one safe next edit. Do not change the formal plan.',
  ),
  conceptMastery: coachScenarioPrompt(
    '请带我用 Learn -> Try -> Verify -> Reflect 学透这个概念：先给最小且准确的解释，再对比一个相近概念，并给一个例子或边界。之后再让我复述并核验缺口。未经我确认，不要把对话变成正式计划。',
    'Teach this concept with a Learn -> Try -> Verify -> Reflect loop: begin with the smallest accurate explanation, contrast one nearby concept, and show one example or boundary. Only then ask me to explain it back and verify the gaps. Do not turn the conversation into a formal plan without my confirmation.',
  ),
  vocabularyRecall: coachScenarioPrompt(
    '请带我把一个单词、术语或事实走完 Learn -> Recall -> Verify -> Reflect：先讲含义和一个真实用法，再让我回忆，核验答案结构，并说明下一次回看。不要一上来盲测，也不要修改正式计划。',
    'Coach one vocabulary, term, or fact through Learn -> Recall -> Verify -> Reflect: teach its meaning and one grounded use first, then ask for retrieval, verify the answer shape, and name the next review. Do not start with a blind quiz or change the formal plan.',
  ),
  mathDerivation: coachScenarioPrompt(
    '请带我把一个数学或物理推导走完 Learn -> Try -> Verify -> Reflect：先说明目标和假设，再逐步推导并解释每一步依据，然后让我在纸上或文本中复现关键步骤。逐项核验推理并明确不确定处。不要先考最终答案，也不要修改正式计划。',
    'Coach one mathematics or physics derivation through Learn -> Try -> Verify -> Reflect: state the target and assumptions, derive one justified step at a time, then let me reproduce the key steps on paper or in text. Verify each inference and make uncertainty explicit. Do not begin with a final-answer test or change the formal plan.',
  ),
  writingRevision: coachScenarioPrompt(
    '请带我用 Learn -> Draft -> Verify -> Reflect 修改写作：先判断读者、目的和约束；用一个例子讲清最小修改原则；再让我自己改写。按简短清单核验修改，并说明下一步提升。不要替我把全文重写，也不要修改正式计划。',
    'Coach my writing with Learn -> Draft -> Verify -> Reflect: first identify audience, purpose, and constraints; show the smallest revision principle with an example; then let me revise it. Verify the revision against a short checklist and explain the next improvement. Do not rewrite everything for me or change the formal plan.',
  ),
  readingTransfer: coachScenarioPrompt(
    '请带我用 Learn -> Try -> Verify -> Reflect 完成这次阅读：先找出主张、证据和结构；再让我复述或把一个观点迁移到新情境。依据原文而不是印象核验，并说明最小的下一步阅读动作。不要修改正式计划。',
    'Coach this reading through Learn -> Try -> Verify -> Reflect: identify the main claim, evidence, and structure first; then ask me to restate or transfer one idea to a new context. Verify against the source rather than impression, and name the smallest next reading action. Do not change the formal plan.',
  ),
};

const coachScenarioMessages: Record<CoachScenario, CoachScenarioCopy> = {
  remoteBoundary: {
    'zh-CN': '已在 Coach 中准备远程工作区引导。',
    'en-US': 'Remote workspace guidance is ready in Coach.',
    'es-ES': 'La guía del espacio de trabajo remoto está lista en Coach.',
    'fr-FR': "Le guide de l'espace de travail distant est prêt dans Coach.",
    'de-DE': 'Die Anleitung für den entfernten Arbeitsbereich ist in Coach bereit.',
    'ja-JP': 'リモートワークスペースのガイダンスが Coach に用意されました。',
    'ko-KR': '원격 작업 공간 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia do espaço de trabalho remoto está pronto no Coach.',
  },
  debugLoop: {
    'zh-CN': '已在 Coach 中准备最小 debug loop 引导。',
    'en-US': 'Debug-loop guidance is ready in Coach.',
    'es-ES': 'La guía del bucle de depuración mínimo está lista en Coach.',
    'fr-FR': 'Le guide de la plus petite boucle de débogage est prêt dans Coach.',
    'de-DE': 'Die Anleitung für die kleinste Debug-Schleife ist in Coach bereit.',
    'ja-JP': '最小のデバッグループのガイダンスが Coach に用意されました。',
    'ko-KR': '최소 디버그 루프 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia do menor loop de depuração está pronto no Coach.',
  },
  functionContract: {
    'zh-CN': '已在 Coach 中准备函数契约引导。',
    'en-US': 'Function-contract guidance is ready in Coach.',
    'es-ES': 'La guía del contrato de función está lista en Coach.',
    'fr-FR': 'Le guide du contrat de fonction est prêt dans Coach.',
    'de-DE': 'Die Anleitung für den Funktionsvertrag ist in Coach bereit.',
    'ja-JP': '関数契約のガイダンスが Coach に用意されました。',
    'ko-KR': '함수 계약 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia do contrato de função está pronto no Coach.',
  },
  conceptMastery: {
    'zh-CN': '已在 Coach 中准备概念学习引导。',
    'en-US': 'Concept coaching is ready in Coach.',
    'es-ES': 'La guía del aprendizaje de conceptos está lista en Coach.',
    'fr-FR': "Le guide de l'apprentissage des concepts est prêt dans Coach.",
    'de-DE': 'Die Anleitung zum Lernen von Konzepten ist in Coach bereit.',
    'ja-JP': '概念学習のガイダンスが Coach に用意されました。',
    'ko-KR': '개념 학습 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia da aprendizagem de conceitos está pronto no Coach.',
  },
  vocabularyRecall: {
    'zh-CN': '已在 Coach 中准备背诵与回忆引导。',
    'en-US': 'Recall coaching is ready in Coach.',
    'es-ES': 'La guía de memorización y recuerdo está lista en Coach.',
    'fr-FR': 'Le guide de récitation et de rappel est prêt dans Coach.',
    'de-DE': 'Die Anleitung zum Auswendiglernen und Abrufen ist in Coach bereit.',
    'ja-JP': '暗記と想起のガイダンスが Coach に用意されました。',
    'ko-KR': '암기와 회상 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia de memorização e recuperação está pronto no Coach.',
  },
  mathDerivation: {
    'zh-CN': '已在 Coach 中准备推导学习引导。',
    'en-US': 'Derivation coaching is ready in Coach.',
    'es-ES': 'La guía del aprendizaje por derivación está lista en Coach.',
    'fr-FR': "Le guide de l'apprentissage par dérivation est prêt dans Coach.",
    'de-DE': 'Die Anleitung zum Lernen durch Herleitung ist in Coach bereit.',
    'ja-JP': '導出による学習のガイダンスが Coach に用意されました。',
    'ko-KR': '유도 학습 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia da aprendizagem por derivação está pronto no Coach.',
  },
  writingRevision: {
    'zh-CN': '已在 Coach 中准备写作修订引导。',
    'en-US': 'Writing coaching is ready in Coach.',
    'es-ES': 'La guía de revisión de escritura está lista en Coach.',
    'fr-FR': "Le guide de révision de l'écriture est prêt dans Coach.",
    'de-DE': 'Die Anleitung zum Überarbeiten von Texten ist in Coach bereit.',
    'ja-JP': '文章推敲のガイダンスが Coach に用意されました。',
    'ko-KR': '글쓰기 수정 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia de revisão de texto está pronto no Coach.',
  },
  readingTransfer: {
    'zh-CN': '已在 Coach 中准备阅读迁移引导。',
    'en-US': 'Reading coaching is ready in Coach.',
    'es-ES': 'La guía de transferencia de lectura está lista en Coach.',
    'fr-FR': 'Le guide de transfert de lecture est prêt dans Coach.',
    'de-DE': 'Die Anleitung zum Übertragen von Gelesenem ist in Coach bereit.',
    'ja-JP': '読解の移行のガイダンスが Coach に用意されました。',
    'ko-KR': '독해 전이 가이던스가 Coach에 준비되었습니다.',
    'pt-BR': 'O guia de transferência de leitura está pronto no Coach.',
  },
};

export async function openCoachScenarioCommand(
  context: CommandContext,
  scenario: CoachScenario,
): Promise<CommandExecutionResult> {
  const language = resolveHostCommandLanguage(context);

  await (context.workbench.revealActiveSurface
    ? context.workbench.revealActiveSurface()
    : context.workbench.show());
  await context.workbench.syncState();
  await context.workbench.postMessage({
    type: 'ui/coachPrompt',
    payload: {
      draft: coachScenarioPrompts[scenario][language],
      source: 'commandPalette',
    },
  });

  return {
    ok: true,
    message: coachScenarioMessages[scenario][language],
  };
}
