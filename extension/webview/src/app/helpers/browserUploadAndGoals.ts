import type { BrowserUploadResourceInput as BrowserUploadResourceInputType } from "../../lib/types";

const BROWSER_SUPPORTED_UPLOAD_EXTENSIONS = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "bmp",
  "md",
  "markdown",
  "txt",
  "rst",
  "py",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "yaml",
  "yml",
  "toml",
  "ipynb",
  "html",
  "css",
  "scss",
  "less",
  "vue",
  "svelte",
  "astro",
  "go",
  "rs",
  "java",
  "kt",
  "swift",
  "c",
  "cc",
  "cpp",
  "h",
  "hpp",
  "cs",
  "php",
  "rb",
  "sh",
  "zsh",
  "bash",
  "ps1",
  "sql",
]);

function browserResourceKind(name: string): BrowserUploadResourceInputType["kind"] {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "pdf") {
    return "pdf";
  }
  if (["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(extension)) {
    return "image";
  }
  if (["md", "markdown"].includes(extension)) {
    return "markdown";
  }
  if (
    [
      "py",
      "ts",
      "tsx",
      "js",
      "jsx",
      "mjs",
      "cjs",
      "json",
      "yaml",
      "yml",
      "toml",
      "ipynb",
      "html",
      "css",
      "scss",
      "less",
      "vue",
      "svelte",
      "astro",
      "go",
      "rs",
      "java",
      "kt",
      "swift",
      "c",
      "cc",
      "cpp",
      "h",
      "hpp",
      "cs",
      "php",
      "rb",
      "sh",
      "zsh",
      "bash",
      "ps1",
      "sql",
    ].includes(extension)
  ) {
    return "code";
  }
  return "text";
}

export function browserFileSupported(file: File): boolean {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return BROWSER_SUPPORTED_UPLOAD_EXTENSIONS.has(extension);
}

function isBinaryBrowserFile(file: File): boolean {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return ["pdf", "png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(extension);
}

async function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => {
      reject(reader.error ?? new Error(`Failed to read ${file.name}`));
    };
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new Error(`Failed to read ${file.name}`));
        return;
      }
      resolve(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export async function readBrowserFiles(
  files: File[],
): Promise<BrowserUploadResourceInputType[]> {
  const uploads = await Promise.all(
    files.map(async (file) => {
      const source = file.webkitRelativePath || file.name;
      const kind = browserResourceKind(file.name);
      if (isBinaryBrowserFile(file)) {
        const dataUrl = await readFileAsDataUrl(file);
        const [, base64Payload = ""] = dataUrl.split(",", 2);
        return {
          name: source,
          kind,
          content: base64Payload,
          contentEncoding: "base64" as const,
          source,
          tags: [],
        };
      }

      return {
        name: source,
        kind,
        content: await file.text(),
        contentEncoding: "utf-8" as const,
        source,
        tags: [],
      };
    }),
  );
  return uploads;
}

export function browserUploadLooksLikeFolder(files: File[]): boolean {
  return files.some((file) => Boolean(file.webkitRelativePath));
}

/** Display legacy review keys without changing the concept used for grading. */
export function reviewConceptLabel(concept: string): string {
  const value = concept.trim();
  if (!/:next-step$/i.test(value)) {
    return value;
  }
  return value
    .replace(/:next-step$/i, "")
    .replace(/^trainer[-:]/i, "")
    .replace(/-/g, " ")
    .replace(/\bpython\b/gi, "Python")
    .trim();
}

interface GoalTitleConversationItem {
  id: string;
  role: string;
  body?: string;
}

export function goalTitleFromConversation(
  conversation: readonly GoalTitleConversationItem[],
  messageId: string,
): string {
  const index = conversation.findIndex((item) => item.id === messageId);
  let source = (index >= 0 ? conversation[index]?.body : "") ?? "";
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const candidate = conversation[cursor];
    if (candidate?.role === "user" && (candidate.body ?? "").trim()) {
      source = candidate.body ?? "";
      break;
    }
  }
  return (
    source
      .split("\n")
      .map((line) => line.trim())
      .find(Boolean)
      ?.replace(/^[#>*\-\s]+/, "")
      .slice(0, 80) ?? ""
  );
}
