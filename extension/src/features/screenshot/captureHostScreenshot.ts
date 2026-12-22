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

export const SCREENSHOT_HOST_COPY: Record<ComposerLanguage, { pasteFallback: string }> = {
  'zh-CN': {
    pasteFallback: '当前环境无法直接拉起系统截图。请先截图后按 Cmd/Ctrl+V 粘贴到输入框。',
  },
  'en-US': {
    pasteFallback: 'Could not launch system screenshot here. Take a screenshot and paste it with Cmd/Ctrl+V.',
  },
  'es-ES': {
    pasteFallback: 'No se pudo iniciar la captura del sistema. Toma una captura y pégala con Cmd/Ctrl+V.',
  },
  'fr-FR': {
    pasteFallback: 'Impossible de lancer la capture système. Prenez une capture et collez-la avec Cmd/Ctrl+V.',
  },
  'de-DE': {
    pasteFallback: 'System-Screenshot konnte nicht gestartet werden. Erstelle einen Screenshot und füge ihn mit Cmd/Ctrl+V ein.',
  },
  'ja-JP': {
    pasteFallback: 'システムのスクリーンショットを開始できませんでした。撮影後、Cmd/Ctrl+V で貼り付けてください。',
  },
  'ko-KR': {
    pasteFallback: '시스템 스크린샷을 실행할 수 없습니다. 캡처 후 Cmd/Ctrl+V로 붙여 넣어 주세요.',
  },
  'pt-BR': {
    pasteFallback: 'Não foi possível iniciar a captura do sistema. Tire uma captura e cole com Cmd/Ctrl+V.',
  },
};

const MAX_CAPTURE_BYTES = 15 * 1024 * 1024;
const PERMISSION_OR_DISPLAY_RE =
  /could not create image|not authorized|screen recording|permission|denied|no display|cannot open display/i;

const WINDOWS_CAPTURE_SCRIPT =
  'Add-Type -AssemblyName System.Windows.Forms,System.Drawing; ' +
  '$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; ' +
  '$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; ' +
  '$g=[System.Drawing.Graphics]::FromImage($bmp); ' +
  '$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); ' +
  '$bmp.Save($env:TRAINER_SNAP_OUT,[System.Drawing.Imaging.ImageFormat]::Jpeg); ' +
  '$g.Dispose(); $bmp.Dispose()';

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
}

interface CaptureRunResult {
  ok: boolean;
  bytes?: Buffer;
  mimeType: string;
  directAttach: boolean;
  cancelled?: boolean;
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

async function runMacCapture(execFileImpl: ExecFileFn, outPath: string): Promise<CaptureRunResult> {
  const { error, stderr } = await runExecFile(
    execFileImpl,
    '/usr/sbin/screencapture',
    ['-i', '-x', '-t', 'jpg', outPath],
    { timeout: 60_000 },
  );
  const bytes = readCapturedFile(outPath);
  if (bytes) {
    return { ok: true, bytes, mimeType: 'image/jpeg', directAttach: true, stderr };
  }
  const combined = `${stderr} ${error?.message ?? ''}`;
  if (!PERMISSION_OR_DISPLAY_RE.test(combined)) {
    return { ok: false, mimeType: 'image/jpeg', directAttach: true, cancelled: true, stderr: combined };
  }
  return { ok: false, mimeType: 'image/jpeg', directAttach: true, stderr: combined };
}

async function runWindowsCapture(execFileImpl: ExecFileFn, outPath: string): Promise<CaptureRunResult> {
  const { error, stderr } = await runExecFile(
    execFileImpl,
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_CAPTURE_SCRIPT],
    { timeout: 15_000, env: { ...process.env, TRAINER_SNAP_OUT: outPath } },
  );
  const bytes = readCapturedFile(outPath);
  if (bytes) {
    return { ok: true, bytes, mimeType: 'image/jpeg', directAttach: false, stderr };
  }
  return {
    ok: false,
    mimeType: 'image/jpeg',
    directAttach: false,
    stderr: `${stderr} ${error?.message ?? ''}`,
  };
}

