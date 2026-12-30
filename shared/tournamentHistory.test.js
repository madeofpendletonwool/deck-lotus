import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newTournament, progress } from './tournament.js';
import { applyOp } from './tournamentOps.js';
import { cleanHistory, historyOf, recordOf } from './tournamentHistory.js';
import { describeChange } from './tournamentLog.js';

const OWNER = { role: 'owner' };
const names = (n) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
const run = (t, ...ops) => ops.reduce((acc, op) => applyOp(acc, op, OWNER), t);
const make = (n, rest = {}) => newTournament({ name: 'Night', players: names(n), ...rest });
/** Every open match goes to the player with the lower number. */
const play = (t) => run(t, ...t.matches.filter((m) => !m.reported && !t.players.some((p) => p.dropped && [m.seat_a, m.seat_b].includes(p.id))).map((m) => (
  { type: 'result', round: m.round, a: m.seat_a, b: m.seat_b, score: m.seat_a < m.seat_b ? [2, 1, 0] : [1, 2, 0] })));
const results = (t, id) => historyOf(t, id).matches.map((m) => m.result);

test('scores are from the player’s side, and the record counts only what was played', () => {
  let t = play(run(make(5, { acrossTable: true }), { type: 'round', round: 1, seed: 1 })); // 5 has the bye
  assert.deepEqual(historyOf(t, 1).matches, [{ round: 1, stage: 'Round 1', opponent: 'P3', score: [2, 1, 0], result: 'win' }]);
  assert.deepEqual(historyOf(t, 3).matches, [{ round: 1, stage: 'Round 1', opponent: 'P1', score: [1, 2, 0], result: 'loss' }]);
  assert.deepEqual(historyOf(t, 5).matches, [{ round: 1, stage: 'Round 1', opponent: null, score: null, result: 'bye' }]);
  t = run(t, { type: 'result', round: 1, a: 1, b: 3, score: [1, 1, 1] });
  assert.deepEqual(results(t, 3), ['draw']);
  assert.deepEqual(recordOf([...historyOf(t, 1).matches, ...historyOf(t, 5).matches]), { win: 0, loss: 0, draw: 1, bye: 1, walkover: 0, left: 0, disputed: 0 });
  assert.equal(historyOf(t, 99), null);
  assert.equal(historyOf(t, 1).place, null, 'no place while it goes on');
});

test('a playoff: byes, walkovers, disputes and places', () => {
  let t = run(make(6, { format: 'single' }), { type: 'round', round: 1 }); // 3v6 and 4v5, byes for 1 and 2
  assert.deepEqual(historyOf(t, 1).matches.map((m) => [m.stage, m.result]), [['Quarterfinal', 'bye']]);
  t = run(t, { type: 'drop', player: 3, dropped: true }, { type: 'result', round: 1, a: 4, b: 5, score: [2, 0, 0] });
  assert.deepEqual([results(t, 3), results(t, 6)], [['left'], ['walkover', null]]);
  t = applyOp(t, { type: 'report', round: 2, opponent: 4, score: [2, 0, 0] }, { role: 'player', player: 1 });
  t = applyOp(t, { type: 'report', round: 2, opponent: 1, score: [2, 0, 0] }, { role: 'player', player: 4 });
  assert.deepEqual(historyOf(t, 4).matches.at(-1), { round: 2, stage: 'Semifinal', opponent: 'P1', score: null, result: 'disputed' });
  t = play(run(t, { type: 'result', round: 2, a: 1, b: 4, score: [2, 0, 0] }));
  t = play(t);
  t = run(t, { type: 'finish', round: progress(t).current });
  assert.deepEqual([1, 2, 3, 4].map((id) => historyOf(t, id).place), [{ from: 1, to: 1 }, { from: 2, to: 2 }, { from: 5, to: 6 }, { from: 3, to: 4 }]);
  assert.deepEqual(historyOf(t, 2).matches.map((m) => m.stage), ['Quarterfinal', 'Semifinal', 'Final']);
});

