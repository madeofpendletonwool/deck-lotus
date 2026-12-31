/**
 * Choosing cubes for one time slot of an event: players rank them, everybody is put in pods, and the
 * organizer looks the pods over and changes them before anyone else sees them. This has the rules; who sits
 * where is worked out in podAssign.js, and what is stored is in src/services/cubeVotes.js.
 *
 * vote: { state: 'setup' | 'open' | 'closed' | 'published',
 *   cubes: [{ id, name, tables: how many at most, seats: per table at most }],
 *   people: [{ id, playing, ranks: [cube ids, best first], avoids: [cube ids] }], in the order they signed up,
 *   staging: null before there are pods, and otherwise {
 *     seed,
 *     pods: [{ id, cube, people: [ids, in seat order], locked: suggesting again leaves it alone,
 *              asked: the organizer wants this table }],
 *     kept: [ids of people who stay with their cube when pods are suggested again],
 *     limits: { [cube id]: tables }, where the organizer decided otherwise than the vote says,
 *     basis: { people: { [id]: their ranking }, cubes } it was made from, to tell what changed since } }
 *
 * A cube that isn't ranked is worse than any that is, and better than an avoid. `ctx` everywhere is
 * { cubes, people: only those who are playing }.
 */
import { MAX_TABLES, SIZES, assignPods, choiceOf } from './podAssign.js';

export { MAX_TABLES, SIZES, choiceOf };
export const MAX_CHOICES = 20;
export const MAX_VOTERS = 256;
export const MAX_SEATS = 10;
const BY_HAND = 16; // a pod the organizer fills themselves can be bigger

const ids = (v) => [...new Set(Array.isArray(v) ? v.map(Number).filter((x) => Number.isInteger(x) && x > 0) : [])];
const int = (v, min, max, fallback) => (Number.isFinite(Number(v)) && v != null && v !== '' ? Math.min(max, Math.max(min, Math.round(Number(v)))) : fallback);

/** A ranking out of whatever arrived. A cube somebody ranks and avoids is avoided. */
export function cleanRanking({ ranks, avoids } = {}, cubes) {
  const known = new Set(cubes);
  const no = ids(avoids).filter((c) => known.has(c));
  return { ranks: ids(ranks).filter((c) => known.has(c) && !no.includes(c)), avoids: no };
}
export const hasRanked = (p) => p.ranks.length + p.avoids.length > 0;
export const cleanChoice = (c) => ({ tables: int(c?.tables, 1, MAX_TABLES, 1), seats: int(c?.seats, 2, MAX_SEATS, MAX_SEATS) });

const keyOf = (p) => `${p.ranks.join()}/${[...p.avoids].sort((a, b) => a - b).join()}`;
const cubesKey = (cubes) => cubes.map((c) => `${c.id}:${c.tables}:${c.seats}`).sort().join();
const basisOf = ({ cubes, people }) => ({ people: Object.fromEntries(people.map((p) => [p.id, keyOf(p)])), cubes: cubesKey(cubes) });

/** Staging out of whatever was stored: nobody sits twice, and pods have a cube that is still there. */
export function cleanStaging(src, { cubes, people }) {
  if (!src || typeof src !== 'object') return null;
  const [known, sat, used] = [new Set(people), new Set(), new Set()];
  const pods = (Array.isArray(src.pods) ? src.pods : []).filter((p) => p && cubes.includes(p.cube)).slice(0, 60).map((p) => {
    const id = Number.isInteger(p.id) && p.id > 0 && !used.has(p.id) ? p.id : Math.max(0, ...used) + 1000;
    used.add(id);
    const here = ids(p.people).filter((x) => known.has(x) && !sat.has(x));
    here.forEach((x) => sat.add(x));
    return { id, cube: p.cube, people: here, locked: !!p.locked, asked: !!p.asked };
  });
  const limits = Object.fromEntries(Object.entries(src.limits ?? {}).filter(([c]) => cubes.includes(Number(c))).map(([c, n]) => [c, int(n, 0, MAX_TABLES, 1)]));
  const basis = { people: Object.fromEntries(Object.entries(src.basis?.people ?? {}).filter(([p]) => known.has(Number(p))).map(([p, k]) => [p, String(k).slice(0, 400)])), cubes: String(src.basis?.cubes ?? '').slice(0, 1000) };
  return { seed: int(src.seed, 0, 2 ** 32 - 1, 1), pods, kept: ids(src.kept).filter((x) => sat.has(x)), limits, basis };
}

