/**
 * Play log statistics: how a deck does, by version, turn order, pod size, opponent and color,
 * plus the cross-deck leaderboard and playgroup records. Shared by the server and the client.
 *
 * Every rate is a Wilson-interval record from shared/winRates.js. Multiplayer games need care:
 * in a four-player pod you win a quarter of the time by chance, so each record also carries its
 * `par`, the average of 1 / players over its games, and "doing better" means clearing par, not 50%.
 *
 * games: [{ id, deck_id, version_id, played_at, format, result, players, seat, opponents: [{ name,
 *          deck, colors }], mulligans, turns, how, tags: [], mvp_cards: [], weak_cards: [],
 *          source ('manual' | 'counter'), duration_seconds, match_id, game_number }]
 */
import { emptyRecord, addResult, finish, shrink } from './winRates.js';

export const RESULTS = ['win', 'loss', 'draw'];
export const DUSTY_DAYS = 60;

/** How a game was won or lost. Commander damage and alt wins are what Commander players track. */
export const GAME_TAGS = [
  { id: 'combat', label: 'Combat' },
  { id: 'combo', label: 'Combo' },
  { id: 'commander-damage', label: 'Commander damage' },
  { id: 'alt-win', label: 'Alt win' },
  { id: 'drain', label: 'Burn / drain' },
  { id: 'poison', label: 'Poison' },
  { id: 'mill', label: 'Mill' },
  { id: 'concede', label: 'Concede' },
  { id: 'screw', label: 'Mana screw' },
  { id: 'flood', label: 'Flood' },
  { id: 'time', label: 'Time' },
];
export const GAME_TAG_IDS = new Set(GAME_TAGS.map((t) => t.id));

const COLORS = ['W', 'U', 'B', 'R', 'G'];

export const resultScore = (result) => (result === 'win' ? 1 : result === 'loss' ? 0 : 0.5);
/** The chance of winning a game with this many players by luck alone. */
export const parOf = (players) => 1 / Math.max(2, Number(players) || 2);
export const nameKey = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();

/** SQLite timestamps are UTC with no zone marker. */
export function parseTime(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const s = String(value);
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}${s.length <= 10 ? 'T00:00:00' : ''}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A finished record of some games, with par and a rate shrunk towards par for ranking. */
export function recordOf(games, { prior = 5 } = {}) {
  const rec = emptyRecord();
  let parSum = 0;
  for (const g of games) {
    addResult(rec, resultScore(g.result));
    parSum += parOf(g.players);
  }
  const out = finish(rec);
  out.par = games.length ? parSum / games.length : 0.5;
  out.adjusted = games.length ? shrink(rec.score, rec.n, prior, out.par) : null;
  // Better or worse than chance: the whole interval clears par, or sits under it
  out.verdict = !games.length ? null : out.low > out.par ? 'above' : out.high < out.par ? 'below' : 'even';
  return out;
}

/**
 * Games grouped by a key. keyOf returns a key, a list of keys (the game counts once for each), or
 * null to leave the game out. Groups come back largest first unless `order` says otherwise.
 */
export function groupBy(games, keyOf, { label = (k) => String(k), order = null } = {}) {
  const groups = new Map();
  for (const g of games) {
    let keys = keyOf(g);
    if (keys == null) continue;
    if (!Array.isArray(keys)) keys = [keys];
    for (const key of new Set(keys)) {
      if (key == null || key === '') continue;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(g);
    }
  }
  const rows = [...groups].map(([key, list]) => ({ key, label: label(key, list), games: list.length, ...recordOf(list) }));
  rows.sort(order || ((a, b) => b.games - a.games || String(a.label).localeCompare(String(b.label))));
  return rows;
}

/** An opponent's deck as a display name: the commander or archetype they wrote down. */
function opponentDecks(g) {
  const seen = new Map();
  for (const o of g.opponents || []) {
    const deck = String(o?.deck || '').trim();
    if (deck) seen.set(nameKey(deck), deck);
  }
  return [...seen.values()];
}

function opponentColors(g) {
  const colors = new Set();
  for (const o of g.opponents || []) for (const c of String(o?.colors || '').toUpperCase()) if (COLORS.includes(c)) colors.add(c);
  return [...colors];
}

