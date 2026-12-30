/**
 * A standalone Swiss tournament: any draft, prerelease or casual night, no cube needed. The whole
 * tournament is one plain object that the browser edits and the server stores as JSON; both run it
 * through cleanTournament. Standings and tiebreakers are the ones cube events use (swiss.js).
 *
 * { name, phase: 'setup' | 'playing' | 'done',
 *   players: [{ id, name, dropped }],     in seat order: seat 1 first
 *   rounds: number | null,                null: worked out from the player count
 *   acrossTable: bool, timerMinutes, topCut,
 *   matches: [{ round, table, seat_a, seat_b (null: a bye), wins_a, wins_b, draws, reported }],
 *   timer: { endsAt: ms | null, leftMs: ms | null } }   running, paused, or neither: not started
 * seat_a and seat_b hold player ids, the shape swiss.js reads.
 */
import { standings, roundStatus } from './swiss.js';

export const MAX_PLAYERS = 256;
export const MAX_ROUNDS = 20;
export const TOP_CUTS = [0, 2, 4, 8, 16];
/** The scores a best-of-three can end on, as [wins, opponent's wins, draws]; the usual five first. */
export const RESULTS = [[2, 0, 0], [2, 1, 0], [1, 1, 1], [1, 2, 0], [0, 2, 0]];
/** When time or a drop cuts a match short. */
export const SHORT_RESULTS = [[1, 0, 0], [0, 0, 1], [0, 1, 0]];

export const suggestedRounds = (players) => Math.max(1, Math.ceil(Math.log2(Math.max(2, players))));
export const roundsOf = (t) => t.rounds ?? suggestedRounds(t.players.length);

const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return v != null && v !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function newTournament({ name = '', players = [] } = {}) {
  return cleanTournament({ name, phase: 'setup', players: players.map((p, i) => ({ id: i + 1, name: p })) });
}

/** A well-formed tournament out of whatever arrived: bad fields get defaults, impossible matches go. */
export function cleanTournament(input) {
  const src = input && typeof input === 'object' ? input : {};
  const ids = new Set();
  const players = [];
  for (const p of Array.isArray(src.players) ? src.players : []) {
    const id = Number(p?.id);
    const name = text(p?.name, 40);
    if (!Number.isInteger(id) || id < 1 || ids.has(id) || !name || players.length >= MAX_PLAYERS) continue;
    ids.add(id);
    players.push({ id, name, dropped: !!p.dropped });
  }
  const phase = ['setup', 'playing', 'done'].includes(src.phase) ? src.phase : 'setup';
  const matches = [];
  const seen = new Set();
  for (const m of phase !== 'setup' && Array.isArray(src.matches) ? src.matches : []) {
    const round = int(m?.round, 1, MAX_ROUNDS, 0);
    const a = Number(m?.seat_a);
    const b = m?.seat_b == null ? null : Number(m.seat_b);
    if (!round || !ids.has(a) || (b != null && (!ids.has(b) || a === b))) continue;
    // Nobody plays twice in a round
    if (seen.has(`${round}:${a}`) || (b != null && seen.has(`${round}:${b}`))) continue;
    seen.add(`${round}:${a}`);
    if (b != null) seen.add(`${round}:${b}`);
    const bye = b == null;
    const reported = bye || !!m.reported;
    matches.push({
      round, table: bye ? null : int(m.table, 1, MAX_PLAYERS, 1), seat_a: a, seat_b: b,
      wins_a: bye ? 2 : reported ? int(m.wins_a, 0, 9, 0) : 0,
      wins_b: bye || !reported ? 0 : int(m.wins_b, 0, 9, 0),
      draws: bye || !reported ? 0 : int(m.draws, 0, 9, 0),
      reported,
    });
  }
  const dayMs = 24 * 60 * 60 * 1000;
  const endsAt = Number(src.timer?.endsAt);
  const running = src.timer?.endsAt != null && Number.isFinite(endsAt);
  return {
    name: text(src.name, 80),
    phase,
    players,
    rounds: int(src.rounds, 1, MAX_ROUNDS, null),
    acrossTable: src.acrossTable == null ? null : !!src.acrossTable,
    timerMinutes: int(src.timerMinutes, 1, 600, 50),
    topCut: TOP_CUTS.includes(Number(src.topCut)) ? Number(src.topCut) : 0,
    matches,
    timer: { endsAt: running ? endsAt : null, leftMs: running ? null : int(src.timer?.leftMs, 0, dayMs, null) },
  };
}

/** Whether round one pairs across the table: on for even tables unless someone chose. */
export const pairsAcross = (t) => t.acrossTable ?? t.players.length % 2 === 0;

/**
 * Seats split into draft pods, as [[player, ...], ...]. Up to ten share one table; more split into
 * pods as close to eight as they go, in seat order.
 */
export function podsOf(players) {
  const count = players.length <= 10 ? 1 : Math.round(players.length / 8);
  const pods = [];
  let from = 0;
  for (let i = 0; i < count; i++) {
    const size = Math.ceil((players.length - from) / (count - i));
    pods.push(players.slice(from, from + size));
    from += size;
  }
  return pods;
}