// ---- Suggesting pods ------------------------------------------------------------------------

/** Put everyone in pods again. Locked pods stay as they are, and people who are kept stay with their cube. */
export function suggest(staging, ctx, seed) {
  const here = new Map(ctx.people.map((p) => [p.id, p]));
  const [pods, limits] = [staging?.pods ?? [], staging?.limits ?? {}];
  const locked = pods.filter((p) => p.locked).map((p) => ({ ...p, people: p.people.filter((x) => here.has(x)) }));
  const fixed = new Set(locked.flatMap((p) => p.people));
  const stays = new Map(pods.filter((p) => !p.locked).flatMap((p) => p.people.filter((x) => staging.kept.includes(x) && here.has(x)).map((x) => [x, p])));
  const cubes = ctx.cubes.map((c) => {
    const mine = pods.filter((p) => p.cube === c.id && !p.locked);
    const needed = new Set([...stays.values()].filter((p) => p.cube === c.id)).size;
    const least = Math.max(mine.filter((p) => p.asked).length, needed);
    return { id: c.id, seats: c.seats, least, tables: Math.max(least, (limits[c.id] ?? c.tables) - locked.filter((p) => p.cube === c.id).length) };
  });
  const made = assignPods({ people: ctx.people.filter((p) => !fixed.has(p.id)).map((p) => ({ ...p, stays: stays.get(p.id)?.cube ?? null })), cubes, seed });

  // A table the organizer asked for, or where somebody is kept, is the same table afterwards
  const old = pods.filter((p) => !p.locked && (p.asked || p.people.some((x) => stays.has(x))));
  const next = [];
  let id = Math.max(0, ...pods.map((p) => p.id));
  for (const t of made.tables) {
    const same = old.filter((p) => p.cube === t.cube && !next.some((x) => x.id === p.id))
      .sort((a, b) => b.people.filter((x) => t.people.includes(x) && stays.has(x)).length - a.people.filter((x) => t.people.includes(x) && stays.has(x)).length)[0];
    next.push({ id: same?.id ?? ++id, cube: t.cube, people: t.people, locked: false, asked: !!same?.asked });
  }
  // Two people who are kept at different tables of one cube go back to their own
  for (const [person, was] of stays) {
    const [at, to] = [next.find((p) => p.people.includes(person)), next.find((p) => p.id === was.id)];
    if (!at || !to || at === to) continue;
    const other = to.people.find((x) => !stays.has(x));
    if (other == null) continue;
    at.people[at.people.indexOf(person)] = other;
    to.people[to.people.indexOf(other)] = person;
  }
  const order = (p) => ctx.cubes.findIndex((c) => c.id === p.cube);
  return { seed, pods: [...locked, ...next].sort((a, b) => order(a) - order(b) || a.id - b.id), kept: [...stays.keys()], limits, basis: basisOf(ctx) };
}

