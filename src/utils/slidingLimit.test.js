import test from 'node:test';
import assert from 'node:assert/strict';
import { slidingLimit } from './slidingLimit.js';

test('allows max calls per key in a window, and forgets old ones', () => {
  const allow = slidingLimit({ max: 2, windowMs: 1000 });
  assert.deepEqual([allow('a', 0), allow('a', 10), allow('a', 20), allow('b', 20)], [true, true, false, true]);
  assert.equal(allow('a', 1005), true);
  assert.equal(allow('a', 1006), false);
});

test('never remembers more than maxKeys', () => {
  const allow = slidingLimit({ max: 1, windowMs: 1000, maxKeys: 2 });
  for (const k of ['a', 'b', 'c']) allow(k, 0);
  assert.equal(allow('a', 1), true); // forgotten, so allowed again
  assert.equal(allow('c', 1), false);
});
