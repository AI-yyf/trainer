import * as path from 'node:path';
import * as vscode from 'vscode';

import type { ComposerLanguage } from '../../../shared/src/types';

export const MAX_EVALUATION_FILE_CHARS = 1_000_000;
export const MAX_CONTEXT_FILE_CHARS = 256_000;
export const MAX_CONTEXT_SELECTION_CHARS = 32_000;
export const MAX_LIVE_SELECTION_CHARS = 8_000;
export const MAX_IMPORT_HEAD_CHARS = 32_768;
export const MAX_WORKSPACE_SNAPSHOT_FILE_BYTES = 1_000_000;

export interface DocumentSafetyCopy {
  binaryFileUnsupported: string;
  fileTooLargeToEvaluate: string;
  binarySelectionUnsupported: string;
  untitledFileSaveFirst: string;
  nonEditablePaneFocusFile: string;
}

export const DOCUMENT_SAFETY_COPY: Record<ComposerLanguage, DocumentSafetyCopy> = {
  'zh-CN': {
    binaryFileUnsupported: '当前文件包含二进制数据，无法作为代码文本进行分析或验证。',
    fileTooLargeToEvaluate: '当前文件超过 1 MB，请选中需要检查的代码片段后再验证。',
    binarySelectionUnsupported: '所选内容包含二进制数据，无法发送到教练对话。',
    untitledFileSaveFirst: '未保存的临时草稿无法直接运行文件验证。请先保存到本地，或选中代码使用“验证所选片段”。',
    nonEditablePaneFocusFile: '当前聚焦在对比视图、输出或调试面板，请先切回可编辑的代码文件后再验证。',
  },
  'en-US': {
    binaryFileUnsupported: 'This file contains binary data and cannot be analyzed or verified as source text.',
    fileTooLargeToEvaluate: 'This file is larger than 1 MB. Select the code section you want checked and try again.',
    binarySelectionUnsupported: 'The selected content contains binary data and cannot be sent to the coach.',
    untitledFileSaveFirst: 'Unsaved untitled drafts cannot be verified as a file yet. Save the file first, or select code and verify the selection.',
    nonEditablePaneFocusFile: 'Focus is on a diff, Output, or Debug pane. Switch back to an editable code file before verifying.',
  },
  'es-ES': {
    binaryFileUnsupported: 'Este archivo contiene datos binarios y no se puede analizar ni verificar como texto de código.',
    fileTooLargeToEvaluate: 'Este archivo supera 1 MB. Selecciona el bloque de código que quieres revisar e inténtalo de nuevo.',
    binarySelectionUnsupported: 'El contenido seleccionado contiene datos binarios y no se puede enviar al tutor.',
    untitledFileSaveFirst: 'Los borradores sin guardar no se pueden verificar como archivo. Guárdalo primero o selecciona el código para verificar la selección.',
    nonEditablePaneFocusFile: 'El foco está en un panel de diferencias, Salida o Depuración. Vuelve a un archivo de código editable antes de verificar.',
  },
  'fr-FR': {
    binaryFileUnsupported: 'Ce fichier contient des données binaires et ne peut pas être analysé ni vérifié comme code texte.',
    fileTooLargeToEvaluate: 'Ce fichier dépasse 1 Mo. Sélectionnez la portion de code à vérifier puis réessayez.',
    binarySelectionUnsupported: 'Le contenu sélectionné contient des données binaires et ne peut pas être envoyé au coach.',
    untitledFileSaveFirst: 'Les brouillons non enregistrés ne peuvent pas être vérifiés en tant que fichier. Enregistrez d’abord le fichier ou vérifiez une sélection.',
    nonEditablePaneFocusFile: 'Le focus est sur un panneau de diff, Sortie ou Débogage. Revenez sur un fichier de code modifiable avant de vérifier.',
  },
  'de-DE': {
    binaryFileUnsupported: 'Diese Datei enthält Binärdaten und kann nicht als Quelltext analysiert oder geprüft werden.',
    fileTooLargeToEvaluate: 'Diese Datei ist größer als 1 MB. Markiere den zu prüfenden Codeabschnitt und versuche es erneut.',
    binarySelectionUnsupported: 'Die Auswahl enthält Binärdaten und kann nicht an den Coach gesendet werden.',
    untitledFileSaveFirst: 'Ungespeicherte Entwürfe können noch nicht als Datei geprüft werden. Speichere die Datei zuerst oder prüfe eine Markierung.',
    nonEditablePaneFocusFile: 'Der Fokus liegt auf einer Diff-, Ausgabe- oder Debug-Ansicht. Wechsle vor dem Prüfen zurück zu einer bearbeitbaren Codedatei.',
  },
  'ja-JP': {
    binaryFileUnsupported: 'このファイルにはバイナリデータが含まれているため、テキストとして分析・検証できません。',
    fileTooLargeToEvaluate: 'このファイルは 1 MB を超えています。確認したいコード範囲を選択して再度お試しください。',
    binarySelectionUnsupported: '選択範囲にバイナリデータが含まれているため、コーチに送信できません。',
    untitledFileSaveFirst: '未保存の無題ファイルはファイル検証できません。先に保存するか、コードを選択して選択範囲を検証してください。',
    nonEditablePaneFocusFile: '現在は差分・出力・デバッグパネルにフォーカスがあります。編集可能なコードファイルに切り替えてから検証してください。',
  },
  'ko-KR': {
    binaryFileUnsupported: '이 파일에는 바이너리 데이터가 포함되어 있어 소스 텍스트로 분석하거나 검증할 수 없습니다.',
    fileTooLargeToEvaluate: '이 파일은 1 MB를 초과합니다. 확인할 코드 영역을 선택한 뒤 다시 시도하세요.',
    binarySelectionUnsupported: '선택한 내용에 바이너리 데이터가 포함되어 있어 코치에게 보낼 수 없습니다.',
    untitledFileSaveFirst: '저장되지 않은 제목 없음 문서는 파일 검증을 실행할 수 없습니다. 먼저 저장하거나 코드를 선택해 선택 영역 검증을 사용하세요.',
    nonEditablePaneFocusFile: '현재 Diff, 출력 또는 디버그 창에 포커스가 있습니다. 편집 가능한 코드 파일로 전환한 뒤 다시 검증하세요.',
  },
  'pt-BR': {
    binaryFileUnsupported: 'Este arquivo contém dados binários e não pode ser analisado ou verificado como texto de código.',
    fileTooLargeToEvaluate: 'Este arquivo tem mais de 1 MB. Selecione o trecho de código que deseja verificar e tente novamente.',
    binarySelectionUnsupported: 'O conteúdo selecionado contém dados binários e não pode ser enviado ao coach.',
    untitledFileSaveFirst: 'Rascunhos sem título ainda não podem ser verificados como arquivo. Salve o arquivo primeiro ou selecione o código para verificar a seleção.',
    nonEditablePaneFocusFile: 'O foco está em um painel de diff, Saída ou Depuração. Volte para um arquivo de código editável antes de verificar.',
  },
};

