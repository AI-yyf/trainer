import * as path from 'node:path';

/**
 * Detect macOS Gatekeeper quarantine failures when launching a downloaded
 * bundled sidecar binary (`EACCES`, `SIGKILL`, exit `137` / `126`) and attach
 * a concrete zero-cost recovery command so learners are never stuck on a raw
 * process exit code.
 */
export function enrichMacQuarantineHint(
  detail: string,
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'darwin') {
    return detail;
  }
  const lowered = detail.toLowerCase();
  const looksQuarantined =
    lowered.includes('eacces') ||
    lowered.includes('sigkill') ||
    lowered.includes('code=137') ||
    lowered.includes('code=126') ||
    lowered.includes('killed: 9') ||
    lowered.includes('code signature');
  if (!looksQuarantined) {
    return detail;
  }
  const dir = path.dirname(executablePath);
  return (
    `${detail}\n` +
    `macOS Gatekeeper may have quarantined the bundled sidecar binary. ` +
    `Fix in Terminal with: xattr -dr com.apple.quarantine "${dir}" ` +
    `(or install Trainer from VS Code Marketplace / Open VSX, or use a local Python/uv runtime).`
  );
}