async function runLinuxCapture(execFileImpl: ExecFileFn, outPath: string): Promise<CaptureRunResult> {
  const interactiveTools: Array<[string, string[]]> = [
    ['gnome-screenshot', ['-a', '-f', outPath]],
    ['spectacle', ['-r', '-b', '-n', '-o', outPath]],
    ['xfce4-screenshooter', ['-r', '-s', outPath]],
    ['scrot', ['-s', outPath]],
  ];
  let sawInstalledInteractive = false;
  let lastStderr = '';
  for (const [bin, args] of interactiveTools) {
    const { error, stderr } = await runExecFile(execFileImpl, bin, args, { timeout: 60_000 });
    const bytes = readCapturedFile(outPath);
    if (bytes) {
      return { ok: true, bytes, mimeType: 'image/png', directAttach: true, stderr };
    }
    if (error?.code !== 'ENOENT') {
      sawInstalledInteractive = true;
      lastStderr = `${stderr} ${error?.message ?? ''}`;
      if (!PERMISSION_OR_DISPLAY_RE.test(lastStderr)) {
        return { ok: false, mimeType: 'image/png', directAttach: true, cancelled: true, stderr: lastStderr };
      }
    }
  }
  if (!sawInstalledInteractive) {
    const fallbackTools: Array<[string, string[]]> = [
      ['grim', [outPath]],
      ['gnome-screenshot', ['-f', outPath]],
    ];
    for (const [bin, args] of fallbackTools) {
      const { error, stderr } = await runExecFile(execFileImpl, bin, args, { timeout: 15_000 });
      const bytes = readCapturedFile(outPath);
      if (bytes) {
        return { ok: true, bytes, mimeType: 'image/png', directAttach: false, stderr };
      }
      if (error?.code !== 'ENOENT') {
        lastStderr = `${stderr} ${error?.message ?? ''}`;
      }
    }
  }
  return { ok: false, mimeType: 'image/png', directAttach: false, stderr: lastStderr };
}

export async function captureHostScreenshot(
  adapter: Pick<SurfaceAdapter, 'postMessage' | 'outputChannel' | 'logPrefix'>,
  deps: CaptureHostScreenshotDeps = {},
): Promise<void> {
  if (captureInFlight) {
    return;
  }
  captureInFlight = true;
  const platform = deps.platform ?? process.platform;
  const execFileImpl: ExecFileFn = deps.execFileImpl ?? (execFile as unknown as ExecFileFn);
  const language: ComposerLanguage = deps.language ?? getWebviewPreferredLanguage() ?? 'en-US';
  const copy = SCREENSHOT_HOST_COPY[language] ?? SCREENSHOT_HOST_COPY['en-US'];

  let tmpDir: string | undefined;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-snap-'));
    try {
      fs.chmodSync(tmpDir, 0o700);
    } catch {
      // Best-effort on platforms without POSIX modes.
    }
    const ext = platform === 'linux' ? 'png' : 'jpg';
    const outPath = path.join(tmpDir, `capture.${ext}`);
    const result =
      platform === 'darwin'
        ? await runMacCapture(execFileImpl, outPath)
        : platform === 'win32'
          ? await runWindowsCapture(execFileImpl, outPath)
          : await runLinuxCapture(execFileImpl, outPath);

    if (result.ok && result.bytes) {
      await adapter.postMessage({
        type: 'ui/screenshotCaptured',
        payload: {
          dataUrl: `data:${result.mimeType};base64,${result.bytes.toString('base64')}`,
          title: 'screenshot',
          directAttach: result.directAttach,
        },
      });
      return;
    }
    if (result.cancelled) {
      return;
    }
    adapter.outputChannel.appendLine(
      `${adapter.logPrefix} screenshot capture unavailable (${platform}): ${result.stderr.trim() || 'no output'}`,
    );
    await adapter.postMessage({
      type: 'operation/status',
      payload: {
        tone: 'info',
        surface: 'global',
        message: copy.pasteFallback,
      },
    });
  } finally {
    captureInFlight = false;
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}
