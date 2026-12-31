/** The assignment against plain enumeration, on many small cases, and what it promises on big ones. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SIZES, assignPods, choiceOf } from './podAssign.js';
import { seededRandom } from './tournamentOps.js';

const sizeCost = (sizes, s) => sizes.cost[s] ?? (s < sizes.min ? 50 * (sizes.min - s) : 0);
const costOf = ({ people, cubes }, tables, sizes = SIZES) => tables.reduce((sum, t) => {
  assert.ok(t.people.length >= 1 && t.people.length <= cubes.find((c) => c.id === t.cube).seats);
  return sum + sizeCost(sizes, t.people.length) + t.people.reduce((x, id) => x + choiceOf(people.find((p) => p.id === id), t.cube).cost, 0);
}, 0);

/** What `k` people at a cube cost at best, over every way to split them. */
const splits = (c, sizes, min, n) => {
  const split = (k, t, top) => {
    if (!k) return 0;
    let best = Infinity;
    if (t) for (let s = Math.min(min, c.seats); s <= Math.min(k, top); s++) best = Math.min(best, sizeCost(sizes, s) + split(k - s, t - 1, s));
    return best;
  };
  return Array.from({ length: n + 1 }, (_, k) => split(k, c.tables, c.seats));
};
/** The least cost over every way to put every person anywhere. */
function brute({ people, cubes }, sizes) {
  for (let { min } = sizes; min >= 2; min--) {
    const at = cubes.map((c) => splits(c, sizes, min, people.length));
    const count = cubes.map(() => 0);
    let best = Infinity;
    const go = (i, sum) => {
      if (sum >= best) return;
      if (i === people.length) { best = Math.min(best, count.reduce((x, k, c) => x + at[c][k], sum)); return; }
      for (let c = 0; c < cubes.length; c++) { count[c]++; go(i + 1, sum + choiceOf(people[i], cubes[c].id).cost); count[c]--; }
    };
    go(0, 0);
    if (best < Infinity) return best;
  }
  return null;
}
/** The least a one-to-one assignment costs (Kuhn and Munkres), to check real pod sizes without the code under test. */
function hungarian(cost) {
  const n = cost.length;
  const [u, v, p, way] = [Array(n + 1).fill(0), Array(n + 1).fill(0), Array(n + 1).fill(0), Array(n + 1).fill(0)];
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const [least, used] = [Array(n + 1).fill(Infinity), Array(n + 1).fill(false)];
    do {
      used[j0] = true;
      let [delta, j1] = [Infinity, 0];
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const now = cost[p[j0] - 1][j - 1] - u[p[j0]] - v[j];
        if (now < least[j]) { least[j] = now; way[j] = j0; }
        if (least[j] < delta) { delta = least[j]; j1 = j; }
      }
      for (let j = 0; j <= n; j++) if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else least[j] -= delta;
      j0 = j1;
    } while (p[j0] !== 0);
    do { p[j0] = p[way[j0]]; j0 = way[j0]; } while (j0);
  }
  return -v[0];
}

function randomCase(seed, n, m, seats, tables = 2) {
  const r = seededRandom(seed);
  const cubes = Array.from({ length: m }, (_, i) => ({ id: i + 1, tables: 1 + Math.floor(r() * tables), seats: seats - Math.floor(r() * 2) }));
  const people = Array.from({ length: n }, (_, i) => {
    const order = cubes.map((c) => [r(), c.id]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    const avoids = r() < 0.5 ? order.slice(Math.floor(r() * m)) : [];
    return { id: i + 1, avoids, ranks: order.filter((c) => !avoids.includes(c)).slice(0, Math.floor(r() * (m + 1))) };
  });
  return { people, cubes };
}
const room = (cubes) => cubes.reduce((sum, c) => sum + c.tables * c.seats, 0);

test('as good as trying every seating there is, with ties and avoids', () => {
  // Small tables stand in for real ones, with an odd size in between that costs more than both its neighbours
  const kinds = [{ min: 2, max: 4, cost: { 2: 2, 3: 3, 4: 0 } }, { min: 3, max: 5, cost: { 3: 3, 4: 0, 5: 3 } }];
  let [checked, missed] = [0, 0];
  for (let seed = 1; seed <= 4000; seed++) {
    const sizes = kinds[seed % 2];
    const r = seededRandom(seed * 7919);
    const n = 2 + Math.floor(r() * 7);
    const c = randomCase(seed, n, 2 + Math.floor(r() * (n < 7 ? 3 : 2)), sizes.max);
    if (room(c.cubes) < n) continue;
    const best = brute(c, sizes);
    if (best == null) continue;
    const made = assignPods({ ...c, seed, sizes });
    assert.equal(made.cost, best, `case ${seed}`);
    assert.equal(costOf(c, made.tables, sizes), best);
    assert.deepEqual(made.tables.flatMap((t) => t.people).sort((a, b) => a - b), c.people.map((p) => p.id));
    // The search for big events, which doesn't try every combination of tables
    if (assignPods({ ...c, seed, sizes, tryAll: 0 }).cost !== best) missed++;
    checked++;
  }
  assert.ok(checked > 3000, `${checked} cases`);
  assert.ok(missed / checked < 0.005, `the local search missed ${missed} of ${checked}`);
});

test('as good as every way to divide the seats, with real pod sizes', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const c = randomCase(seed, 12 + (seed % 9), 3, 10);
    const n = c.people.length;
    if (room(c.cubes) < n) continue;
    const at = c.cubes.map((x) => splits(x, SIZES, SIZES.min, n));
    let best = Infinity;
    for (let a = 0; a <= n; a++) {
      for (let b = 0; a + b <= n; b++) {
        const counts = [a, b, n - a - b];
        const seats = counts.reduce((sum, k, i) => sum + at[i][k], 0);
        if (seats >= best) continue;
        const cube = counts.flatMap((k, i) => Array(k).fill(c.cubes[i].id));
        best = Math.min(best, seats + hungarian(c.people.map((p) => cube.map((id) => choiceOf(p, id).cost))));
      }
    }
    if (best === Infinity) continue;
    assert.equal(Math.round(assignPods({ ...c, seed }).cost * 1e6), Math.round(best * 1e6), `case ${seed}`);
  }
});

