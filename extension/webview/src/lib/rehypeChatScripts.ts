import type { Element,Root,Text } from "hast";
import type { Parent } from "unist";

const SCRIPT_PATTERN = /(?<!\^)\^[^\s^<>]{1,16}\^(?!\^)|(?<!~)~[^\s~<>/\\:]{1,16}~(?!~)/g;
const SKIP_TAGS = new Set(["a", "code", "kbd", "math", "pre", "svg"]);

type Child = Parent["children"][number];

function isParent(node: Child | Root): node is Parent {
  return Array.isArray((node as Parent).children);
}

function classNameOf(node: Element): string[] {
  const value: unknown = node.properties?.className;
  if (typeof value === "string") {
    return value.split(/\s+/);
  }
  return Array.isArray(value) ? value.map(String) : [];
}

function scriptElement(marker: "^" | "~", value: string): Element {
  return {
    type: "element",
    tagName: marker === "^" ? "sup" : "sub",
    properties: {},
    children: [{ type: "text", value }],
  };
}

function transformText(value: string): Array<Text | Element> {
  const nodes: Array<Text | Element> = [];
  let lastIndex = 0;
  SCRIPT_PATTERN.lastIndex = 0;
  for (let match = SCRIPT_PATTERN.exec(value); match; match = SCRIPT_PATTERN.exec(value)) {
    const token = match[0];
    const start = match.index;
    if (start > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, start) });
    }
    const marker = token[0] as "^" | "~";
    nodes.push(scriptElement(marker, token.slice(1, -1)));
    lastIndex = start + token.length;
  }
  if (lastIndex === 0) {
    return [{ type: "text", value }];
  }
  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) });
  }
  return nodes;
}

/**
 * Chat replies often use ^sup^ / ~sub~ for prose scripts (x^2^, H~2~O).
 * Markdown has no standard syntax, so promote only short, delimiter-safe
 * runs into real <sup>/<sub> elements. Code, pre, links, math and KaTeX
 * subtrees are skipped; double delimiters (~~strike~~, ^^text^^) stay intact.
 */
export function rehypeChatScripts() {
  return (tree: Root): void => {
    const visit = (node: Root | Parent): void => {
      const children = node.children;
      if (!Array.isArray(children)) return;
      const next: Parent["children"] = [];
      for (const child of children) {
        if (child.type === "element") {
          const element = child as Element;
          const tag = element.tagName;
          const classes = classNameOf(element);
          if (SKIP_TAGS.has(tag) || classes.includes("katex")) {
            next.push(element);
            continue;
          }
          visit(element);
          next.push(element);
          continue;
        }
        if (child.type === "text") {
          next.push(...transformText((child as Text).value));
          continue;
        }
        if (isParent(child)) {
          visit(child);
        }
        next.push(child);
      }
      node.children = next;
    };
    visit(tree);
  };
}
