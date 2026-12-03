import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateAddress, checkTargetUrl } from './netGuard.js';

test('private and special IPv4 ranges are private', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.10', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
});

test('public IPv4 addresses are not private', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '172.15.255.255', '100.128.0.1', '93.184.216.34']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('IPv6 loopback, unique-local, link-local and mapped private v4 are private', () => {
  for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1%en0', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:7f00:1', 'ff02::1', '64:ff9b::a00:1']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', '::ffff:8.8.8.8']) {
    assert.equal(isPrivateAddress(ip), false, ip);
  }
});

test('garbage is treated as private (refused)', () => {
  assert.equal(isPrivateAddress('not-an-ip'), true);
  assert.equal(isPrivateAddress(''), true);
});

test('checkTargetUrl refuses private targets unless allowed', () => {
  assert.equal(checkTargetUrl('http://127.0.0.1:8123/api/webhook/x').ok, false);
  assert.equal(checkTargetUrl('http://[::1]/x').ok, false);
  assert.equal(checkTargetUrl('http://localhost:3000/x').ok, false);
  assert.equal(checkTargetUrl('http://homeassistant.local/x').ok, false);
  assert.equal(checkTargetUrl('http://nas/x').ok, false);
  assert.equal(checkTargetUrl('http://192.168.1.5/x', { allowPrivate: true }).ok, true);
  assert.equal(checkTargetUrl('https://example.com/hook').ok, true);
});

test('checkTargetUrl refuses other schemes and embedded credentials', () => {
  assert.equal(checkTargetUrl('ftp://example.com').ok, false);
  assert.equal(checkTargetUrl('file:///etc/passwd', { allowPrivate: true }).ok, false);
  assert.equal(checkTargetUrl('https://user:pass@example.com').ok, false);
  assert.equal(checkTargetUrl('nonsense').ok, false);
});
