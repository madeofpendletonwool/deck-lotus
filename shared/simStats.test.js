import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignMain, byOpponent, compareArms, mcnemar, planGames, simFormat, simProblem, summarizeArm } from './simStats.js';

const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} is not near ${b}`);
const deck = (count, commander) => ({ main: [{ name: 'Forest', count }], commander });
const win = (game, winner, extra = {}) => ({ game, outcome: 'win', winner, first: 0, turns: 10, ...extra });

test('formats map to what the runner can play', () => {
  assert.deepEqual(simFormat('commander'), { format: 'commander', commander: true, pods: true });
  assert.deepEqual(simFormat('predh'), { format: 'commander', commander: true, pods: true });
  assert.equal(simFormat('duel').pods, false);
  assert.deepEqual(simFormat('modern'), { format: 'constructed', commander: false, pods: false });
  for (const id of ['cube', 'limited', 'oathbreaker', 'twoheadedgiant', '', null, 'constructor']) assert.equal(simFormat(id), null, String(id));
});

test('decks that can’t be played say why', () => {
  assert.equal(simProblem(deck(99, ['A']), 'commander'), null);
  assert.equal(simProblem(deck(98, ['A', 'B']), 'commander'), null);
  assert.match(simProblem(deck(100), 'commander'), /no commander/);
  assert.match(simProblem(deck(50, ['A']), 'commander'), /51 of 100/);
  assert.equal(simProblem(deck(60), 'modern'), null);
  assert.match(simProblem(deck(59), 'modern'), /59 of 60/);
  assert.match(simProblem(deck(360), 'cube'), /Cube/);
  assert.match(simProblem(deck(60), ''), /format/);
});

test('a changed deck keeps its other cards in place', () => {
  const base = [{ name: 'A', count: 1 }, { name: 'B', count: 4 }, { name: 'C', count: 1 }, { name: 'D', count: 1 }];
  const next = [{ name: 'X', count: 1 }, { name: 'D', count: 1 }, { name: 'B', count: 4 }, { name: 'A', count: 1 }];
  assert.deepEqual(alignMain(base, next), [{ name: 'A', count: 1 }, { name: 'B', count: 4 }, { name: 'X', count: 1 }, { name: 'D', count: 1 }]);
  // The replacement goes where the same number of copies left
  assert.deepEqual(alignMain(base, [{ name: 'Y', count: 4 }, { name: 'A', count: 1 }]).map((e) => e.name), ['A', 'Y']);
  assert.deepEqual(alignMain([{ name: 'A', count: 1 }], [{ name: 'A', count: 1 }, { name: 'Z', count: 2 }]).map((e) => e.name), ['A', 'Z']);
  assert.deepEqual(alignMain(base, base), base);
});

test('a pod plays every opponent every game and rotates seats', () => {
  const games = planGames({ opponents: 3, rounds: 8, pod: true, seed: 100 });
  assert.equal(games.length, 8);
  assert.deepEqual(games[0], { game: 0, seed: 100, seat: 0, table: [0, 1, 2, 3] });
  assert.deepEqual([0, 1, 2, 3].map((s) => games.filter((g) => g.seat === s).length), [2, 2, 2, 2]);
  assert.equal(new Set(games.map((g) => g.seed)).size, 8);
});

test('head to head, opponents take turns and each is met from both seats', () => {
  const games = planGames({ opponents: 2, rounds: 8, seed: 1 });
  for (const opponent of [1, 2]) {
    const met = games.filter((g) => g.table[1] === opponent);
    assert.equal(met.length, 4);
    assert.equal(met.filter((g) => g.seat === 0).length, 2);
  }
});

test('two versions play identical rounds, side by side', () => {
  const games = planGames({ arms: 2, opponents: 2, rounds: 5, seed: 7 });
  assert.deepEqual(games.map((g) => g.game), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (let r = 0; r < 5; r++) {
    const [a, b] = [games[2 * r], games[2 * r + 1]];
    assert.deepEqual([a.table[0], b.table[0]], [0, 1]);
    assert.deepEqual([a.seed, a.seat, a.table[1]], [b.seed, b.seat, b.table[1]]);
  }
});

test('draws, unfinished and crashed games stay out of the win rate', () => {
  const s = summarizeArm([
    win(0, 0), win(1, 0, { first: 1 }), win(2, 1), win(3, 1, { first: 1 }),
    { game: 4, outcome: 'draw', winner: null, first: 0, turns: 20 },
    { game: 5, outcome: 'unfinished', winner: null, first: 0, turns: 90 },
    { game: 6, outcome: 'crashed' },
  ]);
  assert.deepEqual([s.played, s.n, s.wins, s.losses, s.draws, s.unfinished, s.crashed], [7, 4, 2, 2, 1, 1, 1]);
  assert.equal(s.rate, 0.5);
  near(s.low, 0.15);
  near(s.high, 0.85);
  assert.equal(s.avgTurns, 6); // (10×4 + 20) / 5 games / 2 players
  assert.deepEqual([s.onPlay.wins, s.onPlay.n, s.onDraw.wins, s.onDraw.n], [1, 2, 1, 2]);
});

test('no decided games means no rate, not zero', () => {
  const s = summarizeArm([{ game: 0, outcome: 'crashed' }]);
  assert.deepEqual([s.rate, s.low, s.high, s.avgTurns], [null, 0, 1, null]);
});

test('opponents: a record against each head to head, wins of their own in a pod', () => {
  const duel = byOpponent([win(0, 0), win(1, 2), win(2, 0), win(3, 0)], { opponents: 2 });
  assert.deepEqual(duel.map((r) => [r.wins, r.n]), [[2, 2], [1, 2]]);
  const pod = byOpponent([win(0, 0), win(1, 2), win(2, 2), win(3, 3)], { opponents: 3, pod: true });
  assert.deepEqual(pod.map((r) => [r.wins, r.n]), [[0, 4], [2, 4], [1, 4]]);
});

test('the exact McNemar test matches known values', () => {
  assert.equal(mcnemar(0, 0), 1);
  assert.equal(mcnemar(5, 5), 1);
  near(mcnemar(0, 6), 0.03125, 1e-9);
  near(mcnemar(2, 10), 0.03857, 1e-4);
});

/** Rounds as [version A won, version B won], as compare results. */
const rounds = (...list) => list.flatMap(([a, b], r) => [win(2 * r, a ? 0 : 2), win(2 * r + 1, b ? 1 : 2)]);
const times = (n, pair) => Array.from({ length: n }, () => pair);

test('versions that differ clearly are called, in the right direction', () => {
  const better = compareArms(rounds(...times(20, [false, true]), ...times(4, [true, false]), ...times(26, [true, true])));
  assert.equal(better.verdict, 'better');
  assert.deepEqual([better.pairs, better.onlyA, better.onlyB], [50, 4, 20]);
  near(better.diff, 0.32);
  assert.ok(better.low > 0 && better.low < better.diff && better.high > better.diff);
  const worse = compareArms(rounds(...times(12, [true, false]), ...times(10, [false, false])));
  assert.equal(worse.verdict, 'worse');
  assert.ok(worse.high < 0);
});

test('small or even splits can’t be told apart', () => {
  assert.equal(compareArms(rounds(...times(3, [false, true]), ...times(7, [true, true]))).verdict, 'unclear');
  const even = compareArms(rounds(...times(10, [false, true]), ...times(10, [true, false])));
  assert.equal(even.verdict, 'unclear');
  near(even.diff, 0);
  near(even.low, -even.high);
  const same = compareArms(rounds(...times(30, [true, true])));
  assert.equal(same.verdict, 'unclear');
  assert.ok(same.low < 0 && same.high > 0);
});

test('only rounds both versions finished are compared', () => {
  const c = compareArms([win(0, 0), { game: 1, outcome: 'crashed' }, win(2, 0), win(3, 2), win(4, 0)]);
  assert.deepEqual([c.pairs, c.onlyA, c.onlyB], [1, 1, 0]);
  assert.equal(compareArms([win(0, 0)]).verdict, 'none');
  assert.equal(compareArms([]).verdict, 'none');
});
