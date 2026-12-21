import { promises as fs } from 'node:fs';
import * as path from 'node:path';

import * as vscode from 'vscode';

import type { CommandContext } from '../core/commandContext';
import type { CommandExecutionResult } from '../core/types';
import type { ComposerLanguage } from '../../../shared/src/types';
import { resolveHostCommandLanguage } from './hostCommandCopy';
import { getRuntimeWorkspaceContext } from './workspaceContext';
import { PDF_STUDY_VIEW_TYPE, PdfStudyEditorProvider } from '../features/pdf/pdfjsViewer';

/**
 * Open a project or library file the coach named, read-only, at the line or PDF
 * page it named. Only files inside this project or its managed Trainer Library
 * open; references that climb outside allowed roots are refused after symlink
 * resolution.
 */

const HIGHLIGHT_MS = 4000;
const MAX_SEARCH_RESULTS = 60;

/** Host-side copy, localized per the workspace's response language. */
export const WORKSPACE_FILE_COPY = {
  "zh-CN": {
    noFile: "没有指定要打开的文件。",
    notFound: "当前项目里没有找到「{path}」。",
    outsideProject: "「{path}」在当前项目之外，不会打开。",
    cannotOpen: "「{path}」无法作为文本打开。",
  },
  "en-US": {
    noFile: "No file was named to open.",
    notFound: "Could not find \"{path}\" in the current project.",
    outsideProject: "\"{path}\" is outside the current project and will not be opened.",
    cannotOpen: "\"{path}\" could not be opened as text.",
  },
  "es-ES": {
    noFile: "No se indicó ningún archivo para abrir.",
    notFound: "No se encontró \"{path}\" en el proyecto actual.",
    outsideProject: "\"{path}\" está fuera del proyecto actual y no se abrirá.",
    cannotOpen: "\"{path}\" no se pudo abrir como texto.",
  },
  "fr-FR": {
    noFile: "Aucun fichier à ouvrir n'a été indiqué.",
    notFound: "« {path} » est introuvable dans le projet actuel.",
    outsideProject: "« {path} » est hors du projet actuel et ne sera pas ouvert.",
    cannotOpen: "« {path} » n'a pas pu être ouvert comme texte.",
  },
  "de-DE": {
    noFile: "Es wurde keine Datei zum Öffnen angegeben.",
    notFound: "„{path}“ wurde im aktuellen Projekt nicht gefunden.",
    outsideProject: "„{path}“ liegt außerhalb des aktuellen Projekts und wird nicht geöffnet.",
    cannotOpen: "„{path}“ konnte nicht als Text geöffnet werden.",
  },
  "ja-JP": {
    noFile: "開くファイルが指定されていません。",
    notFound: "現在のプロジェクトに「{path}」が見つかりません。",
    outsideProject: "「{path}」は現在のプロジェクトの外なので開きません。",
    cannotOpen: "「{path}」をテキストとして開けませんでした。",
  },
  "ko-KR": {
    noFile: "열 파일이 지정되지 않았습니다.",
    notFound: "현재 프로젝트에서 \"{path}\"을(를) 찾을 수 없습니다.",
    outsideProject: "\"{path}\"은(는) 현재 프로젝트 밖에 있어 열지 않습니다.",
    cannotOpen: "\"{path}\"을(를) 텍스트로 열 수 없습니다.",
  },
  "pt-BR": {
    noFile: "Nenhum arquivo foi indicado para abrir.",
    notFound: "Não foi possível encontrar \"{path}\" no projeto atual.",
    outsideProject: "\"{path}\" está fora do projeto atual e não será aberto.",
    cannotOpen: "\"{path}\" não pôde ser aberto como texto.",
  },
} as const;

let highlightType: vscode.TextEditorDecorationType | undefined;
let highlightTimer: ReturnType<typeof setTimeout> | undefined;

const hostLanguage = (context: CommandContext): ComposerLanguage => resolveHostCommandLanguage(context);

function say(language: ComposerLanguage, key: keyof (typeof WORKSPACE_FILE_COPY)['en-US'], values: Record<string, string>): string {
  const template: string = WORKSPACE_FILE_COPY[language][key];
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}

