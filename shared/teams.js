/**
 * Team drafts: teams of three, and two teams to a pod of six. They sit alternately, so everybody passes
 * to opponents. Three rounds, in which each player meets each of the three opponents once: nine matches
 * a pod. The tournament around it, and the shape of a match, are in tournament.js.
 *
 * teams: [{ id, name: 'Team A' and so on unless it was given one, seats: [[player id, ...], ...] }]
 *
 * The first two teams are pod 1, the next two pod 2, and so on. A seat lists everybody who has held it:
 * the last one holds it now, and anyone before was substituted. All the matches are there from the
 * start, worked out from the seats: seat_a is always from the pod's first team. One with a result
 * belongs to who played it, and one without to who holds the seats now. So a substitution only changes
 * the seat, and each pod can move on by itself.
 *
 * A match against someone who left (`dropped`) without a substitute is a 2-0 win for the opponent, for
 * as long as it has no result of its own. It isn't stored, so it goes when they come back.
 */
export const TEAM_SIZE = 3;
export const POD_SIZE = 2 * TEAM_SIZE;
export const TEAM_ROUNDS = 3;
/** Match wins that take the pod, whatever else happens in it. */
export const WINS_NEEDED = 5;
/** How far along the other team each round's opponent sits. Round 1 is across the table: seat 1 plays 4. */
const SHIFTS = [1, 2, 0];

export const isTeam = (t) => t.format === 'team';
export const holderOf = (seat) => seat.at(-1);
const other = (team) => (team % 2 ? team - 1 : team + 1);

export const teamName = (t, index) => t.teams[index].name;
/** Was this name made up here? */
export const isDefaultName = (name) => /^Team ([A-Z]|\d+)$/.test(name);
/** The first of 'Team A', 'Team B', ... that isn't taken. A team keeps it when the order changes. */
export function freeName(teams) {
  for (let i = 0; ; i++) {
    const name = `Team ${i < 26 ? String.fromCharCode(65 + i) : i + 1}`;
    if (!teams.some((x) => x.name.toLowerCase() === name.toLowerCase())) return name;
  }
}

/** Where a player sits, or sat: { team, seat: indexes, holds: still theirs, no: the number at the table }. Null: in no team. */
export function seatOf(t, player) {
  let was = null;
  for (const [team, { seats }] of t.teams.entries()) {
    for (const [seat, held] of seats.entries()) {
      if (!held.includes(player)) continue;
      const found = { team, seat, holds: holderOf(held) === player, no: 2 * seat + (team % 2) + 1 };
      if (found.holds) return found;
      was = found;
    }
  }
  return was;
}

/** The indexes of the two teams in each pod: [[0, 1], [2, 3], ...]. The last one can lack an opponent before play. */
export const podTeams = (t) => t.teams.flatMap((_, i) => (i % 2 ? [] : [[i, i + 1].filter((x) => x < t.teams.length)]));
/** A pod's players in seat order, teams alternating: seat 1 first. Null for a seat nobody has yet. */
export const podSeats = (t, pod) => Array.from({ length: POD_SIZE }, (_, i) => holderOf(t.teams[2 * pod + (i % 2)]?.seats[i >> 1] ?? []) ?? null);

/** Players who aren't in a team, and never were. */
export const withoutTeam = (t) => t.players.filter((p) => !seatOf(t, p.id));

