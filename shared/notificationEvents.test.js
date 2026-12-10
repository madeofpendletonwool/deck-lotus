import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_TYPES, channelWants, normalizeEventTypes, describeEvent } from './notificationEvents.js';

test('the catalog has the planned types from the roadmap', () => {
  const types = EVENT_TYPES.map((e) => e.type);
  for (const t of ['price.watch_hit', 'price.pct_move', 'loan.overdue', 'sync.completed', 'newcards.fit_decks', 'deck.updated', 'game.logged', 'inventory.added']) {
    assert.ok(types.includes(t), t);
  }
  assert.equal(new Set(types).size, types.length);
});

test('channels get what they subscribe to, and always the test ping', () => {
  assert.equal(channelWants(['*'], 'deck.updated'), true);
  assert.equal(channelWants(['price.watch_hit'], 'price.watch_hit'), true);
  assert.equal(channelWants(['price.watch_hit'], 'deck.updated'), false);
  assert.equal(channelWants([], 'test.ping'), true);
  assert.equal(channelWants(null, 'deck.updated'), false);
});

test('event type lists are cleaned', () => {
  assert.deepEqual(normalizeEventTypes(['price.watch_hit', 'bogus', 'price.watch_hit', 'test.ping']), ['price.watch_hit']);
  assert.deepEqual(normalizeEventTypes(['deck.updated', '*']), ['*']);
  assert.deepEqual(normalizeEventTypes('nope'), []);
});

test('every catalog type reads as a message with its sample payload', () => {
  for (const e of EVENT_TYPES) {
    const d = describeEvent(e.type, e.sample);
    assert.ok(d.title && !d.title.includes('undefined'), `${e.type} title: ${d.title}`);
    assert.ok(d.message && !d.message.includes('undefined'), `${e.type} message: ${d.message}`);
  }
  assert.match(describeEvent('something.new', { a: 1 }).title, /something\.new/);
});

test('price alerts read like the old ntfy messages', () => {
  assert.equal(
    describeEvent('price.watch_hit', { card_name: 'Sol Ring', condition: 'nm', found_price: 1, threshold: 2 }).message,
    'Sol Ring (NM) is now $1.00, below your $2.00 target.'
  );
  assert.equal(describeEvent('price.watch_hit', { card_name: 'Sol Ring', condition: 'any', found_price: 1 }).message, 'Sol Ring (any condition) hit a new low: $1.00.');
});
