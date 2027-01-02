/**
 * A standalone tournament: any draft, prerelease or casual night, no cube needed. Swiss rounds, with or
 * without a playoff after them, single elimination from the start, or a team draft. The whole tournament
 * is one plain object that the browser edits and the server stores as JSON; both run it through
 * cleanTournament.
 * Standings and tiebreakers are the ones cube events use (swiss.js). The bracket is in bracket.js, and
 * team drafts are in teams.js.
 *
 * { name, phase: 'setup' | 'playing' | 'done',
 *   format: 'swiss' | 'single' | 'team',
 *   players: [{ id, name, dropped,        in seat order: seat 1 first. Also the seeds of a 'single'
 *               late: { from, losses } | null }],   came after play started: the first round they could
 *                                         play, and whether the ones before it count as losses
 *   teams: [...] | null,                  a team draft's, see teams.js: they decide what its matches are
 *   rounds: number | null,                Swiss rounds; null: worked out from the player count
 *   acrossTable: bool, timerMinutes,
 *   topCut,                               the line in the standings, and the playoff offered after them
 *   untimed: bool | null,                 the bracket or team draft is played without the clock; null: see untimedOf
 *   playoff: { from, seeds } | null,      once the bracket has started: see bracket.js
 *   matches: [{ round, table, seat_a, seat_b (null: a bye), wins_a, wins_b, draws, reported,
 *               by: who the score is from: 'staff' | 'a' | 'b' (that player) | 'both' (they agree) | null,
 *               other: { score: [wins_a, wins_b, draws], by } | null }],   someone gave a different score
 *   timer: { endsAt: ms | null, leftMs: ms | null,   running, paused, or neither: not started
 *            round (in a bracket or team draft): the round it was last used in, or null } }
 * seat_a and seat_b hold player ids, the shape swiss.js reads. A match with an `other` score needs
 * the organizer: its own score counts until then, but no round can start, and nobody goes through.
 *
 * Changes are made by the small named operations in tournamentOps.js, which use the rules here.
 */
import { bracketOf, bracketPlaces, bracketRounds } from './bracket.js';
import { standings, roundStatus } from './swiss.js';
import { TEAM_ROUNDS, canPlay, cleanTeams, isTeam, teamMatches, teamProgress } from './teams.js';

export const MAX_PLAYERS = 256;
export const MAX_ROUNDS = 20;
export const TOP_CUTS = [0, 2, 4, 8, 16];
export const POD_SIZES = [6, 8, 10, 12];
export const ROUND1_BYES = ['last', 'random'];
/** The scores a best-of-three can end on, as [wins, opponent's wins, draws]; the usual five first. */
export const RESULTS = [[2, 0, 0], [2, 1, 0], [1, 1, 1], [1, 2, 0], [0, 2, 0]];
/** When time or a drop cuts a match short. */
export const SHORT_RESULTS = [[1, 0, 0], [0, 0, 1], [0, 1, 0]];
/** The most rounds of all: the Swiss ones and a bracket for everybody. */
const LAST_ROUND = MAX_ROUNDS + bracketRounds(MAX_PLAYERS);

/** Who a score can come from. Matches stored before players could report have none: the organizer. */
const SOURCES = ['staff', 'a', 'b', 'both'];

export const suggestedRounds = (players) => Math.max(1, Math.ceil(Math.log2(Math.max(2, players))));
export const roundsOf = (t) => (isTeam(t) ? TEAM_ROUNDS : t.rounds ?? suggestedRounds(t.players.length));

const int = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return v != null && v !== '' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export const sameScore = (x, y) => x === y || (!!x && !!y && x.every((n, i) => n === y[i]));
/** A match's score as [wins_a, wins_b, draws], or null while it has none. */
export const scoreOf = (m) => (m.reported ? [m.wins_a, m.wins_b, m.draws] : null);

/** Is this round, or the tournament as a whole, in the bracket? */
export const inBracket = (t, round = Infinity) => !!t.playoff && round >= t.playoff.from;
/** Matches in the bracket and team drafts have no clock unless someone chose one; a whole tournament of brackets has. */
export const untimedOf = (t) => t.untimed ?? t.format !== 'single';
/** Is there a clock to show? */
export const hasClock = (t) => t.phase === 'playing' && !((t.playoff || isTeam(t)) && (untimedOf(t) || winnerOf(t) != null || (isTeam(t) && !progress(t).open)));
export const swissMatches = (t) => (t.playoff ? t.matches.filter((m) => m.round < t.playoff.from) : t.matches);