/** Well-formed teams out of whatever arrived. Before play a seat is only its holder's, and empty ones go. */
export function cleanTeams(src, ids, playing) {
  const owner = new Map(); // nobody plays for two teams
  const holds = new Set(); // or sits in two places
  const teams = [];
  for (const raw of Array.isArray(src) ? src : []) {
    const id = Number(raw?.id);
    if (!Number.isInteger(id) || id < 1 || teams.some((x) => x.id === id)) continue;
    const seats = [];
    for (const list of (Array.isArray(raw.seats) ? raw.seats : []).slice(0, TEAM_SIZE)) {
      const held = (Array.isArray(list) ? list : [list]).map(Number).filter((p) => ids.has(p) && (owner.get(p) ?? id) === id);
      while (held.length && holds.has(holderOf(held))) held.pop();
      if (!held.length) continue;
      const seat = playing ? held.slice(-20) : [holderOf(held)];
      seat.forEach((p) => owner.set(p, id));
      holds.add(holderOf(seat));
      seats.push(seat);
    }
    const name = String(raw.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (seats.length) teams.push({ id, name: teams.some((x) => x.name.toLowerCase() === name.toLowerCase()) ? '' : name, seats });
  }
  for (const team of teams) team.name ||= freeName(teams);
  return teams;
}
export const canPlay = (teams) => teams.length >= 2 && teams.length % 2 === 0 && teams.every((x) => x.seats.length === TEAM_SIZE);

/** Every match the teams have to play, with the results there are. By round, then by table. */
export function teamMatches(teams, matches) {
  const results = matches.filter((m) => m.reported && m.seat_b != null);
  const out = [];
  for (let round = 1; round <= TEAM_ROUNDS; round++) {
    for (let i = 0; i < (teams.length / 2) * TEAM_SIZE; i++) {
      const pod = Math.floor(i / TEAM_SIZE);
      const seat = i % TEAM_SIZE;
      const a = teams[2 * pod].seats[seat];
      const b = teams[2 * pod + 1].seats[(seat + SHIFTS[round - 1]) % TEAM_SIZE];
      const at = results.findIndex((m) => m.round === round && a.includes(m.seat_a) && b.includes(m.seat_b));
      const [m] = at < 0 ? [{ round, seat_a: holderOf(a), seat_b: holderOf(b), wins_a: 0, wins_b: 0, draws: 0, reported: false, by: null, other: null }] : results.splice(at, 1);
      out.push({ ...m, table: i + 1 }); // the first team stays at its table
    }
  }
  return out;
}

/** 'Ann', 'Ann and Bob', 'Ann, Bob and Cat'. */
export const listNames = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

/** What still has to happen before a team draft can start, in words, or null. */
export function teamProblem(t) {
  const n = t.players.length;
  const spare = n % POD_SIZE;
  if (n < POD_SIZE) return `A team draft needs two teams of three. Add ${POD_SIZE - n} more ${POD_SIZE - n === 1 ? 'player' : 'players'}.`;
  const pods = spare ? ` A pod is six players, so add ${POD_SIZE - spare} more or remove ${spare}.` : '';
  const out = withoutTeam(t);
  if (out.length) {
    const who = out.length > 4 ? `${out.length} players aren't` : `${listNames(out.map((p) => p.name))} ${out.length > 1 ? "aren't" : "isn't"}`;
    return `${who} in a team yet.${pods || ' Put everybody in a team.'}`;
  }
  const small = t.teams.findIndex((x) => x.seats.length < TEAM_SIZE);
  if (small >= 0) return `${teamName(t, small)} has only ${['', 'one player', 'two players'][t.teams[small].seats.length]}. Every team needs three.${pods || ' Move someone there from another team.'}`;
  if (t.teams.length % 2) return `${teamName(t, t.teams.length - 1)} has no team to play against.${pods}`;
  return null;
}

/**
 * The teams with these players put in too, in this order: first where a team is short, then as whole
 * new pods. Whoever is left over stays without a team. `newId()` makes up the id of a team.
 */
export function fillTeams(t, players, newId) {
  const rest = [...players];
  const teams = t.teams.map((x) => ({ ...x, seats: [...x.seats] }));
  const fill = (team) => { while (rest.length && team.seats.length < TEAM_SIZE) team.seats.push([rest.shift()]); };
  teams.forEach(fill);
  while (rest.length >= (teams.length % 2 ? TEAM_SIZE : POD_SIZE)) {
    teams.push({ id: newId(), name: '', seats: [] });
    fill(teams.at(-1));
  }
  return teams;
}

// ---- During play ----------------------------------------------------------------------------

/** 'a' or 'b' when that player gets the match because the other left, 'none' when both did, else null. */
export function walkover(t, m) {
  if (m.reported) return null;
  const [a, b] = [m.seat_a, m.seat_b].map((id) => t.players.find((p) => p.id === id).dropped);
  return a && b ? 'none' : a ? 'b' : b ? 'a' : null;
}
/** Does somebody still have to play this? A disputed match was played. */
export const toPlay = (t, m) => !m.reported && !walkover(t, m);
/** The score a match counts for, or null while it doesn't: not played yet, or disputed. */
export function countedScore(t, m) {
  if (m.reported) return m.other ? null : [m.wins_a, m.wins_b, m.draws];
  return { a: [2, 0, 0], b: [0, 2, 0], none: [0, 0, 0] }[walkover(t, m)] ?? null;
}

const podOf = (m) => Math.ceil(m.table / TEAM_SIZE) - 1;
export const matchesOfPod = (t, pod) => t.matches.filter((m) => podOf(m) === pod);
/** The round a pod is in: the first with a match to play. */
export const podRound = (t, pod) => matchesOfPod(t, pod).find((m) => toPlay(t, m))?.round ?? TEAM_ROUNDS;
/** Can both players begin this match, or is one of them still playing an earlier one? */
export const isReady = (t, m) => toPlay(t, m) && !t.matches.some((x) => x.round < m.round && toPlay(t, x)
  && [x.seat_a, x.seat_b].some((id) => [m.seat_a, m.seat_b].includes(id)));

/**
 * Who a pod goes to, given the match wins and how many of the nine don't count yet: 0 or 1 for the
 * team, 'draw', or null while it's open. A team has it once the other can't catch up. Without draws
 * that is at the fifth win exactly. When draws leave both short of five, more wins is enough, and as
 * many wins each is a drawn pod.
 */
export function podWinner([a, b], open) {
  if (a > b + open) return 0;
  if (b > a + open) return 1;
  return open ? null : 'draw';
}

/**
 * Where a pod stands: { pod, teams: [index, index], wins: [n, n], draws, open: matches that don't count
 * yet, left: those still to play, disputed, winner: a team's index | null, drawn }.
 */
export function podScore(t, pod) {
  const matches = matchesOfPod(t, pod);
  const wins = [0, 0];
  let draws = 0;
  let open = 0;
  for (const m of matches) {
    const s = countedScore(t, m);
    if (!s) open++;
    else if (s[0] === s[1]) draws++;
    else wins[s[0] > s[1] ? 0 : 1]++;
  }
  const result = podWinner(wins, open);
  return {
    pod, teams: [2 * pod, 2 * pod + 1], wins, draws, open, left: matches.filter((m) => toPlay(t, m)).length, disputed: matches.filter((m) => m.other).length,
    winner: typeof result === 'number' ? 2 * pod + result : null, drawn: result === 'draw',
  };
}
export const podScores = (t) => podTeams(t).map((_, pod) => podScore(t, pod));

/** What progress() in tournament.js says, for a team draft. `current` is the round the last pod is in. */
export function teamProgress(t) {
  const disputed = t.matches.filter((m) => m.other).length;
  const open = t.matches.filter((m) => toPlay(t, m));
  return {
    current: t.phase === 'setup' ? 0 : open[0]?.round ?? TEAM_ROUNDS, open: open.length, disputed, unsettled: [], total: TEAM_ROUNDS,
    canPair: false, canFinish: t.phase === 'playing' && !open.length && !disputed,
  };
}

const blank = () => ({ wins: 0, losses: 0, draws: 0, gamePoints: 0, games: 0 });
function count(row, mine, theirs, draws) {
  row[mine > theirs ? 'wins' : mine < theirs ? 'losses' : 'draws']++;
  row.gamePoints += mine * 3 + draws;
  row.games += mine + theirs + draws;
}
/** Sorted by `keys`, each higher first. Rows equal in all of them share a rank. */
function ranked(rows, keys) {
  const diff = (x, y) => keys.map((k) => y[k] - x[k]).find((d) => Math.abs(d) > 1e-9) ?? 0;
  rows.sort(diff);
  rows.forEach((r, i) => { r.rank = i && !diff(rows[i - 1], r) ? rows[i - 1].rank : i + 1; });
  return rows;
}
const gameWinPct = (r) => (r.games ? r.gamePoints / (3 * r.games) : 0);

/**
 * The teams, best first: [{ rank, team: index, pod, podWon: 1 | 0.5 for a drawn pod | 0, result: 'win' |
 * 'loss' | 'draw' | null, wins, losses, draws, gameWinPct }]. By pods, then match wins, then game wins.
 */
export function teamTable(t) {
  const rows = t.teams.map(() => blank());
  for (const m of t.matches) {
    const s = countedScore(t, m);
    if (!s) continue;
    count(rows[2 * podOf(m)], s[0], s[1], s[2]);
    count(rows[2 * podOf(m) + 1], s[1], s[0], s[2]);
  }
  const scores = podScores(t);
  return ranked(rows.map((r, team) => {
    const { winner, drawn } = scores[team >> 1];
    const result = drawn ? 'draw' : winner == null ? null : winner === team ? 'win' : 'loss';
    return { ...r, team, pod: team >> 1, result, podWon: { win: 1, draw: 0.5 }[result] ?? 0, gameWinPct: gameWinPct(r) };
  }), ['podWon', 'wins', 'gameWinPct']);
}

/**
 * Everybody who has been in a team, best record first: [{ rank, id, name, team, holds, dropped,
 * replacedBy: a name | null, wins, losses, draws, gameWinPct }].
 */
export function playerTable(t) {
  const rows = new Map();
  for (const p of t.players) {
    const at = seatOf(t, p.id);
    if (!at) continue;
    const by = at.holds ? null : holderOf(t.teams[at.team].seats[at.seat]);
    rows.set(p.id, { ...blank(), id: p.id, name: p.name, team: at.team, holds: at.holds, dropped: p.dropped, replacedBy: t.players.find((x) => x.id === by)?.name ?? null });
  }
  for (const m of t.matches) {
    const s = countedScore(t, m);
    if (!s || walkover(t, m) === 'none') continue;
    count(rows.get(m.seat_a), s[0], s[1], s[2]);
    count(rows.get(m.seat_b), s[1], s[0], s[2]);
  }
  return ranked([...rows.values()].map((r) => ({ ...r, points: r.wins * 3 + r.draws, gameWinPct: gameWinPct(r) })), ['points', 'gameWinPct']);
}

/** One line for a list of tournaments: { winner } when one pod decided it all, or else { stage }. */
export function teamSummary(t) {
  if (t.phase === 'setup') return { winner: null, stage: null };
  const scores = podScores(t);
  const [first] = scores;
  if (scores.length === 1) {
    if (t.phase === 'done') return { winner: first.winner == null ? null : teamName(t, first.winner), stage: `Drawn ${first.wins.join('-')}` };
    return { winner: null, stage: first.teams.map((x, i) => `${teamName(t, x)} ${first.wins[i]}`).join(', ') };
  }
  if (t.phase !== 'done') return { winner: null, stage: null };
  // Teams in different pods never met, so nobody won it all
  const won = scores.filter((s) => s.winner != null).map((s) => teamName(t, s.winner));
  return { winner: null, stage: won.length ? `Pod winners: ${won.join(', ')}` : 'Every pod drawn' };
}

/** A player's report: always for a match without a score, or else until they have a later one. */
export function canStillReport(t, round, player) {
  const mine = t.matches.filter((m) => [m.seat_a, m.seat_b].includes(player) && m.reported);
  return !mine.some((m) => m.round === round) || !mine.some((m) => m.round > round);
}

/** A result for a match without one, from before a substitution: it belongs to the two who played it. */
export function asPlayed(t, round, x, y) {
  if (!isTeam(t)) return t;
  const [sx, sy] = [seatOf(t, Number(x)), seatOf(t, Number(y))];
  if (!sx || !sy || sx.team !== other(sy.team)) return t;
  const [a, b] = sx.team % 2 ? [Number(y), Number(x)] : [Number(x), Number(y)];
  const [team, pod] = [2 * (sx.team >> 1), sx.team >> 1];
  const held = (index, seat, id) => t.teams[index].seats.some((s) => s.includes(seat) && s.includes(id));
  return {
    ...t,
    matches: t.matches.map((m) => (m.round === Number(round) && podOf(m) === pod && !m.reported && held(team, m.seat_a, a) && held(team + 1, m.seat_b, b)
      ? { ...m, seat_a: a, seat_b: b } : m)),
  };
}

/**
 * Give the seat of `out` to `into`, who is in the tournament already. When that is who held it before,
 * and `out` has no result yet, it takes the substitution back, and `out` leaves the tournament.
 */
export function changeSeat(t, out, into) {
  const { team, seat } = seatOf(t, out);
  const undo = t.teams[team].seats[seat].at(-2) === into && !t.matches.some((m) => m.reported && [m.seat_a, m.seat_b].includes(out));
  const teams = t.teams.map((x, i) => (i !== team ? x : { ...x, seats: x.seats.map((s, j) => (j !== seat ? s : undo ? s.slice(0, -1) : [...s, into])) }));
  const next = { ...t, teams };
  if (undo) return seatOf(next, out) ? next : { ...next, players: t.players.filter((p) => p.id !== out) };
  return { ...next, players: t.players.map((p) => (p.id === into ? { ...p, dropped: false } : p)) };
}