test('history from a file is cleaned, and comes through whole when it is ours', () => {
  const mine = historyOf(play(run(make(4), { type: 'round', round: 1 })), 1, '2026-12-01 10:00:00');
  assert.deepEqual(cleanHistory(JSON.parse(JSON.stringify(mine))), mine);
  for (const bad of [null, 7, {}, { player: 'x' }, { player: 'x', matches: [] }, { player: 'x', matches: 'y' }]) assert.equal(cleanHistory(bad), null);
  const odd = cleanHistory({ player: 'x', name: 'y'.repeat(500), matches: [null, { round: 'z', opponent: { a: 1 }, score: [1, '<b>', 99], result: 'cheated' }] });
  assert.deepEqual([odd.name.length, odd.matches], [80, [{ round: 0, stage: '', opponent: '[object Object]', score: [1, 0, 0], result: null }]]);
});

test('the activity list says what changed', () => {
  let t = make(4);
  const said = (op, actor = OWNER) => {
    const next = applyOp(t, op, actor);
    const text = describeChange(t, next, op, actor);
    t = next;
    return text;
  };
  const result = (score, rest = {}) => ({ type: 'result', round: 1, a: 1, b: 3, score, ...rest });
  const from = (player) => ({ role: 'player', player });
  assert.equal(said({ type: 'settings', name: 'Friday', timerMinutes: 40 }), 'Changed the settings: name Friday, 40 minutes a round');
  assert.equal(said({ type: 'round', round: 1 }), 'Started round 1');
  assert.equal(said({ type: 'clock', action: 'start' }), null);
  assert.equal(said({ type: 'report', round: 1, opponent: 1, score: [2, 0, 0] }, from(3)), 'Round 1, P1 against P3: 0-2');
  assert.equal(said({ type: 'report', round: 1, opponent: 3, score: [2, 1, 0] }, from(1)), "Round 1, P1 against P3: 2-1, which doesn't match 0-2");
  assert.equal(said(result([2, 1, 0])), 'Round 1, P1 against P3: settled as 2-1');
  assert.equal(said({ ...result([1, 1, 1]), a: 3, b: 1 }), 'Round 1, P1 against P3: draw 1-1 instead of 2-1');
  assert.equal(said(result(null)), 'Round 1, P1 against P3: cleared the result draw 1-1');
  assert.equal(said(result([2, 0, 0])), 'Round 1, P1 against P3: 2-0');
  assert.equal(said(result([0, 2, 0], { was: null, saw: null })), "Round 1, P1 against P3: 0-2, which doesn't match 2-0");
  said(result([2, 0, 0]));
  assert.equal(said({ type: 'add', players: [{ id: 9, name: 'Zed' }] }), 'Added Zed late, from round 2. Missed rounds count as losses');
  assert.equal(said({ type: 'drop', player: 9, dropped: true }), 'Dropped Zed');
  assert.equal(said({ type: 'rename', player: 9, name: 'Zoe' }), 'Renamed Zed to Zoe');
  assert.equal(said({ type: 'remove', player: 9 }), 'Removed Zoe');
  said({ type: 'result', round: 1, a: 2, b: 4, score: [2, 0, 0] });
  assert.equal(said({ type: 'playoff', round: 1, size: 4 }), 'Started the top 4 playoff');
  const semis = t.matches.filter((m) => m.round === 2);
  for (const m of semis) said({ type: 'result', round: 2, a: m.seat_a, b: m.seat_b, score: [2, 0, 0] });
  said({ type: 'result', round: 3, a: semis[0].seat_a, b: semis[1].seat_a, score: [2, 0, 0] });
  assert.match(said({ type: 'result', round: 2, a: semis[0].seat_a, b: semis[0].seat_b, score: [0, 2, 0], redo: true }), /^Semifinal, .*: 0-2 instead of 2-0\. That cleared a later result$/);
});
