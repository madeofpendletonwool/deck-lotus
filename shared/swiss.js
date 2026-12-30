/**
 * Swiss rounds for a cube night: standings with the usual tiebreakers and next-round pairings.
 * Shared by the server (which stores pairings) and the client (which shows standings).
 *
 * seats:   [{ id, seat, player, dropped, missed }]  missed: rounds lost by not being there yet (optional)
 * matches: [{ round, seat_a, seat_b (null for a bye), wins_a, wins_b, draws, reported }]
 */

const POINTS = { win: 3, draw: 1, loss: 0 };
const FLOOR = 1 / 3; // tiebreak percentages never go below a third

/** The outcome of a reported match for one side: 'win' | 'loss' | 'draw', or null if unplayed. */
export function matchOutcome(match, seatId) {
  if (!match.reported) return null;
  if (match.seat_b == null) return match.seat_a === seatId ? 'win' : null;
  const mine = match.seat_a === seatId ? match.wins_a : match.seat_b === seatId ? match.wins_b : null;
  if (mine == null) return null;
  const theirs = match.seat_a === seatId ? match.wins_b : match.wins_a;
  return mine > theirs ? 'win' : mine < theirs ? 'loss' : 'draw';
}

/**
 * Standings, best first. Byes count as a 2–0 win but not as an opponent for tiebreaks.
 * Ties break on opponents' match-win %, then game-win %, then opponents' game-win %.
 * A missed round is a 0-2 loss in someone's own record. Their opponents' tiebreaks leave it out.
 */
export function standings(seats, matches) {
  const missed = new Map(seats.map((s) => [s.id, s.missed || 0]));
  const rows = new Map(seats.map((s) => [s.id, {
    id: s.id, seat: s.seat, player: s.player, dropped: !!s.dropped,
    points: 0, wins: 0, losses: s.missed || 0, draws: 0, played: 0, byes: 0,
    gameWins: 0, gamesPlayed: 0, gamePoints: 0, opponents: [],
  }]));
  for (const m of matches) {
    if (!m.reported) continue;
    const a = rows.get(m.seat_a);
    if (!a) continue;
    if (m.seat_b == null) {
      a.points += POINTS.win; a.wins++; a.played++; a.byes++;
      a.gameWins += 2; a.gamesPlayed += 2; a.gamePoints += 6;
      continue;
    }
    const b = rows.get(m.seat_b);
    if (!b) continue;
    const draws = m.draws || 0;
    const games = (m.wins_a || 0) + (m.wins_b || 0) + draws;
    for (const [me, other, mine, theirs] of [[a, b, m.wins_a || 0, m.wins_b || 0], [b, a, m.wins_b || 0, m.wins_a || 0]]) {
      const outcome = mine > theirs ? 'win' : mine < theirs ? 'loss' : 'draw';
      me.points += POINTS[outcome];
      me[outcome === 'win' ? 'wins' : outcome === 'loss' ? 'losses' : 'draws']++;
      me.played++;
      me.gameWins += mine;
      me.gamesPlayed += games;
      me.gamePoints += mine * 3 + draws;
      me.opponents.push(other.id);
    }
  }
  const pct = (points, count) => (count ? Math.max(FLOOR, points / (3 * count)) : FLOOR);
  const mwp = (r) => pct(r.points, r.played);
  const gwp = (r) => pct(r.gamePoints, r.gamesPlayed);
  const avg = (ids, f) => (ids.length ? ids.reduce((s, id) => s + f(rows.get(id)), 0) / ids.length : 0);
  const list = [...rows.values()].map((r) => ({
    ...r,
    matchWinPct: pct(r.points, r.played + missed.get(r.id)),
    gameWinPct: pct(r.gamePoints, r.gamesPlayed + 2 * missed.get(r.id)),
    oppMatchWinPct: avg(r.opponents, mwp),
    oppGameWinPct: avg(r.opponents, gwp),
  }));
  list.sort((x, y) => y.points - x.points
    || y.oppMatchWinPct - x.oppMatchWinPct
    || y.gameWinPct - x.gameWinPct
    || y.oppGameWinPct - x.oppGameWinPct
    || x.seat - y.seat);
  list.forEach((r, i) => { r.rank = i + 1; });
  return list;
}

/** The round the next pairing would be, and whether the current one is still being played. */
export function roundStatus(matches) {
  const current = matches.reduce((m, x) => Math.max(m, x.round), 0);
  const open = matches.filter((m) => m.round === current && !m.reported).length;
  return { current, open, next: current + 1 };
}

/**
 * Pairings for the next round: [{ a: seatId, b: seatId | null }].
 * Round one pairs across the table (seat 1 plays seat 5 of 8), as cube drafts usually do, so
 * nobody plays the neighbours they passed to. Later rounds pair by standings, avoiding rematches
 * where possible. With an odd count, the lowest-ranked player who hasn't had a bye gets one.
 */
export function pairNextRound(seats, matches) {
  const active = seats.filter((s) => !s.dropped);
  if (active.length < 2) throw new Error('At least two players are needed to pair a round');
  const played = new Set();
  const hadBye = new Set();
  for (const m of matches) {
    if (m.seat_b == null) hadBye.add(m.seat_a);
    else {
      played.add(`${m.seat_a}:${m.seat_b}`);
      played.add(`${m.seat_b}:${m.seat_a}`);
    }
  }

  const { current } = roundStatus(matches);
  let order;
  if (current === 0) {
    const bySeat = [...active].sort((x, y) => x.seat - y.seat);
    const half = Math.floor(bySeat.length / 2);
    const pairs = [];
    for (let i = 0; i < half; i++) pairs.push({ a: bySeat[i].id, b: bySeat[i + half].id });
    if (bySeat.length % 2) pairs.push({ a: bySeat[bySeat.length - 1].id, b: null });
    return pairs;
  }

  const activeIds = new Set(active.map((s) => s.id));
  order = standings(seats, matches).filter((r) => activeIds.has(r.id)).map((r) => r.id);

  let bye = null;
  if (order.length % 2) {
    bye = [...order].reverse().find((id) => !hadBye.has(id)) ?? order[order.length - 1];
    order = order.filter((id) => id !== bye);
  }

  // Pair top-down, backtracking to avoid rematches; give up on that after a budget
  let budget = 20000;
  const solve = (remaining, allowRematch) => {
    if (!remaining.length) return [];
    if (--budget < 0) return null;
    const [first, ...rest] = remaining;
    for (let i = 0; i < rest.length; i++) {
      const other = rest[i];
      if (!allowRematch && played.has(`${first}:${other}`)) continue;
      const tail = solve(rest.filter((_, j) => j !== i), allowRematch);
      if (tail) return [{ a: first, b: other }, ...tail];
    }
    return null;
  };
  let pairs = solve(order, false);
  if (!pairs) {
    budget = 20000;
    pairs = solve(order, true);
  }
  if (bye != null) pairs.push({ a: bye, b: null });
  return pairs;
}
