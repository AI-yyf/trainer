'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const modulePath = path.resolve(__dirname, '..', 'dist', 'shared', 'src', 'fileReference.js');
const {
  splitFileReferences,
  parseInlineFileReference,
  describeFileReference,
  formatTrailDuration,
} = require(modulePath);

function refs(text) {
  return splitFileReferences(text).filter((segment) => typeof segment !== 'string').map((segment) => segment.reference);
}

test('prose names a file with a line, a range, or a folder path', () => {
  assert.deepEqual(refs('看 payments.py:42 这一行。'), [{ path: 'payments.py', line: 42 }]);
  assert.deepEqual(refs('read payments.py:40-92 first'), [{ path: 'payments.py', line: 40, endLine: 92 }]);
  assert.deepEqual(refs('see src/app.py for details'), [{ path: 'src/app.py' }]);
  assert.deepEqual(refs('open ./lib/util.ts:7 and ../a/b.md'), [
    { path: 'lib/util.ts', line: 7 },
    { path: '../a/b.md' },
  ]);
  // Windows separators are normalised; an en dash reads as a range too.
  assert.deepEqual(refs('src\\app\\payments.py:10–20'), [{ path: 'src/app/payments.py', line: 10, endLine: 20 }]);
});

test('words with a dot in them are not files', () => {
  assert.deepEqual(refs('Node.js is popular, e.g. with Python 3.12 and version v1.2'), []);
  assert.deepEqual(refs('app.py without a line is plain prose'), []);
  assert.deepEqual(refs('https://example.com/a.py is a URL'), []);
  assert.deepEqual(refs('config.yaml'), []);
});

test('prose keeps its text around the references', () => {
  assert.deepEqual(splitFileReferences('before app.py:3 after'), [
    'before ',
    { text: 'app.py:3', reference: { path: 'app.py', line: 3 } },
    ' after',
  ]);
  assert.deepEqual(splitFileReferences('no files here'), ['no files here']);
});

test('inline code accepts a bare file name because the text is already code', () => {
  assert.deepEqual(parseInlineFileReference('payments.py'), { path: 'payments.py' });
  assert.deepEqual(parseInlineFileReference('payments.py:42'), { path: 'payments.py', line: 42 });
  assert.deepEqual(parseInlineFileReference('payments.py:40-92'), { path: 'payments.py', line: 40, endLine: 92 });
  assert.equal(parseInlineFileReference('npm run build'), undefined);
  assert.equal(parseInlineFileReference('a = 1'), undefined);
  assert.equal(parseInlineFileReference('x + y.py'), undefined);
});

test('a reversed range keeps only its start and a zero line is dropped', () => {
  assert.deepEqual(parseInlineFileReference('a.py:9-3'), { path: 'a.py', line: 9 });
  assert.deepEqual(parseInlineFileReference('a.py:0'), { path: 'a.py' });
});

test('a reference is described the way the coach wrote it', () => {
  assert.equal(describeFileReference({ path: 'payments.py', line: 42 }), 'payments.py:42');
  assert.equal(describeFileReference({ path: 'payments.py', line: 40, endLine: 92 }), 'payments.py:40-92');
  assert.equal(describeFileReference({ path: 'src/app.py' }), 'src/app.py');
});

test('a turn duration reads short while short', () => {
  assert.equal(formatTrailDuration(400), '<1s');
  assert.equal(formatTrailDuration(4100), '4.1s');
  assert.equal(formatTrailDuration(12_400), '12s');
  assert.equal(formatTrailDuration(80_000), '1m 20s');
  assert.equal(formatTrailDuration(120_000), '2m');
});