test('big events: every seat is legal, avoids are kept away from, and it stays quick', () => {
  for (const [n, m, tables] of [[24, 5, 1], [64, 8, 2], [128, 12, 2], [256, 20, 2]]) {
    const c = randomCase(n, n, m, 10, tables);
    c.cubes.forEach((x) => { x.tables = Math.max(x.tables, Math.ceil(n / m / 8)); x.seats = 10; });
    for (const p of c.people) p.avoids = p.avoids.slice(0, 2);
    const from = performance.now();
    const made = assignPods({ ...c, seed: 5 });
    const took = performance.now() - from;
    assert.ok(took < 3000, `${n} players: ${Math.round(took)} ms`);
    assert.equal(new Set(made.tables.flatMap((t) => t.people)).size, n);
    assert.ok(made.tables.every((t) => t.people.length >= SIZES.min && t.people.length <= SIZES.max));
    assert.ok(made.cost < 1e6, 'nobody is at a cube they avoid');
    assert.deepEqual(assignPods({ ...c, seed: 5 }), made, 'the same seed, the same pods');
    // It doesn't matter in which order they arrive
    assert.deepEqual(assignPods({ people: [...c.people].reverse(), cubes: c.cubes, seed: 5 }).tables, made.tables);
  }
});

test('nobody is sacrificed: three second choices rather than one fourth', () => {
  const cubes = [1, 2, 3, 4].map((id) => ({ id, tables: 1, seats: 6 }));
  // Cube 1 is what everyone wants, and there are 12 people
  const people = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, ranks: i < 6 ? [1, 2, 3, 4] : [1, 3, 4, 2], avoids: [] }));
  const made = assignPods({ people, cubes, seed: 1 });
  for (const t of made.tables) for (const id of t.people) assert.ok(choiceOf(people[id - 1], t.cube).place <= 2);
});

test('ranking less gets you nothing, and somebody without a ranking is in nobody\'s way', () => {
  const cubes = [{ id: 1, tables: 1, seats: 6 }, { id: 2, tables: 1, seats: 6 }];
  assert.equal(choiceOf({ ranks: [1], avoids: [] }, 2).cost, choiceOf({ ranks: [1, 2], avoids: [] }, 2).cost);
  const people = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, ranks: i < 6 ? [1, 2] : [], avoids: [] }));
  const made = assignPods({ people, cubes, seed: 3 });
  assert.deepEqual(made.tables.find((t) => t.cube === 1).people.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
});

test('what can\'t be done', () => {
  const cube = (id, tables = 1, seats = 10) => ({ id, tables, seats });
  const some = (n, vote = {}) => Array.from({ length: n }, (_, i) => ({ id: i + 1, ranks: [], avoids: [], ...vote }));
  const sizes = (made) => made.tables.map((t) => t.people.length).sort((a, b) => a - b);
  assert.deepEqual(assignPods({ people: some(1), cubes: [cube(1)] }), { tables: [], left: [1], small: false, cost: 0, exact: true, steps: 0 });
  assert.deepEqual(assignPods({ people: some(8), cubes: [] }).left.length, 8);
  // Too few for a normal pod: one small one. Eleven don't split into sixes
  assert.deepEqual([sizes(assignPods({ people: some(4), cubes: [cube(1), cube(2)] })), sizes(assignPods({ people: some(11), cubes: [cube(1), cube(2)] }))], [[4], [5, 6]]);
  assert.equal(assignPods({ people: some(11), cubes: [cube(1), cube(2)] }).small, true);
  // Everybody avoids a cube: it isn't played, unless there's nothing else
  assert.deepEqual(new Set(assignPods({ people: some(16, { avoids: [1] }), cubes: [cube(1, 2), cube(2, 2)] }).tables.map((t) => t.cube)), new Set([2]));
  const forced = assignPods({ people: some(16, { avoids: [1] }), cubes: [cube(1), cube(2)] });
  assert.deepEqual(forced.tables.map((t) => [t.cube, t.people.length]), [[1, 6], [2, 10]], 'and then for as few as possible');
  // More people than seats: whoever signed up last
  const full = assignPods({ people: some(13), cubes: [cube(1), cube(2, 1, 2)] });
  assert.deepEqual([full.left, sizes(full)], [[13], [2, 10]]);
  assert.deepEqual(assignPods({ people: some(5), cubes: [cube(1, 3, 2)] }).left, [5]);
  // Someone who has to stay does, whatever they think of it, and an asked for table is there
  const people = some(16, { ranks: [1], avoids: [2] });
  people[4].stays = 2;
  const kept = assignPods({ people, cubes: [cube(1, 2), cube(2), cube(3)] });
  assert.ok(kept.tables.find((t) => t.cube === 2).people.includes(5));
  assert.ok(assignPods({ people: some(16, { ranks: [1] }), cubes: [cube(1, 2), { ...cube(3), least: 1 }] }).tables.some((t) => t.cube === 3));
});