export function shuffled(list, random = Math.random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Round one across each pod: seat 1 plays seat 5 of 8, so nobody plays who they passed to. */
function acrossPairs(players) {
  const pairs = [];
  const left = [];
  for (const pod of podsOf(players)) {
    const half = Math.floor(pod.length / 2);
    for (let i = 0; i < half; i++) pairs.push([pod[i].id, pod[i + half].id]);
    if (pod.length % 2) left.push(pod[pod.length - 1].id);
  }
  while (left.length > 1) pairs.push([left.shift(), left.shift()]);
  if (left.length) pairs.push([left[0], null]);
  return pairs;
}

/**
 * Pairings for the next round as [[id, id | null], ...]. After round one: players on the same
 * points meet, in random order, pairing down when a group is odd. Nobody meets twice unless there
 * is no other way, and then as few do as possible. A bye goes to someone on the fewest points who
 * hasn't had one.
 */
export function nextPairs(t, random = Math.random) {
  const active = t.players.filter((p) => !p.dropped);
  if (active.length < 2) throw new Error('At least two players are needed to pair a round');
  const { current } = roundStatus(t.matches);
  if (current === 0 && pairsAcross(t)) return acrossPairs(active);

  const points = new Map(table(t).map((r) => [r.id, r.points]));
  const byes = new Map(active.map((p) => [p.id, 0]));
  const met = new Set();
  for (const m of t.matches) {
    if (m.seat_b == null) byes.set(m.seat_a, (byes.get(m.seat_a) || 0) + 1);
    else met.add(`${m.seat_a}:${m.seat_b}`).add(`${m.seat_b}:${m.seat_a}`);
  }
  const mixed = () => shuffled(active.map((p) => p.id), random).sort((a, b) => points.get(b) - points.get(a));

  let bye = null;
  if (active.length % 2) {
    const fewest = Math.min(...byes.values());
    bye = mixed().reverse().find((id) => byes.get(id) === fewest);
  }

  let budget;
  const solve = (ids, rematches) => {
    if (!ids.length) return [];
    if (--budget < 0) return null;
    const [first, ...rest] = ids;
    for (let i = 0; i < rest.length; i++) {
      const again = met.has(`${first}:${rest[i]}`);
      if (again && !rematches) continue;
      const tail = solve(rest.filter((_, j) => j !== i), rematches - (again ? 1 : 0));
      if (tail) return [[first, rest[i]], ...tail];
      if (budget < 0) return null;
    }
    return null;
  };
  let pairs = null;
  for (let rematches = 0; !pairs; rematches++) {
    // A few shuffles each: an unlucky order can hide a pairing a search this size won't reach
    for (let attempt = 0; attempt < 5 && !pairs; attempt++) {
      budget = 5000;
      pairs = solve(mixed().filter((id) => id !== bye), rematches);
    }
  }
  if (bye != null) pairs.push([bye, null]);
  return pairs;
}

export const table = (t) => standings(t.players.map((p, i) => ({ ...p, player: p.name, seat: i + 1 })), t.matches);

/** Where the tournament stands: { current, open, total, canPair, canFinish }. */
export function progress(t) {
  const { current, open } = roundStatus(t.matches);
  const total = Math.max(roundsOf(t), current);
  const settled = t.phase === 'playing' && current > 0 && open === 0;
  const enough = t.players.filter((p) => !p.dropped).length >= 2;
  return { current, open, total, canPair: settled && current < total && enough, canFinish: settled };
}

/** Start the next round (or the first): new tournament with its matches and a fresh clock. */
export function startRound(t, random = Math.random) {
  const { current, open } = roundStatus(t.matches);
  if (open) throw new Error('Some matches in this round have no result yet');
  if (current >= MAX_ROUNDS) throw new Error(`A tournament can have ${MAX_ROUNDS} rounds at most`);
  let tableNo = 0;
  const matches = nextPairs(t, random).map(([a, b]) => ({
    round: current + 1, table: b == null ? null : ++tableNo, seat_a: a, seat_b: b,
    wins_a: b == null ? 2 : 0, wins_b: 0, draws: 0, reported: b == null,
  }));
  return {
    ...t, phase: 'playing', matches: [...t.matches, ...matches],
    // The settings in force once play starts, so later drops don't change them
    rounds: roundsOf(t), acrossTable: pairsAcross(t), timer: { endsAt: null, leftMs: null },
  };
}

/** Take back the latest round's pairings. Only while none of its results are in. */
export function undoRound(t) {
  const { current } = roundStatus(t.matches);
  if (t.matches.some((m) => m.round === current && m.seat_b != null && m.reported)) throw new Error('This round already has results');
  const matches = t.matches.filter((m) => m.round !== current);
  return { ...t, phase: matches.length ? 'playing' : 'setup', matches, timer: { endsAt: null, leftMs: null } };
}

/** Set a match's score ([wins_a, wins_b, draws]), or clear it with null. Byes stay as they are. */
export function setResult(t, round, seatA, score) {
  return {
    ...t,
    matches: t.matches.map((m) => (m.round !== round || m.seat_a !== seatA || m.seat_b == null ? m
      : { ...m, wins_a: score?.[0] ?? 0, wins_b: score?.[1] ?? 0, draws: score?.[2] ?? 0, reported: !!score })),
  };
}

/** Milliseconds left on the round clock; below zero once time is up. */
export function timeLeft(t, now = Date.now()) {
  if (t.timer.endsAt != null) return t.timer.endsAt - now;
  return t.timer.leftMs ?? t.timerMinutes * 60000;
}

export function startTimer(t, now = Date.now()) {
  return { ...t, timer: { endsAt: now + Math.max(0, timeLeft(t, now)), leftMs: null } };
}
export function pauseTimer(t, now = Date.now()) {
  return { ...t, timer: { endsAt: null, leftMs: Math.max(0, timeLeft(t, now)) } };
}
export function resetTimer(t) {
  return { ...t, timer: { endsAt: null, leftMs: null } };
}
export function adjustTimer(t, ms, now = Date.now()) {
  const left = Math.max(0, timeLeft(t, now) + ms);
  return { ...t, timer: t.timer.endsAt != null ? { endsAt: now + left, leftMs: null } : { endsAt: null, leftMs: left } };
}
