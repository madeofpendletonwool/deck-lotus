import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  configFor, newGame, reduce, dispatch, undo, newTable, canUndo, seatOf, lossReason, summarize, nextGame, rematch,
  matchScore, seatLayout, clockTimes, randomPlayer, rollDie, flipCoin, lifeLog, durationSeconds, alivePlayers, COALESCE_MS,
  koLine, KO_LINES, commanderNames, lifeHistory, lifeSeries, rollPlanarDie, currentPlane, planarCost, currentScheme, archenemyOf, shuffle, withoutTurns,
} from './lifeCounter.js';

const T0 = Date.UTC(2026, 11, 6, 19, 0, 0);
const seq = (...xs) => { let i = 0; return () => xs[i++ % xs.length]; };

function commanderGame(over = {}) {
  return newGame({
    config: configFor('commander'),
    players: [
      { name: 'Me', me: true, deck: { id: 7, name: 'Atraxa', colors: 'WUBG' } },
      { name: 'Ana', deck: { name: 'Krenko, Mob Boss', colors: 'R' } },
      { name: 'Ben', deck: { name: 'Tymna / Thrasios', colors: 'WUBG' }, partner: true },
      { name: 'Cy', deck: { name: 'Edgar Markov', colors: 'WBR' } },
    ],
    ...over,
  }, { at: T0, id: 'game1' });
}

/** Apply actions one after another, each a second after the last (unless it says when). */
function play(state, ...actions) {
  let t = state.log.length ? state.startedAt + state.log.at(-1).t : state.startedAt;
  for (const a of actions) {
    t = a.at ?? t + 1000;
    state = reduce(state, { ...a, at: t });
  }
  return state;
}

test('presets set life, poison and commander damage', () => {
  assert.deepEqual(configFor('commander'), { format: 'commander', startingLife: 40, poisonToLose: 10, commanderDamageToLose: 21, commanderDamageLosesLife: true, teamSize: 1, bestOf: 1, planechase: false, archenemy: false });
  const twoHg = configFor('2hg');
  assert.equal(twoHg.startingLife, 30);
  assert.equal(twoHg.poisonToLose, 15);
  assert.equal(twoHg.teamSize, 2);
  assert.equal(configFor('constructed', { startingLife: 25, bestOf: 3 }).startingLife, 25);
  assert.equal(configFor('nonsense').format, 'custom');
});

test('a new game starts everyone on the starting life with one me', () => {
  const g = newGame({ config: configFor('commander'), players: [{ me: true }, { me: true }, {}] }, { at: T0, id: 'x' });
  assert.equal(g.players.length, 3);
  assert.deepEqual(g.players.map((p) => p.life), [40, 40, 40]);
  assert.deepEqual(g.players.map((p) => p.me), [true, false, false]);
  assert.equal(g.players[2].name, 'Player 3');
  assert.equal(g.turn, 0);
  assert.equal(g.matchId, null);
});

test('life changes knock a player out at 0 and bring them back above it', () => {
  let g = commanderGame();
  g = play(g, { type: 'life', p: 'p2', d: -40 });
  assert.equal(g.players[1].out.reason, 'life');
  assert.equal(g.players[1].out.auto, true);
  g = play(g, { type: 'life', p: 'p2', d: 1 });
  assert.equal(g.players[1].out, null, 'a mis-tap undone by tapping back revives');
});

test('21 commander damage from one commander knocks out; partners count separately', () => {
  let g = commanderGame();
  g = play(g, { type: 'cmd', p: 'p1', from: 'p3', i: 0, d: 15 }, { type: 'cmd', p: 'p1', from: 'p3', i: 1, d: 15 });
  assert.equal(g.players[0].out, null, '15 + 15 from two partners is not lethal');
  assert.equal(g.players[0].life, 10, 'commander damage comes off life');
  g = play(g, { type: 'cmd', p: 'p1', from: 'p3', i: 1, d: 6 });
  assert.equal(g.players[0].out.reason, 'commander');
  assert.equal(g.players[0].out.by, 'p3');
  assert.deepEqual(lossReason(g.players[0], g.config), { reason: 'commander', by: 'p3' });
});