/** What a round is called: 'Round 3', 'Round of 16', 'Quarterfinals', 'Semifinals', 'Final'. */
export function roundName(t, round) {
  if (!inBracket(t, round)) return `Round ${round}`;
  const left = 2 ** (t.playoff.from + bracketRounds(t.playoff.seeds.length) - round);
  return { 2: 'Final', 4: 'Semifinals', 8: 'Quarterfinals' }[left] ?? `Round of ${left}`;
}
/** The same for one match of it: 'Semifinal'. */
export const matchName = (t, round) => roundName(t, round).replace(/finals$/, 'final');

/** `players` are names. So are those in `teams`: [{ name, players }]. */
export function newTournament({ name = '', players = [], teams = [], ...settings } = {}) {
  return cleanTournament({
    ...settings, name, phase: 'setup', players: players.map((p, i) => ({ id: i + 1, name: p })),
    teams: teams.map((x, i) => ({ id: i + 1, name: x.name, seats: x.players.map((p) => [players.indexOf(p) + 1]) })),
  });
}

/** A well-formed tournament out of whatever arrived: bad fields get defaults, impossible matches go. */
export function cleanTournament(input) {
  const src = input && typeof input === 'object' ? input : {};
  const format = ['single', 'team'].includes(src.format) ? src.format : 'swiss';
  const team = format === 'team';
  let phase = ['setup', 'playing', 'done'].includes(src.phase) ? src.phase : 'setup';
  const ids = new Set();
  const players = [];
  for (const p of Array.isArray(src.players) ? src.players : []) {
    const id = Number(p?.id);
    const name = text(p?.name, 40);
    if (!Number.isInteger(id) || id < 1 || ids.has(id) || !name || players.length >= MAX_PLAYERS) continue;
    ids.add(id);
    const late = phase !== 'setup' && !team && p.late && typeof p.late === 'object'
      ? { from: int(p.late.from, 1, MAX_ROUNDS + 1, 1), losses: p.late.losses !== false } : null;
    players.push({ id, name, dropped: !!p.dropped, late });
  }
  let teams = team ? cleanTeams(src.teams, ids, phase !== 'setup') : null;
  if (team && phase !== 'setup' && !canPlay(teams)) {
    phase = 'setup';
    teams = cleanTeams(src.teams, ids, false);
  }
  const playoff = phase === 'setup' || team ? null : cleanPlayoff(src.playoff, format, players);
  const matches = [];
  const seen = new Set();
  for (const m of phase !== 'setup' && Array.isArray(src.matches) ? src.matches : []) {
    const round = int(m?.round, 1, playoff ? LAST_ROUND : MAX_ROUNDS, 0);
    const a = Number(m?.seat_a);
    const b = m?.seat_b == null ? null : Number(m.seat_b);
    if (!round || !ids.has(a) || (b != null && (!ids.has(b) || a === b))) continue;
    // Nobody plays twice in a round, but a substitute can
    if (!team && (seen.has(`${round}:${a}`) || (b != null && seen.has(`${round}:${b}`)))) continue;
    seen.add(`${round}:${a}`);
    if (b != null) seen.add(`${round}:${b}`);
    const bye = b == null;
    const reported = bye || !!m.reported;
    const match = {
      round, table: bye ? null : int(m.table, 1, MAX_PLAYERS, 1), seat_a: a, seat_b: b,
      wins_a: bye ? 2 : reported ? int(m.wins_a, 0, 9, 0) : 0,
      wins_b: bye || !reported ? 0 : int(m.wins_b, 0, 9, 0),
      draws: bye || !reported ? 0 : int(m.draws, 0, 9, 0),
      reported,
      by: bye || !reported ? null : SOURCES.includes(m.by) ? m.by : 'staff',
      other: null,
    };
    if (match.by && Array.isArray(m.other?.score)) {
      const score = [0, 1, 2].map((i) => int(m.other.score[i], 0, 9, 0));
      if (!sameScore(score, scoreOf(match))) match.other = { score, by: SOURCES.includes(m.other.by) ? m.other.by : 'staff' };
    }
    matches.push(match);
  }
  const dayMs = 24 * 60 * 60 * 1000;
  const endsAt = Number(src.timer?.endsAt);
  const running = src.timer?.endsAt != null && Number.isFinite(endsAt);
  return {
    name: text(src.name, 80),
    phase,
    format,
    players,
    teams,
    rounds: team ? null : int(src.rounds, 1, MAX_ROUNDS, null),
    acrossTable: team || src.acrossTable == null ? null : !!src.acrossTable,
    round1Bye: format === 'swiss' && ROUND1_BYES.includes(src.round1Bye) ? src.round1Bye : 'last',
    maxPodSize: format === 'swiss' && POD_SIZES.includes(Number(src.maxPodSize)) ? Number(src.maxPodSize) : null,
    inPod: format === 'swiss' && !!src.inPod,
    timerMinutes: int(src.timerMinutes, 1, 600, 50),
    topCut: !team && TOP_CUTS.includes(Number(src.topCut)) ? Number(src.topCut) : 0,
    untimed: src.untimed == null ? null : !!src.untimed,
    playoff,
    matches: team ? (phase === 'setup' ? [] : teamMatches(teams, matches)) : playoff ? [...matches.filter((m) => m.round < playoff.from), ...bracketMatches({ players, playoff, matches })] : matches,
    timer: {
      endsAt: running ? endsAt : null,
      leftMs: running ? null : int(src.timer?.leftMs, 0, dayMs, null),
      ...((playoff || team) && { round: int(src.timer?.round, 1, LAST_ROUND, null) }),
    },
  };
}

