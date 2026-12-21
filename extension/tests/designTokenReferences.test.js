"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/**
 * Design-token reference integrity.
 *
 * A stylesheet can read a custom property that nothing ever declares. The
 * declaration is then not "falling back" — it is silently dead, and the rule
 * renders whatever the fallback happens to say (or nothing at all). Because a
 * fallback usually looks plausible, the mistake survives review, screenshots
 * and theme sweeps; only a source-level reference check catches it.
 *
 * The scan deliberately reads source only. Build output (`dist/`, bundled
 * `assets/`, the packaged side panel) is derived from source and would hide a
 * declaration that only exists in a stale bundle.
 */

const repoRoot = path.resolve(__dirname, "..", "..");

const SOURCE_ROOTS = [
  "extension/webview/src",
  "extension/src",
  "shared/src",
  "browser-extension",
  "remote-extension",
];

const SKIPPED_SEGMENTS = [
  `${path.sep}dist${path.sep}`,
  `${path.sep}assets${path.sep}`,
  `${path.sep}sidepanel${path.sep}`,
  `${path.sep}out${path.sep}`,
  `${path.sep}build${path.sep}`,
  `${path.sep}bundled${path.sep}`,
  `${path.sep}node_modules${path.sep}`,
];

const SOURCE_EXTENSIONS = new Set([".css", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".html"]);

/** Tokens the embedding host owns; the webview cannot declare them. */
const HOST_PROVIDED_PREFIXES = ["--vscode-"];

/**
 * Custom properties supplied by something outside the scanned source (a
 * third-party stylesheet, a host we do not control). Keep this empty unless a
 * reference is genuinely not ours to declare, and say which library owns it.
 */
const EXTERNAL_ALLOWLIST = new Set();

/** `--name:` in CSS, `"--name":` in a style object, `--name: v` in a style string. */
const DECLARATION_PATTERN = /(--[A-Za-z0-9_-]+)["'`]?\s*:/g;
/** `style.setProperty("--name", value)` */
const SET_PROPERTY_PATTERN = /setProperty\(\s*["'`](--[A-Za-z0-9_-]+)["'`]/g;
/** `var(--name)` / `var( --name` */
const REFERENCE_PATTERN = /var\(\s*(--[A-Za-z0-9_-]+)/g;

function collectSourceFiles(absoluteRoot) {
  const files = [];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (SKIPPED_SEGMENTS.some((segment) => absolute.includes(segment))) continue;
      if (entry.isDirectory()) walk(absolute);
      else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) files.push(absolute);
    }
  };
  walk(absoluteRoot);
  return files;
}

/**
 * @param {string[]} absoluteRoots
 * @param {string} labelRoot directory the reported locations are relative to
 */
function scanCustomProperties(absoluteRoots, labelRoot) {
  const declared = new Map();
  const referenced = new Map();
  const record = (map, name, location) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name).push(location);
  };

  for (const absoluteRoot of absoluteRoots) {
    if (!fs.existsSync(absoluteRoot)) continue;
    for (const file of collectSourceFiles(absoluteRoot)) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, index) => {
        const location = `${path.relative(labelRoot, file)}:${index + 1}`;
        for (const pattern of [DECLARATION_PATTERN, SET_PROPERTY_PATTERN]) {
          pattern.lastIndex = 0;
          let match;
          while ((match = pattern.exec(line)) !== null) record(declared, match[1], location);
        }
        REFERENCE_PATTERN.lastIndex = 0;
        let match;
        while ((match = REFERENCE_PATTERN.exec(line)) !== null) record(referenced, match[1], location);
      });
    }
  }

  const undeclared = [...referenced.keys()]
    .filter(
      (name) =>
        !declared.has(name) &&
        !HOST_PROVIDED_PREFIXES.some((prefix) => name.startsWith(prefix)) &&
        !EXTERNAL_ALLOWLIST.has(name),
    )
    .sort()
    .map((name) => ({ name, locations: referenced.get(name) }));

  return { declared, referenced, undeclared };
}

function describeUndeclared(undeclared) {
  return undeclared
    .map((entry) => `  ${entry.name} ← ${entry.locations.join(", ")}`)
    .join("\n");
}

test("every custom property the stylesheets read is declared in source", () => {
  const absoluteRoots = SOURCE_ROOTS.map((root) => path.join(repoRoot, root));
  const { declared, referenced, undeclared } = scanCustomProperties(absoluteRoots, repoRoot);

  assert.ok(
    declared.size > 100,
    `the scan found only ${declared.size} declared custom properties; the source roots are probably not being read`,
  );
  assert.ok(
    referenced.size > 100,
    `the scan found only ${referenced.size} referenced custom properties; the reference pattern is probably broken`,
  );
  assert.equal(
    undeclared.length,
    0,
    `custom properties read but never declared (a fallback then decides what renders):\n${describeUndeclared(undeclared)}`,
  );
});

test("the scan reports a reference that nothing declares", () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-token-scan-"));
  try {
    fs.mkdirSync(path.join(fixtureRoot, "styles"), { recursive: true });
    fs.writeFileSync(
      path.join(fixtureRoot, "styles", "panel.css"),
      ".a { color: var(--ghost); background: var(--declared); border-color: var(--vscode-panel-border); }\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(fixtureRoot, "Panel.tsx"),
      'export const Panel = () => <div style={{ "--declared": "red" } as CSSProperties} />;\n',
      "utf8",
    );

    const { undeclared } = scanCustomProperties([fixtureRoot], fixtureRoot);

    assert.deepEqual(
      undeclared.map((entry) => entry.name),
      ["--ghost"],
      "an undeclared reference must be reported; a host token and a style-object declaration must not be",
    );
    assert.deepEqual(undeclared[0].locations, ["styles/panel.css:1"]);
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("the scan reads a declaration written by setProperty", () => {
  const fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-token-scan-"));
  try {
    fs.writeFileSync(
      path.join(fixtureRoot, "theme.ts"),
      'export function apply(style: CSSStyleDeclaration) {\n  style.setProperty("--late", "1");\n}\n',
      "utf8",
    );
    fs.writeFileSync(
      path.join(fixtureRoot, "late.css"),
      ".b { opacity: var(--late); }\n",
      "utf8",
    );

    const { undeclared } = scanCustomProperties([fixtureRoot], fixtureRoot);

    assert.deepEqual(undeclared, []);
  } finally {
    fs.rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test("the shared thinking slider paints from tokens, not colour literals", () => {
  const composerDir = path.join(repoRoot, "extension/webview/src/styles/features/composer");
  const css = fs
    .readdirSync(composerDir)
    .filter((name) => name.endsWith(".css"))
    .sort()
    .map((name) => fs.readFileSync(path.join(composerDir, name), "utf8"))
    .join("\n");
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, " ");
  const bodies = [...cleaned.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((match) => match[1].includes("thinking-intensity-slider"))
    .map((match) => match[2]);

  assert.ok(bodies.length > 0, "the scan found the slider rules");
  for (const body of bodies) {
    const literals = body.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g) ?? [];
    assert.deepEqual(
      literals,
      [],
      `a slider rule paints a literal colour instead of a token: ${literals.join(", ")}`,
    );
  }
});
