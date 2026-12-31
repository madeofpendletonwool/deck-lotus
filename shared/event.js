/**
 * An event: several drafts, one after another or at once, with one list of players. Each draft is an
 * ordinary tournament (tournament.js) that keeps its own rules, player ids and matches. What ties them
 * together is the event's list: `who` says which person on it each of a draft's players is.
 *
 * draft: { id, data: a tournament, who: { [player id]: person id }, counts: in the overall standings,
 *          startsAt: ms | null }
 * people: [{ id, name, gone: they went home }]
 */
import { bracketOf } from './bracket.js';
import { countedScore, isTeam, seatOf, toPlay, walkover } from './teams.js';
import { inBracket, placesOf, progress, swissMatches, missedRounds } from './tournament.js';

export const MAX_PEOPLE = 500;
export const MAX_DRAFTS = 60;
export const MAX_CUBES = 60;

export const cleanName = (v, max = 40) => String(v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, max).trim();
/** Two names that are the same to the event, and to a tournament. */
export const nameKey = (v) => cleanName(v).toLowerCase();

// ---- Overall standings ----------------------------------------------------------------------

/**
 * What a draft adds to the overall standings: [{ a, b: null when there was nobody to play, score:
 * [a's wins, b's, draws] }] by player id, and `lost`: rounds someone missed or a match they left.
 *
 * Every decided match counts, with three exceptions. A playoff doesn't: only some get to play it, and it
 * decides that draft. Neither does a match with two different scores, until it's settled, nor one that
 * both players left. A bye counts as a win, also at the start of a bracket.
 */
export function countedMatches(t) {
  const matches = [];
  const lost = [];
  const won = (a, loser = null) => {
    matches.push({ a, b: null, score: [2, 0, 0] });
    if (loser != null) lost.push(loser);
  };
  if (isTeam(t)) {
    for (const m of t.matches) {
      const gone = walkover(t, m);
      if (gone === 'a') won(m.seat_a, m.seat_b);
      else if (gone === 'b') won(m.seat_b, m.seat_a);
      else if (!gone && countedScore(t, m)) matches.push({ a: m.seat_a, b: m.seat_b, score: countedScore(t, m) });
    }
    return { matches, lost };
  }
  if (t.format === 'single') {
    for (const s of t.playoff ? bracketOf(t).flat() : []) {
      if (s.winner == null) continue;
      if (s.b === null) won(s.a);
      else if (s.walkover) won(s.winner, s.winner === s.a ? s.b : s.a);
      else matches.push({ a: s.a, b: s.b, score: [s.match.wins_a, s.match.wins_b, s.match.draws] });
    }
    return { matches, lost };
  }
  for (const m of swissMatches(t)) {
    if (!m.reported || m.other) continue;
    if (m.seat_b == null) won(m.seat_a);
    else matches.push({ a: m.seat_a, b: m.seat_b, score: [m.wins_a, m.wins_b, m.draws] });
  }
  for (const p of t.players) if (p.late?.losses) for (let i = missedRounds(t, p); i > 0; i--) lost.push(p.id);
  return { matches, lost };
}

const FLOOR = 1 / 3; // as in a tournament's own standings

/**
 * Everybody's record over all the drafts that count, best first: [{ rank, id, name, gone, drafts, points,
 * wins, losses, draws, matchWinPct, oppMatchWinPct, gameWinPct }].
 *
 * By match points. With the same points, whoever needed fewer matches for them is ahead (that is what the
 * match-win percentage says), then whoever met the stronger opponents, then the better game score. People
 * who are level in all of that share a place.
 */
export function overallStandings(drafts, people) {
  const rows = new Map(people.map((p) => [p.id, {
    id: p.id, name: p.name, gone: !!p.gone, drafts: 0, points: 0, wins: 0, losses: 0, draws: 0, gamePoints: 0, games: 0, opponents: [],
  }]));
  const add = (row, [mine, theirs, draws]) => {
    row[mine > theirs ? 'wins' : mine < theirs ? 'losses' : 'draws']++;
    row.points += mine > theirs ? 3 : mine < theirs ? 0 : 1;
    row.gamePoints += 3 * mine + draws;
    row.games += mine + theirs + draws;
  };
  for (const { data, who, counts } of drafts) {
    if (!counts || data.phase === 'setup') continue;
    const row = (player) => rows.get(who[player]);
    for (const p of data.players) if (row(p.id) && !(isTeam(data) && !seatOf(data, p.id))) row(p.id).drafts++;
    const { matches, lost } = countedMatches(data);
    for (const { a, b, score } of matches) {
      const [x, y] = [row(a), b == null ? null : row(b)];
      if (x) add(x, score);
      if (y) add(y, [score[1], score[0], score[2]]);
      if (x && y) {
        x.opponents.push(y);
        y.opponents.push(x);
      }
    }
    for (const player of lost) if (row(player)) add(row(player), [0, 2, 0]);
  }
  const pct = (points, most) => (most ? Math.max(FLOOR, points / (3 * most)) : FLOOR);
  const list = [...rows.values()].filter((r) => r.drafts);
  for (const r of list) r.matchWinPct = pct(r.points, r.wins + r.losses + r.draws);
  for (const r of list) {
    r.gameWinPct = pct(r.gamePoints, r.games);
    r.oppMatchWinPct = r.opponents.length ? r.opponents.reduce((sum, o) => sum + o.matchWinPct, 0) / r.opponents.length : 0;
  }
  const diff = (x, y) => ['points', 'matchWinPct', 'oppMatchWinPct', 'gameWinPct'].map((k) => y[k] - x[k]).find((d) => Math.abs(d) > 1e-9) ?? 0;
  list.sort((x, y) => diff(x, y) || x.name.localeCompare(y.name));
  return list.map(({ opponents, gamePoints, games, ...r }, i, all) => {
    const before = all[i - 1];
    r.rank = before && !diff(before, r) ? before.rank : i + 1;
    all[i].rank = r.rank;
    return r;
  });
}

