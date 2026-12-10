import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wilson, shrink, finish, emptyRecord, addResult, recordLabel, isThin, outcomeScore } from './winRates.js';

const close = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('wilson matches the textbook interval', () => {
  // 7 of 10: the Wilson 95% interval is about 39.7% to 89.2%
  const ci = wilson(7, 10);
  close(ci.low, 0.3968);
  close(ci.high, 0.8922);
  assert.deepEqual(wilson(0, 0), { low: 0, high: 1 });
});

test('shrink pulls towards 50% or towards a given par', () => {
  assert.equal(shrink(0, 0), 0.5);
  assert.equal(shrink(0, 0, 10, 0.25), 0.25);
  close(shrink(4, 4, 4, 0.25), (4 + 1) / 8);
});

test('records count wins, losses and half-point draws', () => {
  const rec = emptyRecord();
  addResult(rec, 1);
  addResult(rec, 1);
  addResult(rec, 0);
  addResult(rec, 0.5);
  const r = finish(rec);
  assert.equal(r.n, 4);
  assert.equal(r.score, 2.5);
  assert.equal(r.rate, 0.625);
  assert.equal(recordLabel(r), '2–1–1');
  assert.equal(outcomeScore(2, 1), 1);
  assert.equal(outcomeScore(1, 1), 0.5);
});

test('isThin flags small samples and wide intervals', () => {
  const few = finish(addResult(addResult(emptyRecord(), 1), 0));
  assert.ok(isThin(few));
  const rec = emptyRecord();
  for (let i = 0; i < 60; i++) addResult(rec, i % 2);
  assert.ok(!isThin(finish(rec)));
});
