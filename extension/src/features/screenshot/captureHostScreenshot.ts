/**
 * Desktop screenshot capture for VS Code surfaces (macOS / Windows / Linux).
 * Zero `node_modules` dependencies; invokes OS-native tools and cleans up
 * temporary files in a `finally` block.
 */

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import type { ComposerLanguage } from '../../../../shared/src/types';
import { getWebviewPreferredLanguage } from '../../commands/hostLanguageState';
import type { SurfaceAdapter } from '../../host/surfaceAdapter';
import { PdfStudyEditorProvider } from '../pdf/pdfjsViewer';

export interface ScreenshotHostCopy {
  macosPermissionDenied: string;
  openSystemSettings: string;
  macosPdfFallback: string;
  emptySelection: string;
  pasteFallback: string;
}

export const SCREENSHOT_HOST_COPY: Record<ComposerLanguage, ScreenshotHostCopy> = {
  'zh-CN': {
    macosPermissionDenied:
      'macOS 尚未允许 Visual Studio Code 进行屏幕录制。请在「系统设置 → 隐私与安全性 → 录屏与系统录音」中勾选 Visual Studio Code 并重启 VS Code；或先按 Cmd+Ctrl+Shift+4 截图再按 Cmd+V 粘贴。',
    openSystemSettings: '打开系统设置',
    macosPdfFallback:
      'macOS 尚未授权 Visual Studio Code 录屏，已为你切换至当前 PDF 的内置框选截图模式（按 Enter 截取整页，按 Esc 取消）。',
    emptySelection: '未框选到有效区域。请按住鼠标拖动框选区域，或按空格切换为点击窗口截图。',
    pasteFallback: '当前环境无法直接拉起系统截图。请先截图后按 Cmd/Ctrl+V 粘贴到输入框。',
  },
  'en-US': {
    macosPermissionDenied:
      'macOS has not granted Screen & System Audio Recording permission to Visual Studio Code. Enable Visual Studio Code in System Settings and restart VS Code, or press Cmd+Ctrl+Shift+4 then paste with Cmd+V.',
    openSystemSettings: 'Open System Settings',
    macosPdfFallback:
      'Screen Recording is not enabled for Visual Studio Code yet, so Trainer switched the visible PDF into built-in crop mode (Enter for full page, Esc to cancel).',
    emptySelection: 'No region was selected. Drag to select an area, or press Space to pick a window.',
    pasteFallback: 'Could not launch system screenshot here. Take a screenshot and paste it with Cmd/Ctrl+V.',
  },
  'es-ES': {
    macosPermissionDenied:
      'macOS aún no ha dado permiso de grabación de pantalla a Visual Studio Code. Actívalo en Ajustes del Sistema y reinicia VS Code, o pulsa Cmd+Ctrl+Shift+4 y pega con Cmd+V.',
    openSystemSettings: 'Abrir Ajustes del Sistema',
    macosPdfFallback:
      'La grabación de pantalla no está activada para Visual Studio Code; se abrió el recorte integrado del PDF (Enter para página completa, Esc para cancelar).',
    emptySelection: 'No se seleccionó ningún área. Arrastra para elegir una región o pulsa Espacio para capturar una ventana.',
    pasteFallback: 'No se pudo iniciar la captura del sistema. Toma una captura y pégala con Cmd/Ctrl+V.',
  },
  'fr-FR': {
    macosPermissionDenied:
      "macOS n'a pas encore autorisé l'enregistrement d'écran pour Visual Studio Code. Activez-le dans Réglages Système et redémarrez VS Code, ou appuyez sur Cmd+Ctrl+Shift+4 puis collez avec Cmd+V.",
    openSystemSettings: 'Ouvrir Réglages Système',
    macosPdfFallback:
      "L'enregistrement d'écran n'est pas activé pour Visual Studio Code ; le recadrage PDF intégré est activé (Entrée pour la page entière, Échap pour annuler).",
    emptySelection: 'Aucune zone sélectionnée. Faites glisser pour cadrer une zone ou appuyez sur Espace pour choisir une fenêtre.',
    pasteFallback: 'Impossible de lancer la capture système. Prenez une capture et collez-la avec Cmd/Ctrl+V.',
  },
  'de-DE': {
    macosPermissionDenied:
      'macOS hat Visual Studio Code noch keine Berechtigung für die Bildschirmaufnahme erteilt. Aktiviere Visual Studio Code in den Systemeinstellungen und starte VS Code neu, oder drücke Cmd+Ctrl+Shift+4 und füge mit Cmd+V ein.',
    openSystemSettings: 'Systemeinstellungen öffnen',
    macosPdfFallback:
      'Bildschirmaufnahme ist für Visual Studio Code nicht aktiviert. Das integrierte PDF-Zuschneiden wurde gestartet (Enter für ganze Seite, Esc zum Abbrechen).',
    emptySelection: 'Kein Bereich ausgewählt. Ziehe einen Bereich auf oder drücke die Leertaste für ein Fenster.',
    pasteFallback: 'System-Screenshot konnte nicht gestartet werden. Erstelle einen Screenshot und füge ihn mit Cmd/Ctrl+V ein.',
  },
  'ja-JP': {
    macosPermissionDenied:
      'macOS で Visual Studio Code の画面収録が許可されていません。システム設定で有効にして VS Code を再起動するか、Cmd+Ctrl+Shift+4 で撮影してから Cmd+V で貼り付けてください。',
    openSystemSettings: 'システム設定を開く',
    macosPdfFallback:
      '画面収録が未許可のため、表示中の PDF を内蔵の範囲選択モードに切り替えました（Enter でページ全体、Esc でキャンセル）。',
    emptySelection: '範囲が選択されませんでした。ドラッグして範囲を囲むか、Space キーでウィンドウを選択してください。',
    pasteFallback: 'システムのスクリーンショットを開始できませんでした。撮影後、Cmd/Ctrl+V で貼り付けてください。',
  },
  'ko-KR': {
    macosPermissionDenied:
      'macOS에서 Visual Studio Code의 화면 기록 권한이 허용되지 않았습니다. 시스템 설정에서 허용 후 VS Code를 재시작하거나, Cmd+Ctrl+Shift+4로 캡처한 뒤 Cmd+V로 붙여 넣으세요.',
    openSystemSettings: '시스템 설정 열기',
    macosPdfFallback:
      '화면 기록 권한이 없어 열려 있는 PDF를 내장 영역 캡처 모드로 전환했습니다(Enter 전체 페이지, Esc 취소).',
    emptySelection: '선택된 영역이 없습니다. 드래그하여 영역을 지정하거나 Space 키로 창을 선택하세요.',
    pasteFallback: '시스템 스크린샷을 실행할 수 없습니다. 캡처 후 Cmd/Ctrl+V로 붙여 넣어 주세요.',
  },
  'pt-BR': {
    macosPermissionDenied:
      'O macOS ainda não concedeu permissão de gravação de tela ao Visual Studio Code. Ative-o nos Ajustes do Sistema e reinicie o VS Code, ou pressione Cmd+Ctrl+Shift+4 e cole com Cmd+V.',
    openSystemSettings: 'Abrir Ajustes do Sistema',
    macosPdfFallback:
      'A gravação de tela não está ativa para o Visual Studio Code; o recorte integrado do PDF foi ativado (Enter para página inteira, Esc para cancelar).',
    emptySelection: 'Nenhuma área foi selecionada. Arraste para escolher uma região ou pressione Espaço para capturar uma janela.',
    pasteFallback: 'Não foi possível iniciar a captura do sistema. Tire uma captura e cole com Cmd/Ctrl+V.',
  },
};