// ---- What is on -----------------------------------------------------------------------------

/** Drafts in the order they're played: { now, next, later, done }. `next` is what starts first of what is still to come. */
export function scheduleOf(drafts) {
  const at = (d) => d.startsAt ?? Infinity;
  const sorted = [...drafts].sort((x, y) => (at(x) === at(y) ? 0 : at(x) - at(y)) || x.id - y.id);
  const phase = (p) => sorted.filter((d) => d.data.phase === p);
  const waiting = phase('setup');
  const first = waiting[0] && at(waiting[0]);
  return { now: phase('playing'), next: waiting.filter((d) => at(d) === first), later: waiting.filter((d) => at(d) !== first), done: phase('done').reverse() };
}

/** The ids of a draft's players who still have something to play there. */
export function stillPlaying(t) {
  if (t.phase !== 'playing') return [];
  const active = t.players.filter((p) => !p.dropped);
  if (isTeam(t)) return active.filter((p) => t.matches.some((m) => toPlay(t, m) && [m.seat_a, m.seat_b].includes(p.id))).map((p) => p.id);
  if (progress(t).canFinish && (t.playoff || (progress(t).current >= progress(t).total && !t.topCut))) return [];
  if (inBracket(t)) {
    const open = new Set(placesOf(t).filter((p) => p.from == null).map((p) => p.id));
    return active.filter((p) => open.has(p.id)).map((p) => p.id);
  }
  return active.map((p) => p.id);
}

/** People who are playing in a draft other than `except`: Map of person id -> that draft. */
export function busyElsewhere(drafts, except = null) {
  const busy = new Map();
  for (const d of drafts) if (d.id !== except) for (const player of stillPlaying(d.data)) busy.set(d.who[player], d);
  return busy;
}

// ---- Bringing a tournament in ---------------------------------------------------------------

const bare = (v) => nameKey(v).normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/ +/g, ' ').trim();

/**
 * Who a tournament's players are on the event's list: [{ player, name, person: id | null, maybe: id | null }].
 * The same name is the same person. A name that only looks like it ('Sam' and 'Sam K') isn't filled in:
 * `maybe` is for asking.
 */
export function proposeMatches(players, people) {
  const taken = new Set();
  const rows = players.map((p) => {
    const same = people.find((x) => nameKey(x.name) === nameKey(p.name));
    if (same) taken.add(same.id);
    return { player: p.id, name: p.name, person: same?.id ?? null, maybe: null };
  });
  for (const row of rows) {
    if (row.person != null) continue;
    const mine = bare(row.name);
    const near = people.filter((x) => {
      const theirs = bare(x.name);
      return !taken.has(x.id) && mine && theirs && (mine === theirs || mine.startsWith(`${theirs} `) || theirs.startsWith(`${mine} `));
    });
    if (near.length === 1) row.maybe = near[0].id;
  }
  return rows;
}

/**
 * What is wrong with who the organizer says the players are, in words, or null. `who`: [{ player, person:
 * id | null for someone new, name: what a new person is called }].
 */
export function matchProblem(who, players, people) {
  const known = new Map(people.map((p) => [p.id, p]));
  const names = new Map(people.map((p) => [nameKey(p.name), p.id]));
  const used = new Map();
  for (const p of players) {
    const row = who.find((w) => w.player === p.id);
    if (!row) return `Say who ${p.name} is`;
    if (row.person != null) {
      if (!known.has(row.person)) return "Someone on that list isn't at the event any more";
      if (used.has(row.person)) return `${used.get(row.person)} and ${p.name} can't both be ${known.get(row.person).name}`;
      used.set(row.person, p.name);
      continue;
    }
    const name = cleanName(row.name ?? p.name);
    if (!name) return 'A player needs a name';
    if (names.has(nameKey(name))) return `There is already a ${name} at the event. Say it's the same person, or give this one another name`;
    names.set(nameKey(name), null);
  }
  return null;
}
