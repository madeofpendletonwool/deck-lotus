import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import {
  webhookEnvelope, signPayload, verifySignature, discordBody, ntfyRequest, isRetryable, maskSecret, newWebhookSecret,
} from './notificationPayloads.js';

test('signature is HMAC-SHA256 over "<timestamp>.<body>"', () => {
  const body = JSON.stringify({ hello: 'world' });
  const expected = crypto.createHmac('sha256', 'whsec_test').update(`1700000000.${body}`).digest('hex');
  assert.equal(signPayload('whsec_test', 1700000000, body), `sha256=${expected}`);
  assert.equal(verifySignature('whsec_test', 1700000000, body, `sha256=${expected}`), true);
  assert.equal(verifySignature('whsec_test', 1700000001, body, `sha256=${expected}`), false);
  assert.equal(verifySignature('other', 1700000000, body, `sha256=${expected}`), false);
  assert.equal(verifySignature('whsec_test', 1700000000, body, 'short'), false);
});

test('webhook envelope carries id, type, time, user and data', () => {
  const env = webhookEnvelope({ id: 'abc', type: 'test.ping', userId: 4, data: { a: 1 }, createdAt: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(env, { id: 'abc', type: 'test.ping', created_at: '2026-01-01T00:00:00.000Z', user_id: 4, data: { a: 1 } });
});

test('Discord body is one embed with no pings', () => {
  const body = discordBody('price.watch_hit', { card_name: 'Sol Ring', condition: 'nm', found_price: 1.5, threshold: 2 }, { link: 'https://x.test/price-monitoring' });
  assert.equal(body.username, 'Deck Lotus');
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.embeds.length, 1);
  const [embed] = body.embeds;
  assert.equal(embed.title, 'Price alert: Sol Ring');
  assert.match(embed.description, /\$1\.50, below your \$2\.00 target/);
  assert.equal(embed.url, 'https://x.test/price-monitoring');
  assert.ok(embed.fields.some((f) => f.name === 'Price' && f.value === '$1.50'));
  assert.equal(typeof embed.color, 'number');
});

test('Discord embed text is clipped to Discord limits', () => {
  const body = discordBody('test.ping', { message: 'x'.repeat(5000) });
  assert.equal(body.embeds[0].description.length, 4096);
});

test('ntfy request posts to server/topic with headers, and encodes non-Latin-1 titles', () => {
  const req = ntfyRequest({ server: 'https://ntfy.sh/', topic: 'deck-lotus-abc', token: 'tk_123' }, 'price.watch_hit', { card_name: 'Æther Vial', condition: 'lp', found_price: 3, threshold: null });
  assert.equal(req.url, 'https://ntfy.sh/deck-lotus-abc');
  assert.equal(req.headers.Authorization, 'Bearer tk_123');
  assert.equal(req.headers.Tags, 'moneybag,card_index');
  assert.match(req.headers.Title, /^=\?UTF-8\?B\?/);
  assert.equal(Buffer.from(req.headers.Title.slice(10, -2), 'base64').toString('utf8'), 'Price alert: Æther Vial');
  assert.match(req.body, /new low: \$3\.00/);
  const plain = ntfyRequest({ topic: 't1' }, 'test.ping', {});
  assert.equal(plain.url, 'https://ntfy.sh/t1');
  assert.equal(plain.headers.Title, 'Deck Lotus test');
  assert.equal(plain.headers.Authorization, undefined);
});

test('retry rules: network errors, 408, 429 and 5xx retry; other 4xx do not', () => {
  for (const s of [null, 408, 425, 429, 500, 502, 503]) assert.equal(isRetryable(s), true, String(s));
  for (const s of [400, 401, 403, 404, 410, 301]) assert.equal(isRetryable(s), false, String(s));
});

test('secrets are masked and new ones are long and prefixed', () => {
  assert.equal(maskSecret('tk_abcdefghijklmnop'), 'tk_a••••mnop');
  assert.equal(maskSecret('short'), '••••');
  assert.equal(maskSecret(''), '');
  assert.match(newWebhookSecret(), /^whsec_[0-9a-f]{48}$/);
});
