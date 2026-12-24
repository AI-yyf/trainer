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
          if (args[0] === 'find-generic-password') {
            return { status: 0, stdout: 'sk-secret-"quoted"\n' };
          }
          return { status: 0 };
        },
      },
      lastFp,
    );
    assert.equal(result, 'written');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].cmd, '/usr/bin/security');
    assert.deepEqual(calls[0].args, ['-i']);
    assert.ok(calls[0].opts.input.includes('sk-secret-\\"quoted\\"'));
    assert.equal(calls[1].cmd, '/usr/bin/security');
    assert.equal(calls[1].args[0], 'find-generic-password');
    assert.ok(fs.existsSync(backupPath));
    const backupParsed = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    assert.equal(backupParsed.apiKey, '');
    assert.equal(backupParsed.apiKeyStorage, 'redacted-backup');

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
      // Fail-closed: NEVER fall back to plaintext apiKey in provider.json.
      assert.equal(written.apiKey, '');
      assert.equal(written.apiKeyStorage, 'unavailable');
      assert.equal(written.apiKeyUnavailableReason, 'keychain_store_failed');

      const winCalls = [];
      const r4 = await mirrorProviderOnce(
        {
          browserHome: dir2,
          platform: 'win32',
          getResolvedConfig: async () => ({ name: 'A', baseUrl: 'https://a/v1', apiKeyRef: 'r', apiKey: 'sk-win-dummy', model: 'gpt-4o-mini', capabilities: { chat: true, responses: false, vision: true, embeddings: false, tools: true, jsonSchema: true, structuredOutput: true, streaming: true } }),
          spawnFn: (cmd, args, opts) => {
            winCalls.push({ cmd, args, opts });
            return { status: 0 };
          },
        },
        { value: '' },
      );
      assert.equal(r4, 'written');
      assert.equal(winCalls[0].cmd, 'powershell.exe');
      assert.equal(winCalls[0].opts.input, 'sk-win-dummy');
      const writtenWin = JSON.parse(fs.readFileSync(path.join(dir2, 'provider.json'), 'utf8'));
      assert.equal(writtenWin.apiKey, '');
      assert.equal(writtenWin.apiKeyStorage, 'keychain');

      // Failed subsequent vault write preserves the existing valid keychain pointer.
      const r5 = await mirrorProviderOnce(
        {
          browserHome: dir2,
          platform: 'darwin',
          getResolvedConfig: async () => ({ name: 'A', baseUrl: 'https://a/v1', apiKeyRef: 'r', apiKey: 'sk-new-dummy', model: 'gpt-4.1', capabilities: { chat: true, responses: false, vision: true, embeddings: false, tools: true, jsonSchema: true, structuredOutput: true, streaming: true } }),
          spawnFn: () => ({ status: 1 }),
        },
        { value: '' },
      );
      assert.equal(r5, 'written');
      const preserved = JSON.parse(fs.readFileSync(path.join(dir2, 'provider.json'), 'utf8'));
      assert.equal(preserved.apiKey, '');
      assert.equal(preserved.apiKeyStorage, 'keychain');
      assert.equal(preserved.apiKeyUnavailableReason, 'keychain_store_failed');
    } finally {
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