function parseLine(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    return undefined;
  }
  return Math.min(Math.floor(value), 1_000_000);
}

function isAbsolutePath(candidatePath: string): boolean {
  return candidatePath.startsWith('/') || /^[A-Za-z]:\//.test(candidatePath);
}

/** A URI with the remote scheme and authority of the open folder, when the folder is remote. */
function uriOnWorkspaceFileSystem(targetPath: string, template: vscode.Uri | undefined): vscode.Uri {
  if (template && template.scheme !== 'file') {
    return vscode.Uri.from({ scheme: template.scheme, authority: template.authority, path: targetPath });
  }
  return vscode.Uri.file(targetPath);
}

/** The folders a project file may live in: the canonical project path, then the open folders. */
function rootUris(context: CommandContext): vscode.Uri[] {
  const uris: vscode.Uri[] = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri);
  const canonical = String(getRuntimeWorkspaceContext(context).canonicalProjectPath ?? '').trim();
  if (!canonical) {
    return uris;
  }
  const template = uris[0];
  let asUri: vscode.Uri | undefined;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(canonical)) { try { asUri = vscode.Uri.parse(canonical, true); } catch { asUri = undefined; } }
  if (asUri && asUri.scheme.length > 1) {
    uris.unshift(asUri);
  } else if (template && template.scheme !== 'file') {
    uris.unshift(uriOnWorkspaceFileSystem(canonical, template));
  } else {
    uris.unshift(vscode.Uri.file(canonical));
  }
  return uris;
}

/** Secondary read-only roots for the workspace's managed Trainer Library / sandbox. */
function libraryRootUris(context: CommandContext): vscode.Uri[] {
  const state = context.getHostState();
  const admission = state.bootstrap?.memory?.workspace?.trainerWorkspace;
  const sandbox = state.bootstrap?.memory?.sandboxState;
  const candidates = [
    context.trainerWorkspace?.getRoot?.(),
    admission?.rootPath,
    sandbox?.sandboxRootPath,
    sandbox?.rootPath,
    sandbox?.workspaceRootPath,
  ];
  const seen = new Set<string>();
  const uris: vscode.Uri[] = [];
  for (const raw of candidates) {
    const cleaned = typeof raw === 'string' ? raw.trim() : '';
    if (!cleaned || (!isAbsolutePath(cleaned.replace(/\\/g, '/')))) {
      continue;
    }
    const uri = vscode.Uri.file(cleaned);
    const key = slash(uri);
    if (!seen.has(key)) {
      seen.add(key);
      uris.push(uri);
    }
  }
  return uris;
}

/** All allowed read-only roots: `<ProjectRoot>` first, then `<LibraryRoot>`. */
function allowedReadRoots(context: CommandContext): vscode.Uri[] {
  const seen = new Set<string>();
  const combined: vscode.Uri[] = [];
  for (const uri of [...rootUris(context), ...libraryRootUris(context)]) {
    const key = `${uri.scheme}://${uri.authority}${slash(uri)}`;
    if (!seen.has(key)) {
      seen.add(key);
      combined.push(uri);
    }
  }
  return combined;
}

async function isFile(uri: vscode.Uri): Promise<boolean> {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    return (stat.type & (vscode.FileType.File | vscode.FileType.SymbolicLink)) !== 0;
  } catch {
    return false;
  }
}

