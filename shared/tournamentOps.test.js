import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTournament, newTournament, progress, scoreOf, setResult, table, timeLeft } from './tournament.js';
import { OPS, applyOp, mayDo } from './tournamentOps.js';

const OWNER = { role: 'owner' };
const as = (player) => ({ role: 'player', player });
const names = (n) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
const run = (t, ops, now) => ops.reduce((acc, op) => applyOp(acc, op, OWNER, now), t);
const started = (n = 4, extra = {}) => applyOp({ ...newTournament({ players: names(n) }), ...extra }, { type: 'round', round: 1, seed: 1 }, OWNER);
/** Player 1 plays player 3 and 2 plays 4 in round one of four. */
const result = (a, b, score, rest = {}) => ({ type: 'result', round: 1, a, b, score, ...rest });
const report = (opponent, score, round = 1) => ({ type: 'report', round, opponent, score });
const match = (t, a) => t.matches.find((m) => m.round === progress(t).current && [m.seat_a, m.seat_b].includes(a));

test('players may only report, and nobody may do what does not exist', () => {
  for (const type of Object.keys(OPS)) assert.equal(mayDo(as(1), type), type === 'report', type);
  for (const [actor, op] of [[as(1), result(1, 3, [2, 0, 0])], [as(1), { type: 'drop', player: 3, dropped: true }], [as(1), { type: 'clock', action: 'start' }],
    [OWNER, report(3, [2, 0, 0])], [{ role: 'judge' }, { type: 'finish', round: 1 }], [{ role: 'helper' }, result(1, 3, [2, 0, 0])], [null, { type: 'finish' }], [OWNER, { type: 'constructor' }], [OWNER, null]]) {
    assert.throws(() => applyOp(started(), op, actor), /can't do that/);
  }
});

test('a judge runs the rounds, a co-organizer does everything the owner does', () => {
  const judge = { role: 'judge' };
  const yes = ['add', 'remove', 'round', 'playoff', 'undo', 'result', 'drop', 'clock', 'sub'];
  for (const type of Object.keys(OPS)) {
    assert.equal(mayDo(judge, type), yes.includes(type), type);
    assert.equal(mayDo({ role: 'co' }, type), mayDo(OWNER, type), type);
  }
  // Only a late player who hasn't played, not one who was there from the start
  const late = applyOp(started(), { type: 'add', players: [{ id: 9, name: 'Zed' }] }, judge);
  assert.equal(applyOp(late, { type: 'remove', player: 9 }, judge).players.length, 4);
  assert.throws(() => applyOp(newTournament({ players: names(4) }), { type: 'remove', player: 1 }, judge), /Only the organizer/);
});

test('setting up: adding, seating, renaming and removing', () => {
  let t = run(newTournament(), [
    { type: 'add', players: [{ id: 50, name: 'Ann' }, { id: 60, name: 'Bob' }, { id: 70, name: ' ann ' }] },
    // Another device added someone under the same id at the same moment
    { type: 'add', players: [{ id: 50, name: 'Cat' }, { name: 'Dan' }] },
    { type: 'order', players: [60, 50] },
    { type: 'rename', player: 60, name: 'Rob' },
  ]);
  assert.deepEqual(t.players.map((p) => [p.id, p.name]), [[60, 'Rob'], [50, 'Ann'], [61, 'Cat'], [62, 'Dan']]);
  assert.throws(() => run(t, [{ type: 'rename', player: 60, name: 'CAT' }]), /Already playing/);
  t = run(t, [{ type: 'remove', player: 61 }, { type: 'settings', rounds: 3, name: 'X' }, { type: 'round', round: 1 }]);
  assert.equal(t.phase, 'playing');
  for (const op of [{ type: 'remove', player: 60 }, { type: 'order', players: [] }, { type: 'settings', rounds: 5 }, { type: 'settings', format: 'single' }]) {
    assert.throws(() => run(t, [op]), /already started/);
  }
  assert.equal(run(t, [{ type: 'settings', name: 'Y', timerMinutes: 40 }]).timerMinutes, 40);
});

test('two results entered from the same picture both count', () => {
  const t = run(started(), [result(1, 3, [2, 0, 0], { was: null, saw: null }), result(4, 2, [2, 1, 0], { was: null, saw: null })]);
  assert.deepEqual(t.matches.map(scoreOf), [[2, 0, 0], [1, 2, 0]]);
  assert.ok(progress(t).canPair);
});

test('a score nobody saw is kept beside the new one until somebody settles it', () => {
  let t = run(started(), [result(1, 3, [2, 0, 0], { was: null, saw: null }), result(2, 4, [2, 0, 0])]);
  // The second person's screen had no result yet
  t = run(t, [result(1, 3, [0, 2, 0], { was: null, saw: null })]);
  assert.deepEqual(scoreOf(match(t, 1)), [0, 2, 0]);
  assert.deepEqual(match(t, 1).other, { score: [2, 0, 0], by: 'staff' });
  assert.equal(progress(t).canPair, false);
  assert.throws(() => run(t, [{ type: 'round', round: 2 }]), /don't agree/);
  assert.throws(() => run(t, [{ type: 'finish', round: 1 }]), /need a result/);
  // Two quick taps by someone offline: the unseen score still shows
  assert.deepEqual(match(run(t, [result(1, 3, [1, 2, 0], { was: [0, 2, 0], saw: null })]), 1).other.score, [2, 0, 0]);
  // Clearing doesn't throw away what they haven't seen
  assert.throws(() => run(t, [result(1, 3, null, { was: [1, 0, 0], saw: null })]), /another score since/);
  t = run(t, [result(1, 3, [2, 0, 0], { was: [0, 2, 0], saw: [2, 0, 0] })]);
  assert.equal(match(t, 1).other, null);
  assert.ok(progress(t).canPair);
  // The same score twice is no conflict
  assert.equal(match(run(t, [result(1, 3, [2, 0, 0], { was: null, saw: null })]), 1).other, null);
});

test('a player reports their own current match, and the opponent agrees or not', () => {
  const t = started();
  const won = applyOp(t, report(3, [2, 1, 0]), as(1));
  assert.deepEqual([scoreOf(match(won, 1)), match(won, 1).by], [[2, 1, 0], 'a']);
  assert.ok(match(applyOp(won, report(1, [1, 2, 0]), as(3)), 1).by === 'both');
  let split = applyOp(won, report(1, [2, 0, 0]), as(3));
  assert.deepEqual([scoreOf(match(split, 1)), match(split, 1).other], [[2, 1, 0], { score: [0, 2, 0], by: 'b' }]);
  assert.ok(!progress(split).canPair);
  // Either can still come round to the other's score
  assert.deepEqual([match(applyOp(split, report(1, [1, 2, 0]), as(3)), 1).by, match(applyOp(split, report(1, [1, 2, 0]), as(3)), 1).other], ['both', null]);
  const back = applyOp(split, report(3, [0, 2, 0]), as(1));
  assert.deepEqual([match(back, 1).by, scoreOf(match(back, 1))], ['both', [0, 2, 0]]);
  // Changing it to a third score keeps the flag
  split = applyOp(split, report(3, [2, 0, 0]), as(1));
  assert.deepEqual([scoreOf(match(split, 1)), match(split, 1).other.score], [[2, 0, 0], [0, 2, 0]]);
  // The organizer has the last word
  const settled = run(split, [result(1, 3, [0, 2, 0])]);
  assert.deepEqual([match(settled, 1).by, match(settled, 1).other], ['staff', null]);
  assert.throws(() => applyOp(settled, report(3, [2, 0, 0]), as(1)), /organizer entered/);
  assert.throws(() => applyOp(back, report(3, [2, 0, 0]), as(1)), /both agreed/);
});

test('a player cannot report another match, another round or a made-up score', () => {
  const t = started();
  assert.throws(() => applyOp(t, report(2, [2, 0, 0]), as(1)), /not in the pairings/);
  assert.throws(() => applyOp(t, report(1, [2, 0, 0]), as(1)), /not in the pairings/);
  assert.throws(() => applyOp(t, report(3, [2, 0, 0], 2), as(1)), /is over/);
  for (const bad of [[9, 0, 0], [2, 2, 0], [2, 0], '2-0', null, [2, '0', 0], [-1, 0, 0]]) assert.throws(() => applyOp(t, report(3, bad), as(1)), /doesn't make sense/);
  const two = run(t, [result(1, 3, [2, 0, 0]), result(2, 4, [2, 0, 0]), { type: 'round', round: 2, seed: 2 }]);
  assert.throws(() => applyOp(two, report(3, [2, 0, 0], 1), as(1)), /Round 1 is over/);
  assert.throws(() => applyOp(newTournament({ players: names(4) }), report(3, [2, 0, 0]), as(1)), /not being played/);
});

test('starting a round twice pairs once, and the same seed pairs the same', () => {
  const done = run(started(8, { acrossTable: false }), []);
  const ready = done.matches.reduce((t, m) => setResult(t, 1, m.seat_a, [2, 0, 0]), done);
  const next = { type: 'round', round: 2, seed: 7 };
  const once = applyOp(ready, next, OWNER);
  assert.deepEqual(applyOp(ready, next, OWNER), once);
  assert.throws(() => applyOp(once, { ...next, seed: 8 }, OWNER), /already started/);
  assert.throws(() => applyOp(ready, { ...next, round: 3 }, OWNER), /Round 2 comes next/);
  assert.throws(() => applyOp(once, { type: 'undo', round: 1 }, OWNER), /not the current round/);
  assert.equal(progress(applyOp(once, { type: 'undo', round: 2 }, OWNER)).current, 1);
});

test('pairings the room already heard stand, whatever came in meanwhile', () => {
  let t = run(started(), [result(1, 3, [2, 0, 0]), result(2, 4, [2, 0, 0])]);
  t = applyOp({ ...t, matches: t.matches.map((m) => ({ ...m, by: 'a' })) }, report(1, [2, 0, 0]), as(3)); // now disputed
  const pairs = [[1, 4], [2, 3]];
  const next = applyOp(t, { type: 'round', round: 2, seed: 1, pairs }, OWNER);
  assert.deepEqual(next.matches.filter((m) => m.round === 2).map((m) => [m.seat_a, m.seat_b]), pairs);
  assert.deepEqual(progress(next).unsettled, [1]);
  // Later rounds wait for it
  const played = run(next, [{ ...result(1, 4, [2, 0, 0]), round: 2 }, { ...result(2, 3, [2, 0, 0]), round: 2 }]);
  assert.throws(() => applyOp(played, { type: 'finish', round: 2 }, OWNER), /need a result/);
  assert.ok(progress(run(played, [result(1, 3, [2, 0, 0])])).canFinish);
  // Someone who came back since gets a bye; nonsense is paired afresh
  const back = applyOp(t, { type: 'round', round: 2, pairs: [[1, 4], [2, null]] }, OWNER);
  assert.deepEqual(back.matches.at(-1).seat_a, 3);
  const fresh = applyOp(run(t, [result(1, 3, [2, 0, 0])]), { type: 'round', round: 2, pairs: [[1, 1]] }, OWNER);
  assert.equal(new Set(fresh.matches.filter((m) => m.round === 2).flatMap((m) => [m.seat_a, m.seat_b])).size, 4);
});

test('the end: planned rounds, an extra one, finishing and reopening', () => {
  const t = run(started(2), [{ type: 'result', round: 1, a: 1, b: 2, score: [2, 0, 0] }]);
  assert.throws(() => applyOp(t, { type: 'round', round: 2 }, OWNER), /All the rounds/);
  assert.equal(applyOp(t, { type: 'round', round: 2, extra: true }, OWNER).rounds, 2);
  const done = applyOp(t, { type: 'finish', round: 1 }, OWNER);
  assert.equal(applyOp(done, { type: 'finish', round: 1 }, OWNER).phase, 'done');
  assert.throws(() => applyOp(done, { type: 'round', round: 2, extra: true }, OWNER), /finished/);
  assert.throws(() => applyOp(done, { type: 'result', round: 1, a: 1, b: 2, score: null }, OWNER), /not being played/);
  assert.equal(applyOp(done, { type: 'reopen' }, OWNER).phase, 'playing');
});

test('the clock keeps the time it was tapped, not when that arrived', () => {
  const now = 1e12;
  const clock = (action, rest) => ({ type: 'clock', action, round: 1, ...rest });
  const t = run(started(), [clock('start', { at: now - 60000 })], now);
  assert.equal(timeLeft(t, now), 49 * 60000);
  assert.deepEqual(run(t, [clock('start', { at: now })], now), t, 'already running');
  assert.equal(timeLeft(run(t, [clock('pause', { at: now - 30000 })], now), now), 49.5 * 60000);
  assert.equal(timeLeft(run(t, [clock('adjust', { ms: 60000 })], now), now), 50 * 60000);
  // From an earlier round, or claiming to be from the future
  assert.deepEqual(run(t, [clock('reset', { round: 0 })], now), t);
  assert.equal(timeLeft(run(started(), [clock('start', { at: now + 1e9 })], now), now), 50 * 60000);
});

test('tournaments stored before reports existed read as the organizer’s own results', () => {
  const t = cleanTournament({ phase: 'playing', players: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }],
    matches: [{ round: 1, table: 1, seat_a: 1, seat_b: 2, wins_a: 2, wins_b: 1, draws: 0, reported: true }] });
  assert.deepEqual([t.matches[0].by, t.matches[0].other], ['staff', null]);
  assert.equal(table(t)[0].player, 'A');
  // A second score that says the same is no dispute
  assert.equal(cleanTournament({ ...t, matches: [{ ...t.matches[0], other: { score: [2, 1, 0], by: 'b' } }] }).matches[0].other, null);
});