function cleanPlayoff(src, format, players) {
  const ids = new Set(players.map((p) => p.id));
  const seeds = [...new Set(Array.isArray(src?.seeds) ? src.seeds.map(Number) : [])].filter((id) => ids.has(id));
  if (seeds.length >= 2) return { from: format === 'single' ? 1 : int(src.from, 1, MAX_ROUNDS + 1, 1), seeds };
  return format === 'single' && players.length >= 2 ? { from: 1, seeds: players.map((p) => p.id) } : null;
}
/** The bracket's matches as its results have them. Ones that can't be, any more or yet, aren't there. */
const bracketMatches = (t) => bracketOf(t).flat().filter((s) => s.match).map((s) => s.match);

/** Whether round one pairs across the table: on for even tables unless someone chose. */
export const pairsAcross = (t) => t.acrossTable ?? t.players.length % 2 === 0;

/**
 * Seats split into draft pods, as [[player, ...], ...]. By default up to ten share one table and
 * more split into pods as close to eight as they go; when `maxPodSize` is set, no pod exceeds it.
 */
export function podsOf(players, maxPodSize = null) {
  const cap = POD_SIZES.includes(Number(maxPodSize)) ? Number(maxPodSize) : null;
  const count = cap
    ? Math.max(1, Math.ceil(players.length / cap))
    : (players.length <= 10 ? 1 : Math.round(players.length / 8));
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
function acrossPairs(players, { maxPodSize = null, round1Bye = 'last', inPod = false, random = Math.random } = {}) {
  const pairs = [];
  const left = [];
  for (const pod of podsOf(players, maxPodSize)) {
    let seated = pod;
    if (pod.length % 2) {
      const byeIdx = round1Bye === 'random' ? Math.floor(random() * pod.length) : pod.length - 1;
      const byeId = pod[byeIdx].id;
      seated = pod.filter((_, i) => i !== byeIdx);
      if (inPod) pairs.push([byeId, null]);
      else left.push(byeId);
    }
    const half = seated.length / 2;
    for (let i = 0; i < half; i++) pairs.push([seated[i].id, seated[i + half].id]);
  }
  while (left.length > 1) pairs.push([left.shift(), left.shift()]);
  if (left.length) pairs.push([left[0], null]);
  return pairs;
}

function pairSwissGroup(group, { points, byes, met, random }) {
  if (!group.length) return [];
  if (group.length === 1) return [[group[0].id, null]];
  const mixed = () => shuffled(group.map((p) => p.id), random).sort((a, b) => points.get(b) - points.get(a));

  let bye = null;
  if (group.length % 2) {
    const fewest = Math.min(...group.map((p) => byes.get(p.id) || 0));
    bye = mixed().reverse().find((id) => (byes.get(id) || 0) === fewest);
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
  if (current === 0 && pairsAcross(t)) {
    return acrossPairs(active, {
      maxPodSize: t.maxPodSize,
      round1Bye: t.round1Bye,
      inPod: !!t.inPod,
      random,
    });
  }

  const points = new Map(table(t).map((r) => [r.id, r.points]));
  // Someone who came late has sat out enough: the bye goes to another player if it can
  const byes = new Map(active.map((p) => [p.id, missedRounds(t, p) ? 1 : 0]));
  const met = new Set();
  for (const m of t.matches) {
    if (m.seat_b == null) byes.set(m.seat_a, (byes.get(m.seat_a) || 0) + 1);
    else met.add(`${m.seat_a}:${m.seat_b}`).add(`${m.seat_b}:${m.seat_a}`);
  }

  if (t.inPod) {
    // Keep pods fixed by original seated players; latecomers join the smallest pod
    const seatedPods = podsOf(t.players.filter((p) => !p.late), t.maxPodSize);
    if (seatedPods.length > 1) {
      const podById = new Map();
      seatedPods.forEach((pod, idx) => pod.forEach((p) => podById.set(p.id, idx)));
      const groups = seatedPods.map(() => []);
      for (const p of active) {
        if (podById.has(p.id)) {
          groups[podById.get(p.id)].push(p);
        } else {
          let smallest = 0;
          for (let i = 1; i < groups.length; i++) if (groups[i].length < groups[smallest].length) smallest = i;
          groups[smallest].push(p);
        }
      }
      return groups.flatMap((group) => pairSwissGroup(group, { points, byes, met, random }));
    }
  }

  return pairSwissGroup(active, { points, byes, met, random });
}

/** Rounds that went by before this player came. */
export function missedRounds(t, player) {
  if (!player.late) return 0;
  const swiss = swissMatches(t);
  const { current } = roundStatus(swiss);
  let missed = 0;
  for (let r = 1; r <= Math.min(current, player.late.from - 1); r++) {
    if (!swiss.some((m) => m.round === r && [m.seat_a, m.seat_b].includes(player.id))) missed++;
  }
  return missed;
}

/** The Swiss standings. A playoff doesn't change them. */
export const table = (t) => standings(
  t.players.map((p, i) => ({ ...p, player: p.name, seat: i + 1, missed: p.late?.losses ? missedRounds(t, p) : 0 })), swissMatches(t),
);

/** Two rows of the standings that only the seat order keeps apart. */
export const fullyTied = (x, y) => ['points', 'oppMatchWinPct', 'gameWinPct', 'oppGameWinPct'].every((k) => Math.abs(x[k] - y[k]) < 1e-9);

/** The players a playoff of this size would have, best first: rows of the standings, without anyone who dropped. */
export const qualifiers = (t, size) => table(t).filter((r) => !r.dropped).slice(0, size);

/**
 * Where everybody finished: [{ id, name, dropped, from, to, seed }] best first. `from` and `to` differ
 * for players who share places, and are null for one who can still win. `seed` is null outside the bracket.
 */
export function placesOf(t) {
  const rows = t.format === 'single' ? [] : table(t);
  const player = new Map(t.players.map((p) => [p.id, p]));
  const row = (id, place, seed = null) => ({ id, name: player.get(id).name, dropped: player.get(id).dropped, from: place?.from ?? null, to: place?.to ?? null, seed });
  if (!t.playoff) return rows.map((r) => row(r.id, { from: r.rank, to: r.rank }));
  const { seeds } = t.playoff;
  const places = bracketPlaces(bracketOf(t));
  const rest = t.format === 'single' ? t.players : rows;
  return [
    ...seeds.map((id, i) => row(id, places.get(id), i + 1)).sort((x, y) => (x.from ?? 0) - (y.from ?? 0) || x.seed - y.seed),
    ...rest.filter((r) => !seeds.includes(r.id)).map((r, i) => row(r.id, { from: seeds.length + i + 1, to: seeds.length + i + 1 })),
  ];
}

/** The winning player's id: of the final, or of the standings when the tournament ended with those. Null while it's open,
 * and for a team draft (see podScores in teams.js). */
export function winnerOf(t) {
  if (isTeam(t)) return null;
  if (t.playoff) return bracketOf(t).at(-1)[0].winner;
  return t.phase === 'done' ? table(t)[0]?.id ?? null : null;
}

/**
 * Where the tournament stands: { current, open, disputed, unsettled, total, canPair, canFinish }.
 * `disputed`: matches with two different scores. `unsettled`: earlier rounds with a match that is
 * disputed or has no result. In the bracket, `current` is the first round that isn't decided yet;
 * matches of the one after can be under way already. The same goes for a team draft.
 */
export function progress(t) {
  if (isTeam(t)) return teamProgress(t);
  const disputed = t.matches.filter((m) => m.other).length;
  if (t.playoff) {
    const rounds = bracketOf(t);
    const slots = rounds.find((r) => r.some((s) => s.winner == null)) ?? rounds.at(-1);
    const unsettled = [...new Set(swissMatches(t).filter((m) => m.other || !m.reported).map((m) => m.round))];
    return {
      current: slots[0].round, open: slots.filter((s) => s.winner == null && !s.match?.other).length, disputed, unsettled,
      total: t.playoff.from + rounds.length - 1, canPair: false,
      canFinish: t.phase === 'playing' && rounds.at(-1)[0].winner != null && !disputed && !unsettled.length,
    };
  }
  const { current, open } = roundStatus(t.matches);
  const total = Math.max(t.format === 'single' ? bracketRounds(t.players.length) : roundsOf(t), current);
  const unsettled = [...new Set(t.matches.filter((m) => m.round < current && (m.other || !m.reported)).map((m) => m.round))];
  const settled = t.phase === 'playing' && current > 0 && open === 0 && !disputed && !unsettled.length;
  const enough = t.players.filter((p) => !p.dropped).length >= 2;
  return { current, open, disputed, unsettled, total, canPair: settled && current < total && enough, canFinish: settled };
}

/**
 * Start the next round (or the first): new tournament with its matches and a fresh clock.
 * `announced`: pairings the room was already given, because the organizer was offline. Those stand,
 * whatever has come in since.
 */
export function startRound(t, random = Math.random, announced = null) {
  const { current, open, disputed, unsettled } = progress(t);
  if (!announced) {
    if (open) throw new Error('Some matches in this round have no result yet');
    if (disputed) throw new Error("Two scores for a match don't agree. Settle it first");
    if (unsettled.length) throw new Error(`A match in round ${unsettled[0]} has no result yet`);
  }
  if (current >= MAX_ROUNDS) throw new Error(`A tournament can have ${MAX_ROUNDS} rounds at most`);
  let tableNo = 0;
  const matches = (announced ?? nextPairs(t, random)).map(([a, b]) => ({
    round: current + 1, table: b == null ? null : ++tableNo, seat_a: a, seat_b: b,
    wins_a: b == null ? 2 : 0, wins_b: 0, draws: 0, reported: b == null, by: null, other: null,
  }));
  return {
    ...t, phase: 'playing', matches: [...t.matches, ...matches],
    // The settings in force once play starts, so later drops don't change them
    rounds: roundsOf(t), acrossTable: pairsAcross(t), timer: { endsAt: null, leftMs: null },
  };
}

/** Start the bracket with these players, best first. */
export function startPlayoff(t, seeds) {
  if (seeds.length < 2) throw new Error('At least two players are needed for a bracket');
  const from = t.format === 'single' ? 1 : roundStatus(t.matches).current + 1;
  return cleanTournament({ ...t, phase: 'playing', playoff: { from, seeds }, timer: null });
}

/** Take back the latest round's pairings, the whole bracket, or the start of a team draft. Only while none of its results are in. */
export function undoRound(t) {
  const current = isTeam(t) ? 1 : t.playoff?.from ?? roundStatus(t.matches).current;
  if (t.matches.some((m) => m.round >= current && m.seat_b != null && m.reported)) {
    throw new Error(isTeam(t) ? 'There are results already. Clear them first' : t.playoff ? 'The bracket already has results. Clear them first' : 'This round already has results');
  }
  const matches = t.matches.filter((m) => m.round < current);
  return {
    ...t, phase: matches.length ? 'playing' : 'setup', playoff: null, matches, timer: { endsAt: null, leftMs: null },
    // Whoever missed this round hasn't any more
    players: t.players.map((p) => (p.late && !t.playoff ? { ...p, late: { ...p.late, from: Math.min(p.late.from, current) } } : p)),
  };
}

/** Set a match's score ([wins_a, wins_b, draws]), or clear it with null. Byes stay as they are. */
export function setResult(t, round, seatA, score, by = 'staff', other = null) {
  return {
    ...t,
    matches: t.matches.map((m) => (m.round !== round || m.seat_a !== seatA || m.seat_b == null ? m
      : { ...m, wins_a: score?.[0] ?? 0, wins_b: score?.[1] ?? 0, draws: score?.[2] ?? 0, reported: !!score, by: score ? by : null, other: score ? other : null })),
  };
}

/** Milliseconds left on the round clock; below zero once time is up. `endsAt` is in the server's time. */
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
