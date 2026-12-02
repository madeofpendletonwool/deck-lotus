/**
 * Analysis of a cube's event records: who drafted what, what they built and how it did.
 *
 * Built around the ways a plain "average every card's win rate" chart misleads:
 *  - colors are scored by the decks that played them, not by averaging card win rates, so a card
 *    seen in 50 drafts weighs 50 times one seen once;
 *  - a deck can count towards a color in proportion to how much of that color it plays;
 *  - matches between decks sharing a color can be left out of that color (they only pull it to 50%);
 *  - every rate carries a Wilson 95% interval, and card rates are shrunk towards 50% so a 2–0
 *    card doesn't top the list;
 *  - seats with only a pool count for nothing, and seats whose land or key-card count can't be
 *    read are left out of those particular breakdowns.
 *
 * events: [{ id, name, event_date, rounds, seats: [...], matches: [...] }] as the server sends them
 * cards:  { [name]: { colors, type_line, mana_cost, ... } }
 */
import { COLORS, colorsOf, isLand } from './cube.js';

export const COLOR_THRESHOLDS = [1, 2, 3];
export const DEFAULT_PRIOR = 10; // matches' worth of 50% every card rate starts from
const Z = 1.96;

const nameKey = (name) => String(name || '').trim().toLowerCase();
const qty = (list) => list.reduce((s, [, q]) => s + (Number(q) || 0), 0);

