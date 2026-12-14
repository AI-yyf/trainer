import * as vscode from 'vscode';

import type { ComposerLanguage } from '../../../shared/src/types';

import type { CommandContext } from '../core/commandContext';
import {
  documentSafetyCopy,
  formatDocumentWhereLabel,
  formatMarkdownCodeBlock,
  looksLikeBinaryText,
  readBoundedSelectionText,
} from '../core/documentContextSafety';
import { resolveUsableTextEditor } from '../core/editorContextHelpers';
import type { CommandExecutionResult } from '../core/types';
import { resolveHostCommandLanguage } from './hostCommandCopy';

/**
 * Ask the coach about the code in front of the learner, from the editor.
 *
 * The selection (or the line under the cursor) becomes the learner's message:
 * the coach is shown, the message is sent at once, and the reply stays
 * read-only advice — the learner owns every edit in the project.
 */

type EditorQuestion = 'explain' | 'diagnose' | 'quiz';

/** A selection longer than this is sent with its head and a note, never a file dump. */
const MAX_SELECTION_CHARS = 4000;

/**
 * The questions and notices, in the workspace's response language. They are
 * sent to the model as the learner's own words, so they read as the learner.
 */
export const EDITOR_SELECTION_COPY = {
  "zh-CN": {
    explain: (where: string) => `请讲懂这段代码（\`${where}\`）：逐段说明它在做什么、为什么这样写，以及改动时最容易出错的地方。`,
    diagnose: (where: string, diagnostics: string) =>
      `帮我诊断这里的问题（\`${where}\`）：\n${diagnostics}\n先说清原因，再给出最小的修改建议；我会自己动手改。`,
    quiz: (where: string) => `基于这段代码考考我（\`${where}\`，闭卷）：先不要给答案，一次问我一个问题，等我回答后再点评。`,
    diagnosticsNone: '编辑器里这里没有报错，请从逻辑上检查。',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] 第 ${line} 行：${message}`,
    truncated: (n: number) => `（选区较长，只附上了前 ${n} 个字符）`,
    noEditor: '请先在编辑器里打开一个文件。',
    doneExplain: '已把选中的代码发给教练。',
    doneDiagnose: '已请教练诊断这里。',
    doneQuiz: '已请教练基于这段代码考你。',
  },
  "en-US": {
    explain: (where: string) => `Help me understand this code (\`${where}\`): walk through what each part does, why it is written this way, and where a change would most easily go wrong.`,
    diagnose: (where: string, diagnostics: string) =>
      `Help me diagnose what is wrong here (\`${where}\`):\n${diagnostics}\nExplain the cause first, then the smallest change; I will make the edit myself.`,
    quiz: (where: string) => `Quiz me on this code (\`${where}\`, closed book): do not reveal the answer; ask me one question at a time and comment after I answer.`,
    diagnosticsNone: 'The editor reports no problem here; check the logic itself.',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] line ${line}: ${message}`,
    truncated: (n: number) => `(The selection is long; only its first ${n} characters are attached.)`,
    noEditor: 'Open a file in the editor first.',
    doneExplain: 'Asked the coach about the selected code.',
    doneDiagnose: 'Asked the coach to diagnose this spot.',
    doneQuiz: 'Asked the coach to quiz you on this code.',
  },
  "es-ES": {
    explain: (where: string) => `Ayúdame a entender este código (\`${where}\`): explica qué hace cada parte, por qué está escrito así y dónde sería más fácil equivocarse al cambiarlo.`,
    diagnose: (where: string, diagnostics: string) =>
      `Ayúdame a diagnosticar qué falla aquí (\`${where}\`):\n${diagnostics}\nExplica primero la causa y luego el cambio más pequeño; la edición la hago yo.`,
    quiz: (where: string) => `Pregúntame sobre este código (\`${where}\`, a libro cerrado): no reveles la respuesta; hazme una pregunta cada vez y comenta cuando responda.`,
    diagnosticsNone: 'El editor no informa ningún problema aquí; revisa la lógica en sí.',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] línea ${line}: ${message}`,
    truncated: (n: number) => `(La selección es larga; solo se adjuntan los primeros ${n} caracteres.)`,
    noEditor: 'Abre primero un archivo en el editor.',
    doneExplain: 'Se preguntó al coach por el código seleccionado.',
    doneDiagnose: 'Se pidió al coach que diagnosticara este punto.',
    doneQuiz: 'Se pidió al coach que te pregunte sobre este código.',
  },
  "fr-FR": {
    explain: (where: string) => `Aide-moi à comprendre ce code (\`${where}\`) : explique ce que fait chaque partie, pourquoi il est écrit ainsi, et où une modification risquerait le plus de casser quelque chose.`,
    diagnose: (where: string, diagnostics: string) =>
      `Aide-moi à diagnostiquer ce qui ne va pas ici (\`${where}\`) :\n${diagnostics}\nExplique d’abord la cause, puis la modification la plus petite ; je ferai la modification moi-même.`,
    quiz: (where: string) => `Interroge-moi sur ce code (\`${where}\`, à livre fermé) : ne donne pas la réponse ; pose-moi une question à la fois et commente après ma réponse.`,
    diagnosticsNone: 'L’éditeur ne signale aucun problème ici ; vérifie la logique elle-même.',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] ligne ${line} : ${message}`,
    truncated: (n: number) => `(La sélection est longue ; seuls les ${n} premiers caractères sont joints.)`,
    noEditor: 'Ouvre d’abord un fichier dans l’éditeur.',
    doneExplain: 'Le coach a été interrogé sur le code sélectionné.',
    doneDiagnose: 'Le coach a été prié de diagnostiquer cet endroit.',
    doneQuiz: 'Le coach a été prié de t’interroger sur ce code.',
  },
  "de-DE": {
    explain: (where: string) => `Hilf mir, diesen Code zu verstehen (\`${where}\`): erkläre, was jeder Teil tut, warum er so geschrieben ist, und wo eine Änderung am leichtesten schiefgeht.`,
    diagnose: (where: string, diagnostics: string) =>
      `Hilf mir zu diagnostizieren, was hier nicht stimmt (\`${where}\`):\n${diagnostics}\nErkläre zuerst die Ursache, dann die kleinste Änderung; die Änderung nehme ich selbst vor.`,
    quiz: (where: string) => `Frag mich zu diesem Code ab (\`${where}\`, geschlossenes Buch): verrate die Antwort nicht; stell mir jeweils eine Frage und kommentiere nach meiner Antwort.`,
    diagnosticsNone: 'Der Editor meldet hier kein Problem; prüfe die Logik selbst.',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] Zeile ${line}: ${message}`,
    truncated: (n: number) => `(Die Auswahl ist lang; es sind nur die ersten ${n} Zeichen angehängt.)`,
    noEditor: 'Öffne zuerst eine Datei im Editor.',
    doneExplain: 'Den Coach zum ausgewählten Code gefragt.',
    doneDiagnose: 'Den Coach gebeten, diese Stelle zu diagnostizieren.',
    doneQuiz: 'Den Coach gebeten, dich zu diesem Code abzufragen.',
  },
  "ja-JP": {
    explain: (where: string) => `このコードを理解できるよう教えてください（\`${where}\`）。各部が何をしているか、なぜこのように書かれているか、変更時に一番ミスしやすいところを順に説明してください。`,
    diagnose: (where: string, diagnostics: string) =>
      `ここでの問題を診断してください（\`${where}\`）。\n${diagnostics}\nまず原因を説明し、その後で最小の修正案を出してください。編集は自分で行います。`,
    quiz: (where: string) => `このコードについてクイズを出してください（\`${where}\`、閉じた本で）。答えは見せず、一度に一つ質問し、私が答えてからコメントしてください。`,
    diagnosticsNone: 'エディターはここに問題を報告していません。ロジックそのものを確認してください。',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] ${line} 行目: ${message}`,
    truncated: (n: number) => `（選択範囲が長いため、最初の ${n} 文字のみ添付しています。）`,
    noEditor: 'まずエディターでファイルを開いてください。',
    doneExplain: '選択したコードについてコーチに質問しました。',
    doneDiagnose: 'ここを診断するようコーチに依頼しました。',
    doneQuiz: 'このコードを出題するようコーチに依頼しました。',
  },
  "ko-KR": {
    explain: (where: string) => `이 코드를 이해하도록 도와주세요(\`${where}\`). 각 부분이 하는 일, 이렇게 쓴 이유, 그리고 바꿀 때 가장 실수하기 쉬운 곳을 차례로 설명해 주세요.`,
    diagnose: (where: string, diagnostics: string) =>
      `여기서 무엇이 문제인지 진단해 주세요(\`${where}\`).\n${diagnostics}\n먼저 원인을 설명한 뒤 가장 작은 수정 방안을 주세요. 수정은 제가 직접 하겠습니다.`,
    quiz: (where: string) => `이 코드로 퀴즈를 내주세요(\`${where}\`, 닫은 책). 답은 보여주지 말고, 한 번에 한 문제씩 내고 제가 답한 뒤에 코멘트해 주세요.`,
    diagnosticsNone: '에디터가 여기에 문제를 보고하지 않았습니다. 논리 자체를 확인해 주세요.',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] ${line}줄: ${message}`,
    truncated: (n: number) => `(선택 범위가 길어 처음 ${n}자만 첨부했습니다.)`,
    noEditor: '먼저 에디터에서 파일을 여세요.',
    doneExplain: '선택한 코드에 대해 코치에게 물었습니다.',
    doneDiagnose: '이 부분을 진단해 달라고 코치에게 요청했습니다.',
    doneQuiz: '이 코드로 문제를 내 달라고 코치에게 요청했습니다.',
  },
  "pt-BR": {
    explain: (where: string) => `Ajude-me a entender este código (\`${where}\`): explique o que cada parte faz, por que foi escrita assim e onde uma mudança mais facilmente daria errado.`,
    diagnose: (where: string, diagnostics: string) =>
      `Ajude-me a diagnosticar o que está errado aqui (\`${where}\`):\n${diagnostics}\nExplique primeiro a causa e depois a menor mudança; a edição eu mesmo faço.`,
    quiz: (where: string) => `Me pergunte sobre este código (\`${where}\`, livro fechado): não revele a resposta; faça uma pergunta de cada vez e comente depois que eu responder.`,
    diagnosticsNone: 'O editor não relata problema algum aqui; verifique a lógica em si.',
    diagnosticLine: (severity: string, line: number, message: string) => `- [${severity}] linha ${line}: ${message}`,
    truncated: (n: number) => `(A seleção é longa; apenas os primeiros ${n} caracteres foram anexados.)`,
    noEditor: 'Abra um arquivo no editor primeiro.',
    doneExplain: 'O coach foi perguntado sobre o código selecionado.',
    doneDiagnose: 'O coach foi pedido a diagnosticar este ponto.',
    doneQuiz: 'O coach foi pedido a lhe perguntar sobre este código.',
  },
} as const;