export function documentSafetyCopy(
  language: ComposerLanguage | undefined,
  key: keyof DocumentSafetyCopy,
): string {
  const table = DOCUMENT_SAFETY_COPY[language ?? 'en-US'] ?? DOCUMENT_SAFETY_COPY['en-US'];
  return table[key];
}

/**
 * Detect NUL bytes or a high density of non-printable control / replacement
 * characters in the leading window so binary files never reach HTTP payloads.
 */
export function looksLikeBinaryText(text: string): boolean {
  if (!text) {
    return false;
  }
  const sampleLen = Math.min(text.length, 8_192);
  let suspect = 0;
  for (let index = 0; index < sampleLen; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0) {
      return true;
    }
    if ((code < 0x09 || (code >= 0x0e && code <= 0x1f) || code === 0xfffd)) {
      suspect += 1;
    }
  }
  return sampleLen >= 64 && suspect / sampleLen > 0.15;
}

/**
 * Estimate document character length without copying the entire buffer into JS
 * memory when `offsetAt` and `lineAt` are available.
 */
export function estimateDocumentCharLength(document: vscode.TextDocument): number {
  try {
    if (
      typeof document.lineCount === 'number' &&
      document.lineCount > 0 &&
      typeof document.lineAt === 'function' &&
      typeof document.offsetAt === 'function'
    ) {
      const lastLine = document.lineAt(document.lineCount - 1);
      if (lastLine?.range?.end) {
        const estimated = document.offsetAt(lastLine.range.end);
        if (Number.isFinite(estimated) && estimated >= 0) {
          return estimated;
        }
      }
    }
  } catch {
    // Fall back to line sampling or full getText in synthetic test doubles.
  }
  try {
    return document.getText().length;
  } catch {
    return 0;
  }
}

