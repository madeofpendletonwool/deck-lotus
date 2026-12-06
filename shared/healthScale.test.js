import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateAtLeast, rateAtMost, rateNear, weightedScore, scoreBreakdown, deckPace, scoreLabel } from './healthScale.js';

const bands = { strength: 12, adequate: 10, caution: 7 };

test('rateAtLeast puts values in the right band with points rising inside it', () => {
  assert.equal(rateAtLeast(3, bands).rating, 'weakness');
  assert.equal(rateAtLeast(7, bands).rating, 'caution');
  assert.equal(rateAtLeast(10, bands).rating, 'adequate');
  assert.equal(rateAtLeast(12, bands).rating, 'strength');
  assert.equal(rateAtLeast(0, bands).points, 0);
  assert.equal(rateAtLeast(7, bands).points, 35);
  assert.equal(rateAtLeast(10, bands).points, 65);
  assert.equal(rateAtLeast(12, bands).points, 85);
  assert.equal(rateAtLeast(30, bands).points, 100);
  assert.ok(rateAtLeast(11, bands).points > rateAtLeast(10, bands).points);
});

test('a zero caution threshold makes none a Caution, not a Weakness', () => {
  assert.equal(rateAtLeast(0, { strength: 4, adequate: 1, caution: 0 }).rating, 'caution');
});

test('rateAtMost is the mirror: less is better', () => {
  const b = { strength: 0.05, adequate: 0.12, caution: 0.2 };
  assert.equal(rateAtMost(0, b).rating, 'strength');
  assert.equal(rateAtMost(0, b).points, 100);
  assert.equal(rateAtMost(0.1, b).rating, 'adequate');
  assert.equal(rateAtMost(0.15, b).rating, 'caution');
  assert.equal(rateAtMost(0.5, b, 0.4).rating, 'weakness');
  assert.equal(rateAtMost(0.5, b, 0.4).points, 0);
});

test('rateNear scores the distance from a target either way', () => {
  const b = { strength: 1, adequate: 2, caution: 4 };
  assert.equal(rateNear(38, 37.5, b).rating, 'strength');
  assert.equal(rateNear(35, 37, b).rating, 'adequate');
  assert.equal(rateNear(40, 37, b).rating, 'caution');
  assert.equal(rateNear(30, 37, b).rating, 'weakness');
  assert.equal(rateNear(35, 37, b).points, rateNear(39, 37, b).points);
});

test('weightedScore skips checks that do not apply; breakdown shares add to 100', () => {
  const checks = [
    { id: 'a', label: 'A', points: 100, weight: 3 },
    { id: 'b', label: 'B', points: 0, weight: 1 },
    { id: 'c', label: 'C', points: 0, weight: 5, applies: false },
  ];
  assert.equal(weightedScore(checks), 75);
  const parts = scoreBreakdown(checks);
  assert.deepEqual(parts.map((p) => p.id), ['a', 'b']);
  assert.equal(parts.reduce((s, p) => s + p.weight, 0), 100);
  assert.equal(weightedScore([]), null);
});

test('deckPace treats a nearly full deck as full', () => {
  assert.equal(deckPace(98, 99), 1);
  assert.equal(deckPace(40, 100), 0.4);
  assert.equal(deckPace(1, 100), 0.1);
  assert.equal(deckPace(10, 0), 1);
  assert.equal(scoreLabel(90), 'Excellent');
  assert.equal(scoreLabel(null), '—');
});