type SelectionCopy = (typeof EDITOR_SELECTION_COPY)[ComposerLanguage];

function doneMessage(copy: SelectionCopy, kind: EditorQuestion): string {
  if (kind === 'explain') return copy.doneExplain;
  if (kind === 'diagnose') return copy.doneDiagnose;
  return copy.doneQuiz;
}

function severityLabel(severity: vscode.DiagnosticSeverity | undefined): string {
  if (severity === vscode.DiagnosticSeverity.Error) return 'Error';
  if (severity === vscode.DiagnosticSeverity.Warning) return 'Warning';
  if (severity === vscode.DiagnosticSeverity.Information) return 'Info';
  return 'Hint';
}

function formatEditorQuestion(
  kind: EditorQuestion,
  input: {
    code: string;
    languageId: string;
    where: string;
    diagnostics: Array<{ severity?: vscode.DiagnosticSeverity; line: number; message: string }>;
    truncated: boolean;
  },
  language: ComposerLanguage,
): string {
  const copy = EDITOR_SELECTION_COPY[language] ?? EDITOR_SELECTION_COPY['en-US'];
  const code = input.code.replace(/\s+$/, '');
  const block = formatMarkdownCodeBlock(code, input.languageId);
  const note = input.truncated ? copy.truncated(MAX_SELECTION_CHARS) : '';
  if (kind === 'diagnose') {
    const list = input.diagnostics.length
      ? input.diagnostics.map((item) => copy.diagnosticLine(severityLabel(item.severity), item.line, item.message)).join('\n')
      : copy.diagnosticsNone;
    return `${copy.diagnose(input.where, list)}\n\n${block}${note}`;
  }
  const question = kind === 'explain' ? copy.explain(input.where) : copy.quiz(input.where);
  return `${question}\n\n${block}${note}`;
}