/** What stands in the way of good pods, in words. */
export function problemsOf(staging, ctx) {
  const list = [];
  const n = ctx.people.length;
  if (!ctx.cubes.length) return ['There are no cubes to choose from.'];
  if (n < 2) return [n ? 'Only one player is signed up.' : 'Nobody is signed up yet.'];
  const room = ctx.cubes.reduce((sum, c) => sum + (staging?.limits[c.id] ?? c.tables) * c.seats, 0);
  if (n > room) list.push(`${n} players are signed up, and the cubes seat ${room} at most. Add a table or another cube, or ${n - room} can't play.`);
  if (staging?.pods.some((p) => p.people.length && p.people.length < SIZES.min && p.people.length < (ctx.cubes.find((c) => c.id === p.cube)?.seats ?? 0))) {
    list.push(n < SIZES.min || n === SIZES.max + 1 ? `${n} players can't be split into pods of ${SIZES.min} to ${SIZES.max}, so there is a smaller one.` : `There is a pod with fewer than ${SIZES.min} players.`);
  }
  return list;
}

// ---- How good it is -------------------------------------------------------------------------

/** Where everybody is and what they think of it: Map of person id -> { pod, kind, place, cost } as choiceOf says it. */
export function seatsOf(staging, ctx) {
  const votes = new Map(ctx.people.map((p) => [p.id, p]));
  return new Map((staging?.pods ?? []).flatMap((pod) => pod.people.filter((id) => votes.has(id)).map((id) => [id, { pod: pod.id, ...choiceOf(votes.get(id), pod.cube) }])));
}

/** { places: [how many got their first choice, second, ...], unranked, avoid, any: they ranked nothing } as lists of ids. */
export function summaryOf(staging, ctx) {
  const sum = { places: [], unranked: [], avoid: [], any: [] };
  for (const [id, s] of seatsOf(staging, ctx)) {
    if (s.kind === 'ranked') (sum.places[s.place - 1] ??= []).push(id);
    else sum[s.kind].push(id);
  }
  sum.places = Array.from(sum.places, (l) => l ?? []);
  return sum;
}
/** People who are playing and have no pod. */
export function withoutPod(staging, ctx) {
  const sat = new Set((staging?.pods ?? []).flatMap((p) => p.people));
  return ctx.people.filter((p) => !sat.has(p.id)).map((p) => p.id);
}

/** What changed since the pods were made: { joined, left, voted: ids, cubes: the choice of cubes did }, or null. */
export function changesSince(staging, ctx) {
  if (!staging) return null;
  const now = new Map(ctx.people.map((p) => [p.id, keyOf(p)]));
  const { people, cubes } = staging.basis;
  const joined = withoutPod(staging, ctx).filter((id) => !Object.hasOwn(people, id));
  const left = staging.pods.flatMap((p) => p.people).filter((id) => !now.has(id));
  const voted = [...now].filter(([id, key]) => Object.hasOwn(people, id) && people[id] !== key).map(([id]) => id);
  const other = cubes !== cubesKey(ctx.cubes);
  return joined.length || left.length || voted.length || other ? { joined, left, voted, cubes: other } : null;
}

/**
 * Changes worth making: [{ op, who: [{ id, from, to: choices }], fixes: someone is off a cube they avoid }]. Either
 * someone gets a cube they like more and nobody gets one they like less, or it's the cheapest way to get
 * someone away from an avoid. Nobody is in two of them.
 */