function slash(uri: vscode.Uri): string {
  return uri.path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Lexically inside `root`, on the same file system: `a/b` under `a`, never `ab` under `a`. */
function isUnderRoot(root: vscode.Uri, candidate: vscode.Uri): boolean {
  if (root.scheme !== candidate.scheme || root.authority !== candidate.authority) {
    return false;
  }
  const ignoreCase = root.scheme === 'file' && process.platform === 'win32';
  const rootPath = ignoreCase ? slash(root).toLowerCase() : slash(root);
  const target = ignoreCase ? slash(candidate).toLowerCase() : slash(candidate);
  return target === rootPath || target.startsWith(`${rootPath}/`);
}

/**
 * Whether the candidate really is inside `root`, links followed. On the local
 * disk both are resolved to their real paths, so a link inside the project
 * that leads out of it is caught. A remote file system cannot resolve links
 * from here, so a link is refused rather than trusted — on the file itself
 * and on every folder between the root and it (`docs -> ~/.ssh` leads out of
 * the project as surely as a link on the file). The root is the learner's
 * own choice of folder and is taken as given.
 */
async function confinedToRoot(
  context: CommandContext,
  root: vscode.Uri,
  candidate: vscode.Uri,
): Promise<boolean> {
  if (!isUnderRoot(root, candidate)) {
    return false;
  }
  if (candidate.scheme !== 'file') {
    try {
      const capabilities = await context.workspaceGateway?.capabilities();
      if (capabilities?.companionAvailable && capabilities.stat) {
        await context.workspaceGateway.stat(candidate);
        return true;
      }
    } catch {
      return false;
    }
    const below = slash(candidate).slice(slash(root).length + 1);
    let current = root;
    for (const segment of below ? below.split('/') : []) {
      current = vscode.Uri.joinPath(current, segment);
      try {
        const stat = await vscode.workspace.fs.stat(current);
        if ((stat.type & vscode.FileType.SymbolicLink) !== 0) {
          return false;
        }
      } catch {
        return false;
      }
    }
    return true;
  }
  try {
    const [realRoot, realTarget] = await Promise.all([fs.realpath(root.fsPath), fs.realpath(candidate.fsPath)]);
    return realTarget === realRoot || realTarget.startsWith(realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep);
  } catch {
    return false;
  }
}

async function isProjectFile(context: CommandContext, candidate: vscode.Uri): Promise<boolean> {
  if (!(await isFile(candidate))) {
    return false;
  }
  for (const root of allowedReadRoots(context)) {
    if (await confinedToRoot(context, root, candidate)) {
      return true;
    }
  }
  return false;
}

/**
 * The project or library file a reference names, or undefined. A relative path
 * is taken against each allowed root and an absolute one is honoured only when
 * it is already inside an allowed root; either way the file must prove it is
 * inside a root (see `confinedToRoot`), whatever the spelling.
 */
async function resolveFileUri(context: CommandContext, rawPath: string): Promise<vscode.Uri | undefined> {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const roots = allowedReadRoots(context);
  const direct: vscode.Uri[] = [];
  if (isAbsolutePath(normalized)) {
    const template = roots[0];
    const absolute = uriOnWorkspaceFileSystem(normalized, template);
    if (roots.some((root) => isUnderRoot(root, absolute))) {
      direct.push(absolute);
    } else if (roots.some((root) => root.scheme === 'file' && isUnderRoot(root, vscode.Uri.file(normalized)))) {
      direct.push(vscode.Uri.file(normalized));
    }
  } else {
    for (const root of roots) {
      direct.push(vscode.Uri.joinPath(root, normalized));
    }
  }
  for (const candidate of direct) {
    if (await isProjectFile(context, candidate)) {
      return candidate;
    }
  }
  // The coach may name a file by the tail of its path ("trainer/app.py" for
  // "<root>/src/trainer/app.py"): search the workspace and match the suffix.
  const base = normalized.split('/').pop();
  if (!base) {
    return undefined;
  }
  for (const root of (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri)) {
    const found = await vscode.workspace.findFiles(
      new vscode.RelativePattern(root, `**/${base}`),
      '**/{node_modules,.git,dist,out,build,.venv}/**',
      MAX_SEARCH_RESULTS,
    );
    for (const match of found) {
      if (!match.path.replace(/\\/g, '/').endsWith(`/${normalized}`)) {
        continue;
      }
      if (await isProjectFile(context, match)) {
        return match;
      }
    }
  }
  return undefined;
}

/**
 * True when a reference that resolved to nothing did so because it points
 * outside the project and library roots, so the learner hears that rather than "not found".
 */
async function pointsOutsideProject(context: CommandContext, rawPath: string): Promise<boolean> {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const roots = allowedReadRoots(context);
  const candidates = isAbsolutePath(normalized)
    ? [uriOnWorkspaceFileSystem(normalized, roots[0]), vscode.Uri.file(normalized)]
    : roots.map((root) => vscode.Uri.joinPath(root, normalized));
  return candidates.every((candidate) => !roots.some((root) => isUnderRoot(root, candidate)));
}

function ensureHighlightType(): vscode.TextEditorDecorationType {
  highlightType ??= vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
    overviewRulerColor: new vscode.ThemeColor('editorOverviewRuler.findMatchForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  return highlightType;
}

/** Mark the range for a few seconds; the next jump moves the mark. */
async function highlightRange(editor: vscode.TextEditor, range: vscode.Range): Promise<void> {
  if (highlightTimer) {
    clearTimeout(highlightTimer);
    highlightTimer = undefined;
  }
  for (const visible of vscode.window.visibleTextEditors) {
    visible.setDecorations(ensureHighlightType(), []);
  }
  if (editor.selection.isEmpty && range.isEmpty) {
    return;
  }
  editor.setDecorations(ensureHighlightType(), [range]);
  highlightTimer = setTimeout(() => {
    for (const visible of vscode.window.visibleTextEditors) {
      visible.setDecorations(ensureHighlightType(), []);
    }
    highlightTimer = undefined;
  }, HIGHLIGHT_MS);
  highlightTimer.unref?.();
}

export async function openWorkspaceFileCommand(
  context: CommandContext,
  payload?: unknown,
): Promise<CommandExecutionResult> {
  const record = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : undefined;
  const rawPathInput = typeof record?.path === 'string' ? record.path.trim() : '';
  const language = hostLanguage(context);
  if (!rawPathInput) return { ok: false, message: say(language, 'noFile', {}) };
  const pdfFragmentMatch = /\.pdf#(?:page=|p=)?(\d+)$/i.exec(rawPathInput);
  const rawPath = pdfFragmentMatch ? rawPathInput.slice(0, rawPathInput.lastIndexOf('#')) : rawPathInput;
  const pdfPage = parseLine(record?.page ?? (pdfFragmentMatch ? Number(pdfFragmentMatch[1]) : undefined));
  const line = parseLine(record?.line);
  const endLine = parseLine(record?.endLine);
  const uri = await resolveFileUri(context, rawPath);
  if (!uri) {
    const key = (await pointsOutsideProject(context, rawPath)) ? 'outsideProject' : 'notFound';
    return { ok: false, message: say(language, key, { path: rawPath }) };
  }
  if (/\.pdf$/i.test(uri.path) && typeof vscode.commands?.executeCommand === 'function') {
    if (pdfPage !== undefined) PdfStudyEditorProvider.requestOpenAtPage(uri, pdfPage);
    try {
      await vscode.commands.executeCommand('vscode.openWith', uri, PDF_STUDY_VIEW_TYPE, vscode.ViewColumn.Beside);
      return { ok: true };
    } catch { /* Fall back if custom editor command is unavailable in headless mock. */ }
  }
  const isLibraryMarkdown =
    line === undefined && /\.(?:md|markdown)$/i.test(uri.path) &&
    libraryRootUris(context).some((libRoot) => isUnderRoot(libRoot, uri)) &&
    !rootUris(context).some((projRoot) => isUnderRoot(projRoot, uri));
  if (isLibraryMarkdown) {
    try { await vscode.commands.executeCommand('markdown.showPreviewToSide', uri); return { ok: true }; } catch { /* fallback */ }
  }
  let document: vscode.TextDocument;
  try {
    document = await vscode.workspace.openTextDocument(uri);
  } catch (error) {
    return {
      ok: false,
      message: say(language, 'cannotOpen', { path: rawPath }),
      data: { reason: error instanceof Error ? error.message : String(error) },
    };
  }
  const lastLine = Math.max(document.lineCount - 1, 0);
  const startLine = line !== undefined ? Math.min(line, lastLine + 1) - 1 : 0;
  const stopLine = endLine !== undefined && line !== undefined
    ? Math.min(Math.max(endLine, line), lastLine + 1) - 1
    : startLine;
  const range = new vscode.Range(startLine, 0, stopLine, document.lineAt(stopLine).text.length);
  const editor = await vscode.window.showTextDocument(document, {
    preview: true,
    viewColumn: vscode.ViewColumn.Beside,
    preserveFocus: false,
    selection: range,
  });
  editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  // A line the coach named is marked for a moment; a file opened whole is not.
  if (line !== undefined) {
    await highlightRange(editor, range);
  }
  return { ok: true };
}