test('commander damage can be kept off life', () => {
  let g = commanderGame({ config: configFor('commander', { commanderDamageLosesLife: false }) });
  g = play(g, { type: 'cmd', p: 'p1', from: 'p2', i: 0, d: 5 });
  assert.equal(g.players[0].life, 40);
});

test('ten poison knocks out; counters never go below zero', () => {
  let g = commanderGame();
  g = play(g, { type: 'counter', p: 'p4', key: 'poison', d: 9 });
  assert.equal(g.players[3].out, null);
  g = play(g, { type: 'counter', p: 'p4', key: 'poison', d: 1 });
  assert.equal(g.players[3].out.reason, 'poison');
  const before = play(g, { type: 'counter', p: 'p2', key: 'energy', d: 2 });
  const after = play(before, { type: 'counter', p: 'p2', key: 'energy', d: -5 });
  assert.equal(after.players[1].counters.energy, 0);
});

test('the last player standing wins, and the game reopens if a knock-out is taken back', () => {
  let g = commanderGame();
  g = play(g,
    { type: 'life', p: 'p2', d: -40 },
    { type: 'counter', p: 'p3', key: 'poison', d: 10 },
    { type: 'ko', p: 'p4', reason: 'concede' });
  assert.equal(g.result.winner, 'p1');
  assert.equal(g.result.manual, false);
  assert.equal(g.result.how, 'concede');
  assert.ok(g.endedAt);
  g = play(g, { type: 'revive', p: 'p4' });
  assert.equal(g.result, null);
  assert.equal(g.endedAt, null);
});

test('manual end: a winner, or a draw', () => {
  let g = play(commanderGame(), { type: 'end', winner: 'p2', how: 'alt-win' });
  assert.deepEqual(g.result, { winner: 'p2', draw: false, how: 'alt-win', manual: true });
  assert.equal(play(g, { type: 'end', winner: 'p1' }), g, 'a finished game cannot end twice');
  g = play(g, { type: 'reopen' });
  assert.equal(g.result, null);
  g = play(g, { type: 'end', winner: null });
  assert.equal(g.result.draw, true);
});

const CHESS = { clock: { mode: 'chess', budgetMs: 25 * 60000 } };

test('without the chess clock nobody has a turn: only who goes first is kept', () => {
  let g = play(commanderGame(), { type: 'first', p: 'p3' });
  assert.deepEqual([g.firstPlayer, g.active, g.turn], ['p3', null, 0]);
  assert.equal(seatOf(g, 'p1'), 3);
  assert.equal(play(g, { type: 'pass' }), g);
  assert.equal(play(g, { type: 'active', p: 'p1' }), g);
  g = play(g, { type: 'end', winner: 'p1' });
  assert.equal(summarize(g).turns, null);
  assert.equal(summarize(g).seat, 3);
  assert.equal(summarize(g).how, 'Won.');
});

test('a game saved with turns and a turn timer loses them; a chess game keeps them', () => {
  const g = play(commanderGame(CHESS), { type: 'first', p: 'p2' });
  assert.equal(withoutTurns(g), g);
  const old = withoutTurns({ ...g, clock: { ...g.clock, mode: 'turn' } });
  assert.deepEqual([old.active, old.turn, old.clock.mode, old.clock.since, old.firstPlayer], [null, 0, 'off', null, 'p2']);
});

test('a new turn makes the planar die free again', () => {
  let g = newGame({ config: configFor('commander', { planechase: true }), players: [{}, {}], planes: [1, 2] }, { at: T0 });
  g = play(g, { type: 'planar', value: 'blank' }, { type: 'planar', value: 'chaos' });
  assert.equal(g.planechase.rolls, 2);
  assert.equal(play(g, { type: 'planar-reset' }).planechase.rolls, 0);
});

