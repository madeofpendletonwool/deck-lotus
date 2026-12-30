/**
 * Single elimination. A bracket is only its players in seed order; everything else follows from that
 * and the results: who meets whom, the byes, the tables. So a match appears as soon as both its players
 * are known, a corrected result moves the right player on, and every device sees the same bracket.
 *
 * It lives in a tournament (tournament.js) as playoff: { from, seeds: [player id, best first] }. Its
 * matches are among the tournament's own, from round `from` on.
 */

export const bracketRounds = (players) => Math.ceil(Math.log2(Math.max(2, players)));

/** Seeds from top to bottom of the bracket, so that 1 and 2 can only meet in the final: 1 8 4 5 2 7 3 6. */
export function seedOrder(size) {
  let order = [1];
  while (order.length < size) order = order.flatMap((s) => [s, order.length * 2 + 1 - s]);
  return order;
}

const isDraw = (s) => s[0] === s[1];

/** The stored match between a and b in this round, a's side first, or a new one without a result. */
function matchFor(matches, round, table, a, b) {
  const m = matches.find((x) => x.round === round && x.seat_b != null && ((x.seat_a === a && x.seat_b === b) || (x.seat_a === b && x.seat_b === a)));
  const fresh = { round, table, seat_a: a, seat_b: b, wins_a: 0, wins_b: 0, draws: 0, reported: false, by: null, other: null };
  if (!m?.reported || m.wins_a === m.wins_b) return fresh; // there are no draws here
  const other = m.other && !isDraw(m.other.score) ? m.other : null;
  if (m.seat_a === a) return { ...fresh, wins_a: m.wins_a, wins_b: m.wins_b, draws: m.draws, reported: true, by: m.by, other };
  const turned = { a: 'b', b: 'a' };
  const turn = (by) => turned[by] ?? by;
  return {
    ...fresh, wins_a: m.wins_b, wins_b: m.wins_a, draws: m.draws, reported: true, by: turn(m.by),
    other: other && { score: [other.score[1], other.score[0], other.score[2]], by: turn(other.by) },
  };
}

/**
 * The bracket as [round][place]: { round, table, a, b, match, winner, walkover, feeders }.
 * a and b are player ids: b is null for a bye, and both can be undefined while nobody is known yet.
 * `match` is there once both are known, `winner` once it's decided. Someone who dropped out loses a
 * match without a result (`walkover`). `feeders`: the tables the two players come from, null for one
 * who didn't have to play.
 */
export function bracketOf({ players, playoff, matches }) {
  const { from, seeds } = playoff;
  const total = bracketRounds(seeds.length);
  const dropped = new Set(players.filter((p) => p.dropped).map((p) => p.id));
  const seedOf = new Map(seeds.map((id, i) => [id, i]));
  const order = seedOrder(2 ** total).map((s) => seeds[s - 1] ?? null);
  const rounds = [];
  let tables = 0;
  for (let r = 0; r < total; r++) {
    const before = rounds[r - 1];
    rounds.push(Array.from({ length: 2 ** (total - 1 - r) }, (_, i) => {
      const round = from + r;
      const pair = before ? [before[2 * i], before[2 * i + 1]] : null;
      const [a, b] = pair ? pair.map((x) => x.winner ?? undefined) : [order[2 * i], order[2 * i + 1]];
      if (b === null) return { round, table: null, a, b, winner: a, walkover: false, feeders: [null, null], match: { round, table: null, seat_a: a, seat_b: null, wins_a: 2, wins_b: 0, draws: 0, reported: true, by: null, other: null } };
      // The winners stay at one of the tables they just played at, so it is always free
      const feeders = pair ? pair.map((x) => x.table) : [null, null];
      const free = feeders.filter((x) => x != null);
      const table = free.length ? Math.min(...free) : ++tables;
      const slot = { round, table, a, b, match: null, winner: null, walkover: false, feeders };
      if (a === undefined || b === undefined) return slot;
      const match = matchFor(matches, round, table, a, b);
      const [goneA, goneB] = [dropped.has(a), dropped.has(b)];
      slot.match = match;
      if (match.other) return slot;
      if (match.reported) slot.winner = match.wins_a > match.wins_b ? a : b;
      else if (goneA !== goneB) Object.assign(slot, { winner: goneA ? b : a, walkover: true });
      // Both left: one of them goes on in name only, and whoever they'd meet is through
      else if (goneA && r < total - 1) Object.assign(slot, { winner: seedOf.get(a) < seedOf.get(b) ? a : b, walkover: true });
      return slot;
    }));
  }
  return rounds;
}

/**
 * Who finished where in the bracket: Map of player id -> { from, to, round }. Players who lost in the
 * same round share their places. Those still in it aren't there.
 */
export function bracketPlaces(rounds) {
  const places = new Map();
  for (const slots of rounds) {
    const losers = slots.filter((s) => s.b !== null).length;
    for (const s of slots) {
      if (s.winner == null || s.b === null) continue;
      places.set(s.winner === s.a ? s.b : s.a, { from: slots.length + 1, to: slots.length + losers, round: s.round });
    }
  }
  const [final] = rounds.at(-1);
  if (final.winner != null) places.set(final.winner, { from: 1, to: 1, round: null });
  return places;
}
