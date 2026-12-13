"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

/**
 * The library must never drop the last copy of a resource.
 *
 * The behavior is proven by `server/tests/test_md_only_migration_safety.py`.
 * This guard pins the shape that makes it hold: every path that removes the
 * learner's bytes checks the artifact that stands behind them **before** it
 * deletes, so a future edit cannot reorder the two.
 */

const repoRoot = path.resolve(__dirname, "..", "..");

function readSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

/** The body of one module-level function, from its definition to the next one. */
function functionBody(source, name) {
  const start = source.search(new RegExp(`^def ${name}\\(`, "m"));
  assert.notEqual(start, -1, `function not found: ${name}`);
  const rest = source.slice(start + 1);
  const offset = rest.search(/^(?:def |class |@)/m);
  const next = offset === -1 ? source.length : start + 1 + offset;
  return source.slice(start, next);
}

// `canonical_store.py` is now a re-export facade: the guarded deletion helpers live in
// `canonical_resolve.py` and the readability probe in `canonical_metadata.py`.
const STORE = "server/app/features/library/resources/canonical_resolve.py";
const METADATA = "server/app/features/library/resources/canonical_metadata.py";

test("the migration drops legacy originals only behind a readable canonical document", () => {
  const source = readSource(STORE);
  const chokepoint = functionBody(source, "remove_originals_behind_markdown");

  assert.ok(
    chokepoint.includes("has_readable_markdown"),
    "the deletion point must check that the canonical document is readable",
  );
  const check = chokepoint.indexOf("has_readable_markdown");
  const removal = chokepoint.indexOf("unlink");
  assert.ok(removal !== -1, "the deletion point must actually delete the originals");
  assert.ok(
    check < removal,
    "the readable-document check must come before the deletion, not after it",
  );
});

test("the inline upload copy follows the same rule", () => {
  const source = readSource(STORE);
  const inline = functionBody(source, "discard_managed_inline_source");

  assert.ok(
    inline.includes("has_readable_markdown"),
    "the inline upload copy must check that the canonical document is readable",
  );
  assert.ok(
    inline.indexOf("has_readable_markdown") < inline.indexOf("unlink"),
    "the readable-document check must come before the deletion",
  );
});

test("a readable canonical document is more than a named path", () => {
  const source = readSource(METADATA);
  const helper = functionBody(source, "has_readable_markdown");
  assert.ok(helper.includes("st_size > 0"), "an empty document must not stand behind the originals");
});

test("the shipped sidecar carries the same guard", async () => {
  // Build the staged sidecar copy on demand so clean checkouts verify the
  // exact packaging mirror without tracking extension/bundled/server in Git.
  const os = require("node:os");
  const { bundleSidecar } = await import(
    pathToFileURL(path.join(repoRoot, "extension/scripts/bundle-sidecar.mjs")).href
  );
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), "trainer-guard-"));
  try {
    const extensionDir = path.join(stagingRoot, "extension");
    fs.mkdirSync(extensionDir, { recursive: true });
    await bundleSidecar({ extensionDir, repoRoot });
    const bundled = fs.readFileSync(
      path.join(extensionDir, "bundled/server/app/features/library/resources/canonical_resolve.py"),
      "utf8",
    );
    const chokepoint = functionBody(bundled, "remove_originals_behind_markdown");
    assert.ok(chokepoint.includes("has_readable_markdown"));
    assert.ok(chokepoint.indexOf("has_readable_markdown") < chokepoint.indexOf("unlink"));
    const inline = functionBody(bundled, "discard_managed_inline_source");
    assert.ok(inline.includes("has_readable_markdown"));
    assert.ok(inline.indexOf("has_readable_markdown") < inline.indexOf("unlink"));
  } finally {
    fs.rmSync(stagingRoot, { recursive: true, force: true });
  }
});
