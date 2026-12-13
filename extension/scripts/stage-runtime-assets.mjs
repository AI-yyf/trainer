import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PDFJS_RUNTIME_FILES = ["pdf.mjs", "pdf.worker.mjs"];

export function stageExtensionRuntimeAssets({
  extensionDir = path.resolve(__dirname, ".."),
} = {}) {
  const sourceCandidates = [
    path.join(extensionDir, "node_modules", "pdfjs-dist", "build"),
    path.join(extensionDir, "..", "node_modules", "pdfjs-dist", "build"),
  ];
  const sourceDir = sourceCandidates.find((dir) =>
    PDFJS_RUNTIME_FILES.every((file) => fs.existsSync(path.join(dir, file))),
  );
  if (!sourceDir) {
    throw new Error(
      `Could not locate pdfjs-dist runtime assets (${PDFJS_RUNTIME_FILES.join(", ")}) in ${sourceCandidates.join(" or ")}.`,
    );
  }
  const targetDir = path.join(extensionDir, "dist", "pdfjs");
  fs.mkdirSync(targetDir, { recursive: true });
  const copied = [];
  for (const file of PDFJS_RUNTIME_FILES) {
    const src = path.join(sourceDir, file);
    const dst = path.join(targetDir, file);
    fs.copyFileSync(src, dst);
    copied.push(dst);
  }
  return { sourceDir, targetDir, copied };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = stageExtensionRuntimeAssets();
  console.log(
    `Staged ${result.copied.length} pdfjs-dist runtime assets into ${path.relative(process.cwd(), result.targetDir)}.`,
  );
}
