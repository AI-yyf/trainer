import type { ComposerLanguage } from "../../lib/types";

export type CodeBlockCopy = {
  code: string;
  copy: string;
  copied: string;
  expandLines: string;
  collapse: string;
  wrap: string;
  unwrap: string;
};

const codeBlockCopy: Record<ComposerLanguage, CodeBlockCopy> = {
  "zh-CN": {
    code: "\u4ee3\u7801",
    copy: "\u590d\u5236",
    copied: "\u5df2\u590d\u5236",
    expandLines: "\u5c55\u5f00\u5168\u90e8\uff08{n} \u884c\uff09",
    collapse: "\u6536\u8d77",
    wrap: "\u6362\u884c",
    unwrap: "\u4e0d\u6362\u884c",
  },
  "en-US": {
    code: "Code",
    copy: "Copy",
    copied: "Copied",
    expandLines: "Expand ({n} lines)",
    collapse: "Collapse",
    wrap: "Wrap",
    unwrap: "No wrap",
  },
  "es-ES": {
    code: "C\u00f3digo",
    copy: "Copiar",
    copied: "Copiado",
    expandLines: "Expandir ({n} l\u00edneas)",
    collapse: "Contraer",
    wrap: "Ajustar",
    unwrap: "Sin ajuste",
  },
  "fr-FR": {
    code: "Code",
    copy: "Copier",
    copied: "Copi\u00e9",
    expandLines: "D\u00e9velopper ({n} lignes)",
    collapse: "R\u00e9duire",
    wrap: "Retour",
    unwrap: "Sans retour",
  },
  "de-DE": {
    code: "Code",
    copy: "Kopieren",
    copied: "Kopiert",
    expandLines: "Ausklappen ({n} Zeilen)",
    collapse: "Einklappen",
    wrap: "Umbruch",
    unwrap: "Kein Umbruch",
  },
  "ja-JP": {
    code: "\u30b3\u30fc\u30c9",
    copy: "\u30b3\u30d4\u30fc",
    copied: "\u30b3\u30d4\u30fc\u3057\u307e\u3057\u305f",
    expandLines: "\u3059\u3079\u3066\u8868\u793a\uff08{n} \u884c\uff09",
    collapse: "\u6298\u308a\u305f\u305f\u3080",
    wrap: "\u6298\u308a\u8fd4\u3057",
    unwrap: "\u6298\u308a\u8fd4\u3057\u89e3\u9664",
  },
  "ko-KR": {
    code: "\ucf54\ub4dc",
    copy: "\ubcf5\uc0ac",
    copied: "\ubcf5\uc0ac\ub428",
    expandLines: "\uc804\uccb4 \ud3bc\uce58\uae30 ({n}\uc904)",
    collapse: "\uc811\uae30",
    wrap: "\uc904\ubc14\uafc8",
    unwrap: "\uc904\ubc14\uafc8 \ud574\uc81c",
  },
  "pt-BR": {
    code: "C\u00f3digo",
    copy: "Copiar",
    copied: "Copiado",
    expandLines: "Expandir ({n} linhas)",
    collapse: "Recolher",
    wrap: "Quebrar",
    unwrap: "Sem quebra",
  },
};

export function resolveCodeBlockCopy(language: ComposerLanguage): CodeBlockCopy {
  return codeBlockCopy[language] ?? codeBlockCopy["en-US"];
}