test('turns count rounds from the first player and skip players who are out', () => {
  let g = play(commanderGame(CHESS), { type: 'first', p: 'p3' });
  assert.equal(g.turn, 1);
  assert.equal(seatOf(g, 'p3'), 1);
  assert.equal(seatOf(g, 'p1'), 3);
  g = play(g, { type: 'pass' }); // p4
  g = play(g, { type: 'pass' }); // p1
  assert.equal(g.active, 'p1');
  assert.equal(g.turn, 1);
  g = play(g, { type: 'ko', p: 'p2', reason: 'concede' });
  g = play(g, { type: 'pass' }); // p2 is out: p3, round two
  assert.equal(g.active, 'p3');
  assert.equal(g.turn, 2);
  g = play(g, { type: 'ko', p: 'p3', reason: 'concede' }); // the active player leaves: play moves on
  assert.equal(g.active, 'p4');
  g = play(g, { type: 'pass' }); // p1, still round 2
  assert.equal(g.turn, 2);
  g = play(g, { type: 'pass' }); // p4: wraps past the first seat
  assert.equal(g.turn, 3);
});

test('passing without a first player makes the first player in seat one', () => {
  const g = play(commanderGame(CHESS), { type: 'pass' });
  assert.equal(g.firstPlayer, 'p1');
  assert.equal(g.active, 'p2');
  assert.equal(g.turn, 1);
});

test('storm resets when the turn passes', () => {
  let g = play(commanderGame(CHESS), { type: 'first', p: 'p1' }, { type: 'counter', p: 'p1', key: 'storm', d: 4 });
  g = play(g, { type: 'pass' });
  assert.equal(g.players[0].counters.storm, 0);
});

test('monarch and initiative pass between players and leave with a player who is out', () => {
  let g = play(commanderGame(), { type: 'monarch', p: 'p2' }, { type: 'initiative', p: 'p3' });
  assert.equal(g.monarch, 'p2');
  g = play(g, { type: 'monarch', p: 'p1' });
  assert.equal(g.monarch, 'p1');
  g = play(g, { type: 'life', p: 'p3', d: -40 });
  assert.equal(g.initiative, null);
  assert.equal(play(g, { type: 'monarch', p: 'p3' }).monarch, 'p1', 'a player who is out cannot take it');
  g = play(g, { type: 'daynight', value: 'night' }, { type: 'blessing', p: 'p1', on: true }, { type: 'counter', p: 'p1', key: 'ring', d: 2 });
  assert.equal(g.dayNight, 'night');
  assert.equal(g.players[0].blessing, true);
  assert.equal(g.players[0].counters.ring, 2);
});

test('taps close together merge in the history and undo as one', () => {
  let t = newTable(commanderGame());
  for (let k = 0; k < 5; k++) t = dispatch(t, { type: 'life', p: 'p2', d: -1, at: T0 + 1000 + k * 200 });
  assert.equal(t.game.log.length, 1);
  assert.deepEqual([t.game.log[0].d, t.game.log[0].v], [-5, 35]);
  t = dispatch(t, { type: 'life', p: 'p2', d: -2, at: T0 + 1000 + 4 * 200 + COALESCE_MS + 1 });
  assert.equal(t.game.log.length, 2);
  assert.equal(t.past.length, 2);
  t = undo(t);
  assert.equal(t.game.players[1].life, 35);
  assert.equal(t.game.log.length, 1);
  assert.equal(t.game.log[0].d, -5);
  t = undo(t);
  assert.equal(t.game.players[1].life, 40);
  assert.equal(t.game.log.length, 0);
  assert.equal(canUndo(t), false);
  assert.equal(undo(t), t);
});

test('undo brings back a knocked-out player and reopens the game', () => {
  let t = newTable(commanderGame({ players: [{ name: 'Me', me: true }, { name: 'Ana' }] }));
  t = dispatch(t, { type: 'life', p: 'p2', d: -40, at: T0 + 1000 });
  assert.equal(t.game.result.winner, 'p1');
  t = undo(t);
  assert.equal(t.game.result, null);
  assert.equal(t.game.players[1].out, null);
});

test('undo restores a log entry merged into after commander damage', () => {
  let t = newTable(commanderGame());
  t = dispatch(t, { type: 'cmd', p: 'p1', from: 'p2', i: 0, d: 3, at: T0 + 1000 });
  t = dispatch(t, { type: 'life', p: 'p1', d: -1, at: T0 + 1500 });
  t = dispatch(t, { type: 'cmd', p: 'p1', from: 'p2', i: 0, d: 2, at: T0 + 2000 });
  assert.equal(t.game.log.find((e) => e.k === 'cmd').d, 5);
  t = undo(t);
  assert.equal(t.game.log.find((e) => e.k === 'cmd').d, 3);
  assert.equal(t.game.players[0].life, 36);
});