/** Names on a list of games' card lists, most mentioned first: [{ name, count, wins }] */
function tally(games, field) {
  const counts = new Map();
  for (const g of games) {
    for (const raw of new Set((g[field] || []).map((n) => String(n).trim()).filter(Boolean))) {
      const key = nameKey(raw);
      if (!counts.has(key)) counts.set(key, { name: raw, count: 0, wins: 0 });
      const c = counts.get(key);
      c.count++;
      if (g.result === 'win') c.wins++;
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Has the newest version with games done better than the one before it? Only "clearly" when the
 * two intervals don't overlap; otherwise it's a lean, or nothing to say yet.
 */
export function versionVerdict(byVersion) {
  const played = byVersion.filter((v) => v.id != null && v.games > 0);
  if (played.length < 2) return null;
  const [latest, previous] = played; // newest first
  const diff = (latest.rate - latest.par) - (previous.rate - previous.par);
  const clear = latest.low > previous.high || latest.high < previous.low;
  const thin = latest.games < 5 || previous.games < 5;
  return { latest, previous, diff, clear, thin, direction: Math.abs(diff) < 0.02 ? 'same' : diff > 0 ? 'better' : 'worse' };
}

/** Everything the deck's Stats tab shows. versions: the deck's saved versions, newest first. */
export function deckPlayStats(games, versions = []) {
  const list = games || [];
  const overall = recordOf(list);
  const versionById = new Map(versions.map((v) => [v.id, v]));

  // By version, newest first; games logged against a list no version matches are "unsaved"
  const byVersion = groupBy(list, (g) => (g.version_id != null && versionById.has(g.version_id) ? g.version_id : 'none'), {
    label: (k) => (k === 'none' ? 'No saved version' : versionById.get(k)?.name || 'Version'),
  }).map((row) => ({ ...row, id: row.key === 'none' ? null : row.key, created_at: versionById.get(row.key)?.created_at || null }));
  const order = new Map(versions.map((v, i) => [v.id, i]));
  byVersion.sort((a, b) => (a.id == null) - (b.id == null) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

  const bySeat = groupBy(list, (g) => (g.seat ? g.seat : null), { label: (k) => ordinal(k), order: (a, b) => a.key - b.key });
  const byPlayers = groupBy(list, (g) => Math.max(2, Number(g.players) || 2), { label: (k) => `${k} players`, order: (a, b) => a.key - b.key });
  const byOpponent = groupBy(list, (g) => opponentDecks(g).map(nameKey), {
    label: (k, games) => opponentDecks(games[0]).find((d) => nameKey(d) === k) || k,
  });
  const byColor = groupBy(list, opponentColors, { order: (a, b) => COLORS.indexOf(a.key) - COLORS.indexOf(b.key) });
  const byFormat = groupBy(list, (g) => g.format || null);

  // Mulligans: only games where the count was written down
  const known = list.filter((g) => g.mulligans != null && g.mulligans !== '');
  const mulled = known.filter((g) => Number(g.mulligans) > 0);
  const mulligan = {
    known: known.length,
    mulliganed: mulled.length,
    rate: known.length ? mulled.length / known.length : null,
    after: recordOf(mulled),
    without: recordOf(known.filter((g) => Number(g.mulligans) === 0)),
  };

  const avgTurn = (result) => {
    const t = list.filter((g) => g.result === result && Number(g.turns) > 0).map((g) => Number(g.turns));
    return t.length ? t.reduce((s, x) => s + x, 0) / t.length : null;
  };
  const tagCounts = (result) => {
    const counts = new Map();
    for (const g of list) if (g.result === result) for (const t of new Set(g.tags || [])) counts.set(t, (counts.get(t) || 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
  };

  return {
    overall,
    games: list.length,
    byVersion,
    verdict: versionVerdict(byVersion),
    bySeat,
    byPlayers,
    byOpponent,
    byColor,
    byFormat,
    mulligan,
    turns: { win: avgTurn('win'), loss: avgTurn('loss') },
    winTags: tagCounts('win'),
    lossTags: tagCounts('loss'),
    mvp: tally(list, 'mvp_cards'),
    weak: tally(list, 'weak_cards'),
    length: gameLength(list),
    matches: matchRecord(list),
    fromCounter: list.filter((g) => g.source === 'counter').length,
    byDigital: groupBy(list, (g) => digitalOpponent(g) || null),
  };
}

/** Whether a game was played in a digital client rather than with cards. */
export const isDigital = (g) => g.source === 'phase';

export const GAME_KINDS = ['paper', 'digital', 'all'];

/** The games of one kind. Paper is what a record means unless somebody asks for more. */
export function gamesOfKind(games, kind = 'paper') {
  const list = games || [];
  if (kind === 'all') return list;
  return list.filter((g) => isDigital(g) === (kind === 'digital'));
}

/** Who sat across the table in a digital game: "AI", "AI, Hard" or "Online"; '' when not known or on paper. */
export function digitalOpponent(g) {
  if (!isDigital(g) || g.vs_ai == null) return '';
  return g.vs_ai ? ['AI', g.ai_difficulty].filter(Boolean).join(', ') : 'Online';
}

/**
 * How long games take, from games with a recorded length (the life counter records it):
 * { games, avg, win, loss } in seconds, null where there's nothing to average.
 */
export function gameLength(games) {
  const timed = (games || []).filter((g) => Number(g.duration_seconds) > 0);
  const avg = (list) => (list.length ? list.reduce((s, g) => s + Number(g.duration_seconds), 0) / list.length : null);
  return {
    games: timed.length,
    avg: avg(timed),
    win: avg(timed.filter((g) => g.result === 'win')),
    loss: avg(timed.filter((g) => g.result === 'loss')),
  };
}

/**
 * Best-of-three matches, from games that share a match_id: a match is won at two game wins,
 * lost at two losses, and otherwise unfinished (draws, or games that weren't all logged).
 */
export function matchRecord(games) {
  const byMatch = new Map();
  for (const g of games || []) {
    if (!g.match_id) continue;
    if (!byMatch.has(g.match_id)) byMatch.set(g.match_id, []);
    byMatch.get(g.match_id).push(g);
  }
  const out = { matches: byMatch.size, won: 0, lost: 0, unfinished: 0, games: 0 };
  for (const list of byMatch.values()) {
    out.games += list.length;
    const wins = list.filter((g) => g.result === 'win').length;
    const losses = list.filter((g) => g.result === 'loss').length;
    if (wins >= 2 && wins > losses) out.won++;
    else if (losses >= 2 && losses > wins) out.lost++;
    else out.unfinished++;
  }
  return out;
}

/** "34 min", "1 h 5 min" */
export function durationLabel(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '–';
  if (Number(seconds) < 60) return '<1 min';
  const m = Math.round(Number(seconds) / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

export function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

/**
 * The "My decks" leaderboard: every deck with its record, games, last played and whether it's
 * gathering dust (no game in DUSTY_DAYS). Decks with no games at all are listed as unlogged.
 */
export function leaderboard(decks, games, { now = new Date(), dustyDays = DUSTY_DAYS } = {}) {
  const byDeck = new Map();
  for (const g of games || []) {
    if (!byDeck.has(g.deck_id)) byDeck.set(g.deck_id, []);
    byDeck.get(g.deck_id).push(g);
  }
  const cutoff = now.getTime() - dustyDays * 86400000;
  return (decks || []).map((deck) => {
    const list = byDeck.get(deck.id) || [];
    let last = null;
    for (const g of list) {
      const t = parseTime(g.played_at);
      if (t && (!last || t > last)) last = t;
    }
    return {
      deck,
      games: list.length,
      ...recordOf(list),
      lastPlayed: last,
      daysSince: last ? Math.floor((now.getTime() - last.getTime()) / 86400000) : null,
      dusty: !!last && last.getTime() < cutoff,
      unlogged: list.length === 0,
    };
  });
}

/**
 * The people you play against: for each opponent (by player name), how many games you've had
 * with them at the table, your record in those games, the decks they brought and when you last met.
 */
export function playgroup(games) {
  const people = new Map();
  for (const g of games || []) {
    const names = new Map();
    for (const o of g.opponents || []) {
      const name = String(o?.name || '').trim();
      if (name && !names.has(nameKey(name))) names.set(nameKey(name), { name, deck: String(o?.deck || '').trim() });
    }
    for (const [key, { name, deck }] of names) {
      if (!people.has(key)) people.set(key, { name, games: [], decks: new Map(), last: null });
      const p = people.get(key);
      p.games.push(g);
      if (deck) {
        const d = p.decks.get(nameKey(deck)) || { name: deck, count: 0 };
        d.count++;
        p.decks.set(nameKey(deck), d);
      }
      const t = parseTime(g.played_at);
      if (t && (!p.last || t > p.last)) p.last = t;
    }
  }
  return [...people.values()].map((p) => ({
    name: p.name,
    games: p.games.length,
    ...recordOf(p.games),
    decks: [...p.decks.values()].sort((a, b) => b.count - a.count),
    lastMet: p.last,
  })).sort((a, b) => b.games - a.games || a.name.localeCompare(b.name));
}
