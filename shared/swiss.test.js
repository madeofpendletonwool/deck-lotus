import { test } from 'node:test';
import assert from 'node:assert/strict';
import { standings, pairNextRound, roundStatus, matchOutcome } from './swiss.js';

const seats = (n) => Array.from({ length: n }, (_, i) => ({ id: 100 + i, seat: i + 1, player: `P${i + 1}`, dropped: false }));
const result = (round, a, b, wa, wb, draws = 0) => ({ round, seat_a: a, seat_b: b, wins_a: wa, wins_b: wb, draws, reported: true });

test('round one pairs across the table', () => {
  const pairs = pairNextRound(seats(8), []);
  assert.deepEqual(pairs.map((p) => [p.a, p.b]), [[100, 104], [101, 105], [102, 106], [103, 107]]);
});

test('odd tables give the last seat a bye in round one', () => {
  const pairs = pairNextRound(seats(5), []);
  assert.equal(pairs.length, 3);
  assert.deepEqual(pairs.at(-1), { a: 104, b: null });
});

test('later rounds pair by points and avoid rematches', () => {
  const s = seats(4);
  const r1 = [result(1, 100, 102, 2, 0), result(1, 101, 103, 2, 1)];
  const pairs = pairNextRound(s, r1);
  // Winners meet, losers meet
  const asSets = pairs.map((p) => [p.a, p.b].sort().join('-')).sort();
  assert.deepEqual(asSets, ['100-101', '102-103']);
  const r2 = [...r1, result(2, 100, 101, 2, 0), result(2, 102, 103, 0, 2)];
  const third = pairNextRound(s, r2).map((p) => [p.a, p.b].sort().join('-')).sort();
  // Every remaining pairing is new
  assert.deepEqual(third, ['100-103', '101-102']);
});

test('a bye goes to the lowest player without one and dropped players sit out', () => {
  const s = seats(4);
  s[3].dropped = true;
  const r1 = [result(1, 100, 101, 2, 0), { ...result(1, 102, null, 2, 0) }];
  const pairs = pairNextRound(s, r1);
  const bye = pairs.find((p) => p.b == null);
  assert.equal(bye.a, 101);
  assert.ok(!pairs.some((p) => p.a === 103 || p.b === 103));
});

test('standings use points then tiebreakers, byes are wins without an opponent', () => {
  const s = seats(4);
  const m = [result(1, 100, 101, 2, 1), result(1, 102, 103, 2, 0), result(2, 100, 102, 1, 1, 1), result(2, 101, 103, 2, 0)];
  const table = standings(s, m);
  assert.deepEqual(table.map((r) => r.id), [100, 102, 101, 103]);
  assert.equal(table[0].points, 4);
  assert.equal(table[0].draws, 1);
  assert.ok(table.every((r) => r.matchWinPct >= 1 / 3));
  const bye = standings(seats(2), [{ round: 1, seat_a: 100, seat_b: null, wins_a: 2, wins_b: 0, reported: true }]);
  assert.equal(bye[0].points, 3);
  assert.deepEqual(bye[0].opponents, []);
});

test('round status and outcomes', () => {
  const m = [result(1, 100, 101, 2, 0), { ...result(2, 100, 101, 0, 0), reported: false }];
  assert.deepEqual(roundStatus(m), { current: 2, open: 1, next: 3 });
  assert.equal(matchOutcome(m[0], 101), 'loss');
  assert.equal(matchOutcome(m[1], 100), null);
});