test('clock: chess time counts down for the active player only, and pauses', () => {
  let g = commanderGame({ clock: { mode: 'chess', budgetMs: 10 * 60000 } });
  g = reduce(g, { type: 'first', p: 'p1', at: T0 + 1000 });
  g = reduce(g, { type: 'pass', at: T0 + 61000 });
  let c = clockTimes(g, T0 + 91000);
  assert.equal(c.p1.used, 60000);
  assert.equal(c.p2.used, 30000);
  assert.equal(c.p1.remaining, 540000);
  g = reduce(g, { type: 'clock', op: 'pause', at: T0 + 91000 });
  c = clockTimes(g, T0 + 500000);
  assert.equal(c.p2.used, 30000);
  g = reduce(g, { type: 'clock', op: 'resume', at: T0 + 500000 });
  assert.equal(clockTimes(g, T0 + 510000).p2.used, 40000);
});

test('summary of a four-player win: seat, opponents in turn order, tags and how', () => {
  let g = play(commanderGame(CHESS), { type: 'first', p: 'p2' });
  g = play(g, { type: 'pass' }, { type: 'pass' }, { type: 'pass' }, { type: 'pass' }); // round 2, Ana
  g = play(g,
    { type: 'cmd', p: 'p3', from: 'p1', i: 0, d: 21 },
    { type: 'counter', p: 'p4', key: 'poison', d: 10 },
    { type: 'life', p: 'p2', d: -40 });
  const s = summarize(g, { format: 'commander' });
  assert.equal(s.result, 'win');
  assert.equal(s.players, 4);
  assert.equal(s.seat, 4);
  assert.deepEqual(s.opponents.map((o) => o.name), ['Ana', 'Ben', 'Cy']);
  assert.deepEqual(s.opponents[0], { name: 'Ana', deck: 'Krenko, Mob Boss', colors: 'R' });
  assert.equal(s.turns, 2);
  assert.deepEqual(s.tags.sort(), ['commander-damage', 'poison']);
  assert.match(s.how, /^Won on turn 2\./);
  assert.match(s.how, /Ben: commander damage \(Me, Atraxa\)/);
  assert.match(s.how, /Cy: poison/);
  assert.equal(s.source, 'counter');
  assert.equal(s.client_ref, 'game1');
  assert.equal(s.match_id, null);
  assert.equal(s.game_number, null);
  assert.equal(s.played_at, new Date(T0).toISOString());
  assert.equal(s.duration_seconds, Math.round((g.endedAt - T0) / 1000));
  assert.equal(s.format, 'commander');
});

test('summary of a loss names how I went out and who won', () => {
  let g = play(commanderGame({ players: [{ name: 'Me', me: true }, { name: 'Ana', deck: { name: 'Krenko', colors: 'R' } }] }),
    { type: 'counter', p: 'p1', key: 'poison', d: 10 });
  const s = summarize(g);
  assert.equal(s.result, 'loss');
  assert.equal(s.seat, null);
  assert.deepEqual(s.tags, ['poison']);
  assert.equal(s.how, 'Lost to poison. Ana (Krenko) won.');
  assert.equal(s.turns, null);
});

test('summary of a concession and of a draw', () => {
  const conceded = play(commanderGame({ players: [{ name: 'Me', me: true }, { name: 'Ana' }] }), { type: 'ko', p: 'p1', reason: 'concede' });
  assert.deepEqual(summarize(conceded).tags, ['concede']);
  assert.match(summarize(conceded).how, /^Conceded\./);
  const draw = play(commanderGame(), { type: 'end', winner: null });
  assert.equal(summarize(draw).result, 'draw');
  const alt = play(commanderGame(), { type: 'end', winner: 'p1', how: 'alt-win' });
  assert.deepEqual(summarize(alt).tags, ['alt-win']);
});

