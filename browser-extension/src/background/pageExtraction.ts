export interface ExtractedTabContext {
  selection?: string;
  anchor?: string;
  content?: string;
  contentType?: string;
}

export async function extractTabSelectionOnDemand(
  tabId: number,
  expectedUrl: string,
): Promise<ExtractedTabContext | undefined> {
  if (!chrome.scripting || typeof chrome.scripting.executeScript !== "function") {
    return undefined;
  }
  try {
    const injections = await chrome.scripting.executeScript<ExtractedTabContext | null>({
      target: { tabId, frameIds: [0] },
      func: (targetUrl: string) => {
        if (window.location.href !== targetUrl) return null;
        const isEd = (n: Node | null) => {
          const e = n && n.nodeType === 1 ? (n as HTMLElement) : n?.parentElement;
          return Boolean(
            e &&
              (["INPUT", "TEXTAREA", "SELECT"].includes(String(e.tagName || "").toUpperCase()) ||
                e.isContentEditable ||
                e.closest?.(
                  'input,textarea,[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"],[role="textbox"],.monaco-editor,.cm-editor,.cm-content,.ace_editor',
                )),
          );
        };
        const selection = window.getSelection();
        const rawText = selection ? selection.toString() : "";
        const common =
          rawText && selection && selection.rangeCount >= 1
            ? selection.getRangeAt(0).commonAncestorContainer
            : null;
        const text = isEd(document.activeElement) || isEd(common) ? "" : rawText;
        const element =
          text && common ? (common instanceof Element ? common : common.parentElement) : null;
        const anchorElement =
          element && typeof element.closest === "function" ? element.closest("[id]") : null;
        const anchor = anchorElement && anchorElement.id ? String(anchorElement.id) : "";
        let content = "";
        try {
          const SKIP_TAGS = new Set([
            "SCRIPT", "STYLE", "NOSCRIPT", "SVG", "CANVAS", "NAV",
            "FOOTER", "HEADER", "ASIDE", "TEMPLATE", "IFRAME",
          ]);
          const BLOCK_TAGS = new Set([
            "ADDRESS", "ARTICLE", "BLOCKQUOTE", "DD", "DETAILS", "DIALOG", "DIV", "DL", "DT",
            "FIELDSET", "FIGCAPTION", "FIGURE", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "LI",
            "MAIN", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TR", "UL",
          ]);
          const extractVisibleText = (rootNode: Element) => {
            const chunks: string[] = [];
            let charCount = 0;
            const LIMIT = 28000;
            const push = (piece: string) => {
              if (!piece || charCount >= LIMIT) return;
              chunks.push(piece);
              charCount += piece.length;
            };
            const walk = (node: Node | null, inPre: boolean) => {
              if (!node || charCount >= LIMIT) return;
              if (node.nodeType === 3) {
                const raw = String(node.nodeValue || "");
                const normalized = inPre ? raw : raw.replace(/\s+/g, " ");
                if (normalized) push(normalized);
                return;
              }
              if (node.nodeType !== 1) return;
              const el = node as HTMLElement;
              const tag = el.tagName;
              if (SKIP_TAGS.has(tag)) return;
              if (el.hidden || el.getAttribute("aria-hidden") === "true") return;
              if (typeof window.getComputedStyle === "function") {
                const style = window.getComputedStyle(el);
                if (
                  style &&
                  (style.display === "none" ||
                    style.visibility === "hidden" ||
                    style.visibility === "collapse")
                ) {
                  return;
                }
              }
              if (tag === "BR") {
                push("\n");
                return;
              }
              const isBlock = BLOCK_TAGS.has(tag);
              const isCell = tag === "TD" || tag === "TH";
              if (isBlock) push("\n");
              const nextPre = inPre || tag === "PRE";
              for (let child = el.firstChild; child && charCount < LIMIT; child = child.nextSibling) {
                walk(child, nextPre);
              }
              if (isCell) push("\t");
              else if (isBlock) push("\n");
            };
            walk(rootNode, false);
            return chunks
              .join("")
              .replace(/\r\n/g, "\n")
              .replace(/[ \t]+\n/g, "\n")
              .replace(/\n[ \t]+/g, "\n")
              .replace(/\n{3,}/g, "\n\n")
              .trim();
          };
          const rootCandidate =
            document.querySelector("article") ||
            document.querySelector("main") ||
            document.querySelector('[role="main"]') ||
            document.body;
          if (rootCandidate) {
            const rawTextBody = extractVisibleText(rootCandidate);
            const fallbackBody = document.body
              ? String(document.body.innerText || "")
                  .replace(/\r\n/g, "\n")
                  .replace(/[ \t]+\n/g, "\n")
                  .replace(/\n[ \t]+/g, "\n")
                  .replace(/\n{3,}/g, "\n\n")
                  .trim()
              : "";
            content = (rawTextBody.length >= 160 ? rawTextBody : fallbackBody || rawTextBody).slice(0, 24000);
          }
        } catch {
          content = "";
        }
        return {
          selection: text,
          anchor: anchor && anchor.length <= 200 ? anchor : undefined,
          content,
          contentType: String(document.contentType || ""),
        };
      },
      args: [expectedUrl],
    });
    return injections && injections[0] ? injections[0].result || undefined : undefined;
  } catch {
    if (chrome.tabs && typeof chrome.tabs.sendMessage === "function") {
      try {
        const res = await chrome.tabs.sendMessage(
          tabId,
          { type: "trainer:read-page-context", expectedUrl },
          { frameId: 0 },
        );
        if (res && typeof res === "object") return res as ExtractedTabContext;
      } catch {
        /* restricted pages have no content script */
      }
    }
    return undefined;
  }
}
