'use strict';

/**
 * A gate that cannot see its own blind spots is worse than no gate: CI reports
 * green and the team learns to trust it.
 *
 * `verify-copy-vocabulary.mjs` used to resolve each declared scan root with
 * `if (!fs.existsSync(full)) return []`. Renaming `remote-extension/src`, or
 * emptying a tree, therefore made the gate scan less and still pass — a banned
 * learner-visible term could re-enter through exactly the path that was
 * supposed to be watched.
 *
 * These tests pin the coverage contract: every declared root must exist and
 * must contribute at least one code file, a real violation must still be
 * reported, and both problems must surface in a single run so fixing one does
 * not hide the other.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = process.cwd();
const gatePath = path.join(repoRoot, 'scripts', 'verify-copy-vocabulary.mjs');

function readSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Read the roots from the gate itself, so adding a root to the gate cannot
 * leave these fixtures silently covering less than the gate scans.
 */
function declaredScanRoots() {
  const block = readSource('scripts/verify-copy-vocabulary.mjs').match(
    /const SCAN_ROOTS = \[([\s\S]*?)\];/,
  );
  assert.ok(block, 'the gate must declare SCAN_ROOTS as a flat list of string literals');
  const roots = [...block[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.ok(roots.length > 0, 'SCAN_ROOTS must not be empty');
  return roots;
}

function runGate(root) {
  const args = root ? [gatePath, '--root', root] : [gatePath];
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

/**
 * @param {{omit?: string[], docsOnly?: string[], files?: Record<string,string>}} options
 *   omit      roots that must not exist at all
 *   docsOnly  roots that exist but hold no code file (only a markdown note)
 *   files     extra relative paths to write, e.g. a file carrying a banned term
 */
function makeFixture(options = {}) {
  const { omit = [], docsOnly = [], files = {} } = options;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-copy-vocabulary-'));
  for (const target of declaredScanRoots()) {
    if (omit.includes(target)) continue;
    const full = path.join(root, target);
    fs.mkdirSync(full, { recursive: true });
    if (docsOnly.includes(target)) {
      fs.writeFileSync(path.join(full, 'notes.md'), '# not code\n', 'utf8');
      continue;
    }
    fs.writeFileSync(path.join(full, 'ok.ts'), 'export const ok = 1;\n', 'utf8');
  }
  for (const [relativePath, contents] of Object.entries(files)) {
    const full = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, contents, 'utf8');
  }
  return root;
}

function withFixture(options, body) {
  const root = makeFixture(options);
  try {
    return body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a declared scan root that does not exist fails the gate', () => {
  withFixture({ omit: ['shared/src'] }, (root) => {
    const result = runGate(root);

    assert.equal(result.status, 1, `gate output:\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /declared scan root is missing: shared\/src/);
    assert.match(
      result.stderr,
      /would report green while scanning nothing/,
      'the failure must say why a missing root matters, not just that it is missing',
    );
  });
});

test('a declared scan root that holds no code files fails the gate', () => {
  withFixture({ docsOnly: ['remote-extension/src'] }, (root) => {
    const result = runGate(root);

    assert.equal(result.status, 1, `gate output:\n${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /declared scan root holds no .* files: remote-extension\/src/);
  });
});

test('a complete tree passes and reports how many files each root contributed', () => {
  withFixture({}, (root) => {
    const result = runGate(root);

    assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /0 banned-term violations/);
    for (const target of declaredScanRoots()) {
      assert.match(
        result.stdout,
        new RegExp(`(?:^|\\s)${escapeRegExp(target)}=1\\b`),
        `the coverage line must report ${target}`,
      );
    }
  });
});

test('a banned term is still reported after the coverage checks', () => {
  withFixture(
    { files: { 'extension/webview/src/Bad.tsx': 'export const label = "事件账本";\n' } },
    (root) => {
      const result = runGate(root);

      assert.equal(result.status, 1, `gate output:\n${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /Bad\.tsx:1: banned learner-visible term "事件账本"/);
    },
  );
});

test('a missing root and a banned term are both reported in one run', () => {
  withFixture(
    {
      omit: ['extension/src'],
      files: { 'shared/src/Bad.ts': 'export const label = "到期队列";\n' },
    },
    (root) => {
      const result = runGate(root);

      assert.equal(result.status, 1, `gate output:\n${result.stdout}${result.stderr}`);
      assert.match(result.stderr, /declared scan root is missing: extension\/src/);
      assert.match(result.stderr, /banned learner-visible term "到期队列"/);
    },
  );
});

test('--root without a directory is a usage error, not a silent default', () => {
  const result = spawnSync(process.execPath, [gatePath, '--root'], { encoding: 'utf8' });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /--root needs a directory/);
});

test('the repository itself passes and every declared root contributes files', () => {
  const result = runGate();

  assert.equal(result.status, 0, `gate output:\n${result.stdout}${result.stderr}`);
  assert.match(result.stdout, /coverage /);
  for (const target of declaredScanRoots()) {
    const match = result.stdout.match(
      new RegExp(`(?:^|\\s)${escapeRegExp(target)}=(\\d+)`),
    );
    assert.ok(match, `the coverage line must report ${target}`);
    assert.ok(Number(match[1]) > 0, `${target} must contribute at least one file`);
  }
});