test('no summary before the end or without a me', () => {
  assert.equal(summarize(commanderGame()), null);
  const g = play(newGame({ config: configFor('constructed'), players: [{}, {}] }, { at: T0 }), { type: 'life', p: 'p1', d: -20 });
  assert.ok(g.result);
  assert.equal(summarize(g), null);
});

test('two-headed giant counts both heads of each team', () => {
  const g = play(newGame({ config: configFor('2hg'), players: [{ name: 'Me & Ana', me: true }, { name: 'Ben & Cy' }] }, { at: T0 }),
    { type: 'counter', p: 'p2', key: 'poison', d: 10 });
  assert.equal(g.players[1].out, null, '2HG teams lose at 15 poison');
  const done = play(g, { type: 'counter', p: 'p2', key: 'poison', d: 5 });
  assert.equal(summarize(done).players, 4);
  assert.equal(summarize(done).format, 'twoheadedgiant');
});

test('best of three: two game wins take the match; the loser plays first next game', () => {
  const duel = (over) => newGame({ config: configFor('constructed', { bestOf: 3 }), players: [{ name: 'Me', me: true }, { name: 'Ana' }], ...over }, { at: T0, id: 'g1', rand: seq(0.1) });
  let g = duel();
  assert.ok(g.matchId);
  assert.equal(g.gameNumber, 1);
  g = play(g, { type: 'life', p: 'p2', d: -20 });
  assert.deepEqual(matchScore(g).wins, { p1: 1, p2: 0 });
  assert.equal(matchScore(g).over, false);
  const s1 = summarize(g);
  assert.equal(s1.match_id, g.matchId);
  assert.equal(s1.game_number, 1);

  let g2 = nextGame(g, { at: T0 + 600000, id: 'g2' });
  assert.equal(g2.matchId, g.matchId);
  assert.equal(g2.gameNumber, 2);
  assert.equal(g2.players[1].life, 20);
  assert.equal(g2.firstPlayer, 'p2', 'the loser of game one goes first');
  assert.equal(g2.active, null);
  g2 = play(g2, { type: 'life', p: 'p1', d: -20 });
  assert.deepEqual(matchScore(g2).wins, { p1: 1, p2: 1 });

  let g3 = nextGame(g2, { at: T0 + 1200000, id: 'g3' });
  assert.equal(g3.firstPlayer, 'p1');
  g3 = play(g3, { type: 'counter', p: 'p2', key: 'poison', d: 10 });
  const score = matchScore(g3);
  assert.equal(score.winner, 'p1');
  assert.equal(score.over, true);
  assert.equal(summarize(g3).game_number, 3);
  const fresh = rematch(g3, { at: T0 + 2000000, id: 'r' });
  assert.notEqual(fresh.matchId, g3.matchId, 'a rematch of a match is a new match');
  assert.equal(fresh.gameNumber, 1);
  assert.deepEqual(fresh.match.games, []);
  assert.equal(fresh.players[0].me, true);
});

test('seat layouts put players round the table, facing out', () => {
  const two = seatLayout(2);
  assert.deepEqual(two.cells.map((c) => c.rotate), [0, 180]);
  const four = seatLayout(4);
  assert.deepEqual(four, { rows: 2, cols: 2, cells: [
    { row: 1, col: 0, rowSpan: 1, colSpan: 1, rotate: 90 }, { row: 0, col: 0, rowSpan: 1, colSpan: 1, rotate: 90 },
    { row: 0, col: 1, rowSpan: 1, colSpan: 1, rotate: 270 }, { row: 1, col: 1, rowSpan: 1, colSpan: 1, rotate: 270 },
  ] });
  const five = seatLayout(5);
  assert.equal(five.rows, 3);
  assert.deepEqual(five.cells[2], { row: 0, col: 0, rowSpan: 1, colSpan: 2, rotate: 180 });
  for (let n = 2; n <= 8; n++) {
    for (const landscape of [false, true]) {
      const l = seatLayout(n, { landscape });
      assert.equal(l.cells.length, n);
      // Every grid square is covered exactly once
      const seen = new Set();
      for (const c of l.cells) for (let r = c.row; r < c.row + c.rowSpan; r++) for (let k = c.col; k < c.col + c.colSpan; k++) {
        const key = `${r},${k}`;
        assert.ok(!seen.has(key), `${n} players ${landscape ? 'landscape' : 'portrait'}: ${key} twice`);
        assert.ok(r < l.rows && k < l.cols);
        seen.add(key);
      }
      assert.equal(seen.size, l.rows * l.cols);
    }
  }
  const twoWide = seatLayout(2, { landscape: true });
  assert.deepEqual(twoWide.cells.map((c) => [c.col, c.rotate]), [[0, 90], [1, 270]]);
  assert.deepEqual(seatLayout(4, { rotate: false }).cells.map((c) => c.rotate), [0, 0, 0, 0]);
});