const MAX_CAPTURE_BYTES = 15 * 1024 * 1024;
const RECT_ERROR_RE = /could not create image from rect/i;
const WINDOWS_CAPTURE_SCRIPT =
  'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; ' +
  '$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; ' +
  '$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; ' +
  '$g=[System.Drawing.Graphics]::FromImage($bmp); ' +
  '$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); ' +
  '$bmp.Save($env:TRAINER_SNAP_OUT,[System.Drawing.Imaging.ImageFormat]::Jpeg); ' +
  '$g.Dispose(); $bmp.Dispose()';
const LINUX_INTERACTIVE_TOOLS: ReadonlyArray<[string, (out: string) => string[]]> = [
  ['gnome-screenshot', (out) => ['-a', '-f', out]],
  ['spectacle', (out) => ['-r', '-b', '-n', '-o', out]],
  ['xfce4-screenshooter', (out) => ['-r', '-s', out]],
  ['scrot', (out) => ['-s', out]],
];
const LINUX_FALLBACK_TOOLS: ReadonlyArray<[string, (out: string) => string[]]> = [
  ['grim', (out) => [out]],
  ['gnome-screenshot', (out) => ['-f', out]],
];

type ExecFileFn = (
  file: string,
  args: string[],
  options: { timeout?: number; env?: NodeJS.ProcessEnv },
  callback: (error: (Error & { code?: string | number }) | null, stdout: string, stderr: string) => void,
) => unknown;

