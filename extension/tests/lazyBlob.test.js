const test = require('node:test');
const assert = require('node:assert/strict');

const {
  isLazyBlobPointer,
  resolveLazyBlobPreview,
  registerLazyBlobFetcher,
  fetchLazyBlobContent,
  getCachedLazyBlob,
  resetLazyBlobCacheForTests,
} = require('../dist/shared/src/lazyBlob.js');

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

test('lazyBlob validates pointers, caches hits, deduplicates inflight, and retries failures', async () => {
  resetLazyBlobCacheForTests();
  assert.equal(isLazyBlobPointer({ lazy: true, blob_id: SHA_A, byte_size: 4096, preview: 'hi' }), true);
  assert.equal(isLazyBlobPointer({ lazy: true, blob_id: 'bad', byte_size: 10, preview: 'hi' }), false);
  assert.equal(resolveLazyBlobPreview({ lazy: true, blob_id: SHA_A, byte_size: 10, preview: 'prev' }), 'prev');

  let calls = 0;
  registerLazyBlobFetcher(async (id) => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return `payload:${id.slice(0, 4)}`;
  });
  const [r1, r2] = await Promise.all([fetchLazyBlobContent(SHA_A), fetchLazyBlobContent(SHA_A)]);
  assert.equal(r1, 'payload:aaaa');
  assert.equal(r2, 'payload:aaaa');
  assert.equal(calls, 1);
  assert.equal(getCachedLazyBlob(SHA_A), 'payload:aaaa');

  let attempts = 0;
  registerLazyBlobFetcher(async () => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error('temporary failure');
    }
    return 'recovered';
  });
  await assert.rejects(() => fetchLazyBlobContent(SHA_B), /temporary failure/);
  assert.equal(getCachedLazyBlob(SHA_B), undefined);
  assert.equal(await fetchLazyBlobContent(SHA_B), 'recovered');
  assert.equal(attempts, 2);
});