test('table tools', () => {
  const g = play(commanderGame(), { type: 'life', p: 'p1', d: -40 });
  assert.equal(randomPlayer(g, () => 0).id, 'p2', 'players who are out are never picked');
  assert.equal(rollDie(20, () => 0.999), 20);
  assert.equal(rollDie(6, () => 0), 1);
  assert.equal(flipCoin(() => 0.2), 'heads');
  const rolled = play(g, { type: 'roll', sides: 20, value: 17 });
  assert.deepEqual([rolled.log.at(-1).k, rolled.log.at(-1).d, rolled.log.at(-1).v], ['roll', 17, 20]);
});

test('the life log is compact and indexes players', () => {
  let g = play(commanderGame(), { type: 'first', p: 'p1' }, { type: 'cmd', p: 'p2', from: 'p3', i: 1, d: 4 });
  const log = lifeLog(g);
  assert.equal(log.v, 1);
  assert.equal(log.start, 40);
  assert.deepEqual(log.players, ['Me', 'Ana', 'Ben', 'Cy']);
  assert.deepEqual(log.events[0], [1, 0, 'first', null, null]);
  assert.deepEqual(log.events[1], [2, 1, 'cmd', 4, 4, 2, 1]);
  assert.deepEqual(log.events[2], [2, 1, 'life', -4, 36]);
  assert.ok(JSON.stringify(log).length < 200);
  assert.equal(durationSeconds(g, T0 + 65000), 65);
  assert.equal(alivePlayers(g).length, 4);
});

test('reduce never changes the state it was given', () => {
  const g = commanderGame();
  const before = JSON.stringify(g);
  reduce(g, { type: 'life', p: 'p1', d: -5, at: T0 + 1 });
  reduce(g, { type: 'cmd', p: 'p1', from: 'p2', d: 5, at: T0 + 1 });
  assert.equal(JSON.stringify(g), before);
  assert.equal(reduce(g, { type: 'life', p: 'nobody', d: -1, at: T0 }), g);
  assert.equal(reduce(g, { type: 'bogus', at: T0 }), g);
});

test('knock-out lines come from the reason and stay put', () => {
  const g = play(commanderGame(), { type: 'life', p: 'p2', d: -40 }, { type: 'counter', p: 'p3', key: 'poison', d: 10 });
  const ana = g.players[1];
  assert.ok(KO_LINES.life.includes(koLine(ana)));
  assert.equal(koLine(ana), koLine(JSON.parse(JSON.stringify(ana))));
  assert.ok(KO_LINES.poison.includes(koLine(g.players[2])));
  assert.equal(koLine(g.players[0]), '');
});

test('life history lists the totals before each change', () => {
  let g = play(commanderGame(), { type: 'life', p: 'p1', d: -3 }, { type: 'life', p: 'p1', d: -2 });
  g = reduce(g, { type: 'life', p: 'p1', d: 5, at: g.startedAt + 10000 });
  g = reduce(g, { type: 'life', p: 'p1', d: -7, at: g.startedAt + 20000 });
  // The first two taps were a second apart, so they're one change
  assert.deepEqual(lifeHistory(g, 'p1'), [{ from: 40, d: -5 }, { from: 35, d: 5 }, { from: 40, d: -7 }]);
  assert.deepEqual(lifeHistory(g, 'p1', 1), [{ from: 40, d: -7 }]);
  assert.deepEqual(lifeHistory(g, 'p2'), []);
  const { series, end } = lifeSeries(lifeLog(g));
  assert.deepEqual(series[0], [[0, 40], [2, 35], [10, 40], [20, 33]]);
  assert.deepEqual(series[1], [[0, 40]]);
  assert.equal(end, 20);
});

