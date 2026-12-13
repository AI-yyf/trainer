'use strict';

// The browser extension's last line before it opens a tab, injects a script
// and reads the page back: isPublicHttpUrl. The sidecar vets a relay URL
// first, but the extension re-checks it, and it re-checks the redirect target
// the page itself chose — so this guard has to agree with the sidecar's.
//
// It used to disagree. `new URL()` normalises `::ffff:127.0.0.1` to
// `::ffff:7f00:1`, so the dotted-tail regex that was meant to catch IPv4-
// mapped addresses never matched, and every mapped, compatible, NAT64 and
// 6to4 spelling of a private address was allowed through. The same address
// written as plain IPv4 was blocked.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const TrainerCapture = require(
  path.resolve(__dirname, '..', '..', 'browser-extension', 'shared.js'),
);

const isPublicHttpUrl = TrainerCapture.isPublicHttpUrl;

/** Addresses that must never be fetched: loopback, link-local, RFC1918, CGNAT, metadata. */
const BLOCKED = [
  // Plain IPv4 and the non-canonical spellings OS resolvers still accept.
  'http://127.0.0.1/health',
  'http://10.0.0.5/x',
  'http://192.168.1.1/x',
  'http://172.16.0.1/x',
  'http://100.64.0.1/x',
  'http://169.254.169.254/latest/meta-data/',
  'http://0177.0.0.1/',
  'http://2130706433/',
  'http://127.1/',
  'http://localhost:8765/x',
  // IPv4-mapped, in both the dotted and the normalised hexadecimal form.
  'http://[::ffff:127.0.0.1]/x',
  'http://[::ffff:7f00:1]/x',
  'http://[::ffff:169.254.169.254]/latest/meta-data/',
  'http://[::ffff:10.0.0.1]/x',
  'http://[::ffff:192.168.1.1]/x',
  'http://[::ffff:172.16.0.1]/x',
  'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
  'http://[0:0:0:0:0:ffff:169.254.169.254]/latest/meta-data/',
  // IPv4-compatible (deprecated, still routed by some stacks).
  'http://[::7f00:1]/x',
  'http://[::a9fe:a9fe]/x',
  // NAT64 well-known prefix.
  'http://[64:ff9b::a9fe:a9fe]/',
  'http://[64:ff9b::7f00:1]/',
  // 6to4.
  'http://[2002:a9fe:a9fe::]/',
  'http://[2002:7f00:1::]/',
  // IPv6 ranges that carry no IPv4 address of their own.
  'http://[::1]/x',
  'http://[::]/x',
  'http://[fd00::1]/x',
  'http://[fe80::1]/x',
  'http://[ff02::1]/x',
  // The port rule is independent of the address rule.
  'http://[::ffff:127.0.0.1]:8765/',
];

/** Addresses a learner legitimately reaches, including over translation prefixes. */
const ALLOWED = [
  'https://example.com/x',
  'https://api.example.com/v1/models',
  'http://[2606:4700::1111]/x',
  'http://[2a00:1450:4001:80f::200e]/x',
  'http://[::ffff:8.8.8.8]/x',
  'http://[2002:0808:0808::]/',
  'http://[64:ff9b::808:808]/',
];

test('the relay guard blocks every spelling of a non-public address', () => {
  for (const url of BLOCKED) {
    assert.equal(isPublicHttpUrl(url), false, `${url} must not be fetchable`);
  }
});

test('the relay guard still lets a public address through', () => {
  for (const url of ALLOWED) {
    assert.equal(isPublicHttpUrl(url), true, `${url} must stay fetchable`);
  }
});

test('an IPv6 literal the guard cannot read is never assumed public', () => {
  // Not something new URL() produces, but the guard must fail closed rather
  // than fall through to "public" for text it failed to parse.
  for (const url of [
    'http://[::ffff:127.0.0.1:99999]/x',
    'http://[1:2:3:4:5:6:7:8:9]/x',
    'http://[:::1]/x',
  ]) {
    assert.equal(isPublicHttpUrl(url), false, `${url} must not be fetchable`);
  }
});

test('a credentialed or non-http url is refused before the address rules', () => {
  assert.equal(isPublicHttpUrl('http://user:pass@example.com/x'), false);
  assert.equal(isPublicHttpUrl('file:///etc/passwd'), false);
  assert.equal(isPublicHttpUrl('chrome-extension://abc/x'), false);
  assert.equal(isPublicHttpUrl('not a url'), false);
  assert.equal(isPublicHttpUrl(''), false);
});
