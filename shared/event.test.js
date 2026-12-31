import { test } from 'node:test';
import assert from 'node:assert/strict';
import { busyElsewhere, countedMatches, matchProblem, overallStandings, proposeMatches, scheduleOf, stillPlaying } from './event.js';
import { newTournament } from './tournament.js';
import { applyOp } from './tournamentOps.js';

const OWNER = { role: 'owner' };
const run = (t, ...ops) => ops.reduce((x, op) => applyOp(x, op, OWNER), t);
const start = (options, ...ops) => run(newTournament(options), { type: 'round', round: 1, seed: 1 }, ...ops);
const people = (...names) => names.map((name, i) => ({ id: 100 + i, name }));
/** Player 1 is person 100 and so on, unless `ids` says otherwise. */
const draft = (id, data, { ids = null, counts = true, startsAt = null } = {}) => ({ id, data, counts, startsAt, who: Object.fromEntries(data.players.map((p, i) => [p.id, ids ? ids[i] : 99 + p.id])) });
const win = (round, a, b, score = [2, 0, 0]) => ({ type: 'result', round, a, b, score });
const line = (r) => [r.rank, r.name, r.points, `${r.wins}-${r.losses}-${r.draws}`, r.drafts];

test('points add up over drafts, and fewer matches for the same points is better', () => {
  const everyone = people('Ann', 'Bob', 'Cat', 'Dan', 'Eve');
  const one = start({ players: ['Ann', 'Bob', 'Cat', 'Dan'], rounds: 1 }, win(1, 1, 3), win(1, 2, 4));
  const two = start({ players: ['Eve', 'Ann'], rounds: 1 }, win(1, 1, 2));
  const rows = overallStandings([draft(1, one), draft(2, two, { ids: [104, 100] })], everyone);
  // Ann won one of two; Bob and Eve won their only match, and Eve beat somebody with a win. Dan lost to Bob, who won everything
  assert.deepEqual(rows.map(line), [[1, 'Eve', 3, '1-0-0', 1], [2, 'Bob', 3, '1-0-0', 1], [3, 'Ann', 3, '1-1-0', 2], [4, 'Dan', 0, '0-1-0', 1], [5, 'Cat', 0, '0-1-0', 1]]);
  assert.equal(rows[2].matchWinPct, 0.5);
  assert.equal(rows[0].oppMatchWinPct, 0.5);
  // One that's left out, and one that hasn't started, add nothing
  const setup = newTournament({ players: ['Ann', 'Eve'] });
  assert.deepEqual(overallStandings([draft(1, one), draft(2, two, { ids: [104, 100], counts: false }), draft(3, setup, { ids: [100, 104] })], everyone).map((r) => r.name), ['Ann', 'Bob', 'Cat', 'Dan']);
});

test('people level on everything share a place', () => {
  const t = start({ players: ['Ann', 'Bob', 'Cat', 'Dan'], rounds: 1 }, win(1, 1, 3), win(1, 2, 4));
  assert.deepEqual(overallStandings([draft(1, t)], people('Ann', 'Bob', 'Cat', 'Dan')).map((r) => r.rank), [1, 1, 3, 3]);
});

test('a bye is a win without an opponent; a disputed score waits; a playoff stays out', () => {
  let t = start({ players: ['Ann', 'Bob', 'Cat'], rounds: 1, topCut: 2 });
  const pair = t.matches.find((m) => m.seat_b != null);
  const free = t.matches.find((m) => m.seat_b == null).seat_a;
  t = run(t, win(1, pair.seat_a, pair.seat_b));
  assert.deepEqual(countedMatches(t).matches.length, 2);
  const rows = overallStandings([draft(1, t)], people('Ann', 'Bob', 'Cat'));
  assert.equal(rows.find((r) => r.id === 99 + free).points, 3);
  assert.equal(rows.find((r) => r.id === 99 + free).oppMatchWinPct, 0, 'nobody to judge them by');
  const disputed = run(t, { ...win(1, pair.seat_a, pair.seat_b, [0, 2, 0]), was: null });
  assert.equal(countedMatches(disputed).matches.length, 1);
  const cut = run(t, { type: 'playoff', round: 1, size: 2 });
  const [a, b] = cut.playoff.seeds;
  assert.deepEqual(overallStandings([draft(1, run(cut, win(2, b, a)))], people('Ann', 'Bob', 'Cat')), rows);
});

test('single elimination: byes and someone leaving are wins, whichever way up the bracket', () => {
  let t = start({ players: ['1', '2', '3', '4', '5', '6'], format: 'single' });
  t = run(t, win(1, 4, 5), win(1, 3, 6), win(2, 1, 4), { type: 'drop', player: 3, dropped: true });
  t = run(t, win(3, 1, 2));
  const rows = overallStandings([draft(1, t)], people('1', '2', '3', '4', '5', '6'));
  const of = (n) => rows.find((r) => r.name === n);
  assert.deepEqual([of('1').points, of('2').points, of('4').points, of('5').points], [9, 6, 3, 0]);
  assert.equal(`${of('3').wins}-${of('3').losses}`, '1-1', 'left after winning one');
});

