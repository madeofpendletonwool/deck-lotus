import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGameQueue, isRetryable } from './gameQueue.js';

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('network failures are retried, refusals are not', () => {
  assert.equal(isRetryable(new TypeError('Failed to fetch')), true);
  assert.equal(isRetryable(new Error('HTTP 503')), true);
  assert.equal(isRetryable(new Error('Card data is updating, so changes are paused.')), true);
  assert.equal(isRetryable(new Error('Deck not found or access denied')), false);
  assert.equal(isRetryable(null), false);
});

test('queued games wait while offline and send in order when back', async () => {
  const storage = memoryStorage();
  let online = false;
  const sent = [];
  const q = createGameQueue({
    storage,
    send: async (e) => {
      if (!online) throw new TypeError('Failed to fetch');
      sent.push(e.body.client_ref);
    },
  });
  q.add({ deckId: 1, body: { client_ref: 'a', result: 'win' } });
  q.add({ deckId: 1, body: { client_ref: 'b', result: 'loss' } });
  q.add({ deckId: 1, body: { client_ref: 'a', result: 'draw' } }); // the same game again replaces it
  assert.equal(q.size(), 2);
  let r = await q.flush();
  assert.equal(r.left, 2);
  assert.equal(q.list()[0].tries, 1);
  online = true;
  r = await q.flush();
  assert.deepEqual(sent, ['b', 'a']);
  assert.equal(r.sent.length, 2);
  assert.equal(r.left, 0);
  assert.equal(storage.getItem('lifeCounter.queue'), null);
});

test('a game the server refuses is dropped and reported', async () => {
  const q = createGameQueue({
    storage: memoryStorage(),
    send: async (e) => {
      if (e.deckId === 9) throw new Error('Deck not found or access denied');
    },
  });
  q.add({ deckId: 9, body: { client_ref: 'x' } });
  q.add({ deckId: 1, body: { client_ref: 'y' } });
  const r = await q.flush();
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].entry.deckId, 9);
  assert.equal(r.sent.length, 1);
  assert.equal(r.left, 0);
});

test('one flush at a time', async () => {
  let calls = 0;
  const q = createGameQueue({ storage: memoryStorage(), send: async () => { calls++; await new Promise((r) => setTimeout(r, 5)); } });
  q.add({ deckId: 1, body: { client_ref: 'a' } });
  const [a, b] = [q.flush(), q.flush()];
  assert.equal(a, b);
  await a;
  assert.equal(calls, 1);
});

test('a queued game can be changed or taken back before it is sent', () => {
  const q = createGameQueue({ storage: memoryStorage(), send: async () => {} });
  q.add({ deckId: 1, body: { client_ref: 'a', result: 'win' } });
  q.add({ deckId: 1, body: { client_ref: 'b', result: 'loss' } });
  assert.equal(q.update('a', { notes: 'Top-decked it' }), true);
  assert.equal(q.list()[0].body.notes, 'Top-decked it');
  assert.equal(q.list()[0].body.result, 'win');
  assert.equal(q.update('zzz', { notes: 'x' }), false);
  assert.equal(q.remove('a'), true);
  assert.equal(q.remove('a'), false);
  assert.deepEqual(q.list().map((e) => e.body.client_ref), ['b']);
});
