/**
 * Puts everybody who wants to draft in pods, each with one of the cubes they voted on.
 *
 * What it makes as small as possible is the sum of everyone's unhappiness and the tables' awkwardness:
 *
 * - Your first choice costs nothing, the second 1, the third 4, the fourth 9: the square of how far down it is.
 *   One person's fourth choice is as bad as nine people's second, so nobody is sacrificed for the average.
 * - A cube you didn't rank counts as the next place after the ones you did. So ranking only one cube doesn't
 *   get you more of it than ranking all of them, and someone who ranked nothing is happy anywhere.
 * - A cube you want to avoid costs more than everything else together. It only happens when there is no
 *   other way to seat everyone, and then to as few people as possible.
 * - A pod has 6 to 10 players. Eight is free. Six or ten cost 3, and seven or nine cost 4, because somebody sits
 *   out every round. Fewer than six only when the number of people can't be split any other way.
 *
 * How: for a given number of tables per cube, who sits where is a minimum-cost flow, solved exactly by moving
 * one player at a time along the cheapest chain ("Ann goes to B, so that Bob can go to C"). Which cubes get
 * how many tables is a search around that: all combinations when there are few enough, and otherwise a
 * local search from several starting points. It counts its steps and not the time, so the same seed and the
 * same votes give the same pods on any machine.
 */
import { seededRandom } from './tournamentOps.js';
import { shuffled } from './tournament.js';

export const SIZES = { min: 6, max: 10, cost: { 6: 3, 7: 4, 8: 0, 9: 4, 10: 3 } };
/** The most tables one cube can have. */
export const MAX_TABLES = 8;
const AVOID = 1e6; // above anything the ranks of a whole event add up to
const NEVER = 1e9; // someone who has to stay where they are, elsewhere
const SMALL = 50; // for each seat a table is short of the smallest size
const TRY_ALL = 400; // combinations of tables
const STARTS = 4;
const EFFORT = 6e7; // about a tenth of a second on a laptop
const REAL_TRIES = 60;

/** What being at this cube costs somebody. `place`: 1 for the first choice, and null for an avoid. */
export function choiceOf(vote, cube) {
  if (vote.avoids.includes(cube)) return { kind: 'avoid', cost: AVOID };
  const at = vote.ranks.indexOf(cube);
  if (at >= 0) return { kind: 'ranked', place: at + 1, cost: at * at };
  return { kind: vote.ranks.length || vote.avoids.length ? 'unranked' : 'any', cost: vote.ranks.length ** 2 };
}

const sizeCost = (sizes, size) => sizes.cost[size] ?? (size < sizes.min ? SMALL * (sizes.min - size) : 0);

/** For each number of tables, what seating K people at them costs, and at which sizes: [t][K] = { cost, sizes } */
function layouts(cube, sizes, min, total) {
  const lo = Math.min(min, cube.seats);
  const by = [new Map([[0, { cost: 0, sizes: [] }]])];
  for (let t = 1; t <= cube.tables; t++) {
    const next = new Map();
    for (const [k, was] of by[t - 1]) {
      // Largest table first, so that a layout is only found once
      for (let s = lo; s <= Math.min(cube.seats, was.sizes.at(-1) ?? Infinity); s++) {
        const [seats, cost] = [k + s, was.cost + sizeCost(sizes, s)];
        if (seats <= total && !(next.get(seats)?.cost <= cost)) next.set(seats, { cost, sizes: [...was.sizes, s] });
      }
    }
    by.push(next);
  }
  return by;
}

/** The lowest curve that bends one way only and stays under these costs: K -> cost. */
function under(layout) {
  const hull = [];
  for (const [k, { cost }] of [...layout].sort((a, b) => a[0] - b[0])) {
    while (hull.length > 1) {
      const [[x, a], [y, b]] = hull.slice(-2);
      if ((b - a) * (k - x) < (cost - a) * (y - x)) break;
      hull.pop();
    }
    hull.push([k, cost]);
  }
  return new Map([...layout.keys()].map((k) => {
    const i = hull.findIndex(([x]) => x >= k);
    if (hull[i][0] === k) return [k, hull[i][1]];
    const [[x, a], [y, b]] = [hull[i - 1], hull[i]];
    return [k, a + ((b - a) * (k - x)) / (y - x)];
  }));
}