export async function askCoachAboutEditorSelectionCommand(
  context: CommandContext,
  kind: EditorQuestion,
): Promise<CommandExecutionResult> {
  const language: ComposerLanguage = resolveHostCommandLanguage(context);
  const copy = EDITOR_SELECTION_COPY[language] ?? EDITOR_SELECTION_COPY['en-US'];
  const editor = resolveUsableTextEditor(context.trustGuard);
  const document = editor?.document;
  if (!editor || !document) {
    return { ok: false, message: copy.noEditor };
  }

  // A selection is the question; without one, the line under the cursor is.
  const range = editor.selection.isEmpty
    ? document.lineAt(editor.selection.active.line).range
    : editor.selection;
  const { text: code, truncated } = readBoundedSelectionText(document, range, MAX_SELECTION_CHARS);
  if (!code.trim()) {
    return { ok: false, message: copy.noEditor };
  }
  if (looksLikeBinaryText(code)) {
    return { ok: false, message: documentSafetyCopy(language, 'binarySelectionUnsupported') };
  }

  const where = formatDocumentWhereLabel(document, range);
  const diagnostics = kind === 'diagnose'
    ? vscode.languages
        .getDiagnostics(document.uri)
        .filter((item) => item.range.intersection(range) !== undefined)
        .slice(0, 12)
        .map((item) => ({
          severity: item.severity,
          line: item.range.start.line + 1,
          message: item.message.split('\n')[0],
        }))
    : [];

  const draft = formatEditorQuestion(kind, { code, languageId: document.languageId, where, diagnostics, truncated }, language);

  await (context.workbench.revealActiveSurface
    ? context.workbench.revealActiveSurface()
    : context.workbench.show());
  await context.workbench.syncState();
  // Sent at once: the learner asked from the code, not from the composer.
  await context.workbench.postMessage({
    type: 'ui/coachPrompt',
    payload: {
      draft,
      source: 'commandPalette',
      submit: true,
      ...(kind === 'quiz' ? { closedBookAssessment: true } : {}),
    },
  });
  return { ok: true, message: doneMessage(copy, kind) };
}
