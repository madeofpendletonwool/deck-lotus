/** Single elimination and late arrivals, through the operations that make them happen. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bracketOf, seedOrder } from './bracket.js';
import { cleanTournament, fullyTied, newTournament, placesOf, podsOf, progress, qualifiers, roundName, scoreOf, table, winnerOf } from './tournament.js';
import { applyOp, seededRandom } from './tournamentOps.js';

const OWNER = { role: 'owner' };
const as = (player) => ({ role: 'player', player });
const names = (n) => Array.from({ length: n }, (_, i) => `P${i + 1}`);
const run = (t, ...ops) => ops.reduce((acc, op) => applyOp(acc, op, OWNER), t);
const single = (n, extra = {}) => run(newTournament({ players: names(n), format: 'single', ...extra }), { type: 'round', round: 1 });
const at = (t, a, b) => t.matches.filter((m) => m.seat_b != null && [m.seat_a, m.seat_b].includes(a) && [m.seat_a, m.seat_b].includes(b)).at(-1);
/** a beats b, 2-0 unless told otherwise. */
const win = (t, a, b, rest = {}) => ({ type: 'result', round: at(t, a, b).round, a, b, score: [2, 0, 0], ...rest });
const beat = (t, ...pairs) => pairs.reduce((acc, [a, b]) => run(acc, win(acc, a, b)), t);
const pairsIn = (t, round) => t.matches.filter((m) => m.round === round).map((m) => [m.seat_a, m.seat_b]);
/** The lower id wins every open match, until the Swiss rounds are over. */
function swiss(n, extra = {}) {
  let t = newTournament({ players: names(n), ...extra });
  for (let r = 1; r <= progress(t).total; r++) {
    t = run(t, { type: 'round', round: r, seed: r });
    t = beat(t, ...pairsIn(t, r).filter(([, b]) => b).map(([a, b]) => [Math.min(a, b), Math.max(a, b)]));
  }
  return t;
}
const playoff = (t, size, rest = {}) => run(t, { type: 'playoff', round: progress(t).current, size, ...rest });