export interface CaptureHostScreenshotDeps {
  platform?: NodeJS.Platform;
  execFileImpl?: ExecFileFn;
  language?: ComposerLanguage;
  enterVisiblePdfCapture?: () => boolean;
  promptMacScreenPermission?: (message: string, actionLabel: string) => void;
  menuCloseDelayMs?: number;
}

interface CaptureRunResult {
  ok: boolean;
  bytes?: Buffer;
  mimeType: string;
  directAttach: boolean;
  cancelled?: boolean;
  permissionDenied?: boolean;
  emptySelection?: boolean;
  stderr: string;
}

let captureInFlight = false;

function runExecFile(
  execFileImpl: ExecFileFn,
  file: string,
  args: string[],
  options: { timeout: number; env?: NodeJS.ProcessEnv },
): Promise<{ error: (Error & { code?: string | number }) | null; stderr: string }> {
  return new Promise((resolve) => {
    try {
      execFileImpl(file, args, options, (error, _stdout, stderr) => {
        resolve({ error: error ?? null, stderr: String(stderr ?? '') });
      });
    } catch (thrown) {
      resolve({ error: thrown as Error & { code?: string | number }, stderr: '' });
    }
  });
}

function readCapturedFile(filePath: string): Buffer | undefined {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CAPTURE_BYTES) {
      return undefined;
    }
    return fs.readFileSync(filePath);
  } catch {
    return undefined;
  }
}

function sleepMs(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function defaultPromptMacPermission(message: string, actionLabel: string): void {
  void import('vscode')
    .then((vscode) => {
      if (typeof vscode.window?.showWarningMessage !== 'function') return;
      return vscode.window.showWarningMessage(message, actionLabel).then((picked) => {
        if (picked === actionLabel && typeof vscode.env?.openExternal === 'function') {
          void vscode.env.openExternal(
            vscode.Uri.parse('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'),
          );
        }
      });
    })
    .catch(() => undefined);
}

async function runMacCapture(execFileImpl: ExecFileFn, tmpDir: string): Promise<CaptureRunResult> {
  const probePath = path.join(tmpDir, 'probe.png');
  const probe = await runExecFile(execFileImpl, '/usr/sbin/screencapture', ['-R', '0,0,1,1', '-x', probePath], { timeout: 5_000 });
  const probeBytes = readCapturedFile(probePath);
  try { fs.rmSync(probePath, { force: true }); } catch { /* Best effort. */ }
  if (!probeBytes) {
    return { ok: false, mimeType: 'image/png', directAttach: true, permissionDenied: true, stderr: `${probe.stderr} ${probe.error?.message ?? ''}` };
  }
  const outPath = path.join(tmpDir, 'capture.png');
  const { error, stderr } = await runExecFile(execFileImpl, '/usr/sbin/screencapture', ['-i', '-x', outPath], { timeout: 60_000 });
  const bytes = readCapturedFile(outPath);
  if (bytes) {
    return { ok: true, bytes, mimeType: 'image/png', directAttach: true, stderr };
  }
  const combined = `${stderr} ${error?.message ?? ''}`;
  if (RECT_ERROR_RE.test(combined)) {
    return { ok: false, mimeType: 'image/png', directAttach: true, emptySelection: true, stderr: combined };
  }
  return { ok: false, mimeType: 'image/png', directAttach: true, cancelled: true, stderr: combined };
}

async function runWindowsCapture(execFileImpl: ExecFileFn, outPath: string): Promise<CaptureRunResult> {
  const { error, stderr } = await runExecFile(
    execFileImpl, 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_CAPTURE_SCRIPT],
    { timeout: 15_000, env: { ...process.env, TRAINER_SNAP_OUT: outPath } },
  );
  const bytes = readCapturedFile(outPath);
  return bytes
    ? { ok: true, bytes, mimeType: 'image/jpeg', directAttach: false, stderr }
    : { ok: false, mimeType: 'image/jpeg', directAttach: false, stderr: `${stderr} ${error?.message ?? ''}` };
}