/**
 * Read up to `maxChars` from the start of a document without allocating a
 * multi-megabyte string for huge files.
 */
export function readBoundedDocumentHead(
  document: vscode.TextDocument,
  maxChars: number,
): { text: string; truncated: boolean } {
  const limit = Math.max(0, Math.floor(maxChars));
  if (limit === 0) {
    return { text: '', truncated: true };
  }
  try {
    const estimated = estimateDocumentCharLength(document);
    if (
      estimated > limit &&
      typeof document.positionAt === 'function' &&
      typeof vscode.Position === 'function' &&
      typeof vscode.Range === 'function'
    ) {
      const endPos = document.positionAt(limit);
      const bounded = document.getText(new vscode.Range(new vscode.Position(0, 0), endPos));
      return {
        text: bounded.length > limit ? bounded.slice(0, limit) : bounded,
        truncated: true,
      };
    }
    if (estimated > limit && typeof document.lineAt === 'function' && typeof document.lineCount === 'number') {
      const chunks: string[] = [];
      let total = 0;
      for (let line = 0; line < document.lineCount && total < limit; line += 1) {
        const lineText = document.lineAt(line).text;
        const piece = chunks.length > 0 ? `\n${lineText}` : lineText;
        const remaining = limit - total;
        chunks.push(piece.length > remaining ? piece.slice(0, remaining) : piece);
        total += Math.min(piece.length, remaining);
      }
      return { text: chunks.join(''), truncated: true };
    }
  } catch {
    // Fall through to safe full-read slice below.
  }
  try {
    const raw = document.getText();
    if (raw.length > limit) {
      return { text: raw.slice(0, limit), truncated: true };
    }
    return { text: raw, truncated: false };
  } catch {
    return { text: '', truncated: false };
  }
}

/**
 * Read up to `maxChars` of an editor selection without copying a 5MB Ctrl+A
 * selection across postMessage or HTTP boundaries.
 */
export function readBoundedSelectionText(
  document: vscode.TextDocument,
  selection: vscode.Selection | vscode.Range | undefined,
  maxChars: number,
): { text: string; truncated: boolean } {
  if (!selection) {
    return { text: '', truncated: false };
  }
  const limit = Math.max(0, Math.floor(maxChars));
  try {
    if (
      typeof document.offsetAt === 'function' &&
      typeof document.positionAt === 'function' &&
      typeof vscode.Range === 'function'
    ) {
      const startOffset = document.offsetAt(selection.start);
      const endOffset = document.offsetAt(selection.end);
      if (Number.isFinite(startOffset) && Number.isFinite(endOffset) && endOffset - startOffset > limit) {
        const boundedEnd = document.positionAt(startOffset + limit);
        const bounded = document.getText(new vscode.Range(selection.start, boundedEnd));
        return {
          text: bounded.length > limit ? bounded.slice(0, limit) : bounded,
          truncated: true,
        };
      }
    }
  } catch {
    // Fall back to bounded getText(selection) below.
  }
  try {
    const raw = document.getText(selection);
    if (raw.length > limit) {
      return { text: raw.slice(0, limit), truncated: true };
    }
    return { text: raw, truncated: false };
  } catch {
    return { text: '', truncated: false };
  }
}

/**
 * True when a document URI refers to a virtual buffer (`untitled:` etc.) that
 * does NOT correspond to a real filesystem path on disk.
 */
export function isVirtualUntitledDocument(document: vscode.TextDocument | undefined): boolean {
  const scheme = typeof document?.uri?.scheme === 'string'
    ? document.uri.scheme.trim().toLowerCase()
    : '';
  return scheme === 'untitled';
}

