import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ACCOUNT_LOCKOUT_MS,
  buildAllowedFrameAncestors,
  buildStrongPasswordCheck,
  evaluateAccountLockout,
  extractIpPrefix,
  isAllowedOrigin,
  MAX_FAILED_LOGIN_ATTEMPTS,
  parseCookieHeader,
  timingSafeEqualHex,
  validateFileContentSignature,
} from './securityPolicy.ts';

test('parseCookieHeader parses cookies safely including equals signs and URL encoding', () => {
  const parsed = parseCookieHeader('foo=bar; meetup_session=mt_abc%3D123; empty=; bad=%E0%A4%A');
  assert.equal(parsed.foo, 'bar');
  assert.equal(parsed.meetup_session, 'mt_abc=123');
  assert.equal(parsed.empty, '');
  assert.equal(parsed.bad, '%E0%A4%A');
  assert.deepEqual(parseCookieHeader(undefined), {});
});

test('extractIpPrefix masks IPv4 to /24 and IPv6 to /48 without storing full client IP', () => {
  assert.equal(extractIpPrefix('203.0.113.45, 10.0.0.1'), '203.0.113.0/24');
  assert.equal(extractIpPrefix('::ffff:192.168.10.99'), '192.168.10.0/24');
  assert.equal(extractIpPrefix('2001:0db8:85a3:0000:0000:8a2e:0370:7334'), '2001:0db8:85a3::/48');
  assert.equal(extractIpPrefix(null), null);
});

test('buildAllowedFrameAncestors keeps restricted defaults and sanitizes extra HTTPS origins', () => {
  const list = buildAllowedFrameAncestors('https://corp.example.com, http://insecure.example, javascript:alert(1)');
  assert.ok(list.includes("'self'"));
  assert.ok(list.includes('https://aistudio.google.com'));
  assert.ok(list.includes('https://corp.example.com'));
  assert.ok(!list.includes('http://insecure.example'));
  assert.ok(!list.includes('javascript:alert(1)'));
  assert.ok(!list.includes('*'));
});

test('isAllowedOrigin permits matching host/APP_URL/localhost/run.app and blocks cross-origin attackers', () => {
  assert.equal(isAllowedOrigin('http://localhost:3000', 'localhost:3000'), true);
  assert.equal(isAllowedOrigin('https://app.meetup.example', 'api.meetup.example', 'https://app.meetup.example'), true);
  assert.equal(isAllowedOrigin('https://ais-dev-abc.asia-east1.run.app', 'other'), true);
  assert.equal(isAllowedOrigin('https://evil.example', 'localhost:3000', 'https://app.meetup.example'), false);
  assert.equal(isAllowedOrigin('http://evil.run.app', 'localhost:3000'), false);
  assert.equal(isAllowedOrigin(undefined, 'localhost:3000'), false);
});

test('evaluateAccountLockout locks after threshold attempts for ACCOUNT_LOCKOUT_MS', () => {
  const now = 1_700_000_000_000;
  const before = evaluateAccountLockout(MAX_FAILED_LOGIN_ATTEMPTS - 2, now);
  assert.equal(before.justLocked, false);
  assert.equal(before.lockedUntil, null);

  const locked = evaluateAccountLockout(MAX_FAILED_LOGIN_ATTEMPTS - 1, now);
  assert.equal(locked.justLocked, true);
  assert.equal(locked.failedAttempts, MAX_FAILED_LOGIN_ATTEMPTS);
  assert.equal(locked.lockedUntil?.getTime(), now + ACCOUNT_LOCKOUT_MS);
});

test('validateFileContentSignature blocks executables, SVG, disguised HTML, and spoofed binary formats', () => {
  const enc = (s: string) => new TextEncoder().encode(s);

  // ELF binary disguised as PDF
  assert.equal(
    validateFileContentSignature(new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02]), 'report.pdf', 'application/pdf').ok,
    false,
  );
  // Windows PE/MZ disguised as TXT
  assert.equal(
    validateFileContentSignature(new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), 'notes.txt', 'text/plain').ok,
    false,
  );
  // Shell script shebang
  assert.equal(
    validateFileContentSignature(enc('#!/bin/sh\necho hi'), 'run.txt', 'text/plain').ok,
    false,
  );
  // SVG rejected
  assert.equal(
    validateFileContentSignature(enc('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), 'logo.svg', 'image/svg+xml').ok,
    false,
  );
  // Disguised HTML/script inside PDF
  assert.equal(
    validateFileContentSignature(enc('<html><script>alert(1)</script></html>'), 'doc.pdf', 'application/pdf').ok,
    false,
  );
  // Invalid PDF magic bytes
  assert.equal(
    validateFileContentSignature(enc('not really a pdf file'), 'doc.pdf', 'application/pdf').ok,
    false,
  );
  // Valid PDF magic bytes
  assert.equal(
    validateFileContentSignature(enc('%PDF-1.7\n1 0 obj'), 'doc.pdf', 'application/pdf').ok,
    true,
  );
  // Valid PNG magic bytes
  assert.equal(
    validateFileContentSignature(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'pic.png', 'image/png').ok,
    true,
  );
  // Valid plain text
  assert.equal(
    validateFileContentSignature(enc('Quarterly roadmap notes and priorities.'), 'notes.txt', 'text/plain').ok,
    true,
  );
});

test('buildStrongPasswordCheck rejects short, oversized, and common passwords', () => {
  assert.equal(buildStrongPasswordCheck('short').valid, false);
  assert.equal(buildStrongPasswordCheck('password123').valid, false);
  assert.equal(buildStrongPasswordCheck('a'.repeat(129)).valid, false);
  assert.equal(buildStrongPasswordCheck('Orchid!Timber#49').valid, true);
});

test('timingSafeEqualHex matches equal hex digests and rejects mismatches', () => {
  const a = 'a3f190c4e2b8';
  const b = 'a3f190c4e2b8';
  const c = 'a3f190c4e2b9';
  assert.equal(timingSafeEqualHex(a, b), true);
  assert.equal(timingSafeEqualHex(a, c), false);
  assert.equal(timingSafeEqualHex(a, 'a3f1'), false);
});