test('a chess clock with increments and a real timeout', () => {
  let g = commanderGame({ clock: { mode: 'chess', budgetMs: 3 * 60000, incrementMs: 2000, timeout: true } });
  g = reduce(g, { type: 'first', p: 'p1', at: T0 });
  g = reduce(g, { type: 'pass', at: T0 + 30000 });
  assert.equal(clockTimes(g, T0 + 30000).p1.remaining, 3 * 60000 - 30000 + 2000);
  // Not out of time yet: nothing happens
  assert.equal(reduce(g, { type: 'timeout', at: T0 + 60000 }), g);
  g = reduce(g, { type: 'timeout', at: T0 + 30000 + 3 * 60000 });
  assert.equal(g.players[1].out.reason, 'time');
  assert.equal(g.active, 'p3');
  assert.equal(clockTimes(g, T0 + 30000 + 3 * 60000).p2.remaining, 0);
  // Without the timeout option the clock just goes negative
  let soft = commanderGame({ clock: { mode: 'chess', budgetMs: 60000 } });
  soft = reduce(soft, { type: 'first', p: 'p1', at: T0 });
  assert.equal(reduce(soft, { type: 'timeout', at: T0 + 120000 }), soft);
});

test('players can swap seats', () => {
  let g = play(commanderGame(), { type: 'swap', p: 'p1', with: 'p3' });
  assert.deepEqual(g.players.map((p) => p.id), ['p3', 'p2', 'p1', 'p4']);
  g = play(g, { type: 'first', p: 'p3' });
  assert.equal(seatOf(g, 'p1'), 3);
});

test('planechase: a shuffled plane deck, planar die costs and planeswalking', () => {
  let g = newGame({ config: configFor('commander', { planechase: true }), players: [{ name: 'A', me: true }, { name: 'B' }], planes: [11, 12, 13] }, { at: T0, rand: seq(0) });
  assert.equal(g.planechase.deck.length, 3);
  assert.deepEqual([...g.planechase.deck].sort(), [11, 12, 13]);
  const first = currentPlane(g);
  g = play(g, { type: 'first', p: 'p1' }, { type: 'planar', value: 'blank' });
  assert.equal(planarCost(g), 1);
  g = play(g, { type: 'planar', value: 'planeswalk' });
  assert.notEqual(currentPlane(g), first);
  assert.equal(g.log.at(-2).v, 1); // that roll cost one mana
  assert.equal(g.log.at(-1).k, 'plane');
  g = play(g, { type: 'planar-reset' });
  assert.equal(planarCost(g), 0);
  g = play(g, { type: 'planeswalk' }, { type: 'planeswalk' });
  assert.equal(currentPlane(g), first);
  assert.ok(['planeswalk', 'chaos', 'blank'].includes(rollPlanarDie()));
  assert.equal(rollPlanarDie(() => 0), 'planeswalk');
  assert.equal(rollPlanarDie(() => 0.2), 'chaos');
  // Without planechase the actions do nothing
  const plain = commanderGame();
  assert.equal(reduce(plain, { type: 'planar', value: 'chaos', at: T0 }), plain);
  // A rematch reshuffles the same deck
  assert.deepEqual([...rematch(g, { at: T0 }).planechase.deck].sort(), [11, 12, 13]);
});

