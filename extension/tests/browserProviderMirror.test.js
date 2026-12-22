'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  KEYCHAIN_SYNC_ACCOUNT,
  mirrorProviderOnce,
} = require(path.resolve(__dirname, '..', 'dist', 'extension', 'src', 'provider', 'browserProviderMirror.js'));

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'trainer-mirror-test-'));
}

test('mirrorProviderOnce backs up legacy file, strips sensitive headers, and uses keychain via stdin', async () => {
  const dir = makeTempDir();
  try {
    const providerPath = path.join(dir, 'provider.json');
    const backupPath = path.join(dir, 'provider.independent.json');
    const legacyRaw = JSON.stringify({ baseUrl: 'https://old.example/v1', model: 'old-model', protocol: 'openai_chat_completions_compatible', apiKey: 'sk-old' });
    fs.writeFileSync(providerPath, legacyRaw, { encoding: 'utf8', mode: 0o600 });

    const calls = [];
    const lastFp = { value: '' };
    const result = await mirrorProviderOnce(
      {
        browserHome: dir,
        platform: 'darwin',
        getResolvedConfig: async () => ({
          name: 'OpenAI',
          baseUrl: 'https://api.example/v1',
          apiKeyRef: 'ref',
          apiKey: 'sk-secret-"quoted"',
          model: 'gpt-4o',
          protocol: 'openai_chat_completions_compatible',
          capabilities: { chat: true, responses: false, vision: true, embeddings: false, tools: true, jsonSchema: true, structuredOutput: true, streaming: true },
          requestDefaults: {
            temperature: 0.3,
            extra_headers: { Authorization: 'Bearer nope', 'X-API-Key': 'nope', 'X-Custom': 'keep' },
          },
        }),
        spawnFn: (cmd, args, opts) => {
          calls.push({ cmd, args, opts });
          return { status: 0 };
        },
      },
      lastFp,
    );
    assert.equal(result, 'written');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, '/usr/bin/security');
    assert.deepEqual(calls[0].args, ['-i']);
    assert.ok(calls[0].opts.input.includes('sk-secret-\\"quoted\\"'));
    assert.ok(fs.existsSync(backupPath));
    assert.equal(fs.readFileSync(backupPath, 'utf8'), legacyRaw);

    const written = JSON.parse(fs.readFileSync(providerPath, 'utf8'));
    assert.equal(written.syncMode, 'vscode-mirror');
    assert.equal(written.apiKey, '');
    assert.equal(written.apiKeyStorage, 'keychain');
    assert.equal(written.apiKeyAccount, KEYCHAIN_SYNC_ACCOUNT);
    assert.deepEqual(written.requestDefaults.extra_headers, { 'X-Custom': 'keep' });

    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(providerPath).mode & 0o077, 0);
      assert.equal(fs.statSync(backupPath).mode & 0o077, 0);
    }

    // Unchanged fingerprint skips rewrite and vault call.
    const second = await mirrorProviderOnce(
      {
        browserHome: dir,
        platform: 'darwin',
        getResolvedConfig: async () => ({
          name: 'OpenAI',
          baseUrl: 'https://api.example/v1',
          apiKeyRef: 'ref',
          apiKey: 'sk-secret-"quoted"',
          model: 'gpt-4o',
          protocol: 'openai_chat_completions_compatible',
          capabilities: { chat: true, responses: false, vision: true, embeddings: false, tools: true, jsonSchema: true, structuredOutput: true, streaming: true },
          requestDefaults: {
            temperature: 0.3,
            extra_headers: { Authorization: 'Bearer nope', 'X-API-Key': 'nope', 'X-Custom': 'keep' },
          },
        }),
        spawnFn: () => {
          throw new Error('should not be called when unchanged');
        },
      },
      lastFp,
    );
    assert.equal(second, 'skipped-unchanged');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mirrorProviderOnce respects independent opt-out, followVsCodeModel false, and inline fallback', async () => {
  const dir = makeTempDir();
  try {
    const providerPath = path.join(dir, 'provider.json');
    fs.writeFileSync(
      providerPath,
      JSON.stringify({ syncMode: 'independent', baseUrl: 'https://solo/v1', model: 'solo', protocol: 'openai_chat_completions_compatible', apiKey: '' }),
      { mode: 0o600 },
    );
    const r1 = await mirrorProviderOnce(
      {
        browserHome: dir,
        platform: 'darwin',
        getResolvedConfig: async () => ({ name: 'A', baseUrl: 'https://a/v1', apiKeyRef: 'r', model: 'gpt-4o', capabilities: { chat: true, responses: false, vision: true, embeddings: false, tools: true, jsonSchema: true, structuredOutput: true, streaming: true } }),
      },
      { value: '' },
    );
    assert.equal(r1, 'skipped-independent');

    const r2 = await mirrorProviderOnce(
      {
        browserHome: dir,
        getFollowEnabled: () => false,
        getResolvedConfig: async () => undefined,
      },
      { value: '' },
    );
    assert.equal(r2, 'skipped-disabled');

    const dir2 = makeTempDir();
    try {
      const r3 = await mirrorProviderOnce(
        {
          browserHome: dir2,
          platform: 'darwin',
          getResolvedConfig: async () => ({ name: 'A', baseUrl: 'https://a/v1', apiKeyRef: 'r', apiKey: 'sk-fallback', model: 'gpt-4o', capabilities: { chat: true, responses: false, vision: true, embeddings: false, tools: true, jsonSchema: true, structuredOutput: true, streaming: true } }),
          spawnFn: () => ({ status: 1 }),
        },
        { value: '' },
      );
      assert.equal(r3, 'written');
      const written = JSON.parse(fs.readFileSync(path.join(dir2, 'provider.json'), 'utf8'));
      assert.equal(written.apiKey, 'sk-fallback');
      assert.equal(written.apiKeyStorage, undefined);
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