async function runLinuxCapture(execFileImpl: ExecFileFn, outPath: string): Promise<CaptureRunResult> {
  let sawInteractive = false;
  let lastStderr = '';
  for (const [bin, makeArgs] of LINUX_INTERACTIVE_TOOLS) {
    const { error, stderr } = await runExecFile(execFileImpl, bin, makeArgs(outPath), { timeout: 60_000 });
    const bytes = readCapturedFile(outPath);
    if (bytes) return { ok: true, bytes, mimeType: 'image/png', directAttach: true, stderr };
    if (error?.code !== 'ENOENT') {
      sawInteractive = true;
      lastStderr = `${stderr} ${error?.message ?? ''}`;
      if (!/denied|permission|no display|cannot open display/i.test(lastStderr)) {
        return { ok: false, mimeType: 'image/png', directAttach: true, cancelled: true, stderr: lastStderr };
      }
    }
  }
  if (!sawInteractive) {
    for (const [bin, makeArgs] of LINUX_FALLBACK_TOOLS) {
      const { error, stderr } = await runExecFile(execFileImpl, bin, makeArgs(outPath), { timeout: 15_000 });
      const bytes = readCapturedFile(outPath);
      if (bytes) return { ok: true, bytes, mimeType: 'image/png', directAttach: false, stderr };
      if (error?.code !== 'ENOENT') lastStderr = `${stderr} ${error?.message ?? ''}`;
    }
  }
  return { ok: false, mimeType: 'image/png', directAttach: false, stderr: lastStderr };
}

export async function captureHostScreenshot(
  adapter: Pick<SurfaceAdapter, 'postMessage' | 'outputChannel' | 'logPrefix'>,
  deps: CaptureHostScreenshotDeps = {},
): Promise<void> {
  if (captureInFlight) return;
  captureInFlight = true;
  const platform = deps.platform ?? process.platform;
  const execFileImpl: ExecFileFn = deps.execFileImpl ?? (execFile as unknown as ExecFileFn);
  const language: ComposerLanguage = deps.language ?? getWebviewPreferredLanguage() ?? 'en-US';
  const copy = SCREENSHOT_HOST_COPY[language] ?? SCREENSHOT_HOST_COPY['en-US'];
  const enterPdf = deps.enterVisiblePdfCapture ?? (() => PdfStudyEditorProvider.enterVisiblePdfCaptureMode());
  const promptPermission = deps.promptMacScreenPermission ?? defaultPromptMacPermission;
  const delayMs = deps.menuCloseDelayMs ?? 90;
  let tmpDir: string | undefined;
  try {
    await sleepMs(delayMs);
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-snap-'));
    try { fs.chmodSync(tmpDir, 0o700); } catch { /* Best effort. */ }
    const result =
      platform === 'darwin'
        ? await runMacCapture(execFileImpl, tmpDir)
        : platform === 'win32'
          ? await runWindowsCapture(execFileImpl, path.join(tmpDir, 'capture.jpg'))
          : await runLinuxCapture(execFileImpl, path.join(tmpDir, 'capture.png'));

    if (result.ok && result.bytes) {
      await adapter.postMessage({
        type: 'ui/screenshotCaptured',
        payload: { dataUrl: `data:${result.mimeType};base64,${result.bytes.toString('base64')}`, title: 'screenshot', directAttach: result.directAttach },
      });
      return;
    }
    if (result.cancelled) return;
    if (result.emptySelection) {
      await adapter.postMessage({ type: 'operation/status', payload: { tone: 'info', surface: 'global', message: copy.emptySelection } });
      return;
    }
    adapter.outputChannel.appendLine(
      `${adapter.logPrefix} screenshot capture unavailable (${platform}): ${result.stderr.trim() || 'no output'}`,
    );
    if (enterPdf()) {
      await adapter.postMessage({ type: 'operation/status', payload: { tone: 'info', surface: 'global', message: copy.macosPdfFallback } });
      return;
    }
    if (result.permissionDenied) {
      await adapter.postMessage({ type: 'operation/status', payload: { tone: 'error', surface: 'global', message: copy.macosPermissionDenied } });
      promptPermission(copy.macosPermissionDenied, copy.openSystemSettings);
      return;
    }
    await adapter.postMessage({ type: 'operation/status', payload: { tone: 'error', surface: 'global', message: copy.pasteFallback } });
  } finally {
    captureInFlight = false;
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* Best effort. */ }
    }
  }
}
