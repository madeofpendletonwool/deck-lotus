import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adjustTimer, cleanTournament, newTournament, nextPairs, pauseTimer, podsOf, progress, setResult, startRound,
  startTimer, suggestedRounds, table, timeLeft, undoRound,
} from './tournament.js';

const names = (n) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
/** Repeatable random numbers. */
const seeded = (s) => () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
const make = (n, extra = {}) => ({ ...newTournament({ players: names(n) }), ...extra });
const playRound = (t, random) => t.matches.filter((m) => !m.reported)
  .reduce((acc, m) => setResult(acc, m.round, m.seat_a, [[2, 0, 0], [1, 2, 0], [1, 1, 1]][Math.floor(random() * 3)]), t);
const rematches = (t) => {
  const seen = new Set();
  return t.matches.filter((m) => m.seat_b != null).filter((m) => {
    const key = [m.seat_a, m.seat_b].sort((a, b) => a - b).join('-');
    return seen.has(key) || !seen.add(key);
  }).length;
};

test('rounds follow the player count', () => {
  assert.deepEqual([2, 4, 5, 8, 9, 16, 17].map(suggestedRounds), [1, 2, 3, 3, 4, 4, 5]);
});

test('round one pairs across the table, inside each pod', () => {
  assert.deepEqual(nextPairs(make(8)), [[1, 5], [2, 6], [3, 7], [4, 8]]);
  assert.deepEqual(podsOf(names(16)).map((p) => p.length), [8, 8]);
  assert.deepEqual(podsOf(names(11)).map((p) => p.length), [11]);
  assert.deepEqual(podsOf(names(22)).map((p) => p.length), [8, 7, 7]);
  assert.deepEqual(nextPairs(make(16)).slice(3, 6), [[4, 8], [9, 13], [10, 14]]);
  const odd = nextPairs(make(7, { acrossTable: true }));
  assert.deepEqual(odd.at(-1), [7, null]);
});

test('round1Bye option lets organizers randomize the round 1 bye with across-the-table pairing', () => {
  const random = seeded(42);
  const byes = new Set();
  for (let i = 0; i < 12; i++) {
    const pairs = nextPairs(make(7, { acrossTable: true, round1Bye: 'random' }), random);
    const bye = pairs.find(([, b]) => b == null)?.[0];
    assert.ok(bye >= 1 && bye <= 7);
    byes.add(bye);
    // Remaining 6 players still pair across the table in seat order
    const seated = [1, 2, 3, 4, 5, 6, 7].filter((id) => id !== bye);
    const expected = [[seated[0], seated[3]], [seated[1], seated[4]], [seated[2], seated[5]]];
    assert.deepEqual(pairs.filter(([, b]) => b != null), expected);
  }
  assert.ok(byes.size > 1, 'random round1Bye should not always pick the last seat');
});

test('maxPodSize caps pod sizes and inPod keeps pairings inside each draft pod', () => {
  assert.deepEqual(podsOf(names(10), 8).map((p) => p.length), [5, 5]);
  assert.deepEqual(podsOf(names(11), 8).map((p) => p.length), [6, 5]);
  assert.deepEqual(podsOf(names(15), 8).map((p) => p.length), [8, 7]);
  assert.deepEqual(podsOf(names(10), 10).map((p) => p.length), [10]);

  // 14 players with maxPodSize 8 -> two pods of 7 (ids 1..7 and 8..14)
  const podOf = (id) => (id <= 7 ? 1 : 2);
  const random = seeded(17);
  let t = startRound(make(14, { acrossTable: true, maxPodSize: 8, inPod: true }), random);
  assert.equal(t.matches.filter((m) => m.seat_b == null).length, 2, 'each odd pod gets its own bye in inPod mode');
  for (const m of t.matches) {
    if (m.seat_b != null) assert.equal(podOf(m.seat_a), podOf(m.seat_b));
  }
  t = playRound(t, random);
  t = startRound(t, random);
  for (const m of t.matches.filter((x) => x.round === 2 && x.seat_b != null)) {
    assert.equal(podOf(m.seat_a), podOf(m.seat_b));
  }
});