/** How many tables of each cube seat `n` people with nobody at one smaller than `min`, or null if none do. */
function fits(cubes, n, min) {
  let can = new Map([[0, cubes.map(() => 0)]]);
  for (const [i, c] of cubes.entries()) {
    for (let t = 0; t < c.tables; t++) {
      const next = new Map(t < c.least ? [] : can);
      for (const [k, tables] of can) {
        for (let s = Math.min(min, c.seats); s <= c.seats; s++) if (k + s <= n && !next.has(k + s)) next.set(k + s, tables.with(i, tables[i] + 1));
      }
      can = next;
    }
  }
  return can.get(n) ?? null;
}

/**
 * people: [{ id, ranks: [cube ids, best first], avoids: [cube ids], stays: a cube they have to be at | null }], in
 *   the order they signed up. cubes: [{ id, tables: how many at most, seats: per table at most, least: tables there have to be }].
 *
 * Returns { tables: [{ cube, people }], left: [ids there is no seat for: whoever signed up last], small: some
 * tables had to be smaller than usual, cost, exact: every combination of tables was tried, steps }.
 */
export function assignPods({ people, cubes, seed = 1, sizes = SIZES, tryAll = TRY_ALL, starts = STARTS }) {
  const random = seededRandom(seed);
  const none = { tables: [], left: [], small: false, cost: 0, exact: true, steps: 0 };
  const usable = [...cubes].sort((a, b) => a.id - b.id).filter((c) => c.tables > 0 && c.seats > 1).map((c) => ({ ...c, seats: Math.min(c.seats, sizes.max), least: Math.min(c.least ?? 0, c.tables) }));
  const room = usable.reduce((sum, c) => sum + c.tables * c.seats, 0);
  const seated = [...people].sort((a, b) => (b.stays != null) - (a.stays != null)).slice(0, room);
  let { min } = sizes;
  while (min > 2 && !fits(usable, seated.length, min)) min--;
  // Tables for two and an odd number, or more tables asked for than there are people to fill them
  while (seated.length && !fits(usable, seated.length, min)) {
    const spare = usable.find((c) => c.least > 0);
    if (spare) spare.least--;
    else seated.pop();
  }
  const left = people.filter((p) => !seated.includes(p)).map((p) => p.id);
  if (seated.length < 2) return { ...none, left: people.map((p) => p.id) };

  // Whoever is first in a list has no advantage: ties go by the seed
  const players = shuffled([...seated].sort((a, b) => a.id - b.id), random);
  const options = shuffled(usable, random);
  const [n, m] = [players.length, options.length];

  const cost = players.map((p) => Float64Array.from(options, (c) => (p.stays != null && p.stays !== c.id ? NEVER : p.stays === c.id ? 0 : choiceOf(p, c.id).cost)));
  const layout = options.map((c) => layouts(c, sizes, min, n));
  /** The same without the bumps for odd numbers, which makes it a lower bound and an easy one to search. */
  const smooth = layout.map((by) => by.map(under));
  const range = options.map((c, i) => layout[i].map((l, t) => (l.size && t >= options[i].least ? { lo: Math.min(...l.keys()), hi: Math.max(...l.keys()) } : null)));
  let steps = 0;

  // ---- Seating people for a given number of tables per cube ----

  /** at: each player's cube, count: players per cube, total: their unhappiness. Always the least there is for these counts. */
  const first = () => {
    const s = { at: new Int32Array(n), count: new Int32Array(m), total: 0 };
    for (let p = 0; p < n; p++) {
      let best = 0;
      for (let c = 1; c < m; c++) if (cost[p][c] < cost[p][best]) best = c;
      s.at[p] = best;
      s.count[best]++;
      s.total += cost[p][best];
    }
    return s;
  };
  const copy = (s) => ({ at: s.at.slice(), count: s.count.slice(), total: s.total });

  const edge = new Float64Array(m * m);
  const mover = new Int32Array(m * m);
  const dist = new Float64Array(m * m);
  const via = new Int32Array(m * m);
  /** The cheapest chain of moves that takes one player out of any cube and adds one to any other. */
  const chains = (s) => {
    steps++;
    edge.fill(Infinity);
    for (let p = 0; p < n; p++) {
      const mine = cost[p];
      const row = s.at[p] * m;
      const now = mine[s.at[p]];
      for (let c = 0; c < m; c++) {
        const d = mine[c] - now;
        if (d < edge[row + c]) { edge[row + c] = d; mover[row + c] = p; }
      }
    }
    dist.set(edge);
    for (let x = 0; x < m; x++) for (let y = 0; y < m; y++) via[x * m + y] = x;
    for (let c = 0; c < m; c++) dist[c * m + c] = 0;
    for (let k = 0; k < m; k++) {
      for (let x = 0; x < m; x++) {
        const d = dist[x * m + k];
        if (d === Infinity || x === k) continue;
        for (let y = 0; y < m; y++) {
          const next = d + dist[k * m + y];
          if (next < dist[x * m + y]) { dist[x * m + y] = next; via[x * m + y] = via[k * m + y]; }
        }
      }
    }
  };
  /** Do the chain from `from` to `to` that `chains` found. */
  const shift = (s, from, to) => {
    s.total += dist[from * m + to];
    const path = [to];
    while (path[0] !== from) path.unshift(via[from * m + path[0]]);
    const moved = path.slice(1).map((c, i) => [mover[path[i] * m + c], c]);
    for (const [p, c] of moved) s.at[p] = c;
    s.count[from]--;
    s.count[to]++;
  };

  const seats = (c, t, k) => layout[c][t].get(k)?.cost ?? Infinity;
  /**
   * Bring `start` to these tables (how many per cube) as cheaply as it gets. Null if they can't hold everyone.
   * `real`: with what each size really costs. Without, the score is one that no seating at these tables beats.
   */
  const fill = (start, tables, real) => {
    let [lo, hi] = [0, 0];
    for (let c = 0; c < m; c++) {
      if (!range[c][tables[c]]) return null;
      lo += range[c][tables[c]].lo;
      hi += range[c][tables[c]].hi;
    }
    if (n < lo || n > hi) return null;
    const s = copy(start);
    const limit = (c) => range[c][tables[c]];
    for (;;) {
      const over = [];
      const under = [];
      for (let c = 0; c < m; c++) {
        if (s.count[c] > limit(c).hi) over.push(c);
        if (s.count[c] < limit(c).lo) under.push(c);
      }
      if (!over.length && !under.length) break;
      chains(s);
      let best = null;
      const consider = (from, to) => {
        if (from === to || dist[from * m + to] === Infinity) return;
        // One that helps at both ends goes before a cheaper one that doesn't
        const worth = dist[from * m + to] - (over.includes(from) && under.includes(to) ? 0.5 : 0);
        if (!best || worth < best[2]) best = [from, to, worth];
      };
      for (const from of over) for (let to = 0; to < m; to++) if (s.count[to] < limit(to).hi) consider(from, to);
      for (const to of under) for (let from = 0; from < m; from++) if (s.count[from] > limit(from).lo) consider(from, to);
      if (!best) return null;
      shift(s, best[0], best[1]);
    }
    const table = (c, by = 0) => (real ? seats(c, tables[c], s.count[c] + by) : smooth[c][tables[c]].get(s.count[c] + by) ?? Infinity);
    /** The best single step, or the best two together: from eight and eight to ten and six there's an odd one between. */
    for (;;) {
      chains(s);
      let best = null;
      for (let a = 0; a < m; a++) {
        for (let b = 0; b < m; b++) {
          if (a === b || dist[a * m + b] === Infinity) continue;
          const gain = table(a) + table(b) - table(a, -1) - table(b, 1) - dist[a * m + b];
          if (gain > 1e-9 && (!best || gain > best[2])) best = [a, b, gain];
        }
      }
      if (best) { shift(s, best[0], best[1]); continue; }
      const next = real ? twoSteps(s, tables) : null;
      if (!next) break;
      Object.assign(s, next);
    }
    s.awkward = 0;
    for (let c = 0; c < m; c++) s.awkward += table(c);
    s.score = s.total + s.awkward;
    s.tables = tables;
    return s;
  };
  const twoSteps = (s, tables) => {
    const whole = (x) => { let sum = x.total; for (let c = 0; c < m; c++) sum += seats(c, tables[c], x.count[c]); return sum; };
    const was = whole(s);
    let best = null;
    const firsts = [];
    chains(s);
    for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) if (a !== b && s.count[a] && tables[a] && tables[b] && dist[a * m + b] < Infinity) firsts.push([a, b, dist[a * m + b]]);
    // Everything two steps can save is the awkwardness there is now
    let awkward = was - s.total;
    for (const [a, b, d] of firsts) {
      if (d >= awkward) continue;
      const x = copy(s);
      chains(x);
      shift(x, a, b);
      chains(x);
      for (let e = 0; e < m; e++) {
        for (let f = 0; f < m; f++) {
          if (e === f || !x.count[e] || dist[e * m + f] === Infinity || d + dist[e * m + f] >= awkward) continue;
          let sum = x.total + dist[e * m + f];
          for (let c = 0; c < m && sum < Infinity; c++) sum += seats(c, tables[c], x.count[c] - (c === e) + (c === f));
          if (sum < (best?.sum ?? was) - 1e-9) best = { sum, a, b, e, f };
        }
      }
    }
    if (!best) return null;
    chains(s);
    shift(s, best.a, best.b);
    chains(s);
    shift(s, best.e, best.f);
    return s;
  };

  // ---- Which cubes get how many tables ----

  const natural = first();
  let best = null;
  const better = (s) => { if (s && (!best || s.score < best.score - 1e-9)) best = s; };

  const combinations = options.reduce((all, c) => all * (c.tables + 1), 1);
  const exact = combinations <= tryAll;
  const seen = new Map(); // tables -> the best smooth seating
  const look = (tables, from) => {
    const id = tables.join();
    if (!seen.has(id)) seen.set(id, fill(from, tables, false));
    return seen.get(id);
  };
  if (exact) {
    for (let i = 0; i < combinations; i++) {
      let rest = i;
      look(options.map((c) => { const t = rest % (c.tables + 1); rest = Math.floor(rest / (c.tables + 1)); return t; }), natural);
    }
  } else {
    const typical = 8;
    const wanted = (c, tables, noise) => natural.count[c] / typical - tables[c] + noise[c];
    /** Add or take away tables, by how many want them, until everyone fits. */
    const repair = (tables, noise) => {
      for (let i = 0; i < 1000; i++) {
        let [lo, hi] = [0, 0];
        tables.forEach((t, c) => { lo += range[c][t].lo; hi += range[c][t].hi; });
        if (lo <= n && n <= hi) return tables;
        const more = hi < n;
        const could = options.map((_, c) => c).filter((c) => range[c][tables[c] + (more ? 1 : -1)]);
        if (!could.length) return null;
        const pick = could.sort((a, b) => (wanted(b, tables, noise) - wanted(a, tables, noise)) * (more ? 1 : -1))[0];
        tables[pick] += more ? 1 : -1;
      }
      return null;
    };
    const near = (tables) => {
      const list = [];
      const change = (a, b) => {
        const next = [...tables];
        if (a != null) next[a]++;
        if (b != null) next[b]--;
        if (next.every((t, c) => range[c][t])) list.push(next);
      };
      for (let a = 0; a < m; a++) {
        change(a, null);
        change(null, a);
        for (let b = 0; b < m; b++) if (a !== b) change(a, b);
      }
      return list;
    };
    let top = null;
    for (let start = 0; start < starts; start++) {
      // First from what most people want. Then from the best so far with a few tables elsewhere, or from something else
      const noise = options.map(() => (start ? random() * 2 : 0));
      const from = start % 2 && top ? [...top.tables] : options.map((_, c) => Math.round(natural.count[c] / typical + noise[c]));
      if (start % 2) for (let i = 0; i < 3; i++) from[Math.floor(random() * m)] += random() < 0.5 ? -1 : 1;
      for (let c = 0; c < m; c++) {
        from[c] = Math.max(options[c].least, Math.min(options[c].tables, from[c]));
        while (!range[c][from[c]]) from[c]--; // more tables than there are people for
      }
      const tables = repair(from, noise);
      let here = (tables && look(tables, natural)) ?? look(fits(options, n, min), natural);
      while (here) {
        let next = null;
        for (const t of near(here.tables)) {
          if (steps * (n * m + m ** 3) > EFFORT) break;
          const s = look(t, here);
          if (s && s.score < (next ?? here).score - 1e-9) next = s;
        }
        if (!next) break;
        here = next;
      }
      if (here && (!top || here.score < top.score)) top = here;
    }
  }
  // With the real sizes, most promising first, until none of the rest can be better
  let tries = 0;
  for (const s of [...seen.values()].filter(Boolean).sort((a, b) => a.score - b.score)) {
    if (best && (s.score > best.score - 1e-9 || (!exact && tries >= REAL_TRIES))) break;
    better(fill(s, s.tables, true));
    tries++;
  }
  if (!best) return { ...none, left: people.map((p) => p.id), steps };

  const tables = [];
  for (const [c, cube] of options.entries()) {
    let here = shuffled(players.filter((_, p) => best.at[p] === c).map((p) => p.id), random);
    for (const size of layout[c][best.tables[c]].get(here.length)?.sizes ?? []) {
      tables.push({ cube: cube.id, people: here.slice(0, size) });
      here = here.slice(size);
    }
  }
  tables.sort((a, b) => cubes.findIndex((c) => c.id === a.cube) - cubes.findIndex((c) => c.id === b.cube));
  return { tables, left, small: min < sizes.min, cost: best.score, exact, steps };
}
