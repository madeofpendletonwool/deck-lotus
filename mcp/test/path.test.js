/**
 * call_api checks a path against the route manifest as written; fetch then normalises it. These
 * paths must be refused, or a token could reach a route the manifest excludes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSafePath } from '../src/path.js';

test('plain API paths pass, query string included', () => {
  assert.equal(assertSafePath('/api/decks/12/stats'), '/api/decks/12/stats');
  assert.equal(assertSafePath('/api/cards/search?q=../x'), '/api/cards/search?q=../x');
  assert.equal(assertSafePath('/api/cards/name/Fire%20%2F%2F%20Ice'), '/api/cards/name/Fire%20%2F%2F%20Ice');
  assert.equal(assertSafePath('/api/cards/name/Lightning Bolt'), '/api/cards/name/Lightning Bolt');
});

test('anything outside /api/ is refused', () => {
  for (const p of ['', 'api/decks', '/health', '//api/decks', 'http://evil/api/x']) assert.throws(() => assertSafePath(p), /\/api\//, p);
});

test('dot segments are refused however they are written', () => {
  for (const p of ['/api/decks/../auth/api-keys', '/api/decks/%2e%2e/cards/7', '/api/decks/%2E%2E/cards/7', '/api/decks/./1', '/api/cards/name/..']) {
    assert.throws(() => assertSafePath(p), /segments/, p);
  }
});

test('backslashes, fragments and control characters are refused', () => {
  for (const p of ['/api/decks/1/cards/x\\..\\..\\..\\auth\\api-keys\\5', '/api/decks/1#x', '/api/decks/1\n2', '/api/decks/1\u00002']) {
    assert.throws(() => assertSafePath(p), /backslashes/, JSON.stringify(p));
  }
  assert.throws(() => assertSafePath('/api/cards/name/%E0%A4%A'), /malformed/);
});

test('a path that passes is the path the API will see', () => {
  const base = 'http://deck-lotus:3000';
  for (const p of ['/api/decks/12/cards/7', '/api/cards/name/Fire%20%2F%2F%20Ice', '/api/cards/search?q=a']) {
    assert.equal(new URL(base + assertSafePath(p)).pathname, new URL(base + p).pathname);
    assert.equal(new URL(base + p).pathname.split('/').length, p.split('?')[0].split('/').length, 'no segments added or dropped');
  }
});