test('archenemy: 40 life, schemes, and the team wins or loses together', () => {
  const setup = {
    config: configFor('constructed', { archenemy: true }),
    players: [{ name: 'Boss', archenemy: true }, { name: 'Me', me: true, deck: { id: 3, name: 'Elves', colors: 'G' } }, { name: 'Ana', archenemy: true }, { name: 'Ben' }],
    schemes: [1, 2, 3],
  };
  let g = newGame(setup, { at: T0 });
  assert.equal(archenemyOf(g).name, 'Boss');
  assert.equal(g.players[0].life, 40);
  assert.equal(g.players[2].life, 20); // only one archenemy
  assert.equal(g.players[2].archenemy, undefined);
  assert.equal(currentScheme(g), null);
  g = play(g, { type: 'scheme', ongoing: true });
  const ongoing = currentScheme(g);
  assert.deepEqual(g.schemes.ongoing, [ongoing]);
  g = play(g, { type: 'abandon', card: ongoing });
  assert.deepEqual(g.schemes.ongoing, []);
  // A hero going out doesn't end it; the archenemy going out does, and the whole team wins
  g = play(g, { type: 'life', p: 'p2', d: -20 });
  assert.equal(g.result, null);
  g = play(g, { type: 'life', p: 'p1', d: -40 });
  assert.deepEqual(g.result.winners, ['p2', 'p3', 'p4']);
  const s = summarize(g);
  assert.equal(s.result, 'win');
  assert.deepEqual(s.opponents.map((o) => o.name), ['Boss']);
  assert.match(s.how, /Archenemy: Boss/);
  assert.deepEqual(lifeLog(g).starts, [40, 20, 20, 20]);
  // The archenemy wins when every hero is out
  let h = newGame(setup, { at: T0 });
  h = play(h, { type: 'ko', p: 'p2', reason: 'concede' }, { type: 'ko', p: 'p3', reason: 'concede' });
  assert.equal(h.result, null);
  h = play(h, { type: 'life', p: 'p4', d: -20 });
  assert.equal(h.result.winner, 'p1');
  assert.equal(summarize(h).result, 'loss');
});

test('shuffle keeps every card', () => {
  const list = [1, 2, 3, 4, 5];
  const out = shuffle(list, seq(0.9, 0.1, 0.5, 0.3));
  assert.deepEqual([...out].sort(), list);
  assert.deepEqual(list, [1, 2, 3, 4, 5]);
});

test('partner commanders: names and the second art are kept, carried to the next game and cleared', () => {
  let t = newTable(commanderGame(), { at: T0 });
  t = dispatch(t, { type: 'player', p: 'p3', patch: { partner: true, deck: { name: 'Thrasios, Triton Hero & Tymna the Weaver', colors: 'WUBG', commanders: ['Thrasios, Triton Hero', 'Tymna the Weaver', 'Extra'] }, art: 'a.jpg', art2: 'b.jpg' } }, { at: T0 + 1000 });
  const p = t.game.players[2];
  assert.deepEqual(commanderNames(p), ['Thrasios, Triton Hero', 'Tymna the Weaver']);
  assert.equal(p.art2, 'b.jpg');
  assert.deepEqual(commanderNames(t.game.players[1]), ['Krenko, Mob Boss'], 'a deck without named commanders goes by its name');
  const next = rematch(t.game, { at: T0 + 5000 });
  assert.equal(next.players[2].art2, 'b.jpg');
  assert.deepEqual(next.players[2].deck.commanders, ['Thrasios, Triton Hero', 'Tymna the Weaver']);
  t = dispatch(t, { type: 'player', p: 'p3', patch: { art2: null, deck: { name: 'Thrasios, Triton Hero', colors: 'UG' } } }, { at: T0 + 2000 });
  assert.equal('art2' in t.game.players[2], false);
  assert.deepEqual(commanderNames(t.game.players[2]), ['Thrasios, Triton Hero']);
  assert.deepEqual(commanderNames({ deck: null }), []);
});

test('time nobody was looking is left out of the length and the clocks', () => {
  let t = newTable(commanderGame(), { at: T0 });
  t = dispatch(t, { type: 'clock', mode: 'chess', budgetMs: 25 * 60000 }, { at: T0 });
  t = dispatch(t, { type: 'active', p: 'p1' }, { at: T0 + 60000 });
  const before = clockTimes(t.game, T0 + 120000).p1.remaining;
  t = dispatch(t, { type: 'idle', ms: 8 * 3600000 }, { at: T0 + 8 * 3600000 + 120000 });
  assert.equal(durationSeconds(t.game, T0 + 8 * 3600000 + 120000), 120);
  assert.equal(clockTimes(t.game, T0 + 8 * 3600000 + 120000).p1.remaining, before);
  assert.equal(dispatch(t, { type: 'idle', ms: 0 }, { at: T0 }), t, 'nothing to leave out');
});