test('team drafts count each player’s own matches, a substitute’s for the substitute', () => {
  const names = ['A1', 'A2', 'A3', 'B1', 'B2', 'B3'];
  let t = start({ format: 'team', players: names, teams: [{ name: '', players: names.slice(0, 3) }, { name: '', players: names.slice(3) }] });
  const first = t.matches.find((m) => m.round === 1 && m.seat_a === 1);
  t = run(t, win(1, 1, first.seat_b), { type: 'sub', player: 1, by: { id: 9, name: 'Zed' } });
  const next = t.matches.find((m) => m.round === 2 && m.seat_a === 9);
  t = run(t, win(2, 9, next.seat_b), { type: 'drop', player: 2, dropped: true });
  const rows = overallStandings([draft(1, t, { ids: [100, 101, 102, 103, 104, 105, 106] })], people(...names, 'Zed'));
  const of = (n) => rows.find((r) => r.name === n);
  assert.deepEqual([of('A1').points, of('Zed').points, of('A2').losses], [3, 3, 3]);
  assert.equal(rows.reduce((sum, r) => sum + r.wins, 0), 5);
});

test('late players carry the rounds they missed, unless those were forgiven', () => {
  const late = (losses) => run(start({ players: ['Ann', 'Bob', 'Cat', 'Dan'], rounds: 3 }, win(1, 1, 3), win(1, 2, 4)), { type: 'add', players: [{ id: 5, name: 'Eve' }], losses });
  const eve = (t) => overallStandings([draft(1, t)], people('Ann', 'Bob', 'Cat', 'Dan', 'Eve')).find((r) => r.name === 'Eve');
  assert.deepEqual([eve(late(true)).losses, eve(late(false)).losses], [1, 0]);
});

test('what is on now and what is next', () => {
  const setup = newTournament({ players: ['A', 'B'] });
  const on = start({ players: ['A', 'B'], rounds: 1 });
  const over = run(on, win(1, 1, 2), { type: 'finish', round: 1 });
  const s = scheduleOf([draft(1, over), draft(2, setup), draft(3, setup, { startsAt: 200 }), draft(4, setup, { startsAt: 100 }), draft(5, setup, { startsAt: 100 }), draft(6, on)]);
  assert.deepEqual([s.now, s.next, s.later, s.done].map((l) => l.map((d) => d.id)), [[6], [4, 5], [3, 2], [1]]);
});

test('who is still busy in another draft', () => {
  const t = start({ players: ['Ann', 'Bob', 'Cat', 'Dan'], rounds: 1 }, { type: 'drop', player: 4, dropped: true });
  assert.deepEqual(stillPlaying(t), [1, 2, 3]);
  assert.deepEqual([...busyElsewhere([draft(7, t)]).keys()], [100, 101, 102]);
  assert.equal(busyElsewhere([draft(7, t)], 7).size, 0);
  assert.deepEqual(stillPlaying(run(t, win(1, 1, 3), win(1, 2, 4))), [], 'all played, only not finished yet');
  const bracket = start({ players: ['1', '2', '3', '4'], format: 'single' }, win(1, 1, 4));
  assert.deepEqual(stillPlaying(bracket).sort(), [1, 2, 3]);
});

test('names: the same is the same person, a likely one is only asked about', () => {
  const list = people('Sam K', 'Ana', 'Bob', 'Bob B');
  const rows = proposeMatches([{ id: 1, name: 'sam' }, { id: 2, name: ' ANA ' }, { id: 3, name: 'Bobby' }, { id: 4, name: 'Bób' }], list);
  assert.deepEqual(rows.map((r) => [r.person, r.maybe]), [[null, 100], [101, null], [null, null], [null, null]]);
  const players = [{ id: 1, name: 'Sam' }, { id: 2, name: 'Samuel' }];
  const say = (...who) => matchProblem(who, players, people('Sam'));
  assert.equal(say({ player: 1, person: 100 }, { player: 2, person: null }), null);
  assert.match(say({ player: 1, person: 100 }, { player: 2, person: 100 }), /can't both be Sam/);
  assert.match(say({ player: 1, person: null }, { player: 2, person: null }), /already a Sam/);
  assert.equal(say({ player: 1, person: null, name: 'Sam B' }, { player: 2, person: 100 }), null);
  assert.match(say({ player: 1, person: 100 }), /who Samuel is/);
  assert.match(say({ player: 1, person: 5 }, { player: 2, person: 100 }), /isn't at the event/);
});