test('whole tournaments: everyone plays once a round, no rematches, one bye each at most', () => {
  for (const n of [2, 3, 5, 6, 8, 9, 13, 16, 33, 64]) {
    const random = seeded(n);
    let t = make(n);
    const rounds = suggestedRounds(n);
    for (let r = 1; r <= rounds; r++) {
      t = playRound(startRound(t, random), random);
      const inRound = t.matches.filter((m) => m.round === r).flatMap((m) => [m.seat_a, m.seat_b]).filter((x) => x != null);
      assert.equal(new Set(inRound).size, n, `${n} players, round ${r}`);
      assert.equal(inRound.length, n);
    }
    assert.equal(rematches(t), 0, `${n} players`);
    const byes = t.matches.filter((m) => m.seat_b == null).map((m) => m.seat_a);
    assert.equal(new Set(byes).size, byes.length);
    assert.deepEqual(cleanTournament(JSON.parse(JSON.stringify(t))), t, 'saving changes nothing');
    assert.ok(progress(t).canFinish && !progress(t).canPair);
  }
});

test('players on the same points meet, and the bye goes to the bottom', () => {
  const random = seeded(3);
  let t = startRound(make(9, { acrossTable: true }), random);
  for (const m of t.matches) t = setResult(t, 1, m.seat_a, [2, 0, 0]);
  const points = new Map(table(t).map((r) => [r.id, r.points]));
  const pairs = nextPairs(t, random);
  assert.equal(points.get(pairs.find(([, b]) => b == null)[0]), 0);
  // Five on 3 points, three left on 0: exactly one pair crosses
  assert.equal(pairs.filter(([a, b]) => b != null && points.get(a) !== points.get(b)).length, 1);
});

test('when rematches cannot be avoided, there are as few as possible', () => {
  const random = seeded(1);
  let t = make(4, { rounds: 4 });
  for (let r = 0; r < 3; r++) t = playRound(startRound(t, random), random);
  assert.equal(rematches(t), 0);
  assert.equal(rematches(startRound(t, random)), 2);
});

test('dropped players sit out but their results still count', () => {
  const random = seeded(5);
  let t = playRound(startRound(make(6), random), random);
  t = { ...t, players: t.players.map((p) => (p.id === 1 ? { ...p, dropped: true } : p)) };
  const next = startRound(t, random);
  assert.ok(!next.matches.some((m) => m.round === 2 && (m.seat_a === 1 || m.seat_b === 1)));
  assert.equal(table(next).find((r) => r.id === 1).played, 1);
  assert.equal(next.rounds, 3);
});

test('a round waits for results, and can be taken back until one is in', () => {
  const t = startRound(make(4));
  assert.throws(() => startRound(t), /no result yet/);
  assert.equal(undoRound(t).phase, 'setup');
  const reported = setResult(t, 1, t.matches[0].seat_a, [2, 1, 0]);
  assert.throws(() => undoRound(reported), /already has results/);
  assert.equal(setResult(reported, 1, t.matches[0].seat_a, null).matches[0].reported, false);
});

test('the clock runs, pauses and adjusts', () => {
  let t = startTimer(make(4), 1000);
  assert.equal(timeLeft(t, 61000), 49 * 60000);
  t = pauseTimer(t, 61000);
  assert.equal(timeLeft(t, 9e9), 49 * 60000);
  assert.equal(timeLeft(adjustTimer(t, -60 * 60000), 0), 0);
  assert.equal(timeLeft(startTimer(t, 5000), 5000 + 50 * 60000), -60000);
});

test('cleaning drops what makes no sense', () => {
  const t = cleanTournament({
    name: ' a \n b ', phase: 'playing', rounds: 99, topCut: 3, timerMinutes: 'x', extra: 1,
    players: [{ id: 1, name: 'Ann' }, { id: 1, name: 'Copy' }, { id: 2, name: ' ' }, { id: 3, name: 'Bo' }, null],
    matches: [{ round: 1, seat_a: 1, seat_b: 3, wins_a: 50, reported: true }, { round: 1, seat_a: 3, seat_b: null }, { round: 1, seat_a: 1, seat_b: 9 }, null],
  });
  assert.deepEqual([t.name, t.rounds, t.topCut, t.timerMinutes, t.extra], ['a b', 20, 0, 50, undefined]);
  assert.deepEqual(t.players.map((p) => p.name), ['Ann', 'Bo']);
  assert.deepEqual(t.matches.map((m) => [m.seat_a, m.seat_b, m.wins_a]), [[1, 3, 9]]);
  assert.equal(cleanTournament(null).players.length, 0);
});