export function ideasOf(staging, ctx, max = 4) {
  const seats = seatsOf(staging, ctx);
  const votes = new Map(ctx.people.map((p) => [p.id, p]));
  const cube = new Map(ctx.cubes.map((c) => [c.id, c]));
  const free = staging.pods.filter((p) => !p.locked);
  const found = [];
  const movable = (id) => seats.has(id) && !staging.kept.includes(id);
  const awkward = (size) => SIZES.cost[size] ?? 1000;
  for (const [i, from] of free.entries()) {
    for (const a of from.people.filter(movable)) {
      const was = seats.get(a);
      for (const [j, to] of free.entries()) {
        if (to.cube === from.cube) continue;
        const next = choiceOf(votes.get(a), to.cube);
        const mine = { id: a, from: was, to: next };
        const size = awkward(to.people.length + 1) + awkward(from.people.length - 1) - awkward(to.people.length) - awkward(from.people.length);
        if (next.cost < was.cost && to.people.length < (cube.get(to.cube)?.seats ?? 0) && size <= 0) {
          found.push({ op: { type: 'move', person: a, from: from.id, to: to.id }, who: [mine], gain: was.cost - next.cost, fixes: was.kind === 'avoid' });
        }
        for (const b of to.people.filter(movable)) {
          const theirs = { id: b, from: seats.get(b), to: choiceOf(votes.get(b), from.cube) };
          const gain = was.cost - next.cost + theirs.from.cost - theirs.to.cost;
          const safe = gain > 0 && next.cost <= was.cost && theirs.to.cost <= theirs.from.cost;
          const fixes = was.kind === 'avoid' && next.kind !== 'avoid' && theirs.to.kind !== 'avoid';
          if ((safe && j > i) || (fixes && !safe) || (safe && fixes)) found.push({ op: { type: 'swap', a, b, podA: from.id, podB: to.id }, who: [mine, theirs], gain, fixes });
        }
      }
    }
  }
  const used = new Set();
  const list = [];
  for (const idea of found.sort((x, y) => y.fixes - x.fixes || y.gain - x.gain)) {
    if (list.length >= max || idea.who.some((w) => used.has(w.id))) continue;
    idea.who.forEach((w) => used.add(w.id));
    list.push(idea);
  }
  return list.map(({ gain, ...idea }) => idea);
}

// ---- Changing the pods ----------------------------------------------------------------------

/** Everything an organizer can do to the pods before they're published. Throws, in words, what can't be done. */
export function changePods(staging, op, ctx, { seed = 1 } = {}) {
  if (op.type === 'suggest') return suggest(staging, ctx, seed);
  if (!staging) throw new Error('There are no pods yet');
  const pods = staging.pods.map((p) => ({ ...p, people: [...p.people] }));
  const podOf = (id) => {
    const pod = pods.find((p) => p.id === Number(id));
    if (!pod) throw new Error("That pod isn't there any more");
    return pod;
  };
  const playing = (id) => {
    if (!ctx.people.some((p) => p.id === Number(id))) throw new Error("That player isn't signed up any more");
    return Number(id);
  };
  const cubeOf = (id) => {
    const found = ctx.cubes.find((c) => c.id === Number(id));
    if (!found) throw new Error("That cube isn't one of the choices any more");
    return found;
  };
  const tables = (cube) => pods.filter((p) => p.cube === cube).length;
  const limit = (cube) => staging.limits[cube] ?? ctx.cubes.find((c) => c.id === cube)?.tables ?? 0;
  const done = (changes = {}) => {
    const next = { ...staging, pods, ...changes };
    const sat = new Set(pods.flatMap((p) => p.people));
    next.kept = next.kept.filter((id) => sat.has(id));
    return op.fill ? suggest(next, ctx, seed) : next;
  };
  switch (op.type) {
    case 'move': {
      const person = Number(op.person);
      const at = pods.find((p) => p.people.includes(person));
      if ((at?.id ?? null) !== (op.from ?? null)) throw new Error('That player is somewhere else by now');
      if (op.to != null) {
        const to = podOf(op.to);
        playing(person);
        if (to === at) return staging;
        if (to.people.length >= BY_HAND) throw new Error(`A pod can have ${BY_HAND} players at most`);
        to.people.push(person);
      }
      if (at) at.people = at.people.filter((id) => id !== person);
      return done({ kept: staging.kept.filter((id) => id !== person) });
    }
    case 'swap': {
      const [a, b] = [playing(op.a), playing(op.b)];
      const [x, y] = [podOf(op.podA), podOf(op.podB)];
      if (x === y || !x.people.includes(a) || !y.people.includes(b)) throw new Error('One of them is somewhere else by now');
      x.people[x.people.indexOf(a)] = b;
      y.people[y.people.indexOf(b)] = a;
      return done({ kept: staging.kept.filter((id) => id !== a && id !== b) });
    }
    case 'lock': podOf(op.pod).locked = !!op.on; return done();
    case 'keep': {
      const person = playing(op.person);
      if (!pods.some((p) => p.people.includes(person))) throw new Error('That player has no pod yet');
      return done({ kept: [...staging.kept.filter((id) => id !== person), ...(op.on ? [person] : [])] });
    }
    case 'add': {
      const cube = cubeOf(op.cube);
      if (pods.length >= 60 || tables(cube.id) >= MAX_TABLES) throw new Error("That's as many tables as there can be");
      pods.push({ id: Math.max(0, ...pods.map((p) => p.id)) + 1, cube: cube.id, people: [], locked: false, asked: true });
      return done({ limits: { ...staging.limits, [cube.id]: Math.max(limit(cube.id), tables(cube.id)) } });
    }
    case 'remove': {
      const pod = podOf(op.pod);
      pods.splice(pods.indexOf(pod), 1);
      return done({ limits: { ...staging.limits, [pod.cube]: tables(pod.cube) } });
    }
    case 'cube': {
      const pod = podOf(op.pod);
      const cube = cubeOf(op.cube);
      const was = pod.cube;
      if (was === cube.id) return staging;
      pod.cube = cube.id;
      pod.asked = true;
      return done({ limits: { ...staging.limits, [was]: tables(was), [cube.id]: Math.max(limit(cube.id), tables(cube.id)) } });
    }
    case 'fit': {
      // Take out who left and find a place for whoever has none, and leave everybody else where they are
      const votes = new Map(ctx.people.map((p) => [p.id, p]));
      for (const pod of pods) pod.people = pod.people.filter((id) => votes.has(id));
      const cost = (size) => SIZES.cost[size] ?? (size < SIZES.min ? 0 : 1000);
      for (const id of withoutPod({ pods }, ctx)) {
        const open = pods.filter((p) => !p.locked && p.people.length < (ctx.cubes.find((c) => c.id === p.cube)?.seats ?? 0));
        const worth = (p) => choiceOf(votes.get(id), p.cube).cost + cost(p.people.length + 1) - cost(p.people.length);
        const best = open.sort((x, y) => worth(x) - worth(y) || x.people.length - y.people.length || x.id - y.id)[0];
        best?.people.push(id);
      }
      return done({ basis: basisOf(ctx) });
    }
    default: throw new Error("That change couldn't be read");
  }
}

