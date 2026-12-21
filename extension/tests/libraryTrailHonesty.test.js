'use strict';

/**
 * Three things the library and the reply trail say about what happened:
 * a hit from an imported collection is grouped where the learner filed it
 * (never by the storage root it was materialised under), a tool step the
 * turn was not allowed to run is not a failure, and the library's rows follow
 * one layout contract.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const path = require('node:path');

const { loadWebviewModule } = require('./helpers/loadWebviewModule');

const libraryPaths = loadWebviewModule('components/resources/libraryPaths.ts');
const { toolResultWasSkipped } = loadWebviewModule('shared/src/protocol.ts');
const { hasCoachToolResultFailure } = loadWebviewModule('components/coach/coachToolResultCopy.ts');

const uuid = '12688a88580940c988517349e2bb7f01';
const stored = `/Users/me/Documents/study/.trainer/runtime/inline-resources/context-dc06c8ad26dd458581024dcc9f086c11/collections/${uuid}/API/9.accelerate.md`;

test("a hit grouped by its storage path never shows the collection's internal root", () => {
  // A search hit that reached the tree without its filing (as every hit once did).
  const hit = { id: 'r1', title: '9.accelerate.md', source: stored };
  assert.deepEqual(libraryPaths.resourceTreeSegments(hit, undefined, []), ['API']);
  // With its filing, the same; and the uuid never becomes a label either way.
  const filed = { ...hit, collectionPath: 'API/9.accelerate.md', collectionRoot: `/x/collections/${uuid}/API` };
  assert.deepEqual(libraryPaths.resourceTreeSegments(filed, undefined, []), ['API']);
  assert.equal(libraryPaths.visibleCollectionSegments(['collections', uuid, 'API']).includes(uuid), false);
});

test('a step the turn was not allowed to run is not a failure to retry', () => {
  const refused = { ok: false, error: 'tool_not_available', detail: 'This tool is not available for the current coaching turn.', skipped: true };
  assert.equal(toolResultWasSkipped(refused), true);
  assert.equal(hasCoachToolResultFailure(undefined, refused), false);
  // A step that ran and failed still is one.
  const failed = { ok: false, error: 'not_found', detail: 'No such file.' };
  assert.equal(toolResultWasSkipped(failed), false);
  assert.equal(hasCoachToolResultFailure(undefined, failed), true);
});

test('the library row layout is declared once', () => {
  const stylesRoot = path.resolve(__dirname, '..', 'webview', 'src', 'styles');
  const walkCss = (dir, acc = []) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkCss(full, acc);
      else if (entry.name.endsWith('.css')) acc.push(full);
    }
    return acc;
  };
  const owners = walkCss(stylesRoot)
    .filter((full) => /^\.resources-library-tree__node \{/m.test(fs.readFileSync(full, 'utf8')))
    .map((full) => path.relative(stylesRoot, full).split(path.sep).join('/'));
  assert.deepEqual(owners, ['features/library/library-tree.css']);
  const contract = fs.readFileSync(path.join(stylesRoot, 'features/library/library-tree.css'), 'utf8');
  const row = contract.slice(contract.indexOf('.resources-library-tree__node {'));
  // [kind][title][actions]: the title owns the flexible track, the actions the last.
  assert.match(row.slice(0, row.indexOf('}')), /grid-template-columns: 20px minmax\(0, 1fr\) auto;/);
});