test('seeds: 1 meets 8, and 1 and 2 only in the final', () => {
  assert.deepEqual(seedOrder(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  assert.deepEqual(seedOrder(2), [1, 2]);
  for (const size of [4, 16, 64, 256]) {
    const order = seedOrder(size);
    assert.equal(new Set(order).size, size);
    for (let i = 0; i < size; i += 2) assert.equal(order[i] + order[i + 1], size + 1);
  }
});

test('any number of players: byes for the top seeds, one champion, every place given once', () => {
  for (const n of [2, 3, 5, 6, 7, 8, 9, 11, 16, 17, 33, 100, 256]) {
    const random = seededRandom(n);
    let t = single(n);
    const size = 2 ** Math.ceil(Math.log2(n));
    assert.deepEqual(t.matches.filter((m) => m.seat_b == null).map((m) => m.seat_a).sort((a, b) => a - b), Array.from({ length: size - n }, (_, i) => i + 1), `${n}: byes`);
    let played = 0;
    for (;;) {
      const open = t.matches.filter((m) => m.seat_b != null && !m.reported);
      if (!open.length) break;
      const tables = open.map((m) => m.table);
      assert.equal(new Set(tables).size, tables.length, `${n}: two matches at one table`);
      const m = open[Math.floor(random() * open.length)];
      t = run(t, win(t, ...(random() < 0.5 ? [m.seat_a, m.seat_b] : [m.seat_b, m.seat_a])));
      played++;
    }
    assert.equal(played, n - 1, `${n}: matches`);
    assert.ok(progress(t).canFinish);
    const places = placesOf(t);
    assert.equal(places.length, n);
    assert.equal(places[0].id, winnerOf(t));
    // Shared places add up: each range is as wide as the number of players in it
    let next = 1;
    for (const p of places) if (p.from === next) next = p.to + 1;
    assert.equal(next, n + 1, `${n}: places`);
    for (const p of places) assert.equal(places.filter((x) => x.from === p.from).length, p.to - p.from + 1);
    assert.deepEqual(cleanTournament(JSON.parse(JSON.stringify(t))), t, `${n}: saving changes nothing`);
  }
});

test('a match appears as soon as both players are known, at a table they were at', () => {
  let t = single(8);
  assert.deepEqual(pairsIn(t, 1), [[1, 8], [4, 5], [2, 7], [3, 6]]);
  assert.deepEqual([1, 2, 3].map((r) => roundName(t, r)), ['Quarterfinals', 'Semifinals', 'Final']);
  t = beat(t, [2, 7], [6, 3]);
  assert.deepEqual(pairsIn(t, 2), [[2, 6]]);
  assert.equal(at(t, 2, 6).table, 3);
  assert.deepEqual([progress(t).current, progress(t).open], [1, 2], 'the quarterfinals are still on');
  t = beat(t, [2, 6], [1, 8], [4, 5]);
  assert.deepEqual([progress(t).current, progress(t).open, progress(t).total], [2, 1, 3]);
  t = beat(t, [4, 1]);
  assert.deepEqual(pairsIn(t, 3), [[4, 2]]);
  assert.equal(winnerOf(t), null);
  t = run(beat(t, [2, 4]), { type: 'finish', round: 3 });
  assert.deepEqual(placesOf(t).map((p) => [p.id, p.from, p.to]), [[2, 1, 1], [4, 2, 2], [1, 3, 4], [6, 3, 4], [3, 5, 8], [5, 5, 8], [7, 5, 8], [8, 5, 8]]);
});

test('no draws, from anybody', () => {
  const t = single(4);
  for (const score of [[1, 1, 1], [0, 0, 1], [0, 0, 0]]) {
    assert.throws(() => run(t, win(t, 1, 4, { score })), /needs a winner/);
    assert.throws(() => applyOp(t, { type: 'report', round: 1, opponent: 4, score }, as(1)), /needs a winner|doesn't make sense/);
  }
  // One that gets in some other way doesn't count
  const bad = cleanTournament({ ...t, matches: t.matches.map((m) => ({ ...m, reported: true, wins_a: 1, wins_b: 1 })) });
  assert.equal(progress(bad).open, 2);
});

test('correcting a result puts the right player through, and never throws away a later one quietly', () => {
  let t = beat(single(8), [1, 8], [4, 5], [2, 7], [3, 6]);
  assert.deepEqual(pairsIn(t, 2), [[1, 4], [2, 3]]);
  t = beat(t, [8, 1]);
  assert.deepEqual(pairsIn(t, 2), [[8, 4], [2, 3]]);
  t = beat(t, [8, 4]);
  for (const op of [win(t, 1, 8), win(t, 8, 1, { score: null })]) {
    assert.throws(() => run(t, op), (e) => e.redo === true && /semifinal P8 against P4 already has a result/.test(e.message));
  }
  // A new score with the same winner is fine
  assert.equal(winnerOf(run(t, win(t, 8, 1, { score: [2, 1, 0] }))), null);
  const redone = run(t, win(t, 1, 8, { redo: true }));
  assert.deepEqual([pairsIn(redone, 2), at(redone, 1, 4).reported], [[[1, 4], [2, 3]], false]);
  // Up to the final and back
  t = beat(t, [3, 2], [3, 8]);
  assert.equal(winnerOf(t), 3);
  const again = run(t, win(t, 5, 4, { redo: true }));
  assert.deepEqual([winnerOf(again), pairsIn(again, 2), pairsIn(again, 3)], [null, [[8, 5], [2, 3]], []]);
});

test('dropping out in the bracket sends the opponent through, and coming back undoes that', () => {
  let t = run(single(8), { type: 'drop', player: 8, dropped: true });
  assert.equal(at(t, 1, 8).reported, false);
  assert.ok(bracketOf(t)[0][0].walkover);
  t = beat(t, [4, 5]);
  assert.deepEqual(pairsIn(t, 2), [[1, 4]]);
  assert.deepEqual(pairsIn(run(t, { type: 'drop', player: 8, dropped: false }), 2), []);
  assert.throws(() => run(beat(t, [1, 4]), { type: 'drop', player: 8, dropped: false }), /already has a result/);
  assert.equal(progress(run(t, { type: 'drop', player: 8, dropped: false })).open, 3);
  // The winner of a match who leaves afterwards still won it
  t = run(beat(t, [2, 7], [3, 6]), { type: 'drop', player: 2, dropped: true });
  assert.deepEqual([pairsIn(t, 2), pairsIn(beat(t, [1, 4]), 3)], [[[1, 4], [2, 3]], [[1, 3]]]);
  // Both of a pair gone: the next opponent is through. Both finalists gone: the organizer decides
  t = run(single(4), { type: 'drop', player: 1, dropped: true }, { type: 'drop', player: 4, dropped: true });
  t = beat(t, [3, 2]);
  assert.equal(winnerOf(t), 3);
  assert.deepEqual(placesOf(t).map((p) => [p.id, p.from]), [[3, 1], [1, 2], [2, 3], [4, 3]]);
  t = run(t, { type: 'drop', player: 3, dropped: true });
  assert.deepEqual([winnerOf(t), progress(t).canFinish], [null, false]);
  assert.equal(winnerOf(run(t, win(t, 3, 1))), 3);
});

test('players report in the bracket, and a dispute holds up only that branch', () => {
  const report = (round, opponent, score) => ({ type: 'report', round, opponent, score });
  let t = single(8);
  t = applyOp(t, report(1, 8, [2, 1, 0]), as(1));
  t = applyOp(t, report(1, 4, [2, 0, 0]), as(5));
  assert.deepEqual(pairsIn(t, 2), [[1, 5]]);
  // Player 8 disagrees after the semifinal was made: it goes until that's settled
  const disputed = applyOp(t, report(1, 1, [2, 1, 0]), as(8));
  assert.deepEqual([pairsIn(disputed, 2), progress(disputed).disputed], [[], 1]);
  assert.deepEqual(pairsIn(beat(disputed, [2, 7], [3, 6]), 2), [[2, 3]]);
  assert.deepEqual(pairsIn(run(disputed, win(disputed, 1, 8, { score: [2, 1, 0] })), 2), [[1, 5]]);
  // Reporting for the next round goes on before the others are done with this one
  t = applyOp(t, report(2, 5, [2, 0, 0]), as(1));
  assert.throws(() => applyOp(t, report(1, 1, [2, 1, 0]), as(8)), /next match already has a result/);
  assert.throws(() => applyOp(t, { ...report(1, 1, [2, 1, 0]), redo: true }, as(8)), /next match already has a result/);
  assert.equal(at(applyOp(t, report(1, 1, [1, 2, 0]), as(8)), 1, 8).by, 'both');
  assert.throws(() => applyOp(t, report(3, 2, [2, 0, 0]), as(1)), /not in the pairings/);
  // The room says 7 left; 7's phone can't take that back
  t = run(t, { type: 'drop', player: 7, dropped: true });
  assert.throws(() => applyOp(t, report(1, 2, [2, 0, 0]), as(7)), /dropped out/);
});

test('a playoff after Swiss: seeds from the standings, which stay as they were', () => {
  const before = swiss(16, { topCut: 8 });
  assert.equal(before.playoff, null, 'a top cut alone is a line in the standings');
  const rows = table(before);
  let t = playoff(before, 8);
  assert.deepEqual(t.playoff, { from: 5, seeds: rows.slice(0, 8).map((r) => r.id) });
  const s = t.playoff.seeds;
  assert.deepEqual(pairsIn(t, 5), [[s[0], s[7]], [s[3], s[4]], [s[1], s[6]], [s[2], s[5]]]);
  for (const r of [5, 6, 7]) t = beat(t, ...pairsIn(t, r).map(([a, b]) => [b, a]));
  assert.deepEqual(table(t), rows);
  t = run(t, { type: 'finish', round: 7 });
  assert.notEqual(winnerOf(t), rows[0].id);
  assert.deepEqual(placesOf(t).slice(8).map((p) => [p.id, p.from]), rows.slice(8).map((r, i) => [r.id, i + 9]));
  // A Swiss result corrected during the playoff changes the standings, not who is in it
  const reopened = run(t, { type: 'reopen' });
  const m = reopened.matches[0];
  const fixed = run(reopened, { type: 'result', round: 1, a: m.seat_a, b: m.seat_b, score: [0, 2, 0] });
  assert.deepEqual([fixed.playoff, winnerOf(fixed)], [t.playoff, winnerOf(t)]);
  assert.notDeepEqual(table(fixed), rows);
});

test('tournaments with a top cut stored before playoffs keep their winner and their line', () => {
  const finished = run(swiss(8, { topCut: 4 }), { type: 'finish', round: 3 });
  const stored = JSON.parse(JSON.stringify(finished));
  for (const field of ['format', 'untimed', 'playoff']) delete stored[field];
  for (const p of stored.players) delete p.late;
  const t = cleanTournament(stored);
  assert.deepEqual(t, finished);
  assert.deepEqual([t.topCut, t.playoff, winnerOf(t), progress(t).total], [4, null, table(finished)[0].id, 3]);
});

test('starting a playoff: when it may, and once', () => {
  const done = swiss(8, { topCut: 4 });
  const op = { type: 'playoff', round: 3, size: 4 };
  const t = run(done, op);
  assert.throws(() => run(t, op), /already started/);
  assert.deepEqual(run(t, { ...op, seeds: t.playoff.seeds }), t, 'the same bracket from another device is no conflict');
  for (const [bad, why] of [[{ ...op, round: 2 }, /Round 3 has started/], [{ ...op, size: 5 }, /2, 4, 8 or 16/]]) assert.throws(() => run(done, bad), why);
  const open = run(done, win(done, 1, pairsIn(done, 3).find((p) => p.includes(1)).find((x) => x !== 1), { score: null }));
  assert.throws(() => run(open, op), /still need a result/);
  assert.throws(() => run(run(done, { type: 'finish', round: 3 }), op), /finished/);
  for (const late of [{ type: 'round', round: 4, extra: true }, { type: 'undo', round: 3 }, { type: 'finish', round: 3 }]) assert.throws(() => run(t, late), /playoff has started|moved on/);
  // Read out while offline: those seeds stand, even with a dropped or disputed player since
  const told = [5, 6, 7, 8];
  assert.deepEqual(run(open, { ...op, seeds: told }).playoff.seeds, told);
  assert.throws(() => run(open, { ...op, seeds: [1, 1] }), /still need a result/);
  // Taking it back
  assert.deepEqual(run(t, { type: 'undo', round: 4 }), { ...done, topCut: 4 });
  const [a, b] = t.playoff.seeds;
  assert.throws(() => run(beat(t, [a, t.playoff.seeds[3]]), { type: 'undo', round: 4 }), /already has results/);
  assert.ok(b);
  assert.equal(run(single(4), { type: 'undo', round: 1 }).phase, 'setup');
});

test('the cut: dropped players make way, a small field has byes, and full ties are visible', () => {
  let t = swiss(8);
  const [first, second] = table(t);
  t = run(t, { type: 'drop', player: second.id, dropped: true });
  assert.deepEqual(playoff(t, 2).playoff.seeds, [first.id, table(t)[2].id]);
  const six = playoff(swiss(6), 8);
  assert.equal(six.playoff.seeds.length, 6);
  assert.deepEqual(pairsIn(six, 4).filter(([, b]) => b == null).map(([a]) => a), six.playoff.seeds.slice(0, 2));
  const duo = run(swiss(2), { type: 'drop', player: 1, dropped: true });
  assert.throws(() => playoff(duo, 2), /At least two players/);
  // Four players, one round: both winners look the same
  const even = beat(run(newTournament({ players: names(4), rounds: 1 }), { type: 'round', round: 1 }), [1, 3], [2, 4]);
  assert.ok(fullyTied(...qualifiers(even, 2)));
  assert.ok(!fullyTied(...table(even).slice(1, 3)));
});

test('the clock starts fresh with each round of the bracket, and a dispute later leaves it alone', () => {
  const now = 1e12;
  const act = (t, op) => applyOp(t, op, OWNER, now);
  let t = act(single(4), { type: 'clock', action: 'start', round: 1 });
  assert.ok(t.timer.endsAt);
  t = act(t, win(t, 1, 4));
  assert.ok(t.timer.endsAt, 'one match is still on');
  t = act(t, win(t, 2, 3, { round: 1 }));
  assert.equal(t.timer.endsAt, null);
  t = act(t, { type: 'clock', action: 'start', round: 2 });
  const { timer } = t;
  t = act({ ...t, matches: t.matches.map((m) => ({ ...m, by: m.by && 'a' })) }, { type: 'settings', name: 'x' });
  t = applyOp(t, { type: 'report', round: 1, opponent: 1, score: [2, 0, 0] }, as(4), now);
  assert.equal(progress(t).current, 1);
  assert.deepEqual(act(t, win(t, 1, 4)).timer, timer);
});

// ---- Late arrivals ----

const add = (name, rest = {}) => ({ type: 'add', players: [{ id: 900, name }], ...rest });
const byId = (t, id) => table(t).find((r) => r.id === id);

test('a late player: losses or not, and nobody else’s tiebreaks move', () => {
  let t = run(newTournament({ players: names(7), rounds: 4 }), { type: 'round', round: 1, seed: 1 });
  t = beat(t, ...pairsIn(t, 1).filter(([, b]) => b));
  const before = table(t);
  const [strict, kind] = [true, false].map((losses) => run(t, add('Zed', { losses })));
  assert.deepEqual(table(strict).filter((r) => r.id !== 900), before);
  assert.deepEqual([byId(strict, 900).losses, byId(kind, 900).losses, byId(strict, 900).points], [1, 0, 0]);
  const next = [strict, kind].map((x) => {
    const paired = run(x, { type: 'round', round: 2, seed: 5 });
    assert.ok(!paired.matches.some((m) => m.round === 2 && m.seat_b == null), 'eight now, so no bye');
    const [a, b] = pairsIn(paired, 2).find((p) => p.includes(900));
    const rival = a === 900 ? b : a;
    return [beat(paired, [900, rival], ...pairsIn(paired, 2).filter((p) => !p.includes(900))), rival];
  });
  for (const [x, rival] of next) assert.equal(byId(x, rival).oppMatchWinPct, byId(next[0][0], next[0][1]).oppMatchWinPct);
  const [withLoss, without] = next.map(([x]) => byId(x, 900));
  assert.deepEqual([withLoss.losses, withLoss.played, without.losses], [1, 1, 0]);
  assert.deepEqual([withLoss.gameWinPct, without.gameWinPct], [0.5, 1]);
  assert.equal(withLoss.points, 3);
  // Their opponent faced someone who won the only match they played
  assert.equal(byId(next[0][0], next[0][1]).oppGameWinPct, byId(next[1][0], next[1][1]).oppGameWinPct);
});

test('a late player can take the place of a bye in this round, while there is one', () => {
  const t = run(newTournament({ players: names(5) }), { type: 'round', round: 1, seed: 1 });
  const bye = t.matches.find((m) => m.seat_b == null).seat_a;
  const op = add('Zed', { bye: { round: 1, player: bye } });
  let paired = run(t, op);
  assert.deepEqual([at(paired, bye, 900).table, at(paired, bye, 900).reported, progress(paired).open], [3, false, 3]);
  assert.deepEqual(paired.players.at(-1).late, { from: 1, losses: true });
  assert.equal(run(paired, op).players.length, 6, 'the same name from a second device changes nothing');
  assert.deepEqual(run(paired, { ...op, players: [{ id: 901, name: ' zed ' }] }), paired);
  assert.throws(() => run(paired, { ...op, players: [{ id: 901, name: 'Yan' }] }), /doesn't have a bye any more, so Yan wasn't added/);
  assert.throws(() => run(run(t, { type: 'drop', player: bye, dropped: true }), op), /doesn't have a bye/);
  paired = beat(paired, [900, bye], ...pairsIn(t, 1).filter(([, b]) => b));
  assert.deepEqual([byId(paired, 900).points, byId(paired, 900).losses, byId(paired, bye).byes], [3, 0, 0]);
  const two = run(beat(t, ...pairsIn(t, 1).filter(([, b]) => b)), { type: 'round', round: 2, seed: 1 });
  assert.throws(() => run(two, op), /doesn't have a bye/);
});

test('undoing a round a late player missed', () => {
  let t = run(newTournament({ players: names(5), rounds: 4 }), { type: 'round', round: 1, seed: 1 });
  t = beat(t, ...pairsIn(t, 1).filter(([, b]) => b));
  t = run(t, { type: 'round', round: 2, seed: 1 }, add('Zed'));
  assert.deepEqual([t.players.at(-1).late.from, byId(t, 900).losses], [3, 2]);
  t = run(t, { type: 'undo', round: 2 });
  assert.deepEqual([t.players.at(-1).late.from, byId(t, 900).losses], [2, 1]);
  t = run(t, { type: 'round', round: 2, seed: 2 });
  assert.ok(pairsIn(t, 2).flat().includes(900));
  assert.equal(byId(t, 900).losses, 1);
  // All the way back: an ordinary player
  const start = run(run(newTournament({ players: names(4) }), { type: 'round', round: 1 }), add('Zed'), { type: 'undo', round: 1 });
  assert.deepEqual([start.phase, start.players.at(-1).late], ['setup', null]);
});

test('who may still be added or removed, and the seats stay put', () => {
  const t = run(run(newTournament({ players: names(11) }), { type: 'round', round: 1, seed: 1 }), add('Zed'), { type: 'add', players: [{ id: 901, name: 'Yan' }] });
  assert.deepEqual(podsOf(t.players.filter((p) => !p.late)).map((p) => p.length), [11], 'the draft had one table');
  assert.equal(run(t, { type: 'remove', player: 901 }).players.length, 12);
  assert.throws(() => run(t, { type: 'remove', player: 1 }), /already started/);
  const cut = playoff(swiss(4), 2);
  assert.throws(() => run(cut, add('Zed')), /bracket has started, so nobody can be added/);
  assert.throws(() => run(single(5), add('Zed')), /bracket has started/);
  assert.throws(() => run(run(swiss(4), { type: 'finish', round: 2 }), add('Zed')), /finished. Reopen/);
  // Someone who has only waited so far isn't the one to get the next bye
  for (let seed = 1; seed < 30; seed++) {
    let x = run(newTournament({ players: names(4), rounds: 3 }), { type: 'round', round: 1 });
    x = run(beat(x, [1, 3], [2, 4]), add('Zed'), { type: 'round', round: 2, seed });
    assert.notEqual(x.matches.find((m) => m.seat_b == null).seat_a, 900);
  }
  assert.deepEqual(scoreOf(at(cut, ...cut.playoff.seeds)), null);
});
