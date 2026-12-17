import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptToken, decryptToken } from './tokenCipher.js';

test('a token round-trips, and each encryption differs', () => {
  const a = encryptToken('dlmcp_abc123', 'secret');
  const b = encryptToken('dlmcp_abc123', 'secret');
  assert.notEqual(a, b);
  assert.ok(!a.includes('dlmcp_abc123'));
  assert.equal(decryptToken(a, 'secret'), 'dlmcp_abc123');
});

test('another secret, tampering or nothing stored gives null', () => {
  const stored = encryptToken('dlmcp_abc123', 'secret');
  assert.equal(decryptToken(stored, 'other'), null);
  const parts = stored.split(':');
  parts[3] = Buffer.from('tampered').toString('base64url');
  assert.equal(decryptToken(parts.join(':'), 'secret'), null);
  assert.equal(decryptToken(null, 'secret'), null);
  assert.equal(decryptToken('garbage', 'secret'), null);
  assert.throws(() => encryptToken('x', ''));
});