/**
 * Human-readable location tag for editor prompts, handling workspace files,
 * untitled scratchpads (`Untitled-1:1-5`), and notebook cells (`lab.ipynb (cell):1-5`).
 */
export function formatDocumentWhereLabel(
  document: vscode.TextDocument,
  range: vscode.Range,
): string {
  const scheme = typeof document.uri?.scheme === 'string'
    ? document.uri.scheme.trim().toLowerCase()
    : 'file';
  const lineSpan = `${range.start.line + 1}${
    range.end.line > range.start.line ? `-${range.end.line + 1}` : ''
  }`;
  if (scheme === 'untitled') {
    const rawName = (document.uri.path || document.uri.fsPath || 'Untitled').replace(/^\/+/, '');
    const label = path.basename(rawName) || 'Untitled';
    return `${label}:${lineSpan}`;
  }
  const relative = typeof vscode.workspace?.asRelativePath === 'function'
    ? vscode.workspace.asRelativePath(document.uri, false)
    : path.basename(document.uri.fsPath || document.uri.path || 'file');
  if (scheme === 'vscode-notebook-cell') {
    return `${relative} (cell):${lineSpan}`;
  }
  return `${relative}:${lineSpan}`;
}

/**
 * Wrap code in a Markdown fence long enough that any triple-backtick sequence
 * inside the snippet cannot prematurely terminate the code block.
 */
export function formatMarkdownCodeBlock(code: string, languageId: string): string {
  let longestBackticks = 0;
  for (const match of code.matchAll(/`+/g)) {
    if (match[0].length > longestBackticks) {
      longestBackticks = match[0].length;
    }
  }
  const fence = '`'.repeat(Math.max(3, longestBackticks + 1));
  const lang = languageId.trim();
  return `${fence}${lang}\n${code}\n${fence}`;
}

const NON_EDITABLE_DIFF_OR_CHROME_SCHEMES = new Set([
  'git',
  'gitlens',
  'vscode-scm',
  'output',
  'debug',
  'vscode-userdata',
  'vscode-terminal',
  'search-editor',
  'extension-output',
  'vscode-notebook-cell-output',
]);

/**
 * When `Evaluate current file` has no usable target document because the user
 * focused a Git diff, Output, Debug, or settings pane, return a plain 1-Glance
 * explanation so they know to switch back to an editable file tab.
 */
export function nonEditableActivePaneMessage(
  activeEditor: vscode.TextEditor | undefined,
  language: ComposerLanguage | undefined,
): string | undefined {
  const scheme = typeof activeEditor?.document?.uri?.scheme === 'string'
    ? activeEditor.document.uri.scheme.trim().toLowerCase()
    : '';
  if (scheme && NON_EDITABLE_DIFF_OR_CHROME_SCHEMES.has(scheme)) {
    return documentSafetyCopy(language, 'nonEditablePaneFocusFile');
  }
  return undefined;
}

/**
 * Safely read a TextDocument for file evaluation, rejecting untitled drafts,
 * >1MB huge files, and binary payloads with 1-Glance localized explanations.
 */
export function readSafeDocumentForEvaluation(
  document: vscode.TextDocument,
  language: ComposerLanguage | undefined,
): { ok: true; text: string } | { ok: false; message: string } {
  if (isVirtualUntitledDocument(document)) {
    return { ok: false, message: documentSafetyCopy(language, 'untitledFileSaveFirst') };
  }
  if (estimateDocumentCharLength(document) > MAX_EVALUATION_FILE_CHARS) {
    return { ok: false, message: documentSafetyCopy(language, 'fileTooLargeToEvaluate') };
  }
  const { text, truncated } = readBoundedDocumentHead(document, MAX_EVALUATION_FILE_CHARS);
  if (truncated) {
    return { ok: false, message: documentSafetyCopy(language, 'fileTooLargeToEvaluate') };
  }
  if (looksLikeBinaryText(text)) {
    return { ok: false, message: documentSafetyCopy(language, 'binaryFileUnsupported') };
  }
  return { ok: true, text };
}