// ---- What people think of the cubes ---------------------------------------------------------

/** Points for each voter's opinion of a cube. The score is their average. */
export const POINTS = { places: [5, 3, 2], lower: 1, unranked: 0, avoid: -3 };
export const POINTS_TEXT = "The score is the average over everyone who ranked something: 5 points for a first choice, 3 for a second, 2 for a third, 1 for any lower place, 0 if it wasn't ranked, and 3 off for an avoid.";

/** { voters, rows: [{ id, name, places: [firsts, seconds, ...], avoids, unranked, score }], best score first }. */
export function totalsOf({ cubes, people }) {
  const voters = people.filter((p) => p.playing !== false && hasRanked(p));
  const rows = cubes.map((c) => {
    const row = { id: c.id, name: c.name, places: [], avoids: 0, unranked: 0, score: 0 };
    let points = 0;
    for (const v of voters) {
      const at = v.ranks.indexOf(c.id);
      if (v.avoids.includes(c.id)) { row.avoids++; points += POINTS.avoid; }
      else if (at < 0) row.unranked++;
      else {
        row.places[at] = (row.places[at] ?? 0) + 1;
        points += POINTS.places[at] ?? POINTS.lower;
      }
    }
    row.places = Array.from({ length: cubes.length }, (_, i) => row.places[i] ?? 0);
    row.score = voters.length ? Math.round((points / voters.length) * 10) / 10 : 0;
    return row;
  });
  return { voters: voters.length, rows: rows.sort((a, b) => b.score - a.score || b.places[0] - a.places[0] || a.name.localeCompare(b.name)) };
}