/** Wilson score interval for a proportion; `n` may be fractional (weighted counts). */
export function wilson(successes, n, z = Z) {
  if (!n) return { low: 0, high: 1 };
  const p = successes / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/** A win rate pulled towards 50% by `prior` matches' worth of evidence. */
export function shrink(score, n, prior = DEFAULT_PRIOR) {
  return (score + prior * 0.5) / (n + prior);
}

/** Score for one side of a match: 1 for a win, 0.5 for a draw, 0 for a loss. */
function outcomeScore(mine, theirs) {
  return mine > theirs ? 1 : mine < theirs ? 0 : 0.5;
}

const emptyRecord = () => ({ wins: 0, losses: 0, draws: 0, n: 0, score: 0, gameWins: 0, gameLosses: 0 });

function addResult(rec, score, weight = 1, games = null) {
  rec.n += weight;
  rec.score += score * weight;
  if (score === 1) rec.wins += weight;
  else if (score === 0) rec.losses += weight;
  else rec.draws += weight;
  if (games) {
    rec.gameWins += games[0] * weight;
    rec.gameLosses += games[1] * weight;
  }
}

/** Rate and interval for a record. */
export function finish(rec, prior = null) {
  const rate = rec.n ? rec.score / rec.n : null;
  const ci = wilson(rec.score, rec.n);
  return { ...rec, rate, low: ci.low, high: ci.high, adjusted: prior == null ? null : shrink(rec.score, rec.n, prior) };
}

/**
 * A built deck's shape: colored card counts (lands left out), the colors it counts as at
 * `threshold` cards, how dense each color is, its land count and key-card count.
 */
export function deckProfile(seat, cards, { threshold = 2, keyCard = '' } = {}) {
  const counts = Object.fromEntries(COLORS.map((c) => [c, 0]));
  let lands = 0;
  let keyCount = 0;
  const key = nameKey(keyCard);
  for (const [name, q] of seat.main || []) {
    const card = cards[name];
    if (key && nameKey(name) === key) keyCount += q;
    if (!card) continue;
    if (isLand(card)) {
      lands += q;
      continue;
    }
    for (const c of colorsOf(card)) counts[c] += q;
  }
  const colors = COLORS.filter((c) => counts[c] >= threshold);
  const total = colors.reduce((s, c) => s + counts[c], 0);
  const weights = Object.fromEntries(COLORS.map((c) => [c, colors.includes(c) && total ? counts[c] / total : 0]));
  return { counts, colors, weights, lands, keyCount, mainSize: qty(seat.main || []), nColors: colors.length };
}

/**
 * Data-quality flags a pasted deck suggests (the person can override them):
 * a 45-card main deck with no basic lands is a pool, not a deck; a deck with no lands at all
 * was photographed without them; a short deck with none of the key card probably left them out.
 */
export function suggestFlags(main, side, cards, keyCard = '') {
  const size = qty(main);
  const basics = main.filter(([n]) => /^Basic\b/.test(cards[n]?.type_line || '')).length;
  const landCount = main.reduce((s, [n, q]) => s + (cards[n] && isLand(cards[n]) ? q : 0), 0);
  const key = nameKey(keyCard);
  const keyCount = key ? main.reduce((s, [n, q]) => s + (nameKey(n) === key ? q : 0), 0) : 0;
  const built = size > 0 && !(size >= 44 && basics === 0);
  return {
    built,
    lands_known: built && landCount > 0,
    key_known: !key || (built && (keyCount > 0 || size >= 38)),
  };
}

/** Events in a date range and/or a chosen set. */
export function filterEvents(events, { since = '', until = '', ids = null } = {}) {
  return events.filter((e) => {
    if (ids && !ids.has(e.id)) return false;
    const date = e.event_date || '';
    if (since && date && date < since) return false;
    if (until && date && date > until) return false;
    return true;
  });
}

/**
 * Turn events into decks and matches.
 * decks:   one per seat: profile (built seats only), its record, whether it took a trophy
 * matches: one per reported match between two seats (byes left out)
 */
export function buildRecords(events, cards, options = {}) {
  const decks = [];
  const matches = [];
  const quality = { events: events.length, seats: 0, built: 0, poolOnly: 0, landsKnown: 0, keyKnown: 0, withRecord: 0, matches: 0, unreported: 0, byes: 0 };
  for (const event of events) {
    const bySeat = new Map();
    for (const seat of event.seats || []) {
      quality.seats++;
      const d = {
        event, seat,
        built: !!seat.built && (seat.main || []).length > 0,
        profile: null,
        record: emptyRecord(),
        played: 0, byes: 0,
        trophy: false,
      };
      if (d.built) {
        quality.built++;
        d.profile = deckProfile(seat, cards, options);
        if (seat.lands_known) quality.landsKnown++;
        if (seat.key_known) quality.keyKnown++;
      } else quality.poolOnly++;
      bySeat.set(seat.id, d);
      decks.push(d);
    }
    let lastRound = 0;
    for (const m of event.matches || []) {
      lastRound = Math.max(lastRound, m.round);
      const a = bySeat.get(m.seat_a);
      if (!a) continue;
      if (!m.reported) {
        quality.unreported++;
        continue;
      }
      if (m.seat_b == null) {
        quality.byes++;
        a.played++;
        a.byes++;
        continue;
      }
      const b = bySeat.get(m.seat_b);
      if (!b) continue;
      quality.matches++;
      const sa = outcomeScore(m.wins_a, m.wins_b);
      addResult(a.record, sa, 1, [m.wins_a, m.wins_b]);
      addResult(b.record, 1 - sa, 1, [m.wins_b, m.wins_a]);
      a.played++;
      b.played++;
      matches.push({ event, round: m.round, a, b, scoreA: sa, games: [m.wins_a, m.wins_b, m.draws || 0] });
    }
    const rounds = Math.max(event.rounds || 0, lastRound);
    for (const d of bySeat.values()) {
      if (d.record.n) quality.withRecord += d.built ? 1 : 0;
      d.trophy = rounds > 0 && d.played >= rounds && d.record.losses === 0 && d.record.draws === 0 && d.record.n > 0;
    }
  }
  return { decks, matches, quality };
}

const recordLabel = (r) => `${Math.round(r.wins)}–${Math.round(r.losses)}${r.draws ? `–${Math.round(r.draws)}` : ''}`;
export { recordLabel };

/**
 * Win rate per color.
 * mode 'decks': a match counts once for every color the deck plays.
 * mode 'weighted': it counts in proportion to how much of the deck is that color.
 * excludeMirrors: leave a match out of a color when both decks play it (then the opponent's
 * colors must be known, so matches against unbuilt seats drop out).
 * Also the "card average" figure (every card's win rate averaged, each card equal) for contrast.
 */
export function colorWinRates(records, { mode = 'decks', excludeMirrors = false } = {}) {
  const out = Object.fromEntries(COLORS.map((c) => [c, emptyRecord()]));
  const deckCount = Object.fromEntries(COLORS.map((c) => [c, 0]));
  for (const d of records.decks) if (d.profile) for (const c of d.profile.colors) deckCount[c]++;
  for (const m of records.matches) {
    for (const [me, other, score] of [[m.a, m.b, m.scoreA], [m.b, m.a, 1 - m.scoreA]]) {
      if (!me.profile) continue;
      if (excludeMirrors && !other.profile) continue;
      for (const c of me.profile.colors) {
        if (excludeMirrors && other.profile.colors.includes(c)) continue;
        const weight = mode === 'weighted' ? me.profile.weights[c] : 1;
        if (weight > 0) addResult(out[c], score, weight);
      }
    }
  }
  return Object.fromEntries(COLORS.map((c) => [c, { ...finish(out[c]), decks: deckCount[c] }]));
}

/** The flawed-but-familiar figure: each color's cards' win rates averaged, every card equal. */
export function cardAverageByColor(cardRows, cards) {
  const sums = Object.fromEntries(COLORS.map((c) => [c, { total: 0, count: 0 }]));
  for (const row of cardRows) {
    if (!row.n || row.rate == null) continue;
    const card = cards[row.name];
    if (!card || isLand(card)) continue;
    for (const c of colorsOf(card)) {
      sums[c].total += row.rate;
      sums[c].count++;
    }
  }
  return Object.fromEntries(COLORS.map((c) => [c, sums[c].count ? sums[c].total / sums[c].count : null]));
}

/** Matches grouped by a number each deck has (colors played, land count, key-card count). */
export function recordBy(records, keyOf) {
  const groups = new Map();
  for (const d of records.decks) {
    if (!d.profile || !d.record.n) continue;
    const key = keyOf(d);
    if (key == null) continue;
    if (!groups.has(key)) groups.set(key, { key, decks: 0, rec: emptyRecord() });
    const g = groups.get(key);
    g.decks++;
    for (const f of ['wins', 'losses', 'draws', 'n', 'score', 'gameWins', 'gameLosses']) g.rec[f] += d.record[f];
  }
  return [...groups.values()].sort((x, y) => x.key - y.key).map((g) => ({ key: g.key, decks: g.decks, ...finish(g.rec) }));
}

/**
 * Color against color: how decks playing the row color did against decks playing the column
 * color, counting only matches where the row color isn't in the opponent's deck and the column
 * color isn't in the row deck (so each cell is a real clash of the two).
 */
export function colorMatchups(records) {
  const grid = Object.fromEntries(COLORS.map((r) => [r, Object.fromEntries(COLORS.map((c) => [c, emptyRecord()]))]));
  for (const m of records.matches) {
    if (!m.a.profile || !m.b.profile) continue;
    for (const [me, other, score] of [[m.a, m.b, m.scoreA], [m.b, m.a, 1 - m.scoreA]]) {
      for (const r of me.profile.colors) {
        if (other.profile.colors.includes(r)) continue;
        for (const c of other.profile.colors) {
          if (me.profile.colors.includes(c)) continue;
          addResult(grid[r][c], score);
        }
      }
    }
  }
  return Object.fromEntries(COLORS.map((r) => [r, Object.fromEntries(COLORS.map((c) => [c, finish(grid[r][c])]))]));
}

/**
 * Every card that showed up in a built deck or a pool: how often it made the main deck, its
 * match record when main-decked, the trophy decks it was in, and where it was picked.
 */
export function cardStats(records, { prior = DEFAULT_PRIOR, cards = null } = {}) {
  const rows = new Map();
  // Basic lands come with every deck and say nothing about the cube
  const skip = (name) => !!cards && /^Basic\b/.test(cards[name]?.type_line || '');
  const row = (name) => {
    if (!rows.has(name)) rows.set(name, { name, decks: 0, sided: 0, pools: 0, rec: emptyRecord(), trophies: [], pickSum: 0, pickCount: 0, firstPicks: 0 });
    return rows.get(name);
  };
  for (const d of records.decks) {
    const seat = d.seat;
    if (d.built) {
      for (const [name] of seat.main || []) {
        if (skip(name)) continue;
        const r = row(name);
        r.decks++;
        r.pools++;
        for (const f of ['wins', 'losses', 'draws', 'n', 'score', 'gameWins', 'gameLosses']) r.rec[f] += d.record[f];
        if (d.trophy) r.trophies.push(d);
      }
      for (const [name] of seat.side || []) {
        if (skip(name)) continue;
        const r = row(name);
        r.sided++;
        r.pools++;
      }
    }
    const picks = seat.picks || [];
    const perPack = picks.length >= 30 && picks.length % 3 === 0 ? picks.length / 3 : picks.length;
    picks.forEach((name, i) => {
      if (skip(name)) return;
      const r = row(name);
      r.pickSum += (i % perPack) + 1;
      r.pickCount++;
      if (i % perPack === 0) r.firstPicks++;
    });
  }
  return [...rows.values()].map((r) => ({
    name: r.name,
    decks: r.decks,
    sided: r.sided,
    mainRate: r.decks + r.sided ? r.decks / (r.decks + r.sided) : null,
    trophies: r.trophies,
    avgPick: r.pickCount ? r.pickSum / r.pickCount : null,
    pickCount: r.pickCount,
    firstPicks: r.firstPicks,
    ...finish(r.rec, prior),
  }));
}

/**
 * Player ratings: Elo from 1500, K = 32, in event-date then round order, plus lifetime records.
 * Players are matched by name, ignoring case.
 */
export function playerRatings(events, { k = 32 } = {}) {
  const players = new Map();
  const player = (name) => {
    const key = nameKey(name);
    if (!players.has(key)) players.set(key, { name: String(name).trim(), rating: 1500, peak: 1500, rec: emptyRecord(), events: new Set(), trophies: 0 });
    return players.get(key);
  };
  const ordered = [...events].sort((a, b) => String(a.event_date || '').localeCompare(String(b.event_date || '')) || a.id - b.id);
  const records = buildRecords(ordered, {});
  for (const d of records.decks) {
    const p = player(d.seat.player);
    p.name = String(d.seat.player).trim();
    p.events.add(d.event.id);
    if (d.trophy) p.trophies++;
  }
  const sorted = [...records.matches].sort((x, y) => ordered.indexOf(x.event) - ordered.indexOf(y.event) || x.round - y.round);
  for (const m of sorted) {
    const pa = player(m.a.seat.player);
    const pb = player(m.b.seat.player);
    if (pa === pb) continue;
    const expected = 1 / (1 + 10 ** ((pb.rating - pa.rating) / 400));
    const delta = k * (m.scoreA - expected);
    pa.rating += delta;
    pb.rating -= delta;
    pa.peak = Math.max(pa.peak, pa.rating);
    pb.peak = Math.max(pb.peak, pb.rating);
    addResult(pa.rec, m.scoreA, 1, [m.games[0], m.games[1]]);
    addResult(pb.rec, 1 - m.scoreA, 1, [m.games[1], m.games[0]]);
  }
  return [...players.values()]
    .map((p) => ({ name: p.name, rating: p.rating, peak: p.peak, events: p.events.size, trophies: p.trophies, ...finish(p.rec) }))
    .sort((a, b) => b.rating - a.rating || b.n - a.n);
}

/**
 * Per event: how many copies of the key card went in main decks and sideboards, and how many
 * decks had none left over. Only complete when every seat built a deck with a readable count.
 */
export function keyCardByEvent(records, keyCard) {
  const key = nameKey(keyCard);
  if (!key) return [];
  const byEvent = new Map();
  for (const d of records.decks) {
    if (!byEvent.has(d.event.id)) byEvent.set(d.event.id, { event: d.event, main: 0, side: 0, decks: 0, zeroSide: 0, complete: true });
    const e = byEvent.get(d.event.id);
    if (!d.built || !d.seat.key_known) {
      e.complete = false;
      continue;
    }
    const count = (list) => list.reduce((s, [n, q]) => s + (nameKey(n) === key ? q : 0), 0);
    const side = count(d.seat.side || []);
    e.main += count(d.seat.main || []);
    e.side += side;
    e.decks++;
    if (!side) e.zeroSide++;
  }
  return [...byEvent.values()];
}

/** Cards ranked by adjusted win rate, among those main-decked at least `minDecks` times. */
export function topCards(rows, { minDecks = 3, count = 10, worst = false } = {}) {
  return rows
    .filter((r) => r.decks >= minDecks && r.n > 0)
    .sort((a, b) => (worst ? a.adjusted - b.adjusted : b.adjusted - a.adjusted) || b.n - a.n)
    .slice(0, count);
}
